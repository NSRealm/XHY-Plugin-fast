import { createHash } from 'node:crypto';

const PAGE_SIZE = 1000;

function credentialScope(session) {
  return createHash('sha256').update(session.token).digest('hex');
}

function invalidDirectory() {
  return Object.assign(new Error('协会名单数据不完整。'), { code: 'DIRECTORY_INCOMPLETE' });
}

async function readSuperDirectory(http, session, signal, onExpired) {
  const entries = new Map();
  let expected;
  // C21: each non-final page must add unique associations toward the server's total.
  for (let page = 1; ; page++) {
    signal.throwIfAborted();
    const response = await http.dispatchRaw({
      service: 'super', method: 'GET', routePath: '/superAdmin/chamber/list',
      params: { shId: 1, page, limit: PAGE_SIZE, chamberName: '' },
      session, signal, timeoutMs: 20000, onExpired, directorySync: true,
    });
    const { total, list } = response.data ?? {};
    const count = typeof total === 'string' && /^\d+$/.test(total) ? Number(total) : total;
    if (!Array.isArray(list) || !Number.isSafeInteger(count) || count < 0) {
      throw invalidDirectory();
    }
    expected ??= count;
    if (expected !== count) throw invalidDirectory();
    for (const row of list) {
      const shId = String(row?.shId ?? row?.id ?? '');
      const chamberName = typeof row?.name === 'string' ? row.name.trim() : '';
      if (!/^\d+$/.test(shId) || !chamberName || chamberName.length > 200 || /[\u0000-\u001f]/.test(chamberName) || entries.has(shId)) {
        throw invalidDirectory();
      }
      entries.set(shId, { shId, chamberName });
    }
    if (entries.size === expected) return [...entries.values()];
    if (!list.length || entries.size > expected) throw invalidDirectory();
  }
}

export function createChamberDirectory({ credStore, http, renewSuperSession }) {
  let active = null;
  let errorMessage = '';

  function status() {
    const cached = credStore.loadChamberDirectory();
    return {
      state: active ? 'syncing' : errorMessage ? 'failed' : cached ? 'ready' : 'idle',
      count: cached?.entries.length ?? 0,
      error: errorMessage,
    };
  }

  async function runSync(job, session, dialog, allowRenew) {
    const read = current => readSuperDirectory(http, current, job.controller.signal, () => credStore.expireSuperSession(current));
    try {
      let entries;
      if (session) {
        try { entries = await read(session); }
        catch (error) {
          if (error.code !== 'SUPER_EXPIRED' || !allowRenew || active !== job) throw error;
        }
      }
      // C4, C21, C29: a renewed token has its own scope. Restart at page one and never mix two directories.
      if (!entries) {
        job.renewing = true;
        const renewed = await renewSuperSession?.({ ...dialog, signal: job.controller.signal, syncingDirectory: true });
        if (!renewed) throw Object.assign(new Error(), { code: 'SUPER_EXPIRED' });
        if (active !== job) return false;
        job.renewing = false;
        session = renewed;
        job.scope = credentialScope(session);
        entries = await read(session);
      }
      if (active !== job) return false;
      const saved = credStore.saveChamberDirectory({ schema: 1, scope: job.scope, entries }, session);
      if (!saved) errorMessage = '超管凭证已变更，请重新同步协会名单。';
      return saved;
    } catch (err) {
      if (active === job) {
        if (err?.code === 'SUPER_EXPIRED') errorMessage = '超管凭证已过期，请更新凭证后同步协会名单。';
        else if (err?.code === 'VERIFICATION_REQUIRED') errorMessage = err.message;
        else if (job.renewing) errorMessage = '超管重登未完成，请重试或在「管理账号」中更新登录信息。';
        else errorMessage = '协会名单同步失败，请重试。';
      }
      return false;
    } finally {
      if (active === job) active = null;
    }
  }

  function sync(dialog, { allowRenew = true } = {}) {
    let session;
    try {
      session = credStore.loadSuperSession();
    } catch (error) {
      if (active?.renewing && error.code === 'SUPER_EXPIRED') return active.completion;
      if (error.code !== 'SUPER_EXPIRED' || !allowRenew || !renewSuperSession || !credStore.superLoginStatus()?.enabled) {
        active?.controller.abort();
        active = null;
        errorMessage = ['LINUX_CREDENTIAL_UNAVAILABLE', 'KEYCHAIN_UNAVAILABLE'].includes(error.code) ? error.message : '请先更新超管凭证，再同步协会名单。';
        return Promise.resolve(false);
      }
    }
    const scope = session ? credentialScope(session) : null;
    if (active && active.scope === scope) return active.completion;
    active?.controller.abort();
    const job = { scope, controller: new AbortController() };
    active = job;
    errorMessage = '';
    job.completion = runSync(job, session, dialog, allowRenew);
    return job.completion;
  }

  // C4: match both values on the chosen card before any browser login starts.
  function requireTarget(cached, { shId, chamber }) {
    const entry = cached?.entries.find(row => row.shId === String(shId ?? '').trim());
    if (!entry || entry.chamberName !== String(chamber ?? '').trim()) {
      throw Object.assign(new Error('协会名称和编号未能同时核对，请刷新会话并重新确认目标协会。'), {
        code: 'ASSOCIATION_CONFIRMATION_REQUIRED',
      });
    }
    return entry;
  }

  async function resolveLoginTarget(target, ensureSuperSession) {
    const cached = credStore.loadChamberDirectory();
    requireTarget(cached, target);
    const session = await ensureSuperSession();
    if (cached.scope !== credentialScope(session) && !await sync()) {
      throw new Error('请先同步当前超管凭证对应的协会名单，再登录该协会。');
    }
    const currentDirectory = credStore.loadChamberDirectory();
    if (currentDirectory?.scope !== credentialScope(credStore.loadSuperSession())) {
      throw new Error('超管凭证已变更，请重新同步协会名单。');
    }
    return requireTarget(currentDirectory, target);
  }

  return { sync, status, resolveLoginTarget };
}
