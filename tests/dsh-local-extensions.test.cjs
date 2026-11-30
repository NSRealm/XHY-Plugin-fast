'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');
const ROOT = path.resolve(__dirname, '..');
const load = file => import(pathToFileURL(path.join(ROOT, file)).href);
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const input = { text: '扩展验证', sourceId: '9223372036854775801' };
const trust = extensions => ({ schemaVersion: 1, extensions });

async function fixture(t, edit = () => {}, sourceDirectory = 'framework/examples/modules/echo', editFiles = () => {}) {
  const [registry, { ModuleStore }, { XhyTaskStore }] = await Promise.all([
    load('framework/dist/packages/registry/local-extensions.js'),
    load('framework/dist/packages/registry/store.js'), load('dsh-plugin/src/task-store.mjs'),
  ]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-dsh-local-'));
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('xhy-dsh-local-'));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
  });
  const source = path.join(root, 'source');
  fs.cpSync(path.join(ROOT, sourceDirectory), source, { recursive: true });
  const manifest = read(path.join(source, 'module.json')); manifest.id = 'local.dsh-reviewed'; edit(manifest);
  write(path.join(source, 'module.json'), manifest);
  editFiles(source);
  const store = new ModuleStore(path.join(root, 'store')); store.initialize();
  const endpointsFile = path.join(root, 'endpoints.json');
  write(endpointsFile, { schemaVersion: 1, endpoints: [{ method: 'get', path: '/localFixture/metadata', effect: 'read' }] });
  const pin = registry.inspectLocalExtension(source, endpointsFile);
  const approval = { id: pin.id, version: pin.version, packageDigest: pin.packageDigest,
    extraEndpointsDigest: pin.extraEndpointsDigest, approvedAt: '2026-11-30T00:00:00Z' };
  const trustFile = path.join(store.root, 'trusted-extensions.json'); write(trustFile, trust([approval]));
  const reviewDir = path.join(root, 'review');
  const review = registry.freezeLocalExtension({ directory: source, endpointsFile, trustFile, out: reviewDir });
  const runtime = manifest.runtime.kind === 'python'
    ? await (await load('dsh-plugin/src/runtime.mjs')).findSystemPython(manifest.runtime) : null;
  const installation = store.install(source, { packageDigest: pin.packageDigest, ...(runtime ? { executable: runtime.executable } : {}) });
  const config = { id: pin.id, reviewDir, storeDir: store.root, config: { prefix: '宿主配置 ' } };
  const dataDir = path.join(root, 'data');
  const tasks = new XhyTaskStore({ dataDir, localExtensions: [config] });
  return { root, source, store, trustFile, approval, review, reviewDir, installation, config, dataDir, tasks, XhyTaskStore, id: pin.id };
}

test('DSH discovers only host-configured reviews and rejects invalid config without loading an extension entry', async t => {
  const f = await fixture(t, () => {}, 'framework/examples/modules/echo', source => {
    fs.writeFileSync(path.join(source, 'src/worker.mjs'), 'throw Error("must not execute during discovery");');
  });
  const plain = new f.XhyTaskStore({ dataDir: f.dataDir });
  assert.equal((await plain.listDomains()).domains.some(m => m.id === f.id), false);
  await assert.rejects(plain.getOperationSchema(f.id, 'echo'), { code: 'XHY_UNKNOWN_DOMAIN' });
  assert.equal((await f.tasks.getOperationSchema(f.id, 'echo')).moduleId, f.id);
  for (const localExtensions of [[f.config, f.config], [{ ...f.config, id: '../local.evil' }],
    [{ ...f.config, reviewDir: 'relative' }], [{ ...f.config, trustFile: f.trustFile }]]) {
    assert.throws(() => new f.XhyTaskStore({ dataDir: f.dataDir, localExtensions }), { code: 'inputInvalid' });
  }
  // The altered package cannot appear as reviewed; bundled domains remain discoverable.
  fs.appendFileSync(path.join(f.reviewDir, 'package/src/worker.mjs'), '// altered after review\n');
  const domains = await f.tasks.listDomains();
  assert.equal(domains.domains.find(m => m.id === f.id).status, 'unavailable');
  assert.ok(domains.domains.some(m => m.id === 'invoice'));
});

test('DSH tools and HTTP share exact extension discovery, task submission and recovery after approval revocation', { timeout: 45000 }, async t => {
  const f = await fixture(t);
  const [{ createXhyTools }, { createApiHandler, createSseHub }] = await Promise.all([
    load('dsh-plugin/src/tools.mjs'), load('dsh-plugin/src/http-api.mjs'),
  ]);
  const tools = new Map(createXhyTools({ taskStore: f.tasks }).map(tool => [tool.name, tool]));
  const domains = await tools.get('xhy_domains').execute({});
  assert.equal(domains.domains.find(m => m.id === f.id).reviewDigest, f.review.reviewDigest);
  const ops = await tools.get('xhy_ops').execute({ domain: f.id });
  assert.deepEqual(ops.operations.map(op => op.id), ['echo']);
  assert.equal((await tools.get('xhy_op_schema').execute({ domain: f.id, operation: 'echo' })).inputSchema.properties.sourceId.type, 'string');
  const profile = await f.tasks.buildProfile(f.id, await f.tasks.ensureDomainInstalled(f.id));
  assert.equal(profile.platformProviders, undefined);
  assert.deepEqual(profile.modules[0].allowEffects, ['none', 'local']);
  assert.deepEqual(profile.modules[0].config, { prefix: '宿主配置 ' });
  // Mutating the caller's config after construction does not alter the host binding.
  f.config.config.prefix = '被改动 '; f.config.reviewDir = path.join(f.root, 'untrusted');

  const hub = createSseHub(), handler = createApiHandler({ taskStore: f.tasks, sseHub: hub });
  const server = http.createServer((req, res) => { void handler(req, res); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { hub.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/xhy-admin`;
  const request = async (route, body) => {
    const res = await fetch(base + route, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    return { status: res.status, data: await res.json() };
  };
  const schema = await request(`/domains/local%2Edsh-reviewed/ops/echo/schema`);
  assert.equal(schema.status, 200); assert.equal(schema.data.moduleId, f.id);
  assert.ok((await request('/domains')).data.domains.some(m => m.id === f.id));
  const submission = { domain: f.id, operation: 'echo', input, submissionId: 'dsh-local-once', waitMs: 30000 };
  const result = await tools.get('xhy_task_submit').execute(submission);
  assert.equal(result.task.status, 'completed', JSON.stringify(result));
  assert.deepEqual(result.task.output, { ...input, text: '宿主配置 ' + input.text });
  assert.deepEqual(result.task.effects, []); assert.equal(result.task.serviceRequests ?? 0, 0);
  const { runDir, taskId } = result.task, plan = read(path.join(runDir, 'plan.json'));
  assert.equal(plan.store, f.store.root); assert.equal(plan.localExtension.reviewDigest, f.review.reviewDigest);
  assert.deepEqual(plan.services ?? [], []); assert.equal(plan.identity, undefined);
  assert.deepEqual(read(path.join(runDir, 'extra-endpoints.json')), read(path.join(f.reviewDir, 'extra-endpoints.json')));
  const duplicate = await request('/tasks/submit', submission);
  assert.equal(duplicate.status, 200); assert.equal(duplicate.data.task.taskId, taskId);
  const until = Date.now() + 10000;
  while (fs.existsSync(path.join(runDir, 'journal/.writer')) && Date.now() < until) await delay(60);
  write(f.trustFile, trust([]));
  assert.equal((await tools.get('xhy_domains').execute({})).domains.find(m => m.id === f.id).status, 'unavailable');
  await assert.rejects(f.tasks.submitTask({ ...submission, submissionId: 'revoked' }), { code: 'identityDenied' });
  assert.equal(path.dirname(path.resolve(f.reviewDir)), path.resolve(f.root));
  fs.rmSync(f.reviewDir, { recursive: true, force: true });
  // A restarted host with no configured extensions can still query/reconcile the original task.
  const restarted = new f.XhyTaskStore({ dataDir: f.dataDir });
  const recovered = await restarted.reconcileTask(taskId);
  assert.equal(recovered.status, 'completed'); assert.equal(recovered.recovery.localExtensionVerified, true);
  assert.equal(recovered.recovery.sentRequests, 0); assert.deepEqual(recovered.output, result.task.output);
  const { readJournal } = await load('framework/dist/packages/persistence/journal.js');
  assert.equal(readJournal(runDir, plan).events.filter(event => event.type === 'attempt.started').length, 1);
});

test('the real Cordis plugin passes only host-configured extension bindings to its public tools', async t => {
  const f = await fixture(t);
  const [{ Context }, plugin] = await Promise.all([
    load('framework/node_modules/@deepseek-ai/cordis/lib/index.js'), load('dsh-plugin/index.mjs'),
  ]);
  const registered = new Map(), ctx = new Context();
  ctx.provide('tools', { register(tool) { registered.set(tool.name, tool); return () => registered.delete(tool.name); } });
  const fork = ctx.plugin(plugin, { dataDir: f.dataDir, localExtensions: [f.config] });
  t.after(() => fork.dispose());
  const readyBy = Date.now() + 10000;
  while (!registered.has('xhy_domains') && Date.now() < readyBy) await delay(20);
  assert.ok(registered.has('xhy_domains'), 'Cordis tools injection did not become ready');
  const domains = await registered.get('xhy_domains').execute({});
  assert.equal(domains.domains.find(m => m.id === f.id).status, 'reviewed');
  assert.equal(registered.size, 10);
  write(f.trustFile, trust([]));
  await assert.rejects(registered.get('xhy_op_schema').execute({ domain: f.id, operation: 'echo' }), { code: 'identityDenied' });
});

test('a reviewed Python extension runs as a single isolated DSH task with no platform grants', { timeout: 40000 }, async t => {
  const f = await fixture(t, () => {}, 'framework/examples/workflow/python');
  const result = await f.tasks.submitTask({ domain: f.id, operation: 'transform', input, waitMs: 30000 });
  assert.equal(result.task.status, 'completed', JSON.stringify(result));
  assert.deepEqual(result.task.output, { ...input, text: '宿主配置 ' + input.text });
  assert.equal(result.task.serviceRequests ?? 0, 0); assert.deepEqual(result.task.effects, []);
  assert.equal(result.task.artifacts.length, 1);
  const until = Date.now() + 10000;
  while (fs.existsSync(path.join(result.task.runDir, 'journal/.writer')) && Date.now() < until) await delay(60);
});

test('local reviews cannot be supplied by a task request or used through the batch entry', async t => {
  const f = await fixture(t), plain = new f.XhyTaskStore({ dataDir: f.dataDir });
  await assert.rejects(plain.submitTask({ domain: f.id, operation: 'echo', input,
    extensionReview: f.reviewDir, localExtensions: [f.config], preparedInstallation: { extensionReview: f.reviewDir } }), { code: 'XHY_UNKNOWN_DOMAIN' });
  const { XhyBatchStore } = await load('dsh-plugin/src/batch-store.mjs');
  const batches = new XhyBatchStore({ taskStore: f.tasks }); t.after(() => batches.close());
  await assert.rejects(batches.submitBatchRead({ domain: f.id, operation: 'echo', items: [{ input }] }), { code: 'XHY_BATCH_LOCAL_EXTENSION_FORBIDDEN' });
  assert.equal(fs.existsSync(batches.root), false); assert.equal(fs.existsSync(f.tasks.runsDir), false);
});

test('DSH never installs, enables or creates trust for local extensions and rechecks prepared installations', async t => {
  const f = await fixture(t), calls = [];
  const { getModulePackageDigest, resolveFrameworkInfo } = await load('dsh-plugin/src/runtime.mjs');
  const packageDigest = await getModulePackageDigest(path.join(f.reviewDir, 'package'));
  const runtime = resolveFrameworkInfo().frameworkNode;
  const record = { id: f.id, version: f.approval.version, packageDigest, recordDigest: f.installation.recordDigest,
    runtime, enabled: true, state: 'installed', status: 'available' };
  let listed = [record];
  const tasks = new f.XhyTaskStore({ dataDir: f.dataDir, localExtensions: [f.config], async runFramework(args) {
    calls.push(args); assert.deepEqual(args.slice(0, 2), ['module', 'list']); return listed;
  } });
  const prepared = await tasks.ensureDomainInstalled(f.id);
  assert.equal(prepared.extensionReview, f.reviewDir);
  for (const [value, code] of [[[], 'identityDenied'], [[{ ...record, enabled: false, status: 'disabled' }], 'identityDenied'],
    [[{ ...record, packageDigest: 'f'.repeat(64) }], 'versionMismatch'], [[{ ...record, runtime: { ...runtime, sha256: 'f'.repeat(64) } }], 'versionMismatch']]) {
    listed = value; await assert.rejects(tasks.ensureDomainInstalled(f.id), { code });
  }
  write(f.trustFile, trust([]));
  await assert.rejects(tasks.submitTask({ domain: f.id, operation: 'echo', input, preparedInstallation: prepared }), { code: 'identityDenied' });
  write(f.trustFile, trust([f.approval]));
  const changedDuringPreparation = new f.XhyTaskStore({ dataDir: f.dataDir, localExtensions: [f.config], async runFramework(args) {
    assert.equal(args[1], 'list'); write(f.trustFile, trust([])); return [record];
  } });
  await assert.rejects(changedDuringPreparation.ensureDomainInstalled(f.id), { code: 'identityDenied' });
  assert.ok(calls.every(args => args[1] === 'list'));
  assert.deepEqual(read(f.trustFile), trust([]));
});

test('DSH blocks identities, upload grants, cross-store approval and changed endpoint copies before task dispatch', async t => {
  const f = await fixture(t);
  for (const extra of [{ identity: { kind: 'association', shId: '225', branchId: '0', adminId: '1' } }, { allowedUploadDirs: [] }]) {
    await assert.rejects(f.tasks.submitTask({ domain: f.id, operation: 'echo', input, ...extra }), { code: 'identityDenied' });
  }
  const foreign = path.join(f.root, 'other-store'); fs.mkdirSync(foreign);
  const moved = new f.XhyTaskStore({ dataDir: f.dataDir, localExtensions: [{ ...f.config, storeDir: foreign }] });
  await assert.rejects(moved.getOperationSchema(f.id, 'echo'), { code: 'identityDenied' });
  write(path.join(f.reviewDir, 'extra-endpoints.json'), { schemaVersion: 1, endpoints: [{ method: 'get', path: '/localFixture/changed', effect: 'read' }] });
  await assert.rejects(f.tasks.submitTask({ domain: f.id, operation: 'echo', input }), { code: 'versionMismatch' });
  assert.equal(fs.existsSync(f.tasks.runsDir), false);
});

test('DSH extension admission rejects external effects, identities, service dependencies and resource scopes', async t => {
  for (const [name, edit] of [
    ['external effect', m => { m.operations[0].effect = 'externalRead'; }],
    ['identity', m => { m.operations[0].identityType = 'association'; }],
    ['service', m => { m.requires = [{ interface: 'xhy.admin.read/v1', version: '^1.0.0', optional: true, scope: 'identity' }]; }],
    ['resource', m => { m.operations[0].resourceScopes = ['association.member']; }],
  ]) await t.test(name, async subtest => {
    const f = await fixture(subtest, edit);
    await assert.rejects(f.tasks.getOperationSchema(f.id, 'echo'), { code: 'identityDenied' });
    assert.equal(fs.existsSync(f.tasks.runsDir), false);
  });
});
