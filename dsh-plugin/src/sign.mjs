import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { localCredRoot } from './dpapi.mjs';
import { assertAdminSessionUsable, DEFAULT_CONSOLE_VERSION } from './credentials.mjs';

export const ADMIN_ORIGIN = 'https://www.shanghuiyi.com';
export const MMS_ORIGIN = 'https://mms.xiehuiyi.com';

export const SERVICE_PREFIX = Object.freeze({
  admin: '/admin',
  resource: '/resource',
  'inner-admin': '/inner-admin',
  external: '/external',
  'cert-auto-node': '/cert-auto-node',
  super: '',
  'super-admin-path': '/admin',
  mms: '',
});

function emojiEncode(e) {
  return e.replace(/(?:\uD83D[\uDE00-\uDE4F])|(?:\uD83C[\uDF00-\uDFFF]|\uD83D[\uDC00-\uDDFF])|(?:\uD83D[\uDE80-\uDEFF])|(?:\uD83C[\uDDE0-\uDDFF])|[\u2600-\u26FF]|[\u2700-\u27BF]|(?:\uD83E[\uDD00-\uDDFF])|(?:\uD83E[\uDE70-\uDEFF])|[\uFE00-\uFE0F]|(?:[\uD840-\uD868][\uDC00-\uDFFF]|\uD869[\uDC00-\uDEDF])|(?:\uD869[\uDF00-\uDFFF]|[\uD86A-\uD86C][\uDC00-\uDFFF]|\uD86D[\uDC00-\uDF3F])|(?:\uD86D[\uDF40-\uDFFF]|\uD86E[\uDC00-\uDC1F])|(?:\uD86E[\uDC20-\uDFFF]|[\uD86F-\uD872][\uDC00-\uDFFF]|\uD873[\uDC00-\uDEAF])|(?:\uD873[\uDEB0-\uDFFF]|[\uD874-\uD879][\uDC00-\uDFFF]|\uD87A[\uDC00-\uDFEF])|(?:[\uD880-\uD883][\uDC00-\uDFFF]|\uD884[\uDC00-\uDF4F])|(?:\uD884[\uDF50-\uDFFF]|[\uD885-\uD887][\uDC00-\uDFFF]|\uD888[\uDC00-\uDFAF])/g, c => encodeURIComponent(c));
}

export function genSignStr(params) {
  if (typeof params === 'string') params = JSON.parse(params);
  const obj = { ...(params || {}) };
  const parts = [];
  for (const key of Object.keys(obj).sort()) {
    const value = obj[key];
    if (Number.isNaN(value) || value == null || value === '' || String(value).length === 0 || /^\s*$/.test(value)) continue;
    parts.push(key + '=' + (typeof value === 'object' ? JSON.stringify(value) : value));
  }
  return emojiEncode(parts.join('&'));
}

export function signParams(params, timestamp = Date.now(), secret = process.env.SHY_SIGN_SECRET || 'KKFSn7jU') {
  return {
    sign: crypto.createHash('md5').update(genSignStr(params) + timestamp + secret, 'utf8').digest('hex'),
    signTimeStamp: String(timestamp),
  };
}

export function encodeParams(obj) {
  const pairs = [];
  function walk(key, v) {
    if (v === undefined) return;
    if (v !== null && typeof v === 'object') {
      for (const k of Object.keys(v)) walk(`${key}[${k}]`, v[k]);
    } else {
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(v === null ? '' : String(v))}`);
    }
  }
  for (const k of Object.keys(obj || {})) walk(k, obj[k]);
  return pairs.join('&');
}

// C4: reject unsafe or off-origin API paths.
export function safePath(p) {
  if (typeof p !== 'string' || !/^\/[A-Za-z0-9_.{}/-]+$/.test(p) || p.startsWith('//') || p.includes('..')) {
    throw new Error('接口路径格式无效，必须是本站 / 开头路径。');
  }
  return p;
}

// C4: bind shId and branchId strictly to the resolved session so cross-association contamination cannot occur.
export function scopeAdminParams(input, session, injectIdentity = true) {
  if (!input || typeof input !== 'object') throw new Error('参数必须是对象或对象数组。');
  const copy = JSON.parse(JSON.stringify(input));
  const apply = p => {
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('顶层数组元素必须是对象。');
    if (Object.hasOwn(p, 'shId') && String(p.shId) !== String(session.shId)) {
      throw new Error(`参数 shId(${p.shId}) 与当前目标协会(${session.shId})不一致，已拦截。`);
    }
    if (injectIdentity) p.shId = session.shId;
    const branchId = String(session.branchId ?? '0');
    if (!/^\d+$/.test(branchId)) throw new Error('会话 branchId 格式无效。');
    if (BigInt(branchId) > 0n) {
      if (Object.hasOwn(p, 'branchId') && String(p.branchId) !== branchId) {
        throw new Error(`参数 branchId(${p.branchId}) 与当前分会身份(${branchId})不一致，已拦截。`);
      }
      if (injectIdentity) p.branchId = BigInt(branchId) <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(branchId) : branchId;
    }
    return p;
  };
  return Array.isArray(copy) ? copy.map(apply) : apply(copy);
}

// C4: bind MMS applicant parameters strictly to shId and userId.
export function scopeMmsParams(input, session) {
  if (!input || Array.isArray(input) || typeof input !== 'object') throw new Error('MMS 参数必须是对象。');
  const p = JSON.parse(JSON.stringify(input));
  if (Object.hasOwn(p, 'shId') && String(p.shId) !== String(session.shId)) {
    throw new Error(`MMS shId(${p.shId}) 与当前申请人所属协会(${session.shId})不一致，已拦截。`);
  }
  if (Object.hasOwn(p, 'userId') && String(p.userId) !== String(session.userId)) {
    throw new Error(`MMS userId(${p.userId}) 与当前申请人(${session.userId})不一致，已拦截。`);
  }
  p.shId = session.shId;
  return p;
}

// C6: prevent multipart upload from reading credential directories, DPAPI blobs, or private key files.
const FORBIDDEN_UPLOAD_EXT_RE = /\.(?:dpapi|key|pem|pfx|p12|jks|env)$/i;

export function readSafeUploadFile(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('上传文件路径无效。');
  const resolved = path.resolve(filePath);
  const credDir = path.resolve(localCredRoot()).toLowerCase();
  const low = resolved.toLowerCase();
  if (low === credDir || low.startsWith(credDir + path.sep) || /[\\/]\.private(?:[\\/]|$)/i.test(resolved) || FORBIDDEN_UPLOAD_EXT_RE.test(resolved)) {
    throw Object.assign(new Error('禁止上传凭证目录或私钥/敏感后缀文件。'), { code: 'SENSITIVE_FILE_BLOCKED' });
  }
  const st = fs.lstatSync(resolved);
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(`上传路径必须是普通本地文件：${path.basename(resolved)}`);
  return { filename: path.basename(resolved), bytes: fs.readFileSync(resolved) };
}

function buildMultipartBody(fields, files) {
  const boundary = '----XhyBoundary' + crypto.randomBytes(12).toString('hex');
  const chunks = [];
  const pushText = s => chunks.push(Buffer.from(s, 'utf8'));

  for (const [k, v] of Object.entries(fields || {})) {
    if (v === undefined || v === null) continue;
    const val = typeof v === 'object' ? JSON.stringify(v) : String(v);
    pushText(`--${boundary}\r\nContent-Disposition: form-data; name="${k.replace(/"/g, '_')}"\r\n\r\n${val}\r\n`);
  }
  for (const [fieldName, fileSpec] of Object.entries(files || {})) {
    const filePath = typeof fileSpec === 'string' ? fileSpec : fileSpec?.path;
    const { filename, bytes } = readSafeUploadFile(filePath);
    const mime = (typeof fileSpec === 'object' && fileSpec?.contentType) || 'application/octet-stream';
    pushText(`--${boundary}\r\nContent-Disposition: form-data; name="${fieldName.replace(/"/g, '_')}"; filename="${filename.replace(/"/g, '_')}"\r\nContent-Type: ${mime}\r\n\r\n`);
    chunks.push(bytes);
    pushText('\r\n');
  }
  pushText(`--${boundary}--\r\n`);
  return { boundary, body: Buffer.concat(chunks) };
}

export function signRequestParams(scopedParams, urlParams) {
  const signData = urlParams && !Array.isArray(scopedParams)
    ? Object.fromEntries(Object.entries(scopedParams).filter(([name]) => !Object.hasOwn(urlParams, name)))
    : scopedParams;
  return signParams(signData);
}

export function buildSignedRequest({ service = 'admin', authKind, method = 'GET', encoding, routePath, params = {}, urlParams, files, multipartFieldsOnly, session, consoleVersion, expectedShId }) {
  safePath(routePath);
  const upperMethod = String(method).toUpperCase();
  const enc = encoding || (upperMethod === 'GET' ? 'query' : 'form');
  const prefix = SERVICE_PREFIX[service];
  if (prefix === undefined) throw new Error(`不支持的服务类型：${service}`);

  const resolvedAuth = authKind || (service === 'super' || service === 'super-admin-path' ? service : service === 'mms' ? 'mms' : 'admin');
  const fullPath = prefix && !routePath.startsWith(prefix + '/') ? prefix + routePath : routePath;
  const url = new URL(ADMIN_ORIGIN + fullPath);
  let scopedParams = params;
  const headers = { Accept: 'application/json' };

  if (resolvedAuth === 'super') {
    if (expectedShId && params?.shId !== undefined && String(params.shId) !== String(expectedShId)) {
      throw new Error(`超管参数 shId(${params.shId}) 与目标协会(${expectedShId})不一致，已拦截。`);
    }
    headers.Authorization = 'Bearer ' + session.token;
    headers.Origin = ADMIN_ORIGIN;
    headers.Referer = ADMIN_ORIGIN + '/super/';
  } else if (resolvedAuth === 'super-admin-path') {
    // C4: super-admin field endpoints require explicit shId consistent with outer target shId.
    const paramShId = params?.shId !== undefined && params?.shId !== '' ? String(params.shId) : '';
    const targetShId = expectedShId ? String(expectedShId) : '';
    if (targetShId && paramShId && targetShId !== paramShId) {
      throw new Error(`超管字段参数 shId(${paramShId}) 与目标协会(${targetShId})不一致，已拦截。`);
    }
    const finalShId = targetShId || paramShId;
    if (!finalShId || !/^\d+$/.test(finalShId)) throw new Error('超管字段接口必须显式指定数字 shId。');
    scopedParams = { ...params, shId: finalShId };
    headers.Authorization = 'Bearer ' + session.token;
    headers['X-CONSOLE-VERSION'] = consoleVersion || DEFAULT_CONSOLE_VERSION;
    headers.Origin = ADMIN_ORIGIN;
    headers.Referer = ADMIN_ORIGIN + '/console/';
  } else if (resolvedAuth === 'mms') {
    scopedParams = scopeMmsParams(params, session);
    headers.Authorization = 'Bearer ' + session.token;
    if (session.zToken) headers['Z-TOKEN'] = session.zToken;
    headers.Origin = MMS_ORIGIN;
    headers.Referer = MMS_ORIGIN + '/';
    if (session.userAgent) headers['User-Agent'] = session.userAgent;
  } else {
    assertAdminSessionUsable(session);
    scopedParams = scopeAdminParams(params, session, !(urlParams && Array.isArray(params)));
    headers.Authorization = 'Bearer ' + session.token;
    headers['X-CONSOLE-VERSION'] = session.version || consoleVersion || DEFAULT_CONSOLE_VERSION;
    headers.Origin = ADMIN_ORIGIN;
    headers.Referer = ADMIN_ORIGIN + '/console/';
    if (session.userAgent) headers['User-Agent'] = session.userAgent;
    const now = Date.now() / 1000;
    const cookies = (session.cookies || []).filter(c =>
      (c.expires === -1 || c.expires > now) &&
      (c.domain === 'www.shanghuiyi.com' || c.domain === '.shanghuiyi.com' || c.domain === '.www.shanghuiyi.com') &&
      (url.pathname === c.path || url.pathname.startsWith(c.path.endsWith('/') ? c.path : c.path + '/'))
    );
    if (cookies.length) headers.Cookie = cookies.map(c => `${c.name}=${c.value}`).join('; ');
  }

  Object.assign(headers, signRequestParams(scopedParams, urlParams));
  let body;
  if (enc === 'json') {
    if (urlParams) url.search = encodeParams(urlParams);
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(scopedParams);
  } else if (enc === 'form') {
    if (Array.isArray(scopedParams)) throw new Error('form 编码不支持顶层数组参数。');
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = encodeParams(scopedParams);
  } else if (enc === 'multipart') {
    if (Array.isArray(scopedParams)) throw new Error('multipart 编码不支持顶层数组参数。');
    if (!multipartFieldsOnly && (!files || typeof files !== 'object' || !Object.keys(files).length)) {
      throw new Error('multipart 请求必须通过 files 参数提供至少一个本地上传文件，例如 files: { file: "C:/path/to/data.xlsx" }。');
    }
    const mp = buildMultipartBody(scopedParams, files);
    headers['Content-Type'] = `multipart/form-data; boundary=${mp.boundary}`;
    body = mp.body;
  } else {
    if (Array.isArray(scopedParams)) throw new Error('query 编码不支持顶层数组参数。');
    url.search = encodeParams(scopedParams);
  }

  return {
    url: url.toString(),
    init: { method: enc === 'query' ? 'GET' : upperMethod, headers, body, redirect: 'error' },
    scopedParams,
  };
}
