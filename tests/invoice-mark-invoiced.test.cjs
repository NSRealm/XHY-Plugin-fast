'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Ajv = require('ajv/dist/2020').default;

const root = path.resolve(__dirname, '..');
const worker = import('../plugins/invoice/module/handlers/invoice-mark-invoiced/worker.mjs');
const request = args => ({ target: { shId: '455' }, identity: { adminId: '42' }, args });
const frozen = { shId: '455', branchId: '0', adminId: '42' };
const orderId = '9223372036854775801';
const row = (outTradeNo, id = orderId, overrides = {}) => ({
  id, outTradeNo, shId: '455', branchId: '0', payStatus: 1, invoiceStatus: 0, ...overrides,
});
const validOrder = row('READY');
const version = require('../plugins/invoice/module/module.json').version;
function accepted(params, rows) {
  const invoiceVerification = params.invoiceSelection.map(({ notifyId, outTradeNo }) => {
    const invoiceStatus = rows.find(row => row.id === notifyId).invoiceStatus;
    return { notifyId, outTradeNo, invoiceStatus, verified: invoiceStatus === 1 };
  });
  return { output: { errno: 0, invoiceVerification }, receipt: { outcome: 'accepted',
    verification: invoiceVerification.every(order => order.verified) ? 'passed' : 'failed' } };
}

function mockInvoice(rows, onWrite = () => assert.fail('write must not run'), principal = frozen) {
  const writes = [];
  const reads = [];
  const ledger = new Map();
  const locks = new Map();
  const grants = ['xhy.identity/v1', 'xhy.admin.read/v1', 'xhy.admin.write/v1', 'xhy.admin.ledger/v1'];
  return {
    writes, reads, ledger, locks,
    services: grants.map(name => ({ interface: name, serviceHandle: name })),
    async service(handle, params, effectId) {
      if (handle === 'xhy.identity/v1') return { output: principal };
      if (handle === 'xhy.admin.read/v1') {
        assert.equal(params.path, '/pay_notify/orderList');
        assert.equal(params.params.shId, '455');
        reads.push(params);
        const selected = rows.filter(order => !params.params.outTradeNo || order.outTradeNo === params.params.outTradeNo);
        return { output: { errno: 0, data: { list: selected, total: selected.length } } };
      }
      if (handle === 'xhy.admin.write/v1') {
        assert.equal(effectId, 'invoice-mark-invoiced');
        writes.push(params);
        return onWrite(params, rows);
      }
      const { namespace, key, lockToken, entry } = params;
      if (params.action === 'acquire') {
        const id = namespace + '/' + key;
        assert.ok(!locks.has(id));
        locks.set(id, true);
        return { output: { lockToken: id, existing: ledger.get(id) ?? null } };
      }
      assert.ok(locks.has(lockToken));
      if (params.action === 'put') ledger.set(lockToken, entry);
      if (params.action === 'release') locks.delete(lockToken);
      return { output: {} };
    },
  };
}

test('invoice previews exact pending orders and blocks missing, already issued, foreign or unpaid orders', async () => {
  const { preview, mark } = await worker;
  const context = mockInvoice([
    validOrder, row('ISSUED', '2', { invoiceStatus: 1 }), row('FOREIGN', '3', { shId: '999' }),
    row('UNPAID', '4', { payStatus: 0 }), row('LOSSY', Number.MAX_SAFE_INTEGER + 1),
    row('NOT_NEEDED', '5', { invoiceStatus: -1 }),
  ]);
  const result = await preview(request({ outTradeNos: ['READY', 'ISSUED', 'MISSING', 'FOREIGN', 'UNPAID', 'LOSSY', 'NOT_NEEDED'] }), {}, context);
  assert.equal(result.status, 'blocked');
  assert.deepEqual(result.orders.map(order => order.eligible), [true, false, false, false, false, false, false]);
  assert.ok(result.orders.slice(1).every(order => order.reason));
  assert.equal(result.orders[0].notifyId, orderId);
  assert.equal(result.orders.at(-1).invoiceStatus, -1);
  assert.equal(result.orders.at(-1).requiresApproval, true);
  assert.match(result.orders.at(-1).reason, /无需开票/);
  assert.equal((await mark(request({ outTradeNos: ['READY'], dryRun: true }), {}, context)).status, 'preview');
  assert.equal((await mark(request({ outTradeNos: ['READY', 'NOT_NEEDED'], dryRun: true }), {}, context)).status, 'approvalRequired');
  assert.equal((await mark(request({ outTradeNos: ['UNPAID', 'NOT_NEEDED'], dryRun: false }), {}, context)).status, 'blocked');
  assert.equal(context.writes.length, 0);
  assert.equal(context.ledger.size, 0);
  await assert.rejects(preview(request({ notifyIds: [orderId] }), {}, mockInvoice([validOrder], undefined, { ...frozen, shId: '999' })),
    /冻结服务身份/);
});

test('invoice ledger records the selection before sending and rejects overlapping orders or reused batch keys', async () => {
  const { mark } = await worker;
  const rows = [{ ...validOrder }, row('SECOND', '2'), row('THIRD', '3')];
  const context = mockInvoice(rows, (params, orders) => {
    assert.deepEqual(params, {
      method: 'form', path: '/pay_notify/batchInvoice', params: { shId: '455', notifyIds: '2,' + orderId },
      invoiceSelection: [
        { notifyId: orderId, outTradeNo: 'READY', invoiceStatus: 0 },
        { notifyId: '2', outTradeNo: 'SECOND', invoiceStatus: 0 },
      ],
    });
    assert.deepEqual([...context.ledger.values()].map(record => record.status), ['pending', 'pending', 'pending']);
    orders[0].invoiceStatus = 1;
    orders[1].invoiceStatus = 1;
    return accepted(params, orders);
  });
  const result = await mark(request({ notifyIds: [orderId, '2'], dryRun: false, batchKey: 'fixture-batch' }), {}, context);
  assert.equal(result.status, 'verified');
  assert.equal(result.writeAccepted, true);
  assert.equal(result.businessVerified, true);
  for (const order of result.orders) assert.equal(order.verified, true);
  for (const entry of context.ledger.values()) assert.equal(entry.status, 'verified');
  assert.equal(context.locks.size, 0);
  // Even if a subsequent read shows stale pending status, no second write is dispatched.
  rows[0].invoiceStatus = rows[1].invoiceStatus = 0;
  for (const args of [
    { notifyIds: ['2', orderId], batchKey: 'fixture-batch' },
    { notifyIds: [orderId, '3'] },
    { notifyIds: ['3'], batchKey: 'fixture-batch' },
  ]) assert.equal((await mark(request({ ...args, dryRun: false }), {}, context)).status, 'blocked');
  assert.equal(context.writes.length, 1);
});

test('invoice distinguishes an accepted write from unverified business state and leaves unknown sends blocked', async () => {
  const { mark } = await worker;
  const input = request({ outTradeNos: ['READY'], dryRun: false });
  const stale = mockInvoice([validOrder], accepted);
  const observed = await mark(input, {}, stale);
  assert.equal(observed.status, 'needsReview');
  assert.equal(observed.writeAccepted, true);
  assert.equal(observed.businessVerified, false);
  assert.equal(observed.orders[0].verified, false);
  assert.equal(stale.reads.length, 1);
  assert.equal((await mark(input, {}, stale)).status, 'blocked');
  assert.equal(stale.writes.length, 1);

  const uncertain = mockInvoice([validOrder], () => { throw new Error('fixture transport timeout'); });
  const lost = await mark(input, {}, uncertain);
  assert.equal(lost.status, 'needsReview');
  assert.equal(lost.writeAccepted, null);
  assert.equal(lost.businessVerified, false);
  assert.equal((await mark(input, {}, uncertain)).status, 'blocked');
  assert.equal(uncertain.writes.length, 1);
});

test('invoice permits an explicit later attempt only when the broker proved the first request was not sent', async () => {
  const { mark } = await worker;
  const context = mockInvoice([{ ...validOrder }], (params, rows) => {
    if (context.writes.length === 1) {
      throw Object.assign(new Error('fixture broker precheck'), { receipt: { outcome: 'not_sent', effectId: 'invoice-mark-invoiced' } });
    }
    rows[0].invoiceStatus = 1;
    return accepted(params, rows);
  });
  const input = request({ notifyIds: [orderId], dryRun: false });
  assert.equal((await mark(input, {}, context)).status, 'blocked');
  assert.equal((await mark(input, {}, context)).businessVerified, true);
  assert.equal(context.writes.length, 2);
});

test('invoice passes the preflight status to the host and can be submitted again after the user declines', async () => {
  const { mark } = await worker;
  const reason = '未取得本批订单的对话授权。';
  const context = mockInvoice([row('NOT_NEEDED', '5', { invoiceStatus: '-1' })], (payload, rows) => {
    assert.deepEqual(payload.invoiceSelection, [{ notifyId: '5', outTradeNo: 'NOT_NEEDED', invoiceStatus: -1 }]);
    if (context.writes.length === 1) return { output: { status: 'blocked', reason }, receipt: { outcome: 'not_sent' } };
    rows[0].invoiceStatus = 1;
    return accepted(payload, rows);
  });
  const input = request({ outTradeNos: ['NOT_NEEDED'], dryRun: false });
  const denied = await mark(input, {}, context);
  assert.equal(denied.status, 'blocked');
  assert.equal(denied.reason, reason);
  assert.equal(denied.writeAccepted, false);
  assert.equal([...context.ledger.values()][0].status, 'not_sent');
  const verified = await mark(input, {}, context);
  assert.equal(verified.businessVerified, true);
  assert.deepEqual(verified.orders[0], { notifyId: '5', outTradeNo: 'NOT_NEEDED', eligible: true, invoiceStatus: 1, verified: true });
});

test('DSH invoice default and dryRun requests run the read-only preflight, with stable distinct submission IDs', async t => {
  const { XhyTaskStore } = await import('../dsh-plugin/src/task-store.mjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-invoice-preview-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const { preview } = await worker;
  const calls = [];
  const tasks = new XhyTaskStore({ dataDir, repoRoot: root, runFramework: async args => {
    const value = flag => args[args.indexOf(flag) + 1];
    assert.equal(value('--operation'), 'orders.mark-invoiced.preview');
    const input = JSON.parse(fs.readFileSync(value('--input'), 'utf8'));
    assert.equal(input.args.dryRun, true);
    calls.push(value('--submission-id'));
    return {
      acceptance: 'accepted', taskId: 'preview-id', runDir: value('--run-dir'), submissionId: value('--submission-id'),
      state: { status: 'completed', output: await preview(input, {}, mockInvoice([validOrder])) },
    };
  } });
  tasks.ensureDomainInstalled = async () => ({ moduleId: 'invoice', version });
  tasks.buildProfile = async (_domain, options) => {
    assert.equal(options.readonly, true);
    return {};
  };
  for (const flags of [{ submit: false, dryRun: false }, { submit: true, dryRun: true }]) {
    const result = await tasks.submitTask({
      domain: 'invoice', operation: 'orders.mark-invoiced', submissionId: 'approve-42',
      submit: flags.submit, readonly: true, input: request({ outTradeNos: ['READY'], dryRun: flags.dryRun }),
    });
    assert.equal(result.preview, true);
    assert.equal(result.executed, false);
    assert.equal(result.task.effect, 'externalRead');
    assert.equal(result.task.output.orders[0].eligible, true);
  }
  assert.equal(calls[0], calls[1]);
  assert.notEqual(calls[0], 'approve-42');
  await assert.rejects(tasks.submitTask({
    domain: 'invoice', operation: 'orders.mark-invoiced',
    submit: true, readonly: true, input: request({ outTradeNos: ['READY'], dryRun: false }),
  }), { code: 'XHY_READONLY_BLOCKED' });
});

test('invoice schemas require one selector, retain long ID strings and accept the reported preflight result', async () => {
  const ajv = new Ajv({ strict: true });
  const input = ajv.compile(require('../plugins/invoice/module/schemas/orders.mark-invoiced.input.json'));
  const output = ajv.compile(require('../plugins/invoice/module/schemas/orders.mark-invoiced.output.json'));
  const form = ajv.compile(require('../contracts/schemas/invoice-mark-invoiced.input.json'));
  assert.equal(input(request({ outTradeNos: ['READY'], notifyIds: [orderId] })), false);
  assert.equal(input(request({ notifyIds: [orderId, orderId] })), false);
  assert.equal(input(request({ notifyIds: [Number(orderId)] })), false);
  assert.equal(input(request({ notifyIds: [orderId], approved: true })), false);
  assert.equal(input(request({ notifyIds: [orderId] })), true);
  assert.equal(form({ shId: '455', notifyIds: orderId + ',2' }), true);
  assert.equal(form({ shId: '455', notifyIds: orderId + ', 2' }), false);
  const { preview } = await worker;
  assert.equal(output(await preview(request({ notifyIds: [orderId] }), {}, mockInvoice([validOrder]))), true);
  assert.equal(output(await preview(request({ notifyIds: [orderId] }), {}, mockInvoice([{ ...validOrder, invoiceStatus: '-1' }]))), true);
});

test('the DSH submit tool asks in the calling chat before launching a write for status -1', async t => {
  const { createXhyTools } = await import('../dsh-plugin/src/tools.mjs');
  const { XhyTaskStore } = await import('../dsh-plugin/src/task-store.mjs');
  const { preview } = await worker;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-invoice-chat-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const calls = [];
  const rows = [{ ...validOrder }, row('NOT_NEEDED', '5', { invoiceStatus: -1 })];
  const tasks = new XhyTaskStore({ dataDir, repoRoot: root, runFramework: async (args, options) => {
    const value = flag => args[args.indexOf(flag) + 1];
    const operation = value('--operation');
    const input = JSON.parse(fs.readFileSync(value('--input'), 'utf8'));
    calls.push({ operation, writeApproval: options.writeApproval });
    const output = operation === 'orders.mark-invoiced.preview' ? await preview(input, {}, mockInvoice(rows)) : {};
    return {
      acceptance: 'accepted', taskId: value('--submission-id'), runDir: value('--run-dir'), submissionId: value('--submission-id'),
      state: { status: 'completed', cleanupStatus: 'verified', output },
    };
  } });
  tasks.ensureDomainInstalled = async () => ({ moduleId: 'invoice', version });
  tasks.buildProfile = async () => ({});
  const agent = {};
  let decision = 'rejected';
  const prompts = [];
  const tool = createXhyTools({ taskStore: tasks, repoRoot: root, batchStore: {}, requestApproval: async prompt => {
    prompts.push(prompt);
    return decision;
  } }).find(item => item.name === 'xhy_task_submit');
  const args = { domain: 'invoice', operation: 'orders.mark-invoiced', submit: true,
    input: request({ outTradeNos: ['READY', 'NOT_NEEDED'], dryRun: false }) };
  const exec = { agent, callId: 'invoice-chat-call', signal: new AbortController().signal };
  for (const outcome of ['rejected', 'cancelled', 'unavailable']) {
    decision = outcome;
    const stopped = await tool.execute(args, exec);
    assert.equal(stopped.executed, false);
    assert.equal(stopped.task.output.status, 'approvalRequired');
    assert.match(stopped.message, /未取得对话授权/);
  }
  assert.ok(calls.every(call => call.operation === 'orders.mark-invoiced.preview' && !call.writeApproval));
  assert.equal(fs.existsSync(path.join(dataDir, 'approvals')), false);
  assert.equal(prompts.length, 3);
  assert.equal(prompts[0].agent, agent);
  assert.equal(prompts[0].callId, 'invoice-chat-call');
  assert.equal(prompts[0].toolName, 'xhy_task_submit');
  assert.match(prompts[0].reason, /协会 455.*管理员 42/);
  assert.match(prompts[0].reason, /待开票（0）.*READY.*9223372036854775801/);
  assert.match(prompts[0].reason, /无需开票（-1）.*NOT_NEEDED.*记录 5/);

  decision = 'allowed-once';
  const approved = await tool.execute(args, exec);
  assert.equal(approved.executed, true);
  assert.equal(calls.at(-1).operation, 'orders.mark-invoiced');
  const { approvalId, recordDigest } = calls.at(-1).writeApproval;
  const record = JSON.parse(fs.readFileSync(path.join(dataDir, 'approvals', approvalId + '.json'), 'utf8'));
  assert.equal(record.approvedBy, 'dsh-approval');
  assert.equal(record.submissionId, approved.accepted.submissionId);
  assert.equal(record.contractId, 'admin.invoice.mark-invoiced.v1');
  assert.match(record.canonicalParamsDigest, /^[a-f0-9]{64}$/);
  assert.match(record.targetDigest, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(approved).includes(recordDigest), false);

  const { createApiHandler, createSseHub } = await import('../dsh-plugin/src/http-api.mjs');
  const http = require('node:http');
  const hub = createSseHub();
  const server = http.createServer(createApiHandler({ taskStore: tasks, sseHub: hub, batchStore: {} }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { hub.close(); return new Promise(resolve => server.close(resolve)); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/xhy-admin/tasks/submit`, {
    method: 'POST', body: JSON.stringify({ ...args, writeApproval: calls.at(-1).writeApproval, approvalId }),
  });
  assert.equal(response.status, 200);
  const attempted = await response.json();
  assert.equal(attempted.executed, false);
  assert.equal(attempted.task.output.status, 'approvalRequired');
  assert.equal(calls.at(-1).operation, 'orders.mark-invoiced.preview');
  assert.equal(calls.at(-1).writeApproval, undefined);

  await tool.execute({ ...args, input: request({ outTradeNos: ['READY'], dryRun: false }) }, exec);
  assert.equal(prompts.length, 4);
  assert.equal(calls.at(-1).operation, 'orders.mark-invoiced');
  assert.equal(calls.at(-1).writeApproval, undefined);
});
