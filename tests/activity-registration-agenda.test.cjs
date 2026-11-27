'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {main} = require('../activity-registration-agenda-cli.cjs');
const {lockRegistrations} = require('../packages/domain/activity-registrations.cjs');

const identity = {shId: '225', branchId: '0', adminId: '90071992547411001'};
const session = {...identity, token: 'agenda-fixture', zToken: 'agenda-fixture-z', version: 'fixture'};
const activityId = '90071992547411002';
const registrationId = '90071992547411003';
const original = ['90071992547411004', '90071992547411005'];
const selected = ['90071992547411005', '90071992547411006'];
const moduleId = 'activity.registrations.agendas.update';
const listPath = '/admin/activity_user/list';
const detailPath = '/admin/activity/' + activityId + '/detailV3';
const choicesPath = '/admin/activity/needChosenAgenda';
const updatePath = '/admin/activity_user/addToAgenda';
const input = args => ({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId},
  args: {activityId, registrationId, expectedAgendaIds: original, agendaIds: selected, ...args}});
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const success = data => new Response(JSON.stringify({errno: 0, data}));

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-agenda-update-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true, maxRetries: 8, retryDelay: 100}));
  return directory;
}

function setup(t, {responseLost = false, incomplete = false, fieldsChanged = false, missing = false, foreign = false} = {}) {
  const directory = temporary(t);
  const row = {id: registrationId, shId: 225, activityId, registrationStatus: 1, checkStatus: 2,
    adminNote: '测试备注', tagIds: ['45'], agendaIds: [...original]};
  const requests = [];
  const writes = [];
  const deps = {lockRoot: path.join(directory, 'locks'),
    load(selectedIdentity) { assert.deepEqual(selectedIdentity, identity); return session; },
    async fetcher(url, init) {
      const endpoint = new URL(url);
      requests.push(endpoint.pathname);
      if (endpoint.pathname === listPath) {
        assert.equal(init.method, 'POST');
        assert.deepEqual(JSON.parse(init.body), {shId: '225', activityId, page: 1, size: 100,
          keyword: '', registrationStatus: 1, searchCondition: []});
        return success({total: missing ? 0 : 1, list: missing ? [] : [row]});
      }
      if (endpoint.pathname === detailPath || endpoint.pathname === choicesPath) {
        assert.equal(init.method, 'GET');
        assert.equal(init.body, undefined);
        const detail = endpoint.pathname === detailPath;
        assert.deepEqual(Object.fromEntries(endpoint.searchParams), detail ? {shId: '225'} : {shId: '225', activityId});
        return success(detail ? {activity: {id: activityId, shId: 225}} :
          [...new Set([...original, ...selected])].map(id => ({id, activityId: foreign ? '13' : activityId, shId: 225})));
      }
      assert.equal(endpoint.pathname, updatePath);
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
      const body = Object.fromEntries(new URLSearchParams(init.body));
      writes.push(body);
      const ids = body.agendaId === '' ? [] : body.agendaId.split(',');
      row.agendaIds = incomplete ? [...new Set([...row.agendaIds, ...ids])] : ids.length ? ids : null;
      if (fieldsChanged) row.tagIds = [];
      if (responseLost) throw Error('fixture connection interrupted after write');
      return success(null);
    }};
  const out = name => path.join(directory, name + '.json');
  return {deps, requests, writes, row, out,
    async update(name, args = {}, submit = false) {
      const source = out(name + '-input');
      save(source, input(args));
      return main(['update', '--input', source, '--out', out(name), ...(submit ? ['--submit'] : [])], deps);
    },
    verify: name => main(['verify', '--report', out(name)], deps)};
}

test('preview reads scoped choices, then FORM sets the complete selection and encodes clearing as an empty value', async t => {
  const fixture = setup(t);
  assert.equal((await fixture.update('preview', {expectedAgendaIds: [...original].reverse()})).status, 'preview');
  assert.deepEqual(fixture.requests, [listPath, detailPath, choicesPath]);
  assert.equal(fixture.writes.length, 0);
  assert.equal((await fixture.update('replace', {}, true)).status, 'verified');
  assert.deepEqual(fixture.writes, [{shId: '225', activityId, actUserId: registrationId, agendaId: selected.join(',')}]);
  assert.deepEqual(read(fixture.out('replace')).plan.before.agendaIds, original);
  assert.deepEqual(fixture.row.agendaIds, selected);
  assert.equal((await fixture.update('clear', {expectedAgendaIds: selected, agendaIds: []}, true)).status, 'verified');
  assert.deepEqual(fixture.writes[1], {shId: '225', activityId, actUserId: registrationId, agendaId: ''});
  assert.deepEqual(await fixture.verify('clear'), {activityId, registrationId, agendaIds: [], otherFieldsMatched: true, verified: true});
  assert.equal(fixture.writes.length, 2);
});

test('stale selection, unchanged selection, duplicates and foreign IDs are rejected before any write', async t => {
  for (const [options, args, code] of [
    [{}, {expectedAgendaIds: []}, 'READBACK_MISMATCH'],
    [{}, {agendaIds: [...original].reverse()}, 'INVALID_INPUT'],
    [{}, {agendaIds: [selected[0], selected[0]]}, 'INVALID_INPUT'],
    [{}, {agendaIds: ['14']}, 'SCOPE_MISMATCH'],
    [{missing: true}, {}, 'SCOPE_MISMATCH'],
    [{foreign: true}, {}, 'SCOPE_MISMATCH']
  ]) {
    const fixture = setup(t, options);
    await assert.rejects(fixture.update('blocked', args, true), {code});
    assert.equal(fixture.writes.length, 0);
    assert.equal(fs.existsSync(fixture.out('blocked')), false);
  }
});

test('partial updates and unrelated tag changes both require review, with an independent read-only check', async t => {
  for (const options of [{incomplete: true}, {fieldsChanged: true}]) {
    const fixture = setup(t, options);
    await assert.rejects(fixture.update('write', {}, true), {code: 'READBACK_MISMATCH'});
    const report = read(fixture.out('write'));
    assert.equal(report.status, 'needsReview');
    assert.equal(report.after.otherFieldsMatched, !options.fieldsChanged);
    assert.deepEqual(report.after.agendaIds, options.incomplete ? [...original, selected[1]] : selected);
    assert.equal((await fixture.verify('write')).verified, false);
    assert.equal(fixture.writes.length, 1);
  }
});

test('the registration lock blocks concurrent local writers, and a lost response is verified without replay', async t => {
  const fixture = setup(t, {responseLost: true});
  const release = lockRegistrations(identity, [registrationId], fixture.deps);
  try {
    await assert.rejects(fixture.update('locked', {}, true), {code: 'RUN_LOCKED'});
    assert.equal(fixture.requests.length, 0);
  } finally { release(); }
  await assert.rejects(fixture.update('unknown', {}, true), {code: 'NETWORK_UNKNOWN'});
  assert.equal(read(fixture.out('unknown')).status, 'needsReview');
  assert.equal((await fixture.verify('unknown')).verified, true);
  assert.equal(fixture.writes.length, 1);
});

test('the installed framework module validates a write receipt and exposes the scoped result', {timeout: 90000}, async t => {
  const directory = temporary(t);
  const {createInstalledActivityRunner, adaptLegacyBackendDeps} = require('./helpers/activity-native-runner.cjs');
  const runner = await createInstalledActivityRunner(directory);
  const fixture = setup(t);
  const status = await runner.runOperation('registrations.agendas.update', input({agendaIds: []}), adaptLegacyBackendDeps(fixture.deps));
  assert.equal(status.status, 'completed');
  assert.equal(status.cleanupStatus, 'verified');
  assert.equal(status.output.capabilityId, moduleId);
  assert.equal(status.output.executionBoundary, 'isolated');
  assert.equal(status.output.writeTracking, 'framework-broker');
  assert.deepEqual(status.output.identity, identity);
  assert.deepEqual(status.output.data, {activityId, registrationId, agendaIds: [], verified: true,
    reportFile: status.output.data.reportFile,
    reportSha256: createHash('sha256').update(fs.readFileSync(status.output.data.reportFile)).digest('hex')});
});
