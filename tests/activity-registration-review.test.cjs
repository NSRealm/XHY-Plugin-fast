'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {main} = require('../activity-registration-review-cli.cjs');
const {backend, identity, activityId, signUpId, requestId, selectedFormId, paths, input, auditPending} =
  require('./helpers/activity-registration-review-backend.cjs');

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-registration-review-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true, maxRetries: 8, retryDelay: 100}));
  return dir;
}

function fixture(t, options = {}) {
  const dir = temporary(t);
  const state = backend(options);
  const out = path.join(dir, 'report.json');
  return {...state, out, async invoke(command, args) {
    const source = path.join(dir, 'input.json');
    save(source, input(args));
    return main([command, '--input', source, '--out', out], state.deps);
  }};
}

test('review list preserves application status and actions returned under the pending filter', async t => {
  const state = fixture(t);
  const summary = await state.invoke('list', {keyword: '测试 + &', keyType: 2});
  assert.deepEqual(summary, {status: 'complete', out: state.out, activityId, signUpId, auditStatus: 0, page: 1, size: 20, total: 2, rowCount: 2});
  assert.deepEqual(state.calls, [paths.activity, paths.config, paths.list]);
  assert.equal(state.paramsSeen[0].keyword, '测试 + &');
  assert.equal(state.paramsSeen[0].keyType, '2');
  assert.deepEqual(read(state.out).result.list, state.pending);
  assert.ok(!JSON.stringify(summary).includes('本地合成申请人'));
  const rejected = fixture(t);
  assert.equal((await rejected.invoke('list', {auditStatus: -1})).total, 0);
});

test('review detail finds the scoped application across pages and retains its original form ID', async t => {
  const state = fixture(t);
  const summary = await state.invoke('detail', {requestId});
  assert.deepEqual(summary, {status: 'complete', out: state.out, activityId, signUpId, requestId, pageFound: 2,
    formId: selectedFormId, auditStatus: -1, cancelStatus: -2, participantCount: 1});
  assert.deepEqual(state.calls, [paths.activity, paths.config, paths.list, paths.list, paths.detail]);
  assert.deepEqual(state.paramsSeen.map(params => [params.page, params.size, params.auditStatus]), [['1', '50', ''], ['2', '50', '']]);
  assert.deepEqual(read(state.out).result, {request: state.selected, detail: state.detail});
  const empty = fixture(t, {emptyUsers: true});
  assert.equal((await empty.invoke('detail', {requestId})).participantCount, 0);
});

test('an out-of-scope request cannot be resolved, and inconsistent detail cannot enter a report', async t => {
  const foreignList = fixture(t, {foreignList: true});
  await assert.rejects(foreignList.invoke('list'), {code: 'SCOPE_MISMATCH'});
  assert.equal(fs.existsSync(foreignList.out), false);
  for (const options of [{missing: true}, {foreignDetail: true}, {foreignUser: true}]) {
    const state = fixture(t, options);
    await assert.rejects(state.invoke('detail', {requestId}), {code: 'SCOPE_MISMATCH'});
    assert.equal(state.calls.includes(paths.detail), !options.missing);
    assert.equal(fs.existsSync(state.out), false);
  }
});

test('duplicate requests, count drift and short pages stop detail resolution before sending the detail call', async t => {
  for (const options of [{duplicate: true}, {changedTotal: true}, {shortPage: true}]) {
    const state = fixture(t, options);
    await assert.rejects(state.invoke('detail', {requestId}), {code: 'RESPONSE_INVALID'});
    assert.equal(state.calls.includes(paths.detail), false);
    assert.equal(fs.existsSync(state.out), false);
  }
});

test('audit preview binds the candidate form to the scoped pending request and preserves the payment state', async t => {
  for (const [auditStatus, note] of [[1, '同意 + &'], [-1, '']]) {
    const state = fixture(t, auditPending);
    const summary = await state.invoke('audit-preview', {requestId, auditStatus, note});
    assert.deepEqual(state.calls, [paths.activity, paths.config, paths.list, paths.list, paths.detail]);
    assert.deepEqual(summary, {status: 'complete', out: state.out, activityId, signUpId, requestId, pageFound: 2,
      formId: selectedFormId, auditStatus: 0, cancelStatus: -2, participantCount: 1, targetAuditStatus: auditStatus,
      totalFee: '0.01', payStatus: 1, refundStatus: 0});
    const {result} = read(state.out);
    assert.deepEqual(result.submission, {method: 'POST', path: '/signUp/auditRequest', encoding: 'form',
      params: {shId: identity.shId, requestId, auditStatus, note}});
    assert.equal(result.warnings.length, auditStatus === -1 ? 1 : 0);
    assert.ok(!JSON.stringify(summary).includes('同意 + &'));
    assert.ok(!JSON.stringify(result).includes('本地合成人员'));
  }
});

test('audit preview distinguishes cancellation, completed applications and disagreeing readback', async t => {
  const cancellation = fixture(t, {auditRow: {auditStatus: 0, cancelStatus: 0}, auditDetail: {auditStatus: 0, cancelStatus: 0}});
  const completed = fixture(t);
  const drift = fixture(t, {auditRow: auditPending.auditRow});
  for (const [state, code] of [[cancellation, 'SCOPE_MISMATCH'], [completed, 'SCOPE_MISMATCH'], [drift, 'RESPONSE_INVALID']]) {
    await assert.rejects(state.invoke('audit-preview', {requestId, auditStatus: 1}), {code});
    assert.equal(fs.existsSync(state.out), false);
    assert.deepEqual(state.calls, [paths.activity, paths.config, paths.list, paths.list, paths.detail]);
  }
  await assert.rejects(main(['audit-preview', '--submit']), {code: 'ERR_PARSE_ARGS_UNKNOWN_OPTION'});
});

test('installed list, detail and audit preview verify the report and expose scoped summaries', {timeout: 90000}, async t => {
  const dir = temporary(t);
  const moduleId = 'activity.registrations.review';
  const {createInstalledActivityRunner, adaptLegacyBackendDeps} = require('./helpers/activity-native-runner.cjs');
  const runner = await createInstalledActivityRunner(dir);
  const operations = {list: {}, detail: {requestId}, 'audit-preview': {requestId, auditStatus: -1, note: '本地合成备注'}};
  for (const [op, args] of Object.entries(operations)) {
    const state = backend(op === 'audit-preview' ? auditPending : undefined);
    const status = await runner.runOperation('registration.review.' + op, input(args), adaptLegacyBackendDeps(state.deps));
    assert.equal(status.status, 'completed');
    assert.equal(status.cleanupStatus, 'verified');
    assert.equal(status.output.executionBoundary, 'isolated');
    assert.equal(status.output.capabilityId, moduleId + '.' + (op === 'audit-preview' ? 'audit.preview' : op));
    assert.deepEqual(status.output.identity, identity);
    const data = status.output.data;
    assert.equal(data.signUpId, signUpId);
    if (op === 'list') {
      assert.equal(data.rowCount, 2);
      assert.equal(data.auditStatus, 0);
    } else {
      assert.equal(data.requestId, requestId);
      assert.equal(data.pageFound, 2);
      assert.equal(data.formId, selectedFormId);
    }
    if (op === 'audit-preview') {
      assert.equal(data.auditStatus, 0);
      assert.equal(data.targetAuditStatus, -1);
      assert.equal(data.totalFee, '0.01');
      assert.equal(read(data.reportFile).result.submission.params.note, args.note);
    }
    assert.equal(createHash('sha256').update(fs.readFileSync(data.reportFile)).digest('hex'), data.reportSha256);
    assert.ok(!JSON.stringify(data).includes('本地合成'));
  }
});
