import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { ADMIN_ORIGIN } from './sign.mjs';
import { adminSessionKey } from './credentials.mjs';
import { activateMacChrome } from './macos.mjs';
import { launchChrome } from './chrome.mjs';

const STORAGE_KEYS = ['username', 'mobile', 'logo', 'address', 'branchName', 'branchType', 'haveBranch', '_ClientId_'];

export async function captureAdminPage(page) {
  const url = new URL(page.url());
  if (url.origin !== ADMIN_ORIGIN || !url.pathname.startsWith('/console/') || /^#\/login(?:[/?]|$)/.test(url.hash)) return null;
  return page.evaluate(keys => {
    const get = k => localStorage.getItem(k);
    const parse = k => { try { return JSON.parse(get(k)); } catch { return null; } };
    const token = get('_XHY_AUTHORIZATION_');
    const shId = get('shId');
    const adminId = get('_XHY_ADMIN_ID_');
    if (!token || !shId || !adminId) return null;
    const currentIdentity = parse('currentIdentity');
    if (!currentIdentity || typeof currentIdentity !== 'object' || Array.isArray(currentIdentity)) return null;
    if (get('branchId') != null && currentIdentity.branchId != null && String(currentIdentity.branchId) !== get('branchId')) return null;
    const asset = Array.from(document.scripts).map(s => s.src).find(s => s.includes('/console-vue/')) || '';
    const version = asset.match(/\/console-vue\/([^/]+)\//)?.[1];
    if (!version) return null;
    const chamberName = (get('name') || '').trim();
    return {
      schema: 1,
      token,
      shId: String(shId),
      adminId: String(adminId),
      version,
      chamberName,
      fullChamberName: chamberName,
      browserStorage: Object.fromEntries(keys.map(k => [k, get(k)]).filter(([, v]) => v != null)),
      adminName: get('username') || '',
      branchId: String(currentIdentity.branchId ?? get('branchId') ?? '0'),
      currentIdentity,
      identityList: parse('identityList') || [],
      userAgent: navigator.userAgent,
    };
  }, STORAGE_KEYS);
}

// C2, C6: restore only the console's login fields in the association's isolated window.
function adminBrowserState(session) {
  const values = {
    name: session.chamberName || '',
    username: session.adminName || '',
    mobile: session.loginMobile || '',
    branchName: session.currentIdentity.branchName || '',
  };
  for (const key of STORAGE_KEYS) {
    if (typeof session.browserStorage?.[key] === 'string') values[key] = session.browserStorage[key];
  }
  Object.assign(values, {
    _XHY_AUTHORIZATION_: session.token, _XHY_ADMIN_ID_: session.adminId,
    shId: session.shId, branchId: session.branchId,
    currentIdentity: JSON.stringify(session.currentIdentity),
    identityList: JSON.stringify(session.identityList || []),
  });
  const cookies = (session.cookies || []).filter(c =>
    ['www.shanghuiyi.com', '.www.shanghuiyi.com', '.shanghuiyi.com'].includes(c.domain)
    && (c.expires === -1 || c.expires > Date.now() / 1000));
  const entries = Object.entries(values).map(([name, value]) => [name, String(value)]);
  return { cookies, entries };
}

// C2, C4, C6, C19: run once in the new tab before console startup, never in a frame or on another site.
function restoreConsoleStorage({ origin, marker, entries }) {
  if (window !== window.top || location.origin !== origin || !location.pathname.startsWith('/console/')) return;
  if (sessionStorage.getItem(marker)) return;
  sessionStorage.setItem(marker, 'started');
  for (const [key, value] of entries) localStorage.setItem(key, value);
  sessionStorage.setItem(marker, 'complete');
}

// C19: restore storage in the dashboard tab without opening a temporary window.
async function openSavedDashboard({ context, page }, session) {
  const { cookies, entries } = adminBrowserState(session);
  if (cookies.length) await context.addCookies(cookies);
  const marker = '__xhy_restore_' + randomUUID();
  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send('Page.enable');
    const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      worldName: marker,
      source: `(${restoreConsoleStorage})(${JSON.stringify({ origin: ADMIN_ORIGIN, marker, entries })})`,
    });
    if (!identifier) throw new Error();
    try {
      await page.goto(ADMIN_ORIGIN + '/console/#/dashboard/home', { waitUntil: 'domcontentloaded', timeout: 60000 });
    } finally {
      await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    }
  } finally {
    await cdp.detach().catch(() => {});
  }
  await page.locator('.home .left-sidebar, .sign-box').first().waitFor({ state: 'visible', timeout: 30000 });
  const restored = await page.evaluate(({ origin, marker }) => {
    if (location.origin !== origin || sessionStorage.getItem(marker) !== 'complete') return false;
    sessionStorage.removeItem(marker);
    return true;
  }, { origin: ADMIN_ORIGIN, marker });
  if (!restored) throw new Error();
}

async function matches(page, session) {
  const live = await captureAdminPage(page);
  return live?.token === session.token && adminSessionKey(live) === adminSessionKey(session);
}

// C1, C4: Windows can accept bringToFront for the tab while leaving its window behind Harness.
// Only raise the browser identified by its own connection. Preserve the user's topmost setting.
async function raiseWindow(browser) {
  if (!['win32', 'darwin'].includes(process.platform) || !browser.newBrowserCDPSession) return;
  const connection = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await connection.send('SystemInfo.getProcessInfo');
    const pid = processInfo.find(p => p.type === 'browser')?.id;
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error();
    if (process.platform === 'darwin') return await activateMacChrome(pid).catch(() => {});
    const script = `
$ErrorActionPreference = 'Stop'
$p = Get-Process -Id ${pid}
if ($p.ProcessName -ne 'chrome' -or $p.HasExited) { exit 1 }
$h = $p.MainWindowHandle
if ($h -eq [IntPtr]::Zero) { exit 1 }
Add-Type -TypeDefinition 'using System;
using System.Runtime.InteropServices;
public static class AdminWindow {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);
}'
if ($p.HasExited) { exit 1 }
if (![AdminWindow]::SetForegroundWindow($h) -and !([AdminWindow]::GetWindowLong($h, -20) -band 8)) {
  try {
    if (![AdminWindow]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, 19)) { throw 'raise' }
  } finally {
    if (![AdminWindow]::SetWindowPos($h, [IntPtr](-2), 0, 0, 0, 0, 19)) { throw 'restore' }
  }
}`;
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 10000 });
  } finally {
    await connection.detach().catch(() => {});
  }
}

export async function activateChromeWindow(browser, context, page, needed = () => true) {
  const cdp = await context.newCDPSession(page);
  try {
    const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget');
    if (!needed()) return;
    if (bounds.windowState === 'minimized') {
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    }
    if (!needed()) return;
    await page.bringToFront();
    if (needed()) await raiseWindow(browser);
  } finally {
    await cdp.detach().catch(() => {});
  }
}

export function createAdminWindows(launchBrowser) {
  const windows = new Set();
  let disposed = false;

  async function launch({ forRestore = false } = {}) {
    if (disposed) throw new Error('协会易工作台已关闭。');
    const browser = await launchChrome({ headless: false }, launchBrowser);
    const entry = { browser, close };
    windows.add(entry);
    function close() {
      entry.key = null;
      return entry.closing ??= Promise.resolve().then(() => browser.close()).finally(() => windows.delete(entry));
    }
    browser.once('disconnected', () => { void close().catch(() => {}); });
    try {
      if (disposed) throw new Error();
      // C4, C19, C32: only the fresh default tab keeps Chrome's native download handling.
      const contexts = browser.contexts?.();
      if (contexts && contexts.length !== 1) throw new Error();
      const context = contexts ? contexts[0] : await browser.newContext({ viewport: null });
      const page = contexts
        ? context.pages()[0] ?? await context.waitForEvent('page', { timeout: 15000 })
        : await context.newPage();
      if (contexts && (context.pages().length !== 1 || page.url() !== 'about:blank')) throw new Error();
      const watch = tab => tab.once('close', () => {
        if (!context.pages().length) void close().catch(() => {});
      });
      watch(page);
      context.on('page', watch);
      if (!forRestore) await raiseWindow(browser).catch(() => {});
      function retain(identity) {
        if (!windows.has(entry) || entry.closing || page.isClosed()) throw new Error('协会后台窗口已关闭。');
        entry.context = context;
        entry.key = adminSessionKey(identity);
      }
      return { browser, context, page, retain, close };
    } catch {
      await close().catch(() => {});
      throw new Error('无法创建独立的协会后台窗口，请检查浏览器后重试。');
    }
  }

  async function focus(session) {
    for (const entry of [...windows].reverse()) {
      if (entry.key !== adminSessionKey(session) || !entry.browser.isConnected()) continue;
      for (const page of entry.context.pages()) {
        try {
          if (page.isClosed() || !await matches(page, session)) continue;
          await activateChromeWindow(entry.browser, entry.context, page);
          return true;
        } catch {
          if (!page.isClosed() && entry.browser.isConnected()) throw new Error('无法切回协会后台，请检查原窗口后重试。');
        }
      }
    }
    return false;
  }

  async function restore(session) {
    const win = await launch({ forRestore: true });
    try {
      await openSavedDashboard(win, session);
      const url = new URL(win.page.url());
      if (url.origin === ADMIN_ORIGIN && url.pathname.startsWith('/console/') && /^#\/login(?:[/?]|$)/.test(url.hash)) {
        void win.close().catch(() => {});
        return false;
      }
      if (!await matches(win.page, session)) throw new Error();
      win.retain(session);
    } catch {
      await win.close().catch(() => {});
      throw new Error('未能在后台确认所选协会和管理员身份，请刷新会话并核对所选协会。');
    }
    await raiseWindow(win.browser).catch(() => {});
    return true;
  }

  async function closeAll() {
    disposed = true;
    await Promise.allSettled([...windows].map(entry => entry.close()));
    windows.clear();
  }

  return { launch, focus, restore, closeAll };
}
