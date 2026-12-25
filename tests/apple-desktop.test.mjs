import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createAdminWindows } from '../dsh-plugin/src/admin-windows.mjs';
import { launchChrome } from '../dsh-plugin/src/chrome.mjs';
import { MAC_DIALOG } from '../dsh-plugin/src/macos.mjs';
import { ADMIN_ORIGIN } from '../dsh-plugin/src/sign.mjs';
import './platform.test.mjs';

if (process.platform !== 'darwin' || process.arch !== 'arm64' || process.env.GITHUB_ACTIONS !== 'true') {
  throw Error('C1 C6: only run inside a fresh Apple Silicon Actions job');
}

const mac = script => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { encoding: 'utf8' }).trim();
const front = () => Number(mac("ObjC.import('AppKit'); $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier"));
async function observe(check, label) {
  const deadline = Date.now() + 9000;
  do {
    if (await check()) return;
    await sleep(180);
  } while (Date.now() < deadline);
  throw Error(label);
}

test('C2 C6: macOS displays the actual masked credential and phone dialogs without typing any data', async () => {
  for (const kind of ['super', 'mobile']) {
    const child = spawn('/usr/bin/osascript', ['-e', MAC_DIALOG, '--', kind, '桌面验收', '139****0000'], { stdio: 'ignore' });
    const exit = once(child, 'exit');
    try {
      await observe(() => front() === child.pid, kind + ' dialog did not reach foreground');
      await sleep(450);
      assert.equal(child.exitCode, null);
      assert.equal(front(), child.pid);
      console.log('C2: foreground native input dialog', kind);
    } finally {
      if (child.exitCode === null) child.kill('SIGTERM');
      await exit;
    }
  }
});

// C4 C19 T1: only the dashboard document is a fixture. Use real headed Chrome, the plugin
// window registry, browser identities and the operating system foreground process.
test('C4 C19 C23 T1: two real Chrome instances alternate by association, including a minimized window', async t => {
  const windows = createAdminWindows(() => launchChrome({ headless: false }));
  t.after(() => windows.closeAll());
  async function open(shId) {
    const session = { shId, branchId: '0', adminId: '1', token: 'offline-' + shId };
    const win = await windows.launch();
    await win.context.route('**/*', route => route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html', body: '<title>Offline</title><script src="/console-vue/1/app.js"></script><div class="home"><div class="left-sidebar">Desktop</div></div>' })
      : route.fulfill({ contentType: 'text/javascript', body: '' }));
    await win.page.goto(ADMIN_ORIGIN + '/console/#/dashboard/home');
    await win.page.evaluate(s => {
      localStorage.setItem('_XHY_AUTHORIZATION_', s.token);
      localStorage.setItem('_XHY_ADMIN_ID_', s.adminId);
      localStorage.setItem('shId', s.shId);
      localStorage.setItem('currentIdentity', JSON.stringify({ branchId: s.branchId }));
    }, session);
    win.retain(session);
    const browserCdp = await win.browser.newBrowserCDPSession();
    const { processInfo } = await browserCdp.send('SystemInfo.getProcessInfo');
    await browserCdp.detach();
    const pid = processInfo.find(p => p.type === 'browser').id;
    await observe(() => front() === pid, 'New Chrome did not become active');
    return { ...win, session, pid };
  }
  const a = await open('101');
  const b = await open('102');
  assert.notEqual(a.pid, b.pid);
  const cdp = await a.context.newCDPSession(a.page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
  const state = async () => (await cdp.send('Browser.getWindowBounds', { windowId })).bounds.windowState;
  await observe(async () => await state() === 'minimized', 'Chrome did not minimize');
  assert.equal(await windows.focus({ ...a.session, branchId: '8' }), false);
  assert.equal(front(), b.pid);
  for (const target of [a, b, a]) {
    assert.equal(await windows.focus(target.session), true);
    await observe(() => front() === target.pid, 'Chrome did not return to selected association');
    assert.equal(target.context.pages().length, 1);
    assert.equal(await state(), 'normal');
  }
  await cdp.detach();
});
