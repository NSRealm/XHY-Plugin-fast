'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const FW_CLI = path.join(ROOT, 'framework/dist/apps/cli/main.js');

let worker;
async function loadInvoiceWorker() {
  worker ??= await import(pathToFileURL(path.join(ROOT, 'plugins/invoice/module/worker.mjs')).href);
  return worker;
}

function makeMockContext(handler) {
  const artifacts = [];
  const progress = [];
  const calls = [];
  return {
    artifacts,
    progress,
    calls,
    services: [
      { serviceHandle: 'h-id', interface: 'xhy.identity/v1', operation: 'identify', effect: 'none' },
      { serviceHandle: 'h-read', interface: 'xhy.admin.read/v1', operation: 'read', effect: 'externalRead' },
    ],
    async service(handle, input) {
      calls.push({ handle, input });
      return { output: await handler(handle, input) };
    },
    async artifact(meta) {
      artifacts.push(meta);
      return { artifactId: 'art-' + artifacts.length, ...meta };
    },
    async progress(a, b) {
      progress.push([a, b]);
    },
  };
}

test('invoice@2.0.1 passes framework static inspect as pure native isolated plugin', () => {
  const res = JSON.parse(execFileSync(process.execPath, [
    FW_CLI, 'module', 'inspect', '--directory', path.join(ROOT, 'plugins/invoice/module'),
  ], { encoding: 'utf8', windowsHide: true }));
  assert.equal(res.status, 'available');
  assert.equal(res.manifest.id, 'invoice');
  assert.equal(res.manifest.version, '2.0.1');
  assert.deepEqual(res.manifest.requires.map(r => r.interface).sort(), ['xhy.admin.read/v1', 'xhy.identity/v1']);
  assert.equal(res.manifest.operations.length, 3);
  for (const op of res.manifest.operations) {
    assert.equal(op.executor, 'isolated');
    assert.equal(op.effect, 'externalRead');
    assert.equal(op.identityType, 'association');
  }
});

test('invoice@2.0.1 native handlers execute orders.list, detail, and orders.export via ServiceBroker contracts without legacy CLI', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-invoice-native-'));
  const prevCwd = process.cwd();
  t.after(() => { process.chdir(prevCwd); fs.rmSync(dir, { recursive: true, force: true }); });

  const mod = await loadInvoiceWorker();
  const who = { shId: '225', branchId: '0', adminId: '6730324780572664537', chamberName: '测试协会' };

  // 1. orders.list
  const runList = path.join(dir, 'run-list'); fs.mkdirSync(runList); process.chdir(runList);
  const ctxList = makeMockContext((handle, input) => {
    if (handle === 'h-id') return who;
    assert.equal(input.method, 'json');
    assert.equal(input.path, '/pay_notify/orderList');
    assert.equal(input.params.shId, '225');
    return {
      errno: 0,
      identity: who,
      data: {
        total: 1,
        payCount: 1,
        totalFee: '100.00',
        refundFee: '0.00',
        list: [{ id: '9223372036854775801', outTradeNo: 'T20261126001', invoiceId: '14231848098942976', invoiceStatus: 1, payStatus: 1, totalFee: '100.00', refundFee: '0.00', invoiceHeader: '测试单位' }],
      },
    };
  });
  const listOut = await mod['orders.list'](
    { target: { shId: '225', branchId: '0' }, identity: { adminId: '6730324780572664537' }, args: { page: 1, size: 10 } },
    { schemaVersion: 1 },
    ctxList
  );
  assert.equal(listOut.executionBoundary, 'isolated');
  assert.equal(listOut.data.total, 1);
  assert.equal(listOut.data.rows[0].id, '9223372036854775801');
  assert.equal(listOut.data.rows[0].invoiceId, '14231848098942976');
  assert.equal(ctxList.artifacts.length, 1);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(listOut.data.reportFile)).digest('hex'), listOut.data.reportSha256);

  // 2. detail
  const runDetail = path.join(dir, 'run-detail'); fs.mkdirSync(runDetail); process.chdir(runDetail);
  const ctxDetail = makeMockContext((handle, input) => {
    if (handle === 'h-id') return who;
    assert.equal(input.method, 'get');
    assert.equal(input.path, '/pay_notify/invoice/detail');
    assert.deepEqual(input.params, { shId: '225', invoiceId: '14231848098942976', notifyId: '552651' });
    return { errno: 0, identity: who, data: { id: '14231848098942976', invoiceHeader: '测试单位', status: 2, invoiceValue: '100.00' } };
  });
  const detailOut = await mod['detail'](
    { target: { shId: '225', branchId: '0' }, identity: { adminId: '6730324780572664537' }, args: { invoiceId: '14231848098942976', notifyId: '552651' } },
    { schemaVersion: 1 },
    ctxDetail
  );
  assert.equal(detailOut.executionBoundary, 'isolated');
  assert.equal(detailOut.data.invoiceId, '14231848098942976');
  assert.equal(detailOut.data.invoiceHeader, '测试单位');
  assert.equal(ctxDetail.artifacts.length, 1);

  // 3. orders.export
  const runExport = path.join(dir, 'run-export'); fs.mkdirSync(runExport); process.chdir(runExport);
  const ctxExport = makeMockContext((handle, input) => {
    if (handle === 'h-id') return who;
    assert.equal(input.method, 'json');
    assert.equal(input.path, '/pay_notify/exportOrderList');
    return { errno: 0, identity: who, data: 'https://cos.example/orders-225.xlsx' };
  });
  const exportOut = await mod['orders.export'](
    { target: { shId: '225', branchId: '0' }, identity: { adminId: '6730324780572664537' }, args: {} },
    { schemaVersion: 1 },
    ctxExport
  );
  assert.equal(exportOut.executionBoundary, 'isolated');
  assert.equal(exportOut.data.exportUrl, 'https://cos.example/orders-225.xlsx');
  assert.equal(ctxExport.artifacts.length, 1);

  // 4. Rejects frozen service identity mismatch before issuing read request
  const runMismatch = path.join(dir, 'run-mismatch'); fs.mkdirSync(runMismatch); process.chdir(runMismatch);
  const ctxMismatch = makeMockContext(handle => {
    if (handle === 'h-id') return { shId: '999', branchId: '0', adminId: '6730324780572664537' };
    throw new Error('must not send read on mismatched identity');
  });
  await assert.rejects(
    mod['orders.list']({ target: { shId: '225', branchId: '0' }, identity: { adminId: '6730324780572664537' }, args: { page: 1, size: 10 } }, {}, ctxMismatch),
    /冻结服务身份与输入目标/
  );
  assert.equal(ctxMismatch.calls.length, 1);
});
