import { launchChrome } from '../chrome.mjs';

// C26, C35: end the attempt instead of leaving an invisible page waiting for a person.
export function verificationRequired() {
  return Object.assign(new Error('本次登录未完成，需要人工验证。Linux Web 暂不支持人工验证，登录浏览器已关闭。'),
    { code: 'VERIFICATION_REQUIRED' });
}

export async function waitForLoginStep(page, completed) {
  const challenge = page.locator('iframe[src*=".captcha."]:visible, iframe[id*="captcha" i]:visible, iframe[title*="验证"]:visible').first();
  return Promise.race([
    completed,
    challenge.waitFor({ state: 'visible', timeout: 0 }).then(() => { throw verificationRequired(); }, () => false),
  ]);
}

// C5, C26, C34, C35: each host instance owns its in-flight logins, never a persistent dashboard.
export function createLoginScope(windowSignal) {
  const lifetime = new AbortController();
  const pending = new Map();
  function bind(dialog = {}) {
    const owner = windowSignal?.(dialog.windowId);
    if (windowSignal && (!owner || owner.aborted)) throw new Error('无法确认发起登录的页面，请在原页面重试。');
    const signal = AbortSignal.any([lifetime.signal, owner, dialog.signal].filter(Boolean));
    signal.throwIfAborted();
    return { ...dialog, signal };
  }
  function once(key, dialog, run) {
    const bound = bind(dialog);
    const active = pending.get(key);
    if (active) return active;
    const job = Promise.resolve().then(() => run(bound)).finally(() => pending.delete(key));
    pending.set(key, job);
    return job;
  }
  // C4, C29: do not share manually entered credentials or save another tab's password.
  function manualLogin(dialog, attempt, run) {
    if (pending.has('manual')) throw new Error('已有超管登录正在进行，请等待本次登录结束。');
    return once('manual', { ...dialog, signal: AbortSignal.any([dialog.signal, attempt]) }, run);
  }
  async function launch(signal, launchBrowser) {
    signal.throwIfAborted();
    const browser = await launchChrome({ headless: true, nativeDownloads: false }, launchBrowser);
    let closing;
    const close = () => {
      signal.removeEventListener('abort', close);
      return closing ??= browser.close().catch(() => {});
    };
    signal.addEventListener('abort', close, { once: true });
    try {
      signal.throwIfAborted();
      const context = await browser.newContext();
      const page = await context.newPage();
      return { browser, context, page, close };
    } catch (error) {
      await close();
      throw error;
    }
  }
  async function dispose() {
    lifetime.abort();
    await Promise.allSettled(pending.values());
  }
  return { bind, once, manualLogin, launch, dispose, waitForLoginStep, verificationRequired };
}
