import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { SuperLoginError } from './super-login.mjs';

// C1, C26: the HTTP request owns an inbox entry, not every future tool call in that session.
function trackPromptWindows(ctx, singleWindow) {
  const incoming = new AsyncLocalStorage();
  const sessions = new WeakMap();
  ctx.effect?.(() => () => incoming.disable(), 'xhy-admin: prompt origins');
  ctx.on('connection/request', async (req, _res, next) => {
    if (req.method !== 'POST' || !/^\/api\/(?:session\/(?:prompt|updateQueue)|subagents\/prompt)$/.test(req.url)) return next();
    const origin = { windowId: req.headers['x-xhy-window'] || singleWindow() || 'disconnected' };
    try {
      return await incoming.run(origin, next);
    } finally {
      // C26: the Agent loop may outlive the HTTP response in the same async context.
      origin.windowId = undefined;
    }
  });

  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const windowId = incoming.getStore()?.windowId;
    if (!windowId || !message.source?.rpcId) return;
    const state = sessions.get(agent.session) ?? { queued: new Map() };
    state.queued.set(message.id, windowId);
    sessions.set(agent.session, state);
  });
  ctx.on('agent/inbox/discarded', ({ agent, message }) => {
    sessions.get(agent.session)?.queued.delete(message.id);
  });
  ctx.on('session/event', (session, { type, data }) => {
    const state = sessions.get(session);
    if (!state) return;
    if (type === 'user/message' && (data.source?.kind === 'user' || data.source?.kind === 'retry')) {
      // C26: only a message actually consumed by this step takes over from the previous sender.
      state.windowId = state.queued.get(data.id) ?? 'disconnected';
      state.queued.delete(data.id);
    } else if (type === 'turn/start' || type === 'turn/end') {
      state.windowId = undefined;
      if (!state.queued.size) sessions.delete(session);
    }
  });
  ctx.on('session/disposed', session => sessions.delete(session));
  return session => sessions.get(session)?.windowId;
}

// C1, C4, C6, C26: send only the question to the selected Harness window. Accept its answer once.
export function createAuthDialogs(ctx, { linuxWeb = false } = {}) {
  const windows = new Map();
  // C26, C34: a different tab may be the last one connected after the sender disappears.
  const singleWindow = () => !linuxWeb && windows.size === 1 ? windows.keys().next().value : undefined;
  const promptWindow = ctx?.on && trackPromptWindows(ctx, singleWindow);

  function attach({ socket, response }) {
    const windowId = randomUUID();
    const client = {
      socket,
      lifetime: new AbortController(),
      send: socket ? data => socket.send(JSON.stringify(data)) : data => response.write('data: ' + JSON.stringify(data) + '\n\n'),
      close: socket ? () => socket.terminate() : () => response.end(),
    };
    windows.set(windowId, client);
    (socket ?? response).once('close', () => {
      windows.delete(windowId);
      client.lifetime.abort();
      client.pending?.cancel();
    });
    client.send({ windowId });
    return windowId;
  }

  function connect(res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    attach({ response: res });
    return new Promise(resolve => res.once('close', resolve));
  }

  // C6, C26: Web tabs can exhaust the browser's HTTP connections while waiting for answers.
  // The authenticated socket carries both directions and owns its answers.
  function registerSocket(webServer) {
    const server = new WebSocketServer({ noServer: true });
    const unregister = webServer.registerUpgrade({
      path: '/api/xhy-admin/auth/dialogs',
      auth: 'required',
      handler(req, socket, head) {
        server.handleUpgrade(req, socket, head, ws => {
          ws.on('error', () => ws.terminate());
          const windowId = attach({ socket: ws });
          ws.on('message', bytes => {
            try {
              reply(windowId, JSON.parse(bytes.toString()), ws);
            } catch {
              // C6: do not echo invalid credentials or parsing diagnostics.
              ws.close(1008);
            }
          });
        });
      },
    });
    return () => {
      unregister();
      for (const ws of server.clients) ws.terminate();
      server.close();
    };
  }

  function ask(question, { windowId, signal, login } = {}) {
    signal?.throwIfAborted();
    windowId ??= singleWindow();
    const client = windows.get(windowId);
    if (!client) throw new Error('无法连接到发起操作的 Harness 页面，请在该页面重新发起操作。');
    if (client.pending) throw new Error('请先完成当前页面的协会易登录弹窗。');
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      let attempt;
      function finish(value, error) {
        if (client.pending?.id !== id) return;
        client.pending = undefined;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        attempt?.abort();
        if (error) reject(error);
        else resolve(value);
        if (windows.has(windowId)) client.send({ closed: id });
      }
      const cancel = () => finish(null, Object.assign(new Error('已取消输入。'), { code: 'USER_CANCELLED' }));
      const timer = setTimeout(() => finish(null, new Error('输入已超时，请重新发起操作。')), 300000);
      timer.unref();

      // C5, C6, C26, C27: one browser per attempt. Only the owner may retry or cancel.
      async function startLogin(input) {
        attempt = new AbortController();
        timer.refresh();
        try {
          const result = await login(input, attempt.signal);
          finish(result);
        } catch (error) {
          if (client.pending?.id !== id) return;
          if (error?.code === 'VERIFICATION_REQUIRED' || (linuxWeb && ['SUPER_CHANGED', 'LINUX_CREDENTIAL_UNAVAILABLE', 'LOGIN_TIMEOUT'].includes(error?.code))) {
            return finish(null, error);
          }
          attempt = undefined;
          timer.refresh();
          const loginError = error instanceof SuperLoginError || ['CHROME_NOT_FOUND', 'CHROME_LAUNCH_FAILED'].includes(error?.code)
            ? error.message : '超管登录未完成，请重试或改用粘贴凭证。';
          client.send({ id, ...question, loginError });
        }
      }
      client.pending = { id, question, finish, cancel, startLogin: login && startLogin, busy: () => Boolean(attempt) };
      signal?.addEventListener('abort', cancel, { once: true });
      client.send({ id, ...question });
    });
  }

  function reply(windowId, { id, action, value }, socket) {
    const client = windows.get(windowId);
    const pending = client?.pending;
    if (!pending || pending.id !== id || client.socket !== socket) throw new Error('请求已结束。');
    if (action === 'cancel') return pending.cancel();
    if (pending.busy()) return;
    const { kind, defaultMobileHint } = pending.question;
    if (action === 'login' && kind === 'super' && pending.startLogin) {
      void pending.startLogin(value);
      return;
    }
    if (action === 'default' && defaultMobileHint) return pending.finish({ useDefault: true });
    if (action === 'submit' && typeof value === 'string') {
      const text = value.trim();
      if (kind === 'super' && text && !/^Bearer$/i.test(text) && !/[\r\n]/.test(text)) return pending.finish({ token: text });
      if (kind === 'mobile' && /^1\d{10}$/.test(text)) return pending.finish(text);
    }
    throw new Error('输入无效。');
  }

  return {
    connect, reply, registerSocket,
    // C6, C26, C33: notify the sender to fetch masked status. No credentials travel over the event.
    adminUpdated({ windowId } = {}) {
      windows.get(windowId)?.send({ adminUpdated: true });
    },
    superUpdated({ windowId } = {}) {
      windows.get(windowId)?.send({ superUpdated: true });
    },
    windowFor: agent => promptWindow?.(agent?.session) ?? singleWindow() ?? 'disconnected',
    windowSignal: windowId => windowId ? windows.get(windowId)?.lifetime.signal ?? AbortSignal.abort() : undefined,
    promptSuper: context => {
      const account = context?.account;
      return ask({ kind: 'super', ...(context?.linuxWeb && { linuxWeb: true }), ...(account && {
        accountHint: account.accountHint, mobileHint: account.mobileHint, rejected: account.rejected,
      }) }, context);
    },
    promptMobile: (chamber, { shId, defaultMobileHint } = {}, context) => ask({
      kind: 'mobile', chamber, shId,
      defaultMobileHint: /^1\d{2}\*{4}\d{4}$/.test(defaultMobileHint) ? defaultMobileHint : '',
    }, context),
    dispose() {
      for (const client of windows.values()) {
        client.lifetime.abort();
        client.pending?.cancel();
        client.close();
      }
      windows.clear();
    },
  };
}
