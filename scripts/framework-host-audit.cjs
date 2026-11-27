'use strict';
// Read-only review of original host evidence. Never prepare, recover or stop tasks.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const host = require('./framework-host-lab.cjs');
const acceptance = require('./framework-acceptance.cjs');
const ROOT = path.resolve(__dirname, '..');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function raw(root, name) {
  const full = host.within(root, path.resolve(root, name));
  const stat = fs.statSync(full);
  assert.ok(stat.isFile() && stat.nlink === 1 && stat.size <= 32 * 1024 * 1024, 'Expected bounded regular evidence');
  const bytes = fs.readFileSync(full);
  return { full, bytes, sha256: sha(bytes) };
}
function evidence(root, name) {
  const result = raw(root, name); return { ...result, value: JSON.parse(result.bytes) };
}
function child(directory, name) {
  assert.ok(typeof name === 'string' && name && !path.isAbsolute(name) && !name.split(/[\\/]/).some(p => !p || p === '..' || p === '.'), 'Invalid child evidence path');
  return host.within(directory, path.join(directory, name));
}
function validateRecovery(report, checkpoint, classification) {
  assert.equal(report.schemaVersion, 1); assert.equal(report.status, 'verified');
  assert.equal(report.productionRequests, 0); assert.equal(report.formalI20Complete, false);
  assert.deepEqual(report.classification, classification, 'Recovery classification differs');
  assert.deepEqual(report.runs.map(r => r.name), ['source', 'package']);
  for (const [index, run] of report.runs.entries()) {
    const saved = checkpoint.runs[index];
    assert.equal(run.requestsBefore, 1); assert.equal(run.requestsAfter, 1); assert.equal(run.resendRequests, 0);
    assert.equal(run.startedService.status, 'running'); assert.equal(run.stoppedService.status, 'stopped');
    assert.equal(run.startedService.serviceId, saved.authority.serviceId);
    assert.equal(run.stoppedService.serviceId, saved.authority.serviceId);
    assert.deepEqual(run.tasks.map(t => t.role), ['completed', 'artifact', 'writer']);
    for (const [i, task] of run.tasks.entries()) {
      const original = saved.tasks[i];
      assert.equal(task.taskId, original.taskId); assert.equal(task.recovered.length, 2);
      for (const recovery of task.recovered) {
        const state = recovery.state;
        for (const key of ['taskId', 'planDigest', 'attemptId']) assert.equal(state[key], original.state[key], 'Original task binding changed: ' + key);
        assert.equal(state.recovery.sentRequests, 0, 'Recovery resent a request');
        if (task.role === 'completed') {
          assert.equal(state.status, 'completed'); assert.equal(state.cleanupStatus, 'verified');
          assert.deepEqual(state.output, original.state.output);
        } else {
          assert.equal(state.status, 'needsReview'); assert.equal(state.cleanupStatus, 'unknown');
          assert.equal(state.output, null, 'Incomplete task must not provide success output');
        }
        if (task.role === 'artifact') assert.equal(state.artifacts.length, 1);
        if (task.role === 'writer') {
          assert.equal(recovery.pendingActive, true); assert.equal(state.effects.length, 1);
          assert.equal(state.effects[0].effectKey, original.state.effects[0].effectKey);
          assert.equal(state.effects[0].outcome, 'accepted'); assert.equal(state.effects[0].verification, 'passed');
        }
      }
    }
  }
}
function verifyFiles(root, summaryPath) {
  const summary = evidence(root, summaryPath), directory = path.dirname(summary.full), value = summary.value;
  assert.equal(value.status, 'verified'); assert.equal(value.originalFrameworkVersion, '0.10.0');
  assert.equal(value.productionRequests, 0); assert.equal(value.formalI20Complete, false); assert.equal(value.formalF5Complete, false);
  const previous = evidence(root, child(directory, value.previousSummary.path));
  assert.equal(previous.sha256, value.previousSummary.sha256);
  const operator = evidence(root, child(directory, value.operatorEvidence.supplement));
  assert.equal(operator.sha256, value.operatorEvidence.supplementSha256);
  assert.equal(operator.value.source, 'user message'); assert.ok(operator.value.statement && operator.value.method);
  assert.equal(operator.value.upsPower, false); assert.equal(operator.value.batteryPower, false);
  const lab = child(directory, 'lab'), ownerFile = evidence(root, path.join(lab, 'owner.json'));
  const owner = host.unseal(ownerFile.value); assert.equal(owner.lab, lab); assert.equal(owner.schemaVersion, 2);
  const checkpointFile = evidence(root, path.join(lab, 'checkpoint.json')), checkpoint = host.unseal(checkpointFile.value);
  host.validateCheckpoint(checkpoint); assert.equal(checkpoint.ownerDigest, ownerFile.sha256);
  assert.equal(checkpointFile.sha256, value.checkpointSha256); assert.equal(checkpoint.expiresAt, owner.expiresAt);
  const handoff = evidence(root, path.join(directory, 'handoff.json'));
  assert.equal(handoff.value.checkpointSha256, checkpointFile.sha256); assert.equal(handoff.value.lab, lab);
  assert.ok(!fs.existsSync(path.join(lab, 'interruption-intent.json')), 'Process rehearsal is not a host fault');
  assert.deepEqual(Object.keys(owner.scripts).sort(), ['scripts/framework-host-lab.cjs', 'scripts/framework-host-observation.ps1']);
  for (const [script, expected] of Object.entries(owner.scripts)) assert.equal(sha(fs.readFileSync(host.within(root, path.join(root, script)))), expected, 'Original host script changed');
  assert.equal(value.recovery.length, 2); const seen = new Set(), recoveries = [];
  for (const item of value.recovery) {
    const record = evidence(root, item.path);
    host.within(lab, record.full); assert.ok(!seen.has(path.dirname(record.full).toLowerCase()), 'Recovery passes must be distinct'); seen.add(path.dirname(record.full).toLowerCase());
    assert.equal(record.sha256, item.sha256); assert.deepEqual(record.value, item.report, 'Embedded recovery differs from original');
    assert.equal(record.value.checkpointSha256, checkpointFile.sha256);
    const before = evidence(root, path.join(path.dirname(record.full), 'before.json'));
    const classification = host.classify(checkpoint.observation, before.value.observation, checkpoint.expiresAt);
    assert.equal(classification.kind, 'unclean-host-reboot-observed'); assert.deepEqual(before.value.classification, classification);
    validateRecovery(record.value, checkpoint, classification);
    recoveries.push({ path: path.relative(root, record.full).replaceAll('\\', '/'), sha256: record.sha256 });
  }
  for (const run of checkpoint.runs) {
    for (const task of run.tasks) {
      const directory = child(path.join(lab, run.name), task.role), plan = evidence(root, path.join(directory, 'plan.json'));
      assert.equal(plan.sha256, task.planSha256, 'Original task plan changed');
      assert.equal(plan.value.taskId, task.taskId); assert.equal(plan.value.planDigest, task.planDigest);
      assert.equal(plan.value.store, path.join(lab, run.name, 'store'));
      host.checkPrefix(directory, task.journal);
      assert.deepEqual(evidence(root, child(path.join(plan.value.store, 'references'), plan.value.referenceDigest + '.json')).value, task.reference, 'Original version reference changed');
      for (const artifact of task.artifacts) assert.equal(raw(root, child(path.join(directory, 'artifacts'), artifact.artifactId)).sha256, artifact.sha256, 'Committed artifact changed');
    }
    const calls = path.join(lab, run.name, 'authority', 'calls');
    assert.deepEqual(fs.readdirSync(calls).sort(), Object.keys(run.receipts).sort()); assert.equal(Object.keys(run.receipts).length, 1);
    for (const [name, hash] of Object.entries(run.receipts)) assert.equal(evidence(root, child(calls, name)).sha256, hash, 'Original write receipt changed');
  }
  return { summary, operator, owner, lab, checkpoint, recoveries };
}
async function audit(options) {
  const root = ROOT, checked = verifyFiles(root, path.resolve(options.summary));
  const base = acceptance.audit({ matrix: 'contracts/framework-acceptance.json', evidence: checked.owner.baseline, supplement: options.supplement, volume: options.volume, host: options.summary });
  assert.equal(base.baseline.sha256, checked.owner.baselineSha256);
  assert.equal(base.baseline.frameworkContentHash, checked.owner.frameworkContentHash);
  // Original status rechecks plans, journal prefixes, artifacts, version pins and process creation identities.
  const status = await host.main(['status', '--lab', checked.lab]);
  assert.equal(status.bootChanged, true); assert.equal(status.watchdog.state, 'exited');
  for (const run of status.runs) {
    assert.equal(run.authority.status, 'stopped');
    for (const task of run.tasks) {
      for (const identity of task.identities) assert.equal(identity.observed, 'exited');
      assert.equal(task.state.status, task.role === 'completed' ? 'completed' : 'needsReview');
    }
  }
  return { schemaVersion: 1, status: 'evidence-verified', reviewedAt: new Date().toISOString(),
    scope: 'Original host lab and operator-reported physical unplug event; read-only review',
    summary: { path: path.relative(root, checked.summary.full).replaceAll('\\', '/'), sha256: checked.summary.sha256 },
    operator: { path: path.relative(root, checked.operator.full).replaceAll('\\', '/'), sha256: checked.operator.sha256, statement: checked.operator.value.statement, interruptionTime: checked.operator.value.interruptionTime },
    physicalPowerLossConfirmedByOperator: true, systemObservation: 'unclean-host-reboot-observed', recovery: checked.recoveries,
    tasks: 6, reconcileCallsPreviouslyExecuted: 24, reconcileCallsThisAudit: 0, resendRequests: 0, currentStatus: status,
    baselineAcceptance: base, formalI20Complete: base.criteria.find(row => row.id === 'I20').coverage === 'covered',
    f5Assessment: 'not-evaluated-by-host-audit',
    remaining: base.remaining,
    interpretation: 'Operator attestation and file digests are evidence provenance, not an independent hardware measurement or signature.', productionRequests: 0 };
}
function parse(args) {
  const options = {};
  while (args.length) { const flag = args.shift(); assert.ok(['--summary', '--supplement', '--volume', '--out'].includes(flag) && !Object.hasOwn(options, flag.slice(2)), 'Invalid or duplicate option'); const value = args.shift(); assert.ok(value && !value.startsWith('--'), 'Missing option value'); options[flag.slice(2)] = value; }
  for (const key of ['summary', 'supplement', 'volume', 'out']) assert.ok(options[key], 'Missing --' + key);
  options.out = host.within(path.join(ROOT, 'outputs'), path.resolve(options.out)); assert.ok(!fs.existsSync(options.out), 'Output already exists'); return options;
}
async function main(args) {
  const options = parse(args), result = await audit(options);
  const fd = fs.openSync(options.out, 'wx'); try { fs.writeFileSync(fd, JSON.stringify(result, null, 2) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  console.log(JSON.stringify({ status: result.status, report: options.out, tasks: result.tasks, formalI20Complete: result.formalI20Complete })); return result;
}
module.exports = { validateRecovery, verifyFiles, parse, audit };
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
