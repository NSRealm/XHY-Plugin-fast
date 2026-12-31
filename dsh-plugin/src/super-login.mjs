import { launchChrome } from './chrome.mjs';
import { activateChromeWindow } from './admin-windows.mjs';
import { ADMIN_ORIGIN } from './sign.mjs';
import { attemptSlider, runAutoSlider } from './captcha-slider.mjs';
import { mainWorldRead } from './frame-reader.mjs';
import { parseLosslessJson } from './dpapi.mjs';

const LOGIN_URL = ADMIN_ORIGIN + '/superAdmin/chamber/login';
const BACKGROUND_WAIT_MS = 8000;

// C6, C27: only fixed messages can leave this login attempt. Chrome errors can include form values.
export class SuperLoginError extends Error {}

// C4, C6, C31: this Chrome instance owns exactly one isolated login context. Create its window minimized before navigation.
async function openBackgroundPage(context) {
  const cdp = await context.browser().newBrowserCDPSession();
  try {
    const { browserContextIds } = await cdp.send('Target.getBrowserContexts');
    if (browserContextIds.length !== 1) throw new Error();
    const [page, { targetId }] = await Promise.all([
      context.waitForEvent('page', { timeout: 10000 }),
      cdp.send('Target.createTarget', {
        url: 'about:blank', browserContextId: browserContextIds[0],
        newWindow: true, background: true, focus: false, windowState: 'minimized',
      }),
    ]);
    const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget', { targetId });
    if (bounds.windowState !== 'minimized') {
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
    }
    return page;
  } catch {
    throw new SuperLoginError('无法在后台打开超管登录窗口，请检查 Chrome 后重试。');
  } finally {
    await cdp.detach().catch(() => {});
  }
}

// C5, C28, C29, C31: a pending network request is not a reason to raise Chrome. Only show a visible verification on the existing page.
async function showPendingVerification(browser, page, observed, pending, web) {
  if (!pending()) return;
  const verification = page.locator('iframe[src*=".captcha."]:visible, iframe[id*="captcha" i]:visible, iframe[title*="验证"]:visible').first();
  await Promise.race([
    observed,
    verification.waitFor({ state: 'visible', timeout: 30000 }).catch(() => {}),
  ]);
  if (!pending()) return;
  const visible = await verification.isVisible();
  if (!pending()) return;
  if (visible && web) throw web.verificationRequired();
  if (!visible) throw new SuperLoginError('超管登录未能加载验证页面，请稍后重试。');
  try {
    await activateChromeWindow(browser, page.context(), page, pending);
  } catch {
    if (pending()) await page.bringToFront();
  }
}

async function waitForCaptchaWidget(page, { signal, timeout = 30000, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const deadline = Date.now() + timeout;
  while (!page.isClosed() && Date.now() < deadline) {
    signal?.throwIfAborted();
    try {
      if (await mainWorldRead(page, 'typeof TencentCaptcha === "function" || typeof window.TencentCaptcha === "function"')) return true;
    } catch {}
    await wait(100);
  }
  return false;
}

// C4, C6, C13, C29, C34, C36: preserve the Java Long primary key. userId and shId do not identify an operator.
export async function readSuperLogin(response, { username, mobile }, web) {
  const result = web ? parseLosslessJson(await response.text()) : await response.json();
  if (result?.errno !== 0 && result?.errno !== '0') {
    if (String(result?.errno) === '-1' && /^找不到管理员信息[,，]仔细检查账号密码手机号[。！!]?$/.test(result.errmsg)) {
      throw Object.assign(new SuperLoginError('超管账号、手机号或密码有误，请核对后重新输入。'), { code: 'SUPER_LOGIN_REJECTED' });
    }
    throw new SuperLoginError('登录未通过，请稍后重试。原登录信息已保留。');
  }
  const { chamber, token } = result.data ?? {};
  if ((chamber?.username && chamber.username !== username) || (chamber?.mobile && chamber.mobile !== mobile)) {
    throw new SuperLoginError('返回的超管身份与登录账号不一致，未保存凭证。');
  }
  if (typeof token !== 'string' || !token.trim() || /^Bearer$/i.test(token.trim()) || /[\r\n]/.test(token)) {
    throw new SuperLoginError('登录结果中没有有效的超管凭证，请重新登录。');
  }
  const id = chamber?.id;
  const superId = typeof id === 'string' || Number.isSafeInteger(id) ? String(id) : '';
  return { token, ...(web && /^[1-9]\d*$/.test(superId) && { superId }) };
}

// C4, C6, C27: use the official password form, its interactive verification and its single login POST.
export async function loginSuperWithPassword(input, {
  launchBrowser, signal, sliderAttempt = attemptSlider, autoSlider = true, web,
} = {}) {
  const username = typeof input?.username === 'string' ? input.username.trim() : '';
  const mobile = typeof input?.mobile === 'string' ? input.mobile.trim() : '';
  const password = input?.password;
  if (!username || !/^1\d{10}$/.test(mobile) || typeof password !== 'string' || !password) {
    throw new SuperLoginError('请输入超管账号、11 位手机号和密码。');
  }
  signal.throwIfAborted();
  const browser = await launchChrome({ headless: Boolean(web), nativeDownloads: false }, launchBrowser);
  let closing;
  const close = () => closing ??= browser.close().catch(() => {});
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    const context = await browser.newContext({ viewport: null });
    const page = web ? await context.newPage() : await openBackgroundPage(context);
    await page.goto(ADMIN_ORIGIN + '/super/#/login', { waitUntil: 'domcontentloaded' });
    await page.locator('input[type="password"]:visible').waitFor();
    if (!await waitForCaptchaWidget(page, { signal })) {
      throw new SuperLoginError('超管登录页验证组件未加载完成，请检查网络后重试或改用粘贴凭证。');
    }
    signal.throwIfAborted();
    // C6: check the document and fill together. Never pass the password to locator logging.
    const ready = await page.evaluate(({ origin, username, mobile, password }) => {
      if (location.origin !== origin || location.pathname !== '/super/' || !/^#\/login(?:[/?]|$)/.test(location.hash)) return false;
      const visible = Array.from(document.querySelectorAll('input')).filter(el => el.getClientRects().length);
      const user = visible.find(el => el.placeholder === '请输入用户名');
      const phone = visible.find(el => /^请输入手机号码?$/.test(el.placeholder));
      const secret = visible.find(el => el.type === 'password');
      if (!user || !phone || !secret) return false;
      for (const [field, value] of [[user, username], [phone, mobile], [secret, password]]) {
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return true;
    }, { origin: ADMIN_ORIGIN, username, mobile, password });
    if (!ready) throw new SuperLoginError('未找到超管密码登录表单，请重新打开或改用粘贴凭证。');
    signal.throwIfAborted();
    let requestSeen = false;
    const requestPromise = page.waitForRequest(req => req.method() === 'POST' && req.url() === LOGIN_URL && req.frame() === page.mainFrame(),
      { timeout: 300000 });
    const observed = requestPromise.then(() => {
      requestSeen = true;
      return true;
    }, () => false);
    signal.throwIfAborted();
    await page.getByRole('button', { name: '登录', exact: true }).click();
    let slider = { status: autoSlider ? 'pending' : 'disabled' };
    if (autoSlider) {
      // C28, C31, C35: attempt once in both modes. Linux ends a failed attempt; the minimized desktop window surfaces for manual completion.
      let timer;
      const attempt = runAutoSlider(page, sliderAttempt, {
        focusWindow: false,
        isConfirmed: () => requestSeen,
        waitForConfirmed: () => observed,
        confirmedStatus: 'confirmed',
      }).then(result => { slider = result; });
      if (web) {
        await Promise.race([attempt, observed]);
      } else {
        try {
          const deadline = new Promise(resolve => { timer = setTimeout(resolve, BACKGROUND_WAIT_MS); });
          await Promise.race([attempt, observed, deadline]);
        } finally {
          clearTimeout(timer);
        }
      }
    }
    await showPendingVerification(browser, page, observed, () => !requestSeen && !signal.aborted && !page.isClosed(), web);
    const request = await requestPromise;
    const form = new URLSearchParams(request.postData());
    if (form.get('shId') !== '0' || form.get('username') !== username || form.get('mobile') !== mobile) {
      throw new SuperLoginError('登录信息与弹窗中的超管账号不一致，未保存凭证。');
    }
    const response = await request.response();
    if (!response?.ok()) throw new SuperLoginError('超管登录请求未成功，请重新登录。');
    const result = await readSuperLogin(response, { username, mobile }, web);
    signal.throwIfAborted();
    return { ...result, slider };
  } catch (error) {
    if (error instanceof SuperLoginError || error.code === 'VERIFICATION_REQUIRED') throw error;
    throw new SuperLoginError('超管登录窗口已关闭或登录未完成，请重新登录。');
  } finally {
    signal.removeEventListener('abort', close);
    await close();
  }
}
