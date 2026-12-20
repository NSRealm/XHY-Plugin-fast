import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogRequestPath, pathMatchesEntry } from '../dsh-plugin/src/catalog.mjs';
import { loadBackendContracts, wirePath } from './catalog-contracts.mjs';

const CATALOG_FILE = fileURLToPath(new URL('../data/catalog.json', import.meta.url));
const SEARCH_FILE = 'out/api-index/endpoint-search.json';
const ENCODINGS = new Map([
  ['query', 'query'],
  ['application/x-www-form-urlencoded', 'form'],
  ['application/json', 'json'],
  ['multipart/form-data', 'multipart'],
]);

// C4: these GET contracts were reviewed for association-wide scope and read-only behavior.
const REVIEWED_BACKEND_SNAPSHOT = '58a58908db71054092c56811f588a9467e19b57b5fae68db74dc34d9dffc7e02';
const REVIEWED_QUERIES = new Map([
  ['20eb1ca6e0add96422bc880089740712b406ca903d995827e69d7b6528a78ea8',
    '(p: { activityId: number | string, page?: number, size?: number })'],
  ['bff05728c661144e9e103085ffc247a18f9e50188fc62d21f25c282d2296b6a0',
    '(p: { classificationId: number | string })'],
  ['5728804a7ccfaad8b1f6be0e5f04ce26eebe843068d8f2517291ac8e9e721148',
    '(p?: { page?: number, limit?: number })'],
  ['1bf6fab851adcb11e8d7536167eabc21bdfbf00212db0f6924d9f3d5ab50d3cc',
    '(p?: { certType?: number, auditStatus?: number, searchText?: string, page?: number, size?: number })'],
  ['49fbe5e511c54aa9fce1294f27327cbb0a399ceb93b612a6cacac7f5764a552d',
    '(p: { changeId: number | string })'],
  ['8218eb4b2af1f66d47e2fe8afbc53aebfae55487a8cd164c4e2d577693595244',
    '(p?: { subjectType?: number })'],
]);

const MIGRATIONS = [
  ['expert.exportExpert', 'expert.exportExpert.post', '导出专家信息', 'export'],
  ['practitioner.typeList', 'practitionerType.typeList', '从业类型列表', 'read'],
  ['practitioner.createType', 'actorType.createType', '新增从业类型', 'create'],
  ['practitioner.updateType', 'actorType.updateType', '修改从业类型', 'update'],
  ['practitioner.deleteType', 'actorType.deleteType', '删除从业类型', 'delete'],
  ['fieldSearch.save_param_', 'fieldSearch.save', '保存搜索条件配置', 'save'],
];

const REQUEST_PATH = /^\/admin\/[\w./-]+$/;

function loadSource(sourceDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(sourceDir, 'out/RELEASE-fe-v1.json'), 'utf8'));
  const text = fs.readFileSync(path.join(sourceDir, SEARCH_FILE), 'utf8').replace(/\r\n/g, '\n');
  const index = JSON.parse(text);
  // C1: import the checked building input, then ship a self-contained catalog.
  assert.equal(manifest.status, 'FROZEN');
  const checksum = createHash('sha256').update(text).digest('hex');
  assert.equal(checksum, manifest.checksumsSha256[SEARCH_FILE], '接口索引与冻结清单摘要不符');
  assert.equal(index.schemaVersion, 'frontend-endpoint-search/0.1');
  assert.equal(index.sourceSnapshot.backendSnapshot, manifest.lockedBackendRelease.publicHttpContractSnapshot);
  assert.equal(index.sourceSnapshot.frontendCommitOrHash, manifest.frontendSourceSnapshot.sourceHash);
  const backend = loadBackendContracts(sourceDir, index.sourceSnapshot.backendSnapshot);
  return { index, release: manifest.release, frozenAt: manifest.frozenAt, checksum, backend };
}

function signature(method, routePath, encoding) {
  const normalized = catalogRequestPath('admin', routePath).replace(/\{[^/{}]+\}/g, '{}');
  return [method, normalized, encoding].join(' ');
}

function applyEvidence(entry, evidence, backendSnapshot) {
  entry.sourceRouteIds = [...new Set([...(entry.sourceRouteIds || []), evidence.routeId])];
  if (!entry.descriptionReviewed) {
    const primary = evidence.actions.filter(action => action.role === 'primary').map(action => action.name);
    const sourceTerms = [evidence.name, ...evidence.aliases, ...primary].filter(term => term && !term.startsWith('/'));
    const keywords = [...new Set([...(entry.keywords || []), ...sourceTerms.slice(0, 8)])];
    if (keywords.length) entry.keywords = keywords;
    if (evidence.searchAction) entry.searchAction = evidence.searchAction;
    if (sourceTerms.length && (evidence.searchAction || entry.summary === entry.name || entry.summary === evidence.path)) {
      entry.summary = sourceTerms[0];
    }
  }

  const reviewedSig = REVIEWED_QUERIES.get(evidence.routeId);
  if (backendSnapshot === REVIEWED_BACKEND_SNAPSHOT && reviewedSig && entry.method === 'GET' && entry.encoding === 'query') {
    entry.effect = 'read';
    entry.verified = true;
    entry.associationOnly = true;
    entry.reviewedBackendSnapshot = backendSnapshot;
    entry.sig = reviewedSig;
    entry.tips ||= '使用总会会话。';
    delete entry.discoveryOnly;
    delete entry.discoveryReason;
  }
}

function applyMigrations(entries, backend) {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  for (const [obsolete, current, title, action] of MIGRATIONS) {
    const entry = byId.get(obsolete);
    const replacement = byId.get(current);
    if (!entry || !replacement?.sourceRouteIds?.length || !backend.match(replacement).length) continue;
    entry.supersededBy = current;
    entry.discoveryOnly = true;
    entry.effect = 'unknown';
    entry.verified = false;
    if (replacement.descriptionReviewed) continue;
    replacement.summary = title;
    replacement.searchAction = action;
    replacement.keywords = [...new Set([title, ...(replacement.keywords || [])])];
  }
}

// C5: confirmed write evidence takes precedence so writes remain subject to deduplication.
function reconcileExecution(entries, backend) {
  const activeByRequest = new Map();
  for (const entry of entries) {
    if (entry.kind !== 'endpoint' || entry.supersededBy) continue;
    const routes = backend.match(entry);
    if (!routes.length) {
      entry.effect = 'unknown';
      entry.verified = false;
      if (entry.discoveryOnly || !entry.frontendRequest) {
        entry.discoveryOnly = true;
        entry.discoveryReason = '当前冻结后端契约缺少对应请求';
      }
      delete entry.backendRouteIds;
      delete entry.effectRouteIds;
      continue;
    }

    const contracts = routes.map(route => route.load());
    entry.backendRouteIds = routes.map(route => route.id).sort();
    if (entry.effect === 'read' || entry.effectReview === 'backendMutation') {
      const mutationRoutes = backend.mutationRoutes(routes);
      if (mutationRoutes.length) {
        entry.effect = 'unknown';
        entry.verified = false;
        entry.effectReview = 'backendMutation';
        entry.effectRouteIds = mutationRoutes;
      }
    }

    if (entry.encoding === 'json' && contracts.length === 1) {
      const inputs = Object.values(contracts[0].request.inputs);
      const query = inputs.filter(input => ['query', 'queryOrForm'].includes(input.in));
      const documentedQuery = entry.frontendRequest?.queryFields;
      if (inputs.some(input => input.in === 'body') &&
        query.some(input => input.clientRequired && !documentedQuery?.includes(input.name))) {
        entry.discoveryOnly = true;
        entry.discoveryReason = '请求需要独立的 URL 查询参数和 JSON 请求体';
        entry.queryFields = query.map(input => input.name);
      }
    }

    if (!entry.discoveryOnly) {
      const key = [entry.service, entry.method, wirePath(entry), entry.encoding].join(' ');
      const aliases = activeByRequest.get(key) || [];
      aliases.push(entry);
      activeByRequest.set(key, aliases);
    }
  }

  for (const aliases of activeByRequest.values()) {
    if (new Set(aliases.map(entry => entry.effect)).size < 2) continue;
    for (const entry of aliases) {
      entry.effect = 'unknown';
      entry.verified = false;
      entry.effectReview ||= 'aliasConflict';
    }
  }
}

function generateCatalog(catalog, source) {
  const entries = catalog.entries;
  const ids = new Set(entries.map(entry => entry.id));
  assert.equal(ids.size, entries.length, '现有 catalog 中存在重复操作 ID');
  const admin = entries.filter(entry => entry.kind === 'endpoint' && entry.service === 'admin' && entry.path);
  const backendSnapshot = source.index.sourceSnapshot.backendSnapshot;
  const domains = new Map(admin.map(entry => [catalogRequestPath('admin', entry.path).split('/')[2], entry.domain]));
  const matched = new Set();
  let added = 0;
  let deferred = 0;

  for (const evidence of source.index.entries) {
    const encoding = ENCODINGS.get(evidence.contentType);
    if (!encoding || !['GET', 'POST'].includes(evidence.method) || !evidence.path.startsWith('/admin/')) continue;
    const spec = signature(evidence.method, evidence.path, encoding);
    const sameEndpoint = admin.filter(entry => signature(entry.method, entry.path, entry.encoding) === spec);
    if (!sameEndpoint.length && REQUEST_PATH.test(evidence.path)) {
      sameEndpoint.push(...admin.filter(entry => (
        entry.method === evidence.method && entry.encoding === encoding &&
        entry.path.includes('{') && pathMatchesEntry(entry, evidence.path)
      )));
    }
    if (sameEndpoint.length) {
      for (const entry of sameEndpoint) {
        applyEvidence(entry, evidence, backendSnapshot);
        matched.add(entry.id);
      }
      continue;
    }
    const template = evidence.path.includes('{');
    const pathShape = evidence.path.replace(/\{[A-Za-z0-9_]+\}/g, '_parameter_');
    if (!REQUEST_PATH.test(pathShape) || evidence.path.includes('..') || admin.some(entry => (
      entry.method === evidence.method && wirePath(entry) === evidence.path
    ))) {
      deferred++;
      continue;
    }

    const relative = evidence.path.slice('/admin'.length);
    const routePath = relative.startsWith('/admin/') ? evidence.path : relative;
    const stem = relative.slice(1).replaceAll('/', '.').replace(/\{([A-Za-z0-9_]+)\}/g, '_$1_');
    let id = stem;
    if (ids.has(id)) id += '.' + evidence.method.toLowerCase();
    if (ids.has(id)) id += '.' + evidence.routeId.slice(0, 8);
    assert(!ids.has(id), '无法生成唯一操作 ID');
    ids.add(id);
    const prefix = relative.split('/')[1];
    const entry = {
      id, kind: 'endpoint', service: 'admin', method: evidence.method, encoding,
      path: routePath, pathKind: template ? 'template' : 'static', domain: domains.get(prefix) || prefix,
      effect: 'unknown', verified: false, discoveryOnly: true,
      name: evidence.name, summary: evidence.name, sig: '(p?: Record<string, any>)',
    };
    applyEvidence(entry, evidence, backendSnapshot);
    entries.push(entry);
    admin.push(entry);
    added++;
  }

  applyMigrations(entries, source.backend);
  reconcileExecution(entries, source.backend);
  if (catalog.frontendVersion || catalog.observedAt) {
    catalog.legacyObservation ||= { frontendVersion: catalog.frontendVersion, observedAt: catalog.observedAt };
    delete catalog.frontendVersion;
    delete catalog.observedAt;
  }
  catalog.total = entries.length;
  catalog.interfaceSource = {
    release: source.release, frozenAt: source.frozenAt, indexSha256: source.checksum, ...source.index.sourceSnapshot,
  };
  return {
    total: entries.length, enriched: matched.size, added, deferred,
    superseded: entries.filter(entry => entry.supersededBy).length,
    unmatched: entries.filter(entry => entry.kind === 'endpoint' && !entry.supersededBy && !entry.backendRouteIds?.length).length,
    writeEvidence: entries.filter(entry => entry.effectReview === 'backendMutation').length,
    delegatedWrites: entries.filter(entry => entry.effectRouteIds?.some(id => !entry.backendRouteIds?.includes(id))).length,
    aliasConflicts: entries.filter(entry => entry.effectReview === 'aliasConflict').length,
    splitRequests: entries.filter(entry => entry.queryFields?.length && entry.discoveryOnly).length,
  };
}

// C1: ship a self-contained catalog. Only maintainers need the source checkout.
if (JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8')).discovery) {
  const script = fileURLToPath(new URL('./build-discovery.py', import.meta.url));
  const run = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-B', '-X', 'utf8', script, ...process.argv.slice(2)], { stdio: 'inherit' });
  if (run.error) throw run.error;
  process.exit(run.status ?? 1);
}

const [sourcePath, option] = process.argv.slice(2);
if (!sourcePath || (option && option !== '--check')) {
  throw new Error('用法 node scripts/generate-catalog.mjs <CodeToSummary 目录>/frontend-analyzer [--check]');
}
const before = fs.readFileSync(CATALOG_FILE, 'utf8');
const catalog = JSON.parse(before);
const result = generateCatalog(catalog, loadSource(path.resolve(sourcePath)));
const serialized = JSON.stringify(catalog) + '\n';
if (option === '--check') {
  assert.equal(serialized, before.replace(/\r\n/g, '\n'), 'catalog 有待生成的变更');
} else if (serialized !== before.replace(/\r\n/g, '\n')) {
  const temporary = CATALOG_FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, serialized, { flag: 'wx' });
  try {
    assert.equal(fs.readFileSync(CATALOG_FILE, 'utf8'), before, '生成期间 catalog 已变化');
    fs.renameSync(temporary, CATALOG_FILE);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
console.log(JSON.stringify(result));
