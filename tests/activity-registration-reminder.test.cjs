'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {main} = require('../activity-registration-reminder-cli.cjs');
const {lockRegistrations} = require('../packages/domain/activity-registrations.cjs');
const {backend, identity, activityId, registrationIds, original, input, targets, paths} =
  require('./helpers/activity-registration-reminder-backend.cjs');

const moduleId = 'activity.registrations.reminder.update';
const reminder = '合成测试 + & =\n提示';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-reminder-update-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true, maxRetries: 8, retryDelay: 100}));
  return directory;
}

function fixture(t, options = {}) {
  const directory = temporary(t);
  const state = backend({lockRoot: path.join(directory, 'locks'), ...options});
  const out = name => path.join(directory, name + '.json');
  return {...state, out,
    async update(name, args = {}, submit = false) {
      const source = out(name + '-input');
      save(source, input({targets: targets(), reminder, ...args}));
      return main(['update', '--input', source, '--out', out(name), ...(submit ? ['--submit'] : [])], state.deps);
    },
    verify: name => main(['verify', '--report', out(name)], state.deps)};
}

test('single, batch and clearing share one FORM contract while preview only reads the scoped activity and list', async t => {
  const state = fixture(t);
  const single = {targets: targets().slice(0, 1), reminder: '单条合成提示'};
  assert.equal((await state.update('preview', single)).status, 'preview');
  assert.deepEqual(state.calls, [paths.activity, paths.list]);
  assert.deepEqual(state.writes, []);
  assert.equal((await state.update('single', single, true)).status, 'verified');
  assert.equal((await state.update('batch', {targets: targets([single.reminder, ''])}, true)).updatedCount, 2);
  assert.equal((await state.update('clear', {targets: targets([reminder, reminder]), reminder: ''}, true)).status, 'verified');
  const fields = {shId: '225', branchId: '7'};
  assert.deepEqual(state.writes, [
    {...fields, id: registrationIds[0], reminder: single.reminder},
    {...fields, id: registrationIds.join(','), reminder},
    {...fields, id: registrationIds.join(','), reminder: ''}
  ]);
  const checked = await state.verify('clear');
  assert.equal(checked.verified, true);
  assert.ok(checked.registrations.every(row => row.reminderMatched && row.preservedMatched));
  assert.ok(checked.registrations.every(row => !Object.hasOwn(row, 'reminder')));
  assert.equal(state.writes.length, 3);
});

test('updates only targets with a changed reminder while verifying every target', async t => {
  const state = fixture(t);
  const result = await state.update('mixed', {reminder: ''}, true);
  assert.equal(result.updatedCount, 1);
  assert.equal(state.writes[0].id, registrationIds[0]);
  assert.deepEqual(read(state.out('mixed')).after.registrations.map(row => [row.registrationId, row.verified]),
    registrationIds.map(id => [id, true]));
});

test('stale input, duplicate IDs, foreign or missing records, no-op and missing field block writes', async t => {
  const duplicate = [...targets(), {registrationId: registrationIds[0], expectedReminder: ''}];
  for (const [options, args, code] of [
    [{}, {targets: targets(['不同原值', ''])}, 'READBACK_MISMATCH'],
    [{}, {targets: duplicate}, 'INVALID_INPUT'],
    [{}, {targets: targets().slice(0, 1), reminder: original[0]}, 'INVALID_INPUT'],
    [{missing: true}, {}, 'SCOPE_MISMATCH'],
    [{foreign: true}, {}, 'SCOPE_MISMATCH'],
    [{removeField: true}, {}, 'RESPONSE_INVALID']
  ]) {
    const state = fixture(t, options);
    await assert.rejects(state.update('blocked', args, true), {code});
    assert.equal(state.writes.length, 0);
    assert.equal(fs.existsSync(state.out('blocked')), false);
  }
});

test('partial saves and protected-field drift keep per-row evidence, while a lost response can be reconciled without replay', async t => {
  for (const [options, code, expected] of [
    [{partial: true}, 'READBACK_MISMATCH', [true, false]],
    [{preservedChanged: true}, 'READBACK_MISMATCH', [false, true]],
    [{responseLost: true}, 'NETWORK_UNKNOWN', [true, true]]
  ]) {
    const state = fixture(t, options);
    if (options.responseLost) {
      const release = lockRegistrations(identity, [registrationIds[1]], state.deps);
      try {
        await assert.rejects(state.update('locked', {}, true), {code: 'RUN_LOCKED'});
        assert.deepEqual(state.calls, []);
      } finally { release(); }
    }
    await assert.rejects(state.update('submitted', {}, true), {code});
    const receipt = read(state.out('submitted'));
    assert.equal(receipt.status, 'needsReview');
    if (options.preservedChanged) assert.equal(receipt.after.registrations[0].preservedMatched, false);
    const checked = await state.verify('submitted');
    assert.deepEqual(checked.registrations.map(row => row.verified), expected);
    assert.equal(checked.verified, expected.every(Boolean));
    assert.equal(state.writes.length, 1);
  }
});

test('the installed framework validates the scoped report, verified targets and report digest', {timeout: 90000}, async t => {
  const directory = temporary(t);
  const {createInstalledActivityRunner, adaptLegacyBackendDeps} = require('./helpers/activity-native-runner.cjs');
  const runner = await createInstalledActivityRunner(directory);
  const state = backend({lockRoot: path.join(directory, 'locks')});
  const status = await runner.runOperation('registrations.reminder.update', input({targets: targets(), reminder}), adaptLegacyBackendDeps(state.deps));
  assert.equal(status.status, 'completed');
  assert.equal(status.cleanupStatus, 'verified');
  assert.equal(status.output.capabilityId, moduleId);
  assert.equal(status.output.executionBoundary, 'isolated');
  assert.equal(status.output.writeTracking, 'framework-broker');
  assert.deepEqual(status.output.identity, identity);
  const data = status.output.data;
  assert.deepEqual(data, {activityId, registrationIds, updatedCount: 2, verified: true, reportFile: data.reportFile,
    reportSha256: createHash('sha256').update(fs.readFileSync(data.reportFile)).digest('hex')});
  assert.ok(!JSON.stringify(data).includes('合成测试'));
});
