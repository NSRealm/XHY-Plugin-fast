import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import regression from './eval-wave1-holdout.json' with { type: 'json' };
import general from './eval-general-holdout.json' with { type: 'json' };
import direction from './eval-direction-holdout.json' with { type: 'json' };
import objects from './eval-objects-holdout.json' with { type: 'json' };
import semantic from './eval-semantic-holdout.json' with { type: 'json' };
import hierarchy from './eval-hierarchy-holdout.json' with { type: 'json' };
import blind from './eval-evidence-holdout.json' with { type: 'json' };
import cold from './eval-cold-holdout.json' with { type: 'json' };
import scope from './eval-scope-holdout.json' with { type: 'json' };
import unseen from './eval-unseen-holdout.json' with { type: 'json' };
import context from './eval-context-holdout.json' with { type: 'json' };
import boundary from './eval-boundary-holdout.json' with { type: 'json' };
import hybrid from './eval-hybrid-holdout.json' with { type: 'json' };
import parameter from './eval-parameter-holdout.json' with { type: 'json' };
import io from './eval-io-holdout.json' with { type: 'json' };
import existing from './eval-paraphrase-blind.json' with { type: 'json' };

// C4, C13: freeze the question/target pairs separately from the searchable catalog.
export function evaluateHoldout(index, data, suite = 'regression') {
  const suites = { regression, general, direction, objects, semantic, hierarchy, blind, cold, scope, unseen, context, boundary, hybrid, parameter, io };
  assert.ok(Object.hasOwn(suites, suite));
  const holdout = suites[suite];
  const normalize = text => text.toLowerCase().replace(/[\s\p{P}]/gu, '');
  const known = new Set([...existing.verifiedBackend, ...existing.frontendOnly].map(row => normalize(row.query)));
  const priorTargets = new Set();
  for (const set of Object.values(suites)) {
    if (set === holdout) break;
    for (const [query, id] of [...set.related, ...set.other]) {
      known.add(normalize(query));
      priorTargets.add(id);
    }
  }
  const probes = normalize(readFileSync(new URL('./evaluate-wave1.mjs', import.meta.url), 'utf8'));
  for (const entry of data.entries) {
    const ev = data.discovery.operations[entry.id];
    for (const term of [entry.summary, ...(entry.keywords || []), ...(ev?.aliases || [])]) {
      if (term) known.add(normalize(term));
    }
  }
  const rows = [];
  // C13: preserve strict ID scores and separately compare the verified destination of aliases.
  const routes = new Set();
  const routeOf = id => data.discovery.operations[id]?.route;
  if (['scope', 'unseen', 'context', 'boundary', 'hybrid', 'parameter', 'io'].includes(suite)) {
    assert.equal(holdout.related.length, 0);
    assert.equal(new Set(holdout.other.map(([, id]) => id)).size, holdout.other.length);
    for (const row of [...existing.verifiedBackend, ...existing.frontendOnly]) priorTargets.add(row.expected);
  }
  for (const group of ['related', 'other']) {
    for (const [query, expected] of holdout[group]) {
      const key = normalize(query);
      assert.ok(!known.has(key) && !probes.includes(key), query);
      if (suite !== 'regression') assert.equal(priorTargets.has(expected), group === 'related', expected);
      known.add(key);
      const target = index.lookup({ op: expected });
      assert.ok(target?.evidence?.route, expected);
      if (suite === 'parameter' || suite === 'io') {
        assert.ok(target.evidence.sourceChecked && target.evidence.behavior && !target.evidence.routeStatus, expected);
        assert.ok(!routes.has(routeOf(expected)), expected);
        assert.ok(![...priorTargets].some(id => routeOf(id) === routeOf(expected)), expected);
        routes.add(routeOf(expected));
      }
      const { items } = JSON.parse(index.compactCandidates({ query, limit: 3 }));
      const ids = items.map(i => i.id);
      const action = target.evidence.facets?.action;
      const opposite = action === 'create' ? 'delete' : action === 'delete' ? 'create' : null;
      const oppositeIds = opposite ? ids.filter(id => {
        const facets = data.discovery.operations[id]?.facets;
        return facets?.action === opposite && !facets.actions?.includes(action);
      }) : [];
      const writeIds = target.effect === 'read' ? items
        .filter(item => ['write', 'irreversible', 'reversible'].includes(item.effect)).map(item => item.id) : [];
      const routeRank = ids.findIndex(id => {
        if (id === expected) return true;
        if (routeOf(id) !== routeOf(expected)) return false;
        const entry = index.lookup({ op: id });
        return (target.evidence.duplicateOf === id || entry.evidence?.duplicateOf === expected)
          && entry.method === target.method && entry.path === target.path && entry.service === target.service;
      }) + 1;
      rows.push({ group, query, expected, ids, rank: ids.indexOf(expected) + 1, routeRank,
        oppositeIds, writeIds, wrongWrite: writeIds.includes(ids[0]) });
    }
  }
  const metrics = set => ({
    total: set.length, first: set.filter(r => r.rank === 1).length,
    routeFirst: set.filter(r => r.routeRank === 1).length, routeTop3: set.filter(r => r.routeRank > 0).length,
    oppositeTop3: set.filter(r => r.oppositeIds.length).length,
    writeOnReadTop3: set.filter(r => r.writeIds.length).length,
    top3: set.filter(r => r.rank > 0).length, wrongWrite: set.filter(r => r.wrongWrite).length,
  });
  return { rows, total: metrics(rows), related: metrics(rows.filter(r => r.group === 'related')),
    other: metrics(rows.filter(r => r.group === 'other')) };
}

// C1, C13: compare complete revisions, including each version's own ranking code and data.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const root = process.argv[2] || resolve(import.meta.dirname, '..');
  const { createCatalogIndex } = await import(pathToFileURL(resolve(root, 'dsh-plugin/src/catalog.mjs')));
  const data = JSON.parse(readFileSync(resolve(root, 'data/catalog.json'), 'utf8'));
  console.log(JSON.stringify(evaluateHoldout(createCatalogIndex(), data, process.argv[3])));
}
