'use strict';
// Native opt-in: real bounded tasks and watcher processes; never a host power operation.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process'), { createHash } = require('node:crypto'), { pathToFileURL } = require('node:url');
const { parse, unseal } = require('../scripts/framework-host-lab.cjs');
const { verifyBaseline } = require('../scripts/framework-acceptance.cjs');
const ROOT = path.resolve(__dirname, '..'), cli = path.join(ROOT, 'scripts/framework-host-lab.cjs');
const options = parse(['prepare', ...process.argv.slice(2)]), out = options.out, sha = data => createHash('sha256').update(data).digest('hex');
const rel = file => path.relative(ROOT, file).replaceAll('\\', '/'), delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = file => JSON.parse(fs.readFileSync(file)), json = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const report = { schemaVersion: 1, status: 'running', scope: 'owned-lab-window-and-preparer-lifecycle', productionRequests: 0,
  hostPowerLossTested: false, formalI20Complete: false, stages: [], scenarios: [], cleanup: [],
  scripts: Object.fromEntries(['scripts/framework-host-lab.cjs', 'scripts/framework-host-observation.ps1', 'tests/framework-host-expiry-scenarios.cjs'].map(file => [file, sha(fs.readFileSync(path.join(ROOT, file)))])) };
function launch(name, args) {
  const log = path.join(out, name + '.log'), fd = fs.openSync(log, 'wx'), started = new Date().toISOString();
  const child = spawn(process.execPath, [cli, ...args], { cwd: os.tmpdir(), windowsHide: true, stdio: ['ignore', fd, fd],
    env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', PYTHONPATH: '' } });
  let error, timedOut = false; child.once('error', value => { error = value; });
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, 180000);
  const completion = new Promise(resolve => child.once('close', exitCode => {
    clearTimeout(timer); fs.closeSync(fd); const data = fs.readFileSync(log);
    const record = { name, started, finished: new Date().toISOString(), exitCode, timedOut, error: error?.message ?? null, log: rel(log), sha256: sha(data) };
    report.stages.push(record); resolve({ ...record, text: data.toString('utf8') });
  }));
  return { child, completion };
}
async function command(name, args) {
  const value = await launch(name, args).completion;
  assert.equal(value.error, null); assert.equal(value.timedOut, false); assert.equal(value.exitCode, 0, value.text);
  return JSON.parse(value.text);
}
async function until(fn, check = Boolean, limit = 90000) {
  const end = Date.now() + limit;
  do { const value = await fn(); if (check(value)) return value; await delay(100); } while (Date.now() < end);
  throw Error('Lifecycle evidence did not arrive before deadline');
}
function ready(file) {
  if (!fs.existsSync(file)) return null;
  try { return read(file); } catch (error) { if (error instanceof SyntaxError) return null; throw error; }
}
async function main() {
  const baseline = verifyBaseline(ROOT, options.baseline, '0.10.0'); fs.mkdirSync(out, { recursive: true }); json(path.join(out, 'started.json'), report);
  const imp = name => import(pathToFileURL(path.join(ROOT, 'framework', name)).href);
  const a = Object.assign({}, ...await Promise.all(['dist/packages/windows-process/index.js', 'dist/packages/supervisor/tasks.js',
    'dist/packages/registry/store.js', 'dist/packages/testkit/fake-transport.js', 'dist/packages/persistence/journal.js'].map(imp)));
  const labs = []; let failure;
  function checkEnded(lab) {
    const owner = unseal(read(path.join(lab, 'owner.json'))), watcher = unseal(read(path.join(lab, 'watchdog-ready.json')));
    assert.equal(a.processIdentity(owner.preparer.pid, owner.preparer.ticks).state, 'exited');
    assert.equal(a.processIdentity(watcher.pid, watcher.ticks).state, 'exited');
    const checkpointFile = path.join(lab, 'checkpoint.json'), checkpoint = fs.existsSync(checkpointFile) ? unseal(read(checkpointFile)) : null;
    const tasks = [], authorities = [];
    for (const name of ['source', 'package']) {
      const control = path.join(lab, name);
      for (const role of ['completed', 'artifact', 'writer']) {
        const directory = path.join(control, role); if (!fs.existsSync(path.join(directory, 'plan.json'))) continue;
        const state = a.taskStatus(directory), plan = a.loadPlan(directory);
        assert.equal(a.processIdentity(state.supervisorPid, state.supervisorTicks).state, 'exited');
        assert.equal(a.readJournal(directory, plan).events.filter(e => e.type === 'attempt.started').length, 1);
        if (checkpoint) {
          const before = checkpoint.runs.find(r => r.name === name).tasks.find(t => t.role === role);
          assert.equal(sha(fs.readFileSync(path.join(directory, 'plan.json'))), before.planSha256);
          assert.deepEqual(new a.ModuleStore(plan.store).resolveReference(plan.taskId).reference, before.reference);
          for (const identity of before.identities) assert.equal(a.processIdentity(identity.pid, identity.ticks).state, 'exited');
          for (const artifact of before.artifacts) assert.equal(sha(fs.readFileSync(path.join(directory, 'artifacts', artifact.artifactId))), artifact.sha256);
          if (role === 'completed') assert.equal(state.status, 'completed');
          else assert.ok(['failed', 'needsReview', 'cancelled'].includes(state.status));
        }
        let pendingActive = null;
        if (role === 'writer' && state.effects.length) {
          pendingActive = new a.ModuleStore(plan.store).pendingReferenceStatus('effect-' + state.effects[0].effectKey).active;
          assert.equal(pendingActive, true); assert.equal(state.status, 'needsReview');
        }
        tasks.push({ name, role, status: state.status, cleanupStatus: state.cleanupStatus, pendingActive, attempts: 1 });
      }
      const authority = path.join(control, 'authority');
      if (fs.existsSync(path.join(authority, 'service.json'))) {
        const status = a.simulationStatus(authority); assert.equal(status.status, 'stopped');
        const calls = fs.readdirSync(path.join(authority, 'calls'));
        if (checkpoint) {
          const expected = checkpoint.runs.find(r => r.name === name).receipts; assert.equal(calls.length, 1);
          assert.deepEqual(Object.fromEntries(calls.sort().map(file => [file, sha(fs.readFileSync(path.join(authority, 'calls', file)))])), expected);
        }
        authorities.push({ name, status: status.status, writes: calls.length });
      }
    }
    return { tasks, authorities, watcher: { pid: watcher.pid, ticks: watcher.ticks, state: 'exited' } };
  }
  async function waitWatcher(lab) {
    const result = await until(() => ready(path.join(lab, 'watchdog-result.json')));
    const identity = unseal(read(path.join(lab, 'watchdog-ready.json')));
    await until(() => a.processIdentity(identity.pid, identity.ticks), p => p.state === 'exited');
    assert.equal(result.status, 'finished', result.error); return result;
  }
  try {
    const expired = path.join(out, 'expiry'); labs.push(expired);
    const accepted = await command('expiry-prepare', ['prepare', '--baseline', path.resolve(options.baseline), '--out', expired, '--window-ms', '45000']);
    assert.equal(accepted.liveTasks, 4); assert.equal(a.processIdentity(accepted.automaticCleanup.pid, accepted.automaticCleanup.ticks).state, 'alive');
    const natural = await waitWatcher(expired); assert.equal(natural.reason, 'window-expired'); assert.equal(natural.cleanup.status, 'stopped');
    report.scenarios.push({ name: 'automatic-window-expiry', result: natural, after: checkEnded(expired) });

    const abandoned = path.join(out, 'abandoned'); labs.push(abandoned);
    const preparing = launch('abandoned-prepare', ['prepare', '--baseline', path.resolve(options.baseline), '--out', abandoned, '--window-ms', '120000']);
    let pending;
    try {
      await until(() => ready(path.join(abandoned, 'source/artifact/job-config.json')));
      assert.equal(fs.existsSync(path.join(abandoned, 'checkpoint.json')), false);
      const owner = unseal(read(path.join(abandoned, 'owner.json'))); assert.equal(owner.preparer.pid, preparing.child.pid);
      assert.equal(a.processIdentity(owner.preparer.pid, owner.preparer.ticks).state, 'alive');
      preparing.child.kill();
      pending = await preparing.completion; assert.notEqual(pending.exitCode, 0); assert.equal(pending.timedOut, false);
      const interrupted = await waitWatcher(abandoned); assert.equal(interrupted.reason, 'preparation-interrupted'); assert.equal(interrupted.cleanup.status, 'stopped');
      report.scenarios.push({ name: 'preparer-interrupted-before-checkpoint', result: interrupted, after: checkEnded(abandoned) });
    } finally { if (!pending) { preparing.child.kill(); await preparing.completion; } }

    const stopped = path.join(out, 'manual'); labs.push(stopped);
    await command('manual-prepare', ['prepare', '--baseline', path.resolve(options.baseline), '--out', stopped]);
    const before = unseal(read(path.join(stopped, 'watchdog-ready.json'))); assert.equal(a.processIdentity(before.pid, before.ticks).state, 'alive');
    assert.equal((await command('manual-stop', ['stop', '--lab', stopped])).status, 'stopped');
    assert.equal((await waitWatcher(stopped)).reason, 'disarmed');
    assert.equal((await command('manual-stop-again', ['stop', '--lab', stopped])).status, 'stopped');
    report.scenarios.push({ name: 'explicit-stop-disarms-watcher', after: checkEnded(stopped) });
    for (const [file, hash] of Object.entries(baseline.bundle.files)) assert.equal(sha(fs.readFileSync(path.join(ROOT, 'framework', file))), hash);
    report.status = 'verified';
  } catch (error) { failure = error; report.status = 'failed'; report.error = error.stack; }
  finally {
    for (const lab of labs) if (fs.existsSync(path.join(lab, 'owner.json'))) {
      try { const cleanup = await command(path.basename(lab) + '-cleanup', ['stop', '--lab', lab]); report.cleanup.push({ lab: rel(lab), status: cleanup.status }); }
      catch (error) { failure ||= error; report.status = 'failed'; report.cleanup.push({ lab: rel(lab), status: 'failed', error: error.message }); }
    }
    json(path.join(out, 'expiry-evidence.json'), report);
  }
  if (failure) throw failure;
  console.log(JSON.stringify({ status: report.status, scenarios: report.scenarios.map(s => s.name), report: rel(path.join(out, 'expiry-evidence.json')), hostPowerLossTested: false, formalI20Complete: false }));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
