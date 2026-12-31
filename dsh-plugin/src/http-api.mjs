import { maskMobile } from './credentials.mjs';
import { parseLosslessJson } from './dpapi.mjs';

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  return parseLosslessJson(Buffer.concat(chunks).toString('utf8'));
}

// C6: web console exposes only redacted session metadata, catalog search, snapshots, ledger, and safe super-admin credential update dialog.
export function createApiHandler({ linuxWeb = false, catalog, credStore, authService, dialogs, ledger, chamberDirectory, workbenchSettings, workbenchSessions, openWorkbenchSession, entryKey }) {
  function listSessions(chamberQuery = '', offset = 0) {
    return credStore.listWorkbenchAdmin({ chamberQuery, offset });
  }

  return async function handle(req, res) {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname.replace(/^\/api\/xhy-admin/, '') || '/';
      const dialog = { windowId: req.headers?.['x-xhy-window'] };
      // C6, C34, C36: only the private instance supervisor can hand off an authenticated login.
      if (p === '/server-session') {
        res.setHeader('Cache-Control', 'no-store');
        if (!linuxWeb || !entryKey || req.method !== 'POST' || req.headers['x-xhy-entry'] !== entryKey) {
          return sendJson(res, 404, { error: 'Not Found' });
        }
        try {
          const { superId, token } = await readBody(req);
          if (req.aborted || res.destroyed) return;
          credStore.saveSuperSession({ superId, token }, { fromEntry: true });
          void chamberDirectory.sync({}, { allowRenew: false });
          dialogs?.superUpdated?.();
          return sendJson(res, 200, { ok: true });
        } catch {
          return sendJson(res, 403, { error: '个人实例未能确认或保存本次身份。' });
        }
      }
      if (linuxWeb && p === '/auth/open-admin') return sendJson(res, 404, { error: '请使用「开启会话」操作协会后台接口。' });
      if (linuxWeb && (p === '/auth/prompt-super' || p.startsWith('/auth/login-'))) {
        const controller = new AbortController();
        dialog.signal = controller.signal;
        res.once?.('close', () => { if (!res.writableEnded) controller.abort(); });
      }
      if (req.method === 'GET' && p === '/workbench-settings') {
        return sendJson(res, 200, workbenchSettings.load());
      }
      if (req.method === 'POST' && p === '/workbench-settings') {
        const settings = await readBody(req);
        if (typeof settings?.keepOpen !== 'boolean') {
          return sendJson(res, 400, { error: '请选择是否保持工作台开启。' });
        }
        return sendJson(res, 200, workbenchSettings.save(settings.keepOpen));
      }
      if (req.method === 'POST' && p === '/workbench-mobile') {
        res.setHeader('Cache-Control', 'no-store');
        if (!/^application\/json(?:;|$)/i.test(req.headers?.['content-type'])) {
          return sendJson(res, 415, { error: '请求格式无效。' });
        }
        // C6: never quote malformed input or encryption errors in the workbench.
        const body = await readBody(req).catch(() => null);
        if (!body) return sendJson(res, 400, { error: '请输入有效的手机号设置。' });
        try {
          return sendJson(res, 200, credStore.setWorkbenchMobile(body));
        } catch (error) {
          if (['INVALID_MOBILE', 'TARGET_REQUIRED', 'ASSOCIATION_CONFIRMATION_REQUIRED',
            'DEFAULT_MOBILE_REQUIRED', 'KEYCHAIN_UNAVAILABLE', 'LINUX_CREDENTIAL_UNAVAILABLE'].includes(error?.code)) throw error;
          return sendJson(res, 400, { error: '手机号未能保存，请检查本机凭证存储后重试。' });
        }
      }
      if (req.method === 'GET' && p === '/workbench-session') {
        const association = workbenchSessions.get(url.searchParams.get('sessionId'));
        return sendJson(res, 200, { association: association ? { shId: association.shId, chamberName: association.chamberName } : null });
      }
      if (req.method === 'POST' && p === '/workbench-session') {
        return sendJson(res, 200, await openWorkbenchSession(await readBody(req)));
      }
      if (p === '/overview' && (req.method === 'GET' || req.method === 'POST')) {
        const superStatus = credStore.superStatus();
        const superLogin = credStore.superLoginStatus();
        // C21: the GET after polling reads the completed directory without starting another sync.
        if (req.method === 'POST' && superStatus.present && (!superStatus.expired || superLogin?.enabled)) void chamberDirectory.sync(dialog);
        return sendJson(res, 200, {
          frontendVersion: catalog.frontendVersion,
          observedAt: catalog.observedAt,
          catalogRelease: catalog.catalogRelease,
          catalogTotal: catalog.total,
          super: superStatus,
          superLogin,
          maskedDefaultMobile: maskMobile(credStore.loadDefaultMobile()),
          admin: listSessions(),
          ...(linuxWeb ? { linuxWeb: true } : { mms: credStore.listMms({ includeExpired: true, limit: 50 }) }),
          directory: chamberDirectory.status(),
        });
      }
      if (req.method === 'GET' && p === '/admin-sessions') {
        const chamberQuery = url.searchParams.get('q') || '';
        const offset = Number(url.searchParams.get('offset'));
        return sendJson(res, 200, listSessions(chamberQuery, Number.isSafeInteger(offset) && offset >= 0 ? offset : 0));
      }
      if (p === '/chamber-directory' && (req.method === 'GET' || req.method === 'POST')) {
        if (req.method === 'POST') void chamberDirectory.sync(dialog);
        return sendJson(res, 200, chamberDirectory.status());
      }
      if (req.method === 'GET' && p === '/find') {
        const query = url.searchParams.get('q') || '';
        const domain = url.searchParams.get('domain') || '';
        const limit = Number(url.searchParams.get('limit') || 12);
        return sendJson(res, 200, catalog.find({ query, domain, limit }));
      }
      if (req.method === 'GET' && p === '/snapshots') {
        return sendJson(res, 200, { items: ledger.listSnapshots({ limit: 30 }) });
      }
      if (req.method === 'GET' && p === '/writes') {
        return sendJson(res, 200, { items: ledger.listWrites(30) });
      }
      // C6, C29: settings accept only a record reference and a command. No password is returned.
      if (req.method === 'POST' && p === '/auth/super-settings') {
        res.setHeader('Cache-Control', 'no-store');
        if (!/^application\/json(?:;|$)/i.test(req.headers?.['content-type'])) {
          return sendJson(res, 415, { error: '请求格式无效。' });
        }
        const { id, action } = await readBody(req).catch(() => null) ?? {};
        const account = authService.changeSuperLogin(id, action);
        return sendJson(res, 200, { ok: true, account });
      }
      if (dialogs && req.method === 'GET' && p === '/auth/dialogs') {
        return dialogs.connect(res);
      }
      if (dialogs && req.method === 'POST' && p === '/auth/dialogs') {
        res.setHeader('Cache-Control', 'no-store');
        if (!/^application\/json(?:;|$)/i.test(req.headers?.['content-type'])) {
          return sendJson(res, 415, { error: '请求格式无效。' });
        }
        try {
          dialogs.reply(dialog.windowId, await readBody(req));
        } catch {
          // C6: a JSON parse error may quote part of the supplied credential.
          return sendJson(res, 400, { error: '输入无效或请求已结束，请重新发起操作。' });
        }
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && p === '/auth/prompt-super') {
        const saved = await authService.updateSuperSession(dialog);
        return sendJson(res, 200, { ok: true, ...saved });
      }
      if (req.method === 'POST' && p === '/auth/login-directory') {
        const { chamber, shId } = await readBody(req);
        if (linuxWeb) return sendJson(res, 200, await authService.loginAdmin({ chamber, shId, confirmDefaultMobile: true }, dialog));
        const target = await chamberDirectory.resolveLoginTarget({ chamber, shId }, () => authService.ensureSuperSession(dialog));
        const result = await authService.loginAdmin({
          chamber: target.chamberName, shId: target.shId, confirmDefaultMobile: true,
        }, dialog);
        return sendJson(res, 200, result);
      }
      if (req.method === 'POST' && p === '/auth/open-admin') {
        const { chamber, shId, branchId, adminId } = await readBody(req);
        return sendJson(res, 200, await authService.openAdmin({ chamber, shId, branchId, adminId }, dialog));
      }
      if (req.method === 'POST' && p === '/auth/login-admin') {
        const { chamber, shId, branchId, adminId, mobile } = await readBody(req);
        const result = await authService.loginAdmin({ chamber, shId, branchId, adminId, mobile }, dialog);
        return sendJson(res, 200, result);
      }
      return sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || '请求失败', code: err?.code || 'ERROR' });
    }
  };
}
