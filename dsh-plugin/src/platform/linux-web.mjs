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
  // C5, C26, C35: leaving a waiting tab cancels only its wait. The first tab owns the browser.
  async function follow(job, signal) {
    signal.throwIfAborted();
    const cancelled = Promise.withResolvers();
    const stop = () => cancelled.reject(Object.assign(new Error('本次登录已取消。'), { code: 'USER_CANCELLED' }));
    signal.addEventListener('abort', stop, { once: true });
    try {
      return await Promise.race([job, cancelled.promise]);
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }
  function once(key, dialog, run) {
    const bound = bind(dialog);
    const active = pending.get(key);
    if (active) return follow(active, bound.signal);
    const job = Promise.resolve().then(() => {
      bound.signal.throwIfAborted();
      return run(bound);
    }).finally(() => pending.delete(key));
    pending.set(key, job);
    return job;
  }
  // C4, C5, C6, C29: only the owner submits and saves its own form. Waiters receive a receipt.
  function superLogin({ username, mobile }, dialog, run) {
    return once(JSON.stringify(['super', username, mobile]), dialog, async bound => {
      const timeout = AbortSignal.timeout(300000);
      const signal = AbortSignal.any([bound.signal, timeout]);
      try {
        return await run(signal);
      } catch (error) {
        if (timeout.aborted && !bound.signal.aborted) {
          throw Object.assign(new Error('超管登录超时，原凭证已保留。'), { code: 'LOGIN_TIMEOUT' });
        }
        throw error;
      }
    });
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
  return { bind, once, follow, superLogin, launch, dispose, waitForLoginStep, verificationRequired };
}
