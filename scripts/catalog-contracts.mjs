import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathMatchesEntry } from '../dsh-plugin/src/catalog.mjs';
import { SERVICE_PREFIX } from '../dsh-plugin/src/sign.mjs';

const MUTATIONS = new Set(['write', 'delete', 'publish']);

export function wirePath(entry) {
  if (!entry.path) return null;
  const prefix = SERVICE_PREFIX[entry.executionService || entry.service];
  const full = prefix && !entry.path.startsWith(prefix + '/') ? prefix + entry.path : entry.path;
  return full.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
}

function pathKey(routePath) {
  return routePath.replace(/\/+$/, '').replace(/\{[^/{}]+\}/g, '{}');
}

function checkedJson(filename, checksum) {
  const text = fs.readFileSync(filename, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(createHash('sha256').update(text).digest('hex'), checksum, '后端契约摘要不符：' + filename);
  return JSON.parse(text);
}

// C1, C8: use the backend snapshot bound to the frontend release and check the evidence before classifying an operation.
export function loadBackendContracts(frontendRoot, snapshot) {
  assert.match(snapshot, /^[0-9a-f]{64}$/);
  const root = path.resolve(frontendRoot, '../contract-analyzer/out/http-contracts/snapshots', snapshot);
  const manifest = checkedJson(path.join(root, 'manifest.json'), snapshot);
  const byPath = new Map();
  const byId = new Map();

  for (const service of Object.values(manifest.services)) {
    const indexFile = path.join(root, service.index);
    const index = checkedJson(indexFile, service.sha256);
    for (const record of index.routes) {
      const filename = path.join(path.dirname(indexFile), record.file);
      let contract;
      const load = () => contract ??= checkedJson(filename, record.sha256);
      const paths = [record.pathTemplate];
      if (record.pathTemplate.includes('${')) {
        const resolved = load().route.resolvedPath;
        if (resolved && resolved !== record.pathTemplate) paths.push(resolved);
      }
      const entry = { id: record.routeId, methods: record.methods, paths, load };
      byId.set(entry.id, entry);
      for (const routePath of paths) {
        const key = pathKey(routePath);
        if (!byPath.has(key)) byPath.set(key, new Map());
        byPath.get(key).set(entry.id, entry);
      }
    }
  }
  assert.equal(byId.size, manifest.routeCount);

  return {
    match(entry) {
      const full = wirePath(entry);
      if (!full) return [];
      const allowsMethod = route => route.methods.includes(entry.method) || route.methods.includes('ANY');
      const exact = [...(byPath.get(pathKey(full))?.values() || [])].filter(allowsMethod);
      if (exact.length || !full.includes('{')) return exact;
      return (entry.sourceRouteIds || []).map(id => byId.get(id)).filter(route => (
        route && allowsMethod(route) &&
        route.paths.some(candidate => pathMatchesEntry({ service: entry.service, path: full }, candidate))
      ));
    },
    // C8: follow uniquely matched downstream contracts so a read label cannot hide a delegated write.
    mutationRoutes(routes) {
      const pending = [...routes];
      const visited = new Set();
      const mutations = [];
      for (const route of pending) {
        if (visited.has(route.id)) continue;
        visited.add(route.id);
        const contract = route.load();
        if (contract.behavior.some(effect => MUTATIONS.has(effect.kind))) mutations.push(route.id);
        for (const call of contract.outbound) {
          if (call.match !== 'matched' || call.candidateRouteIds.length !== 1) continue;
          const target = byId.get(call.candidateRouteIds[0]);
          if (target) pending.push(target);
        }
      }
      return mutations.sort();
    },
  };
}
