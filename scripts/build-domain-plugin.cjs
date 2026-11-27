#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function deriveOpId(domain, legacyModuleId, legacyOpId, opCount) {
  // Strip leading "<domain>." prefix from legacy module ID to form clean domain-local op ID.
  let prefix = legacyModuleId.startsWith(domain + '.') ? legacyModuleId.slice(domain.length + 1) : legacyModuleId;
  // Normalize common redundant suffixes for single-op legacy modules.
  const simplify = {
    'list': 'list',
    'detail': 'detail',
    'detail.inspect': 'detail',
    'stats.inspect': 'stats',
    'create': 'create',
    'update': 'update',
    'remove': 'remove',
    'delete': 'delete',
    'edit': 'edit',
    'copy': 'copy',
    'publish': 'publish',
    'unpublish': 'unpublish',
    'inspect': 'inspect',
    'export': 'export',
    'import': 'import',
    'depart': 'depart',
    'categories': 'categories',
    'fields.list': 'fields.list',
    'fields.update': 'fields.update',
    'tags.list': 'tags.list',
    'tags.update': 'tags.update',
    'build': 'build',
    'migrate': 'migrate',
  };
  if (opCount === 1) {
    if (simplify[prefix]) return simplify[prefix];
    return prefix;
  }
  // Multi-op legacy module: prefix with short group unless legacyOpId already starts with it.
  if (prefix === 'registrations.inspect') return 'registration.' + legacyOpId;
  if (prefix === 'checkin.update') return legacyOpId === 'update' ? 'checkin.update' : 'checkin.' + legacyOpId;
  if (prefix === 'registrations.note.update') return legacyOpId === 'update' ? 'registration.note.update' : 'registration.note.' + legacyOpId;
  if (prefix === 'payment.inspect') return 'payment.' + legacyOpId;
  if (prefix === 'print.settings') return 'print.' + legacyOpId;
  if (prefix === 'registrations.answers') return 'registration.answers.' + legacyOpId;
  if (prefix === 'registrations.review') return 'registration.review.' + legacyOpId;
  if (prefix === 'registrations.tags') return 'registration.tags.' + legacyOpId;
  return prefix + '.' + legacyOpId;
}

function deriveGroup(domain, opId) {
  const first = opId.split('.')[0];
  if (['list', 'detail', 'create', 'update', 'edit', 'remove', 'delete', 'copy', 'publish', 'unpublish', 'stats', 'inspect'].includes(first)) {
    return 'core';
  }
  return first;
}

function extractDefaultCli(legacyDir) {
  const profilePath = path.join(ROOT, legacyDir, 'profile.example.json');
  if (!fs.existsSync(profilePath)) return null;
  try {
    const profile = readJson(profilePath);
    const cli = profile?.modules?.[0]?.config?.legacy?.cli;
    return typeof cli === 'string' && cli.trim() ? path.basename(cli) : null;
  } catch {
    return null;
  }
}

function extractSummary(legacyDir, legacyOpId, effect) {
  const readmePath = path.join(ROOT, legacyDir, 'README.md');
  if (fs.existsSync(readmePath)) {
    const firstLine = fs.readFileSync(readmePath, 'utf8').split(/\r?\n/).find(l => l.startsWith('# '));
    if (firstLine) {
      const heading = firstLine.replace(/^#\s+/, '').trim();
      return heading.length <= 80 ? heading : heading.slice(0, 77) + '...';
    }
  }
  return `${legacyDir} (${legacyOpId}, ${effect === 'externalWrite' ? '写' : '读'})`;
}

function buildDomainPlugin({ domain, title, legacyDirs, summaryOverrides = {}, opIdOverrides = {}, groupOverrides = {} }) {
  const pluginRoot = path.join(ROOT, 'plugins', domain);
  const modDir = path.join(pluginRoot, 'module');
  const schemasDir = path.join(modDir, 'schemas');
  const handlersDir = path.join(modDir, 'handlers');

  fs.rmSync(pluginRoot, { recursive: true, force: true });
  fs.mkdirSync(schemasDir, { recursive: true });
  fs.mkdirSync(handlersDir, { recursive: true });

  const operations = [];
  const provides = [];
  const seenOpIds = new Set();
  const seenInterfaces = new Set();
  const handlerSpecs = []; // { importName, relPath, ops: [{ opId, legacyOpId, defaultCli }] }
  let runtimeVersion = '>=26.13.0 <27';
  let maxMemory = 512;
  let maxProcesses = 8;

  legacyDirs.forEach((legacyDir, idx) => {
    const srcModDir = path.join(ROOT, legacyDir, 'module');
    const manifest = readJson(path.join(srcModDir, 'module.json'));
    if (manifest.runtime?.kind !== 'node') {
      throw Error(`非 Node 模块不能直接并入 Node 域插件：${legacyDir} (${manifest.runtime?.kind})`);
    }
    if (manifest.runtime?.version) runtimeVersion = manifest.runtime.version;
    if (manifest.limits?.memoryMiB > maxMemory) maxMemory = manifest.limits.memoryMiB;
    if (manifest.limits?.maxProcesses > maxProcesses) maxProcesses = manifest.limits.maxProcesses;

    const defaultCli = extractDefaultCli(legacyDir);
    const dstHandlerDir = path.join(handlersDir, legacyDir);
    fs.mkdirSync(dstHandlerDir, { recursive: true });

    // Copy worker.mjs and any sibling helper files (excluding module.json, selftest.mjs, schemas/)
    for (const entry of fs.readdirSync(srcModDir, { withFileTypes: true })) {
      if (['module.json', 'selftest.mjs', 'schemas'].includes(entry.name)) continue;
      const src = path.join(srcModDir, entry.name);
      const dst = path.join(dstHandlerDir, entry.name);
      fs.cpSync(src, dst, { recursive: true });
    }

    const opMapForLegacy = new Map();
    const specOps = [];

    for (const op of manifest.operations) {
      const overrideKey = `${legacyDir}:${op.id}`;
      let opId = opIdOverrides[overrideKey] || deriveOpId(domain, manifest.id, op.id, manifest.operations.length);
      if (seenOpIds.has(opId)) {
        opId = `${legacyDir.replace(new RegExp('^' + domain + '-'), '')}.${op.id}`;
      }
      if (seenOpIds.has(opId)) {
        throw Error(`域 ${domain} 存在重复操作 ID：${opId} (来自 ${legacyDir}:${op.id})`);
      }
      seenOpIds.add(opId);
      opMapForLegacy.set(op.id, opId);

      const inName = `schemas/${opId}.input.json`;
      const outName = `schemas/${opId}.output.json`;
      fs.copyFileSync(path.join(srcModDir, op.inputSchema), path.join(modDir, inName));
      fs.copyFileSync(path.join(srcModDir, op.outputSchema), path.join(modDir, outName));

      const isWrite = op.effect === 'externalWrite';
      const legacyTimeout = manifest.limits?.timeoutMs || (isWrite ? 120000 : 60000);
      const opLimits = {
        timeoutMs: Math.max(legacyTimeout, isWrite ? 120000 : 60000),
        maxParallel: isWrite ? 1 : 4,
      };
      if (manifest.limits?.memoryMiB && manifest.limits.memoryMiB !== maxMemory) {
        opLimits.memoryMiB = manifest.limits.memoryMiB;
      }

      const group = groupOverrides[overrideKey] || groupOverrides[opId] || deriveGroup(domain, opId);
      const summary = summaryOverrides[overrideKey] || summaryOverrides[opId] || extractSummary(legacyDir, op.id, op.effect);

      operations.push({
        id: opId,
        group,
        summary,
        inputSchema: inName,
        outputSchema: outName,
        effect: op.effect,
        identityType: op.identityType,
        ...(op.executor ? { executor: op.executor } : {}),
        resourceScopes: op.resourceScopes,
        retryPolicy: op.retryPolicy,
        limits: opLimits,
      });

      specOps.push({ opId, legacyOpId: op.id, defaultCli });
    }

    for (const prov of manifest.provides || []) {
      const mappedOp = opMapForLegacy.get(prov.operation);
      if (!mappedOp || seenInterfaces.has(prov.interface)) continue;
      seenInterfaces.add(prov.interface);
      provides.push({
        interface: prov.interface,
        operation: mappedOp,
        version: prov.version || '1.0.0',
      });
    }

    handlerSpecs.push({
      importName: `h_${idx}`,
      relPath: `./handlers/${legacyDir}/worker.mjs`,
      legacyDir,
      ops: specOps,
    });
  });

  // Config schema supporting legacy.root (recommended), legacy.cli, or legacy.clis[opId]
  writeJson(path.join(schemasDir, 'config.json'), {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    additionalProperties: false,
    required: ['legacy'],
    properties: {
      schemaVersion: { const: 1 },
      legacy: {
        type: 'object',
        additionalProperties: false,
        properties: {
          root: { type: 'string', minLength: 1, maxLength: 1024 },
          cli: { type: 'string', minLength: 1, maxLength: 1024 },
          clis: {
            type: 'object',
            additionalProperties: { type: 'string', minLength: 1, maxLength: 1024 },
          },
          node: { type: 'string', minLength: 1, maxLength: 1024 },
          python: { type: 'string', minLength: 1, maxLength: 1024 },
          env: {
            type: 'object',
            additionalProperties: { type: 'string', maxLength: 2048 },
          },
        },
      },
    },
  });

  // Unified module.json
  const domainManifest = {
    manifestVersion: 1,
    id: domain,
    version: '1.0.0',
    hostApi: '^1.0.0',
    kind: 'business',
    runtime: { kind: 'node', entry: 'worker.mjs', version: runtimeVersion },
    provides,
    requires: [],
    operations,
    contributes: [],
    configSchema: 'schemas/config.json',
    limits: { timeoutMs: 120000, memoryMiB: maxMemory, maxProcesses, maxParallel: 2 },
    tests: { entry: 'selftest.mjs' },
  };
  writeJson(path.join(modDir, 'module.json'), domainManifest);

  // Unified worker.mjs
  const workerLines = [
    `// Domain plugin worker for "${domain}" (consolidated from ${legacyDirs.length} legacy modules, ${operations.length} operations).`,
    `import path from 'node:path';`,
    ...handlerSpecs.map(s => `import * as ${s.importName} from '${s.relPath}';`),
    '',
    'function resolveLegacyConfig(config, opId, defaultCli) {',
    '  const legacy = config?.legacy;',
    '  if (!legacy || typeof legacy !== "object" || Array.isArray(legacy)) return config;',
    '  const cli = (legacy.clis && legacy.clis[opId]) || legacy.cli || (legacy.root && defaultCli ? path.join(legacy.root, defaultCli) : undefined);',
    '  const nextLegacy = { ...legacy };',
    '  if (cli) nextLegacy.cli = cli;',
    '  delete nextLegacy.clis;',
    '  delete nextLegacy.root;',
    '  return { ...config, legacy: nextLegacy };',
    '}',
    '',
  ];

  let fnCounter = 0;
  const exportPairs = [];
  for (const spec of handlerSpecs) {
    for (const op of spec.ops) {
      const fnName = `op_${fnCounter++}`;
      const cliLiteral = op.defaultCli ? JSON.stringify(op.defaultCli) : 'null';
      workerLines.push(
        `async function ${fnName}(input, config, context) { return ${spec.importName}[${JSON.stringify(op.legacyOpId)}](input, resolveLegacyConfig(config, ${JSON.stringify(op.opId)}, ${cliLiteral}), context); }`
      );
      exportPairs.push(`${fnName} as ${JSON.stringify(op.opId)}`);
    }
  }
  workerLines.push('');
  workerLines.push(`export { ${exportPairs.join(', ')} };`);
  fs.writeFileSync(path.join(modDir, 'worker.mjs'), workerLines.join('\n') + '\n', 'utf8');

  // Selftest verifying all declared operations are exported functions
  fs.writeFileSync(path.join(modDir, 'selftest.mjs'), `import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as worker from './worker.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'module.json'), 'utf8'));
for (const op of manifest.operations) {
  assert.equal(typeof worker[op.id], 'function', 'missing exported operation: ' + op.id);
  assert.ok(fs.existsSync(path.join(dir, op.inputSchema)), 'missing inputSchema: ' + op.inputSchema);
  assert.ok(fs.existsSync(path.join(dir, op.outputSchema)), 'missing outputSchema: ' + op.outputSchema);
}
console.log(JSON.stringify({ selftest: 'ok', module: manifest.id, version: manifest.version, operations: manifest.operations.length }));
`, 'utf8');

  // Thin 7-line cli.cjs powered by packages/core/domain-cli.cjs
  fs.writeFileSync(path.join(pluginRoot, 'cli.cjs'), `#!/usr/bin/env node
'use strict';
const path = require('node:path');
const { createDomainCli } = require('../../packages/core/domain-cli.cjs');
const cli = createDomainCli({ moduleDir: path.join(__dirname, 'module'), title: ${JSON.stringify(title)}, cliName: 'plugins/${domain}/cli.cjs' });
if (require.main === module) Promise.resolve().then(() => cli.main()).then(v => console.log(JSON.stringify(v, null, 2))).catch(e => { console.error(e.message); process.exitCode = e.exitCode || 1; });
module.exports = cli;
`, 'utf8');

  // Example profiles (full + read-only)
  writeJson(path.join(pluginRoot, 'profile.example.json'), {
    schemaVersion: 1,
    id: `${domain}-domain-profile`,
    modules: [{
      id: domain,
      version: '1.0.0',
      config: {
        schemaVersion: 1,
        legacy: {
          root: 'D:\\DSH-XHY-plugin',
          env: {
            LOCALAPPDATA: 'C:\\Users\\<用户名>\\AppData\\Local',
            APPDATA: 'C:\\Users\\<用户名>\\AppData\\Roaming',
            USERPROFILE: 'C:\\Users\\<用户名>',
            HOMEDRIVE: 'C:',
            HOMEPATH: '\\Users\\<用户名>',
          },
        },
      },
    }],
    bindings: {},
  });

  if (operations.some(o => o.effect === 'externalWrite') && operations.some(o => o.effect === 'externalRead')) {
    writeJson(path.join(pluginRoot, 'profile.readonly.example.json'), {
      schemaVersion: 1,
      id: `${domain}-readonly-profile`,
      modules: [{
        id: domain,
        version: '1.0.0',
        allowEffects: ['externalRead'],
        config: {
          schemaVersion: 1,
          legacy: { root: 'D:\\DSH-XHY-plugin' },
        },
      }],
      bindings: {},
    });
  }

  // Concise README.md with full operation table
  const readCount = operations.filter(o => o.effect !== 'externalWrite').length;
  const writeCount = operations.filter(o => o.effect === 'externalWrite').length;
  const rows = operations.map(o =>
    `| \`${o.id}\` | ${o.effect === 'externalWrite' ? 'WRITE' : 'READ'} | \`${o.group}\` | ${o.limits.maxParallel} / ${Math.round(o.limits.timeoutMs / 1000)}s | ${o.summary.replace(/\|/g, '/')} |`
  );
  fs.writeFileSync(path.join(pluginRoot, 'README.md'), `# ${title}（\`${domain}@1.0.0\`）

整合自 ${legacyDirs.length} 个旧功能模块，共 **${operations.length} 个操作**（只读 ${readCount} / 写入 ${writeCount}）。

## 快速发现（两级渐进）

\`\`\`powershell
# 第 1 级：查看本域操作列表（支持 --effect read|write 与 --group）
node plugins/${domain}/cli.cjs ops
# 第 2 级：按需展开单个操作的输入/输出 Schema 与生效限额
node plugins/${domain}/cli.cjs op-schema --operation ${operations[0].id}
\`\`\`

## 操作清单

| 操作 ID | 读写 | 分组 | 并发 / 超时 | 说明 |
| --- | --- | --- | --- | --- |
${rows.join('\n')}
`, 'utf8');

  return { domain, legacyCount: legacyDirs.length, operations: operations.length, reads: readCount, writes: writeCount, pluginRoot, modDir };
}

async function inspectBuiltPlugin(modDir) {
  const { inspect } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/registry/index.js')).href);
  return inspect(modDir);
}

module.exports = { buildDomainPlugin, inspectBuiltPlugin };
