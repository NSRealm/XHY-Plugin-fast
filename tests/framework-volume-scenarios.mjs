// Explicit opt-in lab: not part of npm test. Uses an image created by the guarded
// volume helper and preserves receipts/artifacts in that image after detachment.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const [frameworkArg, labArg, controlArg] = process.argv.slice(2);
if (!frameworkArg || !labArg || !controlArg || process.argv.length !== 5) throw Error('Explicit framework, owned lab, and new control directory required');
const framework = fs.realpathSync(frameworkArg), lab = path.resolve(labArg), control = path.resolve(controlArg);
const helper = path.resolve(import.meta.dirname, '../scripts/framework-volume-lab.ps1');
const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const imp = file => import(pathToFileURL(path.join(framework, file)).href);
const { ModuleStore } = await imp('dist/packages/registry/store.js');
const { submitTask, taskStatus, loadPlan } = await imp('dist/packages/supervisor/tasks.js');
const { reconcileTask } = await imp('dist/packages/supervisor/reconcile.js');
const { initializeSimulation } = await imp('dist/packages/testkit/fake-write.js');
const { startSimulation, stopSimulation, simulationStatus } = await imp('dist/packages/testkit/fake-transport.js');
const { processIdentity } = await imp('dist/packages/windows-process/index.js');
const { checkPython } = await imp('scripts/python-lock.mjs');
const { readJournal } = await imp('dist/packages/persistence/journal.js');
const { digest } = await imp('dist/packages/protocol/json.js');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
function volume(action) {
  const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Action', action, '-LabRoot', lab],
    { encoding: 'utf8', windowsHide: true, timeout: 45000 });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
}
async function waitFor(fn, predicate, ms = 45000) {
  const end = Date.now() + ms;
  do { const value = await fn(); if (predicate(value)) return value; await delay(100); } while (Date.now() < end);
  throw Error('Lab condition timed out');
}
function writeDenied(file) {
  let error, fd;
  try { fd = fs.openSync(file, 'wx'); fs.writeSync(fd, 'durable-probe'); fs.fsyncSync(fd); } catch (e) { error = e; }
  finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch (e) { error ||= e; } } }
  assert.ok(error, 'The real volume must reject durable writes');
  assert.ok(['EACCES', 'EPERM', 'EIO', 'EROFS', 'UNKNOWN'].includes(error.code), 'Probe must fail due to storage access');
  return error.code;
}
const initial = volume('status');
assert.equal(initial.readOnly, false); assert.equal(initial.offline, false); assert.ok(initial.volume);
assert.equal(fs.existsSync(control), false, 'Control directory cannot overwrite prior evidence');
fs.mkdirSync(control, { recursive: true });
const store = new ModuleStore(path.join(control, 'store')); store.initialize();
const tasks = [], reports = [];
const service = initializeSimulation(path.join(control, 'authority'));
const input = { text: 'volume 中文', sourceId: '9223372036854775807' };
for (const language of ['node', 'python']) {
  const source = path.join(control, language); fs.cpSync(path.join(framework, 'examples/execution', language), source, { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'module.json'))); manifest.limits.timeoutMs = 25000;
  fs.writeFileSync(path.join(source, 'module.json'), JSON.stringify(manifest));
  store.install(source, language === 'python' ? { executable: checkPython().executable } : {});
}
await startSimulation(service.directory);
async function start(label, language = 'node', mode = 'wait', outside = false) {
  const key = randomUUID(), id = 'synthetic.execution-' + language;
  const profile = path.join(control, label + '-profile.json'), file = path.join(control, label + '-input.json');
  json(profile, { schemaVersion: 1, id: 'volume-lab', modules: [{ id, version: '1.0.0', config: {} }], bindings: {} });
  json(file, { ...input, mode, ...(mode === 'wait' ? { delayMs: 10000 } : {}) });
  const simulation = path.join(control, label + '-simulation.json');
  if (mode === 'effect') json(simulation, { kind: 'fake-write', directory: service.directory, serviceId: service.serviceId, scope: key,
    behavior: 'normal', delayMs: 0, transport: 'process', processFault: 'hold-after-write' });
  const parent = outside ? path.join(control, 'independent') : path.join(initial.volume, 'runs', path.basename(control));
  fs.mkdirSync(parent, { recursive: true });
  const task = { label, directory: path.join(parent, key) }; tasks.push(task);
  const accepted = await submitTask({ store: store.root, profile, input: file, module: id, operation: 'run', runDir: task.directory,
    submissionId: key, ...(mode === 'effect' ? { simulation } : {}) });
  assert.equal(accepted.acceptance, 'accepted');
  task.plan = loadPlan(task.directory); task.state = taskStatus(task.directory);
  task.state = await waitFor(() => taskStatus(task.directory), state => state.progressCount >= 1);
  return task;
}
async function exited(task) {
  await waitFor(() => processIdentity(task.state.supervisorPid, task.state.supervisorTicks), identity => identity.state === 'exited');
}
function calls(task) {
  const effectKey = digest({ taskId: task.plan.taskId, effectId: 'write-1' });
  return fs.readdirSync(path.join(service.directory, 'calls')).map(n => JSON.parse(fs.readFileSync(path.join(service.directory, 'calls', n))))
    .filter(r => r.effectKey === effectKey);
}
function stateOf(task) { return taskStatus(task.directory); }
async function completed(task) {
  await exited(task); const state = stateOf(task);
  assert.equal(state.status, 'completed'); assert.equal(state.cleanupStatus, 'verified');
  assert.deepEqual(state.output, { text: 'VOLUME 中文', sourceId: input.sourceId });
  assert.equal(state.progressCount, 2); assert.equal(state.artifacts.length, 1);
  assert.equal(sha(fs.readFileSync(path.join(task.directory, 'artifacts', state.artifacts[0].artifactId))), state.artifacts[0].sha256);
  return state;
}
function conservative(task, state) {
  assert.ok(['failed', 'needsReview'].includes(state.status)); assert.ok(['unknown','verified'].includes(state.cleanupStatus)); assert.ok(state.output == null);
  // A handle opened before read-only may still publish a valid cleanup receipt.
  // A real, matching receipt is stronger evidence than assuming cleanup is lost.
  if (state.cleanupStatus === 'verified') {
    const exit = JSON.parse(fs.readFileSync(path.join(task.directory, 'job-exit.json')));
    assert.equal(exit.cleanupStatus, 'verified'); assert.equal(exit.activeProcesses, 0);
    assert.equal(exit.pid, state.process.pid); assert.equal(exit.guardianPid, state.process.guardianPid);
  }
  const journal = readJournal(task.directory, task.plan);
  assert.equal(journal.events.filter(e => e.type === 'attempt.started').length, 1);
}
let failure;
try {
  const a = await start('readonly-node'), b = await start('readonly-python', 'python');
  const before = [a, b].map(stateOf), injected = volume('readonly');
  assert.equal(injected.readOnly, true);
  const probes = [path.join(initial.volume, randomUUID() + '-probe.txt'), ...[a, b].map(t => path.join(t.directory, 'volume-probe.txt'))].map(writeDenied);
  const c = await start('readonly-independent', 'python', 'normal', true);
  await Promise.all([exited(a), exited(b)]); const unaffected = await completed(c);
  const unavailable = [a, b].map(stateOf);
  for (const [i, task] of [a, b].entries()) conservative(task, unavailable[i]);
  const restored = volume('restore');
  fs.writeFileSync(path.join(initial.volume, 'restored-readonly.txt'), 'restored');
  const recovered = [];
  for (const task of [a, b]) {
    const state = await reconcileTask(task.directory); conservative(task, state);
    if (state.cleanupStatus === 'unknown') assert.equal(state.status, 'needsReview');
    assert.equal(state.recovery.sentRequests, 0); recovered.push(state);
  }
  reports.push({ scenario: 'whole-volume-readonly', injected, probes, before, unavailable, restored, recovered, unaffected });
  json(path.join(control, 'readonly.json'), reports.at(-1));

  const peer = await start('offline-python', 'python');
  const writer = await start('offline-writer', 'node', 'effect');
  await waitFor(() => calls(writer), records => records.length === 1);
  const receiptBefore = calls(writer), writeBefore = stateOf(writer), peerBefore = stateOf(peer), authority = simulationStatus(service.directory);
  assert.equal(writeBefore.status, 'running'); assert.equal(peerBefore.status, 'running');
  const offline = volume('offline'); assert.equal(offline.offline, true);
  const errors = [writer, peer].map(task => { let code; try { stateOf(task); } catch (e) { code = e.code || e.name; } assert.ok(code, 'Offline volume must be inaccessible'); return code; });
  const independent = await start('offline-independent', 'node', 'normal', true);
  assert.equal(calls(writer).length, 1);
  // The authority belongs to this run; validate its creation identity before killing it.
  const authorityNow = simulationStatus(service.directory);
  assert.equal(authorityNow.pid, authority.pid); assert.equal(authorityNow.ticks, authority.ticks); assert.equal(authorityNow.status, 'running');
  process.kill(authority.pid);
  await Promise.all([exited(writer), exited(peer)]); const offlineUnaffected = await completed(independent);
  const restoredOffline = volume('restore');
  fs.writeFileSync(path.join(initial.volume, 'restored-offline.txt'), 'restored');
  await startSimulation(service.directory);
  const after = [];
  for (const task of [writer, peer]) { const state = await reconcileTask(task.directory); conservative(task, state); assert.equal(state.cleanupStatus, 'unknown'); assert.equal(state.status, 'needsReview'); assert.equal(state.recovery.sentRequests, 0); after.push(state); }
  const effect = after[0].effects[0]; assert.equal(effect.outcome, 'accepted'); assert.equal(effect.verification, 'passed');
  const owner = 'effect-' + effect.effectKey;
  assert.equal(store.pendingReferenceStatus(owner).active, true);
  await reconcileTask(writer.directory); assert.equal(calls(writer).length, 1); assert.equal(store.pendingReferenceStatus(owner).active, true);
  assert.deepEqual(calls(writer), receiptBefore);
  reports.push({ scenario: 'whole-volume-offline-after-commit', injected: offline, unavailableErrors: errors, before: [writeBefore, peerBefore],
    restored: restoredOffline, recovered: after, unaffected: offlineUnaffected, authorityReceipts: receiptBefore, requests: 1, resendRequests: 0, pendingActive: true });
  json(path.join(control, 'offline.json'), reports.at(-1));
} catch (error) { failure = error; }
finally {
  const cleanup = { errors: [] };
  try { cleanup.restored = volume('restore'); } catch (e) { cleanup.errors.push('volume-restore: ' + e.message); }
  for (const task of tasks) {
    try {
      if (!task.plan && !fs.existsSync(path.join(task.directory, 'plan.json'))) continue;
      const state = task.state || stateOf(task);
      if (processIdentity(state.supervisorPid, state.supervisorTicks).state === 'alive') process.kill(state.supervisorPid);
      await exited(task);
    } catch (e) { cleanup.errors.push(task.label + ': ' + e.message); }
  }
  try { if (simulationStatus(service.directory).status === 'running') await stopSimulation(service.directory); } catch (e) { cleanup.errors.push('authority: ' + e.message); }
  json(path.join(control, 'cleanup.json'), cleanup);
  if (cleanup.errors.length && !failure) failure = Error('Lab cleanup incomplete');
}
json(path.join(control, 'result.json'), { status: failure ? 'failed' : 'verified', frameworkVersion: JSON.parse(fs.readFileSync(path.join(framework, 'package.json'))).version,
  scope: 'disposable-VHDX-whole-volume-faults-only', reports: reports.map(r => r.scenario), productionRequests: 0, hostPowerLossTested: false,
  error: failure ? { name: failure.name, message: failure.message, stack: failure.stack } : null });
if (failure) throw failure;
console.log(JSON.stringify({ status: 'verified', scenarios: reports.map(r => r.scenario), control }));
