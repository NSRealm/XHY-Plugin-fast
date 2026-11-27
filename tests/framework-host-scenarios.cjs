'use strict';
// Explicit native opt-in. Every stage is a fresh CLI process; no host reboot is injected.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process'), { createHash } = require('node:crypto');
const { parse } = require('../scripts/framework-host-lab.cjs');
const ROOT = path.resolve(__dirname, '..'), cli = path.join(ROOT, 'scripts/framework-host-lab.cjs');
const options = parse(['prepare', ...process.argv.slice(2)]), out = options.out, lab = path.join(out, 'lab');
const sha = data => createHash('sha256').update(data).digest('hex');
const rel = file => path.relative(ROOT, file).replaceAll('\\', '/');
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
fs.mkdirSync(out, { recursive: true });
const evidence = { schemaVersion: 1, status: 'running', scope: 'owned-process-rehearsal-only', productionRequests: 0,
  hostPowerLossTested: false, formalI20Complete: false, stages: [], recovery: [],
  scripts: Object.fromEntries(['scripts/framework-host-lab.cjs', 'scripts/framework-host-observation.ps1', 'tests/framework-host-scenarios.cjs'].map(file => [file, sha(fs.readFileSync(path.join(ROOT, file)))])) };
json(path.join(out, 'started.json'), evidence);
function invoke(name, args, expected = 0) {
  const started = new Date().toISOString();
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: require('node:os').tmpdir(),
    encoding: 'utf8', windowsHide: true, timeout: 180000, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', PYTHONPATH: '' } });
  const stdout = result.stdout || '', stderr = result.stderr || '';
  const log = path.join(out, name + '.log'); fs.writeFileSync(log, stdout + stderr, { flag: 'wx' });
  evidence.stages.push({ name, started, finished: new Date().toISOString(), exitCode: result.status, log: rel(log), sha256: sha(fs.readFileSync(log)) });
  assert.equal(result.error, undefined, String(result.error)); assert.equal(result.status, expected, stderr || stdout);
  return expected === 0 ? JSON.parse(stdout) : stderr;
}
function journalHashes() {
  return Object.fromEntries(['source', 'package'].flatMap(name => ['completed', 'artifact', 'writer'].map(role => {
    const file = path.join(lab, name, role, 'journal/events.jsonl'); return [name + '/' + role, sha(fs.readFileSync(file))];
  })));
}
let failure;
try {
  const prepared = invoke('prepare', ['prepare', '--baseline', path.resolve(options.baseline), '--out', lab]);
  assert.equal(prepared.liveTasks, 4); assert.equal(prepared.completedControls, 2);
  const original = journalHashes(), status = invoke('status-before', ['status', '--lab', lab]);
  assert.equal(status.bootChanged, false); assert.deepEqual(journalHashes(), original);
  assert.match(invoke('same-boot-refused', ['recover', '--lab', lab], 1), /No new host boot/);
  assert.deepEqual(journalHashes(), original);
  assert.match(invoke('missing-interruption-refused', ['recover', '--lab', lab, '--rehearsal'], 1), /process-interruption/);
  assert.deepEqual(journalHashes(), original);
  const interrupted = invoke('interrupt', ['interrupt', '--lab', lab]);
  assert.equal(interrupted.hostPowerLossTested, false); assert.ok(interrupted.killed >= 6);
  assert.match(invoke('rehearsal-promotion-refused', ['recover', '--lab', lab], 1), /cannot be promoted/);
  for (const name of ['recover-first', 'recover-again']) {
    const result = invoke(name, ['recover', '--lab', lab, '--rehearsal']);
    assert.equal(result.classification.kind, 'owned-process-interruption'); assert.equal(result.formalI20Complete, false);
    const file = path.join(ROOT, result.evidence), report = JSON.parse(fs.readFileSync(file)); assert.equal(report.status, 'verified');
    for (const run of report.runs) {
      assert.equal(run.requestsBefore, 1); assert.equal(run.requestsAfter, 1); assert.equal(run.resendRequests, 0);
      for (const task of run.tasks.filter(t => t.role !== 'completed')) for (const record of task.recovered) {
        assert.equal(record.state.cleanupStatus, 'unknown'); assert.equal(record.state.status, 'needsReview');
        if (task.role === 'writer') assert.equal(record.pendingActive, true);
      }
    }
    evidence.recovery.push({ path: result.evidence, sha256: sha(fs.readFileSync(file)), result });
  }
  const final = invoke('status-after', ['status', '--lab', lab]);
  for (const run of final.runs) { assert.equal(run.authority.status, 'stopped'); for (const task of run.tasks) for (const p of task.identities) assert.equal(p.observed, 'exited'); }
  evidence.status = 'verified';
} catch (error) { failure = error; evidence.status = 'failed'; evidence.error = error.message; }
finally {
  if (fs.existsSync(path.join(lab, 'owner.json'))) {
    try { evidence.cleanup = invoke('stop', ['stop', '--lab', lab]); }
    catch (error) { failure ||= error; evidence.status = 'failed'; evidence.cleanupError = error.message; }
  }
  json(path.join(out, 'host-rehearsal-evidence.json'), evidence);
}
if (failure) { console.error(failure.message); process.exitCode = 1; }
else console.log(JSON.stringify({ status: evidence.status, runs: ['source', 'package'], tasks: 6, recoveryPasses: 2, report: rel(path.join(out, 'host-rehearsal-evidence.json')), hostPowerLossTested: false, formalI20Complete: false }));
