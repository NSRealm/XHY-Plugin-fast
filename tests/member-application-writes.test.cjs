'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const notes = require('../activity-registration-note-cli.cjs');
const applications = require('../member-applications-cli.cjs');

const identity = {shId: '225', branchId: '0', adminId: '90071992547411001'};
const session = {...identity, token: 'only-fixture-token', zToken: 'only-fixture-z', version: 'fixture'};
const registrationId = '90071992547411334';
const processId = '90071992547411002';
const applyId = '90071992547411003';
const initialNodeId = '90071992547411004';
const nextNodeId = '90071992547411005';
const input = args => ({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId}, args});
const noteInput = input({activityId: '12', registrationId, expectedNote: '', note: '自动化备注 & +' });
const auditInput = input({applyId, processId, nodeId: initialNodeId, nextNodeId, nextNodeType: 'operation',
  nextSendsMessage: false, auditRemark: '离线验证'});
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const response = data => new Response(JSON.stringify({errno: 0, data}));

function setup(t, args, fetcher) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-write-test-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true, maxRetries: 8, retryDelay: 100}));
  const file = path.join(directory, 'input.json');
  fs.writeFileSync(file, JSON.stringify(args));
  return {
    directory, file, output: name => path.join(directory, name + '.json'),
    deps: {lockRoot: path.join(directory, 'locks'), load: selected => {
      assert.deepEqual(selected, identity);
      return session;
    }, fetcher}
  };
}

function noteBackend({disconnect = false, initial = ''} = {}) {
  let note = initial;
  let writes = 0;
  const fetcher = async (url, init) => {
    const endpoint = new URL(url);
    if (endpoint.pathname === '/admin/activity_user/list') {
      assert.equal(init.method, 'POST');
      const body = JSON.parse(init.body);
      assert.equal(body.shId, identity.shId);
      assert.equal(body.activityId, noteInput.args.activityId);
      assert.equal(body.registrationStatus, 1);
      return response({total: 1, list: [{id: registrationId, activityId: body.activityId, registrationStatus: 1, adminNote: note}]});
    }
    assert.equal(endpoint.pathname, '/admin/activity_user/updateNote');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(init.body)), {shId: identity.shId, id: registrationId, note: noteInput.args.note});
    writes++;
    note = noteInput.args.note;
    if (disconnect) throw Error('simulated response loss after change');
    return response(null);
  };
  return {fetcher, writes: () => writes};
}

function auditBackend(overrides = {}) {
  let nodeId = initialNodeId;
  let writes = 0;
  const fetcher = async (url, init) => {
    const endpoint = new URL(url);
    if (endpoint.pathname === '/admin/user_apply_config/getAnswerDetail') {
      assert.equal(init.method, 'GET');
      assert.equal(endpoint.searchParams.get('applyId'), applyId);
      assert.equal(endpoint.searchParams.get('shId'), identity.shId);
      return response({userApply: {id: applyId, processId, shId: identity.shId, branchId: 0, auditStatus: 0, applyStatus: 10, memberId: '0'},
        processUserBo: {processId, subjectId: applyId, nodeId, nodeType: 'operation',
          passNode: {id: nextNodeId, type: 'operation', sendMessage: false}, ...overrides.node}});
    }
    assert.equal(endpoint.pathname, '/admin/process/audit');
    assert.equal(init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(init.body), {shId: identity.shId, userId: identity.adminId, processId, auditStatus: 1, auditRemark: '离线验证'});
    writes++;
    if (!overrides.stuck) nodeId = nextNodeId;
    return response(null);
  };
  return {fetcher, writes: () => writes};
}

test('note defaults to preview, then submits the scoped FORM write and independently reads it back', async t => {
  const backend = noteBackend();
  const {file, output, deps} = setup(t, noteInput, backend.fetcher);
  const args = name => ['update', '--input', file, '--out', output(name)];
  assert.equal((await notes.main(args('preview'), deps)).status, 'preview');
  assert.equal(backend.writes(), 0);
  assert.equal((await notes.main([...args('submit'), '--submit'], deps)).status, 'verified');
  assert.equal(read(output('submit')).after.adminNote, noteInput.args.note);
  assert.equal((await notes.main(['verify', '--report', output('submit')], deps)).verified, true);
  assert.equal(backend.writes(), 1);
});

test('note write stops on stale original value and preserves unknown receipt without retry', async t => {
  const mismatch = noteBackend({initial: 'original changed'});
  const first = setup(t, noteInput, mismatch.fetcher);
  await assert.rejects(notes.main(['update', '--input', first.file, '--out', first.output('stale'), '--submit'], first.deps), {code: 'READBACK_MISMATCH'});
  assert.equal(mismatch.writes(), 0);
  const unknown = noteBackend({disconnect: true});
  const second = setup(t, noteInput, unknown.fetcher);
  await assert.rejects(notes.main(['update', '--input', second.file, '--out', second.output('unknown'), '--submit'], second.deps), {code: 'NETWORK_UNKNOWN'});
  assert.equal(read(second.output('unknown')).status, 'needsReview');
  assert.equal((await notes.main(['verify', '--report', second.output('unknown')], second.deps)).verified, true);
  assert.equal(unknown.writes(), 1);
});

test('audit preview binds expected process, node and next-node settings, then uses the selected session administrator', async t => {
  const backend = auditBackend();
  const {file, output, deps} = setup(t, auditInput, backend.fetcher);
  const args = name => ['audit', '--input', file, '--out', output(name)];
  const preview = await applications.main(args('preview'), deps);
  assert.equal(preview.status, 'preview');
  assert.deepEqual(preview.next, {id: nextNodeId, type: 'operation', sendMessage: false});
  assert.equal(backend.writes(), 0);
  const result = await applications.main([...args('submit'), '--submit'], deps);
  assert.equal(result.status, 'verified');
  assert.equal(result.after.nodeId, nextNodeId);
  assert.equal((await applications.main(['verify-audit', '--report', output('submit')], deps)).verified, true);
  assert.equal(backend.writes(), 1);
});

test('audit stops before writing on wrong workflow scope, altered notification settings or an audit form', async t => {
  for (const [node, code] of [
    [{subjectId: '999'}, 'SCOPE_MISMATCH'],
    [{passNode: {id: nextNodeId, type: 'operation', sendMessage: true}}, 'SCOPE_MISMATCH'],
    [{formId: '42'}, 'CONTRACT_UNRESOLVED']
  ]) {
    const backend = auditBackend({node});
    const {file, output, deps} = setup(t, auditInput, backend.fetcher);
    await assert.rejects(applications.main(['audit', '--input', file, '--out', output('audit'), '--submit'], deps), {code});
    assert.equal(backend.writes(), 0);
  }
});

test('audit acceptance without the expected transition remains pending readback and never resends', async t => {
  const backend = auditBackend({stuck: true});
  const {file, output, deps} = setup(t, auditInput, backend.fetcher);
  await assert.rejects(applications.main(['audit', '--input', file, '--out', output('audit'), '--submit'], deps), {code: 'READBACK_MISMATCH'});
  assert.equal(read(output('audit')).status, 'needsReview');
  assert.equal((await applications.main(['verify-audit', '--report', output('audit')], deps)).verified, false);
  assert.equal(backend.writes(), 1);
});
