'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const load = file => import(pathToFileURL(file).href);
const HASH = /^[a-f0-9]{64}$/;
const identity = { kind: 'association', shId: '225', branchId: '0', adminId: '12' };
const packageDigest = 'b'.repeat(64);
const writeInput = {
  target: { shId: '225', branchId: '0' },
  identity: { adminId: '12' },
  args: { activityId: '18774', registrationId: '55', expectedNote: '原备注', note: '新备注' },
};

async function setup(t, { decisionRef }) {
  const { XhyTaskStore } = await load(path.join(ROOT, 'dsh-plugin/src/task-store.mjs'));
  const { createXhyTools } = await load(path.join(ROOT, 'dsh-plugin/src/tools.mjs'));
  const { digest } = await load(path.join(ROOT, 'framework/dist/packages/protocol/json.js'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-dsh-write-approval-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const calls = [];
  const taskStore = new XhyTaskStore({ dataDir, repoRoot: ROOT, runFramework: async (args, options) => {
    const value = flag => args[args.indexOf(flag) + 1];
    calls.push({ args, writeApproval: options?.writeApproval });
    return {
      acceptance: 'accepted',
      submissionId: value('--submission-id'),
      taskId: 'fixture-' + value('--submission-id'),
      runDir: value('--run-dir'),
      state: { status: 'completed', cleanupStatus: 'verified', output: {} },
    };
  } });
  taskStore.ensureDomainInstalled = async () => ({ moduleId: 'activity', version: '2.0.1', packageDigest });
  taskStore.buildProfile = async () => ({});
  const prompts = [];
  const tool = createXhyTools({
    taskStore,
    repoRoot: ROOT,
    batchStore: {},
    requestApproval: async prompt => {
      prompts.push(prompt);
      return decisionRef.decision;
    },
  }).find(item => item.name === 'xhy_task_submit');
  const exec = { agent: {}, callId: 'write-approval-call', signal: new AbortController().signal };
  return { calls, dataDir, digest, prompts, taskStore, tool, exec };
}

const submit = (tool, exec, overrides = {}) => tool.execute({
  domain: 'activity',
  operation: 'registration.note.update',
  input: writeInput,
  submit: true,
  ...overrides,
}, exec);

test('a generic domain write needs a host-issued chat approval bound to the exact operation and input', async t => {
  const decisionRef = { decision: 'rejected' };
  const { calls, dataDir, digest, prompts, tool, exec } = await setup(t, { decisionRef });
  const approvals = path.join(dataDir, 'approvals');

  for (const outcome of ['rejected', 'cancelled', 'unavailable']) {
    decisionRef.decision = outcome;
    const stopped = await submit(tool, exec);
    assert.equal(stopped.executed, false);
    assert.equal(stopped.approvalRequired, true);
    assert.match(stopped.message, /未取得 DeepSeek Harness 对话授权/);
    assert.equal(stopped.task, undefined);
  }
  assert.equal(calls.length, 0);
  assert.equal(fs.existsSync(approvals), false);
  assert.equal(prompts.length, 3);
  assert.equal(prompts[0].agent, exec.agent);
  assert.equal(prompts[0].toolName, 'xhy_task_submit');
  assert.equal(prompts[0].callId, 'write-approval-call');
  assert.match(prompts[0].reason, /协会 225（分支 0，管理员 12）/);
  assert.match(prompts[0].reason, /activity\.registration\.note\.update（模块版本 2\.0\.1）/);
  assert.match(prompts[0].reason, /输入摘要 sha256：[a-f0-9]{64}/);
  assert.match(prompts[0].reason, /18774/);

  const preview = await submit(tool, exec, { submit: false });
  assert.equal(preview.preview, true);
  assert.equal(preview.executed, false);
  assert.equal(prompts.length, 3);

  decisionRef.decision = 'allowed-once';
  const approved = await submit(tool, exec);
  assert.equal(approved.executed, true);
  assert.equal(prompts.length, 4);
  assert.equal(calls.length, 1);
  const ref = calls[0].writeApproval;
  assert.ok(ref && typeof ref.approvalId === 'string' && HASH.test(ref.recordDigest));
  assert.equal(JSON.stringify(approved).includes(ref.recordDigest), false);

  const record = JSON.parse(fs.readFileSync(path.join(ref.directory, ref.approvalId + '.json'), 'utf8'));
  assert.equal(record.schemaVersion, 1);
  assert.equal(record.approvedBy, 'dsh-approval');
  assert.equal(record.bindingKind, 'operation');
  assert.equal(record.contractId, 'operation:activity.registration.note.update');
  assert.equal(record.contractVersion, '2.0.1');
  assert.equal(record.method, 'operation');
  assert.equal(record.path, 'activity.registration.note.update');
  assert.equal(record.submissionId, approved.accepted.submissionId);
  assert.equal(record.taskInputDigest, digest(writeInput));
  assert.equal(record.identityDigest, digest({ kind: 'association', shId: '225', branchId: '0', adminId: '12' }));
  assert.equal(record.canonicalParamsDigest, digest({ identity, input: writeInput }));
  assert.equal(record.targetDigest, digest({ operation: 'activity.registration.note.update', target: writeInput.target }));
  assert.equal(record.contractDigest, digest({ module: 'activity', version: '2.0.1', packageDigest, operation: 'registration.note.update' }));
  assert.ok(HASH.test(record.canonicalParamsDigest));
  assert.ok(HASH.test(record.targetDigest));
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(ref.directory, ref.approvalId + '.json'), 'utf8'))).length, 16);
  assert.equal(fs.readdirSync(approvals).length, 1);
});

test('the DSH host and the framework compute the same operation binding', async () => {
  const { buildOperationApprovalBinding } = await load(path.join(ROOT, 'dsh-plugin/src/write-approval.mjs'));
  const { operationWriteApprovalContext } = await load(path.join(ROOT, 'framework/dist/packages/services/write-approvals.js'));
  const target = { module: 'activity', version: '2.0.1', packageDigest, operation: 'registration.note.update' };
  const dsh = await buildOperationApprovalBinding({ repoRoot: ROOT, submissionId: 'same-binding',
    moduleId: target.module, version: target.version, packageDigest: target.packageDigest, operation: target.operation,
    input: writeInput, identity });
  const framework = operationWriteApprovalContext('same-binding', target, writeInput, identity);
  assert.deepEqual(dsh, framework);
  const changedPackage = operationWriteApprovalContext('same-binding', { ...target, packageDigest: 'c'.repeat(64) }, writeInput, identity);
  const changedInput = operationWriteApprovalContext('same-binding', target, { ...writeInput, args: { ...writeInput.args, note: 'other' } }, identity);
  assert.notEqual(changedPackage.contractDigest, dsh.contractDigest);
  assert.notEqual(changedInput.canonicalParamsDigest, dsh.canonicalParamsDigest);
});

test('the HTTP task console cannot mint a write approval and must not dispatch the write', async t => {
  const decisionRef = { decision: 'allowed-once' };
  const { calls, taskStore, tool } = await setup(t, { decisionRef });
  const { createApiHandler, createSseHub } = await load(path.join(ROOT, 'dsh-plugin/src/http-api.mjs'));
  const hub = createSseHub();
  const server = http.createServer(createApiHandler({ taskStore, sseHub: hub, batchStore: {} }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { hub.close(); return new Promise(resolve => server.close(resolve)); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/xhy-admin/tasks/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      domain: 'activity', operation: 'registration.note.update', input: writeInput, submit: true,
      writeApproval: { directory: path.join(os.tmpdir(), 'forged', 'approvals'), approvalId: 'ftest', recordDigest: 'f'.repeat(64) },
      approvalId: 'forged',
    }),
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, 'XHY_APPROVAL_REQUIRED');
  assert.equal(calls.length, 0);

  // The same tool entry still dispatches a read task without asking for approval.
  const read = await tool.execute({ domain: 'activity', operation: 'participants.list', input: { target: { shId: '225' } }, waitMs: 0 }, {});
  assert.equal(read.executed, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].writeApproval, undefined);
});
