'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { parse, classify, seal, unseal, within, checkPrefix, terminateOwned, validateCheckpoint, watchdogDecision } = require('../scripts/framework-host-lab.cjs');
const ROOT = path.resolve(__dirname, '..');
const before = () => ({ schemaVersion: 1, kind: 'xhy-host-observation', machineHash: 'a'.repeat(64),
  bootTime: '2026-11-14T00:00:00.000Z', sampledAt: '2026-11-15T01:00:00.000Z',
  eventLog: { oldestRecordId: '1', latestRecordId: '9007199254740993', queryComplete: true }, events: [] });
const after = () => ({ ...before(), bootTime: '2026-11-15T01:05:00.000Z', sampledAt: '2026-11-15T01:06:00.000Z',
  eventLog: { oldestRecordId: '2', latestRecordId: '9007199254741000', queryComplete: true },
  events: [{ id: 41, provider: 'Microsoft-Windows-Kernel-Power', recordId: '9007199254740994', time: '2026-11-15T01:05:04.000Z' }] });
const expires = '2026-11-15T01:15:00.000Z';
test('host lab parser refuses escape, overwrite, arbitrary shutdown options and ambiguous commands', () => {
  for (const args of [[], ['reboot'], ['prepare', '--baseline', 'b'], ['prepare', '--baseline', 'b', '--out', ROOT],
    ['prepare', '--baseline', 'b', '--out', 'outputs'], ['prepare', '--baseline', 'b', '--out', os.tmpdir()],
    ['recover', '--lab', 'outputs/x', '--shutdown'], ['recover', '--lab', 'outputs/x', 'rehearsal'],
    ['recover', '--lab', 'outputs/x', '--lab', 'outputs/y']]) assert.throws(() => parse(args));
  const out = path.join(ROOT, 'outputs', 'host-parser-' + randomUUID());
  assert.equal(parse(['prepare', '--baseline', 'b', '--out', out]).out, out); assert.equal(fs.existsSync(out), false);
});
test('same boot and process-only evidence cannot satisfy host restart proof', () => {
  assert.throws(() => classify(before(), before(), expires), /No new host boot/);
  assert.equal(classify(before(), before(), expires, true).kind, 'owned-process-interruption');
  assert.throws(() => classify(before(), after(), expires, true), /original boot/);
});
test('host fault window is bounded and only configurable during preparation', () => {
  const out = path.join(ROOT, 'outputs', 'window-parser-' + randomUUID());
  const args = ['prepare', '--baseline', 'b', '--out', out];
  assert.equal(parse([...args]).windowMs, 900000);
  assert.equal(parse([...args, '--window-ms', '30000']).windowMs, 30000);
  for (const value of ['0', '-1', '29999', '900001', 'Infinity', '3e4', '30000.5']) assert.throws(() => parse([...args, '--window-ms', value]), /Window|option/);
  assert.throws(() => parse(['status', '--lab', out, '--window-ms', '30000']));
});
test('watchdog ends an abandoned preparation but keeps accepted tasks until the window expires', () => {
  const state = { stopRequested: false, checkpointReady: false, preparerState: 'alive', expired: false };
  assert.equal(watchdogDecision(state), 'wait');
  assert.equal(watchdogDecision({ ...state, preparerState: 'exited' }), 'preparation-interrupted');
  assert.equal(watchdogDecision({ ...state, checkpointReady: true, preparerState: 'exited' }), 'wait');
  assert.equal(watchdogDecision({ ...state, preparerState: 'unknown' }), 'wait');
  assert.equal(watchdogDecision({ ...state, checkpointReady: true, expired: true }), 'window-expired');
  assert.equal(watchdogDecision({ ...state, expired: true, stopRequested: true }), 'disarmed');
});
test('unclean boot requires a new exact provider event, but never claims physical power loss', () => {
  const value = classify(before(), after(), expires);
  assert.equal(value.kind, 'unclean-host-reboot-observed'); assert.equal(value.uncleanBootObserved, true);
  assert.equal(value.hostPowerLossTested, false); assert.equal(value.hardwareDurabilityTested, false);
  for (const change of [e => e.recordId = before().eventLog.latestRecordId, e => e.provider = 'unrelated',
    e => e.time = '2026-11-15T00:00:00.000Z', e => e.id = 1074]) {
    const sample = after(); change(sample.events[0]);
    assert.equal(classify(before(), sample, expires).kind, 'host-reboot-cause-unclassified');
  }
});
test('host recovery refuses another machine, a late boot, backward time and lost event history', () => {
  for (const change of [v => v.machineHash = 'b'.repeat(64), v => v.sampledAt = before().bootTime,
    v => { v.bootTime = '2026-11-15T02:00:00Z'; v.sampledAt = '2026-11-15T02:01:00Z'; },
    v => v.eventLog.latestRecordId = '10', v => v.eventLog.oldestRecordId = '9007199254740994',
    v => v.eventLog.queryComplete = false]) {
    const sample = after(); change(sample); assert.throws(() => classify(before(), sample, expires));
  }
});
test('checkpoint digest detects altered ownership and evidence content', () => {
  const saved = seal({ kind: 'fixture', checkpoint: { value: 1 } }); assert.equal(unseal(saved).kind, 'fixture');
  saved.checkpoint.value = 2; assert.throws(() => unseal(saved), /digest/);
});
test('checkpoint cannot substitute task paths or unrelated process identities even when resealed', () => {
  const fixture = () => ({ schemaVersion: 1, ownerDigest: 'c'.repeat(64), expiresAt: expires, observation: before(), runs: ['source', 'package'].map(name => ({ name,
    tasks: ['completed', 'artifact', 'writer'].map(role => ({ role, state: { supervisorPid: 1, supervisorTicks: '10', process: { guardianPid: 2, pid: 3 } },
      identities: role === 'completed' ? [] : [{ role: 'supervisor', pid: 1, ticks: '10' }, { role: 'guardian', pid: 2, ticks: '20' }, { role: 'worker', pid: 3, ticks: '30' }] })) })) });
  validateCheckpoint(fixture());
  for (const change of [v => v.runs[0].tasks[0].role = '../../foreign', v => v.runs[1].name = 'source',
    v => v.runs[0].tasks[1].identities[0].pid = 99, v => v.runs[0].tasks[1].identities[0].ticks = '999',
    v => v.runs[0].tasks[1].identities[1].pid = 99]) {
    const value = fixture(); change(value); assert.throws(() => validateCheckpoint(unseal(seal(value))));
  }
});
test('owned termination handles exit races but never kills unknown or changed process instances', () => {
  const identity = { pid: 123, ticks: '456' }; let kills = 0;
  const kill = () => { kills++; };
  assert.equal(terminateOwned({ processIdentity: () => ({ state: 'exited' }) }, identity, kill), false);
  assert.throws(() => terminateOwned({ processIdentity: () => ({ state: 'unknown' }) }, identity, kill), /unknown/);
  assert.throws(() => terminateOwned({ processIdentity: () => ({ state: 'alive' }) }, { pid: 123 }, kill), /identity/);
  assert.equal(kills, 0);
  let probes = 0;
  assert.equal(terminateOwned({ processIdentity: (pid, ticks) => {
    assert.equal(pid, 123); assert.equal(ticks, '456'); return { state: probes++ ? 'exited' : 'alive' };
  } }, identity, () => { throw Object.assign(Error('already exited'), { code: 'ESRCH' }); }), false);
  assert.throws(() => terminateOwned({ processIdentity: () => ({ state: 'alive' }) }, identity,
    () => { throw Object.assign(Error('not confirmed'), { code: 'ESRCH' }); }), /not confirmed/);
});
test('committed journal prefix permits append but detects truncation, byte replacement and links', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-host-unit-'));
  try {
    fs.mkdirSync(path.join(dir, 'journal')); const file = path.join(dir, 'journal/events.jsonl');
    const content = Buffer.from('committed\n'), expected = { bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') };
    fs.writeFileSync(file, content); checkPrefix(dir, expected); fs.appendFileSync(file, 'next\n'); checkPrefix(dir, expected);
    fs.writeFileSync(file, 'short'); assert.throws(() => checkPrefix(dir, expected), /prefix/);
    fs.writeFileSync(file, 'changed!!\n'); assert.throws(() => checkPrefix(dir, expected), /prefix/);
    const link = path.join(dir, 'alias'); fs.symlinkSync(path.join(dir, 'journal'), link, 'junction');
    assert.throws(() => within(dir, path.join(link, 'events.jsonl')), /Links/);
    fs.unlinkSync(link);
    fs.linkSync(file, path.join(dir, 'hardlink')); assert.throws(() => checkPrefix(dir, expected), /regular/);
  } finally {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir())); assert.ok(path.basename(dir).startsWith('xhy-host-unit-'));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
