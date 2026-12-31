import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import { loginSuperWithPassword, SuperLoginError } from '../dsh-plugin/src/super-login.mjs';
import { verificationRequired } from '../dsh-plugin/src/platform/linux-web.mjs';
import { checkDirectory, jsonBody, startSession, validId } from './instance.mjs';
import { loginPage, workspacePage } from './pages.mjs';
import { forward, forwardSocket } from './proxy.mjs';

const random = () => randomBytes(32).toString('hex');
const errorText = {
  SUPER_LOGIN_REJECTED: '超管账号、手机号或密码有误，请核对后重新登录。',
  VERIFICATION_REQUIRED: verificationRequired().message,
  CHROME_NOT_FOUND: '服务器上未找到 Google Chrome，请联系管理员。',
  CHROME_LAUNCH_FAILED: '服务器上的 Google Chrome 启动失败，请联系管理员。',
  INSTANCE_SAVE_FAILED: '个人实例未能保存本次登录，请稍后重试或联系管理员。',
  INSTANCE_AUTH_INVALID: '个人实例授权无效，请联系管理员。',
  INSTANCE_DSH_AUTH_FAILED: '个人实例的 DSH 认证未完成，请稍后重试或联系管理员。',
  INSTANCE_IDENTITY_REJECTED: '个人实例未能确认本次登录身份，请联系管理员。',
  INSTANCE_TIMEOUT: '个人实例响应超时，请稍后重试。',
  TimeoutError: '本次登录已超时，请重试。',
};

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

// C34, C37: a mapping is an explicit grant. A disabled or ambiguous identity has no default instance.
export function validateConfig({ origin, people, sessionMinutes = 480, rememberMinutes = 10080, allowHttp = false }) {
  const url = new URL(origin);
  const secure = url.protocol === 'https:';
  // C36: plain HTTP is only for an explicitly enabled temporary test entry; never a silent fallback.
  if ((!secure && !(allowHttp === true && url.protocol === 'http:')) || url.origin !== origin || !Array.isArray(people) ||
      ![sessionMinutes, rememberMinutes].every(t => Number.isSafeInteger(t) && t > 0 && t <= 30 * 1440)) {
    throw Error('请检查入口地址、账号清单和登录有效期。');
  }
  const operators = new Map();
  const uids = new Set(), paths = new Set();
  for (const person of people) {
    if (!validId(person.id) || operators.has(person.id) || uids.has(person.uid) || paths.has(person.dir)) {
      throw Error('超管编号、Linux 用户和个人目录必须一一对应。');
    }
    checkDirectory(person);
    operators.set(person.id, person);
    uids.add(person.uid);
    paths.add(person.dir);
  }
  return { origin, url, operators, sessionMinutes, rememberMinutes, secure };
}

// C6, C28, C35, C36: one bounded automatic slider attempt; a failed attempt ends the login.
function authenticate(input, signal) {
  return loginSuperWithPassword(input, { signal, web: { verificationRequired }, autoSlider: true });
}

export function createGateway(config, tls, { login = authenticate, connect = startSession, clock = Date.now } = {}) {
  const { origin, url, sessionMinutes, rememberMinutes, operators, secure } = validateConfig(config);
  const COOKIE = secure ? '__Host-xhy-web' : 'xhy-web-http';
  const cookie = value => COOKIE + '=' + value + '; Path=/; ' + (secure ? 'Secure; ' : '') + 'HttpOnly; SameSite=Strict';
  const cookieValue = req => (req.headers.cookie || '').split(/;\s*/).find(p => p.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  const sessions = new Map(), tickets = new Map(), pending = new Set();
  const server = secure ? https.createServer(tls) : http.createServer();
  let stopping = false;

  function issueTicket() {
    if (tickets.size >= 4096) tickets.delete(tickets.keys().next().value);
    const ticket = random();
    tickets.set(ticket, clock() + 600000);
    return ticket;
  }

  function expire(session) {
    if (!session || session.closed) return;
    sessions.delete(session.key);
    session.closed = true;
    clearTimeout(session.deadline);
    for (const res of session.watchers) res.end('event: expired\ndata: {}\n\n');
    for (const conn of session.open) conn.destroy();
    session.open.clear();
    session.watchers.clear();
    session.upstream = null;
  }

  // C34, C36, C37: removing or reassigning an operator affects every device, including open sockets.
  function reloadPeople(people) {
    const next = validateConfig({ ...config, people }).operators;
    for (const item of pending) item.abort();
    for (const session of sessions.values()) {
      const { id, uid, dir } = session.person;
      const current = next.get(id);
      if (!current || current.dir !== dir || current.uid !== uid) expire(session);
    }
    operators.clear();
    for (const [id, person] of next) operators.set(id, person);
  }

  function scheduleExpiry(session) {
    const remaining = session.expires - clock();
    if (remaining <= 0) return expire(session);
    session.deadline = setTimeout(() => scheduleExpiry(session), Math.min(remaining, 2147483647)).unref();
  }

  function inspect(req) {
    if (stopping || req.headers.host !== url.host || !req.url.startsWith('/') || req.url.startsWith('//') ||
        req.url.includes('\\')) return null;
    // C36: mobile WebViews can send `Origin: null` or omit Origin on same-origin requests, and may omit
    // Sec-Fetch-Site entirely. Treat null like absent; keep rejecting mismatched concrete Origins and
    // explicit cross-site/same-site non-navigation requests. SameSite=Strict cookie and session stay mandatory.
    const site = req.headers['sec-fetch-site'];
    const navigating = req.headers['sec-fetch-mode'] === 'navigate';
    const originHeader = req.headers.origin;
    const opaque = originHeader === 'null';
    if (originHeader && !opaque && originHeader !== origin) return null;
    if ((!originHeader || opaque) && ['cross-site', 'same-site'].includes(site) && !navigating) return null;
    const parsed = new URL(req.url, origin);
    if (parsed.origin !== origin || parsed.searchParams.has('token')) return null;
    const session = sessions.get(cookieValue(req));
    if (session && session.expires <= clock()) expire(session);
    return { parsed, session: session?.closed ? null : session };
  }

  // C36: view only distinguishes stale pages. The HttpOnly cookie authenticates every request.
  function authorizedRoute(session, parsed) {
    if (!session || !parsed.pathname.startsWith(session.base)) return null;
    const path = parsed.pathname.slice(session.base.length - 1);
    if (path.startsWith('//') || path === '/api/xhy-admin/server-session') return null;
    return path + parsed.search;
  }

  async function signIn(req, res) {
    const fail = (status, error) => json(res, status, { error, ticket: issueTicket() });
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return fail(415, '请使用登录页提交。');
    let data;
    try { data = await jsonBody(req); } catch {}
    const until = tickets.get(data?.ticket);
    if (!until || !tickets.delete(data.ticket) || until <= clock()) return fail(409, '登录页已失效，请重新登录。');
    if (typeof data.username !== 'string' || !data.username.trim() || data.username.length > 128 ||
        typeof data.mobile !== 'string' || !/^1\d{10}$/.test(data.mobile) || typeof data.password !== 'string' ||
        !data.password || data.password.length > 512) return fail(400, '请填写超管账号、11 位手机号和密码。');
    if (pending.size >= 4) return fail(503, '登录服务繁忙，请稍后重试。');
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
    pending.add(controller);
    res.once('close', () => controller.abort());
    try {
      const result = await login({ username: data.username.trim(), mobile: data.mobile, password: data.password }, signal);
      signal.throwIfAborted();
      const person = operators.get(result.superId);
      if (!person || !result.token) return fail(403, '此账号未获工作台访问权限，请联系管理员。');
      const upstream = await connect(person, result, signal);
      signal.throwIfAborted();
      const key = random();
      const view = randomBytes(16).toString('hex');
      const seconds = (data.keep === true ? rememberMinutes : sessionMinutes) * 60;
      const session = { key, view, person, base: '/w/' + view + '/', expires: clock() + seconds * 1000,
        upstream, open: new Set(), watchers: new Set() };
      sessions.set(key, session);
      scheduleExpiry(session);
      res.setHeader('Set-Cookie', cookie(key) + (data.keep === true ? '; Max-Age=' + seconds : ''));
      res.setHeader('Clear-Site-Data', '"cache", "storage"');
      json(res, 200, { ok: true });
    } catch (error) {
      if (!res.destroyed) {
        const timedOut = signal.reason?.name === 'TimeoutError';
        const reason = timedOut ? 'TimeoutError' : error?.code ||
          (error instanceof SuperLoginError ? 'SUPER_LOGIN_ERROR' : error?.name || 'UNKNOWN');
        console.error('xhy-web 登录未完成：' + reason);
        // C6: SuperLoginError 只携带固定提示，不含密码、凭证或验证码。
        const message = errorText[reason] || (error instanceof SuperLoginError ? error.message : undefined);
        fail(message ? 403 : 503, message || '登录未完成，请稍后重试或联系服务器管理员。');
      }
    } finally {
      data.password = '';
      pending.delete(controller);
    }
  }

  server.on('request', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    try {
      const state = inspect(req);
      if (!state) {
        console.error('xhy-web 拒绝请求：' + req.method + ' host=' + (req.headers.host || '-') +
          ' origin=' + (req.headers.origin || '-') + ' site=' + (req.headers['sec-fetch-site'] || '-') +
          ' mode=' + (req.headers['sec-fetch-mode'] || '-'));
        return res.writeHead(403).end();
      }
      const { parsed, session } = state;
      if (parsed.pathname === '/' && req.method === 'GET') {
        if (session) return workspacePage(res, session.view);
        if (cookieValue(req)) {
          res.setHeader('Set-Cookie', cookie('') + '; Max-Age=0');
          res.setHeader('Clear-Site-Data', '"cache", "storage"');
        }
        return loginPage(res, issueTicket());
      }
      if (parsed.pathname === '/_entry/login' && req.method === 'POST') {
        if (session) return json(res, 409, { error: '当前浏览器已登录。请刷新页面。' });
        return await signIn(req, res);
      }
      const route = authorizedRoute(session, parsed);
      if (!route) {
        if (req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document') return res.writeHead(303, { Location: '/' }).end();
        return res.writeHead(401).end();
      }
      if (route === '/_entry/logout' && req.method === 'POST') {
        res.setHeader('Set-Cookie', cookie('') + '; Max-Age=0');
        res.setHeader('Clear-Site-Data', '"cache", "storage"');
        expire(session);
        return res.writeHead(204).end();
      }
      if (route === '/_entry/watch' && req.method === 'GET') {
        session.watchers.add(res);
        res.once('close', () => session.watchers.delete(res));
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
        res.write(': ready\n\n');
        return;
      }
      forward(req, res, session, route, expire);
    } catch {
      if (!res.headersSent) res.writeHead(400).end();
      else res.destroy();
    }
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const state = inspect(req);
      const route = state && authorizedRoute(state.session, state.parsed);
      if (route && req.method === 'GET' && req.headers.upgrade?.toLowerCase() === 'websocket') {
        return forwardSocket(req, socket, head, state.session, route);
      }
    } catch {}
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  });
  const timer = setInterval(() => {
    for (const session of sessions.values()) {
      if (session.expires <= clock()) expire(session);
      else for (const watcher of session.watchers) watcher.write(': alive\n\n');
    }
    for (const [ticket, time] of tickets) if (time <= clock()) tickets.delete(ticket);
  }, 10000).unref();

  function stop() {
    stopping = true;
    clearInterval(timer);
    for (const item of pending) item.abort();
    for (const session of sessions.values()) expire(session);
    server.close();
    server.closeAllConnections();
  }

  return { server, stop, reloadPeople, port: Number(url.port || (secure ? 443 : 80)) };
}
