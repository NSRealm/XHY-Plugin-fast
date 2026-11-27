'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');
const {main} = require('../activity-registration-note-cli.cjs');
const {lockTarget} = require('../packages/domain/admin-transaction.cjs');

const identity = {shId: '225', branchId: '0', adminId: '90071992547411001'};
const session = {...identity, token: 'only-batch-fixture-token', zToken: 'only-batch-fixture-z', version: 'fixture'};
const activityId = '12';
const firstId = '90071992547411002';
const secondId = '90071992547411003';
const note = '批量备注 ＆+';
const cap = 'activity.registrations.note.batch.update';
const targets = [{registrationId: firstId, expectedNote: ''}, {registrationId: secondId, expectedNote: '原记录'}];
const input = (selection = targets) => ({target: {shId: identity.shId},
  identity: {branchId: identity.branchId, adminId: identity.adminId}, args: {activityId, targets: selection, note}});
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-note-batch-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true, maxRetries: 8, retryDelay: 100}));
  return directory;
}

function setup(t, {pageAcross = false, onlyFirst = false, missingAfter = false, responseLost = false, selection = targets,
  original = new Map(targets.map(target => [target.registrationId, target.expectedNote]))} = {}) {
  const directory = temporary(t);
  const source = path.join(directory, 'input.json');
  save(source, input(selection));
  const control = new Map(pageAcross ? Array.from({length: 99}, (_, i) => [String(i + 1), '其他']) : []);
  const notes = new Map([...control, ...original]);
  const reads = [];
  const writes = [];
  const deps = {lockRoot: path.join(directory, 'locks'), load: selected => {
    assert.deepEqual(selected, identity);
    return session;
  }, fetcher: async (url, init) => {
    assert.equal(init.method, 'POST');
    const endpoint = new URL(url).pathname;
    if (endpoint === '/admin/activity_user/list') {
      const params = JSON.parse(init.body);
      assert.deepEqual({...params, page: null}, {shId: '225', activityId, page: null, size: 100,
        keyword: '', registrationStatus: 1, searchCondition: []});
      reads.push(params.page);
      const rows = [...notes].slice((params.page - 1) * 100, params.page * 100).map(([id, adminNote]) =>
        ({id, adminNote, activityId, shId: 225, registrationStatus: 1}));
      return new Response(JSON.stringify({errno: 0, data: {total: notes.size, list: rows}}));
    }
    assert.equal(endpoint, '/admin/activity_user/batchUpdateNote');
    assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
    const body = Object.fromEntries(new URLSearchParams(init.body));
    writes.push(body);
    for (const id of (onlyFirst ? body.ids.split(',').slice(0, 1) : body.ids.split(','))) notes.set(id, body.note);
    if (missingAfter) notes.delete(secondId);
    if (responseLost) throw Error('simulated loss after commit');
    return new Response('{"errno":0,"data":null}');
  }};
  const report = name => path.join(directory, name + '.json');
  return {deps, report, reads, writes, notes, directory,
    args: (name, submit = false) => ['batch-update', '--input', source, '--out', report(name), ...(submit ? ['--submit'] : [])]};
}

test('batch previews every page, sends one FORM request with exact long IDs, then verifies all selected rows', async t => {
  const fixture = setup(t, {pageAcross: true});
  assert.equal((await main(fixture.args('preview'), fixture.deps)).status, 'preview');
  assert.deepEqual(fixture.reads, [1, 2]);
  assert.equal(fixture.writes.length, 0);
  assert.equal((await main(fixture.args('apply', true), fixture.deps)).status, 'verified');
  assert.deepEqual(fixture.writes, [{shId: '225', ids: firstId + ',' + secondId, note}]);
  assert.deepEqual(fixture.reads, [1, 2, 1, 2, 1, 2]);
  const verified = await main(['verify', '--report', fixture.report('apply')], fixture.deps);
  assert.deepEqual(verified.registrations, targets.map(({registrationId}) => ({registrationId, found: true, verified: true})));
  assert.equal(fixture.writes.length, 1);
});

test('batch skips already-matching rows after guarding every supplied original value', async t => {
  const selection = [{...targets[0], expectedNote: note}, targets[1]];
  const fixture = setup(t, {selection, original: new Map([[firstId, note], [secondId, '原记录']])});
  const result = await main(fixture.args('apply', true), fixture.deps);
  assert.equal(result.changeCount, 1);
  assert.deepEqual(fixture.writes, [{shId: '225', ids: secondId, note}]);
  assert.deepEqual(read(fixture.report('apply')).after.registrations,
    targets.map(({registrationId}) => ({registrationId, adminNote: note})));
});

test('duplicate, stale or missing targets prevent the entire batch write', async t => {
  const duplicate = setup(t, {selection: [targets[0], {...targets[0], expectedNote: 'other'}]});
  await assert.rejects(main(duplicate.args('duplicate', true), duplicate.deps), /不能重复/);
  assert.equal(duplicate.reads.length, 0);
  for (const [original, code] of [[new Map([[firstId, ''], [secondId, 'changed']]), 'READBACK_MISMATCH'],
    [new Map([[firstId, '']]), 'SCOPE_MISMATCH']]) {
    const fixture = setup(t, {original});
    await assert.rejects(main(fixture.args('invalid', true), fixture.deps), {code});
    assert.equal(fixture.writes.length, 0);
    assert.equal(fs.existsSync(fixture.report('invalid')), false);
  }
});

test('partial acceptance or response loss retains a report for per-record verification without retransmission', async t => {
  const partial = setup(t, {onlyFirst: true, missingAfter: true});
  await assert.rejects(main(partial.args('partial', true), partial.deps), {code: 'READBACK_MISMATCH'});
  const report = read(partial.report('partial'));
  assert.equal(report.status, 'needsReview');
  assert.deepEqual(report.after.registrations, [{registrationId: firstId, adminNote: note}, {registrationId: secondId, adminNote: null}]);
  const observed = await main(['verify', '--report', partial.report('partial')], partial.deps);
  assert.deepEqual(observed.registrations,
    [{registrationId: firstId, found: true, verified: true}, {registrationId: secondId, found: false, verified: false}]);
  assert.equal(observed.verified, false);
  assert.equal(partial.writes.length, 1);

  const unknown = setup(t, {responseLost: true});
  await assert.rejects(main(unknown.args('unknown', true), unknown.deps), {code: 'NETWORK_UNKNOWN'});
  assert.equal(read(unknown.report('unknown')).status, 'needsReview');
  assert.equal((await main(['verify','--report',unknown.report('unknown')], unknown.deps)).verified, true);
  assert.equal(unknown.writes.length, 1);
});

test('single and batch use the same per-registration locks and release acquired locks on contention', async t => {
  const fixture = setup(t);
  const release = lockTarget('activity.registrations.note.update', identity, secondId, fixture.deps);
  try {
    await assert.rejects(main(fixture.args('locked', true), fixture.deps), {code: 'RUN_LOCKED'});
    assert.equal(fixture.reads.length, 0);
    assert.equal(fixture.writes.length, 0);
    const reacquired = lockTarget('activity.registrations.note.update', identity, firstId, fixture.deps);
    reacquired();
  } finally { release(); }
  assert.equal((await main(fixture.args('apply', true), fixture.deps)).status, 'verified');
});

test('the installed framework module runs batch-update and binds the report to every requested target', {timeout: 90000}, async t => {
  const directory = temporary(t);
  const {createInstalledActivityRunner, adaptLegacyBackendDeps} = require('./helpers/activity-native-runner.cjs');
  const runner = await createInstalledActivityRunner(directory);
  const fixture = setup(t);
  const status = await runner.runOperation('registration.note.batch-update', input(), adaptLegacyBackendDeps(fixture.deps));
  assert.equal(status.status, 'completed');
  assert.equal(status.cleanupStatus, 'verified');
  assert.equal(status.output.executionBoundary, 'isolated');
  assert.equal(status.output.writeTracking, 'framework-broker');
  assert.equal(status.output.capabilityId, cap);
  assert.deepEqual(status.output.data.registrationIds, [firstId,secondId]);
  assert.equal(status.output.data.updatedCount, 2);
  assert.equal(status.output.data.verified, true);
});
