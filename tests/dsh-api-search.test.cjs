'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

test('offline API index keeps every path kind and service and supports bounded paging', async () => {
  const { loadConsoleApiCatalog, searchConsoleApiCatalog } = await import('../dsh-plugin/src/api-index.mjs');
  const { items, frontendVersion } = loadConsoleApiCatalog(root);
  assert.equal(items.length, 1897);
  assert.ok(frontendVersion);
  assert.deepEqual(Object.fromEntries([...Map.groupBy(items, row => row.pathKind)].map(([kind, rows]) => [kind, rows.length])), {
    static: 1849, template: 45, dynamic: 2, alternative: 1,
  });
  assert.deepEqual([...new Set(items.map(row => row.service))].sort(), ['admin', 'cert-auto-node', 'external', 'inner-admin', 'resource']);
  const page = searchConsoleApiCatalog({ limit: 100, offset: 50 }, root);
  assert.equal(page.totalMatched, 1897);
  assert.deepEqual(page.items, items.slice(50, 100));
  assert.equal(page.truncated, true);
});

test('API search distinguishes verified transport contracts, offline candidates and same-path contract versions', async () => {
  const { searchConsoleApiCatalog } = await import('../dsh-plugin/src/api-index.mjs');
  const read = searchConsoleApiCatalog({ pathPrefix: '/pay_notify/orderList', encoding: 'json', service: 'admin' }, root).items[0];
  assert.equal(read.contractStatus, 'verified-read');
  assert.equal(read.contractId, 'admin.invoice.orders.list.v1');
  assert.deepEqual(read.domainOpRefs, ['invoice.orders.list']);
  assert.equal(read.verifiedReadPilot, undefined);
  assert.ok(read.contractMatches[0].evidenceRefs.length > 0);
  const write = searchConsoleApiCatalog({ pathPrefix: '/pay_notify/batchInvoice', encoding: 'form' }, root).items[0];
  assert.equal(write.verifiedEffect, 'write');
  assert.equal(write.contractId, 'admin.invoice.mark-invoiced.v1');
  assert.deepEqual(write.domainOpRefs, ['invoice.orders.mark-invoiced']);
  const duplicates = searchConsoleApiCatalog({ pathPrefix: '/activity/savePrinterSetting' }, root).items;
  assert.ok(duplicates.some(row => row.contractMatches.length > 1));
  const candidates = searchConsoleApiCatalog({ contractStatus: 'static-candidate-only', limit: 50 }, root).items;
  const candidate = candidates.find(row => row.contractMatches.length === 0);
  assert.equal(candidate.staticEffect, 'unknown');
  assert.equal(candidate.verifiedEffect, null);
  assert.deepEqual(candidate.domainOpRefs, []);
});

test('API search exposes execution hints only for the three approved read contracts', async () => {
  const { loadConsoleApiCatalog } = await import('../dsh-plugin/src/api-index.mjs');
  const pilot = require('../contracts/verified-read-pilot.json').contractIds;
  const results = loadConsoleApiCatalog(root).items.filter(item => item.verifiedReadPilot);
  assert.deepEqual([...new Set(results.map(item => item.verifiedReadPilot.contractId))].sort(), [...pilot].sort());
  for (const item of results) {
    assert.equal(item.contractStatus, 'verified-read');
    assert.equal(item.verifiedReadPilot.path, item.path);
    assert.equal(item.verifiedReadPilot.method, 'get');
  }
});
