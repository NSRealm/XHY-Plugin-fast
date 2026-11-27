// DeepSeek Harness (.dsh-plugin) Host Entry for XHY Admin Tools (11 domains / 202 native isolated ops).
// Uses optional nested `ctx.inject(...)` fibers so headless, CLI, and Web compositions
// all degrade cleanly without blocking unrelated services.
import { REPO_ROOT } from './src/runtime.mjs';
import { XhyTaskStore, resolveDefaultDataDir } from './src/task-store.mjs';
import { createXhyTools } from './src/tools.mjs';
import { createApiHandler, createSseHub } from './src/http-api.mjs';

export const name = 'xhy-admin';
// Keep root inject empty so this plugin works across headless, CLI, and Web profiles.
export const inject = [];

const SYSTEM_PROMPT_NOTE = [
  '已挂载协会易（XHY）原生隔离域插件（11 域 / 202 项操作）。',
  '按两级渐进发现调用：`xhy_domains` -> `xhy_ops` -> `xhy_op_schema` -> `xhy_task_submit` / `xhy_task_status`；',
  '先用 `xhy_sessions` 核对本机会话与目标协会（shId/branchId/adminId）；',
  '写操作默认受保护，仅在用户明确授权并核对目标后才传 `submit: true`；',
  '若 `xhy_task_status` 返回 `businessWriteAccepted: true` 或 `needsReview`，先核查 `acceptedWrites` / `reconcile`，严禁盲目重试写入。',
].join(' ');

export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console;
  const repoRoot = typeof config?.repoRoot === 'string' && config.repoRoot ? config.repoRoot : REPO_ROOT;
  const dataDir = typeof config?.dataDir === 'string' && config.dataDir ? config.dataDir : resolveDefaultDataDir();

  const sseHub = createSseHub();
  const taskStore = new XhyTaskStore({
    dataDir,
    repoRoot,
    onChange: ev => sseHub.broadcast(ev),
  });
  const apiHandler = createApiHandler({ taskStore, sseHub, repoRoot });

  ctx.effect?.(() => () => sseHub.close(), 'xhy-admin: sse hub');

  // 1. Model-facing progressive-disclosure tools (6 meta-tools for 202 operations)
  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools'], scoped => {
      const tools = createXhyTools({ taskStore, repoRoot });
      for (const tool of tools) {
        scoped.tools.register(tool);
      }
      logger.info?.(`xhy-admin: registered ${tools.length} progressive-disclosure tools`);
    });

    // 2. Web UI Task Console API & live SSE stream (`/api/xhy-admin`)
    ctx.inject(['webServer'], scoped => {
      const server = scoped.webServer;
      scoped.effect(() => server.register({
        kind: 'prefix',
        path: '/api/xhy-admin',
        auth: 'required',
        handler: apiHandler,
      }), 'xhy-admin: api routes');
      scoped.effect(() => server.register({
        kind: 'exact',
        path: '/api/xhy-admin/events',
        auth: 'required',
        handler: apiHandler,
      }), 'xhy-admin: events stream');
      logger.info?.('xhy-admin: task console API mounted at /api/xhy-admin');
    });

    // 3. Concise model guidance section (opportunistic — omitted cleanly if systemPrompt absent)
    ctx.inject(['systemPrompt'], scoped => {
      if (typeof scoped.systemPrompt?.section === 'function') {
        scoped.systemPrompt.section('xhy-admin', () => SYSTEM_PROMPT_NOTE, { order: 60 });
      }
    });
  }
}

export { createXhyTools, createApiHandler, createSseHub, XhyTaskStore };
