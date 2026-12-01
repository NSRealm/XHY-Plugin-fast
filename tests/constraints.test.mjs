import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply, createApiHandler, createRuntime, createXhyTools } from '../dsh-plugin/index.mjs';
import { redact } from '../dsh-plugin/src/dpapi.mjs';
import { createWriteLedger } from '../dsh-plugin/src/ledger.mjs';
import { signParams } from '../dsh-plugin/src/sign.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-wish-test-'));
  const credRoot = path.join(dir, 'creds');
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(credRoot, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  const fakeProtect = (action, input) => {
    if (action === 'acl') return 'OK';
    if (action === 'protect') return 'ENC:' + input;
    if (action === 'unprotect') {
      if (!String(input).startsWith('ENC:')) throw new Error('bad cipher');
      return String(input).slice(4);
    }
    throw new Error('unsupported');
  };
  return { dir, credRoot, stateDir, fakeProtect };
}

function assertLosslessJson(v, trail = '$') {
  assert.notEqual(v, undefined, `undefined at ${trail}`);
  assert.notEqual(typeof v, 'bigint', `bigint at ${trail}`);
  if (typeof v === 'number') assert.ok(Number.isFinite(v), `non-finite number at ${trail}`);
  if (Array.isArray(v)) {
    v.forEach((item, idx) => assertLosslessJson(item, `${trail}[${idx}]`));
  } else if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v)) {
      assert.notEqual(val, undefined, `undefined property ${trail}.${k}`);
      assertLosslessJson(val, `${trail}.${k}`);
    }
  }
}

async function workbenchRequest(handler, route, body) {
  const req = {
    method: body === undefined ? 'GET' : 'POST',
    url: `/api/xhy-admin${route}`,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body));
    },
  };
  const response = { setHeader() {}, end(payload) { this.payload = payload; } };
  await handler(req, response);
  return { status: response.statusCode, data: JSON.parse(response.payload) };
}

test('C1: self-contained catalog, lossless tool contracts, multipart upload, single-level stats, and workflow signature alignment', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect });
  assert.ok(runtime.catalog.total >= 1900);

  const t0 = performance.now();
  const hit = runtime.catalog.find({ query: '山东省卒中学会有多少高级会员' });
  const elapsedMs = performance.now() - t0;
  const formatted = runtime.catalog.formatCompact(hit);
  assert.ok(elapsedMs < 50, `discovery took ${elapsedMs}ms`);
  assert.ok(formatted.length < 2500, `discovery output bloated: ${formatted.length} chars`);
  assert.ok(hit.items.some(i => i.id === 'workflow.member.stats'));
  assert.ok(!formatted.includes('node_modules') && !formatted.includes(':\\'));

  const registeredTools = [];
  const registeredRoutes = [];
  apply({
    inject(deps, fn) {
      if (deps.includes('tools')) fn({ tools: { register: t => registeredTools.push(t) } });
      if (deps.includes('webServer')) fn({ effect: f => f(), webServer: { register: r => registeredRoutes.push(r) } });
      if (deps.includes('systemPrompt')) fn({ systemPrompt: { section: () => {} } });
    },
  }, { credRoot, stateDir });
  assert.deepEqual(registeredTools.map(t => t.name), ['xhy_find', 'xhy_read', 'xhy_write', 'xhy_auth', 'xhy_workflow']);
  assert.equal(registeredRoutes.length, 1);

  const calls = [];
  const mockFetcher = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (url.includes('/job/listV2')) {
      return new Response(JSON.stringify({ errno: 0, data: [
        { id: '1', name: '普通会员' }, { id: '2', name: '高级会员' }, { id: '3', name: '理事' },
        { id: '4', name: '常务理事' }, { id: '5', name: '副会长' }, { id: '6', name: '会长' },
      ] }), { status: 200 });
    }
    if (url.includes('/chamber_branch/listWithOutSettledChamber')) {
      return new Response(JSON.stringify({ errno: 0, data: [{ id: '10', name: '青委会' }] }), { status: 200 });
    }
    if (url.includes('/user/memberList')) {
      const parsed = JSON.parse(init.body);
      const count = parsed.jobId === '2' ? 3358 : parsed.jobId ? 100 : 4128;
      return new Response(JSON.stringify({ errno: 0, data: { count, list: [{ id: '1', username: '张三' }] } }), { status: 200 });
    }
    return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
  };
  const rt2 = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: mockFetcher });
  rt2.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'tok-a', zToken: 'ztok-a', version: '5.10.0' });
  const tools = createXhyTools({ ...rt2, requestApproval: async () => 'allowed-once' });

  const findTool = tools.find(t => t.name === 'xhy_find');
  const findOut = await findTool.execute({ query: '高级会员' });
  assert.equal(findTool.output.schema.type, 'string');
  assert.equal(typeof findOut, 'string');

  const readTool = tools.find(t => t.name === 'xhy_read');
  const readPick = await readTool.execute({ op: 'user.memberList', chamber: '山东省卒中学会', params: { page: 1, size: 1 }, pickFields: ['id', 'username', 'nonExistentField'] });
  assert.equal(readTool.output.schema.type, 'object');
  assertLosslessJson(readPick);
  assert.deepEqual(readPick.data.list[0], { id: '1', username: '张三' });

  const readNoData = await readTool.execute({ op: 'activity.list', chamber: '山东省卒中学会', params: {} });
  assertLosslessJson(readNoData);
  assert.equal(readNoData.data, null);

  // R12: single-level query makes ONLY 2 HTTP calls; full distribution makes all calls.
  calls.length = 0;
  const wfTool = tools.find(t => t.name === 'xhy_workflow');
  const singleRes = await wfTool.execute({ name: 'workflow.member.stats', params: { chamber: '山东省卒中学会', jobName: '高级会员' } });
  assertLosslessJson(singleRes);
  assert.equal(calls.length, 2);
  assert.equal(singleRes.matched.length, 1);
  assert.equal(singleRes.matched[0].count, 3358);
  assert.equal(singleRes.byLevel, undefined);

  calls.length = 0;
  const fullRes = await wfTool.execute({ name: 'workflow.member.stats', params: { chamber: '山东省卒中学会', includeAllLevels: true } });
  assertLosslessJson(fullRes);
  assert.equal(calls.length, 9);
  assert.equal(fullRes.total, 4128);
  assert.equal(fullRes.byLevel.length, 6);

  // R11: workflow.article.convert signature includes shId & categoryIds and executes cleanly offline.
  const acFind = await findTool.execute({ query: '离线转换微信文章' });
  assert.ok(acFind.includes('shId') && acFind.includes('categoryIds'));
  const sampleJson = path.join(dir, 'in.json');
  const outArtDir = path.join(dir, 'art-out');
  fs.writeFileSync(sampleJson, JSON.stringify([{ url: 'https://mp.weixin.qq.com/s/abc', title: '测试文章', content: '<p>正文</p>' }]), 'utf8');
  const acRes = await wfTool.execute({ name: 'workflow.article.convert', params: { inputFile: sampleJson, outputDir: outArtDir, shId: '806', categoryIds: ['123'] } });
  assert.equal(acRes.ok, true);
  assert.equal(acRes.count, 1);
  assert.ok(fs.existsSync(acRes.manifestPath));

  // R09: multipart endpoint sends proper multipart/form-data body with file bytes.
  const mpEntry = rt2.catalog.find({ query: 'import', effect: 'write', limit: 15 }).items.find(e => e.encoding === 'multipart');
  assert.ok(mpEntry && mpEntry.sig.includes('files:'));
  const uploadSample = path.join(dir, 'roster.csv');
  fs.writeFileSync(uploadSample, 'name,phone\nAlice,13800138000\n', 'utf8');
  calls.length = 0;
  const writeTool = tools.find(t => t.name === 'xhy_write');
  const mpRes = await writeTool.execute({
    op: mpEntry.id,
    chamber: '山东省卒中学会',
    params: { note: 'batch1' },
    files: { file: uploadSample },
  }, { agent: 'test', callId: 'c1' });
  assert.equal(mpRes.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.match(calls[0].headers['Content-Type'], /^multipart\/form-data; boundary=/);
  assert.ok(Buffer.isBuffer(calls[0].body));
  const bodyStr = calls[0].body.toString('utf8');
  assert.ok(bodyStr.includes('name="file"; filename="roster.csv"'));
  assert.ok(bodyStr.includes('Alice,13800138000'));

  let loadedClient = null;
  globalThis.window = { __ModuleLoader__: { load(def) { loadedClient = def; } } };
  const mountedStyles = new Set();
  globalThis.document = {
    createElement: tag => ({ tag, remove() { mountedStyles.delete(this); } }),
    head: { appendChild: style => mountedStyles.add(style) },
  };
  try {
    const src = fs.readFileSync(path.join(ROOT, 'dsh-plugin/client.js'), 'utf8');
    new Function(src)();
    assert.equal(loadedClient?.id, 'shanghuiyi-admin-tools');

    const client = loadedClient.factory(() => ({}));
    const types = [];
    const bodies = [];
    const slots = [];
    const cleanups = [];
    assert.deepEqual(client.inject, ['slots', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace']);
    client.apply({
      effect(register) {
        const dispose = register();
        if (typeof dispose === 'function') cleanups.push(dispose);
      },
      sidebarRightTabs: { register: type => types.push(type) },
      slots: {
        inject(name, register) {
          slots.push(name);
          return register();
        },
        register(slot, Body) { bodies.push({ slot, Body }); },
      },
    });
    assert.equal(types.length, 1);
    assert.equal(types[0].title(), '协会易工作台');
    assert.deepEqual(types[0].guide.map(entry => entry.title()), ['协会易工作台']);
    assert.deepEqual(slots, ['sidebar.right.pane.tab', 'settings.general.item', 'shell.overlay', 'conversation.input.dock']);
    assert.deepEqual(bodies.map(({ slot }) => slot), [
      { name: 'sidebar.right.pane.tab', key: types[0].id },
      { name: 'settings.general.item', id: 'xhy-workbench-keep-open', order: 36 },
      { name: 'shell.overlay', id: 'xhy-workbench-auto-open' },
      { name: 'conversation.input.dock', id: 'xhy-workbench-association', order: 20 },
    ]);
    assert.ok(bodies.every(({ Body }) => typeof Body === 'function'));
    const [style] = mountedStyles;
    assert.equal(style?.tag, 'style');
    assert.match(style.textContent, /\.xhy-workbench/);
    for (const dispose of cleanups) dispose();
    assert.equal(mountedStyles.size, 0);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});

test('C1: remembers the workbench preference across local Harness runtime restarts', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const open = () => createApiHandler(createRuntime({ credRoot, stateDir, protectFn: fakeProtect }));
  const route = '/workbench-settings';
  const handler = open();
  assert.deepEqual(await workbenchRequest(handler, route), { status: 200, data: { keepOpen: false } });
  assert.deepEqual(await workbenchRequest(handler, route, { keepOpen: true }), { status: 200, data: { keepOpen: true } });

  const reopened = open();
  assert.equal((await workbenchRequest(reopened, route, { keepOpen: 'false' })).status, 400);
  assert.deepEqual(await workbenchRequest(reopened, route), { status: 200, data: { keepOpen: true } });
  assert.deepEqual(await workbenchRequest(reopened, route, { keepOpen: false }), { status: 200, data: { keepOpen: false } });
  assert.deepEqual(await workbenchRequest(open(), route), { status: 200, data: { keepOpen: false } });
});

test('C1, C4, C6: an effective card starts an isolated session in its workspace with only its exact identity as the default', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [];
  const config = {
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const request = new URL(url);
      calls.push(init.body ? JSON.parse(init.body) : Object.fromEntries(request.searchParams));
      const data = request.pathname.endsWith('/job/listV2') ? [{ id: '1', name: '高级会员' }] : { count: 1, list: [] };
      return new Response(JSON.stringify({ errno: 0, data }));
    },
  };
  const runtime = createRuntime(config);
  const shId = '9007199254741117';
  const credentials = { token: 'fixture-token', zToken: 'fixture-z-token' };
  runtime.credStore.saveAdminSession({ ...credentials, shId, branchId: '0', adminId: '11', chamberName: '测试甲协会' });
  runtime.credStore.saveAdminSession({ ...credentials, shId, branchId: '7', adminId: '12', chamberName: '测试甲协会' });
  runtime.credStore.saveAdminSession({ ...credentials, shId: '202', branchId: '0', adminId: '20', chamberName: '测试乙协会' });
  const expired = runtime.credStore.saveAdminSession({ ...credentials, shId: '303', branchId: '0', adminId: '30', chamberName: '过期测试协会' });
  runtime.credStore.expireAdminSession(expired);

  const cwd = path.join(dir, '当前工作目录');
  const sourceSessionId = 'session-source';
  const sessionIdFromHarness = 'session-445ff7c8-8899-4199-9840-ae9284b6efc2';
  const legacySessionId = 'session-xhy-97f7eb77-c232-457c-a655-1f87615cad08';
  const ordinaryDraftId = 'session-a70f15ee-1a9a-4ac3-8236-d86928407ef5';
  const created = [];
  const listed = [];
  const workspace = { id: 'ws-current', path: cwd, sessionIds: [sourceSessionId] };
  const harness = {
    sessions: new Map([[sourceSessionId, { header: { cwd } }]]),
    workspaceRegistry: { list: () => [
      workspace,
      { id: 'ws-other', path: path.join(dir, '另一个目录'), sessionIds: [] },
    ], get: id => id === workspace.id ? workspace : undefined, archivedSessionIds: [] },
    sessionController: {
      async create(request) {
        created.push(request);
        return { sessionId: request.sessionId || sessionIdFromHarness };
      },
      async list() { return { items: listed }; },
    },
  };
  const route = '/workbench-session';
  const handler = createApiHandler({ ...runtime, openWorkbenchSession: request => runtime.workbenchSessions.open(request, harness) });
  const card = { sourceSessionId, shId, branchId: '7', adminId: '12' };
  assert.equal((await workbenchRequest(handler, route, { ...card, sourceSessionId: 'missing' })).status, 400);
  assert.equal((await workbenchRequest(handler, route, { ...card, shId: '303', branchId: '0', adminId: '30' })).data.code, 'SESSION_EXPIRED');
  assert.equal((await workbenchRequest(handler, route, { ...card, adminId: '909' })).data.code, 'SESSION_NOT_FOUND');
  assert.equal(created.length, 0);
  const opened = await workbenchRequest(handler, route, card);
  assert.equal(opened.status, 200);
  const { sessionId } = opened.data;
  assert.equal(sessionId, sessionIdFromHarness);
  assert.deepEqual(created, [{ workspaceId: 'ws-current' }]);
  assert.equal(calls.length, 0);

  const reopened = createRuntime(config);
  assert.deepEqual((await workbenchRequest(createApiHandler(reopened), `${route}?sessionId=${sessionId}`)).data, {
    association: { shId, chamberName: '测试甲协会' },
  });
  assert.deepEqual((await workbenchRequest(createApiHandler(reopened), `${route}?sessionId=${sourceSessionId}`)).data, { association: null });

  const bindings = path.join(stateDir, 'workbench-sessions');
  fs.copyFileSync(path.join(bindings, `${sessionId}.json`), path.join(bindings, `${legacySessionId}.json`));
  workspace.sessionIds.push(sessionId, legacySessionId, ordinaryDraftId);
  listed.push(...[sessionId, legacySessionId, ordinaryDraftId].map(id => ({ sessionId: id, blank: true })));
  const nativeCreate = harness.sessionController.create;
  const restore = reopened.workbenchSessions.protectOrdinaryDrafts(harness);
  const fromWorkspacePlus = id => harness.sessionController.create({ workspaceId: workspace.id, sessionId: id });
  try {
    assert.equal((await fromWorkspacePlus(sessionId)).sessionId, ordinaryDraftId);
    assert.equal((await fromWorkspacePlus(legacySessionId)).sessionId, ordinaryDraftId);
    assert.equal((await fromWorkspacePlus(ordinaryDraftId)).sessionId, ordinaryDraftId);
    harness.workspaceRegistry.archivedSessionIds.push(ordinaryDraftId);
    await fromWorkspacePlus(legacySessionId);
    assert.deepEqual(created.at(-1), { workspaceId: workspace.id });
    assert.equal(reopened.workbenchSessions.get(sessionId).shId, shId);
    assert.equal(reopened.workbenchSessions.get(legacySessionId).shId, shId);
    assert.equal(reopened.workbenchSessions.get(ordinaryDraftId), undefined);
  } finally {
    restore();
  }
  assert.equal(harness.sessionController.create, nativeCreate);

  let confirmations = 0;
  let approvalCalls = 0;
  const tools = createXhyTools({
    ...reopened,
    askUser: async ({ questions }) => {
      confirmations++;
      return { answers: [{ id: 'association', selected: [questions[0].options.find(option => option.label.includes('测试乙协会')).label] }] };
    },
    requestApproval: async () => { approvalCalls++; return 'allowed-once'; },
  });
  const read = tools.find(tool => tool.name === 'xhy_read');
  const write = tools.find(tool => tool.name === 'xhy_write');
  const workflow = tools.find(tool => tool.name === 'xhy_workflow');
  const exec = { agent: { id: sessionId } };
  const op = 'user.memberList';
  await assert.rejects(read.execute({ op }, { agent: { id: sourceSessionId } }), { code: 'TARGET_REQUIRED' });
  const result = await read.execute({ op }, exec);
  assert.deepEqual([result.identity.shId, result.identity.branchId, result.identity.adminId], [shId, '7', '12']);
  assert.deepEqual(calls.at(-1), { shId, branchId: 7 });
  await read.execute({ steps: [{ op }, { op, chamber: '测试乙协会' }] }, exec);
  assert.deepEqual(calls.slice(-2).map(params => params.shId), [shId, '202']);
  const conflict = await read.execute({ op, chamber: '测试甲协会', shId: '202' }, exec);
  assert.equal(conflict.identity.shId, '202');
  assert.equal(confirmations, 1);
  const stats = await workflow.execute({ name: 'workflow.member.stats', params: { jobName: '高级会员' } }, exec);
  assert.equal(stats.identity.adminId, '12');

  const writeArgs = { service: 'admin', path: '/test/boundWrite', method: 'POST', encoding: 'json' };
  const callCount = calls.length;
  await assert.rejects(write.execute({ ...writeArgs, params: { shId: '202' } }, exec), /不一致/);
  assert.equal(calls.length, callCount);
  assert.equal(approvalCalls, 0);
  await write.execute(writeArgs, exec);
  assert.equal(approvalCalls, 1);
  assert.deepEqual(calls.at(-1), { shId, branchId: 7 });
});

test('C2: reads three-part, legacy single-file session.dpapi, super, MMS & per-association mobile with dedup and non-destructive expiry', () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect });

  // R10 scenario 1: legacy-only session.dpapi is visible.
  const chamberDir = path.join(credRoot, 'chamber-sessions');
  fs.mkdirSync(chamberDir, { recursive: true });
  const legacySession = { schema: 1, shId: '900', branchId: '0', adminId: '7777', chamberName: '旧版测试学会', adminName: '老用户', token: 'old-tok', zToken: 'old-ztok', version: '5.9.0', savedAt: '2026-01-01T00:00:00Z' };
  fs.writeFileSync(path.join(chamberDir, 'session.dpapi'), fakeProtect('protect', Buffer.from(JSON.stringify(legacySession)).toString('base64')));
  assert.equal(runtime.credStore.listAdmin({ query: '旧版测试学会' }).total, 1);
  assert.equal(runtime.credStore.resolveAdminSession({ chamber: '旧版测试学会' }).session.shId, '900');

  // R10 scenario 2: both legacy and canonical three-part file coexist for same identity -> deduplicated to 1 preferring canonical.
  runtime.credStore.saveAdminSession({ ...legacySession, token: 'new-tok', savedAt: '2026-11-30T00:00:00Z' });
  assert.equal(runtime.credStore.listAdmin({ shId: '900' }).total, 1);
  assert.equal(runtime.credStore.resolveAdminSession({ shId: '900' }).session.token, 'new-tok');

  // R10 scenario 3: same association with two distinct identities keeps both.
  runtime.credStore.saveAdminSession({ ...legacySession, branchId: '55', adminId: '8888', adminName: '分会管理员', token: 'branch-tok' });
  assert.equal(runtime.credStore.listAdmin({ shId: '900' }).total, 2);

  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '6730324780572664537', chamberName: '山东省卒中学会', adminName: '聂硕', token: 'tok-806-secret', zToken: 'ztok-806-secret', version: '5.10.0', loginMobile: '13800138001' });
  runtime.credStore.saveAdminSession({ shId: '225', branchId: '0', adminId: '13163442108006400', chamberName: '协会易内部测试', adminName: '测试员', token: 'tok-225-secret', zToken: 'ztok-225-secret', version: '5.10.0', loginMobile: '13900139002' });
  runtime.credStore.saveSuperSession({ token: 'Bearer super-tok-secret', zToken: 'super-ztok-secret' });
  runtime.credStore.saveMmsSession({ shId: '806', userId: '999999999999999999', chamberName: '山东省卒中学会', username: '申请人甲', token: 'mms-tok-secret', zToken: 'mms-ztok-secret', version: '5.10.0' });

  assert.equal(runtime.credStore.resolveMobileForChamber({ shId: '806' }).mobile, '13800138001');
  assert.equal(runtime.credStore.resolveMobileForChamber({ shId: '225' }).mobile, '13900139002');
  assert.equal(runtime.credStore.resolveMmsSession({ shId: '806' }).session.userId, '999999999999999999');

  runtime.credStore.expireAdminSession(runtime.credStore.resolveAdminSession({ shId: '225' }).session);
  assert.equal(runtime.credStore.resolveAdminSession({ chamber: '山东省卒中学会' }).session.shId, '806');
  assert.throws(() => runtime.credStore.resolveAdminSession({ shId: '225' }), /已过期/);
});

test('C3: repository contains zero slider CAPTCHA solving or bypass code', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'captcha-slider.cjs')), false);
  const authCode = fs.readFileSync(path.join(ROOT, 'dsh-plugin/src/auth-login.mjs'), 'utf8');
  assert.ok(!/attemptSlider|captcha-slider|autoSlider|dragAndDrop/i.test(authCode));
});

test('C2, C4, C6: saved-session search finds legacy and expired identities by association name before limiting results', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect });
  const chamberDir = path.join(credRoot, 'chamber-sessions');
  fs.mkdirSync(chamberDir);
  const legacy = {
    shId: '900', branchId: '0', adminId: '1001', chamberName: '海州 ＡＢＣ 数字产业协会',
    adminName: '值班管理员', savedAt: '2026-01-01T00:00:00Z', expired: true,
    token: 'search-fixture-token', zToken: 'search-fixture-ztoken', loginMobile: '19900000000',
  };
  const saveFixture = (filename, session) => {
    fs.writeFileSync(path.join(chamberDir, filename), fakeProtect('protect', Buffer.from(JSON.stringify(session)).toString('base64')));
  };
  saveFixture('session.dpapi', legacy);
  saveFixture('900_55_1002.dpapi', { ...legacy, branchId: '55', adminId: '1002' });
  for (let index = 0; index < 51; index++) {
    const shId = String(1000 + index);
    saveFixture(`${shId}_0_1001.dpapi`, {
      ...legacy, shId, chamberName: `示例协会 ${index}`, adminName: '海州 ABC 联络员', expired: false,
    });
  }
  assert.equal(runtime.credStore.listAdmin({ includeExpired: true, limit: 50 }).items.some(session => session.shId === '900'), false);

  const handler = createApiHandler(runtime);
  const res = { setHeader() {}, end(body) { this.body = body; } };
  const query = new URLSearchParams({ q: '  abc 海州  ' });
  await handler({ method: 'GET', url: `/api/xhy-admin/admin-sessions?${query}` }, res);
  assert.equal(res.statusCode, 200);
  assert.doesNotMatch(res.body, /search-fixture-(?:token|ztoken)|19900000000/);
  const { total, items } = JSON.parse(res.body);
  assert.equal(total, 2);
  const identities = items.map(({ shId, branchId, adminId, expired }) => [shId, branchId, adminId, expired]);
  assert.deepEqual(identities.sort((a, b) => a[1].localeCompare(b[1])), [
    ['900', '0', '1001', true],
    ['900', '55', '1002', true],
  ]);
});

test('C4: blocks wrong association, super-admin shId mismatch (0 approvals / 0 network), and ambiguous multi-identity', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  let approvals = 0;
  let network = 0;
  const runtime = createRuntime({
    credRoot,
    stateDir,
    protectFn: fakeProtect,
    fetcher: async () => { network++; return new Response(JSON.stringify({ errno: 0, data: {} }), { status: 200 }); },
  });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'tok-a', zToken: 'ztok-a', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '5054', adminId: '1002', chamberName: '山东省卒中学会', adminName: '乙', token: 'tok-b', zToken: 'ztok-b', version: '5.10.0' });
  runtime.credStore.saveSuperSession({ token: 'super-tok', zToken: 'super-ztok' });

  await assert.rejects(() => runtime.http.executeRead({ op: 'job.listV2', chamber: '山东省卒中学会' }), /多个有效管理\/分会身份/);
  await assert.rejects(() => runtime.http.executeRead({ op: 'user.memberList', shId: '806', branchId: '0', adminId: '1001', params: { shId: '999' } }), /不一致/);

  // R03: super-admin field request with conflicting outer shId and params.shId fails with 0 approvals and 0 network calls.
  await assert.rejects(() => runtime.http.executeWrite({
    op: 'super.field.delete',
    shId: '806',
    params: { shId: '999', id: '12' },
    requestApproval: async () => { approvals++; return 'allowed-once'; },
  }), /不一致/);
  assert.equal(approvals, 0);
  assert.equal(network, 0);

  const selected = { chamber: '山东省卒中学会', shId: '806', branchId: '5054', adminId: '1002' };
  let loginTarget;
  const handler = createApiHandler({ authService: {
    async loginAdmin(target) {
      loginTarget = target;
      return { status: 'logged_in' };
    },
  } });
  const res = { setHeader() {}, end() {} };
  await handler({
    method: 'POST', url: '/api/xhy-admin/auth/login-admin',
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(selected)); },
  }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(loginTarget, { ...selected, mobile: undefined });
});

test('C2, C4, C6: super credential updates sync a paged directory in the background and preserve existing sessions on failure', async () => {
  const temp = makeTempEnv();
  const remotePages = [];
  let failSecondPage = false;
  let releaseFirstPage;
  const firstPage = new Promise(resolve => { releaseFirstPage = resolve; });
  const directoryRows = Array.from({ length: 30 }, (_, index) => ({ id: String(500 + index), name: `示例协会 ${index}` }));
  const remoteOnly = '9223372036854775806';
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    promptSuper: () => ({ token: 'fixture-directory-token', zToken: 'fixture-directory-z' }),
    fetcher: async (url, init) => {
      const request = new URL(url);
      assert.equal(request.pathname, '/superAdmin/chamber/list');
      assert.equal(init.method, 'GET');
      assert.equal(init.headers.Authorization, 'Bearer fixture-directory-token');
      const page = Number(request.searchParams.get('page'));
      remotePages.push(page);
      if (page === 1) {
        await firstPage;
        return Response.json({ errno: 0, data: { total: 31, list: directoryRows } });
      }
      if (failSecondPage) return Response.json({ errno: 0, data: { total: 31, list: [directoryRows[0]] } });
      return new Response(`{"errno":0,"data":{"total":"31","list":[{"id":${remoteOnly},"name":"北港数字产业协会","token":"fixture-row-private","mobile":"19900000000"}]}}`);
    },
  });
  const local = { shId: '500', branchId: '0', adminId: '77', chamberName: '示例协会 0', token: 'fixture-admin-token', zToken: 'fixture-admin-z' };
  runtime.credStore.saveAdminSession(local);
  runtime.credStore.saveAdminSession({ ...local, branchId: '55', adminId: '78' });
  const handler = createApiHandler(runtime);

  const updated = await workbenchRequest(handler, '/auth/prompt-super', {});
  assert.equal(updated.status, 200);
  assert.equal((await workbenchRequest(handler, '/chamber-directory')).data.state, 'syncing');
  assert.equal((await workbenchRequest(handler, '/overview')).data.admin.total, 2);
  const sync = runtime.chamberDirectory.sync();
  releaseFirstPage();
  assert.equal(await sync, true);
  assert.deepEqual(remotePages, [1, 2]);

  const overview = (await workbenchRequest(handler, '/overview')).data;
  assert.equal(overview.directory.count, 31);
  assert.equal(overview.admin.savedTotal, 2);
  assert.equal(overview.admin.total, 32);
  assert.equal(overview.admin.items.filter(row => row.shId === '500').length, 2);
  assert.ok(overview.admin.items.filter(row => row.shId === '500').every(row => !row.unlogged));
  const found = { shId: remoteOnly, chamberName: '北港数字产业协会', unlogged: true };
  assert.deepEqual((await workbenchRequest(handler, '/admin-sessions?offset=30')).data.items.at(-1), found);
  const query = new URLSearchParams({ q: '北港 数字' });
  assert.deepEqual((await workbenchRequest(handler, `/admin-sessions?${query}`)).data.items, [found]);
  assert.doesNotMatch(JSON.stringify([updated, overview]), /fixture-(?:directory|admin)-|fixture-row-private|19900000000|"scope"/);

  failSecondPage = true;
  assert.equal(await runtime.chamberDirectory.sync(), false);
  assert.equal((await workbenchRequest(handler, '/chamber-directory')).data.state, 'failed');
  assert.deepEqual((await workbenchRequest(handler, `/admin-sessions?${query}`)).data.items, [found]);
  const reopened = createRuntime({ ...temp, protectFn: temp.fakeProtect, fetcher: async () => assert.fail('cache read must stay local') });
  assert.deepEqual((await workbenchRequest(createApiHandler(reopened), `/admin-sessions?${query}`)).data.items, [found]);

  const beforeMismatch = remotePages.length;
  const wrong = await workbenchRequest(handler, '/auth/login-directory', { chamber: '另一个协会', shId: remoteOnly });
  assert.equal(wrong.data.code, 'ASSOCIATION_CONFIRMATION_REQUIRED');
  assert.equal(remotePages.length, beforeMismatch);
});

test('C2, C4: a superseded directory response cannot replace the current super administrator directory', async () => {
  const temp = makeTempEnv();
  let releaseOld;
  const delayedResponse = new Promise(resolve => { releaseOld = resolve; });
  let nextToken = 'fixture-first-super';
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    promptSuper: () => ({ token: nextToken, zToken: 'fixture-z' }),
    fetcher: async (_url, { headers }) => {
      if (headers.Authorization === 'Bearer fixture-first-super') {
        await delayedResponse;
        return Response.json({ errno: 0, data: { total: 1, list: [{ id: 100, name: '旧名单协会' }] } });
      }
      return Response.json({ errno: 0, data: { total: 1, list: [{ id: 200, name: '当前名单协会' }] } });
    },
  });
  runtime.authService.updateSuperSession();
  const oldSync = runtime.chamberDirectory.sync();
  nextToken = 'fixture-second-super';
  runtime.authService.updateSuperSession();
  assert.equal(await runtime.chamberDirectory.sync(), true);
  releaseOld();
  assert.equal(await oldSync, false);
  assert.deepEqual((await workbenchRequest(createApiHandler(runtime), '/admin-sessions')).data.items, [
    { shId: '200', chamberName: '当前名单协会', unlogged: true },
  ]);
});

test('C2, C3, C4, C6: login from the directory confirms a masked default, waits for a human, and saves the exact identity', { timeout: 10000 }, async () => {
  const temp = makeTempEnv();
  const defaultMobile = '19900001001';
  const boundMobile = '19900001002';
  const otherMobile = '19900001003';
  const associations = [
    { id: '701', name: '确认默认号协会' },
    { id: '702', name: '已有号码协会' },
    { id: '703', name: '输入号码协会' },
    { id: '704', name: '取消登录协会' },
  ];
  let target = associations[0];
  let smsRequested;
  let markSliderDone;
  let smsLookups = 0;
  const gotToSlider = new Promise(resolve => { smsRequested = resolve; });
  const sliderDone = new Promise(resolve => { markSliderDone = resolve; });
  const selections = [];
  const phonePrompts = [];
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    promptMobile(chamber, options) {
      phonePrompts.push({ chamber, ...options });
      if (target.id === '704') throw Object.assign(new Error('已取消输入登录手机号。'), { code: 'USER_CANCELLED' });
      return target.id === '701' ? { useDefault: true } : otherMobile;
    },
    fetcher: async url => {
      const pathname = new URL(url).pathname;
      if (pathname === '/superAdmin/chamber/list') return Response.json({ errno: 0, data: { total: associations.length, list: associations } });
      if (pathname === '/superAdmin/smsCode') {
        smsLookups++;
        return Response.json({ errno: 0, data: '123456' });
      }
      assert.ok(pathname.endsWith('/chamber_admin/getAdminByUserId'));
      return Response.json({ errno: 0, data: {} });
    },
    async launchBrowser() {
      const selected = target;
      const inputs = new Map();
      let submitted = false;
      const form = {
        filter() { return this; },
        async waitFor() {},
        getByPlaceholder(placeholder) {
          return {
            async fill(value) {
              inputs.set(placeholder, value);
              if (placeholder !== '请输入手机号') return;
              selections.push([selected.id, value]);
              if (selected.id !== '701') throw new Error(`synthetic browser error with ${value}`);
            },
            async inputValue() { return inputs.get(placeholder); },
          };
        },
        getByText: () => ({ async click() { smsRequested(); } }),
        getByRole: () => ({ async click() { submitted = true; } }),
      };
      const page = {
        async goto() {},
        locator: () => form,
        getByPlaceholder: () => ({ filter() { return this; }, async count() { return 1; } }),
        getByText: () => ({ waitFor: () => sliderDone }),
        url: () => `https://www.shanghuiyi.com/console/#/${submitted ? 'home' : 'login'}`,
        isClosed: () => false,
        async evaluate() {
          return {
            shId: selected.id, chamberName: selected.name, branchId: '0', adminId: '8123',
            token: 'fixture-login-token', zToken: 'fixture-login-z', version: '5.10.0',
          };
        },
      };
      return {
        async newContext() { return { async newPage() { return page; }, async cookies() { return []; } }; },
        isConnected: () => true,
        async close() {},
      };
    },
  });
  runtime.credStore.saveSuperSession({ token: 'fixture-super', zToken: 'fixture-z' });
  runtime.credStore.saveDefaultMobile(defaultMobile);
  runtime.credStore.saveChamberMobile('702', boundMobile);
  assert.equal(await runtime.chamberDirectory.sync(), true);
  const handler = createApiHandler(runtime);
  const login = () => workbenchRequest(handler, '/auth/login-directory', { shId: target.id, chamber: target.name });

  const pending = login();
  await gotToSlider;
  assert.equal(smsLookups, 0);
  assert.deepEqual(phonePrompts, [{ chamber: target.name, shId: target.id, defaultMobileHint: '199****1001' }]);
  markSliderDone();
  const loggedIn = await pending;
  assert.equal(loggedIn.status, 200);
  assert.equal(loggedIn.data.identity.shId, '701');
  assert.equal(loggedIn.data.maskedMobile, '199****1001');
  assert.equal(runtime.credStore.resolveMobileForChamber({ shId: '701' }).mobile, defaultMobile);
  assert.equal(runtime.credStore.listWorkbenchAdmin({ directory: runtime.credStore.loadChamberDirectory().entries }).items[0].unlogged, undefined);
  assert.doesNotMatch(JSON.stringify(loggedIn), /fixture-login-|123456|19900001001/);

  target = associations[1];
  assert.doesNotMatch(JSON.stringify(await login()), /19900001002/);
  assert.equal(phonePrompts.length, 1);
  target = associations[2];
  assert.doesNotMatch(JSON.stringify(await login()), /19900001003/);
  assert.equal(phonePrompts.length, 2);
  assert.deepEqual(selections, [['701', defaultMobile], ['702', boundMobile], ['703', otherMobile]]);
  target = associations[3];
  assert.equal((await login()).data.code, 'USER_CANCELLED');
  assert.equal(selections.length, 3);
  assert.equal(smsLookups, 1);
});

test('C4: conflicting association name and ID wait for a human choice before reads or writes', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const dispatched = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const params = init.body ? new URLSearchParams(init.body) : new URL(url).searchParams;
      dispatched.push(params.get('shId'));
      return Response.json({ errno: 0, data: {} });
    },
  });
  const base = { branchId: '0', token: 'fixture-token', zToken: 'fixture-ztoken' };
  runtime.credStore.saveAdminSession({ ...base, shId: '101', adminId: '11', chamberName: '甲协会' });
  runtime.credStore.saveAdminSession({ ...base, shId: '202', adminId: '22', chamberName: '乙甲协会' });
  const conflict = { chamber: '甲协会', shId: '202' };
  assert.throws(() => runtime.credStore.resolveAdminSession(conflict), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
  assert.equal(runtime.credStore.resolveAdminSession({ chamber: ' 乙甲 ', shId: '202' }).session.adminId, '22');

  const exec = { agent: {}, signal: new AbortController().signal, callId: 'scope-choice' };
  const opened = Promise.withResolvers();
  const submitted = Promise.withResolvers();
  let questions = 0;
  let approvals = 0;
  let askUser = request => { opened.resolve(request); return submitted.promise; };
  let approve = () => 'denied';
  const tools = createXhyTools({
    ...runtime,
    askUser: request => { questions++; return askUser(request); },
    requestApproval: request => { approvals++; return approve(request); },
  });
  const read = tools.find(t => t.name === 'xhy_read');
  const write = tools.find(t => t.name === 'xhy_write');
  const job = { op: 'job.listV2' };
  const edit = { ...conflict, op: 'activity.online', params: { id: '1' } };
  const pick = label => ({ answers: [{ id: 'association', selected: [label] }] });
  const pipeline = read.execute({ ...conflict, steps: [job, job] }, exec);
  const request = await opened.promise;
  assert.equal(request.agent, exec.agent);
  assert.equal(request.signal, exec.signal);
  const [question] = request.questions;
  assert.match(question.question, /甲协会.*202.*乙甲协会/);
  assert.deepEqual(question.options.map(option => option.label), ['甲协会（编号 101）', '乙甲协会（编号 202）', '取消本次操作']);
  assert.doesNotMatch(JSON.stringify(question), /fixture-token|fixture-ztoken/);
  assert.deepEqual(dispatched, []);
  submitted.resolve(pick(question.options[0].label));
  await pipeline;
  assert.equal(questions, 1);
  assert.deepEqual(dispatched, ['101', '101']);

  dispatched.length = 0;
  askUser = () => pick(question.options[1].label);
  const denied = await write.execute(edit, exec);
  assert.equal(denied.cancelled, true);
  assert.equal(questions, 2);
  assert.equal(approvals, 1);
  assert.deepEqual(dispatched, []);
  assert.deepEqual(runtime.ledger.listWrites(), []);
  approve = ({ reason }) => { assert.match(reason, /乙甲协会.*202/); return 'allowed-once'; };
  const done = await write.execute(edit, exec);
  assert.equal(done.identity.shId, '202');
  assert.deepEqual(dispatched, ['202']);
  assert.equal(approvals, 2);

  dispatched.length = 0;
  askUser = () => pick(question.options[0].label);
  await assert.rejects(() => read.execute({ ...job, ...conflict, adminId: '22' }, exec), { code: 'SESSION_NOT_FOUND' });
  await assert.rejects(() => read.execute({ ...job, ...conflict, params: { shId: '202' } }, exec), /不一致/);
  await assert.rejects(() => write.execute({
    ...conflict, op: 'activity_user.updateNote', params: { shId: '202', id: '1', note: '示例' },
    snapshot: { op: 'activity_user.report', params: { id: '1' } },
  }, exec), /不一致/);
  for (const reply of [pick('取消本次操作'), { answers: [] }, pick('其他协会')]) {
    askUser = () => reply;
    await assert.rejects(() => write.execute(edit, exec), { code: 'USER_CANCELLED' });
  }
  const controller = new AbortController();
  askUser = () => { controller.abort(); return pick(question.options[1].label); };
  await assert.rejects(() => write.execute(edit, { ...exec, signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(() => runtime.http.executeRead({ ...job, ...conflict }), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
  await assert.rejects(() => write.execute(edit), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
  assert.equal(approvals, 2);
  assert.deepEqual(dispatched, []);
  assert.equal(runtime.ledger.listWrites().length, 1);

  askUser = () => { throw Object.assign(new Error('No provider'), { code: 'NO_PROVIDER' }); };
  await assert.rejects(() => read.execute({ ...job, ...conflict }, exec), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
  assert.deepEqual(dispatched, []);
  await read.execute({ ...job, chamber: '乙甲', shId: '202' }, exec);
  askUser = () => ({ answers: [{ id: 'association', selected: [], custom: '甲协会' }] });
  await read.execute({ ...job, ...conflict }, exec);
  assert.deepEqual(dispatched, ['202', '101']);
});

test('C5: write ledger blocks duplicates and retains pending, unknown, and explicit idempotency keys past 500 entries across restart', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  let calls = 0;
  const fetcher = async (url) => {
    calls++;
    if (url.includes('/activity_user/report')) return new Response(JSON.stringify({ errno: 0, data: { id: '42', remark: '旧备注' } }), { status: 200 });
    return new Response(JSON.stringify({ errno: 0, data: { ok: true } }), { status: 200 });
  };
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'tok-a', zToken: 'ztok-a', version: '5.10.0' });

  const first = await runtime.http.executeWrite({
    op: 'activity_user.updateNote',
    chamber: '山东省卒中学会',
    params: { id: '42', remark: '新备注' },
    snapshot: { op: 'activity_user.report', params: { id: '42' } },
    idempotencyKey: 'remark-42-v1',
  });
  assert.equal(first.ok, true);
  assert.equal(calls, 2);

  await assert.rejects(() => runtime.http.executeWrite({
    op: 'activity_user.updateNote',
    chamber: '山东省卒中学会',
    params: { id: '42', remark: '新备注' },
    snapshot: { op: 'activity_user.report', params: { id: '42' } },
    idempotencyKey: 'remark-42-v1',
  }), /检测到重复写入/);

  // R05: >500 ledger entries + restart MUST still keep pending, unknown, and explicit user keys.
  const ledgerFile = path.join(stateDir, 'write-ledger.json');
  const seeded = { entries: {} };
  const oldTime = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  seeded.entries['auto:unknown-old'] = { writeId: 'w_unk', key: 'auto:unknown-old', status: 'unknown', path: '/x', createdAt: oldTime };
  seeded.entries['auto:pending-old'] = { writeId: 'w_pend', key: 'auto:pending-old', status: 'pending', path: '/y', createdAt: oldTime };
  seeded.entries['user:explicit-old'] = { writeId: 'w_exp', key: 'user:explicit-old', status: 'completed', path: '/z', createdAt: oldTime };
  for (let i = 0; i < 520; i++) {
    seeded.entries[`auto:done-${i}`] = { writeId: `w_${i}`, key: `auto:done-${i}`, status: 'completed', path: '/done', createdAt: oldTime };
  }
  fs.writeFileSync(ledgerFile, JSON.stringify(seeded), 'utf8');

  const restartedLedger = createWriteLedger({ stateDir });
  restartedLedger.beginWrite({ key: 'auto:new-521', isExplicitKey: false, summary: 'new', target: { shId: '806' }, routePath: '/n' });
  assert.throws(() => restartedLedger.beginWrite({ key: 'auto:unknown-old', isExplicitKey: false, summary: 'retry', target: { shId: '806' }, routePath: '/x' }), /检测到重复写入/);
  assert.throws(() => restartedLedger.beginWrite({ key: 'auto:pending-old', isExplicitKey: false, summary: 'retry', target: { shId: '806' }, routePath: '/y' }), /检测到重复写入/);
  assert.throws(() => restartedLedger.beginWrite({ key: 'user:explicit-old', isExplicitKey: true, summary: 'retry', target: { shId: '806' }, routePath: '/z' }), /检测到重复写入/);
});

test('C6: never leaks secrets/SMS codes, blocks sensitive multipart paths, and routes COS upload to /resource/cos/authV2', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const seenUrls = [];
  let cosCredsSeen = null;
  class FakeCOS {
    constructor(opts) { cosCredsSeen = opts; }
    putObject(req, cb) { cb(null, { statusCode: 200 }); }
  }
  const runtime = createRuntime({
    credRoot,
    stateDir,
    protectFn: fakeProtect,
    COS: FakeCOS,
    fetcher: async (url) => {
      seenUrls.push(url);
      if (url.includes('/resource/cos/authV2')) {
        return new Response(JSON.stringify({
          errno: 0,
          data: { key: 'uploads/test.png', credentials: { tmpSecretId: 'TMP_ID_123', tmpSecretKey: 'TMP_KEY_456', sessionToken: 'TMP_TOK_789' } },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ errno: 0, data: '889900' }), { status: 200 });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'SECRET_TOKEN_987654', zToken: 'SECRET_ZTOKEN_987654', version: '5.10.0', loginMobile: '13800138001' });
  runtime.credStore.saveSuperSession({ token: 'SUPER_SECRET_TOKEN', zToken: 'SUPER_SECRET_ZTOKEN' });
  const tools = createXhyTools({ ...runtime, requestApproval: async () => 'allowed-once' });

  const authTool = tools.find(t => t.name === 'xhy_auth');
  const statusRes = await authTool.execute({ action: 'status', query: '卒中' });
  const dumped = JSON.stringify(statusRes);
  assert.ok(!dumped.includes('SECRET_TOKEN_987654') && !dumped.includes('SECRET_ZTOKEN_987654') && !dumped.includes('13800138001'));

  const findRes = await tools.find(t => t.name === 'xhy_find').execute({ query: '/superAdmin/smsCode' });
  assert.ok(!findRes.includes('super.smsCode') && !findRes.includes('/superAdmin/smsCode'));

  const readTool = tools.find(t => t.name === 'xhy_read');
  const writeTool = tools.find(t => t.name === 'xhy_write');
  await assert.rejects(() => readTool.execute({ service: 'super', method: 'POST', encoding: 'form', path: '/superAdmin/smsCode', params: { mobile: '13800138001' } }), /禁止通过普通读写工具直调/);
  await assert.rejects(() => writeTool.execute({ service: 'super', method: 'POST', encoding: 'form', path: '/superAdmin/smsCode', params: { mobile: '13800138001' } }), /禁止通过普通读写工具直调/);
  await assert.rejects(() => writeTool.execute({ service: 'resource', method: 'POST', encoding: 'form', path: '/cos/authV2', params: {} }), /禁止通过普通读写工具直调/);

  // R09 + C6: block multipart upload of sensitive .key / .dpapi files.
  const secretKeyFile = path.join(dir, 'prod.key');
  fs.writeFileSync(secretKeyFile, 'PRIVATE KEY DATA', 'utf8');
  const mpEntry = runtime.catalog.find({ query: 'import', effect: 'write', limit: 15 }).items.find(e => e.encoding === 'multipart');
  await assert.rejects(() => writeTool.execute({ op: mpEntry.id, chamber: '山东省卒中学会', params: {}, files: { file: secretKeyFile } }, { agent: 't', callId: 'c2' }), /禁止上传凭证目录或私钥/);
  assert.equal(seenUrls.length, 0);

  // R08 + R06: workflow.cos.upload uses /resource/cos/authV2 (NOT /admin/resource/cos/authV2), passes real STS creds to COS, and never leaks them.
  const imgFile = path.join(dir, 'photo.png');
  fs.writeFileSync(imgFile, Buffer.from([137, 80, 78, 71]));
  const wfTool = tools.find(t => t.name === 'xhy_workflow');
  const uploadRes = await wfTool.execute({ name: 'workflow.cos.upload', params: { chamber: '山东省卒中学会', filePath: imgFile } }, { agent: 't', callId: 'c3' });
  assert.equal(uploadRes.ok, true);
  assert.equal(seenUrls.length, 1);
  assert.ok(seenUrls[0].startsWith('https://www.shanghuiyi.com/resource/cos/authV2'));
  assert.ok(!seenUrls[0].includes('/admin/resource/'));
  assert.equal(cosCredsSeen?.SecretKey, 'TMP_KEY_456');
  const uploadStr = JSON.stringify(uploadRes);
  assert.ok(!uploadStr.includes('TMP_KEY_456') && !uploadStr.includes('TMP_TOK_789'));

  const scrubbed = redact({ token: 'abc123456', nested: 'leak SECRET_TOKEN_987654 here', privateKey: 'PEM' }, ['SECRET_TOKEN_987654']);
  assert.equal(scrubbed.token, '[REDACTED]');
  assert.equal(scrubbed.privateKey, '[REDACTED]');
  assert.ok(!scrubbed.nested.includes('SECRET_TOKEN_987654'));
});

test('C7: reversible write requires host-verified snapshot/readReceipt and restore captures real pre-restore value', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  let currentRemark = '原始备注';
  const fetcher = async (url, init) => {
    if (url.includes('/activity_user/report')) {
      return new Response(JSON.stringify({ errno: 0, data: { id: '55', remark: currentRemark } }), { status: 200 });
    }
    if (url.includes('/activity_user/updateNote')) {
      const sp = new URLSearchParams(init.body);
      currentRemark = sp.get('remark') || currentRemark;
      return new Response(JSON.stringify({ errno: 0, data: { updated: true } }), { status: 200 });
    }
    return new Response(JSON.stringify({ errno: 0, data: {} }), { status: 200 });
  };
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'tok-a', zToken: 'ztok-a', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '225', branchId: '0', adminId: '2002', chamberName: '协会易内部测试', adminName: '乙', token: 'tok-b', zToken: 'ztok-b', version: '5.10.0' });

  // R04: forged beforeSnapshot cannot bypass C7/C8; without host snapshot/readReceipt it demands approval.
  let approvalAsked = false;
  const deniedForged = await runtime.http.executeWrite({
    op: 'activity_user.updateNote',
    chamber: '山东省卒中学会',
    params: { id: '55', remark: '偷改' },
    beforeSnapshot: { id: '55', remark: '伪造原值' },
    requestApproval: async () => { approvalAsked = true; return 'denied'; },
  });
  assert.equal(approvalAsked, true);
  assert.equal(deniedForged.cancelled, true);
  assert.equal(currentRemark, '原始备注');

  // R04 + C4: a readReceiptId from another association (225) CANNOT authorize autonomous write on 806.
  approvalAsked = false;
  const otherRead = await runtime.http.executeRead({ op: 'activity_user.report', chamber: '协会易内部测试', params: { id: '55' } });
  const deniedCross = await runtime.http.executeWrite({
    op: 'activity_user.updateNote',
    chamber: '山东省卒中学会',
    params: { id: '55', remark: '跨协会偷改' },
    beforeReadId: otherRead.readReceiptId,
    requestApproval: async () => { approvalAsked = true; return 'denied'; },
  });
  assert.equal(approvalAsked, true);
  assert.equal(deniedCross.cancelled, true);

  // R04: host-verified readReceiptId allows autonomous reversible write & persists real pre-change value.
  approvalAsked = false;
  const readBefore = await runtime.http.executeRead({ op: 'activity_user.report', chamber: '山东省卒中学会', params: { id: '55' } });
  const editRes = await runtime.http.executeWrite({
    op: 'activity_user.updateNote',
    chamber: '山东省卒中学会',
    params: { id: '55', remark: '修改后备注' },
    beforeReadId: readBefore.readReceiptId,
    requestApproval: async () => { approvalAsked = true; return 'allowed-once'; },
  });
  assert.equal(editRes.ok, true);
  assert.equal(editRes.autonomous, true);
  assert.equal(approvalAsked, false);
  assert.equal(currentRemark, '修改后备注');
  assert.equal(runtime.ledger.getSnapshot(editRes.snapshotId).beforeData.remark, '原始备注');

  // R04: restoreSnapshot reads live current value ("修改后备注") before restoring ("原始备注") so the restore itself has a real snapshot!
  const restoreRes = await runtime.workflows.run({
    name: 'workflow.snapshot.restore',
    params: { snapshotId: editRes.snapshotId },
    requestApproval: async () => { approvalAsked = true; return 'allowed-once'; },
  });
  assert.equal(restoreRes.ok, true);
  assert.equal(restoreRes.autonomous, true);
  assert.equal(approvalAsked, false);
  assert.equal(currentRemark, '原始备注');
  assert.equal(runtime.ledger.getSnapshot(restoreRes.snapshotId).beforeData.remark, '修改后备注');
});

test('C8: rejects op/path conflicts before network and enforces real DSH allowed-once / denied / cancelled / unavailable verdicts', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  let dispatched = 0;
  const fetcher = async () => {
    dispatched++;
    return new Response(JSON.stringify({ errno: 0, data: { done: true } }), { status: 200 });
  };
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'tok-a', zToken: 'ztok-a', version: '5.10.0' });

  // R02: read op with conflicting write path/method MUST fail before network.
  await assert.rejects(() => runtime.http.executeRead({ op: 'job.listV2', path: '/activity/delete', method: 'POST', chamber: '山东省卒中学会' }), /冲突/);
  assert.equal(dispatched, 0);

  const rareUnknown = runtime.catalog.find({ query: '/activity/online' }).items[0];
  assert.ok(rareUnknown && rareUnknown.effect === 'unknown');

  // R06: denied, cancelled, unavailable, boolean true (non-DSH) do NOT dispatch; real DSH 'allowed-once' dispatches once.
  for (const verdict of ['denied', 'cancelled', 'unavailable', false, null]) {
    const r = await runtime.http.executeWrite({
      op: rareUnknown.id,
      chamber: '山东省卒中学会',
      params: { id: '1' },
      requestApproval: async () => verdict,
    });
    assert.equal(r.ok, false);
    assert.equal(dispatched, 0);
  }

  const allowed = await runtime.http.executeWrite({
    op: rareUnknown.id,
    chamber: '山东省卒中学会',
    params: { id: '1' },
    requestApproval: async () => 'allowed-once',
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.autonomous, false);
  assert.equal(dispatched, 1);

  assert.equal(signParams({ shId: '216', page: 1, size: 100, keyword: '', memberType: 2, searchCondition: [] }, 1789881252901, 'KKFSn7jU').sign, '80716e67124acf6d9aec7710b7967194');
});
