import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchChrome } from '../dsh-plugin/src/chrome.mjs';
import { createAdminWindows } from '../dsh-plugin/src/admin-windows.mjs';

const launch = () => launchChrome({ headless: process.env.XHY_HEADED_DOWNLOAD_TEST !== '1', nativeDownloads: true });

// C1, C32: include redirected Windows Downloads folders.
function downloadsFolder() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Downloads');
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::Write((New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path)",
  ], { encoding: 'utf8', windowsHide: true }).trim();
}

test('C4 C6 C19 C32: closing the last tab removes only its association profile', async t => {
  const windows = createAdminWindows(launch);
  t.after(() => windows.closeAll());
  async function open() {
    const win = await windows.launch({ forRestore: true });
    await win.page.goto('chrome://version/');
    const profile = path.dirname(await win.page.locator('#profile_path').textContent());
    return { ...win, profile };
  }
  const first = await open();
  const second = await open();
  assert.notEqual(first.profile, second.profile);
  const url = 'https://offline.invalid/';
  await first.context.addCookies([{ name: 'association', value: 'first', url }]);
  assert.equal((await first.context.cookies(url))[0].value, 'first');
  assert.deepEqual(await second.context.cookies(url), []);
  await first.page.close();
  for (let i = 0; i < 200 && fs.existsSync(first.profile); i++) await sleep(50);
  assert.equal(first.browser.isConnected(), false);
  assert.equal(fs.existsSync(first.profile), false);
  assert.equal(second.browser.isConnected(), true);
  assert.equal(fs.existsSync(second.profile), true);
  await windows.closeAll();
  assert.equal(fs.existsSync(second.profile), false);
});

test('C1 C4 C6 C19 C32: restored Chrome saves attachments, duplicates, Blob and popup downloads beyond window closure', async t => {
  const directory = downloadsFolder();
  const prefix = 'xhy-' + randomUUID();
  const direct = prefix + '-会员名单.csv', blob = prefix + '-活动.csv', popup = prefix + '-附件.txt';
  const files = () => fs.readdirSync(directory).filter(name => name.startsWith(prefix));
  const contents = new Map();
  let context, round = 0;
  const windows = createAdminWindows(async () => {
    const browser = await launch();
    [context] = browser.contexts();
    await context.route('**/*', route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/console/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
        '<script src="/console-vue/5/offline.js"></script><div class="home"><span class="left-sidebar">离线协会</span></div>' +
        '<a id="direct" href="/file">下载</a><a id="popup" href="/popup" target="_blank">新窗口下载</a>' +
        '<button id="blob" onclick="save()">导出</button><script>function save(){const a=document.createElement("a");' +
        'a.href=URL.createObjectURL(new Blob(["离线活动"],{type:"text/csv"}));a.download="' + blob + '";a.click()}</script>',
      });
      if (pathname === '/file' || pathname === '/popup') {
        const isPopup = pathname === '/popup';
        return route.fulfill({
          contentType: isPopup ? 'text/plain' : 'text/csv',
          headers: { 'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(isPopup ? popup : direct) },
          body: isPopup ? '离线附件' : '导出' + (++round),
        });
      }
      return route.fulfill({ contentType: 'text/javascript', body: '' });
    });
    return browser;
  });
  t.after(async () => {
    await windows.closeAll();
    // C32: only remove files from this test's unique set, never the downloads directory.
    for (const name of files()) fs.unlinkSync(path.join(directory, name));
  });
  assert.equal(await windows.restore({
    shId: '810', branchId: '0', adminId: '19', currentIdentity: { branchId: '0' }, token: 'offline', chamberName: '离线协会',
  }), true);
  assert.equal(context.pages().length, 1);
  const [page] = context.pages();
  async function download(id, expected) {
    await page.locator('#' + id).click({ timeout: 5000 });
    const deadline = Date.now() + 10000;
    do {
      const name = files().find(file => !contents.has(file) && /\.(csv|txt)$/.test(file));
      if (name) {
        contents.set(name, expected);
        return name;
      }
      await sleep(50);
    } while (Date.now() < deadline);
    assert.fail('Chrome 未保存下载文件 ' + id);
  }
  assert.equal(await download('direct', '导出1'), direct);
  const duplicate = await download('direct', '导出2');
  assert.notEqual(duplicate, direct);
  assert.ok(duplicate.endsWith('.csv'));
  assert.equal(await download('blob', '离线活动'), blob);
  assert.equal(await download('popup', '离线附件'), popup);
  assert.equal(round, 2);

  const history = await context.newPage();
  await history.goto('chrome://downloads/');
  const items = history.locator('downloads-item');
  await items.nth(3).waitFor({ state: 'attached', timeout: 5000 });
  const paths = await items.evaluateAll(nodes => nodes.map(item => item.data.filePath), undefined, false);
  assert.deepEqual(new Set(paths), new Set([...contents.keys()].map(file => path.join(directory, file))));
  await history.goto('chrome://version/');
  const profile = path.dirname(await history.locator('#profile_path').textContent());
  assert.match(path.basename(profile), /^xhy-admin-chrome-/);
  await windows.closeAll();
  assert.equal(fs.existsSync(profile), false);
  for (const [name, expected] of contents) assert.equal(fs.readFileSync(path.join(directory, name), 'utf8'), expected);
});
