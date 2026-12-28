import { createHash } from 'node:crypto';

const SOURCE = 'xhy-catalog';

function activeLlm(loader) {
  if (typeof loader?.entries !== 'function') return undefined;
  const active = [...loader.entries()].filter(entry =>
    entry.options?.name === '@deepseek-ai/dsh-llm' && !entry.disabled && entry.fiber && entry.moduleNamespace);
  if (active.length !== 1) return undefined;
  const api = active[0].moduleNamespace;
  if (typeof api.createUserMessage === 'function' && typeof api.isAgentLoopRequest === 'function') return api;
}

function bodyFrom(message, selection) {
  if (message.role !== 'user' || message.source?.kind !== SOURCE || message.content.length !== 1) return undefined;
  const block = message.content[0];
  return block.type === 'text' && block.text.startsWith(selection.header)
    ? block.text.slice(selection.header.length)
    : undefined;
}

function hasTask(messages, selection) {
  return messages.some(message => selection.taskIds.has(message.id) && message.role === 'user'
    && JSON.stringify(message.content) === selection.taskContent);
}

function missingMessages(messages, selection) {
  const missing = [];
  const { api, index, header } = selection;
  if (!hasTask(messages, selection)) {
    const recovered = api.createUserMessage({ source: { kind: 'xhy-catalog-task' }, content: selection.task.content });
    selection.taskIds.add(recovered.id);
    missing.push(recovered);
  }
  if (!messages.some(message => bodyFrom(message, selection) === index.body)) {
    missing.push(api.createUserMessage({
      source: { kind: SOURCE, form: 'catalog' },
      content: [{ type: 'text', text: header + index.body }],
    }));
  }
  return missing;
}

function complete(messages, selection) {
  const bodies = messages.map(message => bodyFrom(message, selection)).filter(body => body !== undefined);
  return bodies.length === 1 && bodies[0] === selection.index.body
    && createHash('sha256').update(bodies[0]).digest('hex') === selection.index.indexHash;
}

async function* contextOverflow(code, message) {
  yield { type: 'finish', reason: { kind: 'error', failure: { code, message } } };
}

async function* reportOverflow(stream, code, message) {
  for await (const chunk of stream) {
    if (chunk.type === 'finish' && chunk.reason.failure?.code === code) {
      yield { ...chunk, reason: { ...chunk.reason, failure: { ...chunk.reason.failure, message } } };
    } else {
      yield chunk;
    }
  }
}

// C1, C6: only a registered selection may add the bundled index to the active Agent; each send is checked without logging user content.
export function installCatalogDelivery(ctx, catalog) {
  const positions = new WeakMap();
  const pending = new Map();
  let host;
  let meter;

  function failure(reason, index) {
    const scope = index ? `${index.count} 项，正文 ${Buffer.byteLength(index.body)} 字节` : `${catalog.total} 项`;
    return `当前上下文未能完整载入协会易操作目录（${scope}）。${reason}可按域取表、跨域补查或按已知 ID 取详情。`;
  }

  function clear(selection) {
    if (pending.get(selection.agent.id) !== selection) return;
    pending.delete(selection.agent.id);
    if (selection.queuedId !== undefined) selection.agent.inbox?.remove?.(selection.queuedId);
  }

  function selectionAt(agent, turn, step) {
    const selection = pending.get(agent.id);
    return selection?.agent === agent && selection.turn === turn && selection.step === step ? selection : undefined;
  }

  function observe(session, { type, data }) {
    const position = positions.get(session);
    if (type === 'turn/start') {
      positions.set(session, { turn: data.turn });
    } else if (type === 'step/start') {
      positions.set(session, { task: position?.turn === data.turn ? position.task : undefined, ...data });
    } else if (type === 'user/message' && position && data.source?.kind === 'user') {
      position.task = data;
    } else if (type === 'step/end' || type === 'turn/end') {
      const selection = pending.get(session.id);
      if (selection?.agent.session === session && selection.turn === data.turn
        && (type === 'turn/end' || selection.step === data.step)) clear(selection);
      if (type === 'turn/end') positions.delete(session);
      else if (position) delete position.step;
    }
  }

  ctx.inject(['tokenMeter'], scoped => {
    scoped.effect(() => {
      meter = scoped.tokenMeter;
      return () => { meter = undefined; };
    });
  });
  ctx.inject(['llm'], scoped => {
    if (typeof scoped.on !== 'function' || typeof scoped.effect !== 'function') return;
    scoped.on('session/event', observe);
    scoped.on('session/disposed', session => {
      const selection = pending.get(session.id);
      if (selection?.agent.session === session) clear(selection);
    });
    scoped.on('agent/pre-step', async ({ agent, turn, step, signal }, next) => {
      const selection = selectionAt(agent, turn, step);
      if (!selection) return next();
      const decision = await next();
      if (decision.kind !== 'enter') {
        clear(selection);
        return decision;
      }
      signal.throwIfAborted();
      selection.signal = signal;
      selection.queuedId = undefined;
      const history = agent.session.deriveMessages();
      const messages = [...decision.messages];
      messages.push(...missingMessages([...history, ...messages], selection));
      return { ...decision, messages };
    }, { prepend: true });
    // C1, C5: 只跟随宿主已决定的重试。0.3 立即重发，0.4 还可在 beforeResend 中压缩历史。
    async function onRequestEnd({ agent, turn, step, signal, reason }, next) {
      const selection = selectionAt(agent, turn, step);
      if (!selection) return next();
      const action = await next();
      if (action?.kind !== 'retry') return action;

      function restore() {
        signal.throwIfAborted();
        if (selectionAt(agent, turn, step) !== selection) return;
        for (const message of missingMessages(agent.session.deriveMessages(), selection)) {
          agent.session.append('user/message', message, { surfaceOp: 'append' });
        }
      }
      if (action.beforeResend || (reason && reason.kind !== 'error' && reason.kind !== 'aborted')) {
        return {
          ...action,
          async beforeResend() {
            await action.beforeResend?.();
            restore();
          },
        };
      }
      restore();
      return action;
    }
    scoped.on('agent/request-error', onRequestEnd, { prepend: true });
    scoped.on('agent/request-finish', onRequestEnd, { prepend: true });
    scoped.on('llm/stream', (request, next) => {
      const selection = pending.get(request.sessionId);
      if (!selection?.api.isAgentLoopRequest(request)) return next();
      const { session } = selection.agent;
      const position = positions.get(session);
      if (position?.turn !== selection.turn || position.step !== selection.step) return next();
      const { index } = selection;
      if (request.signal !== selection.signal) throw new Error(failure('宿主未核验到登记的选择步骤。', index));
      if (!hasTask(request.messages, selection)) throw new Error(failure('选择请求缺少触发发现的用户任务。', index));
      if (!complete(request.messages, selection)) throw new Error(failure('选择请求的目录正文缺失、重复或哈希不一致。', index));

      const code = selection.api.CONTEXT_WINDOW_EXCEEDED_CODE ?? 'CONTEXT_WINDOW_EXCEEDED';
      const window = session.requestContext?.()?.contextWindow;
      const message = failure(window ? `索引和会话内容超出模型的 ${window} token 窗口。` : '模型上下文窗口不足。', index);
      const inputTokens = window ? meter?.measure(session).totalTokens : undefined;
      // C1: 0.4 会按剩余空间调整输出上限，只有输入已占满窗口时才提前拦截。
      if (inputTokens !== undefined && inputTokens >= window) {
        return contextOverflow(code, message);
      }
      return reportOverflow(next(), code, message);
    });
    scoped.effect(() => {
      host = scoped;
      return () => {
        host = undefined;
        for (const selection of pending.values()) clear(selection);
      };
    });
  });

  return exec => {
    const api = activeLlm(host?.loader);
    const agent = exec?.agent;
    if (!api || typeof agent?.inject !== 'function' || typeof agent.session?.deriveMessages !== 'function') {
      return failure('宿主的全文注入或核验不可用。');
    }
    const position = positions.get(agent.session);
    if (!position?.task || position.step === undefined) return failure('找不到发起发现的用户任务或所属步骤。');
    const index = catalog.getFullIndex();
    const header = `mode=index catalogRev=${index.catalogRev} indexHash=${index.indexHash} count=${index.count}\n`;
    const acknowledgement = `${header.trimEnd()} status=prepared`;
    if (selectionAt(agent, position.turn, position.step + 1)) return acknowledgement;

    const task = position.task;
    const selection = {
      agent, api, index, header, turn: position.turn, step: position.step + 1,
      task, taskIds: new Set([task.id]), taskContent: JSON.stringify(task.content),
    };
    const prior = pending.get(agent.id);
    if (prior) clear(prior);
    pending.set(agent.id, selection);
    try {
      const visible = [...agent.session.deriveMessages(), ...agent.inbox.nextStep];
      if (!visible.some(message => bodyFrom(message, selection) === index.body)) {
        const message = api.createUserMessage({
          source: { kind: SOURCE, form: 'catalog' }, content: [{ type: 'text', text: header + index.body }],
        });
        selection.queuedId = message.id;
        agent.inject(message);
      }
    } catch {
      clear(selection);
      return failure('宿主无法登记本次目录注入。', index);
    }
    return acknowledgement;
  };
}
