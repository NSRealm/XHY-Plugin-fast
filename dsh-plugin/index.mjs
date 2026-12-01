import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatalogIndex } from './src/catalog.mjs';
import { createCredentialStore } from './src/credentials.mjs';
import { createWriteLedger } from './src/ledger.mjs';
import { createWorkbenchSettings } from './src/workbench-settings.mjs';
import { createWorkbenchSessions } from './src/workbench-sessions.mjs';
import { createHttpExecutor } from './src/client-http.mjs';
import { createAuthService } from './src/auth-login.mjs';
import { createChamberDirectory } from './src/chamber-directory.mjs';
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
  const workbenchSettings = createWorkbenchSettings({ stateDir });
  const workbenchSessions = createWorkbenchSessions({ credStore, stateDir: ledger.stateDir });
  const http = createHttpExecutor({ credStore, catalog, ledger, fetcher });
  const chamberDirectory = createChamberDirectory({ credStore, http });
  const authService = createAuthService({
    credStore,
    fetcher,
    promptSuper,
    promptMobile,
    onSuperUpdated: () => { void chamberDirectory.sync(); },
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
  return { catalog, credStore, ledger, http, authService, workflows, chamberDirectory, workbenchSettings, workbenchSessions };
}

export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console;
  const runtime = createRuntime({
    credRoot: config?.credRoot,
    stateDir: config?.stateDir,
    catalogFile: config?.catalogFile,
  });
  let openWorkbenchSession;
  const apiHandler = createApiHandler({ ...runtime, openWorkbenchSession: request => {
    if (!openWorkbenchSession) throw new Error('当前 Harness 无法开启协会易会话。');
    return openWorkbenchSession(request);
  } });

  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessions', 'sessionController', 'workspaceRegistry'], scoped => {
      scoped.effect(() => {
        const restoreSessionCreation = runtime.workbenchSessions.protectOrdinaryDrafts(scoped);
        openWorkbenchSession = request => runtime.workbenchSessions.open(request, scoped);
        return () => {
          openWorkbenchSession = undefined;
          restoreSessionCreation();
        };
      }, 'xhy-admin: start association session');
    });

    let requestApproval;
    let askUser;
    ctx.inject(['userQuestions'], scoped => {
      scoped.effect(() => {
        askUser = req => scoped.userQuestions.ask(req);
        return () => { askUser = undefined; };
      }, 'xhy-admin: association selection');
    });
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
        askUser: req => askUser?.(req),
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
      scoped.systemPrompt.section({
        name: 'xhy-admin', order: 60, interpolate: false,
        text({ agent }) {
          const association = runtime.workbenchSessions.get(agent?.id);
          if (!association) return SYSTEM_NOTE;
          return `${SYSTEM_NOTE}\n本会话默认协会编号 shId=${association.shId}。用户省略协会时，协会易工具会使用所选协会和管理员身份。用户明确指定协会或身份时，按其要求传入选择条件。`;
        },
      });
    });
  }
}

export { createXhyTools, createApiHandler };
