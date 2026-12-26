import { randomUUID } from 'node:crypto';

// C1, C4, C6: send only the question to the selected Harness window. Accept its answer once.
export function createAuthDialogs() {
  const windows = new Map();
  let pending;

  function connect(res) {
    const windowId = randomUUID();
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    const send = data => res.write('data: ' + JSON.stringify(data) + '\n\n');
    windows.set(windowId, { send, close: () => res.end() });
    send({ windowId });
    return new Promise(resolve => res.once('close', () => {
      windows.delete(windowId);
      if (pending?.windowId === windowId) pending.cancel();
      resolve();
    }));
  }

  function ask(question, { windowId, signal } = {}) {
    signal?.throwIfAborted();
    if (!windowId && windows.size === 1) windowId = windows.keys().next().value;
    const client = windows.get(windowId);
    if (!client) throw new Error('请在发起操作的 DeepSeek Harness 窗口打开协会易工作台后重试。');
    if (pending) throw new Error('请先完成当前协会易登录弹窗。');
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      function finish(value, error) {
        if (pending?.id !== id) return;
        pending = undefined;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (error) reject(error);
        else resolve(value);
        if (windows.has(windowId)) client.send({ closed: id });
      }
      const cancel = () => finish(null, Object.assign(new Error('已取消输入。'), { code: 'USER_CANCELLED' }));
      const timer = setTimeout(() => finish(null, new Error('输入已超时，请重新发起操作。')), 300000);
      timer.unref();
      pending = { windowId, id, question, finish, cancel };
      signal?.addEventListener('abort', cancel, { once: true });
      client.send({ id, ...question });
    });
  }

  function reply(windowId, { id, action, value }) {
    if (!pending || pending.windowId !== windowId || pending.id !== id) throw new Error('请求已结束。');
    if (action === 'cancel') return pending.cancel();
    const { kind, defaultMobileHint } = pending.question;
    if (action === 'default' && defaultMobileHint) return pending.finish({ useDefault: true });
    if (action === 'submit' && typeof value === 'string') {
      const text = value.trim();
      if (kind === 'super' && text && !/^Bearer$/i.test(text) && !/[\r\n]/.test(text)) return pending.finish({ token: text });
      if (kind === 'mobile' && /^1\d{10}$/.test(text)) return pending.finish(text);
    }
    throw new Error('输入无效。');
  }

  return {
    connect, reply,
    promptSuper: context => ask({ kind: 'super' }, context),
    promptMobile: (chamber, { shId, defaultMobileHint } = {}, context) => ask({
      kind: 'mobile', chamber, shId,
      defaultMobileHint: /^1\d{2}\*{4}\d{4}$/.test(defaultMobileHint) ? defaultMobileHint : '',
    }, context),
    dispose() {
      pending?.cancel();
      for (const client of windows.values()) client.close();
      windows.clear();
    },
  };
}
