#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const ENDPOINTS_DIR = path.join(ROOT, 'contracts', 'endpoints');
const OUT_FILE = path.join(ROOT, 'framework', 'packages', 'services', 'admin-endpoint-catalog.ts');
const BINDINGS_FILE = path.join(ROOT, 'contracts', 'write-bindings.json');
const invoiceWriteId = 'admin.invoice.mark-invoiced.v1';

// Additional verified production /admin endpoints used by native domain plugins
// that are not yet individually materialized in contracts/endpoints/*.json.
const VERIFIED_EXTRA_ADMIN_ENDPOINTS = [
  ['json', '/CosInfo/insertCosInfo', 'write'],
  ['form', '/cert/deleteMemberCert', 'write'],
  ['get', '/expertApply/getApplyDocTemplate', 'read'],
  ['get', '/expertApply/getExpertApplyFields', 'read'],
  ['form', '/expertApply/saveApplyDocTemplate', 'write'],
  ['json', '/form/addApplyField', 'write'],
  ['get', '/form/chosenAbleApplyFields', 'read'],
  ['json', '/form/updateSingleFieldAns', 'write'],
  ['get', '/infoApp/category/articleCategories', 'read'],
  ['form', '/infoApp/category/downLine', 'write'],
  ['get', '/infoApp/category/parent_list', 'read'],
  ['get', '/infoApp/web/headSetting', 'read'],
  ['get', '/infoApp/web/navBars', 'read'],
];

function collectCatalog() {
  const map = new Map();
  const add = (method, rawPath, effect, source) => {
    const p = String(rawPath || '').replace(/^\/admin/, '');
    const key = `${method} ${p}`;
    if (map.has(key)) {
      const prev = map.get(key);
      if (prev.effect !== effect) {
        throw new Error(`Endpoint effect conflict for ${key}: ${prev.effect} (${prev.source}) vs ${effect} (${source})`);
      }
      return;
    }
    map.set(key, { method, path: p, effect, source });
  };

  for (const file of fs.readdirSync(ENDPOINTS_DIR).filter(f => f.endsWith('.json')).sort()) {
    const c = JSON.parse(fs.readFileSync(path.join(ENDPOINTS_DIR, file), 'utf8'));
    if (c.service !== 'admin' || c.encoding === 'multipart') continue;
    const method = c.encoding === 'query' ? 'get' : c.encoding === 'form' ? 'form' : c.encoding === 'json' ? 'json' : null;
    if (!method) continue;
    if (c.effect !== 'read' && c.effect !== 'write') continue;
    add(method, c.path, c.effect, file);
  }

  for (const [method, p, effect] of VERIFIED_EXTRA_ADMIN_ENDPOINTS) {
    add(method, p, effect, 'verified-plugin-extra');
  }

  const exact = [];
  const patterns = [];
  for (const entry of [...map.values()].sort((a, b) => (a.path + a.method).localeCompare(b.path + b.method))) {
    if (entry.path.includes('{')) patterns.push(entry);
    else exact.push(entry);
  }
  return { exact, patterns };
}

function methodOf(contract) {
  return contract.encoding === 'query' ? 'get' : contract.encoding === 'form' ? 'form' : contract.encoding === 'json' ? 'json' : null;
}

function pin(registry, exact, contract, effect) {
  const method = methodOf(contract);
  const source = contract && exact.find(row => row.method === method && row.path === contract.path && row.effect === effect)?.source;
  const evidence = registry.catalog.evidence.some(row => row.contractId === contract?.contractId &&
    row.kind === (effect === 'write' ? 'online-write' : 'online-read') && row.environment === 'production' && row.outcome === 'passed' &&
    row.scope.authKind === 'admin');
  const contractPath = 'endpoints/' + source;
  if (!source || !registry.catalog.contractFiles.includes(contractPath) ||
      !evidence || contract.effect !== effect || contract.service !== 'admin' || !method ||
      methodOf(contract) !== method || contract.authKind !== 'admin' || contract.scope?.association !== 'shId') {
    throw Error(`写入核验底座只接受有对应线上证据的精确协会契约：${contract?.contractId ?? 'unknown'}`);
  }
  return {
    contractId: contract.contractId,
    contractVersion: contract.contractId.split('.').at(-1),
    contractPath: 'contracts/' + contractPath,
    contractDigest: registry.contractHashes[contract.contractId],
    method,
    path: contract.path,
  };
}

function invoiceWriteContract(registry, exact) {
  const write = registry.contracts[invoiceWriteId];
  const read = registry.contracts[write?.verification?.readContractId];
  return { write: pin(registry, exact, write, 'write'), read: pin(registry, exact, read, 'read'), verification: write.verification };
}

function readRequestSchema(registry, contract) {
  const root = path.resolve(ROOT, 'contracts');
  const file = path.resolve(ROOT, 'contracts', 'endpoints', contract.requestSchemaRef);
  if (!file.startsWith(root + path.sep)) throw Error('请求 Schema 引用越界：' + contract.contractId);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function listRowContract(registry, exact, contract) {
  const verification = contract.verification;
  if (!verification || verification.kind !== 'list-row') return null;
  const read = registry.contracts[verification.readContractId];
  if (!read) throw Error('写入核验引用的只读契约不存在：' + verification.readContractId);
  if (read.effect !== 'read') throw Error('写入核验引用的契约不是只读契约：' + read.contractId);
  const write = pin(registry, exact, contract, 'write');
  const readPin = pin(registry, exact, read, 'read');
  const writeSchema = readRequestSchema(registry, contract);
  const readSchema = readRequestSchema(registry, read);
  const writeProps = writeSchema.properties ?? {};
  const readProps = readSchema.properties ?? {};
  const writeRequired = new Set(writeSchema.required ?? []);
  const readRequired = new Set(readSchema.required ?? []);
  if (!writeProps[verification.target.writeParam] || !writeRequired.has(verification.target.writeParam)) {
    throw Error('写入核验目标参数不是写入请求的必填字段：' + contract.contractId);
  }
  if (!readProps.shId || !readRequired.has('shId')) throw Error('写入核验只读契约必须要求 shId：' + read.contractId);
  for (const assertion of verification.assertions) {
    if (assertion.writeField && !writeProps[assertion.writeField]) {
      throw Error('写入核验断言字段不在写入请求中：' + contract.contractId + '/' + assertion.writeField);
    }
  }
  const readParamNames = Object.keys(verification.readParams);
  for (const field of verification.rowScope ?? []) {
    if (!readParamNames.includes(field)) throw Error('回查行归属字段缺少冻结的查询参数：' + field);
  }
  if (readParamNames.includes('shId')) throw Error('写入核验只读参数不能覆盖 shId：' + contract.contractId);
  for (const name of readParamNames) {
    if (!readProps[name] || !readRequired.has(name)) throw Error('写入核验只读参数未在只读契约中登记：' + contract.contractId + '/' + name);
  }
  const { pageParam, sizeParam } = verification.paging;
  for (const name of [pageParam, sizeParam]) {
    if (!readProps[name] || !readRequired.has(name)) throw Error('写入核验分页参数未在只读契约中登记：' + contract.contractId + '/' + name);
    if (readParamNames.includes(name)) throw Error('写入核验分页参数与只读参数重复：' + name);
  }
  return { write, read: readPin, verification };
}

function writeBindings(registry, exact) {
  if (!fs.existsSync(BINDINGS_FILE)) throw Error('缺少 contracts/write-bindings.json');
  const raw = JSON.parse(fs.readFileSync(BINDINGS_FILE, 'utf8'));
  if (!raw || raw.schemaVersion !== 1 || !Array.isArray(raw.bindings) || raw.bindings.length > 64) {
    throw Error('contracts/write-bindings.json 结构无效');
  }
  const contracts = new Map();
  const bindings = [];
  for (const binding of raw.bindings) {
    const keys = Object.keys(binding ?? {}).sort();
    if (keys.join(',') !== 'contractId,module,operation,version' ||
        typeof binding.module !== 'string' || !/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(binding.module) ||
        typeof binding.version !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(binding.version) ||
        typeof binding.operation !== 'string' || !/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(binding.operation) ||
        typeof binding.contractId !== 'string') {
      throw Error('写入核验绑定结构无效：' + JSON.stringify(binding));
    }
    const manifestFile = path.join(ROOT, 'plugins', binding.module, 'module', 'module.json');
    if (!fs.existsSync(manifestFile)) throw Error('写入核验绑定的模块不存在：' + binding.module);
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    if (manifest.id !== binding.module || manifest.version !== binding.version) {
      throw Error('写入核验绑定的模块版本与当前源码不一致：' + binding.module + '@' + binding.version);
    }
    const operation = manifest.operations.find(op => op.id === binding.operation);
    if (!operation) throw Error('写入核验绑定的操作不存在：' + binding.module + '.' + binding.operation);
    if (operation.effect !== 'externalWrite') throw Error('写入核验绑定只接受外部写入操作：' + binding.module + '.' + binding.operation);
    if (operation.identityType !== 'association') throw Error('写入核验绑定只接受协会身份操作：' + binding.module + '.' + binding.operation);
    const required = new Set((manifest.requires ?? []).map(requirement => requirement.interface));
    for (const dependency of ['xhy.admin.write/v1', 'xhy.admin.read/v1']) {
      if (!required.has(dependency)) throw Error('写入核验绑定的模块未声明受控服务：' + binding.module + '/' + dependency);
    }
    const contract = registry.contracts[binding.contractId];
    if (!contract) throw Error('写入核验绑定的契约不存在：' + binding.contractId);
    const resolved = listRowContract(registry, exact, contract);
    if (!resolved) throw Error('写入核验绑定的契约没有 list-row 回查规约：' + binding.contractId);
    contracts.set(contract.contractId, resolved);
    bindings.push({ key: `${binding.module}@${binding.version}.${binding.operation}`, contractId: binding.contractId });
  }
  if (new Set(bindings.map(b => b.key)).size !== bindings.length) throw Error('写入核验绑定键重复');
  return { contracts, bindings };
}

function renderTs({ exact, patterns }) {
  const registry = require('../packages/core/registry.cjs').loadRegistry();
  const { contracts, bindings } = writeBindings(registry, exact);
  const lines = [
    '// AUTO-GENERATED by scripts/sync-admin-endpoint-catalog.cjs from contracts/endpoints/*.json and contracts/write-bindings.json.',
    '// Authoritative (method, path, effect) authorization catalog for xhy.admin.read/v1 and xhy.admin.write/v1.',
    '',
    "export type AdminHttpMethod = 'get' | 'form' | 'json';",
    "export type AdminEndpointEffect = 'read' | 'write';",
    '',
    'export const ADMIN_EXACT_ENDPOINTS: ReadonlyMap<string, AdminEndpointEffect> = new Map<string, AdminEndpointEffect>([',
    ...exact.map(e => `  [${JSON.stringify(`${e.method} ${e.path}`)}, ${JSON.stringify(e.effect)}],`),
    ']);',
    '',
    'export interface AdminPatternEndpoint {',
    '  readonly method: AdminHttpMethod;',
    '  readonly pattern: string;',
    '  readonly regex: RegExp;',
    '  readonly effect: AdminEndpointEffect;',
    '}',
    '',
    'export const ADMIN_PATTERN_ENDPOINTS: readonly AdminPatternEndpoint[] = [',
    ...patterns.map(e => {
      const reSrc = '^' + e.path.replace(/[.*+?^${}()|[\]\\]/g, m => (m === '{' || m === '}' ? m : '\\' + m)).replace(/\{[^}]+\}/g, '[0-9]{1,20}') + '$';
      return `  { method: ${JSON.stringify(e.method)}, pattern: ${JSON.stringify(e.path)}, regex: new RegExp(${JSON.stringify(reSrc)}), effect: ${JSON.stringify(e.effect)} },`;
    }),
    '];',
    '',
    '// Frozen for the dedicated invoice operation. Does not confer a general write grant.',
    `export const INVOICE_WRITE_CONTRACT = ${JSON.stringify(invoiceWriteContract(registry, exact), null, 2)} as const;`,
    '',
    'export interface VerificationParamSource { inputPath?: string; const?: unknown; default?: unknown }',
    'export interface ListRowVerificationSpec {',
    "  kind: 'list-row';",
    '  readContractId: string;',
    '  readParams: Record<string, VerificationParamSource>;',
    '  paging: { pageParam: string; sizeParam: string; size: number; itemsPath: string; totalPath: string; maxPages?: number };',
    '  rowScope?: string[];',
    '  target: { inputPath: string; writeParam: string; rowField: string };',
    '  assertions: { rowField: string; writeField?: string; inputPath: string }[];',
    '}',
    'export interface ListRowVerificationContract {',
    '  write: { contractId: string; contractVersion: string; contractPath: string; contractDigest: string; method: AdminHttpMethod; path: string };',
    '  read: { contractId: string; contractVersion: string; contractPath: string; contractDigest: string; method: AdminHttpMethod; path: string };',
    '  verification: ListRowVerificationSpec;',
    '}',
    '',
    '// Host-selected write contracts with a frozen business read-back. Never selected by a worker or request body.',
    'export const WRITE_VERIFICATION_CONTRACTS: ReadonlyMap<string, ListRowVerificationContract> = new Map<string, ListRowVerificationContract>([',
    ...[...contracts.entries()].map(([id, value]) => `  [${JSON.stringify(id)}, ${JSON.stringify(value)}],`),
    ']);',
    '',
    '// Exact installed operation -> verified write contract. A module cannot opt itself in.',
    'export const WRITE_OPERATION_BINDINGS: ReadonlyMap<string, string> = new Map<string, string>([',
    ...bindings.map(b => `  [${JSON.stringify(b.key)}, ${JSON.stringify(b.contractId)}],`),
    ']);',
    '',
    'export function lookupAdminEndpointEffect(method: AdminHttpMethod, apiPath: string): AdminEndpointEffect | null {',
    '  const exact = ADMIN_EXACT_ENDPOINTS.get(`${method} ${apiPath}`);',
    '  if (exact) return exact;',
    '  for (const entry of ADMIN_PATTERN_ENDPOINTS) {',
    '    if (entry.method === method && entry.regex.test(apiPath)) return entry.effect;',
    '  }',
    '  return null;',
    '}',
    '',
  ];
  return lines.join('\n');
}

function main(argv = process.argv.slice(2)) {
  const mode = argv[0] || 'check';
  if (mode !== 'check' && mode !== 'write') {
    console.error(`Unknown mode: ${mode}. Usage: node scripts/sync-admin-endpoint-catalog.cjs [check|write]`);
    process.exitCode = 1;
    return;
  }
  const catalog = collectCatalog();
  const content = renderTs(catalog);
  if (mode === 'check') {
    const current = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, 'utf8') : '';
    if (current !== content) {
      console.error('admin-endpoint-catalog.ts is out of sync; run node scripts/sync-admin-endpoint-catalog.cjs write');
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({ status: 'verified', exact: catalog.exact.length, patterns: catalog.patterns.length }));
    return;
  }
  fs.writeFileSync(OUT_FILE, content, 'utf8');
  console.log(JSON.stringify({ status: 'written', file: path.relative(ROOT, OUT_FILE), exact: catalog.exact.length, patterns: catalog.patterns.length }));
}

if (require.main === module) main();
module.exports = { collectCatalog, renderTs, main };
