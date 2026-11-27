import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

// Explicit opt-in harness: requires the pinned framework host, never runs as part of Node 22 legacy tests.
assert.ok(process.env.XHY_ACCEPTANCE_FRAMEWORK, 'Set XHY_ACCEPTANCE_FRAMEWORK to the exact source or installed package root');
const framework = path.resolve(process.env.XHY_ACCEPTANCE_FRAMEWORK), cli = path.join(framework, 'dist/apps/cli/main.js');
const { checkUpstream } = await import(pathToFileURL(path.join(framework, 'scripts/upstream-lock.mjs')));
const { checkPython } = await import(pathToFileURL(path.join(framework, 'scripts/python-lock.mjs')));
const { processIdentity } = await import(pathToFileURL(path.join(framework, 'dist/packages/windows-process/index.js')));
checkUpstream(); const python = checkPython().executable;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const input = { mode: 'wait', delayMs: 7000, text: 'hello 中文', sourceId: '9223372036854775807' };
async function waitUntil(read, predicate, timeout = 15000) {
  const end = Date.now() + timeout; let value;
  do { value = await read(); if (predicate(value)) return value; await delay(30); } while (Date.now() < end);
  assert.fail('Condition not reached: ' + JSON.stringify(value));
}
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-gate-')), tasks = [];
  const write = (relative, value) => { const full = path.join(cwd, relative); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, typeof value === 'string' ? value : JSON.stringify(value)); return full; };
  const call = (args, expected = 0, extraEnv = {}) => {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, windowsHide: true, encoding: 'utf8', timeout: 20000,
      env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: path.join(cwd, 'developer/node_modules'), PYTHONPATH: path.join(cwd, 'developer/python-site'), ...extraEnv } });
    assert.equal(result.status, expected, result.stderr || result.stdout || result.error?.message); return JSON.parse(expected ? result.stderr : result.stdout);
  };
  const store = path.join(cwd, 'store'); call(['store', 'init', '--store', store]);
  const sources = {};
  const module = (language, id) => {
    const directory = path.join(cwd, 'developer/modules', id);
    fs.cpSync(path.join(framework, 'examples/execution', language), directory, { recursive: true, force: false, errorOnExist: true });
    const file = path.join(directory, 'module.json'), manifest = JSON.parse(fs.readFileSync(file)); manifest.id = id; manifest.limits.timeoutMs = 20000;
    fs.writeFileSync(file, JSON.stringify(manifest)); return directory;
  };
  const install = (directory, language, expected = 0) => call(['module', 'install', '--store', store, '--directory', directory, ...(language === 'python' ? ['--runtime', python] : [])], expected);
  for (const language of ['node', 'python']) { sources[language] = module(language, 'synthetic.healthy-' + language); install(sources[language], language); }
  const start = (id, value = input) => {
    const directory = path.join(cwd, 'runs', 'task-' + tasks.length), profile = write('profile-' + tasks.length + '.json', { schemaVersion: 1, id: 'cross-stage', modules: [{ id, version: '1.0.0', config: {} }], bindings: {} });
    const task = { directory }; tasks.push(task);
    const accepted = call(['task', 'submit', '--store', store, '--profile', profile, '--module', id, '--operation', 'run', '--input', write('input-' + tasks.length + '.json', value), '--run-dir', directory]);
    assert.equal(accepted.acceptance, 'accepted'); return task;
  };
  const state = task => call(['task', 'status', '--run-dir', task.directory]);
  async function done(task) {
    let value; const until = Date.now() + 30000;
    do { value = state(task); if (!['running', 'prepared'].includes(value.status)) break; await delay(50); } while (Date.now() < until);
    assert.ok(!['running', 'prepared'].includes(value.status), JSON.stringify(value));
    if (value.supervisorPid) {
      const stop = Date.now() + 7000;
      while (Date.now() < stop && processIdentity(value.supervisorPid, value.supervisorTicks).state !== 'exited') await delay(40);
      assert.equal(processIdentity(value.supervisorPid, value.supervisorTicks).state, 'exited');
    }
    return state(task);
  }
  function successful(task, value) {
    assert.equal(value.status, 'completed', JSON.stringify(value)); assert.equal(value.cleanupStatus, 'verified');
    assert.deepEqual(value.output, { text: 'HELLO 中文', sourceId: input.sourceId }); assert.equal(value.progressCount, 2); assert.equal(value.artifacts.length, 1);
    assert.equal(sha(fs.readFileSync(path.join(task.directory, 'artifacts', value.artifacts[0].artifactId))), value.artifacts[0].sha256);
    assert.equal(value.process.atomicJobAssignment, true); assert.equal(value.processExit.exit.activeProcesses, 0);
  }
  function peers() {
    const b = start('synthetic.healthy-node'), c = start('synthetic.healthy-python');
    assert.equal(state(b).status, 'running'); assert.equal(state(c).status, 'running'); return [b, c];
  }
  async function verifyPeers(peers) {
    const states = await Promise.all(peers.map(done)); states.forEach((s, i) => successful(peers[i], s));
    assert.equal(states[0].artifacts[0].sha256, states[1].artifacts[0].sha256); return states;
  }
  t.after(async () => {
    for (const task of tasks) { try { call(['task', 'cancel', '--run-dir', task.directory]); await done(task); } catch { } }
    assert.equal(path.dirname(path.resolve(cwd)), path.resolve(os.tmpdir())); assert.ok(path.basename(cwd).startsWith('xhy-gate-'));
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  });
  return { cwd, write, call, store, module, install, start, state, done, peers, verifyPeers };
}

test('gate I07 malformed discovery and installation preserve running Node and Python peers', { timeout: 45000 }, async t => {
  const f = fixture(t), bad = f.module('node', 'synthetic.malformed');
  fs.writeFileSync(path.join(bad, 'module.json'), '{broken');
  const peers = f.peers(), discovered = f.call(['module', 'list', '--directory', path.join(f.cwd, 'developer/modules')]);
  assert.equal(discovered.filter(row => row.status === 'available').length, 2);
  assert.equal(discovered.filter(row => row.status === 'unavailable').length, 1);
  assert.equal(f.install(bad, 'node', 1).code, 'inputInvalid'); // CLI rejects malformed JSON before installation; discovery classifies the package unavailable.
  const states = await f.verifyPeers(peers); t.diagnostic(JSON.stringify({ criterion: 'I07', malformed: 'unavailable', healthy: states.map(s => ({ status: s.status, artifact: s.artifacts[0].sha256 })) }));
});

for (const language of ['node', 'python']) test('gate I07 ' + language + ' import-time crash preserves unrelated outputs and clears its Job', { timeout: 45000 }, async t => {
  const f = fixture(t), id = 'synthetic.init-' + language, source = f.module(language, id);
  fs.writeFileSync(path.join(source, language === 'node' ? 'worker.mjs' : 'worker.py'), language === 'node' ? "throw new Error('synthetic-init-failure');\n" : "raise RuntimeError('synthetic-init-failure')\n");
  f.install(source, language); const peers = f.peers(), task = f.start(id, { ...input, mode: 'normal' });
  const state = await f.done(task); assert.equal(state.status, 'failed', JSON.stringify(state)); assert.equal(state.cleanupStatus, 'verified'); assert.equal(state.output, null);
  assert.equal(state.error.code, 'workerCrashed'); assert.equal(state.progressCount || 0, 0); await f.verifyPeers(peers);
});

const dependencyCases = [
  { name: 'root node_modules', language: 'node', source: "import { marker } from 'xhy-undeclared-peer'; export const probe = marker; export async function run(value) { return value; }\n" },
  { name: 'another module internal file', language: 'node', source: "import { marker } from '../unselected-peer/internal.mjs'; export const probe = marker; export async function run(value) { return value; }\n" },
  { name: 'Python external search path', language: 'python', source: "import xhy_undeclared_peer\nprobe = xhy_undeclared_peer.marker\ndef run(value, config, context):\n    return value\n" },
];
for (const spec of dependencyCases) test('gate I19 undeclared ' + spec.name + ' works in development but fails in an isolated task', { timeout: 45000 }, async t => {
  const f = fixture(t), id = 'synthetic.hidden-' + spec.language, source = f.module(spec.language, id);
  f.write('developer/node_modules/xhy-undeclared-peer/package.json', { name: 'xhy-undeclared-peer', version: '1.0.0', type: 'module', exports: './index.js' });
  f.write('developer/node_modules/xhy-undeclared-peer/index.js', 'export const marker = 719;\n');
  f.write('developer/modules/unselected-peer/internal.mjs', 'export const marker = 719;\n');
  f.write('developer/python-site/xhy_undeclared_peer.py', 'marker = 719\n');
  const entry = path.join(source, spec.language === 'node' ? 'worker.mjs' : 'worker.py'); fs.writeFileSync(entry, spec.source);
  const positive = spec.language === 'node'
    ? spawnSync(process.execPath, ['--input-type=module', '-e', 'console.log((await import(process.argv[1])).probe)', pathToFileURL(entry).href], { cwd: source, windowsHide: true, encoding: 'utf8', timeout: 10000 })
    : spawnSync(python, ['-B', '-c', 'import runpy,sys; print(runpy.run_path(sys.argv[1])["probe"])', entry], { cwd: source, windowsHide: true, encoding: 'utf8', timeout: 10000,
      env: { ...process.env, PYTHONPATH: path.join(f.cwd, 'developer/python-site') } });
  assert.equal(positive.status, 0, positive.stderr); assert.equal(positive.stdout.trim(), '719');
  f.install(source, spec.language); const peers = f.peers(), task = f.start(id, { ...input, mode: 'normal' });
  const state = await f.done(task); assert.equal(state.status, 'failed', JSON.stringify(state)); assert.equal(state.cleanupStatus, 'verified');
  assert.equal(state.output, null); assert.equal(state.error.code, 'workerCrashed'); assert.equal(state.artifacts.length, 0);
  await f.verifyPeers(peers); t.diagnostic(JSON.stringify({ criterion: 'I19', dependency: spec.name, developmentControl: 'passed', isolatedTask: state.status, independentPeers: 'completed' }));
});

test('gate I05 worker tree crash preserves a pre-existing interactive Edge and independent Node/Python tasks', { timeout: 60000 }, async t => {
  const { chromium } = createRequire(import.meta.url)('patchright'), f = fixture(t);
  // This owned, real headful browser is outside every tested Job and exists before any task starts.
  // It uses a disposable profile, local content only, and never attaches to the user's browser/profile.
  const browser = await chromium.launch({ channel: 'msedge', headless: false, args: ['--start-minimized', '--window-position=-32000,-32000'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<button id="count" onclick="this.textContent=String(Number(this.textContent)+1)">0</button>');
  await page.locator('#count').click(); assert.equal(await page.locator('#count').textContent(), '1');
  const cdp = await browser.newBrowserCDPSession(), version = await cdp.send('Browser.getVersion');
  const processes = await cdp.send('SystemInfo.getProcessInfo'), pid = processes.processInfo.find(p => p.type === 'browser')?.id;
  assert.ok(Number.isSafeInteger(pid)); const before = processIdentity(pid); assert.equal(before.state, 'alive');
  const peers = f.peers(), a = f.start('synthetic.healthy-node', { ...input, mode: 'child-crash' });
  const failed = await f.done(a); assert.equal(failed.status, 'failed'); assert.equal(failed.cleanupStatus, 'verified');
  assert.equal(failed.error.code, 'workerCrashed'); assert.equal(failed.processExit.exit.activeProcesses, 0);
  const descendants = fs.readFileSync(path.join(a.directory, 'work/children.txt'), 'utf8').trim().split('\n').map(Number);
  assert.equal(descendants.length, 4); assert.ok(!descendants.includes(pid));
  await waitUntil(() => descendants.map(child => processIdentity(child).state), states => states.every(state => state === 'exited'));
  await f.verifyPeers(peers);
  assert.equal(processIdentity(pid, before.ticks).state, 'alive'); assert.equal(browser.isConnected(), true);
  await page.locator('#count').click(); assert.equal(await page.locator('#count').textContent(), '2');
  assert.equal((await cdp.send('SystemInfo.getProcessInfo')).processInfo.find(p => p.type === 'browser')?.id, pid);
  t.diagnostic(JSON.stringify({ criterion: 'I05', browser: version.product, browserPid: pid, browserTicks: before.ticks,
    headless: false, interactionBefore: 1, interactionAfter: 2, ownedDescendantsExited: descendants.length, peers: 'completed', productionRequests: 0 }));
});

test('gate I11 two real attempts reject late old frames without changing the new state or resending an unresolved write', { timeout: 60000 }, async t => {
  const load = name => import(pathToFileURL(path.join(framework, 'dist/packages', name + '.js')));
  const [{ ModuleStore }, { inspect }, { ProtocolSession }, { NodeChannel }, { startJob }, { Journal },
    { EffectCoordinator, effectReceipts }, { initializeSimulation }, { startSimulation, stopSimulation }, { frameworkDigest }, { digest }] = await Promise.all([
    load('registry/store'), load('registry/index'), load('protocol/session'), load('sdk-node/channel'), load('windows-process/index'),
    load('persistence/journal'), load('persistence/effects'), load('testkit/fake-write'), load('testkit/fake-transport'), load('runtime/framework'), load('protocol/json'),
  ]);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-attempt-gate-')), workers = [];
  let journal, service, serviceStarted = false, failure;
  t.after(async () => {
    for (const worker of workers) worker.job.terminate();
    for (const worker of workers) { await worker.job.completion; worker.channel.close(); }
    journal?.close(); if (serviceStarted) await stopSimulation(service.directory);
    assert.equal(path.dirname(path.resolve(cwd)), path.resolve(os.tmpdir())); assert.ok(path.basename(cwd).startsWith('xhy-attempt-gate-'));
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  });
  const store = new ModuleStore(path.join(cwd, 'store')); store.initialize();
  const source = path.join(cwd, 'module'); fs.cpSync(path.join(framework, 'examples/execution/node'), source, { recursive: true });
  const manifestFile = path.join(source, 'module.json'), manifest = JSON.parse(fs.readFileSync(manifestFile));
  manifest.id = 'synthetic.attempt-gate'; manifest.limits.timeoutMs = 30000; fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  fs.writeFileSync(path.join(source, 'worker.mjs'), `import fs from 'node:fs';
const wait = async name => { while (!fs.existsSync(name)) await new Promise(resolve => setTimeout(resolve, 20)); };
export async function run(value, config, context) {
  if (value.mode === 'old') {
    await context.progress(0, 6);
    try { await context.service('synthetic-write', { text: value.text }, 'write-1'); } catch {}
    await context.progress(1, 6);
    await wait('progress.go'); await context.progress(2, 6);
    await wait('service.go'); try { await context.service('synthetic-write', { text: 'late' }, 'write-2'); } catch {}
    await wait('result.go'); return { text: 'STALE', sourceId: value.sourceId };
  }
  for (let i = 0; i < 3; i++) await context.progress(i, 6);
  await wait('step-1.go'); await context.progress(3, 6);
  await wait('step-2.go'); await context.progress(4, 6);
  await wait('result.go'); return { text: 'CURRENT', sourceId: value.sourceId };
}
`);
  const installation = store.install(source), module = inspect(source), runId = randomUUID(), invocationId = randomUUID();
  const oldAttempt = randomUUID(), newAttempt = randomUUID(), profile = { schemaVersion: 1, id: 'attempt-gate', modules: [{ id: manifest.id, version: '1.0.0', config: {} }], bindings: {} };
  const reference = store.pinProfile(profile, runId, 'task'), binding = { taskId: runId, planDigest: digest({ runId, invocationId, reference: reference.referenceDigest }) };
  const journalDirectory = path.join(cwd, 'journal-owner'); fs.mkdirSync(journalDirectory);
  journal = new Journal(journalDirectory, binding);
  journal.append('attempt.started', { attemptId: oldAttempt, supervisorPid: process.pid, supervisorTicks: processIdentity(process.pid).ticks });
  service = initializeSimulation(path.join(cwd, 'authority')); assert.equal((await startSimulation(service.directory)).status, 'running'); serviceStarted = true;
  const simulation = { kind: 'fake-write', directory: service.directory, serviceId: service.serviceId, scope: 'attempt-switch', behavior: 'drop-response', delayMs: 0, transport: 'process' };
  const coordinator = new EffectCoordinator(journal, store, simulation, frameworkDigest(), reference.referenceDigest);
  const calls = () => fs.readdirSync(path.join(service.directory, 'calls'));
  const pin = { moduleId: manifest.id, moduleVersion: manifest.version, packageDigest: module.digest,
    runtime: { kind: installation.runtime.kind, version: installation.runtime.version, sha256: installation.runtime.sha256 }, operations: ['run'] };
  let current, switched = false; const rejected = [];
  function launch(role, attemptId) {
    const directory = path.join(cwd, role), work = path.join(directory, 'work'); fs.mkdirSync(work, { recursive: true });
    fs.cpSync(source, path.join(directory, 'package'), { recursive: true });
    const correlation = { runId, invocationId, attemptId }, boot = { correlation, pin, runtime: installation.runtime, packageRoot: path.join(directory, 'package'), entry: manifest.runtime.entry, files: module.files };
    fs.writeFileSync(path.join(directory, 'bootstrap.json'), JSON.stringify(boot));
    const session = new ProtocolSession('host', correlation, pin), worker = { role, directory, work, correlation, session, messages: [], start: null, queue: Promise.resolve() };
    worker.job = startJob({ runtime: installation.runtime, args: [path.join(framework, 'dist/packages/supervisor/bootstrap-node.js'), path.join(directory, 'bootstrap.json')],
      directory, work, limits: manifest.limits, leaseKey: digest({ runId, role }), onStart: value => { worker.start = value; } });
    worker.job.stderr.resume();
    worker.channel = new NodeChannel(session, worker.job.stdout, worker.job.input, message => {
      worker.queue = worker.queue.then(async () => {
        worker.messages.push(message);
        if (message.type === 'hello') {
          await worker.channel.send('ready', { features: ['services/1', 'effects/1'] });
          await worker.channel.send('invoke', { operation: 'run', input: { ...input, mode: role }, config: {},
            services: [{ serviceHandle: 'synthetic-write', interface: 'synthetic.write/v1', operation: 'write', effect: 'externalWrite' }] });
        } else if (role === 'old' && switched) {
          const before = current.session.snapshot, journalBefore = sha(fs.readFileSync(path.join(journalDirectory, 'journal/events.jsonl')));
          // The actual emitted frame is not renumbered or otherwise rewritten. Matching sequence proves the attempt fence is exercised.
          assert.equal(message.sequence, before.received + 1);
          assert.throws(() => current.session.receive(message), error => error.code === 'protocolViolation' && error.message.includes('attempt'));
          assert.deepEqual(current.session.snapshot, before);
          assert.equal(sha(fs.readFileSync(path.join(journalDirectory, 'journal/events.jsonl'))), journalBefore);
          assert.equal(calls().length, 1); assert.equal(effectReceipts(journal.events)[0].outcome, 'unknown');
          if (message.type === 'service.request') {
            await assert.rejects(() => coordinator.execute(newAttempt, message.payload.effectId, message.payload.input), { code: 'versionMismatch' });
            await assert.rejects(() => coordinator.execute(oldAttempt, message.payload.effectId, message.payload.input), { code: 'effectUnknown' });
            await worker.channel.send('service.response', { requestId: message.payload.requestId, status: 'error',
              receipt: { effectId: message.payload.effectId, outcome: 'not_sent', verification: 'not_run', receiptDigest: digest({ attemptId, rejected: true }) },
              error: { code: 'identityDenied', phase: 'service', message: 'Synthetic old generation rejected' } });
          }
          rejected.push(message.type);
        } else if (role === 'old' && message.type === 'service.request') {
          const receipt = await coordinator.execute(oldAttempt, message.payload.effectId, message.payload.input), { effectKey, ...wire } = receipt;
          assert.equal(receipt.outcome, 'unknown'); assert.equal(calls().length, 1);
          await worker.channel.send('service.response', { requestId: message.payload.requestId, status: 'error', receipt: wire,
            error: { code: 'effectUnknown', phase: 'service', message: 'Synthetic response lost; verify later' } });
        }
      }).catch(error => { failure ??= error; worker.job.terminate(); });
    }, error => { failure ??= error; worker.job.terminate(); });
    workers.push(worker); return worker;
  }
  const until = (read, predicate) => waitUntil(async () => { if (failure) throw failure; return read(); }, predicate);
  const signal = (worker, name) => fs.writeFileSync(path.join(worker.work, name + '.go'), 'go', { flag: 'wx' });
  const old = launch('old', oldAttempt); await until(() => old.messages, messages => messages.length === 4);
  assert.equal(effectReceipts(journal.events)[0].outcome, 'unknown'); assert.equal(calls().length, 1);
  current = launch('new', newAttempt); await until(() => current.messages, messages => messages.length === 4);
  assert.notEqual(old.start.pid, current.start.pid); assert.equal(processIdentity(old.start.pid).state, 'alive'); assert.equal(processIdentity(current.start.pid).state, 'alive');
  assert.equal(old.start.atomicJobAssignment, true); assert.equal(current.start.atomicJobAssignment, true); switched = true;
  signal(old, 'progress'); await until(() => rejected.length, n => n === 1);
  signal(current, 'step-1'); await until(() => current.messages.length, n => n === 5);
  signal(old, 'service'); await until(() => rejected.length, n => n === 2);
  signal(current, 'step-2'); await until(() => current.messages.length, n => n === 6);
  signal(old, 'result'); await until(() => rejected.length, n => n === 3);
  assert.deepEqual(rejected, ['progress', 'service.request', 'result']);
  signal(current, 'result');
  const outcomes = await Promise.all(workers.map(worker => worker.job.completion)); await Promise.all(workers.map(worker => worker.queue));
  if (failure) throw failure;
  for (const outcome of outcomes) { assert.equal(outcome.exit.cleanupStatus, 'verified'); assert.equal(outcome.exit.activeProcesses, 0); assert.equal(outcome.exit.exitCode, 0); }
  assert.deepEqual(current.messages.at(-1).payload.output, { text: 'CURRENT', sourceId: input.sourceId });
  const pending = path.join(store.root, 'effect-resources', coordinator.scopeKey, 'pending.json'); assert.ok(fs.existsSync(pending));
  assert.equal(effectReceipts(journal.events)[0].outcome, 'unknown'); assert.equal(calls().length, 1);
  const verified = await coordinator.reconcile(true); assert.equal(verified[0].outcome, 'accepted'); assert.equal(verified[0].verification, 'passed');
  assert.equal(fs.existsSync(pending), false); assert.equal(calls().length, 1);
  assert.equal(journal.events.filter(event => event.type === 'effect.authorized').length, 1);
  t.diagnostic(JSON.stringify({ criterion: 'I11', runId, invocationId, attempts: workers.map(worker => ({ attemptId: worker.correlation.attemptId, pid: worker.start.pid })),
    rejected, unchangedNewState: true, sentBeforeSwitch: 1, sentAfterReconcile: calls().length, beforeReconcile: 'unknown', afterReconcile: 'accepted',
    orchestration: 'explicit-test-controller; executor auto-retry remains disabled', productionRequests: 0 }));
});
