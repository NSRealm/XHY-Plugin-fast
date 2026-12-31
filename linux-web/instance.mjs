import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { localCredRoot } from '../dsh-plugin/src/dpapi.mjs';
import { createLinuxProtection } from '../dsh-plugin/src/platform/linux-credentials.mjs';

export const validId = value => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value);
const failure = (message, code) => Object.assign(new Error(message), { code });

// C6, C34, C37: provision one directory per operator. Only its owner can create sockets.
// Setgid lets the gateway group connect without granting it access to personal data.
export function checkDirectory({ dir, uid }, active = false) {
  if (!path.isAbsolute(dir) || fs.realpathSync(dir) !== dir || !Number.isInteger(uid) || uid <= 0) throw Error('实例路径或用户无效');
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.uid !== uid || (st.mode & 0o027) ||
      (active && uid !== process.getuid() && st.gid !== process.getgid())) throw Error('实例目录权限不正确');
  if (active) for (const name of ['auth.sock', 'web.sock']) {
    const socket = fs.lstatSync(path.join(dir, name));
    if (!socket.isSocket() || socket.uid !== uid || (socket.mode & 0o007) ||
        (uid !== process.getuid() && socket.gid !== process.getgid())) throw Error('实例未就绪');
  }
}

export async function jsonBody(stream, limit = 16384) {
  let size = 0;
  const chunks = [];
  for await (const chunk of stream) {
    if ((size += chunk.length) > limit) throw Error('请求过长');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function exchange(options, body, signal) {
  const request = http.request({ ...options, signal, agent: false, method: body ? 'POST' : 'GET' });
  request.setTimeout(15000, () => request.destroy(failure('连接超时', 'INSTANCE_TIMEOUT')));
  const response = once(request, 'response');
  request.end(body ? JSON.stringify(body) : undefined);
  return (await response)[0];
}

// C34, C36: the gateway addresses only a preconfigured local socket. No browser-supplied routes.
export async function startSession(person, { superId, token }, signal) {
  checkDirectory(person, true);
  const response = await exchange({ socketPath: path.join(person.dir, 'auth.sock'), path: '/' }, { superId, token }, signal);
  if (response.statusCode !== 200) {
    response.resume();
    throw failure('个人实例未能保存登录', 'INSTANCE_SAVE_FAILED');
  }
  const { cookie, port } = await jsonBody(response);
  if (!/^dsh-auth-[\w-]+=[\w.-]+$/.test(cookie) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw failure('实例授权无效', 'INSTANCE_AUTH_INVALID');
  }
  return { cookie, host: '127.0.0.1:' + port, socketPath: path.join(person.dir, 'web.sock') };
}

// C6, C34, C36: use the native DSH browser exchange on loopback only. Discard its redirect.
async function authorize(endpoint, entryKey, data, signal) {
  const local = { host: '127.0.0.1', port: Number(endpoint.port) };
  const auth = await exchange({ ...local, path: '/' + endpoint.search }, null, signal);
  auth.resume();
  const cookie = auth.headers['set-cookie']?.[0]?.split(';')[0];
  if (auth.statusCode !== 303 || !cookie?.startsWith('dsh-auth-')) {
    throw failure('DSH 认证未完成', 'INSTANCE_DSH_AUTH_FAILED');
  }
  signal.throwIfAborted();
  const response = await exchange({
    ...local, path: '/api/xhy-admin/server-session',
    headers: { cookie, 'content-type': 'application/json', origin: endpoint.origin, 'x-xhy-entry': entryKey },
  }, data, signal);
  if (response.statusCode !== 200 || (await jsonBody(response)).ok !== true) {
    throw failure('个人实例未确认身份', 'INSTANCE_IDENTITY_REJECTED');
  }
  return { cookie, port: local.port };
}

async function listenPrivate(server, filename) {
  // C37: clean up only a stale socket in the personal directory. Never replace a live service.
  if (fs.existsSync(filename)) {
    const st = fs.lstatSync(filename);
    if (!st.isSocket() || st.uid !== process.getuid()) throw Error('运行目录已被占用');
    const probe = net.connect(filename);
    try {
      await once(probe, 'connect');
      throw Error('实例已启动');
    } catch (err) {
      if (err.code !== 'ECONNREFUSED') throw err;
      fs.unlinkSync(filename);
    } finally { probe.destroy(); }
  }
  server.listen(filename);
  await once(server, 'listening');
  fs.chmodSync(filename, 0o660);
}

async function launchUrl(child, signal) {
  // C6: DSH prints a process credential. Never forward its stdout or persist the URL.
  const lines = createInterface({ input: child.stdout });
  const stop = () => lines.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    for await (const line of lines) {
      const match = line.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[\w.~-]+/);
      if (match) return new URL(match[0]);
    }
    throw Error('未获得 DSH 启动信息');
  } finally {
    signal.removeEventListener('abort', stop);
    lines.close();
    child.stdout.resume();
  }
}

export async function runInstance(id, dir, signal) {
  if (!validId(id)) throw Error('超管编号无效');
  checkDirectory({ dir, uid: process.getuid() });
  const root = localCredRoot();
  // C6, C34, C37: report missing or exposed keys before starting DSH or binding a personal directory.
  createLinuxProtection(root).cacheStamp();
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  checkDirectory({ dir: root, uid: process.getuid() });
  if (fs.statSync(root).mode & 0o077) throw Error('个人数据目录权限应为 0700');
  // C34: never silently reassign a personal data root to another administrator.
  const marker = path.join(root, 'web-owner');
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, id, { flag: 'wx', mode: 0o600 });
  if (fs.readFileSync(marker, 'utf8') !== id) throw Error('个人目录已绑定其他账号');
  const entryKey = randomBytes(32).toString('hex');
  const child = spawn('dsh', ['web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    env: { ...process.env, XHY_WEB_OWNER_ID: id, XHY_WEB_ENTRY_KEY: entryKey },
    stdio: ['ignore', 'pipe', 'ignore'], detached: true,
  });
  const lifetime = new AbortController();
  const done = AbortSignal.any([signal, lifetime.signal]);
  child.on('error', () => lifetime.abort());
  child.on('exit', () => lifetime.abort());
  const peers = new Set();
  const web = net.createServer();
  const auth = http.createServer();
  for (const server of [web, auth]) server.on('connection', socket => {
    peers.add(socket);
    socket.on('close', () => peers.delete(socket));
    socket.on('error', () => socket.destroy());
  });
  try {
    const endpoint = await launchUrl(child, AbortSignal.any([done, AbortSignal.timeout(60000)]));
    web.on('connection', incoming => {
      const upstream = net.connect(Number(endpoint.port), '127.0.0.1');
      upstream.on('error', () => incoming.destroy());
      upstream.on('close', () => incoming.destroy());
      incoming.on('close', () => upstream.destroy());
      incoming.pipe(upstream).pipe(incoming);
    });
    auth.on('request', async (req, res) => {
      const cancel = new AbortController();
      res.once('close', () => cancel.abort());
      res.setHeader('Cache-Control', 'no-store');
      try {
        if (req.method !== 'POST' || req.url !== '/') throw Error();
        const { superId, token } = await jsonBody(req);
        if (superId !== id || typeof token !== 'string' || !token.trim()) throw Error();
        const session = await authorize(endpoint, entryKey, { superId, token }, AbortSignal.any([done, cancel.signal]));
        res.end(JSON.stringify(session));
      } catch { res.writeHead(403).end(); }
    });
    await listenPrivate(web, path.join(dir, 'web.sock'));
    await listenPrivate(auth, path.join(dir, 'auth.sock'));
    console.log('个人 DSH Web 实例已就绪。');
    if (!done.aborted) await once(done, 'abort');
    if (!signal.aborted) throw Error('DSH 已停止');
  } finally {
    auth.close();
    web.close();
    for (const peer of peers) peer.destroy();
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      process.kill(-child.pid, 'SIGTERM');
      await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 5000).unref())]);
      if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGKILL');
    }
  }
}
