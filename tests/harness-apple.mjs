import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { createRuntime } from '../dsh-plugin/index.mjs';
import { localCredRoot } from '../dsh-plugin/src/dpapi.mjs';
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

  // C1 C2 C6 T1: use the installed plugin in the real renderer. No secrets, model calls or SMS.
  await page.bringToFront();
  page.setDefaultTimeout(12000);
  const update = panel.getByRole('button', { name: '更新超管凭证' });
  const dialog = name => page.getByRole('dialog', { name, exact: true });
  const superDialog = dialog('更新超管凭证');
  const password = superDialog.getByLabel('超管授权凭证', { exact: true });
  const mobileDialog = dialog('确认登录手机号');
  const phone = mobileDialog.getByLabel('登录手机号', { exact: true });
  const file = path.join(localCredRoot(), 'super-session.dpapi');
  assert.equal(fs.existsSync(file), false);
  await update.click();
  await superDialog.waitFor();
  assert.equal(await password.getAttribute('type'), 'password');
  assert.equal(await superDialog.getAttribute('aria-modal'), 'true');
  await superDialog.getByRole('button', { name: '加密保存' }).click();
  await superDialog.getByRole('alert').waitFor();
  await password.fill('offline-cancelled');
  await password.press('Escape');
  await superDialog.waitFor({ state: 'detached' });
  await panel.getByText(/已取消输入/).waitFor();
  assert.equal(fs.existsSync(file), false);
  console.log('C1 C2 C6: Harness password masking, blank check, Escape and no write on cancellation passed');

  // C2 C6 T1: no saved number or credential. Cancel before the browser can launch.
  const chamber = '离线验收协会';
  const shId = '123';
  const login = page.evaluate(async target => {
    const result = await fetch('/api/xhy-admin/auth/login-admin', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target),
    });
    return (await result.json()).code;
  }, { chamber, shId });
  await phone.fill('123');
  await phone.press('Enter');
  await mobileDialog.getByRole('alert').waitFor();
  await phone.fill('13900000002');
  await phone.press('Enter');
  await superDialog.waitFor();
  assert.equal(await password.inputValue(), '');
  await superDialog.getByRole('button', { name: '取消' }).click();
  assert.equal(await login, 'USER_CANCELLED');
  assert.equal(fs.existsSync(file), false);
  console.log('C2 C6: Harness validates phone, Enter opens a fresh password dialog and Cancel stops login');

  // C2 C6 T1: non-ByteString marker cannot be sent as an HTTP header by fetch.
  const marker = '离线验收专用';
  assert.throws(() => new Headers({ Authorization: 'Bearer ' + marker }), TypeError);
  await update.click();
  await password.fill('Bearer ' + marker);
  await superDialog.getByRole('button', { name: '加密保存' }).click();
  await superDialog.waitFor({ state: 'detached' });
  await panel.getByText('有效', { exact: true }).first().waitFor();
  assert.ok(!fs.readFileSync(file).includes(Buffer.from(marker)));
  const runtime = createRuntime({
    stateDir: path.join(RUNNER_TEMP, 'xhy-offline-state'),
    fetcher: async () => Response.json({ errno: 0, data: { total: 1, list: [{ id: shId, name: chamber }] } }),
  });
  assert.ok(runtime.credStore.loadSuperSession().token === marker);
  assert.ok(!(await panel.innerText()).includes(marker));
  console.log('C2 C6: saved via Harness, read back with macOS Keychain in a separate process, no plaintext in file or workbench');

  // C2 C4 C21 T1: seed one offline directory entry and a masked default, then use the real sidebar.
  assert.equal(await runtime.chamberDirectory.sync(), true);
  const hint = runtime.credStore.saveDefaultMobile('13900000001');
  await panel.getByRole('button', { name: '已保存会话', exact: true }).click();
  await panel.getByRole('button', { name: '刷新会话' }).click();
  await panel.getByText(chamber, { exact: true }).click();
  await mobileDialog.getByText('默认号码 ' + hint).waitFor();
  assert.ok(!(await mobileDialog.innerText()).includes('13900000001'));
  assert.equal(await phone.inputValue(), '');
  assert.ok(await mobileDialog.getByRole('button', { name: '使用默认号码' }).isEnabled());
  await mobileDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await mobileDialog.waitFor({ state: 'detached' });
  await panel.getByText(/已取消输入/).waitFor();
  assert.equal(runtime.credStore.loadDefaultMobile(), '13900000001');
  console.log('C2 C4 C6 C21: clicked offline association, masked default and close button passed, no SMS');
});
