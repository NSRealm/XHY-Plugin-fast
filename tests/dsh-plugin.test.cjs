'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const load = file => import(pathToFileURL(file).href);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const articleInput = require('../test-fixtures/dsh-article-convert.json');

test('DSH bundle manifest, exports, and cordis.patch.yml satisfy DeepSeek Harness 0.2.x contract', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dsh?.bundle?.patch, './dsh-plugin/cordis.patch.yml');
  assert.equal(pkg.dsh?.client?.platform, 'web');
  assert.equal(pkg.exports['.'], './dsh-plugin/index.mjs');
  assert.equal(pkg.exports['./client'], './dsh-plugin/client.js');

  const patchText = fs.readFileSync(path.join(ROOT, 'dsh-plugin/cordis.patch.yml'), 'utf8');
  assert.match(patchText, new RegExp(`name:\\s*${pkg.name}\\b`), 'cordis.patch.yml must reference bare package name so DSH attaches ./client');
  assert.ok(fs.existsSync(path.join(ROOT, 'dsh-plugin/index.mjs')));
  assert.ok(fs.existsSync(path.join(ROOT, 'dsh-plugin/client.js')));
});

test('dsh-plugin host loads in real Cordis, registers ten tools, enforces write preview and mounts HTTP routes', async t => {
  const cordisMod = await import(pathToFileURL(path.join(ROOT, 'framework/node_modules/@deepseek-ai/cordis/lib/index.js')).href);
  const plugin = await import(pathToFileURL(path.join(ROOT, 'dsh-plugin/index.mjs')).href);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-dsh-host-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const registeredTools = new Map();
  const registeredRoutes = [];
  const promptSections = [];

  const ctx = new cordisMod.Context();
  ctx.provide('tools', {
    register(def) {
      registeredTools.set(def.name, def);
      return () => registeredTools.delete(def.name);
    },
  });
  ctx.provide('webServer', {
    register(route) {
      registeredRoutes.push(route);
      return () => {};
    },
  });
  ctx.provide('systemPrompt', {
    section(id, fn, opts) {
      promptSections.push({ id, text: fn(), opts });
      return () => {};
    },
  });

  const fork = ctx.plugin(plugin, { repoRoot: ROOT, dataDir: tmp });
  await new Promise(r => setTimeout(r, 30));
  t.after(() => fork.dispose());

  // 1. All ten tools are registered.
  assert.deepEqual(
    [...registeredTools.keys()].sort(),
    ['xhy_api_search', 'xhy_batch_status', 'xhy_domains', 'xhy_op_schema', 'xhy_ops', 'xhy_sessions', 'xhy_task_batch_read', 'xhy_task_status', 'xhy_task_submit', 'xhy_verified_read']
  );
  assert.equal(promptSections.length, 1);
  assert.match(promptSections[0].text, /xhy_domains/);

  // 2. Execute discovery tools directly
  const domainsRes = await registeredTools.get('xhy_domains').execute({}, {});
  assert.equal(domainsRes.totals.domains, 12);
  assert.equal(domainsRes.totals.operations, 205);
  assert.equal(registeredTools.get('xhy_domains').isParallelSafe({}), true);

  const opsRes = await registeredTools.get('xhy_ops').execute({ domain: 'article', effect: 'read' }, {});
  assert.equal(opsRes.domain, 'article');
  assert.equal(opsRes.total, 4);

  const schemaRes = await registeredTools.get('xhy_op_schema').execute({ domain: 'article', operation: 'migrate' }, {});
  assert.equal(schemaRes.operation.effect, 'externalWrite');
  assert.equal(schemaRes.inputSchema.properties.articles.items.properties.source.minProperties, 2);

  // 3. Write safety gate: submit without submit=true MUST return preview without executing
  const previewRes = await registeredTools.get('xhy_task_submit').execute({
    domain: 'article',
    operation: 'delete',
    input: { target: { shId: '225', branchId: '0' }, identity: { adminId: '1' }, args: { articleIds: ['1'], expectedTitle: 'x' } },
  }, {});
  assert.equal(previewRes.preview, true);
  assert.equal(previewRes.executed, false);
  const meta = registeredTools.get('xhy_task_submit').output.presentationMeta({}, previewRes);
  assert.equal(meta.kind, 'xhy-task-submit');
  assert.equal(meta.status, 'preview');

  // 4. Readonly policy hard-blocks write operations
  await assert.rejects(
    () => registeredTools.get('xhy_task_submit').execute({
      domain: 'article',
      operation: 'delete',
      input: { target: { shId: '225' } },
      readonly: true,
      submit: true,
    }, {}),
    { code: 'XHY_READONLY_BLOCKED' }
  );
  await assert.rejects(() => registeredTools.get('xhy_task_submit').execute({
    domain: 'site', operation: 'website.list', input: {},
    identity: { kind: 'association', shId: '90071992547409931230', branchId: '0', adminId: '1' },
  }, {}), { code: 'XHY_IDENTITY_MISMATCH' });
  await assert.rejects(() => registeredTools.get('xhy_task_submit').execute({
    domain: 'member', operation: 'list', input: {},
    identity: { kind: 'super', scope: 'all' },
  }, {}), { code: 'XHY_IDENTITY_MISMATCH' });

  // 5. WebServer prefix + exact SSE routes mounted with auth: 'required'
  const apiRoute = registeredRoutes.find(r => r.kind === 'prefix' && r.path === '/api/xhy-admin');
  const sseRoute = registeredRoutes.find(r => r.kind === 'exact' && r.path === '/api/xhy-admin/events');
  assert.ok(apiRoute && apiRoute.auth === 'required');
  assert.ok(sseRoute && sseRoute.auth === 'required');

  // 6. Real loopback HTTP test against mounted API handler
  const server = http.createServer((req, res) => { void apiRoute.handler(req, res); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;

  const ov = await fetch(`http://127.0.0.1:${port}/api/xhy-admin/overview`).then(r => r.json());
  assert.equal(ov.ok, true);
  assert.equal(ov.totals.domains, 12);
  assert.equal(ov.totals.operations, 205);
  assert.equal(ov.legacyFreeze.policy, 'frozen-compatibility-layer');

  const apiSearch = await fetch(`http://127.0.0.1:${port}/api/xhy-admin/api-search?keyword=orderList&contractStatus=verified-read`).then(r => r.json());
  assert.equal(apiSearch.ok, true);
  assert.ok(apiSearch.items.some(item => item.domainOpRefs.includes('invoice.orders.list')));
  const genericRead = registeredTools.get('xhy_verified_read');
  await assert.rejects(() => genericRead.execute({
    target: { shId: '455' }, identity: { adminId: '42' },
    args: { contractId: 'admin.cert.template.defaults.inspect.v1', method: 'get', path: '/form/delete', params: {} },
  }, {}), { code: 'identityDenied' });
  assert.equal(registeredTools.get('xhy_batch_status').isParallelSafe({ action: 'cancel' }), false);
  const forbiddenBatch = await fetch(`http://127.0.0.1:${port}/api/xhy-admin/batches/read`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain: 'invoice', operation: 'orders.mark-invoiced', items: [{ input: {} }] }),
  });
  assert.equal(forbiddenBatch.status, 400);
  assert.equal((await forbiddenBatch.json()).code, 'XHY_BATCH_WRITE_FORBIDDEN');

  const opsHttp = await fetch(`http://127.0.0.1:${port}/api/xhy-admin/domains/site/ops?effect=write`).then(r => r.json());
  assert.equal(opsHttp.ok, true);
  assert.equal(opsHttp.total, 23);

  const domainsHttp = `http://127.0.0.1:${port}/api/xhy-admin/domains`;
  const schemaHttp = await fetch(`${domainsHttp}/invoice/ops/orders%2elist/schema`);
  assert.equal(schemaHttp.status, 200);
  assert.equal((await schemaHttp.json()).operation.id, 'orders.list');
  for (const suffix of ['/local.reviewed/ops', '/local%2ereviewed/ops/query%2eitem/schema']) {
    const unknown = await fetch(domainsHttp + suffix);
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).code, 'XHY_UNKNOWN_DOMAIN');
  }
  for (const suffix of ['/local%2freviewed/ops', '/local%5creviewed/ops', '/local%ZZreviewed/ops', '/invoice/ops/orders%2finspect/schema']) {
    const invalid = await fetch(domainsHttp + suffix);
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, 'XHY_INVALID_ROUTE_ID');
  }

  const subPreviewHttp = await fetch(`http://127.0.0.1:${port}/api/xhy-admin/tasks/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain: 'site', operation: 'footer.update', input: { target: { shId: '225' } }, submit: false }),
  }).then(r => r.json());
  assert.equal(subPreviewHttp.ok, true);
  assert.equal(subPreviewHttp.preview, true);
  assert.equal(subPreviewHttp.executed, false);

  const tasksHttp = await fetch(`http://127.0.0.1:${port}/api/xhy-admin/tasks`).then(r => r.json());
  assert.equal(tasksHttp.ok, true);
  assert.deepEqual(tasksHttp.tasks, []);
  assert.equal(fs.existsSync(path.join(tmp, 'framework-store')), false);
  assert.equal(fs.existsSync(path.join(tmp, 'runs')), false);
});

test('framework discovery and write preview work when the executable bundle is missing', async t => {
  const { resolveFrameworkInfo, getFrameworkDigest } = await load(path.join(ROOT, 'dsh-plugin/src/runtime.mjs'));
  const { XhyTaskStore } = await load(path.join(ROOT, 'dsh-plugin/src/task-store.mjs'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-missing-dist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const framework = path.join(dir, 'framework');
  fs.mkdirSync(framework);
  for (const name of ['package.json', 'upstream.lock.json']) fs.copyFileSync(path.join(ROOT, 'framework', name), path.join(framework, name));
  const moduleDir = path.join(dir, 'plugins/article/module');
  fs.mkdirSync(path.dirname(moduleDir), { recursive: true });
  fs.cpSync(path.join(ROOT, 'plugins/article/module'), moduleDir, { recursive: true });
  const tasks = new XhyTaskStore({ repoRoot: dir, dataDir: path.join(dir, 'data') });
  const info = resolveFrameworkInfo(dir);
  assert.equal(info.distReady, false);
  assert.equal(info.executionReady, false);
  assert.ok(info.issues.some(issue => issue.code === 'XHY_FRAMEWORK_NATIVE_UNAVAILABLE'));
  await assert.rejects(() => getFrameworkDigest(dir), { code: 'XHY_FRAMEWORK_NOT_BUILT' });
  const preview = await tasks.submitTask({ domain: 'article', operation: 'delete', input: {} });
  assert.equal(preview.preview, true);
  assert.equal(fs.existsSync(tasks.dataDir), false);
});

test('framework discovery uses the installed Node from PATH even with a stale launcher setting', async t => {
  const { resolveFrameworkInfo } = await load(path.join(ROOT, 'dsh-plugin/src/runtime.mjs'));
  const prior = { PATH: process.env.PATH, XHY_FRAMEWORK_NODE: process.env.XHY_FRAMEWORK_NODE };
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.PATH = path.dirname(process.execPath) + path.delimiter + (prior.PATH ?? '');
  process.env.XHY_FRAMEWORK_NODE = path.join(ROOT, 'retired-node.exe');
  const info = resolveFrameworkInfo(ROOT);
  assert.equal(info.frameworkNode.executable, fs.realpathSync.native(process.execPath));
  assert.equal(info.frameworkNodeVersion, process.version);
});

test('DSH consults only the exact module and shares cold preparation without caching installed state', async t => {
  const { XhyTaskStore } = await load(path.join(ROOT, 'dsh-plugin/src/task-store.mjs'));
  const { getModulePackageDigest, resolveFrameworkInfo } = await load(path.join(ROOT, 'dsh-plugin/src/runtime.mjs'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-dsh-install-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const directory = path.join(ROOT, 'plugins/member/module');
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'module.json')));
  const packageDigest = await getModulePackageDigest(directory);
  const runtime = resolveFrameworkInfo().frameworkNode;
  const record = { id: manifest.id, version: manifest.version, packageDigest, runtime, recordDigest: 'a'.repeat(64), enabled: true };
  const calls = [];
  let listed = [];
  const tasks = new XhyTaskStore({ dataDir, async runFramework(args) {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'store') {
      assert.deepEqual(args.slice(-2), ['--if-missing', 'true']);
      const storeDir = args[args.indexOf('--store') + 1];
      fs.mkdirSync(storeDir, { recursive: true });
      fs.writeFileSync(path.join(storeDir, 'catalog.json'), '{}');
      return { storeId: 'synthetic' };
    }
    if (args[1] === 'list') {
      assert.deepEqual(args.slice(-4), ['--id', manifest.id, '--version', manifest.version]);
      return listed;
    }
    if (args[1] === 'install') {
      assert.deepEqual(args.slice(-2), ['--package-digest', packageDigest]);
      listed = [{ ...record, state: 'installed', status: 'available' }];
      return { ...record, status: 'installed' };
    }
    assert.equal(args[1], 'enable');
    assert.equal(args.at(-1), record.recordDigest);
    return { ...record, state: 'installed', status: 'enabled' };
  } });
  const [a, b] = await Promise.all([tasks.ensureDomainInstalled('member'), tasks.ensureDomainInstalled('member')]);
  assert.deepEqual(a, b);
  assert.equal(path.dirname(a.storeDir), path.join(dataDir, 'framework-stores'));
  assert.deepEqual(calls, ['store init', 'module list', 'module install']);
  assert.equal((await tasks.buildProfile('member', a)).modules[0].digest, packageDigest);
  calls.length = 0;
  assert.deepEqual(await tasks.ensureDomainInstalled('member'), a);
  assert.deepEqual(calls, ['module list']);
  listed = [{ ...record, enabled: false, state: 'installed', status: 'disabled' }];
  calls.length = 0;
  await tasks.ensureDomainInstalled('member');
  assert.deepEqual(calls, ['module list', 'module enable']);
  for (const [response, code] of [
    [{ modules: [] }, 'XHY_INVALID_OUTPUT'],
    [[{ ...record, state: 'installed', status: 'unavailable', error: { code: 'manifestInvalid', message: 'synthetic broken package' } }], 'manifestInvalid'],
    [[{ ...record, state: 'installed', status: 'available', packageDigest: 'f'.repeat(64) }], 'versionMismatch'],
  ]) {
    listed = response;
    calls.length = 0;
    await assert.rejects(() => tasks.ensureDomainInstalled('member'), { code });
    assert.deepEqual(calls, ['module list']);
  }
});

test('DSH keeps a durable receipt on partial submission and only reads the original status', async t => {
  const { XhyTaskStore } = await load(path.join(ROOT, 'dsh-plugin/src/task-store.mjs'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-dsh-receipt-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const taskId = 'fixture-task-id';
  const calls = [];
  let bound;
  const store = new XhyTaskStore({ dataDir, async runFramework(args) {
    calls.push(args[1]);
    const option = name => args[args.indexOf('--' + name) + 1];
    const receipt = { taskId, submissionId: option('submission-id'), runDir: option('run-dir') };
    assert.equal(option('store'), oldStore);
    if (args[1] === 'submit') {
      bound = receipt;
      throw Object.assign(new Error('synthetic interrupted acceptance'), { code: 'storeBusy', detail: { submission: receipt } });
    }
    assert.deepEqual(receipt, bound);
    return { ...receipt, acceptance: 'unknown', state: { status: 'acceptance-unknown' } };
  } });
  const oldStore = path.join(dataDir, 'framework-stores', 'a'.repeat(32));
  store.ensureDomainInstalled = async () => ({ moduleId: 'article.wechat-input', version: '1.0.1', storeDir: oldStore });
  const result = await store.submitTask({ domain: 'article-convert', operation: 'convert', input: articleInput, submissionId: 'fixture-submission' });
  assert.equal(result.accepted.acceptance, 'unknown');
  assert.equal(result.task.taskId, taskId);
  assert.equal(result.task.storeDir, oldStore);
  assert.equal((await store.getTaskStatus(taskId)).status, 'acceptance-unknown');
  assert.equal((await store.reconcileTask(taskId)).status, 'acceptance-unknown');
  const restarted = new XhyTaskStore({ dataDir, runFramework: store.runFramework });
  assert.equal((await restarted.getSubmissionTask('fixture-submission')).taskId, taskId);
  assert.equal(await restarted.getSubmissionTask('another-submission'), null);
  assert.deepEqual(calls, ['submit', 'submission-status', 'submission-status', 'submission-status', 'submission-status']);
});

test('verified-read submission pins the supplied scope and forces a read-only framework profile', async t => {
  const { XhyTaskStore } = await import('../dsh-plugin/src/task-store.mjs');
  const { createXhyTools } = await import('../dsh-plugin/src/tools.mjs');
  const expected = { kind: 'association', shId: '455', branchId: '2', adminId: '42' };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-dsh-verified-read-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const input = {
    target: { shId: '455', branchId: '2' }, identity: { adminId: '42' },
    args: { contractId: 'admin.cert.template.defaults.inspect.v1', method: 'get', path: '/cert/getDefaultCert', params: {} },
  };
  let submits = 0;
  const taskStore = new XhyTaskStore({ repoRoot: ROOT, dataDir, async runFramework(args) {
    const option = flag => args[args.indexOf('--' + flag) + 1];
    assert.deepEqual(args.slice(0, 2), ['task', 'submit']);
    assert.equal(option('module'), 'verified-read');
    assert.equal(option('operation'), 'query');
    const profile = JSON.parse(fs.readFileSync(option('profile'), 'utf8'));
    assert.deepEqual(profile.modules[0].allowEffects, ['none', 'local', 'externalRead']);
    assert.deepEqual(JSON.parse(fs.readFileSync(option('identity'), 'utf8')), expected);
    submits++;
    return {
      acceptance: 'accepted', submissionId: option('submission-id'), taskId: 'verified-fixture',
      runDir: option('run-dir'), state: { status: 'completed' },
    };
  } });
  taskStore.ensureDomainInstalled = async () => ({ moduleId: 'verified-read', version: '1.0.0' });
  const tool = createXhyTools({ taskStore, repoRoot: ROOT }).find(def => def.name === 'xhy_verified_read');
  const result = await tool.execute({ ...input, waitMs: 0 }, {});
  assert.equal(result.task.readonly, true);
  assert.equal(result.task.effect, 'externalRead');
  assert.equal(submits, 1);

  await assert.rejects(taskStore.submitTask({
    domain: 'verified-read', operation: 'query', input, identity: { ...expected, branchId: '0' },
  }), { code: 'identityDenied' });
  assert.equal(submits, 1);
});

test('offline article conversion through registered public DSH tools', { timeout: 120000 }, async t => {
  const repoRoot = process.env.XHY_DSH_TEST_ROOT ?? ROOT;
  const { Context } = await load(path.join(repoRoot, 'framework/node_modules/@deepseek-ai/cordis/lib/index.js'));
  const plugin = await load(path.join(repoRoot, 'dsh-plugin/index.mjs'));
  const { resolveFrameworkInfo, findSystemPython } = await load(path.join(repoRoot, 'dsh-plugin/src/runtime.mjs'));
  const { XhyTaskStore } = await load(path.join(repoRoot, 'dsh-plugin/src/task-store.mjs'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-dsh-convert-'));
  const defs = new Map();
  const ctx = new Context();
  const { promise: ready, resolve: registered } = Promise.withResolvers();
  ctx.provide('tools', { register(def) { defs.set(def.name, def); if (defs.size === 10) registered(); return () => defs.delete(def.name); } });
  const fork = ctx.plugin(plugin, { repoRoot, dataDir });
  t.after(() => { fork.dispose(); fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const info = resolveFrameworkInfo(repoRoot);
  assert.equal(info.executionReady, true, JSON.stringify(info.issues));
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'article-convert/module/module.json')));
  try { await findSystemPython(manifest.runtime, repoRoot); }
  catch (error) {
    if (error.code !== 'XHY_PYTHON_UNAVAILABLE') throw error;
    t.skip('requires system Python');
    return;
  }
  await ready;
  const submit = args => defs.get('xhy_task_submit').execute({ domain: 'article-convert', operation: 'convert', input: articleInput, waitMs: 0, ...args }, {});
  const status = taskId => defs.get('xhy_task_status').execute({ taskId }, {});
  const submitWith = submissionId => submit({ submissionId });

  async function verify(result) {
    assert.equal(result.accepted.acceptance, 'accepted');
    const deadline = performance.now() + 20000;
    let state = await status(result.accepted.taskId);
    while (!['completed', 'failed', 'needsReview', 'cancelled'].includes(state.status) && performance.now() < deadline) {
      state = await status(result.accepted.taskId);
    }
    assert.equal(state.status, 'completed', JSON.stringify(state.error));
    assert.equal(state.cleanupStatus, 'verified');
    assert.equal(state.output.count, 1);
    assert.equal(state.output.files.length, 2);
    for (const file of state.output.files) {
      const bytes = fs.readFileSync(path.join(state.runDir, 'artifacts', file.artifact.artifactId));
      assert.equal(sha(bytes), file.artifact.sha256);
      if (file.path === 'articles.json') assert.match(bytes.toString(), /90071992547409931230/);
      else assert.equal(bytes.toString(), '<p>中文</p>');
    }
  }
  const cold = await Promise.all(['offline-cold-a', 'offline-cold-b'].map(submitWith));
  for (const result of cold) await verify(result);
  const warm = await Promise.all(['offline-warm-a', 'offline-warm-b', 'offline-warm-c', 'offline-warm-d'].map(submitWith));
  for (const result of warm) await verify(result);
  const exec = promisify(execFile);
  const childScript = `
    import { pathToFileURL } from 'node:url';
    const [moduleFile, repoRoot, dataDir, submissionId, input] = process.argv.slice(1);
    const { XhyTaskStore } = await import(pathToFileURL(moduleFile).href);
    const result = await new XhyTaskStore({ repoRoot, dataDir }).submitTask({
      domain: 'article-convert', operation: 'convert', input: JSON.parse(input), submissionId,
    });
    console.log(JSON.stringify(result));
  `;
  const acrossHosts = await Promise.all(['offline-host-a', 'offline-host-b'].map(async submissionId => {
    const result = await exec(process.execPath, ['--input-type=module', '-e', childScript, path.join(repoRoot, 'dsh-plugin/src/task-store.mjs'),
      repoRoot, dataDir, submissionId, JSON.stringify(articleInput)], { windowsHide: true, encoding: 'utf8', timeout: 30000 });
    return JSON.parse(result.stdout);
  }));
  for (const result of acrossHosts) await verify(result);
  assert.equal(new XhyTaskStore({ repoRoot, dataDir }).findTask(cold[0].accepted.taskId).runDir, cold[0].accepted.runDir);
  const duplicate = await submitWith('offline-cold-a');
  assert.equal(duplicate.accepted.duplicate, true);
  assert.equal(duplicate.accepted.taskId, cold[0].accepted.taskId);
  await assert.rejects(() => submit({ submissionId: 'offline-cold-a', input: { ...articleInput, categoryIds: ['2'] } }), { code: 'dependencyConflict' });
  const catalog = JSON.parse(execFileSync(info.frameworkNode.executable,
    [info.cliPath, 'module', 'list', '--store', cold[0].task.storeDir], { encoding: 'utf8' }));
  assert.equal(catalog.length, 1);
  assert.equal(catalog[0].enabled, true);
});

test('dsh-plugin/client.js loads via DSH ModuleLoader, registers settings.section & tool.call.toolview, and renders cleanly', () => {
  const source = fs.readFileSync(path.join(ROOT, 'dsh-plugin/client.js'), 'utf8');
  let loadedDef = null;

  const stubReact = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: init => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useMemo: fn => fn(),
    useCallback: fn => fn,
  };

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def) { loadedDef = def; },
      },
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    URLSearchParams,
  };
  vm.runInNewContext(source, sandbox, { filename: 'dsh-plugin/client.js' });
  assert.ok(loadedDef && loadedDef.id === 'shanghuiyi-admin-tools');

  const clientMod = loadedDef.factory(name => {
    if (name === 'react') return stubReact;
    throw new Error('Unexpected require: ' + name);
  });
  assert.equal(clientMod.name, 'xhy-admin');
  assert.deepEqual(Array.from(clientMod.inject), ['slots']);

  const slots = [];
  clientMod.apply({
    slots: {
      inject(_name, fn) { fn(); },
      register(meta, component) {
        slots.push({ meta, component });
        return () => {};
      },
    },
  });

  const settingsSlot = slots.find(s => s.meta.name === 'settings.section' && s.meta.id === 'xhy-admin');
  assert.ok(settingsSlot, 'must register settings.section xhy-admin');
  assert.equal(settingsSlot.meta.label(), '协会易工作台');

  const toolSlots = slots.filter(s => s.meta.name === 'tool.call.toolview').map(s => s.meta.key).sort();
  assert.deepEqual(toolSlots, ['xhy_task_status', 'xhy_task_submit']);

  // Smoke-render TaskConsole and XhyToolCard (both valid metadata and malformed fallback)
  const consoleTree = settingsSlot.component({});
  assert.equal(consoleTree.type, clientMod.__test.TaskConsole);
  const renderedConsole = clientMod.__test.TaskConsole({});
  assert.equal(renderedConsole.type, 'div');

  const warnCard = clientMod.__test.XhyToolCard({
    meta: { kind: 'xhy-task-status', domain: 'article', operation: 'migrate', taskId: 't-1', status: 'failed', businessWriteAccepted: true, acceptedWriteCount: 1, unresolvedEffects: 0 },
  });
  assert.equal(warnCard.type, 'div');
  const preflightCard = clientMod.__test.XhyToolCard({
    meta: { kind: 'xhy-task-submit', domain: 'invoice', operation: 'orders.mark-invoiced', preview: true, taskId: 'preview-1', status: 'completed' },
  });
  assert.match(JSON.stringify(preflightCard), /只读预检 · 已完成/);
  assert.equal(clientMod.__test.XhyToolCard({ meta: { kind: 'other' } }), null);
});

test('standalone-ui serves HTML, client.js, JSON API, and SSE ready/update stream on loopback', async t => {
  const { createStandaloneServer } = await import(pathToFileURL(path.join(ROOT, 'dsh-plugin/standalone-ui.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-dsh-ui-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const app = createStandaloneServer({ repoRoot: ROOT, dataDir: tmp });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const port = app.server.address().port;

  const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(htmlRes.status, 200);
  assert.match(await htmlRes.text(), /__ModuleLoader__/);

  const clientRes = await fetch(`http://127.0.0.1:${port}/client.js`);
  assert.equal(clientRes.status, 200);
  assert.match(await clientRes.text(), /shanghuiyi-admin-tools/);

  // Connect to SSE and confirm `ready` + live broadcast `update`
  const sseChunks = [];
  await new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}/api/xhy-admin/events`, res => {
      assert.equal(res.statusCode, 200);
      assert.match(String(res.headers['content-type']), /text\/event-stream/);
      res.setEncoding('utf8');
      res.on('data', chunk => {
        sseChunks.push(chunk);
        const joined = sseChunks.join('');
        if (joined.includes('event: ready') && !joined.includes('event: update')) {
          app.sseHub.broadcast({ type: 'task.updated', taskId: 'demo-1' });
        }
        if (joined.includes('event: update') && joined.includes('demo-1')) {
          req.destroy();
          resolve();
        }
      });
    });
    req.on('error', err => {
      if (sseChunks.join('').includes('demo-1')) resolve();
      else reject(err);
    });
    setTimeout(() => { req.destroy(); reject(new Error('SSE timeout')); }, 3000);
  });
  const sseText = sseChunks.join('');
  assert.match(sseText, /event: ready/);
  assert.match(sseText, /event: update/);
  assert.match(sseText, /demo-1/);
});
