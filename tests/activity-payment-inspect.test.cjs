'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {main} = require('../activity-payment-inspect-cli.cjs');
const {backend, identity, activityId, registrationId, signUpId, requestId, anotherId, paths, input, feeItems} =
  require('./helpers/activity-payment-inspect-backend.cjs');

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-payment-inspect-'));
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

test('order resolves a selected on-site registration and validates every group row before reading its summary', async t => {
  const state = fixture(t, {wrapped: true});
  const summary = await state.invoke('order', {registrationId});
  assert.deepEqual(summary, {status: 'complete', out: state.out, activityId, registrationId, signUpId, requestId,
    participantCount: 2, orderAvailable: true});
  assert.deepEqual(state.calls, [paths.activity, paths.config, paths.list, paths.details, paths.order]);
  const {result} = read(state.out);
  assert.deepEqual(result.details.list.map(row => row.id), [registrationId, anotherId]);
  assert.equal(result.order.orderFee, '12.50');
  assert.equal(result.order.refundFee, 0);
  assert.ok(!JSON.stringify(summary).includes('合成付款人'));
});

test('absent order references and absent summaries produce accurate read-only results', async t => {
  const noLink = fixture(t, {absentLink: true, registrationStatus: 0});
  assert.deepEqual(await noLink.invoke('order', {registrationId, registrationStatus: 0}), {
    status: 'complete', out: noLink.out, activityId, registrationId, signUpId, requestId: null, participantCount: 0, orderAvailable: false
  });
  assert.deepEqual(noLink.calls, [paths.activity, paths.config, paths.list]);
  assert.deepEqual(read(noLink.out).result, {order: null, details: []});
  const noPayment = fixture(t, {absentPayment: true});
  const summary = await noPayment.invoke('order', {registrationId});
  assert.equal(summary.orderAvailable, false);
  assert.equal(summary.participantCount, 2);
});

test('foreign or malformed groups block summary lookup and foreign summaries cannot enter a report', async t => {
  for (const [options, code] of [
    [{foreignConfig: true}, 'SCOPE_MISMATCH'],
    [{foreignDetails: true}, 'SCOPE_MISMATCH'],
    [{missingAnchor: true}, 'SCOPE_MISMATCH'],
    [{duplicate: true}, 'RESPONSE_INVALID'],
    [{foreignOrder: true}, 'SCOPE_MISMATCH']
  ]) {
    const state = fixture(t, options);
    await assert.rejects(state.invoke('order', {registrationId}), {code});
    assert.equal(state.calls.includes(paths.order), Boolean(options.foreignOrder));
    assert.equal(fs.existsSync(state.out), false);
  }
});

test('fee stats return the original values and handle empty classes, rejecting schema and scope drift', async t => {
  for (const emptyFees of [false, true]) {
    const state = fixture(t, {emptyFees});
    const summary = await state.invoke('fees');
    assert.equal(summary.categoryCount, emptyFees ? 0 : 2);
    assert.deepEqual(read(state.out).result, emptyFees ? [] : state.fees);
    assert.deepEqual(state.calls, [paths.activity, paths.fees]);
  }
  for (const [options, code] of [[{malformedFees: true}, 'RESPONSE_INVALID'], [{foreignFees: true}, 'SCOPE_MISMATCH']]) {
    const state = fixture(t, options);
    await assert.rejects(state.invoke('fees'), {code});
    assert.equal(fs.existsSync(state.out), false);
  }
});

test('fee items use the activity registration config and keep prices, order and disabled items in the local report', async t => {
  for (const [response, expected] of [[undefined, feeItems], [[], []], [null, []]]) {
    const state = fixture(t, {feeItemsResponse: response});
    const summary = await state.invoke('fee-items');
    assert.deepEqual(summary, {status: 'complete', out: state.out, activityId, signUpId, itemCount: expected.length});
    assert.deepEqual(state.calls, [paths.activity, paths.config, paths.feeItems]);
    assert.deepEqual(read(state.out).result, expected);
    assert.ok(!JSON.stringify(summary).includes('合成收费项目'));
  }
});

test('fee items reject foreign scope, duplicate IDs and malformed prices', async t => {
  const foreign = fixture(t, {configSubject: '88'});
  await assert.rejects(foreign.invoke('fee-items'), {code: 'SCOPE_MISMATCH'});
  assert.equal(foreign.calls.includes(paths.feeItems), false);
  for (const [response, code] of [
    [[{...feeItems[0], shId: 226}], 'SCOPE_MISMATCH'],
    [[{...feeItems[0], suId: '42'}], 'SCOPE_MISMATCH'],
    [[{...feeItems[0], activityId: '77'}], 'SCOPE_MISMATCH'],
    [[feeItems[0], feeItems[0]], 'RESPONSE_INVALID'],
    [[{...feeItems[0], groupFee: [0]}], 'RESPONSE_INVALID'],
    [{list: feeItems}, 'RESPONSE_INVALID']
  ]) {
    const state = fixture(t, {feeItemsResponse: response});
    await assert.rejects(state.invoke('fee-items'), {code});
    assert.equal(fs.existsSync(state.out), false);
  }
});

test('installed payment operations bind their read scopes and verified original reports', {timeout: 90000}, async t => {
  const dir = temporary(t);
  const {createInstalledActivityRunner, adaptLegacyBackendDeps} = require('./helpers/activity-native-runner.cjs');
  const runner = await createInstalledActivityRunner(dir);
  const operations = {order: 'activity.registrations.order.inspect', fees: 'activity.fees.stats.inspect',
    'fee-items': 'activity.fees.items.list'};
  for (const [op, capabilityId] of Object.entries(operations)) {
    const order = op === 'order';
    const state = backend();
    const status = await runner.runOperation('payment.' + op, input(order ? {registrationId} : {}), adaptLegacyBackendDeps(state.deps));
    assert.equal(status.status, 'completed');
    assert.equal(status.cleanupStatus, 'verified');
    assert.equal(status.output.executionBoundary, 'isolated');
    assert.equal(status.output.capabilityId, capabilityId);
    assert.deepEqual(status.output.identity, identity);
    const data = status.output.data;
    assert.equal(data.activityId, activityId);
    if (order) {
      assert.equal(data.registrationId, registrationId);
      assert.equal(data.requestId, requestId);
      assert.equal(data.participantCount, 2);
      assert.equal(data.orderAvailable, true);
    } else if (op === 'fees') {
      assert.equal(data.categoryCount, 2);
    } else {
      assert.equal(data.signUpId, signUpId);
      assert.equal(data.itemCount, 2);
      assert.deepEqual(read(data.reportFile).result, feeItems);
    }
    assert.equal(createHash('sha256').update(fs.readFileSync(data.reportFile)).digest('hex'), data.reportSha256);
  }
});
