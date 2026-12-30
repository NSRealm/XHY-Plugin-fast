import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { createApiHandler, createRuntime, createXhyTools } from '../dsh-plugin/index.mjs';
import { createCredentialStore } from '../dsh-plugin/src/credentials.mjs';
import { createHttpExecutor } from '../dsh-plugin/src/client-http.mjs';
import { localCredRoot } from '../dsh-plugin/src/dpapi.mjs';
import { hostMode } from '../dsh-plugin/src/platform/index.mjs';
import { createLinuxProtection } from '../dsh-plugin/src/platform/linux-credentials.mjs';
import { launchChrome } from '../dsh-plugin/src/chrome.mjs';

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
  const disconnected = new AbortController();
  const waiting = Promise.withResolvers();
  const runtime = createRuntime({ ...config(), mode: 'linux-web',
    windowSignal: id => id === 'A' ? disconnected.signal : AbortSignal.abort(),
    promptSuper: ({ login, signal }) => login(account, signal),
    fetcher: async url => {
      if (outcome === 'switch' && url.endsWith('/smsCode')) {
        runtime.credStore.saveSuperSession({ token: 'fixture-replaced' });
      }
      return Response.json({ errno: 0, data: url.endsWith('/smsCode') ? '000000' : { list: [], total: 0 } });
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
                  if (['admin', 'switch'].includes('${outcome}')) {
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
  await authService.updateSuperSession(dialog);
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
  outcome = 'admin';
  const result = await login();
  assert.equal(result.status, 'logged_in');
  assert.equal(closes, 4);
  assert.doesNotMatch(JSON.stringify(result), /fixture-new|13900000001/);
  const current = credStore.resolveAdminSession(identity).session;
  assert.equal(current.token, 'fixture-new');
  await login();
  assert.equal(launches, 4);
  credStore.expireAdminSession(current);
  outcome = 'switch';
  await assert.rejects(login(), /超管凭证已变更/);
  assert.equal(credStore.resolveAdminSession({ ...identity, allowExpired: true }).session.expired, true);
  assert.equal(closes, 5);
  outcome = 'wait';
  const cancelled = login();
  await waiting.promise;
  disconnected.abort();
  await assert.rejects(cancelled, /取消/);
  await assert.rejects(login(), /发起登录/);
  assert.equal(inputs, 6);
  assert.equal(closes, 6);
  assert.equal(launches, closes);
});
