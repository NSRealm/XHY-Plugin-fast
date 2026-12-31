import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostMode } from './src/platform/index.mjs';
import { createCatalogIndex } from './src/catalog.mjs';
import { installCatalogDelivery } from './src/catalog-delivery.mjs';
import { createCredentialStore } from './src/credentials.mjs';
import { createWriteLedger } from './src/ledger.mjs';
import { createWorkbenchSettings } from './src/workbench-settings.mjs';
import { createWorkbenchSessions } from './src/workbench-sessions.mjs';
import { createHttpExecutor } from './src/client-http.mjs';
import { createAuthDialogs } from './src/auth-dialogs.mjs';
import { createAuthService } from './src/auth-login.mjs';
import { createChamberDirectory } from './src/chamber-directory.mjs';
import { createWorkflowService } from './src/workflows.mjs';
import { createXhyTools } from './src/tools.mjs';
import { createApiHandler } from './src/http-api.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const name = 'xhy-admin';
export const inject = [];

// C1: concise fallback prompt note; all tools remain fully self-contained even if host omits systemPrompt injection.
const COMMON_NOTE = '用 xhy_find 发现协会易操作：参数齐全的已知工作流直接执行；不知道操作时用任务原话 query 并传 includeDetails=true 取紧凑用法（可附结构化筛选 page/entity/action/channel，关注易混区分 distinguishFrom），需要时再用 ops 批量取详情；仍缺项可传 mode="pages" 按后台真实菜单页定位或按细分 domain 取全表，最后才显式传 mode="index"。无参看域概览。查小程序页面路径用 workflow.miniapp.resolve_page，离线浏览用 xhy_find(mode="miniapp")。看 entryReview 核对必填参数、扫码人身份和前序步骤，依赖前页的入口不能独立出码。为指定页面出码直接用 workflow.miniapp.generate_qrcode，query 传页面名，具体内容用 itemName 或 pageParams，方形码用 codeType=qrcode，返回多个候选时先让用户选定。投票评选按 voteName、题目按 questionName、选项按 optionName，可单传或组合，无需 query 或编号。题目打开所属评选页，选项直达详情，路径不加 .html。域表外存时用 read 从缺少的首行分段补齐，每页从实际返回的末行加一续读，按原序核对同一选择请求中的域名、catalogRev 和完整条数。补不齐时报告域名、预期条数及原因。字段池按 fieldGuide 区分源池与业务表单，删除前先只读核对影响。后端未匹配入口按 frontendUsage 与 alternative（current 为当前页面做法须按说明传参，related 仅供分辨）核对，不套用其他业务同名接口。仅供发现的接口待核实，已迁移接口按替代 ID 取详情。相互独立的只读查询可在同一步提交；需要全量数据时由工具分页并核对 complete/stopReason，会员名单核对用 xhy_workflow(workflow.member.reconcile)。遇到缺页、身份歧义或证据冲突时说明具体问题，不扩大查询范围。xhy_read 支持分页、多步串联、本地表格及对高危对象自动签发带类型句柄（handles）；字段删除、管理员/单位管理员、审批组增量维护与轮播渠道变更优先用 xhy_workflow 单义安全工作流（workflow.field.* / admin.* / company_admin.transfer / approval_group.* / carousel.*）；直调 xhy_write 写入前自动留存改前快照并按 writeCheck 传 task 和查询回执（可附 targetHandle/personHandle/intentSpec）；';
const LINUX_NOTE = COMMON_NOTE + 'Linux Web 仅支持超管和协会后台。用 xhy_auth 管理凭证，登录会自动尝试一次滑块验证，仍未通过或需要人工验证时停止，不重复登录。使用 xhy_workflow 执行目录内的业务流程。';
const SYSTEM_NOTE = COMMON_NOTE + 'xhy_auth 管理凭证，协会后台登录与超管账号密码登录自动尝试滑块验证，未通过时人工完成；xhy_workflow 运行组合与安全流程。任职名单导入用 workflow.offer.import，按证书编号更新图片用 workflow.cert.update_images，项目申报搭建、MMS 测试、Word 导出分别用 workflow.declaration.project、.test、.export，stage=help 查看输入，按原 runId 继续。官网搭建先 site.inspect(view="design")，自主绘制行业 SVG，用 site.local_preview 看图反复精修，通过后再写入，最后 site.preview 检查真实官网。';

export function createRuntime({ mode, credRoot, stateDir, catalogFile, fetcher, protectFn, temporarySuperToken, promptSuper, promptMobile, onSuperUpdated, onAdminUpdated, windowSignal, launchBrowser, COS, sliderAttempt, autoSlider, webOwner } = {}) {
  const linuxWeb = mode === 'linux-web';
  const catalog = createCatalogIndex(catalogFile, { linuxWeb });
  const credStore = createCredentialStore({
    credRoot,
    legacyPrivateDir: path.join(ROOT_DIR, '.private'),
    webOwner: linuxWeb ? webOwner : undefined,
    protectFn,
    temporarySuperToken,
  });
  // C34: a personal Linux credential root also owns sessions, settings, receipts and snapshots.
  if (linuxWeb && stateDir === undefined) stateDir = path.join(credStore.credRoot, 'dsh-state');
  const ledger = createWriteLedger({ stateDir });
  const workbenchSettings = createWorkbenchSettings({ stateDir });
  const workbenchSessions = createWorkbenchSessions({ credStore, stateDir: ledger.stateDir });
  const renewSuperSession = promptSuper && temporarySuperToken === undefined
    ? dialog => authService.renewSuperSession(dialog) : undefined;
  const http = createHttpExecutor({ credStore, catalog, ledger, fetcher, COS, renewSuperSession, linuxWeb,
    renewAdminSession: linuxWeb ? target => authService.renewAdminSession(target) : undefined,
  });
  const chamberDirectory = createChamberDirectory({ credStore, http, renewSuperSession });
  const authService = createAuthService({
    credStore, linuxWeb, resolveDirectoryTarget: chamberDirectory.resolveLoginTarget,
    fetcher,
    promptSuper,
    promptMobile,
    onAdminUpdated,
    windowSignal,
    onSuperUpdated: dialog => {
      if (!dialog?.syncingDirectory) void chamberDirectory.sync(dialog, { allowRenew: false });
      onSuperUpdated?.(dialog);
    },
    launchBrowser,
    sliderAttempt,
    autoSlider,
    verifyAdminOnline: http.verifyAdminOnline,
    verifyMmsOnline: async s => {
      const { data } = await http.dispatchRaw({
        service: 'mms',
        method: 'GET',
        encoding: 'query',
        routePath: '/mms/my/userInfo',
        params: { shId: s.shId, userId: s.userId, memberId: s.memberId === '0' ? '' : s.memberId, offerId: s.offerId === '0' ? '' : s.offerId },
        session: s,
        onExpired: () => {},
      });
      if (String(data?.memberUser?.shId) !== s.shId || String(data?.memberUser?.id) !== s.userId) {
        throw new Error('MMS 在线核验未能确认当前协会和申请人身份，未保存会话。');
      }
    },
  });
  const workflows = createWorkflowService({ http, ledger, catalog, linuxWeb, credRoot: credStore.credRoot, fetcher, COS, launchBrowser });
  return { linuxWeb, catalog, credStore, ledger, http, authService, workflows, chamberDirectory, workbenchSettings, workbenchSessions };
}

// C6, C36: retain the supervisor key in this plugin only. Child tools must not inherit it.
let webEntryKey;
export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console;
  const mode = hostMode('dsh');
  const webOwner = mode === 'linux-web' ? process.env.XHY_WEB_OWNER_ID : undefined;
  if (webOwner && process.env.XHY_WEB_ENTRY_KEY) {
    webEntryKey = process.env.XHY_WEB_ENTRY_KEY;
    delete process.env.XHY_WEB_ENTRY_KEY;
  }
  const dialogs = createAuthDialogs(ctx, { linuxWeb: mode === 'linux-web' });
  ctx.effect?.(() => dialogs.dispose, 'xhy-admin: Harness login dialogs');
  const runtime = createRuntime({
    mode,
    webOwner,
    ...(webOwner && { autoSlider: false }),
    promptSuper: dialogs.promptSuper,
    promptMobile: dialogs.promptMobile,
    onSuperUpdated: dialogs.superUpdated,
    onAdminUpdated: dialogs.adminUpdated,
    windowSignal: dialogs.windowSignal,
    credRoot: config?.credRoot,
    stateDir: config?.stateDir,
    catalogFile: config?.catalogFile,
  });
  let openWorkbenchSession;
  ctx.effect?.(() => runtime.authService.closeAdminWindows, 'xhy-admin: association browser windows');
  const apiHandler = createApiHandler({
    ...runtime, dialogs,
    entryKey: webOwner && webEntryKey,
    openWorkbenchSession: request => {
      if (!openWorkbenchSession) throw new Error('当前 Harness 无法开启协会易会话。');
      return openWorkbenchSession(request);
    },
  });

  if (typeof ctx.inject === 'function') {
    const requestIndex = installCatalogDelivery(ctx, runtime.catalog);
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

    let getAttachments;
    ctx.inject(['attachments'], scoped => {
      scoped.effect(() => {
        getAttachments = () => scoped.get('attachments');
        return () => { getAttachments = undefined; };
      }, 'xhy-admin: preview image attachments');
    });

    ctx.inject(['tools'], scoped => {
      const tools = createXhyTools({
        ...runtime,
        dialogWindowFor: dialogs.windowFor,
        requestApproval: req => requestApproval?.(req) ?? 'unavailable',
        askUser: req => askUser?.(req),
        requestIndex,
        getAttachments: () => getAttachments?.(),
      });
      for (const tool of tools) scoped.tools.register(tool);
      logger.info?.(`xhy-admin: registered ${tools.length} tools (${runtime.catalog.total} catalog operations)`);
    });

    ctx.inject(['webServer'], scoped => {
      if (scoped.webServer.registerUpgrade) {
        scoped.effect(() => dialogs.registerSocket(scoped.webServer), 'xhy-admin: web dialog channel');
      }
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
          const note = runtime.linuxWeb ? LINUX_NOTE : SYSTEM_NOTE;
          if (!association) return note;
          return `${note}\n本会话默认协会编号 shId=${association.shId}。用户省略协会时，协会易工具会使用所选协会和管理员身份。用户明确指定协会或身份时，按其要求传入选择条件。`;
        },
      });
    });
  }
}

export { SYSTEM_NOTE, createXhyTools, createApiHandler };
