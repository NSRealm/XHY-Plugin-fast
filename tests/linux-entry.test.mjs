import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import https from 'node:https';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { WebSocket, WebSocketServer } from 'ws';
import { createGateway, validateConfig } from '../linux-web/gateway.mjs';
import { createLinuxProtection } from '../dsh-plugin/src/platform/linux-credentials.mjs';
import { createCredentialStore } from '../dsh-plugin/src/credentials.mjs';
import { createApiHandler } from '../dsh-plugin/src/http-api.mjs';
import { readSuperLogin, SuperLoginError } from '../dsh-plugin/src/super-login.mjs';

const linux = { skip: process.platform !== 'linux' || process.getuid?.() === 0 };
const id = '9007199254740995';
const origin = 'https://support.example.test';

// C6, C34, C36, T2: no shared profile, official accounts or public listeners.
function personal(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-entry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { id, dir, uid: process.getuid() };
}

test('C1 C9 C24 C37: one package has an explicit server command, separate from MCP', () => {
  const cli = fs.realpathSync(fileURLToPath(new URL('../linux-web/cli.mjs', import.meta.url)));
  const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(cli), '../package.json')));
  assert.equal(pkg.bin['xhy-web'], './linux-web/cli.mjs');
  assert.equal(pkg.bin['xhy-mcp'], './mcp/cli.mjs');
  assert.match(execFileSync(process.execPath, [cli, '--help'],
    { encoding: 'utf8' }), /xhy-web instance/);
  assert.ok(!pkg.scripts.postinstall && !pkg.scripts.install);
});

test('C4 C6 C27 C34 C36 T2: only the verified, lossless chamber primary key selects a personal DSH', async () => {
  const input = { username: 'fixture', mobile: '13900000001' };
  const response = chamber => new Response('{"errno":0,"data":{"token":"' + randomUUID() +
    '","userId":31,"shId":79,"chamber":' + chamber + '}}');
  const large = '{"id":' + id + ',"username":"fixture","mobile":"13900000001"}';
  assert.equal((await readSuperLogin(response(large), input, true)).superId, id);
  assert.equal((await readSuperLogin(response(large), input, false)).superId, undefined);
  assert.equal((await readSuperLogin(response('{"shId":99,"userId":11}'), input, true)).superId, undefined);
  await assert.rejects(readSuperLogin(response(large), { ...input, username: 'other' }, true), /身份/);
  await assert.rejects(readSuperLogin(response(large), { ...input, mobile: '13900000002' }, true), /身份/);
});

test('C34 C36 C37: ambiguous or unsafe instance bindings fail closed', linux, t => {
  const person = personal(t);
  const check = (...people) => validateConfig({ origin, people });
  assert.throws(() => check(person, { ...person, id: '77' }));
  assert.throws(() => check(person, { ...personal(t), uid: person.uid + 1 }));
  assert.throws(() => check({ ...person, id: Number(id) }));
  assert.throws(() => validateConfig({ origin: 'http://localhost', people: [person] }));
  assert.equal(validateConfig({ origin: 'http://localhost:8080', people: [person], allowHttp: true }).secure, false);
  fs.chmodSync(person.dir, 0o777);
  assert.throws(() => check(person));
});

test('C36: an explicit temporary HTTP entry uses a non-Secure host cookie and still requires login', linux, async t => {
  const person = personal(t);
  const gateway = createGateway({ origin: 'http://localhost:8080', people: [person], allowHttp: true }, undefined, {
    login: async () => ({ superId: id, token: randomUUID() }),
    connect: async () => ({ cookie: 'dsh-auth-fixture=' + randomUUID(), host: '127.0.0.1:1', socketPath: '/tmp/not-used' }),
  });
  t.after(gateway.stop);
  gateway.server.listen(0, '127.0.0.1');
  await once(gateway.server, 'listening');
  const port = gateway.server.address().port;
  const request = (route, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request({ hostname: '127.0.0.1', port, path: route, method: data ? 'POST' : 'GET', agent: false,
      headers: { host: 'localhost:8080', origin: 'http://localhost:8080',
        ...(data && { 'content-type': 'application/json' }) } }, res => {
      let text = '';
      res.on('data', chunk => text += chunk);
      res.on('end', () => resolve({ status: res.statusCode, text, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(data);
  });
  const page = await request('/');
  assert.equal(page.status, 200);
  const ticket = page.text.match(/\("([a-f0-9]{64})"\)/)[1];
  const login = await request('/_entry/login', { ticket, username: 'fixture', mobile: '13900000001', password: 'fixture', keep: false });
  assert.equal(login.status, 200);
  const setCookie = login.headers['set-cookie']?.[0] || '';
  assert.match(setCookie, /^xhy-web-http=/);
  assert.doesNotMatch(setCookie, /Secure/);
  assert.match(setCookie, /HttpOnly; SameSite=Strict/);
});

test('C4 C6 C29 C34 C36 T2: private handoff checks the owner and retains that operator’s password preference', linux, async t => {
  const { dir } = personal(t);
  const root = path.join(dir, 'data');
  fs.writeFileSync(path.join(dir, 'xhy-admin.key'), randomBytes(32), { mode: 0o600 });
  const credStore = createCredentialStore({ credRoot: root, webOwner: id, protectFn: createLinuxProtection(root, dir) });
  const remember = { username: 'fixture', password: randomUUID(), mobile: '13900000001' };
  credStore.saveSuperSession({ token: randomUUID(), superId: id }, { remember });
  const old = credStore.superRevision();
  const entryKey = randomUUID();
  const token = randomUUID();
  let syncs = 0;
  const server = http.createServer(createApiHandler({ linuxWeb: true, credStore, entryKey, chamberDirectory: { sync() { syncs++; } } }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const call = (key, superId) => fetch('http://127.0.0.1:' + server.address().port + '/api/xhy-admin/server-session', {
    method: 'POST', headers: { 'X-XHY-Entry': key }, body: JSON.stringify({ superId, token }),
  });
  assert.equal((await call('wrong', id)).status, 404);
  assert.equal((await call(entryKey, '8')).status, 403);
  assert.throws(() => credStore.saveSuperSession({ token }), { code: 'SUPER_OWNER_MISMATCH' });
  assert.equal(credStore.superRevision(), old);
  assert.equal(syncs, 0);
  assert.deepEqual(await (await call(entryKey, id)).json(), { ok: true });
  assert.equal(syncs, 1);
  assert.ok(credStore.loadSuperSession().token === token);
  assert.deepEqual(credStore.readSuperLogin(credStore.superLoginStatus().id), remember);
  const other = createCredentialStore({ credRoot: root, webOwner: '8', protectFn: createLinuxProtection(root, dir) });
  assert.throws(() => other.loadSuperSession(), { code: 'SUPER_OWNER_MISMATCH' });
  assert.ok(!other.superStatus().present && !other.superLoginStatus());
  assert.throws(() => other.saveSuperSession({ superId: '8', token }, { fromEntry: true }), { code: 'SUPER_OWNER_MISMATCH' });
});

// C6, C26, C34, C36, T2: exercise HTTPS, real socket upgrades and revocation over temporary local sockets.
test('C5 C6 C26 C34 C36 C37 T2: no token links, no anonymous access, old pages cannot follow a new login', linux, async t => {
  const person = personal(t);
  const { dir } = person;
  const key = path.join(dir, 'test.key'), cert = path.join(dir, 'test.crt');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=IP:127.0.0.1,DNS:support.example.test', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const ca = fs.readFileSync(cert);
  const dshCookie = 'dsh-auth-fixture=' + randomUUID();
  const started = Promise.withResolvers(), cancelled = Promise.withResolvers();
  let forwarded = 0, logins = 0, now = Date.now(), available = false;
  const dsh = http.createServer((req, res) => {
    forwarded++;
    assert.ok(req.headers.cookie === dshCookie);
    assert.equal(req.headers['x-xhy-entry'], undefined);
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.url, '/api/xhy-admin/overview');
    res.end('private');
  });
  dsh.listen(path.join(dir, 'web.sock'));
  await once(dsh, 'listening');
  const wss = new WebSocketServer({ server: dsh });
  wss.on('connection', socket => socket.send('connected'));
  t.after(() => { wss.close(); dsh.close(); });
  const gateway = createGateway({ origin, people: [person], sessionMinutes: 1 }, { key: fs.readFileSync(key), cert: ca }, {
    login: async (input, signal) => {
      logins++;
      if (input.username === 'waiting') {
        started.resolve();
        await once(signal, 'abort');
        cancelled.resolve();
        signal.throwIfAborted();
      }
      if (input.username === 'invalid') throw Error(input.password);
      if (input.username === 'verification') throw Object.assign(Error(), { code: 'VERIFICATION_REQUIRED' });
      if (input.username === 'page-error') throw new SuperLoginError('超管登录页验证组件未加载完成，请检查网络后重试或改用粘贴凭证。');
      if (input.username === 'chrome-error') throw Object.assign(Error('private-path'), { code: 'CHROME_LAUNCH_FAILED' });
      return { superId: input.username === 'known' ? id : '55', token: randomUUID() };
    },
    connect: async chosen => {
      assert.equal(chosen, person);
      if (!available) throw Error('T2');
      return { cookie: dshCookie, socketPath: path.join(dir, 'web.sock'), host: '127.0.0.1:1234' };
    },
    clock: () => now,
  });
  t.after(gateway.stop);
  gateway.server.listen(0, '127.0.0.1');
  await once(gateway.server, 'listening');
  const port = gateway.server.address().port;
  const request = async (route, cookie, body, extra, signal) => {
    const headers = { host: new URL(origin).host, origin, 'content-type': 'application/json', ...(cookie && { cookie }) };
    for (const [name, value] of Object.entries(extra || {})) {
      if (value === undefined) delete headers[name];
      else headers[name] = value;
    }
    const req = https.request({ hostname: '127.0.0.1', port, ca, path: route, signal, agent: false, method: body ? 'POST' : 'GET',
      headers });
    const response = once(req, 'response');
    req.end(body && JSON.stringify(body));
    const [res] = await response;
    let text = '';
    for await (const chunk of res) text += chunk;
    assert.ok(!text.includes(dshCookie));
    return { status: res.statusCode, text, cookie: res.headers['set-cookie']?.[0] };
  };
  const page = await request('/');
  assert.match(page.text, /超管登录/);
  assert.doesNotMatch(page.text, /<iframe|[?&]token=/);
  const fresh = async (username = 'known', keep = false) => {
    const login = await request('/');
    const ticket = login.text.match(/\("([a-f0-9]{64})"\)/)[1];
    return { username, password: randomUUID(), mobile: '13900000001', keep, ticket };
  };
  const submit = async data => request('/_entry/login', '', data);
  const signIn = async keep => {
    const data = await fresh('known', keep);
    const result = await submit(data);
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.text), { ok: true });
    assert.match(result.cookie, /Secure; HttpOnly; SameSite=Strict/);
    assert.equal(result.cookie.includes('Max-Age'), keep);
    assert.equal((await submit(data)).status, 409);
    const cookie = result.cookie.split(';')[0];
    const html = (await request('/', cookie)).text;
    return { cookie, base: '/w/' + html.match(/\("([a-f0-9]{32})"\)/)[1] + '/' };
  };
  assert.equal((await request('/api/xhy-admin/overview')).status, 401);
  assert.equal((await request('/?token=fake')).status, 403);
  assert.equal((await request('/_entry/login', '', await fresh(), { origin: 'https://other.invalid' })).status, 403);
  assert.equal(logins, 0);
  const abort = new AbortController();
  const pending = request('/_entry/login', '', await fresh('waiting'), {}, abort.signal);
  await started.promise;
  abort.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await cancelled.promise;
  const verification = await submit(await fresh('verification'));
  assert.ok(verification.status === 403 && !verification.cookie && verification.text.includes('需要人工验证'));
  const pageError = await submit(await fresh('page-error'));
  assert.ok(pageError.status === 403 && !pageError.cookie && pageError.text.includes('验证组件未加载完成'));
  const chromeError = await submit(await fresh('chrome-error'));
  assert.ok(chromeError.status === 403 && !chromeError.cookie && chromeError.text.includes('Google Chrome 启动失败') &&
    !chromeError.text.includes('private-path'));
  const invalid = await fresh('invalid');
  const failure = await submit(invalid);
  assert.ok(failure.status >= 400 && !failure.cookie && !failure.text.includes(invalid.password));
  assert.equal((await submit(await fresh('unknown'))).status, 403);
  const offline = await submit(await fresh());
  assert.ok(offline.status === 503 && !offline.cookie);
  available = true;
  const a = await signIn(false);
  const b = await signIn(true);
  const pathA = a.base + 'api/xhy-admin/overview';
  const ws = (cookie, source = origin) => new WebSocket('wss://127.0.0.1:' + port + a.base + 'api/remote.mux', {
    ca, origin: source, headers: { host: new URL(origin).host, cookie },
  });
  for (const [cookie, source] of [[''], [b.cookie], [a.cookie, 'https://other.invalid']]) {
    const socket = ws(cookie, source);
    const [err] = await once(socket, 'error');
    assert.match(err.message, /403/);
  }
  assert.equal((await request(pathA, b.cookie)).status, 401);
  assert.equal((await request(a.base + 'api/xhy-admin/server-session', a.cookie, {})).status, 401);
  assert.equal(forwarded, 0);
  assert.equal((await request(pathA, a.cookie, null, { authorization: 'external', 'x-xhy-entry': 'external' })).text, 'private');
  // C36: mobile WebViews can omit Origin on same-origin POST or mislabel Sec-Fetch-Site.
  assert.equal((await request(pathA, a.cookie, {}, { origin: undefined })).status, 200);
  assert.equal((await request(pathA, a.cookie, {}, { origin: undefined, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' })).status, 200);
  assert.equal((await request(pathA, a.cookie, {}, { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors' })).status, 200);
  assert.equal((await request(pathA, a.cookie, {}, { origin: 'null', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin' })).status, 200);
  assert.equal((await request(pathA, a.cookie, {}, { origin: 'null' })).status, 200);
  assert.equal((await request(pathA, a.cookie, {}, { origin: 'null', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'same-origin' })).status, 403);
  assert.equal((await request(pathA, a.cookie, {}, { origin: undefined, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' })).status, 403);
  const live = ws(a.cookie);
  await once(live, 'open');
  const closed = once(live, 'close');
  assert.equal((await request(a.base + '_entry/logout', a.cookie, {})).status, 204);
  await closed;
  assert.equal((await request(pathA, a.cookie)).status, 401);
  assert.equal((await request(b.base + 'api/xhy-admin/overview', b.cookie)).status, 200);
  const c = await signIn(false);
  assert.equal((await request(pathA, c.cookie)).status, 401);
  gateway.reloadPeople([person]);
  assert.equal((await request(b.base + 'api/xhy-admin/overview', b.cookie)).status, 200);
  now += 61000;
  assert.equal((await request(c.base + 'api/xhy-admin/overview', c.cookie)).status, 401);
  const expired = await request('/', c.cookie);
  assert.match(expired.cookie, /Max-Age=0/);
  assert.match(expired.text, /超管登录/);
  assert.equal((await request(b.base + 'api/xhy-admin/overview', b.cookie)).status, 200);
  const d = await signIn(false);
  gateway.reloadPeople([]);
  assert.equal((await request(b.base + 'api/xhy-admin/overview', b.cookie)).status, 401);
  assert.equal((await request(d.base + 'api/xhy-admin/overview', d.cookie)).status, 401);
  assert.equal((await submit(await fresh())).status, 403);
  assert.equal(forwarded, 9);
});
