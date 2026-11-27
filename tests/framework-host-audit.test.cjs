const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os'), { createHash } = require('node:crypto');
const { validateRecovery, verifyFiles, parse } = require('../scripts/framework-host-audit.cjs');
const { seal, classify } = require('../scripts/framework-host-lab.cjs');
const sha = b => createHash('sha256').update(b).digest('hex');
const { fixture } = require('./helpers/host-audit-fixture.cjs');
test('host audit binds distinct original recovery passes without editing evidence', t => {
  const f = fixture(t), before = fs.readFileSync(path.join(f.root, 'evidence/summary.json'));
  assert.equal(f.check().recoveries.length, 2); assert.deepEqual(fs.readFileSync(path.join(f.root, 'evidence/summary.json')), before);
});
test('host audit rejects changed receipts and modified original scripts', t => {
  const f = fixture(t); f.write('evidence/lab/source/authority/calls/receipt.json', {}); assert.throws(f.check, /receipt changed/);
  const g = fixture(t); g.write('scripts/framework-host-lab.cjs', 'drift'); assert.throws(g.check, /script changed/);
});
test('host audit refuses reused recovery passes and mismatched embedded reports', t => {
  const f = fixture(t); f.summary.recovery[1] = f.summary.recovery[0]; f.save(); assert.throws(f.check, /distinct/);
  const g = fixture(t); g.summary.recovery[0].report.status = 'failed'; g.save(); assert.throws(g.check, /Embedded recovery/);
});
test('host audit refuses process rehearsal promotion and checkpoint corruption', t => {
  const f = fixture(t); f.write('evidence/lab/interruption-intent.json', {}); assert.throws(f.check, /rehearsal/);
  const g = fixture(t); g.write('evidence/lab/checkpoint.json', { ...seal(g.checkpoint), expiresAt: '2099-01-01' }); assert.throws(g.check, /digest mismatch/);
});
test('host audit validates no-resend, conservative cleanup and task identity even in resealed records', t => {
  const f = fixture(t);
  for (const change of [r => r.runs[0].resendRequests++, r => r.runs[0].tasks[2].recovered[0].pendingActive = false,
    r => r.runs[1].tasks[1].recovered[1].state.status = 'completed', r => r.runs[0].tasks[1].recovered[0].state.attemptId = 'new',
    r => r.runs[1].tasks[2].recovered[0].state.recovery.sentRequests = 1]) {
    const report = structuredClone(f.report); change(report); assert.throws(() => validateRecovery(report, f.checkpoint, f.classification));
  }
});
test('host audit refuses inconsistent operator provenance and evidence path escape', t => {
  const f = fixture(t); f.summary.operatorEvidence.supplement = '../outside.json'; f.save(); assert.throws(f.check, /child evidence/);
  const g = fixture(t); g.write('evidence/operator.json', {}); assert.throws(g.check);
  const h = fixture(t); h.summary.recovery[0].path = '../outside.json'; h.save(); assert.throws(h.check, /escapes/);
});
test('host audit rejects same-boot and expired-window observations', t => {
  const f = fixture(t), record = JSON.parse(fs.readFileSync(path.join(f.root, 'evidence/lab/recovery-0/before.json')));
  record.observation.bootTime = f.checkpoint.observation.bootTime;
  f.write('evidence/lab/recovery-0/before.json', record); assert.throws(f.check, /No new host boot/);
  record.observation.bootTime = '2026-01-01T00:11:00Z'; record.observation.sampledAt = '2026-01-01T00:12:00Z';
  f.write('evidence/lab/recovery-0/before.json', record); assert.throws(f.check, /outside/);
});
test('host audit CLI requires explicit inputs and refuses output outside workspace outputs', () => {
  assert.throws(() => parse([]), /Missing/); assert.throws(() => parse(['--summary', 'x', '--summary', 'y']), /duplicate/);
  assert.throws(() => parse(['--summary', 'x', '--supplement', 'y', '--volume', 'z', '--out', 'README.md']), /escapes/);
});
test('host audit detects changed task plans, committed artifacts, journal prefixes and version references', t => {
  for (const name of ['source/completed/plan.json', 'source/artifact/artifacts/unit.json', 'package/writer/journal/events.jsonl', 'package/store/references/writer.json']) {
    const f = fixture(t); f.write('evidence/lab/' + name, { changed: true }); assert.throws(f.check, /changed|Expected values/);
  }
});
