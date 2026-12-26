import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { PassThrough } from 'node:stream';
import { createServer } from 'node:http';
import { createAuthDialogs } from '../dsh-plugin/src/auth-dialogs.mjs';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCredentialStore } from '../dsh-plugin/src/credentials.mjs';
import { createRuntime } from '../dsh-plugin/index.mjs';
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
