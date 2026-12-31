import { loginScope } from './platform/index.mjs';
import { launchChrome } from './chrome.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { loginSuperWithPassword } from './super-login.mjs';
import { parseLosslessJson } from './dpapi.mjs';
import { ADMIN_ORIGIN, MMS_ORIGIN, signParams } from './sign.mjs';
import { adminSessionKey, maskMobile, normalizeMmsSession, publicMmsIdentity } from './credentials.mjs';
import { captureAdminPage, createAdminWindows } from './admin-windows.mjs';
import { attemptSlider, runAutoSlider } from './captcha-slider.mjs';

// C2, C6: fetch SMS code via super-admin without ever logging or returning the code.
export async function fetchSuperSmsCode(mobile, superSession, { fetcher = fetch, timeout = 30000, signal, onExpired = () => {} } = {}) {
  if (!/^1\d{10}$/.test(String(mobile || ''))) throw new Error('登录手机号必须为 11 位数字。');
  const params = { mobile: String(mobile) };
  let res;
  try {
    res = await fetcher(`${ADMIN_ORIGIN}/superAdmin/smsCode`, {
      method: 'POST',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: 'Bearer ' + superSession.token,
        Origin: ADMIN_ORIGIN,
        Referer: `${ADMIN_ORIGIN}/super/`,
        ...signParams(params),
      },
      body: new URLSearchParams(params).toString(),
    });
  } catch {
    throw new Error('超管短信验证码查询连接失败，未自动重试。');
  }
  if ([401, 556].includes(res.status)) {
    onExpired(superSession);
    throw Object.assign(new Error('超管凭证已过期，请更新超管授权凭证。'), { code: 'SUPER_EXPIRED' });
  }
  let data;
  try { data = parseLosslessJson(await res.text()); }
  catch { throw new Error('超管短信验证码接口未返回有效 JSON。'); }
  if ([401, 556].includes(Number(data?.errno))) {
    onExpired(superSession);
    throw Object.assign(new Error('超管凭证已过期，请更新超管授权凭证。'), { code: 'SUPER_EXPIRED' });
  }
  if (!res.ok || Number(data?.errno) !== 0) {
    throw new Error(`超管获取短信验证码失败（HTTP ${res.status}，errno=${data?.errno}）。`);
  }
  if (typeof data.data !== 'string' || !/^\d{4,12}$/.test(data.data)) {
    throw new Error('接口未返回有效数字验证码，请确认滑块已通过且短信已发送。');
  }
  return data.data;
}

async function captureMmsPage(page) {
  const url = new URL(page.url());
  if (url.origin !== MMS_ORIGIN || /^#\/login(?:[/?]|$)/.test(url.hash)) return null;
  const raw = await page.evaluate(() => {
    const vm = document.querySelector('#app')?.__vue__;
    const current = vm?.$store?.getters['identity/currentIdentity'];
    const ls = window.Vue?.ls;
    const token = ls?.get('authorization');
    if (!current?.shId || !current?.userId || !token) return null;
    const version = Array.from(document.scripts).map(s => s.src).find(s => s.includes('/mms-vue/'))?.match(/\/mms-vue\/([^/]+)\//)?.[1] || '';
    const user = current.userInfo?.memberUser || {};
    return {
      schema: 1,
      kind: 'mms',
      token,
      version,
      shId: current.shId,
      userId: current.userId,
      memberId: current.memberId,
      offerId: current.offerId,
      companyId: current.companyId,
      level: current.level,
      chamberName: current.chamberInfo?.name || '',
      username: user.username || '',
      userAgent: navigator.userAgent,
    };
  }, undefined, undefined, false);
  return normalizeMmsSession(raw);
}

export function createAuthService({
  credStore,
  verifyAdminOnline,
  verifyMmsOnline,
  fetcher = fetch,
  promptSuper,
  promptMobile = () => { throw Object.assign(new Error('缺少登录手机号，请指定 mobile 或先在工作台保存该协会的号码。'), { code: 'MOBILE_REQUIRED' }); },
  onSuperUpdated = () => {},
  onAdminUpdated = () => {},
  windowSignal,
  launchBrowser,
  sliderAttempt = attemptSlider,
  autoSlider = true,
  linuxWeb = false,
  resolveDirectoryTarget,
}) {
  const web = linuxWeb ? loginScope(windowSignal) : null;
  // C4, C6, C26, C29: tool calls carry only the originating tab. Keep passwords out of requests to the model.
  const origins = new AsyncLocalStorage();
  let renewal;
  const withDialog = (dialog, fn) => origins.run(dialog, fn);

  // C4, C5, C26, C29: automatic and manual attempts for the same account share the save, not a password.
  function saveWebLogin(input, dialog, options) {
    return web.superLogin(input, dialog, async signal => {
      if (options.expectedRevision !== undefined && options.expectedRevision !== credStore.superRevision()) {
        throw Object.assign(new Error('超管登录信息已变更，请刷新后再操作。'), { code: 'SUPER_CHANGED' });
      }
      const result = await loginSuperWithPassword(input, { launchBrowser, signal, sliderAttempt, autoSlider, web });
      signal.throwIfAborted();
      const saved = credStore.saveSuperSession(result, options);
      onSuperUpdated(dialog);
      return saved;
    });
  }

  async function updateSuperSession(dialog = {}, correcting) {
    if (!promptSuper) throw Object.assign(new Error('请在协会易工作台更新超管凭证。'), { code: 'SUPER_PROMPT_UNAVAILABLE' });
    if (web) {
      dialog = web.bind(dialog);
      credStore.checkStorage();
    }
    const account = credStore.superLoginStatus();
    const expectedRevision = web ? credStore.superRevision() : undefined;
    let webSaved;
    let remember;
    let sameAccount = false;
    const credential = await promptSuper({
      ...dialog, account, linuxWeb,
      login: async (input, signal) => {
        const entered = {
          username: typeof input?.username === 'string' ? input.username.trim() : '',
          mobile: typeof input?.mobile === 'string' ? input.mobile.trim() : '',
          password: input?.password,
        };
        if (account && (!entered.username || !entered.mobile)) {
          const saved = credStore.readSuperLogin(account.id);
          entered.username ||= saved.username;
          entered.mobile ||= saved.mobile;
        }
        const matching = correcting && entered.username === correcting.username && entered.mobile === correcting.mobile;
        if (web) {
          const owner = { ...dialog, signal: AbortSignal.any([dialog.signal, signal]),
            syncingDirectory: correcting && !matching ? false : dialog.syncingDirectory };
          webSaved = await saveWebLogin(entered, owner, { expectedRevision, remember: input?.remember === true ? entered : undefined });
          sameAccount = matching;
          return webSaved;
        }
        const result = await loginSuperWithPassword(entered, { launchBrowser, signal, sliderAttempt, autoSlider });
        sameAccount = matching;
        if (input?.remember === true) remember = entered;
        return result;
      },
    });
    dialog?.signal?.throwIfAborted();
    const saved = webSaved ?? credStore.saveSuperSession(credential, { remember, expectedId: account?.id ?? null, expectedRevision });
    if (correcting && !sameAccount) {
      if (!webSaved) onSuperUpdated({ ...dialog, syncingDirectory: false });
      throw Object.assign(new Error('超管身份已更新，请确认账号后重新发起原操作。'), { code: 'SUPER_CHANGED' });
    }
    if (!webSaved) onSuperUpdated(dialog);
    return saved;
  }

  async function renewAccount(account, dialog) {
    const { signal } = dialog;
    signal.throwIfAborted();
    const input = credStore.readSuperLogin(account.id);
    let result;
    try {
      if (web) {
        await saveWebLogin(input, dialog, { renewId: account.id });
        signal.throwIfAborted();
        return credStore.loadSuperSession();
      }
      // C6, C29: let the official page handle any interactive challenge during unattended renewal.
      result = await loginSuperWithPassword(input, { launchBrowser, signal, autoSlider: false });
    } catch (error) {
      signal.throwIfAborted();
      if (error.code !== 'SUPER_LOGIN_REJECTED') throw error;
      credStore.changeSuperLogin(account.id, 'reject');
      input.password = undefined;
      await updateSuperSession(dialog, { username: input.username, mobile: input.mobile });
      return credStore.loadSuperSession();
    }
    signal.throwIfAborted();
    credStore.saveSuperSession(result, { renewId: account.id });
    onSuperUpdated(dialog);
    return credStore.loadSuperSession();
  }

  // C4, C5, C24, C26, C29: concurrent callers share the first tab's attempt. MCP never opens a password store.
  async function renewSuperSession(dialog = origins.getStore() ?? {}) {
    if (!promptSuper) return null;
    const call = origins.getStore();
    if (renewal) {
      if (call) call.renewed = true;
      if (!web) return renewal.promise;
      if (credStore.superLoginStatus()?.id !== renewal.id) {
        throw Object.assign(new Error('超管身份已变更，请确认后重新操作。'), { code: 'SUPER_CHANGED' });
      }
      return web.follow(renewal.promise, web.bind(dialog).signal);
    }
    const account = credStore.superLoginStatus();
    if (!account?.enabled || account.rejected || !credStore.superStatus().expired) return null;
    if (web) dialog = web.bind(dialog);
    if (call?.renewed) throw new Error('新超管凭证未通过验证，已停止本次操作，请稍后重试。');
    if (call) call.renewed = true;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, dialog.signal, windowSignal?.(dialog.windowId)].filter(Boolean));
    const task = { controller, id: account.id };
    renewal = task;
    task.promise = renewAccount(account, { ...dialog, signal }).finally(() => {
      if (renewal === task) renewal = undefined;
    });
    return task.promise;
  }

  function changeSuperLogin(id, action) {
    if (!['forget', 'enable', 'disable'].includes(action)) throw new Error('请选择超管账号操作。');
    const account = credStore.changeSuperLogin(id, action);
    if (action !== 'enable') renewal?.controller.abort();
    return account;
  }

  async function ensureSuperSession(dialog) {
    try {
      return credStore.loadSuperSession();
    } catch (err) {
      if (err.code === 'SUPER_EXPIRED') {
        const renewed = await renewSuperSession(dialog);
        if (renewed) return renewed;
      }
      if (promptSuper && ['SUPER_NOT_FOUND', 'SUPER_EXPIRED', 'SUPER_INVALID'].includes(err.code)) {
        await updateSuperSession(dialog);
        return credStore.loadSuperSession();
      }
      throw err;
    }
  }

  const windows = web ? null : createAdminWindows(launchBrowser);
  const opening = new Map();

  async function openAdmin({ chamber, shId, branchId, adminId } = {}, dialog) {
    if (web) throw new Error('Linux Web 请用「开启会话」操作协会后台接口。');
    const target = { chamber, shId, branchId, adminId };
    let session;
    try {
      ({ session } = credStore.resolveAdminSession(target));
    } catch (error) {
      if (!['SESSION_EXPIRED', 'SESSION_REAUTH_REQUIRED'].includes(error.code)) throw error;
      ({ session } = credStore.resolveAdminSession({ ...target, allowExpired: true }));
    }
    const key = adminSessionKey(session);
    if (!opening.has(key)) {
      opening.set(key, showAdmin(session, dialog).finally(() => opening.delete(key)));
    }
    return opening.get(key);
  }

  // C2, C4: a failed network check is not evidence of expiration and must not trigger SMS.
  async function showAdmin(session, dialog) {
    const { chamberName, shId, branchId, adminId } = session;
    const relogin = () => loginAdmin({ chamber: chamberName, shId, branchId, adminId }, dialog);
    if (session.expired || session.reauthRequired) return relogin();
    // C2, C4: an open tab can still contain an identity after its server session has expired.
    try {
      await verifyAdminOnline(session);
    } catch (error) {
      if (error.code !== 'SESSION_EXPIRED') throw error;
      if (!credStore.expireAdminSession(session)) throw new Error('本机登录状态已变化，请刷新后再打开后台。');
      return relogin();
    }
    if (await windows.focus(session)) return { status: 'focused', identity: credStore.adminIdentity(session) };
    if (!session.currentIdentity || typeof session.currentIdentity !== 'object' || Array.isArray(session.currentIdentity)) return relogin();
    if (!await windows.restore(session)) return relogin();
    return { status: 'opened', identity: credStore.adminIdentity(session) };
  }

  // C4, C5, C33: bind to a saved identity or to an exact directory entry before starting Chrome.
  async function loginAdmin(target = {}, dialog = origins.getStore()) {
    if (!web) return performAdminLogin(target, dialog);
    dialog = web.bind(dialog);
    credStore.checkStorage();
    let identity;
    try {
      const { session } = credStore.resolveAdminSession({ ...target, allowExpired: true });
      if (target.chamber && target.chamber !== session.chamberName) throw new Error('请核对协会全称和编号。');
      if (!session.expired && !session.reauthRequired) {
        return { status: 'logged_in', identity: credStore.adminIdentity(session) };
      }
      identity = { shId: session.shId, branchId: session.branchId, adminId: session.adminId, chamber: session.chamberName };
    } catch (error) {
      if (error.code !== 'SESSION_NOT_FOUND' || !resolveDirectoryTarget || target.adminId || target.branchId) throw error;
      const chamber = String(target.chamber || '').trim();
      const shId = String(target.shId || '').trim();
      const matches = credStore.loadChamberDirectory()?.entries.filter(entry =>
        (!shId || entry.shId === shId) && (!chamber || entry.chamberName === chamber)) ?? [];
      if (matches.length !== 1) throw new Error('请在工作台核对协会全称和编号后重新登录。');
      identity = { shId: matches[0].shId, chamber: matches[0].chamberName };
    }
    const key = JSON.stringify(['admin', identity.shId, identity.branchId, identity.adminId]);
    return web.once(key, dialog, async bound => {
      if (!identity.adminId) await resolveDirectoryTarget(identity, () => ensureSuperSession(bound));
      bound.signal.throwIfAborted();
      return performAdminLogin({
        ...target, ...identity, confirmDefaultMobile: !identity.adminId || target.confirmDefaultMobile,
      }, bound);
    });
  }

  async function renewAdminSession(target) {
    const call = origins.getStore();
    if (!web || !call || call.adminRenewed) return null;
    const { session } = credStore.resolveAdminSession({ ...target, allowExpired: true });
    call.adminRenewed = true;
    const selected = { shId: session.shId, branchId: session.branchId, adminId: session.adminId, chamber: session.chamberName };
    await loginAdmin(selected, call);
    return credStore.resolveAdminSession(selected).session;
  }

  async function performAdminLogin({ chamber, shId, branchId, adminId, mobile, confirmDefaultMobile = false, verificationTimeoutMs = 5 * 60 * 1000, loginTimeoutMs = 10 * 60 * 1000 } = {}, dialog) {
    let targetChamber = chamber ? String(chamber).trim() : '';
    let targetShId = shId ? String(shId).trim() : '';
    if (!targetChamber && targetShId) {
      const existing = credStore.listAdmin({ shId: targetShId, includeExpired: true, limit: 1 }).items[0];
      if (existing?.chamberName) targetChamber = existing.chamberName;
    }
    if (!targetChamber) throw new Error('登录协会后台需要提供协会名称（chamber）。');

    let resolvedMobile = credStore.resolveMobileForChamber({ shId: targetShId, chamber: targetChamber, branchId, adminId, explicitMobile: mobile });
    if (resolvedMobile?.shId) targetShId = resolvedMobile.shId;
    if (!resolvedMobile || (confirmDefaultMobile && resolvedMobile.source === 'default-mobile' && !resolvedMobile.confirmed)) {
      const defaultMobile = resolvedMobile?.mobile;
      const entered = await promptMobile(targetChamber, { shId: targetShId, defaultMobileHint: maskMobile(defaultMobile) }, dialog);
      if (entered?.useDefault !== true || !defaultMobile) {
        const chosen = typeof entered === 'string' ? entered.trim() : '';
        if (!/^1\d{10}$/.test(chosen)) throw new Error('登录手机号必须为 11 位数字。');
        resolvedMobile = { mobile: chosen, source: 'dialog' };
      }
    }
    let superSession = await ensureSuperSession(dialog);

    const { browser, context, page, retain, close } = web ? await web.launch(dialog.signal, launchBrowser) : await windows.launch();
    try {
      await page.goto(`${ADMIN_ORIGIN}/console/#/login`, { waitUntil: 'domcontentloaded', timeout: 60000 });

      if (!await page.getByPlaceholder('请输入验证码', { exact: true }).filter({ visible: true }).count()) {
        await page.getByRole('button', { name: '验证码登录', exact: true }).filter({ visible: true }).click({ timeout: 30000 });
      }
      const form = page.locator('.sign-box').filter({ visible: true }).filter({ has: page.getByPlaceholder('请输入验证码', { exact: true }) });
      await form.waitFor({ state: 'visible', timeout: 30000 });

      const associationInput = form.getByPlaceholder('请输入协会名', { exact: true });
      const phoneInput = form.getByPlaceholder('请输入手机号', { exact: true });
      const codeInput = form.getByPlaceholder('请输入验证码', { exact: true });
      const sendBtn = form.getByText('获取验证码', { exact: true });
      const submitBtn = form.getByRole('button', { name: /^登\s*录$/ });

      await associationInput.fill(targetChamber, { timeout: 30000 });
      try {
        await phoneInput.fill(resolvedMobile.mobile, { timeout: 30000 });
      } catch {
        throw new Error('未能填写协会登录手机号，请检查登录页面后重试。');
      }
      await codeInput.fill('', { timeout: 30000 });

      const smsSentPromise = page.getByText('验证码已发送！', { exact: false })
        .waitFor({ state: 'visible', timeout: verificationTimeoutMs })
        .then(() => true, () => false);
      await sendBtn.click({ timeout: 30000 });

      const slider = autoSlider ? await runAutoSlider(page, sliderAttempt) : { status: 'disabled' };
      let smsSent;
      if (web) {
        if (autoSlider) {
          // C28, C35: one automatic attempt; end the Linux login unless the SMS confirmation is already visible.
          const sent = slider.status === 'sms-sent' ||
            await page.getByText('验证码已发送！', { exact: false }).isVisible().catch(() => false);
          if (!sent) throw web.verificationRequired();
          smsSent = true;
        } else {
          smsSent = await web.waitForLoginStep(page, smsSentPromise);
        }
      } else {
        smsSent = await smsSentPromise;
      }
      if (!smsSent) throw new Error('等待滑块验证通过并确认短信发送超时，已停止登录。');

      // C4: verify chamber and mobile inputs were not altered while waiting for slider verification.
      if (await associationInput.inputValue() !== targetChamber || await phoneInput.inputValue() !== resolvedMobile.mobile) {
        throw new Error('登录表单中的协会名或手机号已变化，已中止自动填码。');
      }

      let code, superSavedAt, superOwner;
      const readCode = () => fetchSuperSmsCode(resolvedMobile.mobile, superSession, {
        fetcher, signal: web ? dialog.signal : undefined,
        onExpired: current => {
          const expired = credStore.expireSuperSession(current);
          if (web && !expired) throw new Error('超管凭证已变更，请重新核对登录身份。');
        },
      });
      function checkOwner() {
        if (!web) return;
        dialog.signal.throwIfAborted();
        if (superOwner !== credStore.loadSuperSession().token) {
          throw new Error('超管凭证已变更，未保存协会登录结果。请核对身份后重新发起。');
        }
      }
      try {
        try {
          code = await readCode();
        } catch (err) {
          if (err.code !== 'SUPER_EXPIRED') throw err;
          superSession = await ensureSuperSession(dialog);
          code = await readCode();
        }
        superSavedAt = superSession.savedAt;
        if (web) superOwner = superSession.token;
        checkOwner();
        // C6: browser action failures may include the input value in their call log.
        try {
          await codeInput.fill(code, { timeout: 30000 });
        } catch {
          throw new Error('未能填写短信验证码，请检查登录页面后重试。');
        }
        await submitBtn.click({ timeout: 30000 });
      } finally {
        code = null;
        superSession = null;
      }

      const deadline = performance.now() + loginTimeoutMs;
      let previous = '';
      let stableSince = 0;
      let samples = 0;
      let preparation;
      let preparedKey;
      while (performance.now() < deadline) {
        if (!browser.isConnected() || page.isClosed()) throw new Error('登录窗口已关闭，未保存会话。');
        let candidate = null;
        try { candidate = await captureAdminPage(page); } catch {}
        const observed = performance.now();
        if (observed >= deadline) break;
        if (candidate) {
          const key = JSON.stringify(candidate);
          if (key !== previous) {
            stableSince = observed;
            samples = 0;
            previous = key;
          }
          samples++;
          const wrongChamber = targetShId && candidate.shId !== targetShId;
          const wrongBranch = branchId !== undefined && branchId !== '' && candidate.branchId !== String(branchId);
          const wrongAdmin = adminId !== undefined && adminId !== '' && candidate.adminId !== String(adminId);
          const identityKey = adminSessionKey(candidate);
          if (!wrongChamber && !wrongBranch && !wrongAdmin && identityKey && preparedKey !== identityKey) {
            preparedKey = identityKey;
            const { shId, branchId, adminId } = candidate;
            preparation = credStore.prepareAdminSave({ shId, branchId, adminId })
              .then(records => ({ records }), error => ({ error }));
          }
          // C2, C4: like the desktop login, require at least three identical observations over 800 ms.
          if (samples >= 3 && observed - stableSince >= 800) {
            if (wrongChamber) throw new Error(`登录后的协会 shId(${candidate.shId}) 与目标(${targetShId})不符，未保存。`);
            if (wrongBranch) throw new Error('登录后的分会身份与目标不符，未保存。');
            if (wrongAdmin) throw new Error('登录后的管理员身份与目标不符，未保存。');
            candidate.cookies = await context.cookies(`${ADMIN_ORIGIN}/admin/`);
            if (verifyAdminOnline) await verifyAdminOnline(candidate, { persistVersion: false, ...(web && { signal: dialog.signal }) });
            const prepared = await preparation;
            if (prepared?.error) throw prepared.error;
            if (!browser.isConnected() || page.isClosed()) throw new Error('登录窗口已关闭，未保存会话。');
            const after = await captureAdminPage(page);
            if (!after || JSON.stringify(after) !== key) throw new Error('身份在核验期间变化，未保存。');
            candidate.loginMobile = resolvedMobile.mobile;
            candidate.savedAt = new Date().toISOString();
            candidate.lastVerifiedAt = candidate.lastCheckedAt = candidate.savedAt;
            candidate.lastCheckStatus = 'valid';
            checkOwner();
            const saved = credStore.saveAdminSession(candidate, prepared?.records, resolvedMobile.source);
            if (web) onAdminUpdated(dialog);
            else retain(saved);
            return { status: 'logged_in', identity: credStore.adminIdentity(saved), superSavedAt, mobileSource: resolvedMobile.source, maskedMobile: maskMobile(resolvedMobile.mobile), slider };
          }
        } else {
          previous = '';
          samples = 0;
        }
        await new Promise(r => setTimeout(r, Math.min(200, Math.max(0, deadline - performance.now()))));
      }
      throw new Error('等待登录完成超时，未保存新会话。');
    } catch (error) {
      if (!web) await close().catch(() => {});
      if (web && dialog.signal.aborted) throw new Error('本次登录已取消。');
      throw error;
    } finally {
      if (web) await close();
    }
  }

  // C2, C4, C6: visible MMS login waits for slider verification before super-admin SMS fetch.
  async function loginMms({ shId, mobile, verificationTimeoutMs = 5 * 60 * 1000, loginTimeoutMs = 10 * 60 * 1000 } = {}, dialog) {
    if (web) throw new Error('Linux Web 不支持申请人登录。');
    if (!shId || !/^\d+$/.test(String(shId))) throw new Error('MMS 申请人登录需要有效的数字 shId。');
    const targetShId = String(shId);
    let resolvedMobile = credStore.resolveMobileForChamber({ shId: targetShId, explicitMobile: mobile });
    if (!resolvedMobile) {
      resolvedMobile = { mobile: await promptMobile('MMS 申请人', { shId: targetShId }, dialog), source: 'dialog' };
    }
    let superSession = await ensureSuperSession(dialog);
    const browser = await launchChrome({ headless: false, nativeDownloads: false }, launchBrowser);
    try {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${MMS_ORIGIN}/#/login?xhId=${targetShId}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => Array.from(document.querySelectorAll('*')).some(el => {
        const v = el.__vue__;
        return v && typeof v.clickGetVerifyCode === 'function' && Number(v.mmsLoginConfig) > 0;
      }), {}, { timeout: 30000 });

      const prep = await page.evaluate(({ m, id }) => {
        const v = Array.from(document.querySelectorAll('*')).map(el => el.__vue__).find(x => x && typeof x.clickGetVerifyCode === 'function');
        if (!v || String(v.xhId) !== id) return 'mismatch';
        if (!(Number(v.mmsLoginConfig) & 2)) return 'sms-disabled';
        v.activeName = '2';
        v.mobile = m;
        v.mobileCode = '';
        return 'ready';
      }, { m: resolvedMobile.mobile, id: targetShId }, undefined, false);
      if (prep !== 'ready') throw new Error(`MMS 登录页面状态不可用：${prep}`);

      const sentPromise = page.waitForFunction(({ m, id }) => {
        const v = Array.from(document.querySelectorAll('*')).map(el => el.__vue__).find(x => x && typeof x.clickGetVerifyCode === 'function');
        return Boolean(v && String(v.xhId) === id && v.mobile === m && v.mobileCountDown > 0);
      }, { m: resolvedMobile.mobile, id: targetShId }, { timeout: verificationTimeoutMs }).then(() => true, () => false);

      await page.evaluate(() => {
        const v = Array.from(document.querySelectorAll('*')).map(el => el.__vue__).find(x => x && typeof x.clickGetVerifyCode === 'function');
        v.clickGetVerifyCode();
      }, undefined, undefined, false);

      if (!await sentPromise) throw new Error('等待人工完成滑块并确认 MMS 短信发送超时。');

      let code;
      try {
        try {
          code = await fetchSuperSmsCode(resolvedMobile.mobile, superSession, { fetcher, onExpired: s => credStore.expireSuperSession(s) });
        } catch (err) {
          if (err.code !== 'SUPER_EXPIRED') throw err;
          superSession = await ensureSuperSession(dialog);
          code = await fetchSuperSmsCode(resolvedMobile.mobile, superSession, { fetcher, onExpired: s => credStore.expireSuperSession(s) });
        }
        await page.evaluate(async ({ m, id, c }) => {
          const v = Array.from(document.querySelectorAll('*')).map(el => el.__vue__).find(x => x && typeof x.clickLoginByVerifyCode === 'function');
          if (!v || String(v.xhId) !== id || v.mobile !== m) throw new Error('target changed');
          v.mobileCode = c;
          try { await v.clickLoginByVerifyCode(); } finally { v.mobileCode = ''; }
        }, { m: resolvedMobile.mobile, id: targetShId, c: code }, undefined, false);
      } finally {
        code = null;
        superSession = null;
      }

      const deadline = Date.now() + loginTimeoutMs;
      let previous = '';
      let stable = 0;
      while (Date.now() < deadline) {
        if (!browser.isConnected() || page.isClosed()) throw new Error('MMS 登录窗口已关闭，未保存会话。');
        let candidate = null;
        try { candidate = await captureMmsPage(page); } catch {}
        if (candidate) {
          const key = JSON.stringify(candidate);
          stable = key === previous ? stable + 1 : 0;
          previous = key;
          if (stable >= 2) {
            if (candidate.shId !== targetShId) throw new Error('MMS 登录协会与目标不符，未保存。');
            if (verifyMmsOnline) await verifyMmsOnline(candidate);
            // C4: the applicant can switch identities while the online check is running.
            const after = await captureMmsPage(page);
            if (!after || JSON.stringify(after) !== key) throw new Error('MMS 身份在核验期间变化，未保存会话。');
            candidate.loginMobile = resolvedMobile.mobile;
            candidate.savedAt = new Date().toISOString();
            const saved = credStore.saveMmsSession(candidate);
            return { status: 'logged_in', identity: publicMmsIdentity(saved), maskedMobile: maskMobile(resolvedMobile.mobile) };
          }
        } else {
          previous = '';
          stable = 0;
        }
        await new Promise(r => setTimeout(r, 800));
      }
      throw new Error('等待 MMS 登录超时，未保存新会话。请确认已在临时窗口完成登录并选定申请人身份。');
    } finally {
      await browser.close();
    }
  }

  return {
    promptSuper, updateSuperSession, loginAdmin, openAdmin, loginMms, ensureSuperSession,
    withDialog, renewSuperSession, renewAdminSession, changeSuperLogin,
    closeAdminWindows() {
      renewal?.controller.abort();
      origins.disable();
      return web ? web.dispose() : windows.closeAll();
    },
  };
}
