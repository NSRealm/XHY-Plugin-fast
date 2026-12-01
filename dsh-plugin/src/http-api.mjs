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
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// C6, C8: web console exposes only redacted session metadata, catalog search, snapshots, ledger, and safe super-admin credential update dialog.
export function createApiHandler({ catalog, credStore, authService, ledger }) {
  return async function handle(req, res) {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname.replace(/^\/api\/xhy-admin/, '') || '/';
      if (req.method === 'GET' && p === '/overview') {
        return sendJson(res, 200, {
          frontendVersion: catalog.frontendVersion,
          observedAt: catalog.observedAt,
          catalogTotal: catalog.total,
          super: credStore.superStatus(),
          admin: credStore.listAdmin({ includeExpired: true, limit: 50 }),
          mms: credStore.listMms({ includeExpired: true, limit: 50 }),
        });
      }
      if (req.method === 'GET' && p === '/admin-sessions') {
        const chamberQuery = url.searchParams.get('q') || '';
        return sendJson(res, 200, credStore.listAdmin({ chamberQuery, includeExpired: true, limit: 30 }));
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
      if (req.method === 'POST' && p === '/auth/prompt-super') {
        const entered = authService.promptSuper();
        const saved = credStore.saveSuperSession(entered);
        return sendJson(res, 200, { ok: true, ...saved });
      }
      if (req.method === 'POST' && p === '/auth/login-admin') {
        const { chamber, shId, branchId, adminId, mobile } = await readBody(req);
        const result = await authService.loginAdmin({ chamber, shId, branchId, adminId, mobile });
        return sendJson(res, 200, result);
      }
      return sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || '请求失败', code: err?.code || 'ERROR' });
    }
  };
}
