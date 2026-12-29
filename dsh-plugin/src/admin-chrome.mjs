import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { prepareDpapiBatch } from './dpapi.mjs';

const require = createRequire(import.meta.url);

// C1, C23: use the installed Google Chrome, including per-user Windows installs.
function chromeExecutable() {
  const candidates = process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    : [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
      .filter(Boolean).map(root => path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  const executable = candidates.find(existsSync);
  if (!executable) throw Object.assign(new Error('未找到 Google Chrome。'), { code: 'CHROME_NOT_FOUND' });
  return executable;
}

// C6, C32: keep CDP on inherited pipes. Chrome sends NUL-delimited UTF-8, including split filenames.
function chromePipe(child) {
  const [,,, input, output] = child.stdio;
  let pending = '', closed = false, onclose, onmessage;
  function close() {
    if (closed) return;
    closed = true;
    input.destroy();
    output.destroy();
    onclose?.();
  }
  function receive(chunk) {
    const parts = (pending + chunk).split('\0');
    pending = parts.pop();
    for (const part of parts) {
      let message;
      try { message = JSON.parse(part); } catch { return close(); }
      onmessage?.(message);
    }
  }
  const transport = {
    send(message) {
      if (closed) throw new Error('Chrome 已关闭。');
      input.write(JSON.stringify(message) + '\0');
    },
    close,
    set onclose(callback) {
      onclose = callback;
      if (closed && callback) queueMicrotask(callback);
    },
    set onmessage(callback) {
      onmessage = callback;
      output.off('data', receive);
      if (callback) output.on('data', receive);
    },
  };
  output.setEncoding('utf8');
  input.on('error', close);
  output.on('error', close);
  output.once('close', close);
  child.once('error', close);
  child.once('exit', close);
  return transport;
}

// C4, C6, C19, C32: each association gets a private temporary profile. Chrome owns its
// downloads and history, so closing the profile never removes the downloaded files.
export async function launchAdminChrome({ headless }) {
  const executable = chromeExecutable();
  const root = path.resolve(os.tmpdir());
  const profile = await mkdtemp(path.join(root, 'xhy-admin-chrome-'));
  async function removeProfile() {
    if (path.dirname(profile) !== root || !path.basename(profile).startsWith('xhy-admin-chrome-')) throw new Error();
    await rm(profile, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
  let child, cleanup;
  try {
    if (process.platform === 'win32') await prepareDpapiBatch([{ action: 'acl', directory: profile }]);
    await mkdir(path.join(profile, 'Default'));
    await writeFile(path.join(profile, 'Default', 'Preferences'), JSON.stringify({
      download: { prompt_for_download: false },
      credentials_enable_service: false,
      profile: { password_manager_enabled: false },
      autofill: { profile_enabled: false, credit_card_enabled: false },
    }), { mode: 0o600 });
    child = spawn(executable, [
      '--user-data-dir=' + profile, '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled', ...(headless ? ['--headless=new'] : []), 'about:blank',
    ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    const exited = new Promise(resolve => { child.once('exit', resolve); child.once('error', resolve); });
    cleanup = exited.then(removeProfile);
    cleanup.catch(() => {});
    const browser = await require('patchright').chromium.connectOverCDP(chromePipe(child), {
      noDefaults: true, isLocal: true, timeout: 15000,
    });

    // C6, C32: disconnecting CDP alone does not close the owned Chrome process.
    const disconnect = browser.close.bind(browser);
    let closing;
    async function shutdown() {
      const timer = setTimeout(() => child.kill(), 5000);
      try {
        if (browser.isConnected()) {
          const request = browser.newBrowserCDPSession().then(session => session.send('Browser.close'));
          await Promise.race([request.catch(() => {}), exited]);
        }
        await exited;
      } finally {
        clearTimeout(timer);
        await disconnect().catch(() => {});
        await cleanup;
      }
    }
    browser.close = () => closing ??= shutdown();
    browser.once('disconnected', () => { void browser.close().catch(() => {}); });
    return browser;
  } catch (error) {
    child?.kill();
    await (cleanup ?? removeProfile()).catch(() => {});
    throw error;
  }
}
