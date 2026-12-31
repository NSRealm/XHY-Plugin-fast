import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROTECT_SCRIPT = path.join(ROOT_DIR, 'protect.ps1');
const PROTECT_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PROTECT_SCRIPT, '-Action'];
const PROTECT_OPTIONS = { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024 };
const decryptCache = new Map();
const providers = new WeakMap();

// C2, C6: a new Keychain provider must authorize its own cache, even in the same host.
function providerId(fn) {
  const stamp = fn.cacheStamp?.();
  if (!providers.has(fn) || providers.get(fn).stamp !== stamp) providers.set(fn, { stamp });
  return providers.get(fn);
}

// C4: preserve 64-bit integer IDs as strings to prevent target/admin ID truncation.
export function parseLosslessJson(text) {
  return JSON.parse(String(text).replace(/^\uFEFF/, ''), (_k, v, ctx) => {
    if (typeof v === 'number' && ctx && typeof ctx.source === 'string' && /^-?\d+$/.test(ctx.source)) {
      const n = BigInt(ctx.source);
      if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) return ctx.source;
    }
    return v;
  });
}

// C6: redact credential keys and exact secret values from every output and error.
const SECRET_KEY_RE = /^(authorization|z[-_]?token|cookie|(?:user|initial|init|new|old)?(?:password|pwd)|secret|pollSecret|contact[-_]?secret|permanent[-_]?code|token|access[-_]?token|private[-_]?key|keybytes|mchKey|payCert|smscode|verifycode|tmpsecretid|tmpsecretkey|sessiontoken|credentials)$/i;

function credentialValues(value) {
  if (Array.isArray(value)) return value.flatMap(credentialValues);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([name, item]) => (
    SECRET_KEY_RE.test(name) && typeof item === 'string' ? [item] : credentialValues(item)
  ));
}

export function redact(value, secrets = [], requestParams) {
  const sessionValues = (Array.isArray(secrets) ? secrets : [secrets])
    .filter(v => typeof v === 'string' && v.length >= 6);
  const secretList = [...new Set([...sessionValues, ...credentialValues(requestParams).filter(Boolean)])]
    .sort((a, b) => b.length - a.length);
  function walk(node) {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        out[k] = SECRET_KEY_RE.test(k) && v != null && v !== '' ? '[REDACTED]' : walk(v);
      }
      return out;
    }
    if (typeof node === 'string') {
      let text = node;
      for (const s of secretList) text = text.split(s).join('[REDACTED]');
      return text;
    }
    return node;
  }
  return walk(value);
}

// C1, C2: invoke Windows DPAPI helper compatible with existing XiehuiyiAdminTools session files.
export function dpapiProtect(action, input = '', directory = '') {
  if (process.platform !== 'win32') throw new Error('仅支持 Windows DPAPI 凭证保护。');
  const args = [...PROTECT_ARGS, action];
  if (directory) args.push('-Directory', directory);
  const res = execFileSync('powershell.exe', args, {
    ...PROTECT_OPTIONS, input: String(input ?? ''),
  });
  return res.trim();
}

// C6: never include the batch input or decrypted response in an error.
function decodeBatch(raw, count) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch {}
  if (parsed?.schema !== 1 || !Array.isArray(parsed.results) || parsed.results.length !== count ||
      parsed.results.some(value => typeof value !== 'string' || !value)) {
    throw new Error('DPAPI 批量处理响应格式异常。');
  }
  return parsed.results;
}

export function dpapiBatch(operations, protectFn = dpapiProtect) {
  if (!operations.length) return [];
  if (protectFn !== dpapiProtect) {
    return operations.map(o => protectFn(o.action, o.input ?? '', o.directory, o.record));
  }
  const out = [];
  for (let i = 0; i < operations.length; i += 32) {
    const chunk = operations.slice(i, i + 32);
    const raw = dpapiProtect('batch', JSON.stringify({ schema: 1, operations: chunk }));
    out.push(...decodeBatch(raw, chunk.length));
  }
  return out;
}

// C2, C6: prepare the directories and existing records while the browser is still being sampled.
export async function prepareDpapiBatch(operations, protectFn = dpapiProtect) {
  if (protectFn !== dpapiProtect || process.platform !== 'win32') return dpapiBatch(operations, protectFn);
  const raw = await new Promise((resolve, reject) => {
    const fail = () => reject(new Error('未能准备 Windows 加密会话存储。'));
    const child = execFile('powershell.exe', [...PROTECT_ARGS, 'batch'], PROTECT_OPTIONS,
      (error, stdout) => error ? fail() : resolve(stdout));
    child.stdin.on('error', fail);
    child.stdin.end(JSON.stringify({ schema: 1, operations }));
  });
  return decodeBatch(raw, operations.length);
}

export function fileStamp(filePath) {
  const stat = fs.statSync(filePath);
  return `${stat.ino}:${stat.ctimeMs}:${stat.mtimeMs}:${stat.size}`;
}

// C2, C6: cache a separate copy of the exact record just committed under the shared identity lock.
export function cacheSavedAdmin(filePath, saved, protectFn = dpapiProtect) {
  const data = parseLosslessJson(JSON.stringify(saved));
  decryptCache.set(filePath, { stamp: fileStamp(filePath), data, provider: providerId(protectFn) });
}

export function readDpapiJsonCached(filePath, protectFn = dpapiProtect) {
  const stamp = fileStamp(filePath);
  const cached = decryptCache.get(filePath);
  if (cached && cached.stamp === stamp && cached.provider === providerId(protectFn)) return cached.data;
  const cipher = fs.readFileSync(filePath, 'utf8').trim();
  const plainB64 = protectFn('unprotect', cipher, undefined, filePath);
  const data = parseLosslessJson(Buffer.from(plainB64, 'base64').toString('utf8'));
  decryptCache.set(filePath, { stamp, data, provider: providerId(protectFn) });
  return data;
}

export function readDpapiJsonBatchCached(filePaths, protectFn = dpapiProtect) {
  const results = new Array(filePaths.length);
  const pending = [];
  if (!filePaths.length) return results;
  const provider = providerId(protectFn);
  for (let i = 0; i < filePaths.length; i++) {
    const fp = filePaths[i];
    const stamp = fileStamp(fp);
    const cached = decryptCache.get(fp);
    if (cached && cached.stamp === stamp && cached.provider === provider) {
      results[i] = cached.data;
    } else {
      pending.push({ index: i, filePath: fp, stamp, cipher: fs.readFileSync(fp, 'utf8').trim() });
    }
  }
  if (pending.length) {
    const plains = dpapiBatch(pending.map(p => ({ action: 'unprotect', input: p.cipher, record: p.filePath })), protectFn);
    for (let j = 0; j < pending.length; j++) {
      const p = pending[j];
      const data = parseLosslessJson(Buffer.from(plains[j], 'base64').toString('utf8'));
      decryptCache.set(p.filePath, { stamp: p.stamp, data, provider });
      results[p.index] = data;
    }
  }
  return results;
}

export function invalidateDpapiCache(filePath) {
  if (filePath) decryptCache.delete(filePath);
  else decryptCache.clear();
}

export function localCredRoot(env = process.env, platform = process.platform, home = os.homedir()) {
  if (platform === 'linux') {
    const base = env.XDG_DATA_HOME && path.isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : path.join(home, '.local', 'share');
    return path.join(base, 'XiehuiyiAdminTools');
  }
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'XiehuiyiAdminTools');
  const base = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return path.join(base, 'XiehuiyiAdminTools');
}
