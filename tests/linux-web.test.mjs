import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { on } from 'node:events';
import { WebSocket } from 'ws';
import { createAuthDialogs } from '../dsh-plugin/src/auth-dialogs.mjs';
import { createLoginScope } from '../dsh-plugin/src/platform/linux-web.mjs';
import { createApiHandler, createRuntime, createXhyTools } from '../dsh-plugin/index.mjs';
import { createCredentialStore } from '../dsh-plugin/src/credentials.mjs';
import { createHttpExecutor } from '../dsh-plugin/src/client-http.mjs';
import { localCredRoot } from '../dsh-plugin/src/dpapi.mjs';
import { hostMode } from '../dsh-plugin/src/platform/index.mjs';
import { createLinuxProtection, credentialKeyAllowed } from '../dsh-plugin/src/platform/linux-credentials.mjs';
import { launchChrome } from '../dsh-plugin/src/chrome.mjs';

// T2, C6, C34: use separate personal data roots, synthetic identities and offline pages.
const identity = { shId: '123', branchId: '0', adminId: '8', chamberName: '测试协会' };
const account = { username: 'fixture-person', mobile: '13900000001', password: 'fixture-password' };

function isolated(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-linux-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'data');
  const key = path.join(directory, 'xhy-admin.key');
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  const config = () => ({ credRoot: root, stateDir: path.join(root, 'state'), protectFn: createLinuxProtection(root, directory) });
  return { config, key, root, open: () => createCredentialStore(config()) };
}

test('C1 C2 C24 C33: the service host and entry select the mode and data directory', () => {
  assert.equal(hostMode('dsh', 'linux'), 'linux-web');
  for (const platform of ['win32', 'darwin', 'linux']) assert.notEqual(hostMode('mcp', platform), 'linux-web');
  for (const platform of ['win32', 'darwin']) assert.equal(hostMode('dsh', platform), 'desktop');
  const base = os.tmpdir();
  assert.equal(localCredRoot({ XDG_DATA_HOME: base }, 'linux'), path.join(base, 'XiehuiyiAdminTools'));
  assert.equal(localCredRoot({ XDG_DATA_HOME: 'relative' }, 'linux', base), path.join(base, '.local/share/XiehuiyiAdminTools'));
});

test('C6 C34: Linux accepts systemd unit credentials and rejects exposed keys', () => {
  const file = (uid, mode, size = 32) => ({ isFile: () => true, size, uid, mode });
  const dir = (uid, mode) => ({ isDirectory: () => true, uid, mode });
  const systemd = '/run/credentials/dsh-web.service';
  assert.equal(credentialKeyAllowed(file(0, 0o100440), systemd, 1000, dir(0, 0o40550)), true);
  assert.equal(credentialKeyAllowed(file(1000, 0o100600), '/tmp', 1000, dir(1000, 0o40700)), true);
  assert.equal(credentialKeyAllowed(file(1000, 0o100644), '/tmp', 1000, dir(1000, 0o40700)), false);
  assert.equal(credentialKeyAllowed(file(0, 0o100440), '/etc/secret', 1000, dir(0, 0o40550)), false);
  assert.equal(credentialKeyAllowed(file(0, 0o100444), systemd, 1000, dir(0, 0o40550)), false);
  assert.equal(credentialKeyAllowed(file(0, 0o100460), systemd, 1000, dir(0, 0o40550)), false);
  assert.equal(credentialKeyAllowed(file(0, 0o100440), systemd, 1000, dir(0, 0o40552)), false);
  assert.equal(credentialKeyAllowed(file(0, 0o100440, 31), systemd, 1000, dir(0, 0o40550)), false);
});

test('C2 C4 C6 C29 C34: Linux encrypted storage survives restart, rejects exchanged files and wrong or missing keys', async t => {
  const { open, key, root } = isolated(t);
  const store = open();
  store.saveSuperSession({ token: 'fixture-super' }, { remember: account });
  store.saveChamberDirectory({ schema: 1, entries: [identity] }, store.loadSuperSession());
  store.saveDefaultMobile(account.mobile);
  store.saveAdminSession({ ...identity, token: 'fixture-admin', loginMobile: account.mobile }, await store.prepareAdminSave(identity));
  const next = open();
  assert.deepEqual(next.readSuperLogin(next.superLoginStatus().id), account);
  assert.equal(next.resolveAdminSession(identity).session.token, 'fixture-admin');
  assert.equal(next.loadChamberDirectory().entries[0].shId, identity.shId);
  assert.equal(next.loadDefaultMobile(), account.mobile);
  const superFile = path.join(root, 'super-session.dpapi');
  const original = fs.readFileSync(superFile);
  for (const name of fs.readdirSync(root, { recursive: true }).filter(f => f.endsWith('.dpapi'))) {
    const file = path.join(root, name);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /fixture-|13900000001|测试协会/);
    if (process.platform === 'linux') {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    }
  }
  fs.copyFileSync(path.join(root, 'super-login.dpapi'), superFile);
  const invalid = { code: 'LINUX_CREDENTIAL_UNAVAILABLE' };
  assert.throws(() => open().loadSuperSession(), invalid);
  fs.writeFileSync(superFile, original);
  const bytes = fs.readFileSync(key);
  fs.writeFileSync(key, randomBytes(32));
  assert.throws(() => open().saveSuperSession({ token: 'fixture-other' }), invalid);
  fs.unlinkSync(key);
  assert.throws(() => open().superStatus(), invalid);
  assert.throws(() => next.loadDefaultMobile(), invalid);
  assert.throws(() => open().saveDefaultMobile('13800000001'), invalid);
  assert.deepEqual(fs.readFileSync(superFile), original);
  fs.writeFileSync(key, bytes, { mode: 0o600 });
  const restored = open();
  restored.changeSuperLogin(restored.superLoginStatus().id, 'forget');
  assert.equal(restored.superLoginStatus(), null);
  assert.equal(restored.loadSuperSession().token, 'fixture-super');
});

test('C1 C4 C6 C15 C21 C33 C34 T2: two Linux users of the same association have separate workbench state', async t => {
  const first = isolated(t), second = isolated(t);
  function open(person) {
    const { credRoot, protectFn } = person.config();
    const runtime = createRuntime({ mode: 'linux-web', credRoot, protectFn });
    assert.equal(runtime.ledger.stateDir, path.join(credRoot, 'dsh-state'));
    return runtime;
  }
  const a = open(first), b = open(second);
  const sessionId = 'session-' + randomUUID();
  for (const [person, token] of [[a, 'fixture-a'], [b, 'fixture-b']]) {
    person.credStore.saveAdminSession({ ...identity, token });
    person.credStore.saveSuperSession({ token });
  }
  const host = {
    sessions: { get: () => ({ header: { cwd: first.root } }) },
    workspaceRegistry: { list: () => [{ id: 'fixture', path: first.root, sessionIds: ['source'] }] },
    sessionController: {
      create: async location => { assert.deepEqual(location, { workspaceId: 'fixture' }); return { sessionId }; },
      rename: async ({ title }) => assert.match(title, /^测试协会\d{6}-\d{6}$/),
    },
  };
  await a.workbenchSessions.open({ ...identity, sourceSessionId: 'source' }, host);
  a.workbenchSettings.save(true);
  const { snapshotId } = a.ledger.saveSnapshot({ target: identity, beforeData: { name: 'fixture' } });
  a.ledger.beginWrite({ key: 'fixture', target: identity, summary: 'offline' });
  const reopened = open(first);
  assert.deepEqual(reopened.workbenchSessions.get(sessionId), identity);
  assert.equal(reopened.workbenchSessions.get('session-' + randomUUID()), undefined);
  assert.equal(reopened.workbenchSettings.load().keepOpen, true);
  assert.equal(reopened.ledger.listWrites().length, 1);
  assert.equal(reopened.ledger.listSnapshots()[0].snapshotId, snapshotId);
  assert.equal(reopened.credStore.resolveAdminSession(identity).session.token, 'fixture-a');
  assert.equal(b.credStore.resolveAdminSession(identity).session.token, 'fixture-b');
  assert.equal(b.workbenchSessions.get(sessionId), undefined);
  assert.equal(b.workbenchSettings.load().keepOpen, false);
  assert.deepEqual(b.ledger.listWrites(), []);
  assert.deepEqual(b.ledger.listSnapshots(), []);
  fs.copyFileSync(path.join(first.root, 'super-session.dpapi'), path.join(second.root, 'super-session.dpapi'));
  assert.throws(() => open(second).credStore.loadSuperSession(), { code: 'LINUX_CREDENTIAL_UNAVAILABLE' });
  if (process.platform === 'linux') {
    for (const file of fs.readdirSync(first.root, { recursive: true })) {
      const stat = fs.statSync(path.join(first.root, file));
      assert.equal(stat.mode & 0o777, stat.isDirectory() ? 0o700 : 0o600);
    }
  }
});

test('C4 C6 C25 C33 C35: Linux workbench, tools, catalog and dispatch agree on supported operations', async t => {
  const { config } = isolated(t);
  let launches = 0;
  let requests = 0;
  const runtime = createRuntime({ ...config(), mode: 'linux-web',
    launchBrowser() { launches++; throw Error('unexpected browser'); },
    fetcher: async () => { requests++; return Response.json({ errno: 0, data: [] }); },
  });
  const { credStore, catalog, http, authService } = runtime;
  credStore.saveSuperSession({ token: 'fixture-super' });
  credStore.saveAdminSession({ ...identity, token: 'fixture-admin' });
  const server = createServer(createApiHandler(runtime));
  t.after(() => server.close());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/xhy-admin';
  const data = await (await fetch(base + '/overview')).json();
  assert.equal(data.linuxWeb, true);
  assert.equal(data.admin.items[0].shId, '123');
  assert.ok(!('mms' in data));
  assert.doesNotMatch(JSON.stringify(data), /fixture-/);
  assert.equal((await fetch(base + '/auth/open-admin', { method: 'POST' })).status, 404);
  const tools = createXhyTools(runtime);
  const auth = tools.find(t => t.name === 'xhy_auth');
  assert.doesNotMatch(JSON.stringify(tools), /open_admin|login_mms|workflow\.declaration\.test/);
  assert.ok(!('mms' in await auth.execute({ action: 'status' })));
  for (const action of ['open_admin', 'login_mms']) await assert.rejects(auth.execute({ action }), /不支持/);
  assert.ok(!catalog.lookup({ op: 'mms.my.userInfo' }));
  assert.ok(catalog.lookup({ op: 'workflow.snapshot.list' }));
  assert.ok(catalog.lookup({ op: 'super.chamber.getWxCode' }));
  assert.doesNotMatch(catalog.getFullIndex().body, /mms\.my\.userInfo|workflow\.declaration\.test/);
  await assert.rejects(runtime.workflows.run({ name: 'declaration.test' }), /不支持/);
  await assert.rejects(http.executeRead({ service: 'mms', path: '/mms/my/userInfo' }), /仅支持/);
  await assert.rejects(http.dispatchRaw({ service: 'mms' }), /仅支持/);
  await assert.rejects(http.dispatchRaw({ service: 'super', routePath: '/mms/my/userInfo' }), /超管后台/);
  await assert.rejects(http.dispatchRaw({ service: 'resource', routePath: '/cos/authV2' }), /仅支持/);
  await assert.rejects(authService.loginAdmin({ shId: '123', chamber: '另一家协会' }), /不一致/);
  assert.equal(requests, 0);
  await http.executeRead({ op: 'job.listV2', shId: '123' });
  assert.equal(requests, 1);
  assert.equal(launches, 0);
});

test('C1 C19 C20 C33: Linux cards expose the appropriate action and desktop keeps its dashboard button', () => {
  const source = fs.readFileSync(new URL('../dsh-plugin/client.js', import.meta.url), 'utf8');
  const controls = [];
  let render;
  const React = { createElement(tag, props, ...children) {
    if (tag === 'button') controls.push({ ...props, label: children[0] });
    return { tag, children };
  } };
  new Function('window', source.replace('return module.exports;', 'return SessionCard;'))({
    __ModuleLoader__: { load(definition) { render = definition.factory(() => React); } },
  });
  for (const [flags, action] of [[{ unlogged: true }, '登录协会'], [{ expired: true }, '重新登录'],
    [{ reauthRequired: true }, '重新登录'], [{}, '开启会话']]) {
    const events = [];
    controls.length = 0;
    const card = render({ session: { ...identity, ...flags }, linuxWeb: true,
      onOpenSession: () => events.push('session'), onOpenAdmin: () => events.push('login') });
    assert.equal(card.children[0].children[0], identity.chamberName);
    assert.ok(!controls.some(button => button.className === 'xhy-workbench-session-name'));
    const buttons = controls.filter(button => button.className === 'xhy-workbench-button');
    assert.deepEqual(buttons.map(b => b.label), [action]);
    buttons[0].onClick();
    assert.deepEqual(events, [action === '开启会话' ? 'session' : 'login']);
  }
  controls.length = 0;
  render({ session: identity });
  assert.ok(controls.some(button => button.className === 'xhy-workbench-session-name'));
});

test('C1 C20 C33 T2: narrow touch cards wrap full names and keep the action independent from the title', { timeout: 25000 }, async t => {
  const browser = await launchChrome({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 320, height: 800 } });
  const source = fs.readFileSync(new URL('../dsh-plugin/client.js', import.meta.url), 'utf8');
  const name = '测试协会' + '工作台窄屏协会全称'.repeat(4);
  await page.evaluate(({ source, name, identity }) => {
    const createElement = (tag, props, ...children) => {
      if (typeof tag === 'function') return tag({ ...props, children: children[0] });
      const element = document.createElement(tag);
      for (const [key, value] of Object.entries(props || {})) {
        if (key === 'onClick') element.addEventListener('click', value);
        else if (value != null && value !== false) element.setAttribute(key === 'className' ? 'class' : key, value);
      }
      element.append(...children.filter(value => value != null && value !== false));
      return element;
    };
    const loader = { load(definition) {
      const { SessionCard, WORKBENCH_CSS } = definition.factory(() => ({ createElement }));
      const style = document.createElement('style');
      style.textContent = WORKBENCH_CSS;
      document.head.append(style);
      document.body.innerHTML = '<div class="xhy-workbench"><div class="xhy-workbench-content"></div></div>';
      for (const flags of [{ unlogged: true }, { expired: true }, {}]) {
        const record = action => { document.body.dataset.actions = (document.body.dataset.actions || '') + action; };
        const card = SessionCard({ linuxWeb: true, session: { ...identity, chamberName: name, ...flags },
          onOpenSession: () => record('session'), onOpenAdmin: () => record('login') });
        document.querySelector('.xhy-workbench-content').append(card);
      }
    } };
    new Function('window', source.replace('return module.exports;', 'return { SessionCard, WORKBENCH_CSS };'))({ __ModuleLoader__: loader });
  }, { source, name, identity });
  for (const width of [320, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const cards = await page.locator('.xhy-workbench-session').evaluateAll(elements => elements.map(card => ({
      name: card.querySelector('h3').textContent,
      fits: card.scrollWidth <= card.clientWidth && card.querySelector('h3').scrollWidth <= card.querySelector('h3').clientWidth,
      reachable: [...card.querySelectorAll('button')].every(button => button.getBoundingClientRect().height >= 44),
    })));
    assert.deepEqual(cards, Array(3).fill({ name, fits: true, reachable: true }));
  }
  await page.setViewportSize({ width: 320, height: 800 });
  await page.locator('h3').first().tap();
  assert.equal(await page.locator('body').getAttribute('data-actions'), null);
  for (const name of ['登录协会', '重新登录', '开启会话']) await page.getByRole('button', { name, exact: true }).tap();
  assert.equal(await page.locator('body').getAttribute('data-actions'), 'loginloginsession');
});

test('C4 C6 C26 C29 C34: Linux Web rejects stale updates, never guesses the only tab and closes cancelled forms', { timeout: 15000 }, async t => {
  const { config } = isolated(t);
  const dialogs = createAuthDialogs(undefined, { linuxWeb: true });
  const runtime = createRuntime({ ...config(), mode: 'linux-web',
    windowSignal: dialogs.windowSignal, promptSuper: dialogs.promptSuper,
    fetcher: async () => Response.json({ errno: 0, data: { list: [], total: 0 } }),
    launchBrowser: async () => assert.fail('a pasted credential must not launch Chrome'),
  });
  const server = createServer(createApiHandler({ ...runtime, dialogs }));
  const unregister = dialogs.registerSocket({ registerUpgrade({ auth, handler }) {
    assert.equal(auth, 'required');
    server.on('upgrade', handler);
    return () => server.off('upgrade', handler);
  } });
  t.after(async () => {
    dialogs.dispose();
    unregister();
    server.close();
    await runtime.authService.closeAdminWindows();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = '127.0.0.1:' + server.address().port + '/api/xhy-admin/auth/';
  async function openTab() {
    const socket = new WebSocket('ws://' + base + 'dialogs');
    const events = on(socket, 'message');
    const next = async () => JSON.parse((await events.next()).value[0].toString());
    const { windowId } = await next();
    const submit = (id, value) => socket.send(JSON.stringify({ id, action: 'submit', value }));
    return { socket, next, windowId, submit };
  }
  const start = async (tab, signal) => {
    const response = await fetch('http://' + base + 'prompt-super', {
      method: 'POST', headers: tab ? { 'X-XHY-Window': tab.windowId } : {}, signal,
    });
    const body = await response.text();
    assert.doesNotMatch(body, /fixture-|13900000001/);
    return JSON.parse(body);
  };
  const a = await openTab();
  assert.equal(dialogs.windowFor({ session: {} }), 'disconnected');
  assert.match((await start()).error, /发起登录的页面/);
  const b = await openTab();
  const first = start(a);
  const firstForm = await a.next();
  const second = start(b);
  const secondForm = await b.next();
  assert.equal(firstForm.kind, 'super');
  assert.equal(secondForm.linuxWeb, true);
  assert.notEqual(firstForm.id, secondForm.id);
  b.submit(secondForm.id, 'fixture-newer');
  assert.equal((await second).ok, true);
  assert.deepEqual(await b.next(), { closed: secondForm.id });
  a.submit(firstForm.id, 'fixture-stale');
  assert.equal((await first).code, 'SUPER_CHANGED');
  assert.deepEqual(await a.next(), { closed: firstForm.id });
  const controller = new AbortController();
  const cancelled = start(a, controller.signal);
  const pending = await a.next();
  controller.abort();
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.deepEqual(await a.next(), { closed: pending.id });
  const lost = start(b);
  assert.equal((await b.next()).kind, 'super');
  b.socket.close();
  assert.equal((await lost).code, 'USER_CANCELLED');
  assert.match((await start(b)).error, /发起登录的页面/);
  assert.equal(runtime.credStore.loadSuperSession().token, 'fixture-newer');
  assert.equal(runtime.credStore.superLoginStatus(), null);
});

test('C4 C5 C26 C34 C35: a waiting tab can leave without cancelling the owner or other identities', async () => {
  const owners = { a: new AbortController(), b: new AbortController() };
  const scope = createLoginScope(id => owners[id]?.signal);
  const pending = Promise.withResolvers();
  let attempts = 0;
  const start = (windowId, username = account.username) => scope.superLogin({ username, mobile: account.mobile }, { windowId }, async signal => {
    attempts++;
    await pending.promise;
    signal.throwIfAborted();
    return username;
  });
  const a = start('a');
  const b = start('b');
  const other = start('a', 'other');
  owners.b.abort();
  await assert.rejects(b, { code: 'USER_CANCELLED' });
  assert.equal(attempts, 2);
  pending.resolve();
  assert.deepEqual(await Promise.all([a, other]), [account.username, 'other']);
  await scope.dispose();
});

test('C4 C13 C35 T2: Linux requires a complete matching online identity even without a version change', async () => {
  const admin = { userId: 8, shId: 123, identityList: [{ branchId: 0 }, { branchId: 17 }] };
  const session = { ...identity, branchId: '17', token: 'fixture-probe' };
  let data;
  const http = createHttpExecutor({ linuxWeb: true, catalog: {}, credStore: {},
    fetcher: async () => Response.json({ errno: 0, data }),
  });
  for (data of [null, { ...admin, userId: undefined }, { ...admin, shId: undefined },
    { ...admin, identityList: undefined }, { ...admin, userId: 9 }, { ...admin, shId: 500 },
    { ...admin, identityList: [{ branchId: 0 }] }]) {
    await assert.rejects(http.verifyAdminOnline(session), { code: 'ASSOCIATION_MISMATCH' });
  }
  for (data of [admin, { ...admin, shId: 0 }]) await http.verifyAdminOnline(session);
});

test('C4 C5 C13 C35: a renewed credential from another association, branch or administrator cannot repeat a read', async () => {
  for (const mismatch of [{ shId: '500' }, { branchId: '6' }, { adminId: '9' }]) {
    let requests = 0;
    const http = createHttpExecutor({ linuxWeb: true, catalog: {}, credStore: {},
      renewAdminSession: async () => ({ ...identity, ...mismatch, token: 'fixture-other' }),
      fetcher: async () => { requests++; return new Response('', { status: 401 }); },
    });
    const original = { ...identity, token: 'fixture-first' };
    await assert.rejects(http.verifyAdminOnline(original, { target: identity }), { code: 'ASSOCIATION_MISMATCH' });
    assert.equal(requests, 1);
    assert.equal(original.token, 'fixture-first');
  }
});

test('C4 C5 C13 C35: renew only the same association and never resend writes', async () => {
  for (const effect of ['read', 'write', 'unknown']) {
    let requests = 0;
    let renewals = 0;
    const http = createHttpExecutor({ linuxWeb: true, catalog: {}, credStore: {},
      renewAdminSession: async target => {
        assert.equal(target.adminId, identity.adminId);
        renewals++;
        return { ...identity, token: 'fixture-new' };
      },
      fetcher: async () => ++requests === 1 ? new Response('', { status: 401 }) : Response.json({ errno: 0 }),
    });
    const task = http.dispatchRaw({ service: 'admin', method: effect === 'read' ? 'GET' : 'POST',
      routePath: '/fixture', params: {}, effect, session: { ...identity, token: 'fixture-old' },
      target: identity, onExpired() {} });
    if (effect === 'read') await task;
    else await assert.rejects(task, { code: 'SESSION_EXPIRED' });
    assert.equal(requests, effect === 'read' ? 2 : 1);
    assert.equal(renewals, 1);
  }
});

test('C4 C5 C6 C26 C33 C35: offline Chrome confirms headless login, challenge stop, shared attempts and disconnect cleanup', { timeout: 45000 }, async t => {
  const { config } = isolated(t);
  let outcome = 'ok';
  let launches = 0;
  let closes = 0;
  let inputs = 0;
  let sliders = 0;
  const disconnected = new AbortController();
  const waiting = Promise.withResolvers();
  const runtime = createRuntime({ ...config(), mode: 'linux-web',
    windowSignal: id => ['A', 'B'].includes(id) ? disconnected.signal : AbortSignal.abort(),
    promptSuper: ({ login, signal, windowId }) => login(windowId === 'A'
      ? { ...account, remember: true } : { ...account, password: 'other-input', remember: true }, signal),
    fetcher: async url => {
      if (outcome === 'switch' && url.endsWith('/smsCode')) {
        runtime.credStore.saveSuperSession({ token: 'fixture-replaced' });
      }
      if (new URL(url).pathname.endsWith('/chamber_admin/getAdminByUserId')) {
        return Response.json({ errno: 0, data: { userId: 8, shId: 123, identityList: [{ branchId: outcome === 'mismatch' ? 17 : 0 }] } });
      }
      return Response.json({ errno: 0, data: url.endsWith('/smsCode') ? '000000' : { list: [], total: 0 } });
    },
    sliderAttempt: async page => {
      sliders++;
      if (outcome === 'wait') {
        await new Promise(resolve => page.once('close', resolve));
        return { status: 'failed' };
      }
      if (['admin', 'switch', 'mismatch'].includes(outcome)) {
        await page.getByText('验证码已发送！', { exact: false }).waitFor({ state: 'visible' });
        return { status: 'sms-sent' };
      }
      if (outcome === 'challenge') {
        await page.locator('iframe[title="需要验证"]').waitFor({ state: 'attached' });
        return { status: 'not-confirmed' };
      }
      return { status: 'not-confirmed' };
    },
    launchBrowser: async options => {
      assert.equal(options.headless, true);
      launches++;
      const browser = await launchChrome({ headless: true });
      t.after(() => browser.close());
      return {
        close: async () => { closes++; await browser.close(); },
        isConnected: () => browser.isConnected(),
        newContext: async () => {
          const context = await browser.newContext();
          await context.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.pathname === '/fixture-click') {
              inputs++;
              if (outcome === 'wait') waiting.resolve();
              return route.fulfill({ status: 204 });
            }
            if (url.pathname === '/superAdmin/chamber/login') return route.fulfill({ json: { errno: 0, data: { token: 'fixture-current' } } });
            if (!['/console/', '/super/'].includes(url.pathname)) return route.abort();
            const admin = url.pathname === '/console/';
            const fields = admin
              ? '<input placeholder="请输入协会名"><input placeholder="请输入手机号"><input placeholder="请输入验证码"><button>获取验证码</button><button id="submit">登录</button>'
              : '<input placeholder="请输入用户名"><input placeholder="请输入手机号码"><input type="password"><button>登录</button>';
            return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
              <div class="sign-box">${fields}</div><script>
                window.TencentCaptcha = function() {};
                document.querySelector('button').onclick = async () => {
                  await fetch('/fixture-click');
                  if ('${outcome}' === 'challenge') document.body.insertAdjacentHTML('beforeend', '<iframe title="需要验证"></iframe>');
                  if (['admin', 'switch', 'mismatch'].includes('${outcome}')) {
                    document.body.insertAdjacentHTML('beforeend', '<div>验证码已发送！</div>');
                    document.querySelector('#submit').onclick = () => {
                      localStorage.setItem('_XHY_AUTHORIZATION_', 'fixture-new');
                      localStorage.setItem('_XHY_ADMIN_ID_', '8');
                      localStorage.setItem('currentIdentity', JSON.stringify({ branchId: '0' }));
                      localStorage.setItem('shId', '123');
                      localStorage.setItem('name', '测试协会');
                      const marker = document.createElement('script');
                      marker.type = 'application/json';
                      marker.src = '/console-vue/test/app.js';
                      document.body.appendChild(marker);
                      location.hash = '/dashboard/home';
                    };
                  }
                  if ('${outcome}' === 'ok') {
                    const [user, mobile] = document.querySelectorAll('input');
                    fetch('/superAdmin/chamber/login', { method: 'POST', body: new URLSearchParams({
                      username: user.value, mobile: mobile.value, shId: '0'
                    }) });
                  }
                };
              </script>` });
          });
          return context;
        },
      };
    },
  });
  t.after(() => runtime.authService.closeAdminWindows());
  const dialog = { windowId: 'A' };
  const { authService, credStore } = runtime;
  const [owner, follower] = await Promise.all([authService.updateSuperSession(dialog), authService.updateSuperSession({ windowId: 'B' })]);
  assert.deepEqual(follower, owner);
  assert.doesNotMatch(JSON.stringify(follower), /fixture-|other-input/);
  assert.deepEqual(credStore.readSuperLogin(credStore.superLoginStatus().id), account);
  assert.equal(credStore.loadSuperSession().token, 'fixture-current');
  assert.equal(closes, 1);
  outcome = 'challenge';
  await assert.rejects(authService.updateSuperSession(dialog), { code: 'VERIFICATION_REQUIRED' });
  assert.equal(closes, 2);
  const expired = credStore.saveAdminSession({ ...identity, token: 'fixture-old', loginMobile: account.mobile });
  credStore.expireAdminSession(expired);
  const login = () => authService.loginAdmin({ ...identity, chamber: identity.chamberName }, dialog);
  await Promise.all([login(), login()].map(p => assert.rejects(p, { code: 'VERIFICATION_REQUIRED' })));
  assert.equal(launches, 3);
  assert.equal(closes, 3);
  assert.equal(credStore.resolveAdminSession({ ...identity, allowExpired: true }).session.expired, true);
  outcome = 'mismatch';
  await assert.rejects(login(), { code: 'ASSOCIATION_MISMATCH' });
  const unchanged = credStore.resolveAdminSession({ ...identity, allowExpired: true }).session;
  assert.equal(unchanged.expired, true);
  assert.equal(unchanged.token, 'fixture-old');
  assert.equal(closes, 4);
  outcome = 'admin';
  const result = await login();
  assert.equal(result.status, 'logged_in');
  assert.equal(closes, 5);
  assert.doesNotMatch(JSON.stringify(result), /fixture-new|13900000001/);
  const current = credStore.resolveAdminSession(identity).session;
  assert.equal(current.token, 'fixture-new');
  await login();
  assert.equal(launches, 5);
  credStore.expireAdminSession(current);
  outcome = 'switch';
  await assert.rejects(login(), /超管凭证已变更/);
  assert.equal(credStore.resolveAdminSession({ ...identity, allowExpired: true }).session.expired, true);
  assert.equal(closes, 6);
  outcome = 'wait';
  const cancelled = login();
  await waiting.promise;
  disconnected.abort();
  await assert.rejects(cancelled, /取消/);
  await assert.rejects(login(), /发起登录/);
  assert.equal(inputs, 7);
  assert.equal(closes, 7);
  assert.equal(launches, closes);
  assert.equal(sliders, 7);
});

test('C28 C35: Linux headless login attempts the slider once and saves only a confirmed login', { timeout: 30000 }, async t => {
  const { config } = isolated(t);
  let launches = 0;
  let closes = 0;
  let sliders = 0;
  let smsRequests = 0;
  let superPass = true;
  let adminPass = true;
  const superRecords = [];
  const runtime = createRuntime({ ...config(), mode: 'linux-web',
    windowSignal: () => new AbortController().signal,
    promptSuper: ({ login, signal }) => login(account, signal),
    fetcher: async url => {
      if (url.endsWith('/smsCode')) {
        smsRequests++;
        return Response.json({ errno: 0, data: '000000' });
      }
      if (new URL(url).pathname.endsWith('/chamber_admin/getAdminByUserId')) {
        return Response.json({ errno: 0, data: { userId: 8, shId: 123, identityList: [{ branchId: 0 }] } });
      }
      return Response.json({ errno: 0, data: { list: [], total: 0 } });
    },
    sliderAttempt: async (page, options) => {
      sliders++;
      if (new URL(page.url()).pathname === '/console/') {
        if (!adminPass) return { status: 'not-confirmed' };
        await page.evaluate(() => document.querySelector('#confirm').click());
        return { status: 'sms-sent' };
      }
      assert.equal(options.confirmedStatus, 'confirmed');
      assert.equal(typeof options.isConfirmed, 'function');
      assert.equal(typeof options.waitForConfirmed, 'function');
      if (!superPass) {
        await page.evaluate(() => { document.querySelector('#captcha').hidden = false; });
        return { status: 'not-confirmed' };
      }
      await page.evaluate(() => document.querySelector('#confirm').click());
      return { status: 'confirmed' };
    },
    launchBrowser: async options => {
      assert.equal(options.headless, true);
      launches++;
      const browser = await launchChrome({ headless: true });
      t.after(() => browser.close());
      return {
        close: async () => { closes++; await browser.close(); },
        isConnected: () => browser.isConnected(),
        newContext: async () => {
          const context = await browser.newContext();
          await context.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.pathname === '/superAdmin/chamber/login') {
              superRecords.push(Object.fromEntries(new URLSearchParams(route.request().postData())));
              return route.fulfill({ json: { errno: 0, data: { token: 'fixture-linux-slider',
                chamber: { username: account.username, mobile: account.mobile } } } });
            }
            if (url.pathname === '/super/') {
              return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
                <input placeholder="请输入用户名"><input placeholder="请输入手机号码"><input type="password">
                <iframe id="captcha" title="需要验证" hidden></iframe><button id="login">登录</button>
                <button id="confirm">完成验证</button><script>
                  window.TencentCaptcha = function() {};
                  document.querySelector('#login').onclick = () => { document.querySelector('#captcha').hidden = false; };
                  document.querySelector('#confirm').onclick = () => {
                    document.querySelector('#captcha').hidden = true;
                    const inputs = document.querySelectorAll('input');
                    fetch('/superAdmin/chamber/login', { method: 'POST', body: new URLSearchParams({
                      shId: '0', username: inputs[0].value, mobile: inputs[1].value, password: inputs[2].value
                    }) });
                  };
                </script>` });
            }
            if (url.pathname === '/console/') {
              return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
                <div class="sign-box">
                  <input placeholder="请输入协会名"><input placeholder="请输入手机号"><input placeholder="请输入验证码">
                  <button id="send">获取验证码</button><button id="submit">登录</button>
                </div><iframe id="captcha" title="需要验证" hidden></iframe><button id="confirm">完成验证</button><script>
                  window.TencentCaptcha = function() {};
                  document.querySelector('#send').onclick = () => { document.querySelector('#captcha').hidden = false; };
                  document.querySelector('#confirm').onclick = () => {
                    document.querySelector('#captcha').hidden = true;
                    if (!document.querySelector('#sent')) {
                      const sent = document.createElement('div'); sent.id = 'sent'; sent.textContent = '验证码已发送！';
                      document.body.append(sent);
                    }
                  };
                  document.querySelector('#submit').onclick = () => {
                    localStorage.setItem('_XHY_AUTHORIZATION_', 'fixture-linux-admin');
                    localStorage.setItem('_XHY_ADMIN_ID_', '8');
                    localStorage.setItem('currentIdentity', JSON.stringify({ branchId: '0' }));
                    localStorage.setItem('shId', '123');
                    localStorage.setItem('name', '测试协会');
                    const marker = document.createElement('script');
                    marker.type = 'application/json'; marker.src = '/console-vue/test/app.js';
                    document.body.appendChild(marker);
                    location.hash = '/dashboard/home';
                  };
                </script>` });
            }
            return route.abort();
          });
          return context;
        },
      };
    },
  });
  t.after(() => runtime.authService.closeAdminWindows());
  const { authService, credStore } = runtime;
  const dialog = { windowId: 'A' };

  const [first, second] = await Promise.all([authService.updateSuperSession(dialog), authService.updateSuperSession(dialog)]);
  assert.deepEqual(second, first);
  assert.equal(credStore.loadSuperSession().token, 'fixture-linux-slider');
  assert.equal(sliders, 1);
  assert.equal(launches, 1);
  assert.equal(closes, 1);
  assert.deepEqual(superRecords, [{ shId: '0', username: account.username, mobile: account.mobile, password: account.password }]);

  superPass = false;
  await assert.rejects(authService.updateSuperSession(dialog), { code: 'VERIFICATION_REQUIRED' });
  assert.equal(sliders, 2, 'a failed slider must not be retried automatically');
  assert.equal(credStore.loadSuperSession().token, 'fixture-linux-slider');
  assert.equal(launches, 2);
  assert.equal(closes, 2);

  const expired = credStore.saveAdminSession({ ...identity, token: 'fixture-admin-old', loginMobile: account.mobile });
  credStore.expireAdminSession(expired);
  const login = () => authService.loginAdmin({ ...identity, chamber: identity.chamberName }, dialog);
  adminPass = false;
  await assert.rejects(login(), { code: 'VERIFICATION_REQUIRED' });
  assert.equal(sliders, 3, 'association login must attempt the slider only once');
  assert.equal(smsRequests, 0);
  assert.equal(credStore.resolveAdminSession({ ...identity, allowExpired: true }).session.expired, true);
  assert.equal(credStore.resolveAdminSession({ ...identity, allowExpired: true }).session.token, 'fixture-admin-old');
  assert.equal(launches, 3);
  assert.equal(closes, 3);

  adminPass = true;
  const result = await login();
  assert.equal(result.status, 'logged_in');
  assert.equal(result.slider.status, 'sms-sent');
  assert.equal(sliders, 4);
  assert.equal(smsRequests, 1);
  assert.equal(credStore.resolveAdminSession(identity).session.token, 'fixture-linux-admin');
  assert.equal(launches, 4);
  assert.equal(closes, 4);
  assert.equal(launches, closes);
});
