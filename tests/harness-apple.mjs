import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'patchright';

// C1 C6 T1: isolated, signed Desktop on a disposable Mac. No account or user workspace.
const [app, archive] = process.argv.slice(2);
const { GITHUB_ACTIONS, RUNNER_TEMP, DSH_HOME } = process.env;
if (GITHUB_ACTIONS !== 'true' || process.arch !== 'arm64' || process.platform !== 'darwin' ||
    DSH_HOME !== path.join(RUNNER_TEMP, 'xhy-harness') || fs.existsSync(DSH_HOME)) throw Error('C1: isolated runner required');
const profile = path.join(DSH_HOME, 'profiles/desktop/package.json');
const cli = path.join(app, 'Contents/Resources/runtime/cli/bin/dsh');
const executable = path.join(app, 'Contents/MacOS/DeepSeek Harness');
const env = { ...process.env, DEEPSEEK_API_KEY: 'offline-ui-fixture-no-model-calls' };
async function desktop(visit) {
  const child = spawn(executable, ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'], {
    env, stdio: ['ignore', 'ignore', 'pipe'],
  });
  const exit = once(child, 'exit');
  let endpoint;
  child.stderr.on('data', data => {
    const url = String(data).match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/);
    if (url) endpoint = url[1];
  });
  let browser;
  try {
    for (let i = 0; !endpoint && i < 160 && child.exitCode === null; i++) await sleep(250);
    if (!endpoint) throw Error('C1: Desktop did not offer its local test endpoint');
    browser = await chromium.connectOverCDP(endpoint, { timeout: 15000 }).catch(() => null);
    if (!browser) throw Error('C1: could not attach to fresh Desktop');
    for (let i = 0; i < 120; i++) {
      const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith('dsh-app://app/'));
      if (page && fs.existsSync(profile)) {
        await visit(page);
        return;
      }
      await sleep(500);
    }
    throw Error('C1: Desktop profile or window unavailable');
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
    await Promise.race([exit, sleep(8000, null, { ref: false })]);
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await browser?.close().catch(() => {});
  }
}

await desktop(async page => {
  await page.locator('button').first().waitFor({ state: 'visible', timeout: 70000 });
  console.log('C1: official desktop initialized');
});
execFileSync(cli, ['plugin', '--profile', 'desktop', 'add', archive], { timeout: 150000, stdio: 'inherit' });
console.log('C9: installed local archive through Desktop CLI');
await desktop(async page => {
  const panel = page.locator('.xhy-workbench:visible').first();
  const button = re => page.getByRole('button', { name: re }).first();
  for (let i = 0; i < 55 && !await panel.isVisible(); i++) {
    await sleep(1000);
    const item = page.getByText('协会易工作台', { exact: true }).first();
    if (await item.isVisible()) { await item.click({ timeout: 4000 }); continue; }
    const action = button(/^(Open right sidebar|打开右侧边栏|More tools|更多工具|Configure later|稍后配置|Continue|继续|Get started|开始设置|Skip|跳过|Got it|知道了|Open app|进入应用)$/i);
    if (await action.isVisible()) {
      await action.click({ timeout: 3000 }).catch(() => {});
      continue;
    }
    if (i === 8 || i === 30 || i === 52) {
      const names = await page.locator('button:visible').evaluateAll(nodes => nodes.map(el => el.ariaLabel || el.innerText).filter(Boolean).slice(0, 35));
      console.log('C1: setup controls', names.filter(n => /^[\p{L} .…+]+$/u.test(n) && n.length < 48));
    }
  }
  if (!await panel.isVisible()) throw Error('C1: could not open workbench from sidebar');
  await panel.getByRole('button', { name: '刷新会话' }).click({ timeout: 6000 });
  await panel.getByText('暂无已保存的协会会话。').waitFor({ timeout: 10000 });
  await panel.getByRole('button', { name: '接口搜索', exact: true }).click();
  await panel.getByLabel('搜索协会易接口').fill('会员列表');
  await panel.getByRole('button', { name: '搜索接口', exact: true }).click();
  await panel.locator('li').first().waitFor({ timeout: 10000 });
  console.log('C1 C21: opened workbench, refreshed empty profile, searched member list and saw results');
  // C2 C6 T1: verify the desktop button opens its native prompt. Never enter or save a credential.
  const frontmost = () => execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
    "ObjC.import('AppKit'); ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.executableURL.path)"],
    { encoding: 'utf8' }).trim();
  await page.bringToFront();
  assert.ok(frontmost() !== '/usr/bin/osascript');
  await panel.getByRole('button', { name: '更新超管凭证' }).click({ timeout: 6000 });
  for (let i = 0; i < 25; i++) {
    await sleep(250);
    if (frontmost() === '/usr/bin/osascript') {
      console.log('C2 C6: the desktop workbench opened its native super credential prompt');
      return;
    }
  }
  throw Error('C2: no native prompt after clicking the workbench button');
});
