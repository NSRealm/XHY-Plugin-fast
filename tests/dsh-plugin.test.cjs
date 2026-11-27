'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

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

test('dsh-plugin host half loads in real @deepseek-ai/cordis Context, registers 6 tools, enforces write preview gate, and mounts /api/xhy-admin', async t => {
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

  // 1. All 6 progressive-disclosure tools registered
  assert.deepEqual(
    [...registeredTools.keys()].sort(),
    ['xhy_domains', 'xhy_op_schema', 'xhy_ops', 'xhy_sessions', 'xhy_task_status', 'xhy_task_submit']
  );
  assert.equal(promptSections.length, 1);
  assert.match(promptSections[0].text, /xhy_domains/);

  // 2. Execute discovery tools directly
  const domainsRes = await registeredTools.get('xhy_domains').execute({}, {});
  assert.equal(domainsRes.totals.domains, 11);
  assert.equal(domainsRes.totals.operations, 202);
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
  assert.equal(ov.totals.domains, 11);
  assert.equal(ov.totals.operations, 202);
  assert.equal(ov.legacyFreeze.policy, 'frozen-compatibility-layer');

  const opsHttp = await fetch(`http://127.0.0.1:${port}/api/xhy-admin/domains/site/ops?effect=write`).then(r => r.json());
  assert.equal(opsHttp.ok, true);
  assert.equal(opsHttp.total, 23);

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
