const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os'), { createHash } = require('node:crypto');
const { validateRecovery, verifyFiles, parse } = require('../../scripts/framework-host-audit.cjs');
const { seal, classify } = require('../../scripts/framework-host-lab.cjs');
const sha = b => createHash('sha256').update(b).digest('hex');
function fixture(t, options = {}) {
  const root = options.root || fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-host-audit-unit-')), dir = path.join(root, 'evidence'), lab = path.join(dir, 'lab');
  if (!options.root) t.after(() => { assert.equal(path.dirname(root), os.tmpdir()); assert.ok(path.basename(root).startsWith('xhy-host-audit-unit-')); fs.rmSync(root, { recursive: true, force: true }); });
  const write = (name, value) => { const full = path.resolve(root, name), data = typeof value === 'string' ? value : JSON.stringify(value); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, data); return sha(data); };
  const observation = { schemaVersion: 1, kind: 'xhy-host-observation', machineHash: 'a'.repeat(64), bootTime: '2026-01-01T00:00:00Z', sampledAt: '2026-01-01T00:01:00Z', eventLog: { oldestRecordId: '1', latestRecordId: '10', queryComplete: true }, events: [] };
  const after = { ...structuredClone(observation), bootTime: '2026-01-01T00:02:00Z', sampledAt: '2026-01-01T00:03:00Z', eventLog: { oldestRecordId: '1', latestRecordId: '11', queryComplete: true }, events: [{ id: 41, provider: 'Microsoft-Windows-Kernel-Power', recordId: '11', time: '2026-01-01T00:02:01Z' }] };
  const expiresAt = '2026-01-01T00:10:00Z', classification = classify(observation, after, expiresAt);
  const scripts = Object.fromEntries(['scripts/framework-host-lab.cjs', 'scripts/framework-host-observation.ps1'].map(p => [p, write(p, 'synthetic unit fixture, not executable host evidence')]));
  const owner = seal({ schemaVersion: 2, lab, scripts, expiresAt, baselineSha256: options.baselineSha256, frameworkContentHash: options.frameworkContentHash });
  const checkpoint = { schemaVersion: 1, ownerDigest: write('evidence/lab/owner.json', owner), observation, expiresAt, runs: [] };
  for (const name of ['source', 'package']) {
    const tasks = ['completed', 'artifact', 'writer'].map(role => {
      const state = { taskId: name + '-' + role, planDigest: role, attemptId: 'one', supervisorPid: 1, supervisorTicks: '10', process: { guardianPid: 2, pid: 3 }, effects: [{ effectKey: name + '-effect' }], output: role === 'completed' ? { text: 'unit' } : null };
      const directory = 'evidence/lab/' + name + '/' + role;
      const plan = { taskId: state.taskId, planDigest: state.planDigest, store: path.join(lab, name, 'store'), referenceDigest: role };
      const reference = { referenceDigest: role, ownerId: state.taskId };
      write('evidence/lab/' + name + '/store/references/' + role + '.json', reference);
      const prefix = 'unit journal prefix\n';
      write(directory + '/journal/events.jsonl', prefix);
      const artifacts = role === 'artifact' ? [{ artifactId: 'unit.json', sha256: write(directory + '/artifacts/unit.json', {}) }] : [];
      return { role, taskId: state.taskId, planDigest: state.planDigest, planSha256: write(directory + '/plan.json', plan), reference, journal: { bytes: Buffer.byteLength(prefix), sha256: sha(prefix) }, artifacts, state, identities: role === 'completed' ? [] : ['supervisor', 'guardian', 'worker'].map((role, i) => ({ role, pid: i + 1, ticks: '10' })) };
    });
    checkpoint.runs.push({ name, tasks, authority: { serviceId: name }, receipts: { 'receipt.json': write('evidence/lab/' + name + '/authority/calls/receipt.json', { synthetic: true }) } });
  }
  const checkpointSha256 = write('evidence/lab/checkpoint.json', seal(checkpoint));
  write('evidence/handoff.json', { lab, checkpointSha256 });
  const report = { schemaVersion: 1, status: 'verified', productionRequests: 0, formalI20Complete: false, classification, checkpointSha256, runs: checkpoint.runs.map(run => ({ name: run.name, requestsBefore: 1, requestsAfter: 1, resendRequests: 0, startedService: { status: 'running', serviceId: run.name }, stoppedService: { status: 'stopped', serviceId: run.name }, tasks: run.tasks.map(task => ({ role: task.role, taskId: task.taskId, recovered: [0, 1].map(() => ({ pendingActive: task.role === 'writer' ? true : null, state: { ...structuredClone(task.state), status: task.role === 'completed' ? 'completed' : 'needsReview', cleanupStatus: task.role === 'completed' ? 'verified' : 'unknown', artifacts: [{}], recovery: { sentRequests: 0 }, effects: [{ ...task.state.effects[0], outcome: 'accepted', verification: 'passed' }] } })) })) })) };
  const summary = { status: 'verified', originalFrameworkVersion: '0.10.0', productionRequests: 0, formalI20Complete: false, formalF5Complete: false, checkpointSha256, previousSummary: { path: 'previous.json', sha256: write('evidence/previous.json', {}) }, operatorEvidence: { supplement: 'operator.json', supplementSha256: write('evidence/operator.json', { source: 'user message', statement: 'Unit fixture only', method: 'unit unplug', upsPower: false, batteryPower: false }) }, recovery: [] };
  for (let i = 0; i < 2; i++) { const p = 'evidence/lab/recovery-' + i + '/recovery-evidence.json'; write('evidence/lab/recovery-' + i + '/before.json', { observation: after, classification }); summary.recovery.push({ path: p, sha256: write(p, report), report: structuredClone(report) }); }
  const save = () => write('evidence/summary.json', summary); save();
  return { root, write, checkpoint, report, classification, summary, save, check: () => verifyFiles(root, 'evidence/summary.json') };
}
module.exports = { fixture };
