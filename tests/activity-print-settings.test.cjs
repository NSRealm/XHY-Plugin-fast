'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {main} = require('../activity-print-settings-cli.cjs');
const {changedFields} = require('../plugins/activity/module/handlers/activity-print-settings/settings.cjs');
const {lockTarget} = require('../packages/domain/admin-transaction.cjs');
const {backend, identity, activityId, settingsId, expectedSettings, paths, input, updateInput, cardInput, template, updatedTemplate} =
  require('./helpers/activity-print-settings-backend.cjs');

const moduleId = 'activity.print.settings';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-print-settings-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true, maxRetries: 8, retryDelay: 100}));
  return directory;
}

function fixture(t, options = {}) {
  const dir = temporary(t);
  const state = backend({lockRoot: path.join(dir, 'locks'), ...options});
  const out = name => path.join(dir, name + '.json');
  return {...state, out,
    async invoke(command, name, args, submit = false) {
      const source = out(name + '-input');
      save(source, input(args));
      return main([command, '--input', source, '--out', out(name), ...(submit ? ['--submit'] : [])], state.deps);
    },
    verify: name => main(['verify', '--report', out(name)], state.deps)};
}

test('inspect distinguishes existing scoped settings from no configuration and leaves complete details in the local report', async t => {
  const ready = fixture(t);
  const summary = await ready.invoke('inspect', 'read');
  assert.deepEqual(summary, {status: 'complete', out: ready.out('read'), activityId, settingsId, configured: true});
  assert.equal(read(ready.out('read')).result.nameCardConfig, template);
  assert.ok(!JSON.stringify(summary).includes(template));
  assert.deepEqual(ready.calls, [paths.detail, paths.inspect]);
  const empty = fixture(t, {empty: true});
  assert.equal((await empty.invoke('inspect', 'empty')).configured, false);
  assert.equal(read(empty.out('empty')).result, null);
  const foreign = fixture(t, {foreign: true});
  await assert.rejects(foreign.invoke('inspect', 'foreign'), {code: 'SCOPE_MISMATCH'});
  assert.equal(fs.existsSync(foreign.out('foreign')), false);
});

test('card-inspect decodes a saved layout and retains long resource IDs without printing the layout in the summary', async t => {
  const state = fixture(t);
  const summary = await state.invoke('card-inspect', 'card');
  assert.deepEqual(summary, {status: 'complete', out: state.out('card'), activityId, settingsId, configured: true, itemCount: 1});
  const report = read(state.out('card'));
  assert.equal(report.capabilityId, 'activity.print.settings.card-inspect');
  assert.deepEqual(report.result, {id: settingsId, shId: identity.shId, activityId, layout: {
    backgroundImage: '', items: [{type: 'resource', resourceId: '90071992547411504'}], paperWidth: 60
  }});
  assert.deepEqual(state.calls, [paths.detail, paths.inspect]);
  assert.deepEqual(state.writes, []);
  await assert.rejects(state.invoke('card-inspect', 'submit', {}, true), /--submit/);
  assert.deepEqual(state.calls, [paths.detail, paths.inspect]);
});

test('card-inspect distinguishes missing layout, saved empty items and malformed data and checks activity scope', async t => {
  const noSettings = fixture(t, {empty: true});
  assert.equal((await noSettings.invoke('card-inspect', 'empty')).settingsId, null);
  assert.equal(read(noSettings.out('empty')).result, null);
  const state = fixture(t);
  delete state.state.nameCardConfig;
  const absent = await state.invoke('card-inspect', 'absent');
  assert.equal(absent.settingsId, settingsId);
  assert.equal(absent.configured, false);
  assert.equal(absent.itemCount, 0);
  assert.equal(read(state.out('absent')).result.layout, null);
  state.state.nameCardConfig = '{"items":[]}';
  const saved = await state.invoke('card-inspect', 'saved-empty');
  assert.equal(saved.configured, true);
  assert.equal(saved.itemCount, 0);
  for (const [index, value] of ['{', '{"items":{}}', '{"items":[null]}'].entries()) {
    state.state.nameCardConfig = value;
    const name = 'malformed-' + index;
    await assert.rejects(state.invoke('card-inspect', name), {code: 'RESPONSE_INVALID'});
    assert.equal(fs.existsSync(state.out(name)), false);
  }
  const foreign = fixture(t, {foreign: true});
  await assert.rejects(foreign.invoke('card-inspect', 'foreign'), {code: 'SCOPE_MISMATCH'});
  assert.equal(fs.existsSync(foreign.out('foreign')), false);
});

test('preview sends no write, and updating one field sends the exact complete payload with the existing numeric ID', async t => {
  const state = fixture(t, {numericId: true});
  const args = updateInput({settingsId: '271', changes: {showRoom: false, printUnitPrice: 3.5}});
  assert.equal((await state.invoke('update', 'preview', args)).status, 'preview');
  assert.deepEqual(state.calls, [paths.detail, paths.inspect]);
  assert.deepEqual(state.writes, []);
  const result = await state.invoke('update', 'submit', args, true);
  assert.deepEqual(result.changedFields, ['showRoom']);
  assert.equal(result.status, 'verified');
  assert.deepEqual(state.writes, [{shId: '225', branchId: 7, activityId, id: 271, ...expectedSettings, showRoom: false}]);
  const report = read(state.out('submit'));
  assert.equal(report.after.preservedMatched, true);
  assert.equal(state.state.nameCardConfig, template);
  const verified = await state.verify('submit');
  assert.equal(verified.verified, true);
  assert.equal(state.writes.length, 1);
});

test('card-update previews and submits only the exact layout JSON, retaining long numeric values and existing settings', async t => {
  const state = fixture(t, {malformed: true});
  const args = cardInput({expectedLayoutJson: '\n' + template + '\n', layoutJson: '\n' + updatedTemplate});
  const preview = await state.invoke('card-update', 'preview', args);
  assert.deepEqual(preview, {status: 'preview', out: state.out('preview'), activityId, settingsId, itemCount: 1});
  assert.deepEqual(state.calls, [paths.detail, paths.inspect]);
  assert.deepEqual(state.writes, []);
  const result = await state.invoke('card-update', 'apply', args, true);
  assert.equal(result.status, 'verified');
  assert.deepEqual(state.writes, [{shId: '225', branchId: 7, activityId, nameCardConfig: args.layoutJson}]);
  assert.equal(state.state.nameCardConfig, args.layoutJson);
  assert.equal(state.state.showRoom, true);
  assert.equal(Object.hasOwn(state.state, 'feeName'), false);
  const report = read(state.out('apply'));
  assert.equal(report.capabilityId, 'activity.print.settings.card-update');
  assert.deepEqual(report.after, {settingsId, itemCount: 1, layoutMatched: true, preservedMatched: true});
  assert.equal((await state.verify('apply')).verified, true);
  assert.equal(state.writes.length, 1);
});

test('card-update rejects stale or invalid layouts and checks that the target printing record already exists', async t => {
  for (const [options, args, code] of [
    [{}, {expectedLayoutJson: template.replace('90071992547411504', '"90071992547411504"')}, 'READBACK_MISMATCH'],
    [{}, {layoutJson: '{"items":[null]}'}, 'INVALID_INPUT'],
    [{}, {layoutJson: template}, 'INVALID_INPUT'],
    [{empty: true}, {expectedLayoutJson: null}, 'SCOPE_MISMATCH'],
    [{}, {settingsId: '450'}, 'SCOPE_MISMATCH']
  ]) {
    const state = fixture(t, options);
    await assert.rejects(state.invoke('card-update', 'blocked', cardInput(args), true), {code});
    assert.equal(state.writes.length, 0);
    assert.equal(fs.existsSync(state.out('blocked')), false);
  }
  const first = fixture(t);
  delete first.state.nameCardConfig;
  const result = await first.invoke('card-update', 'first', cardInput({expectedLayoutJson: null, layoutJson: '{"items":[]}'}), true);
  assert.equal(result.status, 'verified');
  assert.equal(result.itemCount, 0);
});

test('card-update shares the printing lock, reports unrelated drift and reads lost receipts without resending', async t => {
  for (const [options, code, verified] of [
    [{settingsTouched: true}, 'READBACK_MISMATCH', false],
    [{partial: true}, 'READBACK_MISMATCH', false],
    [{lost: true}, 'NETWORK_UNKNOWN', true]
  ]) {
    const state = fixture(t, options);
    const release = lockTarget('activity.print.settings.update', identity, activityId, state.deps);
    try {
      await assert.rejects(state.invoke('card-update', 'locked', cardInput(), true), {code: 'RUN_LOCKED'});
      assert.deepEqual(state.calls, []);
    } finally { release(); }
    await assert.rejects(state.invoke('card-update', 'sent', cardInput(), true), {code});
    assert.equal(read(state.out('sent')).status, 'needsReview');
    if (options.settingsTouched) assert.equal(read(state.out('sent')).after.preservedMatched, false);
    if (options.partial) assert.equal(read(state.out('sent')).after.layoutMatched, false);
    assert.equal((await state.verify('sent')).verified, verified);
    assert.equal(state.writes.length, 1);
  }
});

test('price comparison keeps empty distinct from zero and retains exact decimal strings and long settings IDs', async t => {
  const fields = value => ({...expectedSettings, printUnitPrice: value});
  assert.deepEqual(changedFields(fields(1e-7), fields('0.0000001')), []);
  assert.deepEqual(changedFields(fields(''), fields(0)), ['printUnitPrice']);
  assert.deepEqual(changedFields(fields('9007199254740992.01'), fields('9007199254740992.02')), ['printUnitPrice']);
  const state = fixture(t);
  const price = '3.125';
  const info = await state.invoke('update', 'price', updateInput({changes: {printUnitPrice: price, feeName: ''}}), true);
  assert.deepEqual(info.changedFields, ['printUnitPrice', 'feeName']);
  assert.equal(state.writes[0].id, settingsId);
  assert.equal(state.writes[0].printUnitPrice, price);
  assert.equal(state.writes[0].feeName, '');
});

test('stale originals, different configuration IDs, incomplete records and no-op updates do not send writes', async t => {
  for (const [options, args, code] of [
    [{}, {expectedSettings: {...expectedSettings, showRoom: false}}, 'READBACK_MISMATCH'],
    [{}, {settingsId: '12'}, 'SCOPE_MISMATCH'],
    [{}, {changes: {printUnitPrice: 3.5}}, 'INVALID_INPUT'],
    [{empty: true}, {}, 'SCOPE_MISMATCH'],
    [{malformed: true}, {}, 'RESPONSE_INVALID']
  ]) {
    const state = fixture(t, options);
    await assert.rejects(state.invoke('update', 'blocked', updateInput(args), true), {code});
    assert.equal(state.writes.length, 0);
    assert.equal(fs.existsSync(state.out('blocked')), false);
  }
});

test('readback catches partial changes and layout drift, while a lost response is verified with no resend', async t => {
  for (const [options, expectedCode, verified] of [
    [{partial: true}, 'READBACK_MISMATCH', false],
    [{templateTouched: true}, 'READBACK_MISMATCH', false],
    [{lost: true}, 'NETWORK_UNKNOWN', true]
  ]) {
    const state = fixture(t, options);
    if (options.lost) {
      const release = lockTarget('activity.print.settings.update', identity, activityId, state.deps);
      try {
        await assert.rejects(state.invoke('update', 'locked', updateInput(), true), {code: 'RUN_LOCKED'});
        assert.deepEqual(state.calls, []);
      } finally { release(); }
    }
    await assert.rejects(state.invoke('update', 'written', updateInput(), true), {code: expectedCode});
    const receipt = read(state.out('written'));
    assert.equal(receipt.status, 'needsReview');
    if (options.templateTouched) assert.equal(receipt.after.preservedMatched, false);
    assert.equal((await state.verify('written')).verified, verified);
    assert.equal(state.writes.length, 1);
  }
});

test('the installed framework validates read and write report scope, hashes and output schemas', {timeout: 90000}, async t => {
  const dir = temporary(t);
  const {createInstalledActivityRunner, adaptLegacyBackendDeps} = require('./helpers/activity-native-runner.cjs');
  const runner = await createInstalledActivityRunner(dir);
  for (const command of ['inspect', 'card-inspect', 'update', 'card-update']) {
    const card = command === 'card-update';
    const write = command === 'update' || card;
    const state = backend({empty: command === 'inspect', lockRoot: path.join(dir, 'locks-' + command)});
    const status = await runner.runOperation(
      'print.' + command,
      input(card ? cardInput() : write ? updateInput() : {}),
      adaptLegacyBackendDeps(state.deps)
    );
    assert.equal(status.status, 'completed');
    assert.equal(status.cleanupStatus, 'verified');
    assert.equal(status.output.capabilityId, moduleId + '.' + command);
    assert.deepEqual(status.output.identity, identity);
    assert.equal(status.output.executionBoundary, 'isolated');
    if (write) assert.equal(status.output.writeTracking, 'framework-broker');
    const data = status.output.data;
    assert.equal(data.settingsId, command === 'inspect' ? null : settingsId);
    if (write) {
      if (card) assert.equal(data.itemCount, 1);
      else assert.deepEqual(data.changedFields, ['showRoom']);
      assert.equal(data.verified, true);
    } else if (command === 'card-inspect') {
      assert.equal(data.configured, true);
      assert.equal(data.itemCount, 1);
    } else assert.equal(data.configured, false);
    assert.equal(createHash('sha256').update(fs.readFileSync(data.reportFile)).digest('hex'), data.reportSha256);
  }
});
