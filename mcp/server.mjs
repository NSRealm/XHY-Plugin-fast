import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createRuntime, createXhyTools, SYSTEM_NOTE } from '../dsh-plugin/index.mjs';
import { redact } from '../dsh-plugin/src/dpapi.mjs';
import { toLosslessJson, workflowImages } from '../dsh-plugin/src/tools.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));

export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
];

const MCP_INSTRUCTIONS = `${SYSTEM_NOTE}
MCP 会话补充说明：若需在当前会话持续操作同一协会，可调用 xhy_auth(action="set_default", shId/chamber) 绑定默认协会，或用 clear_default 清除。遇到多协会冲突（ASSOCIATION_CONFIRMATION_REQUIRED）时必须先向用户确认唯一目标协会后再重试。`;

const TOOL_ANNOTATIONS = {
  xhy_find: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  xhy_read: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  xhy_write: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  xhy_auth: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  xhy_workflow: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
};

function negotiateProtocolVersion(requested) {
  if (typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
    return requested;
  }
  return '2025-03-26';
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function formatToolOutput(result) {
  if (Array.isArray(result) && result.every(item => isPlainObject(item) && typeof item.type === 'string')) {
    return result;
  }
  const text = typeof result === 'string' ? result : JSON.stringify(toLosslessJson(result));
  return [{ type: 'text', text }];
}

// C1: expose the packaged Harness tools over MCP stdio.
export function createMcpServer({
  runtime: providedRuntime,
  credRoot,
  stateDir,
  catalogFile,
  defaultShId,
  defaultBranchId,
  defaultAdminId,
  requestApproval: injectedApproval,
  askUser: injectedAskUser,
  superToken,
  stderr = process.stderr,
} = {}) {
  if (providedRuntime && superToken !== undefined) throw new Error('请在创建独立 MCP 连接时提供临时凭证，不能覆盖共享运行环境。');
  const runtime = providedRuntime || createRuntime({ credRoot, stateDir, catalogFile, temporarySuperToken: superToken });
  let sessionAssociation;

  if (defaultShId) {
    try {
      const { session } = runtime.credStore.resolveAdminSession({
        shId: String(defaultShId),
        branchId: defaultBranchId ? String(defaultBranchId) : undefined,
        adminId: defaultAdminId ? String(defaultAdminId) : undefined,
      });
      sessionAssociation = {
        shId: String(session.shId),
        branchId: String(session.branchId ?? '0'),
        adminId: String(session.adminId),
        chamberName: String(session.chamberName || ''),
      };
    } catch (err) {
      stderr?.write?.(`[xhy-mcp] 默认协会初始化未生效：${redact(err?.message || String(err))}\n`);
    }
  }

  let clientCapabilities = {};
  let sendMessage = () => {};
  let nextServerReqId = 1;
  const pendingClientRequests = new Map();
  const inFlight = new Map();

  function supportsFormElicitation() {
    const capability = clientCapabilities.elicitation;
    return isPlainObject(capability) &&
      (Object.keys(capability).length === 0 || isPlainObject(capability.form));
  }

  function sendClientRequest(method, params, signal) {
    if (signal?.aborted) {
      return Promise.reject(Object.assign(new Error('操作已取消。'), { code: 'ABORT_ERR' }));
    }
    const id = `xhy-srv-${nextServerReqId++}`;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        pendingClientRequests.delete(id);
        reject(Object.assign(new Error('操作已取消。'), { code: 'ABORT_ERR' }));
      };
      signal?.addEventListener?.('abort', onAbort, { once: true });
      pendingClientRequests.set(id, {
        resolve: value => {
          signal?.removeEventListener?.('abort', onAbort);
          resolve(value);
        },
        reject: err => {
          signal?.removeEventListener?.('abort', onAbort);
          reject(err);
        },
      });
      try {
        sendMessage({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        pendingClientRequests.delete(id);
        signal?.removeEventListener?.('abort', onAbort);
        reject(err);
      }
    });
  }

  // C4: prompt via MCP elicitation when supported, otherwise surface candidates for conversational confirmation.
  async function askUser(request) {
    if (typeof injectedAskUser === 'function') return injectedAskUser(request);
    if (!supportsFormElicitation()) {
      throw Object.assign(new Error('MCP 客户端不支持弹窗选择。'), { code: 'NO_PROVIDER' });
    }
    const q = request?.questions?.[0];
    if (!q?.options?.length) {
      throw Object.assign(new Error('缺少候选项。'), { code: 'NO_PROVIDER' });
    }
    const res = await sendClientRequest('elicitation/create', {
      message: q.question,
      requestedSchema: {
        type: 'object',
        properties: {
          association: {
            type: 'string',
            title: q.header || '确认目标协会',
            enum: q.options.map(o => o.label),
          },
        },
        required: ['association'],
      },
    }, request.signal);
    if (res?.action === 'accept' && typeof res?.content?.association === 'string') {
      return { answers: [{ id: q.id, selected: [res.content.association] }] };
    }
    return { answers: [{ id: q.id, selected: ['取消本次操作'] }] };
  }

  // C6, C24: only the host may collect approval.
  async function requestApproval(request) {
    if (typeof injectedApproval === 'function') return injectedApproval(request);
    const reason = redact(request?.reason || '确认执行本次操作？');
    if (supportsFormElicitation()) {
      const res = await sendClientRequest('elicitation/create', {
        message: reason,
        requestedSchema: {
          type: 'object',
          properties: {
            approve: {
              type: 'boolean',
              title: '确认执行本次操作',
              default: false,
            },
          },
          required: ['approve'],
        },
      }, request?.signal);
      return res?.action === 'accept' && res?.content?.approve === true ? 'allowed-once' : 'denied';
    }
    throw Object.assign(new Error('当前 MCP 客户端不支持操作确认，已停止执行。'), { code: 'APPROVAL_UNAVAILABLE' });
  }

  const baseTools = createXhyTools({
    ...runtime,
    allowSuperPrompt: false,
    mcpSchema: true,
    workbenchSessions: { get: () => sessionAssociation },
    requestApproval,
    askUser,
  });

  const tools = baseTools.map(tool => {
    if (tool.name !== 'xhy_auth') return tool;
    const actionProp = tool.parameters.properties.action;
    return {
      ...tool,
      description: `${tool.description} MCP 使用本机已有或本次连接提供的超管凭证，不在对话中索取凭证。支持设置/清除当前默认协会（set_default / clear_default）。`,
      parameters: {
        ...tool.parameters,
        properties: {
          ...tool.parameters.properties,
          action: {
            ...actionProp,
            enum: [...actionProp.enum, 'set_default', 'clear_default'],
          },
        },
      },
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        const a = args || {};
        if (a.action === 'prompt_super') {
          throw Object.assign(new Error('MCP 不支持录入超管凭证。'), { code: 'SUPER_PROMPT_UNAVAILABLE' });
        }
        if (a.action === 'set_default') {
          if (!a.chamber && !a.shId) {
            throw new Error('set_default 需要提供 chamber 或 shId。');
          }
          const ctx = await runtime.http.resolveConfirmedContext(
            { service: 'admin', chamber: a.chamber, shId: a.shId, branchId: a.branchId, adminId: a.adminId },
            async conflict => {
              const options = conflict.candidates.map(({ chamberName, shId }) => ({ label: `${chamberName || '协会'}（编号 ${shId}）` }));
              let result;
              try {
                result = await askUser({
                  agent: exec?.agent,
                  signal: exec?.signal,
                  questions: [{
                    id: 'association',
                    header: '确认目标协会',
                    question: conflict.message,
                    options: [...options, { label: '取消本次操作' }],
                  }],
                });
              } catch (err) {
                if (err?.code === 'NO_PROVIDER') throw conflict;
                throw err;
              }
              const answer = result?.answers?.find(item => item.id === 'association');
              const label = answer?.selected?.length === 1 ? answer.selected[0] : '';
              const matching = conflict.candidates.filter((_, idx) => options[idx].label === label);
              return matching.length === 1 ? matching[0].shId : undefined;
            },
          );
          sessionAssociation = {
            shId: String(ctx.target.shId),
            branchId: String(ctx.target.branchId ?? '0'),
            adminId: String(ctx.target.adminId),
            chamberName: String(ctx.target.chamberName || ''),
          };
          return toLosslessJson({ ok: true, defaultAssociation: { ...sessionAssociation } });
        }
        if (a.action === 'clear_default') {
          sessionAssociation = undefined;
          return { ok: true, defaultAssociation: null };
        }
        const res = await tool.execute(args, exec);
        if (a.action === 'status' && res && typeof res === 'object') {
          return toLosslessJson({
            ...res,
            defaultAssociation: sessionAssociation ? { ...sessionAssociation } : null,
          });
        }
        return res;
      },
    };
  });

  const toolMap = new Map(tools.map(t => [t.name, t]));

  // C4: identity errors carry the candidate identities the user needs to choose from.
  const CANDIDATE_ERRORS = {
    ASSOCIATION_CONFIRMATION_REQUIRED: '请先向用户确认目标协会，再仅传入确认后的唯一 shId（及对应 chamber）重新调用。',
    AMBIGUOUS_IDENTITY: '请向用户确认唯一的分会与管理员身份，再补传 branchId/adminId 后重试。',
    AMBIGUOUS_ASSOCIATION: '请向用户确认唯一的目标协会，再补传 shId 后重试。',
    AMBIGUOUS_MMS: '请向用户确认唯一的申请人身份，再补传 userId/memberId/offerId 后重试。',
  };

  function formatToolError(err) {
    const message = ['SUPER_NOT_FOUND', 'SUPER_EXPIRED', 'SUPER_INVALID', 'SUPER_PROMPT_UNAVAILABLE'].includes(err?.code)
      ? '当前连接无法录入超管凭证。请在协会易工作台更新本机凭证，或由 MCP 客户端在新连接中安全注入 XHY_SUPER_TOKEN。请勿通过对话发送凭证。'
      : redact(err?.message || String(err));
    const payload = { ok: false, error: message };
    if (err?.code) payload.code = String(err.code);
    if (Array.isArray(err?.candidates) && CANDIDATE_ERRORS[err.code]) {
      payload.candidates = toLosslessJson(err.candidates);
      payload.nextStep = CANDIDATE_ERRORS[err.code];
    }
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(payload) }],
    };
  }

  async function handleRequest(msg) {
    const { id, method, params } = msg;
    if (method === 'initialize') {
      clientCapabilities = isPlainObject(params?.capabilities) ? params.capabilities : {};
      const protocolVersion = negotiateProtocolVersion(params?.protocolVersion);
      return {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: PKG.name, version: PKG.version },
        instructions: MCP_INSTRUCTIONS,
      };
    }
    if (method === 'ping') return {};
    if (method === 'resources/list') return { resources: [] };
    if (method === 'prompts/list') return { prompts: [] };
    if (method === 'tools/list') {
      return {
        tools: tools.map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.parameters,
          annotations: TOOL_ANNOTATIONS[tool.name],
        })),
      };
    }
    if (method === 'tools/call') {
      const name = params?.name;
      if (typeof name !== 'string' || !toolMap.has(name)) {
        throw Object.assign(new Error(`Unknown tool: ${String(name)}`), { rpcCode: -32602 });
      }
      const args = params?.arguments;
      if (args !== undefined && !isPlainObject(args)) {
        throw Object.assign(new Error('Tool arguments must be an object.'), { rpcCode: -32602 });
      }
      const tool = toolMap.get(name);
      const controller = new AbortController();
      inFlight.set(id, controller);
      try {
        const result = await tool.execute(args ?? {}, {
          agent: { id: 'mcp-session' },
          callId: String(id),
          signal: controller.signal,
        });
        const content = formatToolOutput(result);
        if (name === 'xhy_workflow') {
          for (const { file, mediaType } of workflowImages(args, result, runtime.ledger.stateDir)) {
            content.push({ type: 'image', mimeType: mediaType, data: fs.readFileSync(file, 'base64') });
          }
        }
        return { content, isError: false };
      } catch (err) {
        return formatToolError(err);
      } finally {
        inFlight.delete(id);
      }
    }
    throw Object.assign(new Error(`Method not found: ${method}`), { rpcCode: -32601 });
  }

  async function handleMessage(msg) {
    if (!isPlainObject(msg) || msg.jsonrpc !== '2.0') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }

    // Response from client to a server-initiated request (e.g. elicitation/create).
    if (!('method' in msg) && 'id' in msg && ('result' in msg || 'error' in msg)) {
      const pending = pendingClientRequests.get(msg.id);
      if (pending) {
        pendingClientRequests.delete(msg.id);
        if ('error' in msg && msg.error) {
          pending.reject(Object.assign(new Error(msg.error.message || 'Client request failed'), { code: msg.error.code }));
        } else {
          pending.resolve(msg.result);
        }
      }
      return null;
    }

    if (typeof msg.method !== 'string') {
      return { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
    }

    // Notification (no id)
    if (!('id' in msg) || msg.id === undefined) {
      if (msg.method === 'notifications/cancelled' && msg.params?.requestId !== undefined) {
        const controller = inFlight.get(msg.params.requestId);
        controller?.abort(new Error(String(msg.params.reason || 'Cancelled')));
      }
      return null;
    }

    try {
      const result = await handleRequest(msg);
      return { jsonrpc: '2.0', id: msg.id, result };
    } catch (err) {
      const code = Number.isInteger(err?.rpcCode) ? err.rpcCode : -32603;
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code, message: redact(err?.message || 'Internal error') },
      };
    }
  }

  function attachStreams({ input = process.stdin, output = process.stdout } = {}) {
    let closed = false;
    sendMessage = frame => {
      if (!closed) output.write(`${JSON.stringify(frame)}\n`);
    };

    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        sendMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      void handleMessage(parsed)
        .then(response => {
          if (response) sendMessage(response);
        })
        .catch(err => {
          stderr?.write?.(`[xhy-mcp] unhandled error: ${redact(err?.message || String(err))}\n`);
        });
    });

    const closePromise = new Promise(resolve => {
      rl.on('close', () => {
        closed = true;
        runtime.credStore.clearTemporarySuperSession?.();
        for (const controller of inFlight.values()) controller.abort(new Error('Transport closed'));
        inFlight.clear();
        for (const pending of pendingClientRequests.values()) {
          pending.reject(new Error('Transport closed'));
        }
        pendingClientRequests.clear();
        resolve(runtime.authService?.closeAdminWindows?.());
      });
    });

    return {
      close: () => rl.close(),
      closed: closePromise,
    };
  }

  return {
    runtime,
    tools,
    handleMessage,
    attachStreams,
    getDefaultAssociation: () => (sessionAssociation ? { ...sessionAssociation } : null),
  };
}

export function startStdioServer(options = {}) {
  const server = createMcpServer(options);
  const transport = server.attachStreams({
    input: options.input ?? process.stdin,
    output: options.output ?? process.stdout,
  });
  return { server, transport };
}
