import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatalogIndex } from './src/catalog.mjs';
import { createCredentialStore } from './src/credentials.mjs';
import { createWriteLedger } from './src/ledger.mjs';
import { createHttpExecutor } from './src/client-http.mjs';
import { createAuthService } from './src/auth-login.mjs';
import { createWorkflowService } from './src/workflows.mjs';
import { createXhyTools } from './src/tools.mjs';
import { createApiHandler } from './src/http-api.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const name = 'xhy-admin';
export const inject = [];

// C1: concise fallback prompt note; all tools remain fully self-contained even if host omits systemPrompt injection.
const SYSTEM_NOTE = '协会易插件已就绪（5工具）：用 xhy_find 1跳查1931+接口与工作流；xhy_read 直接按 chamber/shId 只读查询、分页聚合或串联；xhy_write 执行修改（可逆自动留改前快照后完成，不可逆或未知操作须人工确认）；xhy_auth 管理协会/超管/MMS凭证（滑块由人工手动完成）；xhy_workflow 运行统计/SSL/上传/文章转换/快照还原。';

export function createRuntime({ credRoot, stateDir, catalogFile, fetcher, protectFn, promptSuper, promptMobile, launchBrowser, COS } = {}) {
  const catalog = createCatalogIndex(catalogFile);
  const credStore = createCredentialStore({
    credRoot,
    legacyPrivateDir: path.join(ROOT_DIR, '.private'),
    protectFn,
  });
  const ledger = createWriteLedger({ stateDir });
  const http = createHttpExecutor({ credStore, catalog, ledger, fetcher });
  const authService = createAuthService({
    credStore,
    fetcher,
    promptSuper,
    promptMobile,
    launchBrowser,
    verifyAdminOnline: s => http.dispatchRaw({
      service: 'admin',
      method: 'GET',
      encoding: 'query',
      routePath: '/chamber_admin/getAdminByUserId',
      params: { userId: s.adminId },
      session: s,
      onExpired: () => {},
    }),
    verifyMmsOnline: s => http.dispatchRaw({
      service: 'mms',
      method: 'GET',
      encoding: 'query',
      routePath: '/mms/my/userInfo',
      params: { shId: s.shId, userId: s.userId, memberId: s.memberId === '0' ? '' : s.memberId, offerId: s.offerId === '0' ? '' : s.offerId },
      session: s,
      onExpired: () => {},
    }),
  });
  const workflows = createWorkflowService({ http, ledger, fetcher, COS });
  return { catalog, credStore, ledger, http, authService, workflows };
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console;
  const runtime = createRuntime({
    credRoot: config?.credRoot,
    stateDir: config?.stateDir,
    catalogFile: config?.catalogFile,
  });
  const apiHandler = createApiHandler(runtime);

  if (typeof ctx.inject === 'function') {
    let requestApproval;
    ctx.inject(['approval'], scoped => {
      scoped.effect(() => {
        requestApproval = req => scoped.approval.request(req);
        return () => { requestApproval = undefined; };
      }, 'xhy-admin: approvals');
    });

    ctx.inject(['tools'], scoped => {
      const tools = createXhyTools({
        ...runtime,
        requestApproval: req => requestApproval?.(req) ?? 'unavailable',
      });
      for (const tool of tools) scoped.tools.register(tool);
      logger.info?.(`xhy-admin: registered ${tools.length} tools (${runtime.catalog.total} catalog operations)`);
    });

    ctx.inject(['webServer'], scoped => {
      scoped.effect(() => scoped.webServer.register({
        kind: 'prefix',
        path: '/api/xhy-admin',
        auth: 'required',
        handler: apiHandler,
      }), 'xhy-admin: web api');
    });

    ctx.inject(['systemPrompt'], scoped => {
      if (typeof scoped.systemPrompt?.section === 'function') {
        scoped.systemPrompt.section('xhy-admin', () => SYSTEM_NOTE, { order: 60 });
      }
    });
  }
}

export { createXhyTools, createApiHandler };
