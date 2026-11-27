'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {main} = require('../activity-registration-tags-cli.cjs');
const {lockRegistrations} = require('../packages/domain/activity-registrations.cjs');
const {backend, identity, activityId, registrationIds, tagId, input, targets, original, paths} =
  require('./helpers/activity-registration-tags-backend.cjs');

const moduleId = 'activity.registrations.tags';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-registration-tags-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true, maxRetries: 8, retryDelay: 100}));
  return directory;
}

function fixture(t, options = {}) {
  const directory = temporary(t);
  const state = backend({lockRoot: path.join(directory, 'locks'), ...options});
  const out = name => path.join(directory, name + '.json');
  return {...state, out,
    async invoke(command, name, args, submit = false) {
      const source = out(name + '-input');
      save(source, input(args));
      return main([command, '--input', source, '--out', out(name), ...(submit ? ['--submit'] : [])], state.deps);
    },
    verify: name => main(['verify', '--report', out(name)], state.deps)};
}

test('list derives the association tag type from the scoped activity and preserves long IDs', async t => {
  const valid = fixture(t, {activityType: 4});
  const summary = await valid.invoke('list', 'list');
  assert.deepEqual(summary, {status: 'complete', out: valid.out('list'), activityId, tagType: 3, tagCount: 1});
  assert.deepEqual(read(valid.out('list')).result, [{id: tagId, tagName: '合成身份', jobId: null}]);
  assert.deepEqual(valid.calls, [paths.detail, paths.definitions]);
  for (const options of [{foreignActivity: true}, {foreignTag: true}]) {
    const foreign = fixture(t, options);
    await assert.rejects(foreign.invoke('list', 'foreign'), {code: 'SCOPE_MISMATCH'});
    assert.equal(fs.existsSync(foreign.out('foreign')), false);
  }
});

test('preview reads only and add/remove use one scoped JSON array per batch, with original tags restored', async t => {
  const state = fixture(t);
  const args = {tagId, targets: targets()};
  assert.equal((await state.invoke('add', 'preview', args)).status, 'preview');
  assert.deepEqual(state.calls, [paths.participants, paths.detail, paths.definitions]);
  assert.deepEqual(state.writes, []);
  assert.equal((await state.invoke('add', 'add', args, true)).status, 'verified');
  assert.equal((await state.verify('add')).verified, true);
  assert.equal((await state.invoke('remove', 'remove', {tagId, targets: targets([0, 1])}, true)).status, 'verified');
  assert.deepEqual(state.writes, [paths.add, paths.remove].map(path => ({
    path, body: {shId: '225', branchId: 7, tagId, signUserIds: registrationIds}
  })));
  const checked = await state.verify('remove');
  assert.equal(checked.verified, true);
  assert.deepEqual(checked.registrations.map(row => row.tagIds), original);
  assert.equal(state.writes.length, 2);
});

test('only records needing mutation are sent after checking original tags on every selected registration', async t => {
  const state = fixture(t, {tagged: [0]});
  const result = await state.invoke('add', 'mixed', {tagId, targets: targets([0])}, true);
  assert.equal(result.writeCount, 1);
  assert.deepEqual(state.writes[0].body.signUserIds, [registrationIds[1]]);
  assert.deepEqual((await state.verify('mixed')).registrations.map(row => row.verified), [true, true]);
});

test('stale or duplicate targets, inactive scope, unknown tags and no-op requests leave the whole batch untouched', async t => {
  const duplicated = [...targets(), {registrationId: registrationIds[0], expectedTagIds: []}];
  for (const [options, args, command, code] of [
    [{}, {tagId, targets: targets([0])}, 'add', 'READBACK_MISMATCH'],
    [{}, {tagId, targets: duplicated}, 'add', 'INVALID_INPUT'],
    [{missing: true}, {tagId, targets: targets()}, 'add', 'SCOPE_MISMATCH'],
    [{foreignTag: true}, {tagId, targets: targets()}, 'add', 'SCOPE_MISMATCH'],
    [{}, {tagId: '25', targets: targets()}, 'add', 'SCOPE_MISMATCH'],
    [{}, {tagId, targets: targets()}, 'remove', 'INVALID_INPUT']
  ]) {
    const state = fixture(t, options);
    await assert.rejects(state.invoke(command, 'blocked', args, true), {code});
    assert.equal(state.writes.length, 0);
    assert.equal(fs.existsSync(state.out('blocked')), false);
  }
});

test('partial writes and unrelated field changes keep per-record evidence, and lost responses are verified without replay', async t => {
  for (const [options, code, expected] of [
    [{partial: true}, 'READBACK_MISMATCH', [true, false]],
    [{protectedChanged: true}, 'READBACK_MISMATCH', [false, true]],
    [{lostResponse: true}, 'NETWORK_UNKNOWN', [true, true]]
  ]) {
    const state = fixture(t, options);
    if (options.lostResponse) {
      const release = lockRegistrations(identity, [registrationIds[1]], state.deps);
      try {
        await assert.rejects(state.invoke('add', 'locked', {tagId, targets: targets()}, true), {code: 'RUN_LOCKED'});
        assert.deepEqual(state.calls, []);
      } finally { release(); }
    }
    await assert.rejects(state.invoke('add', 'write', {tagId, targets: targets()}, true), {code});
    assert.equal(read(state.out('write')).status, 'needsReview');
    const checked = await state.verify('write');
    assert.deepEqual(checked.registrations.map(row => row.verified), expected);
    assert.equal(checked.verified, expected.every(Boolean));
    assert.equal(state.writes.length, 1);
  }
});

test('the installed framework dispatches all three operations with matching receipt hashes and boundaries', {timeout: 120000}, async t => {
  const dir = temporary(t);
  const {createInstalledActivityRunner, adaptLegacyBackendDeps} = require('./helpers/activity-native-runner.cjs');
  const runner = await createInstalledActivityRunner(dir);
  for (const command of ['list', 'add', 'remove']) {
    const list = command === 'list';
    const state = backend({tagged: command === 'remove' ? [0, 1] : [], lockRoot: path.join(dir, 'locks-' + command)});
    const status = await runner.runOperation(
      'registration.tags.' + command,
      input(list ? {} : {tagId, targets: targets(command === 'add' ? [] : [0, 1])}),
      adaptLegacyBackendDeps(state.deps)
    );
    assert.equal(status.status, 'completed');
    assert.equal(status.cleanupStatus, 'verified');
    assert.deepEqual(status.output.identity, identity);
    assert.equal(status.output.executionBoundary, 'isolated');
    if (!list) assert.equal(status.output.writeTracking, 'framework-broker');
    assert.equal(status.output.capabilityId, list ? 'activity.tags.list' : moduleId + '.' + command);
    const data = status.output.data;
    assert.equal(data.tagType, 2);
    if (list) assert.equal(data.tagCount, 1);
    else {
      assert.equal(data.tagId, tagId);
      assert.deepEqual(data.registrationIds, registrationIds);
      assert.equal(data.updatedCount, 2);
      assert.equal(data.verified, true);
    }
    assert.equal(createHash('sha256').update(fs.readFileSync(data.reportFile)).digest('hex'), data.reportSha256);
  }
});
