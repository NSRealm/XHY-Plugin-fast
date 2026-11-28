'use strict';
// Repository-only, synthetic lab. No shutdown, reboot, disk mutation or production service.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { verifyBaseline } = require('./framework-acceptance.cjs');
const ROOT = path.resolve(__dirname, '..');
const FILES = ['scripts/framework-host-lab.cjs', 'scripts/framework-host-observation.ps1'];
const sha = value => createHash('sha256').update(value).digest('hex');
const relative = value => path.relative(ROOT, value).replaceAll('\\', '/');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const HOLD_MS = 15 * 60 * 1000;
function requireValue(value, message) { if (!value) throw Error(message); }
function regular(file) {
  const full = path.resolve(file);
  let existing;
  for (let p = full; p !== path.dirname(p); p = path.dirname(p)) {
    requireValue(!/[. ]$/.test(path.basename(p)), 'Windows alias path refused');
    if (fs.existsSync(p)) {
      requireValue(!fs.lstatSync(p).isSymbolicLink(), 'Links and junctions refused');
      existing ??= p;
    }
  }
  if (process.platform === 'win32' && existing) requireValue(!path.relative(existing, fs.realpathSync.native(existing)), 'Links and junctions refused');
  return full;
}
function within(parent, file) {
  const full = regular(file), rel = path.relative(regular(parent), full);
  requireValue(rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep), 'Path escapes owned root');
  return full;
}
function bytes(file, limit = 32 * 1024 * 1024) {
  regular(file); const stat = fs.statSync(file);
  requireValue(stat.isFile() && stat.nlink === 1 && stat.size <= limit, 'Expected bounded regular evidence file');
  return fs.readFileSync(file);
}
const read = file => JSON.parse(bytes(file).toString('utf8'));
function write(file, value) {
  regular(file); const data = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  const fd = fs.openSync(file, 'wx');
  try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function seal(value) { return { ...value, digest: sha(JSON.stringify(value)) }; }
function unseal(value) {
  const { digest, ...body } = value;
  requireValue(digest === sha(JSON.stringify(body)), 'Evidence digest mismatch'); return body;
}
function parse(args) {
  const command = args.shift();
  const allowed = { preflight: [], prepare: ['baseline', 'out', 'window-ms'], status: ['lab'], interrupt: ['lab'], recover: ['lab', 'rehearsal'], stop: ['lab'], _watchdog: ['lab'] };
  requireValue(Object.hasOwn(allowed, command), 'Commands: preflight | prepare --baseline <evidence> --out <new outputs dir> [--window-ms 30000..900000] | status/interrupt/stop --lab <dir> | recover --lab <dir> [--rehearsal]');
  const options = { command };
  while (args.length) {
    const option = args.shift(); requireValue(option.startsWith('--'), 'Options must start with --');
    const name = option.slice(2);
    requireValue(allowed[command].includes(name) && !Object.hasOwn(options, name), 'Unknown or repeated option');
    if (name === 'rehearsal') options[name] = true;
    else { const value = args.shift(); requireValue(value && !value.startsWith('--'), 'Missing option value'); options[name] = value; }
  }
  for (const name of allowed[command].filter(n => !['rehearsal', 'window-ms'].includes(n))) requireValue(options[name], 'Missing ' + name);
  if (command === 'prepare') {
    const value = options['window-ms'] ?? String(HOLD_MS);
    requireValue(/^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) >= 30000 && Number(value) <= HOLD_MS, 'Window must be an integer from 30000 to 900000 milliseconds');
    options.windowMs = Number(value); delete options['window-ms'];
  }
  if (options.out) {
    options.out = within(path.join(ROOT, 'outputs'), options.out);
    requireValue(!fs.existsSync(options.out), 'Output already exists');
  }
  if (options.lab) options.lab = within(path.join(ROOT, 'outputs'), options.lab);
  return options;
}
function observation() {
  requireValue(process.platform === 'win32', 'Windows host required');
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, FILES[1])],
    { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  requireValue(result.status === 0 && !result.error, 'Host observation failed: ' + (result.stderr || result.error?.message));
  return JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
}
function validateObservation(value) {
  requireValue(value?.schemaVersion === 1 && value.kind === 'xhy-host-observation' && /^[a-f0-9]{64}$/.test(value.machineHash), 'Invalid host observation');
  requireValue(Number.isFinite(Date.parse(value.bootTime)) && Number.isFinite(Date.parse(value.sampledAt)) && Date.parse(value.bootTime) <= Date.parse(value.sampledAt), 'Invalid boot time');
  requireValue(/^\d+$/.test(value.eventLog?.latestRecordId) && /^\d+$/.test(value.eventLog?.oldestRecordId) && Array.isArray(value.events), 'Invalid event observations');
  for (const event of value.events) requireValue(/^\d+$/.test(event.recordId) && Number.isFinite(Date.parse(event.time)) && typeof event.provider === 'string', 'Invalid event record');
}
function classify(before, after, expiresAt, rehearsal = false) {
  validateObservation(before); validateObservation(after);
  requireValue(before.machineHash === after.machineHash, 'Host identity changed');
  requireValue(Date.parse(after.sampledAt) >= Date.parse(before.sampledAt), 'Observation clock moved backwards');
  const changed = Date.parse(before.bootTime) !== Date.parse(after.bootTime);
  if (rehearsal) {
    requireValue(!changed, 'Process rehearsal must stay within the original boot');
    return { kind: 'owned-process-interruption', bootChanged: false, uncleanBootObserved: false, hostPowerLossTested: false, hardwareDurabilityTested: false };
  }
  requireValue(changed && Date.parse(after.bootTime) > Date.parse(before.sampledAt), 'No new host boot; cannot claim cross-boot recovery');
  requireValue(Date.parse(after.bootTime) <= Date.parse(expiresAt), 'Boot occurred outside the prepared fault window');
  requireValue(before.eventLog.queryComplete === true && after.eventLog.queryComplete === true &&
    BigInt(after.eventLog.latestRecordId) >= BigInt(before.eventLog.latestRecordId) &&
    BigInt(after.eventLog.oldestRecordId) <= BigInt(before.eventLog.latestRecordId), 'System event log continuity unavailable');
  const events = after.events.filter(e => BigInt(e.recordId) > BigInt(before.eventLog.latestRecordId) &&
    Date.parse(e.time) >= Date.parse(after.bootTime) - 120000 && Date.parse(e.time) <= Date.parse(after.sampledAt));
  const unclean = events.some(e => e.id === 41 && e.provider === 'Microsoft-Windows-Kernel-Power');
  return { kind: unclean ? 'unclean-host-reboot-observed' : 'host-reboot-cause-unclassified', bootChanged: true,
    uncleanBootObserved: unclean, events, hostPowerLossTested: false, hardwareDurabilityTested: false };
}
async function api(framework) {
  const imp = name => import(pathToFileURL(path.join(framework, name)).href);
  const modules = await Promise.all(['dist/packages/registry/store.js', 'dist/packages/supervisor/tasks.js', 'dist/packages/supervisor/reconcile.js',
    'dist/packages/testkit/fake-write.js', 'dist/packages/testkit/fake-transport.js', 'dist/packages/windows-process/index.js',
    'dist/packages/persistence/journal.js', 'dist/packages/persistence/artifacts.js', 'scripts/python-lock.mjs'].map(imp));
  return Object.assign({}, ...modules);
}
async function waitFor(fn, check, limit = 45000) {
  const end = Date.now() + limit;
  do { const value = await fn(); if (check(value)) return value; await pause(80); } while (Date.now() < end);
  throw Error('Owned lab condition timed out');
}
function verifyRuntimeFiles(directory, manifest) {
  regular(directory);
  for (const [name, hash] of Object.entries(manifest.files)) requireValue(sha(bytes(within(directory, path.join(directory, name)))) === hash, 'Original framework file changed: ' + name);
}
function scriptHashes() { return Object.fromEntries(FILES.map(name => [name, sha(bytes(path.join(ROOT, name)))])); }
function validateCheckpoint(saved) {
  requireValue(saved.schemaVersion === 1 && /^[a-f0-9]{64}$/.test(saved.ownerDigest) && Number.isFinite(Date.parse(saved.expiresAt)), 'Invalid checkpoint header');
  validateObservation(saved.observation);
  requireValue(Array.isArray(saved.runs) && saved.runs.length === 2, 'Expected source and package checkpoints');
  for (const [index, run] of saved.runs.entries()) {
    requireValue(run.name === ['source', 'package'][index] && Array.isArray(run.tasks) && run.tasks.length === 3, 'Unexpected checkpoint run');
    for (const [i, task] of run.tasks.entries()) {
      requireValue(task.role === ['completed', 'artifact', 'writer'][i] && Array.isArray(task.identities), 'Unexpected checkpoint task path');
      const expected = task.role === 'completed' ? [] : [
        ['supervisor', task.state?.supervisorPid, task.state?.supervisorTicks], ['guardian', task.state?.process?.guardianPid], ['worker', task.state?.process?.pid]];
      requireValue(task.identities.length === expected.length, 'Unexpected checkpoint process count');
      for (const [p, identity] of task.identities.entries()) {
        const [role, pid, ticks] = expected[p];
        requireValue(identity.role === role && identity.pid === pid && Number.isSafeInteger(pid) && pid > 0 && /^\d+$/.test(identity.ticks) &&
          (ticks === undefined || ticks === identity.ticks), 'Checkpoint process binding changed');
      }
    }
  }
}
function loadLab(directory, checkpoint = true) {
  const lab = within(path.join(ROOT, 'outputs'), directory), owner = unseal(read(path.join(lab, 'owner.json')));
  requireValue(owner.kind === 'xhy-host-recovery-lab' && owner.schemaVersion === 2 && owner.lab === lab, 'Use the original lab scripts for this owner format');
  requireValue(Number.isSafeInteger(owner.preparer?.pid) && owner.preparer.pid > 0 && /^\d+$/.test(owner.preparer.ticks) &&
    Number.isSafeInteger(owner.windowMs) && owner.windowMs >= 30000 && owner.windowMs <= HOLD_MS &&
    Date.parse(owner.expiresAt) === Date.parse(owner.createdAt) + owner.windowMs, 'Invalid preparation owner or expiry');
  requireValue(JSON.stringify(owner.scripts) === JSON.stringify(scriptHashes()), 'Use the original lab scripts');
  const baseline = verifyBaseline(ROOT, owner.baseline, '0.10.0');
  requireValue(owner.baselineSha256 === sha(baseline.evidenceFile.bytes) && owner.frameworkContentHash === baseline.bundle.contentHash, 'Original baseline changed');
  const foreign = within(os.tmpdir(), owner.foreign);
  requireValue(path.dirname(foreign) === path.resolve(os.tmpdir()) && path.basename(foreign) === 'xhy-host-package-' + owner.id, 'Foreign runtime ownership mismatch');
  const runtimes = [['source', path.join(ROOT, 'framework')], ['package', path.join(foreign, 'framework')]];
  runtimes.forEach(([, runtime]) => verifyRuntimeFiles(runtime, baseline.bundle));
  const saved = checkpoint ? unseal(read(path.join(lab, 'checkpoint.json'))) : null;
  if (saved) { validateCheckpoint(saved); requireValue(saved.ownerDigest === sha(bytes(path.join(lab, 'owner.json'))), 'Checkpoint owner mismatch'); }
  return { lab, owner, baseline, runtimes, saved };
}
function watchdogRecord(loaded) {
  const file = path.join(loaded.lab, 'watchdog-ready.json');
  if (!fs.existsSync(file)) return null;
  const record = unseal(read(file));
  requireValue(record.kind === 'xhy-host-lab-watchdog' && record.ownerDigest === sha(bytes(path.join(loaded.lab, 'owner.json'))) &&
    Number.isSafeInteger(record.pid) && record.pid > 0 && /^\d+$/.test(record.ticks) && record.expiresAt === loaded.owner.expiresAt,
  'Watchdog ownership mismatch');
  return record;
}
function watchdogDecision({ stopRequested, checkpointReady, preparerState, expired }) {
  if (stopRequested) return 'disarmed';
  if (expired) return 'window-expired';
  if (!checkpointReady && preparerState === 'exited') return 'preparation-interrupted';
  return 'wait';
}
async function startWatchdog(loaded, a) {
  const log = fs.openSync(path.join(loaded.lab, 'watchdog.log'), 'wx');
  const child = spawn(process.execPath, [__filename, '_watchdog', '--lab', loaded.lab], { cwd: loaded.lab, detached: true,
    windowsHide: true, stdio: ['ignore', log, log], env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', PYTHONPATH: '' } });
  fs.closeSync(log); let error; child.once('error', value => { error = value; }); child.unref();
  await waitFor(() => {
    if (error) throw error;
    let record;
    try { record = watchdogRecord(loaded); }
    catch (value) { if (value instanceof SyntaxError) return null; throw value; }
    if (record) {
      requireValue(record.pid === child.pid && a.processIdentity(record.pid, record.ticks).state === 'alive', 'Watchdog startup identity mismatch');
      return record;
    }
    return null;
  }, Boolean, 20000);
  return watchdogRecord(loaded);
}
async function disarmWatchdog(loaded, reason) {
  const file = path.join(loaded.lab, 'watchdog-stop-request.json'), ownerDigest = sha(bytes(path.join(loaded.lab, 'owner.json')));
  if (!fs.existsSync(file)) write(file, seal({ ownerDigest, reason, requestedAt: new Date().toISOString() }));
  requireValue(unseal(read(file)).ownerDigest === ownerDigest, 'Watchdog stop request has a different owner');
  const record = watchdogRecord(loaded);
  if (!record) return { state: 'not-started' };
  const a = await api(loaded.runtimes[0][1]);
  await waitFor(() => a.processIdentity(record.pid, record.ticks), p => p.state === 'exited');
  return { ...record, state: 'exited' };
}
async function watchdog(options) {
  const loaded = loadLab(options.lab, false), a = await api(loaded.runtimes[0][1]), current = observation();
  requireValue(current.machineHash === loaded.owner.before.machineHash && current.bootTime === loaded.owner.before.bootTime, 'Watchdog cannot be restarted in another host boot');
  const identity = a.processIdentity(process.pid); requireValue(identity.state === 'alive' && identity.ticks, 'Cannot bind watchdog process');
  const ownerDigest = sha(bytes(path.join(loaded.lab, 'owner.json')));
  write(path.join(loaded.lab, 'watchdog-ready.json'), seal({ kind: 'xhy-host-lab-watchdog', ownerDigest, pid: process.pid, ticks: identity.ticks, expiresAt: loaded.owner.expiresAt }));
  const remaining = Math.max(0, Date.parse(loaded.owner.expiresAt) - Date.now()), monotonicEnd = performance.now() + remaining;
  let reason, cleanup = null, failure;
  try {
    while (true) {
      const stopFile = path.join(loaded.lab, 'watchdog-stop-request.json'), stopRequested = fs.existsSync(stopFile);
      if (stopRequested) requireValue(unseal(read(stopFile)).ownerDigest === ownerDigest, 'Wrong watchdog stop owner');
      reason = watchdogDecision({ stopRequested, checkpointReady: fs.existsSync(path.join(loaded.lab, 'checkpoint.json')),
        preparerState: a.processIdentity(loaded.owner.preparer.pid, loaded.owner.preparer.ticks).state,
        expired: Date.now() >= Date.parse(loaded.owner.expiresAt) || performance.now() >= monotonicEnd });
      if (reason !== 'wait') break;
      await pause(250);
    }
    if (reason !== 'disarmed') {
      // Stop the exact preparing CLI first, so it cannot submit a task after cleanup inspected the directories.
      terminateOwned(a, loaded.owner.preparer);
      await waitFor(() => a.processIdentity(loaded.owner.preparer.pid, loaded.owner.preparer.ticks), p => p.state === 'exited');
      cleanup = await stopOwned(loadLab(loaded.lab, false));
    }
  } catch (error) { failure = error; }
  const result = { status: failure ? 'failed' : 'finished', reason, ownerDigest, cleanup, error: failure?.message ?? null,
    finishedAt: new Date().toISOString(), hostPowerLossTested: false, formalI20Complete: false };
  write(path.join(loaded.lab, 'watchdog-result.json'), result);
  if (failure) throw failure;
  return result;
}
function receiptFiles(directory) {
  return Object.fromEntries(fs.readdirSync(directory).sort().map(name => {
    requireValue(/^[a-f0-9-]+\.json$/.test(name), 'Unexpected authority receipt name');
    return [name, sha(bytes(path.join(directory, name)))];
  }));
}
function journalPrefix(directory) {
  const data = bytes(path.join(directory, 'journal/events.jsonl'));
  return { bytes: data.length, sha256: sha(data) };
}
function checkPrefix(directory, expected) {
  const data = bytes(path.join(directory, 'journal/events.jsonl'));
  requireValue(data.length >= expected.bytes && sha(data.subarray(0, expected.bytes)) === expected.sha256, 'Committed journal prefix changed');
}
function identities(a, state) {
  return [['supervisor', state.supervisorPid, state.supervisorTicks], ['guardian', state.process?.guardianPid], ['worker', state.process?.pid]].map(([role, pid, ticks]) => {
    requireValue(Number.isSafeInteger(pid) && pid > 0, 'Missing owned process identity');
    const identity = a.processIdentity(pid, ticks);
    requireValue(identity.state === 'alive' && /^\d+$/.test(identity.ticks), 'Original process is not alive');
    return { role, pid, ticks: identity.ticks };
  });
}
function taskSnapshot(a, role, control) {
  const directory = path.join(control, role), plan = a.loadPlan(directory), state = a.taskStatus(directory);
  const events = a.readJournal(directory, plan).events;
  assert.equal(events.filter(e => e.type === 'attempt.started').length, 1);
  if (role !== 'completed') assert.equal(state.status, 'running');
  else { assert.equal(state.status, 'completed'); assert.equal(state.cleanupStatus, 'verified'); }
  const ref = new a.ModuleStore(path.join(control, 'store')).resolveReference(plan.taskId).reference;
  requireValue(ref.referenceDigest === plan.referenceDigest, 'Original reference mismatch');
  return { role, taskId: plan.taskId, planDigest: plan.planDigest, planSha256: sha(bytes(path.join(directory, 'plan.json'))),
    reference: ref, journal: journalPrefix(directory), state,
    identities: role === 'completed' ? [] : identities(a, state),
    artifacts: a.verifyArtifacts(directory, events).map(v => ({ artifactId: v.artifactId, sha256: sha(bytes(path.join(directory, 'artifacts', v.artifactId))) })) };
}
async function prepare(options) {
  const baseline = verifyBaseline(ROOT, options.baseline, '0.10.0'), before = observation(); validateObservation(before);
  const lab = options.out, id = randomUUID(), foreign = path.join(os.tmpdir(), 'xhy-host-package-' + id), installed = path.join(foreign, 'framework');
  fs.mkdirSync(lab, { recursive: true }); fs.mkdirSync(installed, { recursive: true });
  for (const [name, hash] of Object.entries(baseline.bundle.files)) {
    const target = within(installed, path.join(installed, name)), data = bytes(path.join(baseline.bundleDirectory, name));
    requireValue(sha(data) === hash, 'Baseline copy changed'); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, data, { flag: 'wx' });
  }
  const npm = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const result = spawnSync(process.execPath, [npm, 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd: installed, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', PYTHONPATH: '' } });
  fs.writeFileSync(path.join(lab, 'install.log'), (result.stdout || '') + '\n' + (result.stderr || ''), { flag: 'wx' });
  requireValue(result.status === 0 && !result.error, 'Offline installation failed');
  const sourceApi = await api(path.join(ROOT, 'framework')), preparingIdentity = sourceApi.processIdentity(process.pid);
  requireValue(preparingIdentity.state === 'alive' && preparingIdentity.ticks, 'Cannot bind preparing process');
  const createdAt = new Date().toISOString(), expiresAt = new Date(Date.parse(createdAt) + options.windowMs).toISOString();
  const owner = seal({ schemaVersion: 2, kind: 'xhy-host-recovery-lab', id, lab, foreign, baseline: relative(baseline.evidenceFile.full),
    baselineSha256: sha(baseline.evidenceFile.bytes), frameworkContentHash: baseline.bundle.contentHash, scripts: scriptHashes(), createdAt, before,
    expiresAt, windowMs: options.windowMs, preparer: { pid: process.pid, ticks: preparingIdentity.ticks } });
  write(path.join(lab, 'owner.json'), owner);
  const runs = [], runtimes = [['source', path.join(ROOT, 'framework')], ['package', installed]];
  try {
    const monitor = await startWatchdog(loadLab(lab, false), sourceApi);
    for (const [name, framework] of runtimes) {
      const a = await api(framework), control = path.join(lab, name); fs.mkdirSync(control);
      const store = new a.ModuleStore(path.join(control, 'store')); store.initialize();
      for (const language of ['node', 'python']) {
        const source = path.join(control, language); fs.cpSync(path.join(framework, 'examples/execution', language), source, { recursive: true });
        const manifest = read(path.join(source, 'module.json')); manifest.limits.timeoutMs = options.windowMs;
        fs.writeFileSync(path.join(source, 'module.json'), JSON.stringify(manifest));
        if (language === 'python') {
          const worker = path.join(source, 'worker.py'), original = fs.readFileSync(worker, 'utf8');
          requireValue(original.includes('    return output'), 'Synthetic worker insertion point changed');
          fs.writeFileSync(worker, original.replace('    return output', '    time.sleep(' + (options.windowMs / 1000 + 1) + ')\n    return output'));
        }
        store.install(source, language === 'python' ? { executable: a.checkPython().executable } : {});
      }
      const authority = a.initializeSimulation(path.join(control, 'authority'));
      assert.equal((await a.startSimulation(authority.directory)).status, 'running');
      const run = { name, tasks: [] }; runs.push(run);
      for (const role of ['completed', 'artifact', 'writer']) {
        requireValue(Date.now() < Date.parse(expiresAt) && sourceApi.processIdentity(monitor.pid, monitor.ticks).state === 'alive', 'Preparation window expired or watchdog exited');
        const language = role === 'artifact' ? 'python' : 'node', module = 'synthetic.execution-' + language;
        const profile = path.join(control, role + '-profile.json'), input = path.join(control, role + '-input.json'), submissionId = randomUUID();
        write(profile, { schemaVersion: 1, id: 'host-lab', modules: [{ id: module, version: '1.0.0', config: {} }], bindings: {} });
        write(input, { text: 'host recovery 中文', sourceId: '9223372036854775807', mode: role === 'writer' ? 'effect' : 'normal' });
        const simulation = path.join(control, 'writer-simulation.json');
        if (role === 'writer') write(simulation, { kind: 'fake-write', directory: authority.directory, serviceId: authority.serviceId, scope: submissionId,
          behavior: 'normal', delayMs: 0, transport: 'process', pauseAt: 'after-send' });
        const directory = path.join(control, role), accepted = await a.submitTask({ store: store.root, profile, input, module, operation: 'run', runDir: directory,
          submissionId, ...(role === 'writer' ? { simulation } : {}) });
        assert.equal(accepted.acceptance, 'accepted');
        await waitFor(() => a.taskStatus(directory), state => role === 'completed' ? state.status === 'completed' && state.cleanupStatus === 'verified' :
          role === 'artifact' ? a.verifyArtifacts(directory, a.readJournal(directory, a.loadPlan(directory)).events).length === 1 :
            a.readJournal(directory, a.loadPlan(directory)).events.some(e => e.type === 'simulation.paused' && e.payload.phase === 'after-send'));
        run.tasks.push(taskSnapshot(a, role, control));
      }
      run.authority = a.simulationStatus(authority.directory); run.receipts = receiptFiles(path.join(authority.directory, 'calls'));
      assert.equal(Object.keys(run.receipts).length, 1);
    }
    const ready = observation(); requireValue(ready.bootTime === before.bootTime && ready.machineHash === before.machineHash, 'Host changed during preparation');
    // Re-read every live boundary immediately before sealing the checkpoint.
    for (const [index, [, framework]] of runtimes.entries()) {
      const a = await api(framework), run = runs[index], control = path.join(lab, run.name);
      run.tasks = run.tasks.map(task => taskSnapshot(a, task.role, control));
      verifyRuntimeFiles(framework, baseline.bundle);
    }
    requireValue(Date.now() < Date.parse(expiresAt) && sourceApi.processIdentity(monitor.pid, monitor.ticks).state === 'alive', 'Fault window expired before checkpoint');
    const saved = seal({ schemaVersion: 1, ownerDigest: sha(bytes(path.join(lab, 'owner.json'))), observation: ready, expiresAt, runs });
    write(path.join(lab, 'checkpoint.json'), saved);
    return { status: 'prepared', lab: relative(lab), expiresAt, liveTasks: 4, completedControls: 2, productionRequests: 0,
      automaticCleanup: monitor, hostPowerLossTested: false, next: 'The watchdog cleans owned processes when this window expires. After an externally arranged host fault use recover --lab. interrupt is a process-only rehearsal.' };
  } catch (error) {
    try { await stop({ lab }); } catch (cleanupError) { write(path.join(lab, 'cleanup-error.json'), { error: cleanupError.message }); }
    write(path.join(lab, 'prepare-failed.json'), { error: error.message }); throw error;
  }
}
async function inspectLab(options) {
  const loaded = loadLab(options.lab), current = observation(), runs = [];
  for (const [index, [name, framework]] of loaded.runtimes.entries()) {
    const a = await api(framework), saved = loaded.saved.runs[index];
    runs.push({ name, tasks: saved.tasks.map(task => {
      const directory = path.join(loaded.lab, name, task.role); checkTask(a, directory, task);
      return { role: task.role, state: a.taskStatus(directory), identities: task.identities.map(p => ({ ...p, observed: a.processIdentity(p.pid, p.ticks).state })) };
    }), authority: a.simulationStatus(path.join(loaded.lab, name, 'authority')) });
  }
  const monitor = watchdogRecord(loaded), a = await api(loaded.runtimes[0][1]);
  return { status: 'observed', bootChanged: current.bootTime !== loaded.saved.observation.bootTime, expiresAt: loaded.saved.expiresAt, observation: current, runs,
    watchdog: monitor ? { ...monitor, state: a.processIdentity(monitor.pid, monitor.ticks).state } : null };
}
function checkTask(a, directory, saved) {
  assert.equal(sha(bytes(path.join(directory, 'plan.json'))), saved.planSha256, 'Original plan changed');
  const plan = a.loadPlan(directory); assert.equal(plan.taskId, saved.taskId); assert.equal(plan.planDigest, saved.planDigest);
  checkPrefix(directory, saved.journal);
  assert.deepEqual(new a.ModuleStore(plan.store).resolveReference(plan.taskId).reference, saved.reference, 'Original version pin changed');
  assert.equal(a.readJournal(directory, plan).events.filter(e => e.type === 'attempt.started').length, 1, 'A new attempt was started');
  for (const artifact of saved.artifacts) assert.equal(sha(bytes(path.join(directory, 'artifacts', artifact.artifactId))), artifact.sha256, 'Committed artifact changed');
}
function terminateOwned(a, identity, kill = pid => process.kill(pid)) {
  requireValue(Number.isSafeInteger(identity.pid) && identity.pid > 0 && /^\d+$/.test(identity.ticks), 'Missing original process identity');
  const before = a.processIdentity(identity.pid, identity.ticks);
  if (before.state === 'exited') return false;
  requireValue(before.state === 'alive', 'Original process state unknown; not terminating');
  try { kill(identity.pid); return true; }
  catch (error) {
    // Closing the guardian can let its supervisor exit between the identity probe and kill.
    if (error.code === 'ESRCH' && a.processIdentity(identity.pid, identity.ticks).state === 'exited') return false;
    throw error;
  }
}
async function interrupt(options) {
  const loaded = loadLab(options.lab), current = observation();
  classify(loaded.saved.observation, current, loaded.saved.expiresAt, true);
  requireValue(Date.now() < Date.parse(loaded.saved.expiresAt), 'Prepared fault window expired');
  const target = path.join(loaded.lab, 'process-interruption.json'); requireValue(!fs.existsSync(target), 'Rehearsal already recorded');
  const groups = [];
  for (const [index, [name, framework]] of loaded.runtimes.entries()) {
    const a = await api(framework), saved = loaded.saved.runs[index], list = [];
    for (const task of saved.tasks.filter(t => t.role !== 'completed')) {
      const directory = path.join(loaded.lab, name, task.role); checkTask(a, directory, task);
      assert.equal(a.taskStatus(directory).status, 'running');
      const config = read(path.join(directory, 'job-config.json'));
      assert.equal(config.ownerPid, task.state.supervisorPid);
      for (const role of ['guardian', 'supervisor']) list.push(task.identities.find(p => p.role === role));
    }
    list.unshift({ role: 'authority', pid: saved.authority.pid, ticks: saved.authority.ticks });
    for (const p of list) assert.equal(a.processIdentity(p.pid, p.ticks).state, 'alive', 'Owned target changed');
    groups.push({ name, a, list, saved });
  }
  write(path.join(loaded.lab, 'interruption-intent.json'), { kind: 'owned-process-only', checkpointSha256: sha(bytes(path.join(loaded.lab, 'checkpoint.json'))), observation: current, targets: groups.map(g => ({ name: g.name, identities: g.list })) });
  const killed = [];
  for (const group of groups) {
    for (const p of group.list) {
      if (group.a.processIdentity(p.pid, p.ticks).state === 'alive') { if (terminateOwned(group.a, p)) killed.push({ name: group.name, ...p }); }
      else requireValue(p.role === 'supervisor', 'Target exited before injection');
    }
    await waitFor(() => group.saved.tasks.flatMap(t => t.identities).every(p => group.a.processIdentity(p.pid, p.ticks).state === 'exited'), Boolean);
  }
  write(target, seal({ kind: 'owned-process-only', checkpointSha256: sha(bytes(path.join(loaded.lab, 'checkpoint.json'))), observation: current, killed }));
  await disarmWatchdog(loaded, 'process-interruption-finished');
  return { status: 'interrupted', killed: killed.length, hostPowerLossTested: false };
}
async function recover(options) {
  const loaded = loadLab(options.lab), current = observation();
  if (options.rehearsal) {
    const injected = unseal(read(path.join(loaded.lab, 'process-interruption.json')));
    requireValue(injected.kind === 'owned-process-only' && injected.checkpointSha256 === sha(bytes(path.join(loaded.lab, 'checkpoint.json'))), 'Missing original process interruption evidence');
  } else requireValue(!fs.existsSync(path.join(loaded.lab, 'interruption-intent.json')), 'A process rehearsal cannot be promoted to a host fault');
  const classification = classify(loaded.saved.observation, current, loaded.saved.expiresAt, !!options.rehearsal);
  await disarmWatchdog(loaded, 'verification-only-recovery');
  const attempt = path.join(loaded.lab, 'recovery-' + randomUUID()); fs.mkdirSync(attempt);
  const report = { schemaVersion: 1, status: 'running', classification, checkpointSha256: sha(bytes(path.join(loaded.lab, 'checkpoint.json'))), runs: [], productionRequests: 0, formalI20Complete: false };
  write(path.join(attempt, 'before.json'), { observation: current, classification });
  try {
    for (const [index, [name, framework]] of loaded.runtimes.entries()) {
      const a = await api(framework), saved = loaded.saved.runs[index], control = path.join(loaded.lab, name), authority = path.join(control, 'authority');
      for (const task of saved.tasks) {
        checkTask(a, path.join(control, task.role), task);
        for (const p of task.identities) assert.equal(a.processIdentity(p.pid, p.ticks).state, 'exited', 'Original process still alive or unknown');
      }
      assert.deepEqual(receiptFiles(path.join(authority, 'calls')), saved.receipts, 'Authority receipts changed or lost');
      const beforeService = a.simulationStatus(authority); assert.equal(beforeService.status, 'stopped', 'Original authority must be stopped');
      const result = { name, tasks: [], requestsBefore: Object.keys(saved.receipts).length, requestsAfter: null, startedService: null, stoppedService: null };
      report.runs.push(result);
      try {
        result.startedService = await a.startSimulation(authority); assert.equal(result.startedService.status, 'running');
        for (const task of saved.tasks) {
          const directory = path.join(control, task.role), recovered = [];
          for (let count = 0; count < 2; count++) {
            const state = await a.reconcileTask(directory); checkTask(a, directory, task);
            assert.equal(state.recovery.sentRequests, 0);
            if (task.role === 'completed') { assert.equal(state.status, 'completed'); assert.deepEqual(state.output, { text: 'HOST RECOVERY 中文', sourceId: '9223372036854775807' }); }
            else { assert.ok(['failed', 'needsReview', 'cancelled'].includes(state.status)); assert.ok(state.output == null); }
            let pendingActive = null;
            if (task.role === 'writer') {
              assert.equal(state.effects.length, 1); assert.equal(state.effects[0].outcome, 'accepted'); assert.equal(state.effects[0].verification, 'passed');
              pendingActive = new a.ModuleStore(path.join(control, 'store')).pendingReferenceStatus('effect-' + state.effects[0].effectKey).active;
              if (state.cleanupStatus === 'unknown') { assert.equal(state.status, 'needsReview'); assert.equal(pendingActive, true); }
            }
            if (task.role === 'artifact') assert.equal(state.artifacts.length, 1);
            recovered.push({ state, pendingActive });
          }
          result.tasks.push({ role: task.role, taskId: task.taskId, recovered });
        }
        const afterReceipts = receiptFiles(path.join(authority, 'calls')); assert.deepEqual(afterReceipts, saved.receipts);
        result.requestsAfter = Object.keys(afterReceipts).length;
        result.resendRequests = 0;
      } finally { result.stoppedService = await a.stopSimulation(authority); assert.equal(result.stoppedService.status, 'stopped'); }
    }
    report.status = 'verified';
  } catch (error) { report.status = 'failed'; report.error = { message: error.message, code: error.code || null }; }
  write(path.join(attempt, 'recovery-evidence.json'), report);
  if (report.status !== 'verified') throw Error('Recovery verification failed; inspect ' + relative(attempt));
  return { status: 'verified', evidence: relative(path.join(attempt, 'recovery-evidence.json')), classification, runs: report.runs.map(r => ({ name: r.name, tasks: r.tasks.length, requestsBefore: r.requestsBefore, requestsAfter: r.requestsAfter, resendRequests: r.resendRequests })), formalI20Complete: false };
}
async function stopOwned(loaded) {
  const outcomes = [], errors = [];
  requireValue(observation().machineHash === loaded.owner.before.machineHash, 'Host identity changed');
  for (const [name, framework] of loaded.runtimes) {
    const a = await api(framework), control = path.join(loaded.lab, name);
    for (const role of ['completed', 'artifact', 'writer']) {
      const directory = path.join(control, role); if (!fs.existsSync(path.join(directory, 'plan.json'))) continue;
      try {
      const plan = a.loadPlan(directory); assert.equal(plan.store, path.join(control, 'store'));
      const state = a.taskStatus(directory);
      {
        requireValue(Number.isSafeInteger(state.supervisorPid) && state.supervisorPid > 0 && /^\d+$/.test(state.supervisorTicks), 'Task startup has no confirmed process owner; cleanup remains unknown');
        const descendants = [state.process?.guardianPid, state.process?.pid].filter(Boolean).map(pid => ({ pid, identity: a.processIdentity(pid) }));
        terminateOwned(a, { pid: state.supervisorPid, ticks: state.supervisorTicks });
        await waitFor(() => a.processIdentity(state.supervisorPid, state.supervisorTicks), p => p.state === 'exited');
        for (const p of descendants) {
          requireValue(p.identity.state !== 'unknown', 'Cleanup identity unavailable');
          if (p.identity.state === 'alive') await waitFor(() => a.processIdentity(p.pid, p.identity.ticks), v => v.state === 'exited');
        }
      }
      outcomes.push({ name, role, status: a.taskStatus(directory).status });
      } catch (error) { errors.push({ name, role, error: error.message }); }
    }
    const authority = path.join(control, 'authority');
    if (fs.existsSync(path.join(authority, 'service.json'))) {
      try { const state = await a.stopSimulation(authority); assert.equal(state.status, 'stopped'); outcomes.push({ name, authority: state }); }
      catch (error) { errors.push({ name, role: 'authority', error: error.message }); }
    }
  }
  write(path.join(loaded.lab, 'stop-' + randomUUID() + '.json'), { status: errors.length ? 'incomplete' : 'stopped', outcomes, errors });
  requireValue(!errors.length, 'Owned cleanup incomplete; inspect the retained stop report');
  return { status: 'stopped', outcomes, filesPreserved: true };
}
async function stop(options) {
  const loaded = loadLab(options.lab, false);
  requireValue(observation().machineHash === loaded.owner.before.machineHash, 'Host identity changed');
  await disarmWatchdog(loaded, 'explicit-stop');
  const a = await api(loaded.runtimes[0][1]);
  if (loaded.owner.preparer.pid !== process.pid) {
    terminateOwned(a, loaded.owner.preparer);
    await waitFor(() => a.processIdentity(loaded.owner.preparer.pid, loaded.owner.preparer.ticks), p => p.state === 'exited');
  }
  return stopOwned(loaded);
}
async function main(args) {
  const options = parse(args);
  if (options.command === 'preflight') return observation();
  return ({ prepare, status: inspectLab, interrupt, recover, stop, _watchdog: watchdog })[options.command](options);
}
module.exports = { parse, classify, validateObservation, validateCheckpoint, seal, unseal, within, checkPrefix, terminateOwned, watchdogDecision, main };
if (require.main === module) main(process.argv.slice(2)).then(value => console.log(JSON.stringify(value))).catch(error => { console.error(error.message); process.exitCode = 1; });
