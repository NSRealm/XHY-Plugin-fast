import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { createServer } from 'node:http';
import { EventEmitter, on } from 'node:events';
import { WebSocket } from 'ws';
import { createAuthDialogs } from '../dsh-plugin/src/auth-dialogs.mjs';
import { launchChrome } from '../dsh-plugin/src/chrome.mjs';
import { loginSuperWithPassword } from '../dsh-plugin/src/super-login.mjs';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCredentialStore } from '../dsh-plugin/src/credentials.mjs';
import { createRuntime, createXhyTools } from '../dsh-plugin/index.mjs';
import { createApiHandler } from '../dsh-plugin/src/http-api.mjs';
import { createMcpServer } from '../mcp/server.mjs';
import { localCredRoot, invalidateDpapiCache } from '../dsh-plugin/src/dpapi.mjs';
import { activateMacChrome, createMacProtection, findMacPython } from '../dsh-plugin/src/macos.mjs';

function isolated(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-platform-'));
  t.after(() => {
    invalidateDpapiCache();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

// C1, C2, C6: isolate the OS call only. Use real authenticated encryption and file I/O.
function keychain() {
  let key;
  const calls = [];
  const run = (bin, args, options) => {
    calls.push({ bin, args, stderr: options.stdio[2] });
    if (args[0] === 'find-generic-password') return key ? { status: 0, stdout: key + '\n' } : { status: 44 };
    if (args[0] === '-i') {
      const match = /^add-generic-password -s com\.xiehuiyi\.admin-tools -a session-key-v1 -w ([0-9a-f]{64})\n$/.exec(options.input);
      if (key || !match) throw Error();
      key = match[1];
      return { status: 0 };
    }
    throw Error();
  };
  return { run, calls, safe: () => key && !JSON.stringify(calls).includes(key) };
}

test('C1 C2: Windows retains its desktop directory and Mac uses Application Support', () => {
  const env = { LOCALAPPDATA: 'win-local' };
  assert.equal(localCredRoot(env, 'win32', 'home'), path.join('win-local', 'XiehuiyiAdminTools'));
  assert.equal(localCredRoot({}, 'win32', 'home'), path.join('home', 'AppData', 'Local', 'XiehuiyiAdminTools'));
  assert.equal(localCredRoot(env, 'darwin', 'home'), path.join('home', 'Library', 'Application Support', 'XiehuiyiAdminTools'));
});

async function roundTrip(root, protect) {
  const open = () => createCredentialStore({ credRoot: root, protectFn: protect() });
  const store = open();
  const target = { shId: '1001', adminId: '7', branchId: '8' };
  const applicant = { shId: '1001', userId: '81' };
  const directory = { schema: 1, entries: [{ shId: '1001', chamberName: '测试协会' }] };
  store.saveSuperSession({ token: 'Bearer fixture-super' });
  store.saveChamberDirectory(directory, store.loadSuperSession());
  store.saveDefaultMobile('13900000001');
  store.saveChamberMobile('1002', '13900000002');
  store.saveAdminSession({ ...target, token: 'fixture-admin', loginMobile: '13900000003' }, await store.prepareAdminSave(target));
  store.saveMmsSession({ ...applicant, token: 'fixture-mms' });
  const files = fs.readdirSync(root, { recursive: true }).filter(f => f.endsWith('.dpapi'));
  assert.equal(files.length, 6);
  const snapshot = files.map(f => fs.readFileSync(path.join(root, f), 'utf8'));
  for (const cipher of snapshot) assert.doesNotMatch(cipher, /fixture-|1390000000|测试协会/);
  invalidateDpapiCache();
  const resumed = open();
  assert.equal(resumed.loadSuperSession().token, 'fixture-super');
  assert.deepEqual(resumed.loadChamberDirectory(), directory);
  assert.equal(resumed.loadDefaultMobile(), '13900000001');
  assert.equal(resumed.resolveMobileForChamber({ shId: '1002' }).mobile, '13900000002');
  assert.equal(resumed.resolveAdminSession(target).session.token, 'fixture-admin');
  assert.equal(resumed.resolveMmsSession(applicant).session.token, 'fixture-mms');
  assert.deepEqual(files.map(f => fs.readFileSync(path.join(root, f), 'utf8')), snapshot);
  if (process.platform === 'darwin') {
    for (const file of files) {
      assert.equal(fs.statSync(path.join(root, file)).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(path.join(root, file))).mode & 0o777, 0o700);
    }
  }
}

test('C1 C2 C6 C21: Mac credentials and directory reopen across independent providers', async t => {
  const root = isolated(t);
  const chain = keychain();
  await roundTrip(root, () => createMacProtection(root, chain.run));
  assert.ok(chain.safe());
  assert.deepEqual(chain.calls.map(c => c.args[0]), ['find-generic-password', '-i', 'find-generic-password', 'find-generic-password']);
  assert.ok(chain.calls.every(c => c.bin === '/usr/bin/security' && c.stderr === 'ignore'));
  const locked = createCredentialStore({ credRoot: root, protectFn: createMacProtection(root, () => ({ status: 1 })) });
  assert.throws(() => locked.loadSuperSession(), { code: 'KEYCHAIN_UNAVAILABLE' });
  assert.throws(() => locked.listAdmin(), { code: 'KEYCHAIN_UNAVAILABLE' });
});

test('C2 C6: Mac encryption rejects modified files, wrong keys and missing or denied Keychain without an overwrite', t => {
  const root = isolated(t);
  const chain = keychain();
  const protect = createMacProtection(root, chain.run);
  const input = Buffer.from('fixture-secret').toString('base64');
  const cipher = protect('protect', input);
  assert.notEqual(cipher, protect('protect', input));
  assert.equal(protect('unprotect', cipher), input);
  assert.throws(() => protect('unprotect', cipher.slice(0, -5) + '!!!!!'), /无法解密/);
  const changed = cipher.slice(0, 30) + (cipher[30] === 'A' ? 'B' : 'A') + cipher.slice(31);
  assert.throws(() => protect('unprotect', changed), /无法解密/);
  assert.throws(() => protect('unprotect', input), /格式/);
  assert.throws(() => createMacProtection(root, () => ({ status: 0, stdout: '0'.repeat(64) }))('unprotect', cipher), /无法解密/);
  const file = path.join(root, 'super-session.dpapi');
  fs.writeFileSync(file, cipher);
  for (const status of [44, 1, 0]) {
    const calls = [];
    const other = createMacProtection(root, (_, args) => { calls.push(args[0]); return { status, stdout: 'fixture-secret' }; });
    const store = createCredentialStore({ credRoot: root, protectFn: other });
    assert.throws(() => store.saveSuperSession({ token: 'fixture-replacement' }), { code: 'KEYCHAIN_UNAVAILABLE' });
    assert.ok(calls.length && calls.every(c => c === 'find-generic-password'));
    assert.equal(fs.readFileSync(file, 'utf8'), cipher);
  }
});

test('C1 C4 C19 C23: Mac activates only the identified Chrome process and locates Homebrew Python', async () => {
  const calls = [];
  const run = async (bin, args) => calls.push({ bin, args });
  await activateMacChrome(-1, run);
  await activateMacChrome(456, run);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.at(-1), '456');
  assert.match(calls[0].args.at(-3), /com\.google\.Chrome/);
  assert.equal(findMacPython(cmd => ({ status: cmd === '/opt/homebrew/bin/python3' ? 0 : 1 })), '/opt/homebrew/bin/python3');
  assert.throws(() => findMacPython(() => ({ status: null })), /Python 3/);
});

test('C1 C2 C6: Windows real DPAPI, ACL and shared locks use isolated records', { skip: process.platform !== 'win32' }, async t => {
  await roundTrip(isolated(t), () => undefined);
});

test('C1 C2 C6 C21: Mac workbench prompt and automatic directory sync share the default provider with MCP', async t => {
  const root = isolated(t);
  const location = { credRoot: path.join(root, 'credentials'), stateDir: path.join(root, 'state') };
  const chain = keychain();
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const spawn = t.mock.method(childProcess, 'spawnSync', (bin, args, options) => {
    if (bin === '/usr/bin/security') return chain.run(bin, args, options);
    throw Error('unexpected platform helper');
  });
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  syncBuiltinESMExports();
  try {
    const runtime = createRuntime({ ...location,
      promptSuper: async () => ({ token: 'Bearer fixture-super' }),
      promptMobile: async () => { throw Object.assign(new Error('cancel'), { code: 'USER_CANCELLED' }); },
      fetcher: async () =>
      Response.json({ errno: 0, data: { total: 1, list: [{ id: 101, name: '测试协会' }] } }) });
    const api = createApiHandler(runtime);
    const response = { setHeader() {}, end(body) { this.body = body; } };
    await api({ method: 'POST', url: '/auth/prompt-super' }, response);
    assert.equal(response.statusCode, 200);
    assert.doesNotMatch(response.body, /fixture-super/);
    assert.equal(await runtime.chamberDirectory.sync(), true);
    await assert.rejects(runtime.authService.loginAdmin({ chamber: '测试协会', shId: '101' }), { code: 'USER_CANCELLED' });
    await assert.rejects(runtime.authService.loginMms({ shId: '101' }), { code: 'USER_CANCELLED' });
    const { runtime: mcp } = createMcpServer(location);
    assert.equal(mcp.credStore.loadSuperSession().token, 'fixture-super');
    assert.equal(mcp.credStore.listWorkbenchAdmin().items[0].chamberName, '测试协会');
    assert.ok(chain.safe());
  } finally {
    Object.defineProperty(process, 'platform', platform);
    spawn.mock.restore();
    syncBuiltinESMExports();
  }
});

test('C1 C2 C6: native Mac Keychain and Chrome activation in isolation', { skip: process.platform !== 'darwin' }, async t => {
  const root = isolated(t);
  const service = 'com.xiehuiyi.test.' + randomUUID();
  const run = (bin, args, options) => spawnSync(bin, args.map(v => v === 'com.xiehuiyi.admin-tools' ? service : v),
    { ...options, input: options.input?.replace('com.xiehuiyi.admin-tools', service) });
  t.after(() => spawnSync('/usr/bin/security', ['delete-generic-password', '-s', service, '-a', 'session-key-v1'], { stdio: 'ignore' }));
  await activateMacChrome(process.pid);
  await roundTrip(root, () => createMacProtection(root, run));
});

test('C1 C2 C4 C6: Harness accepts only a single private answer from the selected window', { timeout: 12000 }, async t => {
  const root = isolated(t);
  const dialogs = createAuthDialogs();
  const runtime = createRuntime({
    credRoot: root, stateDir: path.join(root, 'state'), protectFn: createMacProtection(root, keychain().run),
    promptSuper: dialogs.promptSuper, promptMobile: dialogs.promptMobile,
    fetcher: async () => Response.json({ errno: 0, data: { total: 0, list: [] } }),
  });
  const server = createServer(createApiHandler({ ...runtime, dialogs }));
  t.after(() => { dialogs.dispose(); server.closeAllConnections(); server.close(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/xhy-admin/auth/';
  const stream = (await fetch(base + 'dialogs')).body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  async function next() {
    while (!buffer.includes('\n\n')) {
      const { value, done } = await stream.read();
      assert.equal(done, false);
      buffer += value;
    }
    const i = buffer.indexOf('\n\n');
    const data = JSON.parse(buffer.slice(6, i));
    buffer = buffer.slice(i + 2);
    return data;
  }
  const { windowId } = await next();
  const post = (path, body, owner = windowId) => fetch(base + path, {
    method: 'POST', headers: { 'X-XHY-Window': owner, 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const update = post('prompt-super', {});
  const { id, kind } = await next();
  assert.equal(kind, 'super');
  const answer = { id, action: 'submit', value: 'Bearer fixture-only' };
  assert.equal((await post('dialogs', answer, randomUUID())).status, 400);
  assert.doesNotMatch(await (await post('dialogs', '{"fixture-only": bad}')).text(), /fixture-only/);
  assert.equal((await post('dialogs', { ...answer, value: ' ' })).status, 400);
  assert.deepEqual(await (await post('dialogs', answer)).json(), { ok: true });
  assert.deepEqual(await next(), { closed: id });
  assert.equal((await post('dialogs', answer)).status, 400);
  const result = await update;
  assert.equal(result.status, 200);
  assert.doesNotMatch(await result.text(), /fixture-only/);
  assert.equal(runtime.credStore.loadSuperSession().token, 'fixture-only');
  const mobile = dialogs.promptMobile('测试协会', { shId: '123', defaultMobileHint: '139****0022' });
  const question = await next();
  assert.equal(question.defaultMobileHint, '139****0022');
  assert.equal(question.shId, '123');
  assert.equal((await post('dialogs', { id: question.id, action: 'default' })).status, 200);
  assert.deepEqual(await mobile, { useDefault: true });
  await next();
  const cancel = post('login-admin', { chamber: '测试协会', shId: '123' });
  const request = await next();
  assert.equal(request.kind, 'mobile');
  assert.equal((await post('dialogs', { id: request.id, action: 'default' })).status, 400);
  await post('dialogs', { id: request.id, action: 'cancel' });
  assert.equal((await (await cancel).json()).code, 'USER_CANCELLED');
  await next();
  const aborted = assert.rejects(runtime.authService.updateSuperSession(), { code: 'USER_CANCELLED' });
  await next();
  await stream.cancel();
  await aborted;
  assert.equal(runtime.credStore.loadSuperSession().token, 'fixture-only');
});

test('C1 C4 C6 C26: Web dialogs follow the consumed message across tabs, queues and disconnects', { timeout: 10000 }, async t => {
  const root = isolated(t);
  const hooks = {};
  const dialogs = createAuthDialogs({ on: (name, handle) => { hooks[name] = handle; } });
  const runtime = createRuntime({
    credRoot: root, stateDir: path.join(root, 'state'), protectFn: createMacProtection(root, keychain().run),
    promptSuper: dialogs.promptSuper, promptMobile: dialogs.promptMobile,
    fetcher: async () => { throw Error('offline'); },
    launchBrowser: async () => { throw Error('unexpected login'); },
  });
  const auth = createXhyTools({ ...runtime, dialogWindowFor: dialogs.windowFor }).find(tool => tool.name === 'xhy_auth');
  const server = createServer();
  const route = '/api/xhy-admin/auth/dialogs';
  const unregister = dialogs.registerSocket({
    registerUpgrade({ path, auth, handler }) {
      assert.equal(auth, 'required');
      assert.equal(path, route);
      server.on('upgrade', handler);
      return () => server.off('upgrade', handler);
    },
  });
  t.after(() => { dialogs.dispose(); unregister(); server.close(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  async function openTab() {
    const socket = new WebSocket('ws://127.0.0.1:' + server.address().port + route);
    const messages = on(socket, 'message');
    const next = async () => JSON.parse((await messages.next()).value[0].toString());
    const { windowId } = await next();
    return { windowId, next, close: () => socket.close(),
      answer: (id, action, value) => socket.send(JSON.stringify({ id, action, value })) };
  }
  const [a, b] = await Promise.all([openTab(), openTab()]);
  assert.notEqual(a.windowId, b.windowId);
  const agent = { id: randomUUID(), session: {} };
  const event = (type, data) => hooks['session/event'](agent.session, { type, data });
  async function enqueue(tab, kind = 'user') {
    const message = { id: randomUUID(), source: { kind, rpcId: randomUUID() } };
    const request = { method: 'POST', url: '/api/session/prompt', headers: { 'x-xhy-window': tab.windowId } };
    await hooks['connection/request'](request, {}, async () => {
      await Promise.resolve();
      hooks['agent/inbox/inserted']({ agent, message });
    });
    return message;
  }
  const [first, queued] = await Promise.all([enqueue(a), enqueue(b)]);
  event('turn/start');
  event('user/message', first);
  event('user/message', { source: { kind: 'runtime-context' } });
  const prompt = { action: 'prompt_super' };
  const cancelled = { code: 'USER_CANCELLED' };
  const chat = assert.rejects(auth.execute(prompt, { agent }), cancelled);
  const workbench = dialogs.promptMobile('乙协会', { shId: '102', defaultMobileHint: '139****0022' }, b);
  const [question, other] = await Promise.all([a.next(), b.next()]);
  assert.equal(question.kind, 'super');
  assert.equal(other.kind, 'mobile');
  assert.throws(() => dialogs.reply(b.windowId, { id: question.id, action: 'cancel' }), /已结束/);
  assert.throws(() => dialogs.reply(a.windowId, { id: question.id, action: 'cancel' }), /已结束/);
  b.answer(other.id, 'default');
  assert.deepEqual(await workbench, { useDefault: true });
  assert.deepEqual(await b.next(), { closed: other.id });
  a.answer(question.id, 'cancel');
  await chat;
  assert.deepEqual(await a.next(), { closed: question.id });
  event('turn/end');
  event('turn/start');
  event('user/message', queued);
  const login = assert.rejects(auth.execute({ action: 'login_admin', chamber: '甲协会', shId: '101' }, { agent }), cancelled);
  const phone = await b.next();
  assert.equal(phone.kind, 'mobile');
  assert.equal(phone.chamber, '甲协会');
  b.answer(phone.id, 'submit', '13900000001');
  assert.deepEqual(await b.next(), { closed: phone.id });
  assert.equal((await b.next()).kind, 'super');
  b.close();
  await login;
  await assert.rejects(auth.execute(prompt, { agent }), /发起操作的 Harness 页面/);
  event('turn/end');
  const retry = await enqueue(a, 'retry');
  event('turn/start');
  event('user/message', retry);
  const controller = new AbortController();
  const pending = assert.rejects(auth.execute(prompt, { agent, signal: controller.signal }), cancelled);
  const last = await a.next();
  assert.equal(last.kind, 'super');
  controller.abort();
  await pending;
  assert.deepEqual(await a.next(), { closed: last.id });
});

test('C2 C4 C5 C6 C21 C23 C26 C27 C28 C29: super login saves only a matching successful token and keeps secrets out of Harness', { timeout: 30000 }, async t => {
  const root = isolated(t);
  const chrome = await launchChrome({ headless: true });
  const dialogs = createAuthDialogs();
  t.after(async () => { dialogs.dispose(); await chrome.close(); });
  const response = new EventEmitter();
  response.writeHead = () => {};
  response.write = line => response.emit('dialog', line);
  response.end = () => response.emit('close');
  const events = on(response, 'dialog');
  async function next() {
    const [line] = (await events.next()).value;
    assert.doesNotMatch(line, /fixture-|13900000001/);
    return JSON.parse(line.slice(6));
  }
  void dialogs.connect(response);
  const { windowId } = await next();
  const form = { username: 'fixture-user', mobile: '13900000001', password: ' fixture-pw & + ' };
  const identity = { username: form.username, mobile: form.mobile };
  const token = 'fixture-super-new';
  const records = [];
  const opened = [];
  const verifying = Promise.withResolvers();
  const closed = Promise.withResolvers();
  let result;
  const sliderCalls = [];
  const runtime = createRuntime({
    credRoot: root, stateDir: path.join(root, 'state'), protectFn: createMacProtection(root, keychain().run),
    promptSuper: dialogs.promptSuper, onSuperUpdated: dialogs.superUpdated,
    fetcher: async () => Response.json({ errno: 0, data: { total: 1, list: [{ id: 123, name: '测试协会' }] } }),
    sliderAttempt: async (page, options) => {
      sliderCalls.push({ page, options });
      throw new Error('fixture slider failure');
    },
    launchBrowser: async options => {
      opened.push(options);
      const context = await chrome.newContext();
      await context.route('**/*', async route => {
        const req = route.request();
        if (req.url().split('#')[0] === 'https://www.shanghuiyi.com/super/') {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
            <input placeholder="请输入用户名"><input placeholder="请输入手机号"><input type="password">
            <div hidden><input placeholder="请输入用户名"><button>登录</button></div>
            <button id="login">登录</button><script>
              window.TencentCaptcha = function() {}
              document.querySelector('#login').onclick = () => {
                const [user, phone, secret] = document.querySelectorAll('input')
                fetch('/superAdmin/chamber/login', { method: 'POST', body: new URLSearchParams({
                  shId: '0', username: user.value, mobile: phone.value, password: secret.value
                }) })
              }
            </script>` });
        }
        if (req.url() !== 'https://www.shanghuiyi.com/superAdmin/chamber/login') return route.abort();
        records.push(Object.fromEntries(new URLSearchParams(req.postData())));
        if (!result) { verifying.resolve(); return; }
        await route.fulfill({ json: result });
      });
      return { newContext: async () => context, close: async () => {
        await context.close();
        if (!result) closed.resolve();
      } };
    },
  });
  runtime.credStore.saveSuperSession({ token: 'fixture-previous' });
  const auth = createXhyTools({ ...runtime, dialogWindowFor: dialogs.windowFor }).find(tool => tool.name === 'xhy_auth');
  assert.doesNotMatch(JSON.stringify(auth.parameters), /password|username|ticket|randStr/);
  const start = () => auth.execute({ action: 'prompt_super' }, {});
  const update = start();
  const { id } = await next();
  const submit = (value = form) => dialogs.reply(windowId, { id, action: 'login', value });
  submit({ ...form, mobile: '' });
  assert.match((await next()).loginError, /手机号/);
  assert.equal(opened.length, 0);
  result = { errno: -1, errmsg: 'fixture-sensitive-message', data: { token } };
  submit();
  submit();
  assert.match((await next()).loginError, /登录未通过/);
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0], { channel: 'chrome', headless: false });
  assert.equal(sliderCalls.length, 1);
  assert.equal(sliderCalls[0].options.confirmedStatus, 'confirmed');
  assert.equal(typeof sliderCalls[0].options.isConfirmed, 'function');
  assert.equal(typeof sliderCalls[0].options.waitForConfirmed, 'function');
  assert.deepEqual(records, [{ shId: '0', ...form }]);
  result = { errno: 0, data: { token, chamber: { ...identity, username: 'fixture-other' } } };
  submit();
  assert.match((await next()).loginError, /不一致/);
  result = { errno: 0, data: { chamber: identity } };
  submit();
  assert.match((await next()).loginError, /没有有效/);
  assert.equal(runtime.credStore.loadSuperSession().token, 'fixture-previous');
  result = { errno: 0, data: { token, chamber: identity } };
  submit();
  assert.deepEqual(await next(), { closed: id });
  assert.deepEqual(await next(), { superUpdated: true });
  assert.doesNotMatch(JSON.stringify(await update), /fixture-|13900000001/);
  assert.equal(runtime.credStore.loadSuperSession().token, token);
  assert.equal(await runtime.chamberDirectory.sync(), true);
  assert.equal(runtime.credStore.listWorkbenchAdmin().items[0].chamberName, '测试协会');
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'super-session.dpapi'), 'utf8'), /fixture-|13900000001/);
  result = null;
  const cancelled = assert.rejects(start(), { code: 'USER_CANCELLED' });
  const waiting = await next();
  dialogs.reply(windowId, { id: waiting.id, action: 'login', value: form });
  await verifying.promise;
  dialogs.reply(windowId, { id: waiting.id, action: 'cancel' });
  await Promise.all([cancelled, closed.promise]);
  assert.deepEqual(await next(), { closed: waiting.id });
  assert.equal(runtime.credStore.loadSuperSession().token, token);
  assert.equal(sliderCalls.length, 5);

  // C6, C26, C29: explicit opt-in, no persistence on failure, no password in a dialog or tool response.
  const passwordFile = path.join(root, 'super-login.dpapi');
  assert.equal(fs.existsSync(passwordFile), false);
  const remembered = start();
  const question = await next();
  const login = (id, value) => dialogs.reply(windowId, { id, action: 'login', value: { ...value, remember: true } });
  result = { errno: -1, errmsg: '找不到管理员信息,仔细检查账号密码手机号' };
  login(question.id, form);
  assert.match((await next()).loginError, /账号、手机号或密码有误/);
  assert.equal(fs.existsSync(passwordFile), false);
  result = { errno: 0, data: { token, chamber: identity } };
  login(question.id, form);
  assert.deepEqual(await next(), { closed: question.id });
  assert.deepEqual(await next(), { superUpdated: true });
  assert.doesNotMatch(JSON.stringify(await remembered), /fixture-|13900000001/);
  await runtime.chamberDirectory.sync();
  const cipher = fs.readFileSync(passwordFile, 'utf8');
  assert.doesNotMatch(cipher, /fixture-|13900000001/);
  const store = runtime.credStore;
  const account = store.superLoginStatus();
  assert.equal(account.enabled, true);
  assert.equal(account.mobileHint, '139****0001');
  assert.doesNotMatch(JSON.stringify([account, store.superStatus()]), /fixture-|13900000001/);
  const before = opened.length;
  await runtime.authService.ensureSuperSession({ windowId });
  assert.equal(opened.length, before);
  store.expireSuperSession(store.loadSuperSession());
  result = { errno: 0, data: { token: 'fixture-renewed', chamber: identity } };
  const [first, second] = await Promise.all([
    runtime.authService.ensureSuperSession({ windowId }),
    runtime.authService.ensureSuperSession({ windowId: randomUUID() }),
  ]);
  assert.equal(first.token, 'fixture-renewed');
  assert.equal(second.token, first.token);
  assert.equal(opened.length, before + 1);
  assert.deepEqual(records.at(-1), { shId: '0', ...form });
  assert.deepEqual(await next(), { superUpdated: true });
  await runtime.chamberDirectory.sync();
  store.expireSuperSession(first);
  result = { errno: -1, errmsg: 'fixture-temporary' };
  await assert.rejects(runtime.authService.ensureSuperSession({ windowId }), /登录未通过/);
  assert.deepEqual(store.superLoginStatus(), account);
  assert.equal(fs.readFileSync(passwordFile, 'utf8'), cipher);
  result = { errno: -1, errmsg: '找不到管理员信息,仔细检查账号密码手机号' };
  const correcting = runtime.authService.ensureSuperSession({ windowId });
  const correction = await next();
  assert.equal(correction.rejected, true);
  assert.equal(correction.mobileHint, account.mobileHint);
  assert.equal(store.superLoginStatus().enabled, false);
  result = { errno: 0, data: { token: 'fixture-corrected', chamber: identity } };
  login(correction.id, { username: '', mobile: '', password: 'fixture-new-password' });
  assert.deepEqual(await next(), { closed: correction.id });
  assert.deepEqual(await next(), { superUpdated: true });
  assert.equal((await correcting).token, 'fixture-corrected');
  await runtime.chamberDirectory.sync();
  const updated = store.superLoginStatus();
  assert.equal(updated.enabled, true);
  assert.equal(store.readSuperLogin(updated.id).password, 'fixture-new-password');
  assert.equal(records.at(-1).username, form.username);
  assert.throws(() => store.changeSuperLogin(account.id, 'forget'), { code: 'SUPER_CHANGED' });
  assert.equal(runtime.authService.changeSuperLogin(updated.id, 'disable').enabled, false);
  assert.equal(runtime.authService.changeSuperLogin(updated.id, 'enable').enabled, true);
  runtime.authService.changeSuperLogin(updated.id, 'forget');
  assert.equal(fs.existsSync(passwordFile), false);
  assert.equal(store.superLoginStatus(), null);
  assert.equal(store.loadSuperSession().token, 'fixture-corrected');
});

test('C5 C6 C23 C27 C29 C31: Chrome stays minimized until manual verification and resumes the same login', { timeout: 30000 }, async t => {
  const chrome = await launchChrome({ headless: true });
  t.after(() => chrome.close());
  const form = { username: 'fixture-user', mobile: '13900000001', password: 'fixture-pw' };
  for (const mode of ['direct', 'manual', 'renew', 'cancel']) {
    const context = await chrome.newContext({ viewport: null });
    const abort = new AbortController();
    const submitted = Promise.withResolvers();
    const respond = Promise.withResolvers();
    let loads = 0, posts = 0, closes = 0;
    const focusRequests = [];
    await context.route('**/*', async route => {
      if (route.request().url() === 'https://www.shanghuiyi.com/super/') {
        loads++;
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
          <input placeholder="请输入用户名"><input placeholder="请输入手机号"><input type="password">
          <button id="submit">登录</button><iframe title="人工验证" hidden></iframe><button id="confirm" hidden>完成验证</button>
          <script>
            window.TencentCaptcha = function() {}
            function send() {
              const [user, phone, secret] = document.querySelectorAll('input');
              fetch('/superAdmin/chamber/login', { method:'POST', body:new URLSearchParams({
                shId: '0', username: user.value, mobile: phone.value, password: secret.value
              }) });
            }
            document.querySelector('#submit').onclick = () => {
              document.body.setAttribute('data-waiting', '');
              if ('${mode}' === 'direct') send();
            };
            document.querySelector('#confirm').onclick = send;
          </script>` });
      }
      if (route.request().url() !== 'https://www.shanghuiyi.com/superAdmin/chamber/login') return route.abort();
      posts++;
      submitted.resolve();
      await respond.promise;
      await route.fulfill({ json: { errno: 0, data: { token: 'fixture-token', chamber: { username: form.username, mobile: form.mobile } } } });
    });
    const pending = loginSuperWithPassword(form, {
      signal: abort.signal,
      autoSlider: mode !== 'renew',
      sliderAttempt: async (_page, options) => {
        focusRequests.push(options.focusWindow);
        return { status: 'unsupported' };
      },
      launchBrowser: async () => ({
        newContext: async () => context,
        close: async () => { closes++; await context.close(); },
      }),
    });
    const page = await context.waitForEvent('page', { timeout: 5000 });
    const cdp = await context.newCDPSession(page);
    const windowInfo = () => cdp.send('Browser.getWindowForTarget');
    await page.locator('[data-waiting]').waitFor({ timeout: 5000 });
    const initial = await windowInfo();
    assert.equal(initial.bounds.windowState, 'minimized');
    if (mode === 'cancel') {
      const cancelled = assert.rejects(pending, error => !/fixture-|13900000001/.test(error.message));
      abort.abort();
      await cancelled;
      assert.equal(posts, 0);
    } else {
      if (mode === 'direct') {
        await submitted.promise;
        await page.evaluate(() => { document.querySelector('iframe').hidden = false; });
        await page.waitForTimeout(150);
        assert.equal((await windowInfo()).bounds.windowState, 'minimized');
      } else {
        await page.evaluate(() => document.querySelectorAll('[hidden]').forEach(el => { el.hidden = false; }));
        for (let i = 0; i < 60 && (await windowInfo()).bounds.windowState === 'minimized'; i++) await page.waitForTimeout(50);
        const shown = await windowInfo();
        assert.equal(shown.windowId, initial.windowId);
        assert.equal(shown.bounds.windowState, 'normal');
        assert.equal(context.pages().length, 1);
        await page.getByRole('button', { name: '完成验证' }).click();
        await submitted.promise;
      }
      respond.resolve();
      assert.equal((await pending).token, 'fixture-token');
      assert.equal(posts, 1);
    }
    assert.equal(loads, 1);
    assert.equal(closes, 1);
    assert.equal(page.isClosed(), true);
    if (mode !== 'cancel') assert.deepEqual(focusRequests, mode === 'renew' ? [] : [false]);
  }
});

test('C2 C4 C6 C24 C29: remembered login survives restart and cannot outlive a token switch', async t => {
  for (const native of process.platform === 'win32' ? [true, false] : [false]) {
    const root = isolated(t);
    const chain = keychain();
    const open = () => createCredentialStore({ credRoot: root, protectFn: native ? undefined : createMacProtection(root, chain.run) });
    const remember = { username: 'fixture-user', mobile: '13900000001', password: 'fixture-private' };
    open().saveSuperSession({ token: 'fixture-before' }, { remember });
    invalidateDpapiCache();
    const store = open();
    const { id } = store.superLoginStatus();
    assert.deepEqual(store.readSuperLogin(id), remember);
    assert.doesNotMatch(JSON.stringify(store.loadSuperSession()), /fixture-user|fixture-private|13900000001/);
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'super-login.dpapi'), 'utf8'), /fixture-|13900000001/);
    const session = store.loadSuperSession();
    store.expireSuperSession(session);
    const mcp = createRuntime({ credRoot: root, stateDir: path.join(root, 'state'), protectFn: native ? undefined : createMacProtection(root, chain.run) });
    await assert.rejects(mcp.authService.ensureSuperSession(), { code: 'SUPER_EXPIRED' });
    store.saveSuperSession({ token: 'fixture-paste' });
    assert.equal(store.superLoginStatus(), null);
    assert.equal(fs.existsSync(path.join(root, 'super-login.dpapi')), false);
    assert.throws(() => store.saveSuperSession({ token: 'fixture-late' }, { renewId: id }), { code: 'SUPER_CHANGED' });
    assert.equal(store.loadSuperSession().token, 'fixture-paste');
  }
});

test('C2 C6 C24: independent MCP uses only the selected credential until the connection ends', async t => {
  const root = isolated(t);
  const location = { credRoot: path.join(root, 'cred'), stateDir: path.join(root, 'state') };
  const file = path.join(location.credRoot, 'super-session.dpapi');
  const disk = createCredentialStore({ ...location, protectFn: createMacProtection(root, keychain().run) });
  disk.saveSuperSession({ token: 'fixture-persistent' });
  const before = fs.readFileSync(file);
  const server = createMcpServer({ ...location, superToken: 'Bearer fixture-connection' });
  const auth = server.tools.find(tool => tool.name === 'xhy_auth');
  assert.doesNotMatch(JSON.stringify(auth), /prompt_super|fixture-connection/);
  assert.deepEqual((await auth.execute({ action: 'status', kind: 'super' })).super,
    { present: true, temporary: true, expired: false });
  const store = server.runtime.credStore;
  const session = await server.runtime.authService.ensureSuperSession();
  assert.equal(session.token, 'fixture-connection');
  assert.equal(store.expireSuperSession(session), true);
  await assert.rejects(server.runtime.authService.ensureSuperSession(), { code: 'SUPER_EXPIRED' });
  await assert.rejects(server.runtime.authService.loginMms({ shId: '123' }), { code: 'MOBILE_REQUIRED' });
  const call = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'xhy_auth', arguments: { action: 'prompt_super' } } });
  assert.equal(call.result.isError, true);
  assert.doesNotMatch(JSON.stringify(call), /fixture-/);
  assert.throws(() => store.saveSuperSession(session));
  const next = createMcpServer({ ...location, superToken: 'fixture-reconnected' });
  const transport = next.attachStreams({ input: new PassThrough(), output: new PassThrough() });
  assert.equal(next.runtime.credStore.loadSuperSession().token, 'fixture-reconnected');
  transport.close();
  await transport.closed;
  assert.throws(() => next.runtime.credStore.loadSuperSession(), { code: 'SUPER_EXPIRED' });
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(disk.loadSuperSession().token, 'fixture-persistent');
});
