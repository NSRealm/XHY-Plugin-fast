// Raw JSON Schema ToolDefinitions registered onto DeepSeek Harness `ctx.tools`.
// Follows @deepseek-ai/dsh-tools ToolDefinition contract (packages/core/tools/src/contracts.ts)
// with zero runtime peer-dependency lock-in and strict progressive disclosure (6 meta-tools for 202 ops).
import {
  REPO_ROOT,
  getOperationSchema,
  listDomainOperations,
  listDomains,
  listLocalSessionsRedacted,
  resolveFrameworkInfo,
} from './runtime.mjs';

function asJsonText(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

export function createXhyTools({ taskStore, repoRoot = REPO_ROOT }) {
  return [
    {
      name: 'xhy_domains',
      description: '列出协会易（XHY）全部标准业务域插件（11 个域 / 202 项操作）及 @xhy/framework 运行状态。第 0 级发现入口。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => asJsonText(value),
      },
      isParallelSafe: () => true,
      timeoutMs: 15000,
      async execute(_args, exec) {
        exec?.signal?.throwIfAborted?.();
        return {
          framework: resolveFrameworkInfo(repoRoot),
          ...listDomains(repoRoot),
        };
      },
    },
    {
      name: 'xhy_ops',
      description: '列出指定协会易业务域的操作摘要（支持按 read/write、分组或关键词筛选）。第 1 级发现入口。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['domain'],
        properties: {
          domain: {
            type: 'string',
            description: '业务域 ID（activity/album/article/article-convert/cert/invoice/journal/member/person/questionnaire/site）',
          },
          effect: {
            type: 'string',
            enum: ['read', 'write'],
            description: '可选：按只读（read）或写入（write）筛选',
          },
          group: { type: 'string', description: '可选：按操作分组筛选' },
          search: { type: 'string', description: '可选：按操作 ID 或摘要关键词模糊筛选' },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => asJsonText(value),
      },
      isParallelSafe: () => true,
      timeoutMs: 15000,
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        return listDomainOperations(String(args.domain), {
          effect: args.effect,
          group: args.group,
          search: args.search,
        }, repoRoot);
      },
    },
    {
      name: 'xhy_op_schema',
      description: '展开单个协会易操作的完整输入/输出 JSON Schema、身份要求与限额。第 2 级按需发现入口。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['domain', 'operation'],
        properties: {
          domain: { type: 'string', description: '业务域 ID' },
          operation: { type: 'string', description: '操作 ID（例如 list、migrate、records.remove）' },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => asJsonText(value),
      },
      isParallelSafe: () => true,
      timeoutMs: 15000,
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        return getOperationSchema(String(args.domain), String(args.operation), repoRoot);
      },
    },
    {
      name: 'xhy_sessions',
      description: '只读查看本机 Windows DPAPI 已缓存的协会易管理会话标识（shId/branchId/adminId/协会名）及超管凭据就绪状态；绝不输出令牌或密钥。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => asJsonText(value),
      },
      isParallelSafe: () => true,
      timeoutMs: 20000,
      async execute(_args, exec) {
        exec?.signal?.throwIfAborted?.();
        return listLocalSessionsRedacted(repoRoot);
      },
    },
    {
      name: 'xhy_task_submit',
      description: '通过 @xhy/framework 原生隔离执行器提交一个协会易业务任务。只读操作直接执行；写操作默认返回预检提示，必须显式传入 submit=true 才实际提交执行。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['domain', 'operation', 'input'],
        properties: {
          domain: { type: 'string', description: '业务域 ID' },
          operation: { type: 'string', description: '操作 ID' },
          input: { type: 'object', additionalProperties: true, description: '符合该操作 inputSchema 的完整输入 JSON 对象' },
          identity: { type: 'object', additionalProperties: true, description: '可选：显式指定执行身份（association/super）；省略时自动从 input.target/identity 推导' },
          submit: { type: 'boolean', description: '写操作安全闸门：设为 true 才真正提交写任务；默认 false 仅预览阻断' },
          readonly: { type: 'boolean', description: '设为 true 时锁定只读 Profile（allowEffects=["externalRead"]），框架层硬拦截所有写入' },
          submissionId: { type: 'string', description: '可选：幂等提交键' },
          waitMs: { type: 'integer', description: '可选：最多等待毫秒数（0-30000，默认 5000）以便快速任务直接返回终态' },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => asJsonText(value),
        presentationMeta: (_args, value) => ({
          kind: 'xhy-task-submit',
          executed: Boolean(value?.executed),
          preview: Boolean(value?.preview),
          domain: value?.domain ?? value?.task?.domain ?? null,
          operation: value?.operation ?? value?.task?.operation ?? null,
          taskId: value?.task?.taskId ?? value?.accepted?.taskId ?? null,
          status: value?.task?.status ?? value?.accepted?.status ?? (value?.preview ? 'preview' : null),
          businessWriteAccepted: Boolean(value?.task?.businessWriteAccepted),
          acceptedWriteCount: Number(value?.task?.acceptedWriteCount ?? 0),
          unresolvedEffects: Number(value?.task?.unresolvedEffects ?? 0),
        }),
      },
      isParallelSafe: () => false,
      timeoutMs: 120000,
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        return taskStore.submitTask({
          domain: String(args.domain),
          operation: String(args.operation),
          input: args.input,
          identity: args.identity,
          submit: args.submit === true,
          readonly: args.readonly === true,
          submissionId: args.submissionId,
          waitMs: args.waitMs === undefined ? 5000 : Number(args.waitMs),
          signal: exec?.signal,
        });
      },
    },
    {
      name: 'xhy_task_status',
      description: '查询、取消或只读核验恢复（reconcile）已提交的协会易隔离任务，返回状态、写回执（effects）、businessWriteAccepted 警示、产物与输出。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['taskId'],
        properties: {
          taskId: { type: 'string', description: '任务 taskId 或任务 runDir 绝对路径' },
          action: {
            type: 'string',
            enum: ['status', 'cancel', 'reconcile'],
            description: '动作：status（默认只读查询）、cancel（协作取消）、reconcile（只读核验恢复，绝不重发写入）',
          },
        },
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => asJsonText(value),
        presentationMeta: (_args, value) => ({
          kind: 'xhy-task-status',
          taskId: value?.taskId ?? null,
          domain: value?.domain ?? null,
          operation: value?.operation ?? null,
          status: value?.status ?? null,
          cleanupStatus: value?.cleanupStatus ?? null,
          businessWriteAccepted: Boolean(value?.businessWriteAccepted),
          acceptedWriteCount: Number(value?.acceptedWriteCount ?? 0),
          unresolvedEffects: Number(value?.unresolvedEffects ?? 0),
        }),
      },
      isParallelSafe: args => (args?.action ?? 'status') === 'status',
      timeoutMs: 60000,
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        const action = args.action ?? 'status';
        if (action === 'cancel') return taskStore.cancelTask(String(args.taskId), { signal: exec?.signal });
        if (action === 'reconcile') return taskStore.reconcileTask(String(args.taskId), { signal: exec?.signal });
        return taskStore.getTaskStatus(String(args.taskId), { signal: exec?.signal });
      },
    },
  ];
}
