'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.resolve(__dirname, '..');
const sharedInput = { target: { shId: '455' }, identity: { adminId: '42' }, args: { page: 1, size: 10 } };
const item = keyword => ({ key: keyword, input: { args: { keyword } } });
const request = { domain: 'invoice', operation: 'orders.list', sharedInput, waitMs: 0 };

async function setup(t, stub) {
  const { XhyBatchStore } = await import('../dsh-plugin/src/batch-store.mjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-batch-test-'));
  const taskStore = {
    dataDir, repoRoot: root,
    async ensureDomainInstalled() { return { moduleId: 'invoice', version: '2.1.6' }; },
    async getSubmissionTask() { return null; },
    ...stub,
  };
  const store = new XhyBatchStore({ taskStore, pollMs: 10 });
  t.after(async () => {
    store.close();
    while (store.active.size) await delay(10);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return { store, dataDir };
}

async function until(fn, check, timeout = 4000) {
  const untilAt = Date.now() + timeout;
  let value;
  do {
    value = await fn();
    if (check(value)) return value;
    await delay(15);
  } while (Date.now() < untilAt);
  assert.fail('unexpected batch state: ' + JSON.stringify(value));
}

test('batch rejects writes, oversize input, different identity and unauthorized output destinations before dispatch', async t => {
  const { store, dataDir } = await setup(t, { submitTask: () => assert.fail('must not dispatch') });
  await assert.rejects(store.submitBatchRead({ ...request, operation: 'orders.mark-invoiced', items: [item('a')] }),
    { code: 'XHY_BATCH_WRITE_FORBIDDEN' });
  await assert.rejects(store.submitBatchRead({ ...request, items: Array.from({ length: 101 }, () => item('a')) }),
    { code: 'XHY_BATCH_INPUT' });
  await assert.rejects(store.submitBatchRead({ ...request, items: [{ input: { target: { shId: '999' } } }] }),
    { code: 'XHY_BATCH_INPUT' });
  await assert.rejects(store.submitBatchRead({ ...request, items: [item('a')], outputFile: path.join(dataDir, 'runs', 'a.json') }),
    { code: 'XHY_BATCH_OUTPUT_PATH' });
  assert.equal(fs.existsSync(store.root), false);
});

test('100-item batch returns promptly and cancels submissions whose acceptance arrives after cancellation', async t => {
  const dispatched = [];
  const cancelled = [];
  const gate = Promise.withResolvers();
  const completed = new Set();
  const { store } = await setup(t, {
    async submitTask(args) {
      const index = dispatched.length;
      dispatched.push(index);
      assert.equal(args.readonly, true);
      assert.equal(args.input.args.size, 10);
      const [batchId] = args.submissionId.split('-item-');
      const persisted = JSON.parse(fs.readFileSync(path.join(store.root, batchId + '.json'), 'utf8'));
      assert.equal(persisted.items[index].status, 'submitting');
      assert.equal(persisted.items[index].submissionId, args.submissionId);
      await gate.promise;
      return { task: { taskId: 'task-' + index, runDir: 'run-' + index, status: 'running' } };
    },
    async getTaskStatus(id) { return { status: completed.has(id) ? 'cancelled' : 'running' }; },
    async cancelTask(id) { cancelled.push(id); return { cancellation: 'requested' }; },
  });
  try {
    const start = performance.now();
    const batch = await store.submitBatchRead({ ...request, waitMs: 500, items: Array.from({ length: 100 }, (_, i) => item(String(i))) });
    assert.equal(batch.status, 'running');
    assert.ok(performance.now() - start < 3500);
    assert.equal(batch.counts.queued, 96);
    assert.equal(batch.items.length, 50);
    const requestCancel = await store.cancelBatch(batch.batchId);
    assert.equal(requestCancel.status, 'cancelling');
    assert.equal(requestCancel.counts.cancelled, 96);
    gate.resolve();
    const ack = await until(() => store.getBatchStatus(batch.batchId), () => cancelled.length === 4);
    assert.equal(ack.status, 'cancelling');
    assert.equal(ack.counts.running, 4);
    assert.deepEqual(cancelled.sort(), ['run-0', 'run-1', 'run-2', 'run-3']);
    for (const id of cancelled) completed.add(id);
    const final = await until(() => store.getBatchStatus(batch.batchId), batch => batch.status === 'cancelled');
    assert.equal(final.counts.cancelled, 100);
    assert.equal(dispatched.length, 4);
    assert.ok(final.items.slice(0, 4).every(row => row.cancelResult.cancellation === 'requested'));
    assert.equal((await store.getBatchStatus(batch.batchId, { includeItems: false })).items, undefined);
  } finally { gate.resolve(); }
});

test('one item failure preserves successful results and produces the bounded aggregate file', async t => {
  const { store, dataDir } = await setup(t, {
    async submitTask({ input }) {
      if (input.args.keyword === 'bad') throw Object.assign(new Error('fixture failure'), { code: 'fixture' });
      return { task: { taskId: input.args.keyword, status: 'completed', output: { data: { total: 1, rows: ['found'] } } } };
    },
  });
  const file = path.join(dataDir, 'batch-exports', 'result.json');
  const result = await store.submitBatchRead({
    ...request, waitMs: 2000, maxConcurrency: 1, items: [item('a'), item('bad'), item('b')], outputFile: file, pickFields: ['data.total'],
  });
  assert.equal(result.status, 'partial_failed');
  assert.equal(result.counts.completed, 2);
  assert.equal(result.items[1].error.code, 'fixture');
  assert.deepEqual(result.items[2].output, { 'data.total': 1 });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).batchId, result.batchId);
  await assert.rejects(store.submitBatchRead({ ...request, items: [item('b')], outputFile: file }), { code: 'XHY_BATCH_OUTPUT_PATH' });
});

test('restart correlates a durable submission that has no recorded task ID and leaves queued items undispatched', async t => {
  const batchId = 'batch-' + randomUUID();
  let status = 'running';
  const { store } = await setup(t, {
    async submitTask() { assert.fail('recovery must not dispatch'); },
    async getSubmissionTask(id) {
      assert.equal(id, batchId + '-item-0');
      return { taskId: 'known-task', runDir: 'known-dir', status };
    },
    async getTaskStatus(id) { assert.equal(id, 'known-dir'); return { status }; },
    async cancelTask(id) { assert.equal(id, 'known-dir'); return { cancellation: 'requested' }; },
  });
  fs.mkdirSync(store.root);
  fs.writeFileSync(path.join(store.root, batchId + '.json'), JSON.stringify({
    batchId, domain: 'invoice', operation: 'orders.list', status: 'running', fields: [],
    items: ['submitting', 'queued'].map((status, index) => ({ index, status, submissionId: batchId + '-item-' + index })),
  }));
  const result = await store.cancelBatch(batchId);
  assert.equal(result.status, 'cancelling');
  assert.equal(result.items[0].taskId, 'known-task');
  assert.equal(result.items[0].cancelResult.cancellation, 'requested');
  assert.equal(result.items[1].status, 'cancelled');
  status = 'cancelled';
  assert.equal((await store.getBatchStatus(batchId)).status, 'cancelled');
});

test('batch requests cancellation before running and retries until the original task acknowledges', async t => {
  const batchId = 'batch-' + randomUUID();
  const statuses = ['accepted', 'acceptance-unknown', 'prepared', 'running'];
  const tasks = statuses.map((status, index) => ({ status, taskId: 'task-' + index, runDir: 'run-' + index }));
  const attempts = tasks.map(() => 0);
  const find = id => tasks.findIndex(task => task.runDir === id);
  const { store } = await setup(t, {
    async submitTask() { assert.fail('cancellation must never dispatch queued tasks'); },
    async getSubmissionTask(id) {
      assert.equal(id, batchId + '-item-1');
      return tasks[1];
    },
    async getTaskStatus(id) { return tasks[find(id)]; },
    async cancelTask(id) {
      const index = find(id);
      assert.notEqual(index, -1);
      attempts[index]++;
      if (tasks[index].status !== 'running') return { status: tasks[index].status };
      if (index === 3 && attempts[index] === 1) throw Object.assign(new Error('control pipe not ready'), { code: 'EPIPE' });
      return { cancellation: 'requested' };
    },
  });
  fs.mkdirSync(store.root);
  fs.writeFileSync(path.join(store.root, batchId + '.json'), JSON.stringify({
    batchId, domain: 'invoice', operation: 'orders.list', status: 'running', fields: [],
    items: [...tasks, { status: 'queued' }].map((task, index) => ({ ...task, index, submissionId: batchId + '-item-' + index })),
  }));

  const first = await store.cancelBatch(batchId);
  assert.equal(first.status, 'cancelling');
  assert.deepEqual(attempts, [1, 1, 1, 1]);
  assert.equal(first.items[1].cancelResult.status, 'acceptance-unknown');
  assert.equal(first.items[3].cancelResult.error.code, 'EPIPE');
  assert.equal(first.items[4].status, 'cancelled');

  for (const task of tasks) task.status = 'running';
  const acknowledged = await store.getBatchStatus(batchId);
  assert.equal(acknowledged.status, 'cancelling');
  assert.ok(acknowledged.items.slice(0, 4).every(row => row.cancelResult.cancellation === 'requested'));
  await store.getBatchStatus(batchId);
  assert.deepEqual(attempts, [2, 2, 2, 2]);

  for (const task of tasks) task.status = 'cancelled';
  const final = await store.getBatchStatus(batchId);
  assert.equal(final.status, 'cancelled');
  assert.equal(final.counts.cancelled, 5);
});
