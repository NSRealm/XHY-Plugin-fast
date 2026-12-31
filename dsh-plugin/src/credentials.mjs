import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { credentialProtection } from './platform/index.mjs';
import {
  cacheSavedAdmin,
  dpapiBatch,
  fileStamp,
  invalidateDpapiCache,
  localCredRoot,
  parseLosslessJson,
  prepareDpapiBatch,
  readDpapiJsonBatchCached,
  readDpapiJsonCached,
} from './dpapi.mjs';

const LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(4));

const WINDOWS_SHARED_LOCK_FLAGS = fs.constants.O_CREAT | fs.constants.O_RDWR | 0x10000000 | 0x0040;

// C2: share the desktop client's Windows exclusive, delete-on-close lock.
function withWindowsSharedLock(lockFile, fn) {
  const deadline = performance.now() + 1500;
  for (;;) {
    let fd;
    try {
      const entry = fs.lstatSync(lockFile, { throwIfNoEntry: false });
      if (entry && !entry.isFile()) throw new Error('凭证锁路径必须是普通文件。');
      fd = fs.openSync(lockFile, WINDOWS_SHARED_LOCK_FLAGS, 0o600);
    } catch (error) {
      if (error.code !== 'EBUSY') throw error;
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new Error('凭证存储正被其他操作占用，请稍后重试。');
      Atomics.wait(LOCK_SLEEP, 0, 0, Math.min(50, remaining));
      continue;
    }
    try { return fn(); }
    finally { fs.closeSync(fd); }
  }
}

function isDeadLock(file) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8').trim());
    if (!o || o.host !== os.hostname() || !Number.isSafeInteger(o.pid) || o.pid < 1 || !o.token) return null;
    try { process.kill(o.pid, 0); return null; } catch (e) { return e.code === 'ESRCH' ? o : null; }
  } catch { return null; }
}

function withFileLock(lockFile, dir, protectFn, fn, { shared = false } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (shared || process.platform !== 'win32') {
    protectFn('acl', '', dir);
  } else {
    try { protectFn('acl', '', dir); } catch {}
  }
  return withPreparedLock(lockFile, fn, shared);
}

function withPreparedLock(lockFile, fn, shared = false) {
  if (shared && process.platform === 'win32') return withWindowsSharedLock(lockFile, fn);
  const owner = { pid: process.pid, host: os.hostname(), token: crypto.randomUUID(), createdAt: new Date().toISOString() };
  let fd;
  for (let attempt = 0; attempt < 5; attempt++) {
    try { fd = fs.openSync(lockFile, 'wx', 0o600); break; }
    catch (e) {
      if (e.code === 'EEXIST') {
        const dead = isDeadLock(lockFile);
        if (dead) { try { fs.unlinkSync(lockFile); continue; } catch {} }
      }
      if ((e.code === 'EEXIST' || e.code === 'EPERM') && attempt < 4) {
        Atomics.wait(LOCK_SLEEP, 0, 0, 25 * (attempt + 1));
        continue;
      }
      throw new Error('凭证存储正被其他操作占用，请稍后重试。');
    }
  }
  try {
    fs.writeFileSync(fd, JSON.stringify(owner));
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(lockFile); } catch {}
  }
}

// C2, C6: atomic encrypted write so refreshing one credential never corrupts or leaks others.
function writeCipherAtomic(filePath, cipher) {
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, cipher, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, filePath);
    invalidateDpapiCache(filePath);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

function encodeJson(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

function writeDpapiJsonAtomic(filePath, obj, protectFn) {
  writeCipherAtomic(filePath, protectFn('protect', encodeJson(obj), undefined, filePath));
}

export const DEFAULT_CONSOLE_VERSION = '5.11.0.1202.2331';
const ADMIN_FILENAME = /^\d+_\d+_\d+\.dpapi$/;
const ADMIN_KEY = /^\d+_\d+_\d+$/;

export function adminSessionKey(session) {
  const ids = [session?.shId, session?.branchId ?? '0', session?.adminId];
  if (ids.some(id => (typeof id === 'number' && !Number.isSafeInteger(id)) || !/^\d+$/.test(String(id ?? '')))) return null;
  return ids.join('_');
}

function requiresAdminReauth(session) {
  return session?.reauthRequired === true || (typeof session?.zToken === 'string' && session.zToken.trim().length > 0);
}

export function assertAdminSessionUsable(session) {
  if (requiresAdminReauth(session)) {
    throw Object.assign(new Error('该协会的旧版会话需要重新登录，请调用 xhy_auth(action="login_admin")。'), {
      code: 'SESSION_REAUTH_REQUIRED', identity: publicAdminIdentity(session),
    });
  }
}

function normalizeAdminSession(raw, directoryName) {
  if (raw?.schema !== 1 || typeof raw.token !== 'string' || !raw.token.trim() || !adminSessionKey(raw)) return null;
  const { zToken, reauthRequired, shortName, browserStorage, ...session } = raw;
  // C2, C20: older shared sessions may store the abbreviation in chamberName.
  const { name, shortName: storedShortName, ...storage } = browserStorage ?? {};
  const fullName = raw.fullChamberName?.trim() || name?.trim() || directoryName(String(raw.shId));
  const knownShort = Object.hasOwn(raw, 'fullChamberName') || raw.chamberName === shortName || raw.chamberName === storedShortName;
  const normalized = {
    ...session,
    ...(fullName && { fullChamberName: fullName }),
    chamberName: fullName || (knownShort ? '' : raw.chamberName || ''),
    ...(browserStorage && { browserStorage: storage }),
    shId: String(raw.shId),
    branchId: String(raw.branchId ?? '0'),
    adminId: String(raw.adminId),
    version: raw.version || DEFAULT_CONSOLE_VERSION,
  };
  if (raw.currentIdentity?.branchId != null && String(raw.currentIdentity.branchId) !== normalized.branchId) return null;
  if (!requiresAdminReauth(raw)) return normalized;
  // C2, C6: leave the legacy identity selectable for login without making its credentials usable.
  const { token, cookies, ...identity } = normalized;
  return { ...identity, reauthRequired: true };
}

function normalizeSuperSession(raw) {
  if (raw?.schema !== 1 || typeof raw.token !== 'string' || !raw.token.trim()) return null;
  return { schema: 1, token: raw.token, savedAt: raw.savedAt, expired: Boolean(raw.expired),
    ...(raw.webOwner && { webOwner: raw.webOwner }) };
}

// C2, C4: MMS uses empty strings for absent roles. The encrypted store uses six numeric key parts.
const MMS_ID_FIELDS = ['shId', 'userId', 'memberId', 'offerId', 'companyId', 'level'];

export function normalizeMmsSession(raw) {
  if (raw?.kind !== 'mms' || typeof raw.token !== 'string' || !raw.token.trim()) return null;
  const session = { ...raw };
  for (const field of MMS_ID_FIELDS) {
    let value = raw[field];
    if (value == null || value === '') {
      if (field === 'shId' || field === 'userId') return null;
      value = '0';
    }
    if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null;
    if (!/^\d+$/.test(String(value))) return null;
    session[field] = String(value);
  }
  return session;
}

function mmsSessionKey(session) {
  return MMS_ID_FIELDS.map(field => session[field]).join('_');
}

export function maskMobile(mobile) {
  const s = String(mobile || '');
  return /^1\d{10}$/.test(s) ? `${s.slice(0, 3)}****${s.slice(-4)}` : '';
}

// C6: public identity summary never includes tokens, cookies, passwords, or raw mobile numbers.
export function publicAdminIdentity(s) {
  return {
    shId: String(s.shId),
    branchId: String(s.branchId ?? '0'),
    adminId: String(s.adminId),
    chamberName: String(s.chamberName || ''),
    adminName: String(s.adminName || ''),
    expired: Boolean(s.expired),
    ...(s.reauthRequired ? { reauthRequired: true } : {}),
    version: String(s.version || ''),
    savedAt: s.savedAt || '',
    hasLoginMobile: /^1\d{10}$/.test(String(s.loginMobile || '')),
    maskedMobile: maskMobile(s.loginMobile),
  };
}

export function publicMmsIdentity(s) {
  return {
    shId: String(s.shId),
    userId: String(s.userId),
    memberId: String(s.memberId ?? '0'),
    offerId: String(s.offerId ?? '0'),
    companyId: String(s.companyId ?? '0'),
    level: String(s.level ?? '0'),
    chamberName: String(s.chamberName || ''),
    username: String(s.username || ''),
    expired: Boolean(s.expired),
    savedAt: s.savedAt || '',
  };
}

function filterByChamberName(rows, query) {
  const keywords = String(query).normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
  if (!keywords.length) return rows;
  return rows.filter(row => {
    const name = String(row.chamberName || '').normalize('NFKC').toLowerCase();
    return keywords.every(keyword => name.includes(keyword));
  });
}

function activeSessionsFirst(a, b) {
  const inactiveA = Boolean(a.expired || a.reauthRequired);
  const inactiveB = Boolean(b.expired || b.reauthRequired);
  return inactiveA === inactiveB ? (b.savedAt || '').localeCompare(a.savedAt || '') : inactiveA ? 1 : -1;
}

export function createCredentialStore({ credRoot = localCredRoot(), legacyPrivateDir = null, temporarySuperToken, webOwner,
  protectFn = credentialProtection(credRoot) } = {}) {
  const chamberDir = path.join(credRoot, 'chamber-sessions');
  const chamberRecords = path.join(chamberDir, 'sessions');
  const ledgerFile = path.join(chamberDir, 'imported-identities.dpapi');
  const mmsDir = path.join(credRoot, 'mms-sessions');
  const superFile = path.join(credRoot, 'super-session.dpapi');
  const superLoginFile = path.join(credRoot, 'super-login.dpapi');
  const directoryFile = path.join(credRoot, 'workbench-association-directory.dpapi');
  const defaultMobileFile = path.join(credRoot, 'login-mobile.dpapi');
  const chamberMobilesFile = path.join(credRoot, 'chamber-mobiles.dpapi');
  const mobilesLock = path.join(credRoot, 'chamber-mobiles.lock');

  // C4, C20: use only the same association's cached directory entry, once per batch.
  function directoryNameLookup(entries) {
    let names;
    return shId => {
      names ??= new Map((entries ?? loadChamberDirectory()?.entries ?? []).map(row => [row.shId, row.chamberName]));
      return names.get(shId);
    };
  }

  function adminRecordNames(directory) {
    try { return fs.readdirSync(directory).filter(name => ADMIN_FILENAME.test(name)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }

  function forgottenAdminKeys() {
    if (!fs.existsSync(ledgerFile)) return new Set();
    const ledger = readDpapiJsonCached(ledgerFile, protectFn);
    if (ledger?.schema !== 1 || !Array.isArray(ledger.keys) || ledger.keys.some(key => !ADMIN_KEY.test(key))) {
      throw new Error('共享会话的删除记录无效，无法读取根目录的历史会话。');
    }
    return new Set(ledger.keys);
  }

  function currentAdminFile(key) {
    const canonical = path.join(chamberRecords, key + '.dpapi');
    if (fs.existsSync(canonical)) return canonical;
    const flat = path.join(chamberDir, key + '.dpapi');
    return fs.existsSync(flat) && !forgottenAdminKeys().has(key) ? flat : null;
  }

  // C2: prefer shared sessions/ records. Only consider previously shared per-identity files as a fallback.
  function listAdminRaw(directory) {
    const names = new Set(adminRecordNames(chamberRecords));
    const files = [...names].map(name => path.join(chamberRecords, name));
    const flat = adminRecordNames(chamberDir).filter(name => !names.has(name));
    if (flat.length) {
      const forgotten = forgottenAdminKeys();
      for (const name of flat) {
        if (!forgotten.has(path.basename(name, '.dpapi'))) files.push(path.join(chamberDir, name));
      }
    }
    const parsed = readDpapiJsonBatchCached(files, protectFn);
    const rows = [];
    const directoryName = directoryNameLookup(directory);
    for (let i = 0; i < files.length; i++) {
      const session = normalizeAdminSession(parsed[i], directoryName);
      if (!session || path.basename(files[i]) !== adminSessionKey(session) + '.dpapi') continue;
      rows.push({ file: files[i], session });
    }
    return rows.sort((a, b) => a.file.localeCompare(b.file));
  }

  function listAdmin({ query = '', chamberQuery = '', shId = '', includeExpired = false, limit = 10 } = {}) {
    let rows = listAdminRaw().map(r => r.session);
    if (shId) rows = rows.filter(s => s.shId === String(shId));
    if (query) {
      const q = String(query).trim().toLowerCase();
      rows = rows.filter(s => s.shId === q || (s.chamberName || '').toLowerCase().includes(q) || (s.adminName || '').toLowerCase().includes(q));
    }
    rows = filterByChamberName(rows, chamberQuery);
    if (!includeExpired) rows = rows.filter(s => !s.expired);
    rows.sort(activeSessionsFirst);
    const total = rows.length;
    const settings = mobileSettings();
    return { total, items: rows.slice(0, Math.max(1, Math.min(50, limit))).map(s => adminIdentity(s, settings)) };
  }

  function adminIdentity(session, settings = mobileSettings()) {
    const identity = publicAdminIdentity(session);
    return { ...identity, ...mobileSummary(session.shId, session, settings) };
  }

  function listWorkbenchAdmin({ directory = loadChamberDirectory()?.entries ?? [], chamberQuery = '', offset = 0, limit = 30 } = {}) {
    const sessions = listAdminRaw(directory).map(row => row.session);
    const savedChambers = new Set(sessions.map(session => session.shId));
    const saved = filterByChamberName(sessions, chamberQuery).sort(activeSessionsFirst);
    const unlogged = filterByChamberName(directory.filter(entry => !savedChambers.has(entry.shId)), chamberQuery);
    const settings = mobileSettings();
    const items = saved.concat(unlogged).slice(offset, offset + limit).map((row, i) => {
      if (offset + i < saved.length) return adminIdentity(row, settings);
      const { shId, chamberName } = row;
      return { shId, chamberName, unlogged: true, ...mobileSummary(shId, null, settings) };
    });
    return { savedTotal: sessions.length, total: saved.length + unlogged.length, items };
  }

  function associationCandidates(rows) {
    const byId = new Map();
    for (const { session: { shId, chamberName } } of rows) {
      if (!byId.get(shId)?.chamberName) byId.set(shId, { shId, chamberName: chamberName || '' });
    }
    return [...byId.values()];
  }

  // C2, C4: check the association before choosing an administrator or an independent applicant.
  function matchAssociationRows(all, chamber, shId) {
    const requestedName = String(chamber ?? '').trim();
    const requestedId = String(shId ?? '').trim();
    if (!requestedName && !requestedId) {
      throw Object.assign(new Error('必须明确指定目标协会（chamber 协会名 或 shId），禁止猜测协会。'), { code: 'TARGET_REQUIRED' });
    }
    let matches = all;
    if (requestedName) {
      const exact = all.filter(r => r.session.chamberName === requestedName);
      matches = exact.length ? exact : all.filter(r => (r.session.chamberName || '').includes(requestedName));
    }
    if (requestedId) {
      const byId = all.filter(r => r.session.shId === requestedId);
      if (requestedName && (matches.length || byId.length) && !matches.some(r => r.session.shId === requestedId)) {
        const candidates = associationCandidates([...matches, ...byId]);
        const idName = candidates.find(candidate => candidate.shId === requestedId)?.chamberName;
        const reason = `输入的协会名称「${requestedName}」与协会编号 ${requestedId}（${idName || '本机未能核对名称'}）不一致。请确认本次操作的目标协会。`;
        throw Object.assign(new Error(reason), {
          code: 'ASSOCIATION_CONFIRMATION_REQUIRED',
          chamber: requestedName,
          shId: requestedId,
          candidates,
        });
      }
      matches = byId;
    }
    return matches;
  }

  // C2, C4: name lookup identifies an association, not an administrator. Some MMS records lack a name.
  function resolveAssociation({ chamber, shId, includeMms = false }, applicants) {
    const admins = listAdminRaw();
    const rows = includeMms ? [...(applicants ?? listMmsRaw()), ...admins] : admins;
    const candidates = associationCandidates(matchAssociationRows(rows, chamber, shId));
    if (candidates.length > 1) {
      throw Object.assign(new Error('匹配到多个协会，请指定准确的 shId 或完整协会名称。'), {
        code: 'AMBIGUOUS_ASSOCIATION', candidates,
      });
    }
    if (!candidates.length) {
      throw Object.assign(new Error('未找到与名称匹配的本地协会信息，请核对协会名称或编号。'), {
        code: includeMms ? 'MMS_NOT_FOUND' : 'SESSION_NOT_FOUND',
      });
    }
    return candidates[0];
  }

  // C4: resolve exactly one matching association identity; fail fast on ambiguity or mismatch.
  function resolveAdminSession({ chamber, shId, branchId, adminId, allowExpired = false } = {}) {
    let matches = matchAssociationRows(listAdminRaw(), chamber, shId);
    if (branchId !== undefined && branchId !== null && branchId !== '') {
      matches = matches.filter(r => r.session.branchId === String(branchId));
    }
    if (adminId !== undefined && adminId !== null && adminId !== '') {
      matches = matches.filter(r => r.session.adminId === String(adminId));
    }
    if (!matches.length) {
      throw Object.assign(new Error(`未找到「${chamber || shId}」的本地协会会话，请调用 xhy_auth(action="login_admin") 登录。`), {
        code: 'SESSION_NOT_FOUND',
        target: { chamber: chamber || null, shId: shId || null },
      });
    }
    const distinctChambers = new Set(matches.map(r => r.session.shId));
    if (distinctChambers.size > 1) {
      throw Object.assign(new Error('匹配到多个不同协会，请指定准确的 shId 或完整协会名称。'), {
        code: 'AMBIGUOUS_ASSOCIATION',
        candidates: matches.slice(0, 8).map(r => publicAdminIdentity(r.session)),
      });
    }
    const valid = allowExpired ? matches : matches.filter(r => !r.session.expired && !r.session.reauthRequired);
    if (!valid.length) {
      const legacy = matches.find(r => r.session.reauthRequired);
      if (legacy) assertAdminSessionUsable(legacy.session);
      const sample = matches[0].session;
      throw Object.assign(new Error(`协会「${sample.chamberName || sample.shId}」(shId=${sample.shId}) 会话已过期，请调用 xhy_auth(action="login_admin") 重新登录。`), {
        code: 'SESSION_EXPIRED',
        identity: publicAdminIdentity(sample),
      });
    }
    if (valid.length > 1) {
      throw Object.assign(new Error(`协会「${valid[0].session.chamberName || valid[0].session.shId}」存在多个有效管理/分会身份，请指定 branchId 与 adminId 消歧。`), {
        code: 'AMBIGUOUS_IDENTITY',
        candidates: valid.map(r => publicAdminIdentity(r.session)),
      });
    }
    return valid[0];
  }

  function readFresh(file) {
    invalidateDpapiCache(file);
    return readDpapiJsonCached(file, protectFn);
  }

  // C2, C6: prepare only existing ciphertext and directory permissions. No new credential
  // goes to the helper before identity verification. Recheck the actual bytes under lock.
  function prepareAdminRecords(key, { mobile = false, background = false } = {}) {
    const dirs = mobile ? [credRoot, chamberDir, chamberRecords] : [chamberDir, chamberRecords];
    fs.mkdirSync(chamberRecords, { recursive: true, mode: 0o700 });
    const ops = dirs.map(directory => ({ action: 'acl', directory }));
    const files = [path.join(chamberRecords, key + '.dpapi')];
    if (mobile) files.push(chamberMobilesFile);
    const snapshots = new Map();
    for (const file of files) {
      let input;
      try { input = fs.readFileSync(file, 'utf8').trim(); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      snapshots.set(file, { input, index: ops.length });
      ops.push({ action: 'unprotect', input, record: file });
    }
    function prepared(results) {
      function read(file) {
        const old = snapshots.get(file);
        if (!old || fs.readFileSync(file, 'utf8').trim() !== old.input) return readFresh(file);
        try { return parseLosslessJson(Buffer.from(results[old.index], 'base64').toString('utf8')); }
        catch { throw new Error('本机登录记录格式无效，未覆盖原文件。'); }
      }
      return { key, mobile, read };
    }
    return background ? prepareDpapiBatch(ops, protectFn).then(prepared) : prepared(dpapiBatch(ops, protectFn));
  }

  function withAdminRecordLock(key, fn) {
    return withPreparedLock(path.join(chamberRecords, key + '.lock'), fn, true);
  }

  function loadCurrentAdminRecord(key, read) {
    const file = currentAdminFile(key);
    if (!file) return null;
    const current = normalizeAdminSession(read(file), directoryNameLookup());
    return adminSessionKey(current) === key ? current : null;
  }

  function saveAdminSession(session, prepared, mobileSource) {
    assertAdminSessionUsable(session);
    const normalized = normalizeAdminSession({
      ...session, schema: 1, expired: false, savedAt: session.savedAt || new Date().toISOString(),
    }, directoryNameLookup());
    if (!normalized) throw new Error('协会会话缺少有效的身份或 Authorization。');
    const key = adminSessionKey(normalized);
    const mobile = /^1\d{10}$/.test(String(normalized.loginMobile || ''));
    if (prepared?.key !== key || prepared.mobile !== mobile) prepared = prepareAdminRecords(key, { mobile });
    return withAdminRecordLock(key, () => {
      const previous = loadCurrentAdminRecord(key, prepared.read);
      const count = Number.isSafeInteger(previous?.usageCount) && previous.usageCount >= 0 ? previous.usageCount : 0;
      const lastUsedAt = Date.parse(previous?.lastUsedAt) > Date.parse(normalized.savedAt) ? previous.lastUsedAt : normalized.savedAt;
      const saved = {
        ...normalized,
        usageCount: Math.min(Number.MAX_SAFE_INTEGER, count + 1),
        lastUsedAt,
      };
      const file = path.join(chamberRecords, key + '.dpapi');
      const wroteBoth = mobile && withPreparedLock(mobilesLock, () => {
        const updated = updatedMobiles(saved.shId, saved.loginMobile, prepared.read, { mobileSource });
        if (!updated) return false;
        const [record, phones] = dpapiBatch([
          { action: 'protect', input: encodeJson(saved), record: file },
          { action: 'protect', input: encodeJson(updated), record: chamberMobilesFile },
        ], protectFn);
        writeCipherAtomic(file, record);
        writeCipherAtomic(chamberMobilesFile, phones);
        return true;
      });
      if (!wroteBoth) writeDpapiJsonAtomic(file, saved, protectFn);
      cacheSavedAdmin(file, saved, protectFn);
      return saved;
    });
  }

  // C2, C4: a version check must not count as another login or overwrite a concurrent desktop login.
  function updateAdminVersion(session, version) {
    const key = adminSessionKey(session);
    if (!key || !session.token || requiresAdminReauth(session) || !fs.existsSync(chamberDir)) return false;
    const prepared = prepareAdminRecords(key);
    return withAdminRecordLock(key, () => {
      const current = loadCurrentAdminRecord(key, prepared.read);
      if (!current || current.expired || current.reauthRequired || current.token !== session.token) return false;
      if (current.version === version) return true;
      if (current.version !== session.version) return false;
      const file = path.join(chamberRecords, key + '.dpapi');
      const updated = { ...current, version };
      writeDpapiJsonAtomic(file, updated, protectFn);
      cacheSavedAdmin(file, updated, protectFn);
      return true;
    });
  }

  // C2: a stale request can only expire the matching credential and cannot recreate a removed identity.
  function expireAdminSession(session) {
    const key = adminSessionKey(session);
    if (!key || !session.token || requiresAdminReauth(session) || !fs.existsSync(chamberDir)) return false;
    const prepared = prepareAdminRecords(key);
    return withAdminRecordLock(key, () => {
      const current = loadCurrentAdminRecord(key, prepared.read);
      if (!current || current.reauthRequired || current.token !== session.token) return false;
      writeDpapiJsonAtomic(path.join(chamberRecords, key + '.dpapi'), {
        ...current, expired: true, lastCheckedAt: new Date().toISOString(), lastCheckStatus: 'expired',
      }, protectFn);
      return true;
    });
  }

  // C2, C6, C24: a temporary identity must never expire or replace the saved identity.
  function superRecord(token) {
    const clean = typeof token === 'string' ? token.trim().replace(/^Bearer(?:\s+|$)/i, '') : '';
    if (!clean || /[\r\n]/.test(clean)) throw Object.assign(new Error('请提供有效的超管凭证。'), { code: 'SUPER_INVALID' });
    return { schema: 1, token: clean, savedAt: new Date().toISOString(), expired: false };
  }

  const temporary = temporarySuperToken === undefined ? null : superRecord(temporarySuperToken);

  function loadSuperSession() {
    if (temporary) {
      if (temporary.expired) throw Object.assign(new Error('本次连接的临时超管凭证已失效。'), { code: 'SUPER_EXPIRED' });
      return { ...temporary };
    }
    if (!fs.existsSync(superFile)) {
      throw Object.assign(new Error('尚未保存超管凭证，请调用 xhy_auth(action="prompt_super") 弹窗录入。'), { code: 'SUPER_NOT_FOUND' });
    }
    const session = normalizeSuperSession(readDpapiJsonCached(superFile, protectFn));
    if (webOwner && session?.webOwner !== webOwner) {
      throw Object.assign(new Error('无法确认已保存凭证的归属，请重新登录统一入口。'), { code: 'SUPER_OWNER_MISMATCH' });
    }
    if (!session) {
      throw Object.assign(new Error('超管凭证无效，请调用 xhy_auth(action="prompt_super") 重新录入。'), { code: 'SUPER_INVALID' });
    }
    if (session.expired) {
      throw Object.assign(new Error('超管凭证已过期，请调用 xhy_auth(action="prompt_super") 弹窗更新。'), { code: 'SUPER_EXPIRED' });
    }
    return session;
  }

  // C2, C4, C6, C29: cache only the binding and masked hints with the token. Decrypt the password only for login.
  function superLoginStatus() {
    if (temporary || !fs.existsSync(superFile) || !fs.existsSync(superLoginFile)) return null;
    const record = readDpapiJsonCached(superFile, protectFn);
    if (webOwner && record?.webOwner !== webOwner) return null;
    const login = record?.login;
    if (!login?.id) return null;
    return { id: login.id, accountHint: login.accountHint, mobileHint: login.mobileHint,
      enabled: login.enabled === true, rejected: login.rejected === true };
  }

  function changedSuperLogin() {
    return Object.assign(new Error('超管登录信息已变更，请刷新后再操作。'), { code: 'SUPER_CHANGED' });
  }

  function readSuperLogin(id) {
    if (!id || superLoginStatus()?.id !== id) throw changedSuperLogin();
    try {
      const encoded = protectFn('unprotect', fs.readFileSync(superLoginFile, 'utf8').trim(), undefined, superLoginFile);
      const data = parseLosslessJson(Buffer.from(encoded, 'base64').toString('utf8'));
      if (data.schema !== 1 || data.id !== id || !data.username || !maskMobile(data.mobile) || !data.password) throw changedSuperLogin();
      return { username: data.username, mobile: data.mobile, password: data.password };
    } catch (error) {
      if (['KEYCHAIN_UNAVAILABLE', 'LINUX_CREDENTIAL_UNAVAILABLE', 'SUPER_CHANGED'].includes(error.code)) throw error;
      throw new Error('无法读取本机加密的超管登录信息，请检查系统账号或钥匙串。');
    }
  }

  function withSuperLock(fn) {
    return withFileLock(path.join(credRoot, 'super-session.lock'), credRoot, protectFn, () => {
      invalidateDpapiCache(superFile);
      return fn();
    }, { shared: true });
  }

  // C2, C6, C29: encrypt both records before replacing either. Restore the previous ciphertext on failure.
  function replaceSuperLogin(session, cipher) {
    const next = protectFn('protect', encodeJson(session), undefined, superFile);
    const previous = fs.existsSync(superLoginFile) ? fs.readFileSync(superLoginFile) : null;
    if (cipher) writeCipherAtomic(superLoginFile, cipher);
    else if (previous) fs.unlinkSync(superLoginFile);
    try {
      writeCipherAtomic(superFile, next);
    } catch (error) {
      if (previous) writeCipherAtomic(superLoginFile, previous);
      else if (cipher) fs.unlinkSync(superLoginFile);
      throw error;
    }
  }

  // C4, C26, C29: pasted and unremembered credentials have no login id. Check the actual record under the write lock.
  function superRevision() {
    return fs.existsSync(superFile) ? fileStamp(superFile) : null;
  }

  function saveSuperSession({ token, superId }, { remember, renewId, expectedId, expectedRevision, fromEntry } = {}) {
    if (temporary) throw new Error('临时超管凭证仅供本次连接使用。');
    const session = superRecord(token);
    withSuperLock(() => {
      if (expectedRevision !== undefined && expectedRevision !== superRevision()) throw changedSuperLogin();
      if (expectedId !== undefined && (superLoginStatus()?.id ?? null) !== expectedId) throw changedSuperLogin();
      // C4, C29, C34, C36: an entry login refreshes only its owner's token, independently of password retention.
      if (webOwner) {
        const old = fs.existsSync(superFile) ? normalizeSuperSession(readDpapiJsonCached(superFile, protectFn)) : null;
        if (!/^[1-9]\d*$/.test(webOwner) || (old?.webOwner && old.webOwner !== webOwner) ||
            (superId !== webOwner && !(superId === undefined && !fromEntry && !old?.expired &&
              old?.webOwner === webOwner && old.token === session.token))) {
          throw Object.assign(new Error('无法确认凭证属于当前超管。请使用本人账号登录，换人请先退出。'), { code: 'SUPER_OWNER_MISMATCH' });
        }
        session.webOwner = webOwner;
        if (fromEntry && old?.webOwner === webOwner) {
          const login = superLoginStatus();
          writeDpapiJsonAtomic(superFile, { ...session, ...(login && { login }) }, protectFn);
          return;
        }
      }
      if (renewId) {
        const current = superLoginStatus();
        if (current?.id !== renewId || !current.enabled || current.rejected || !superStatus().expired) throw changedSuperLogin();
        writeDpapiJsonAtomic(superFile, { ...session, login: current }, protectFn);
      } else if (remember) {
        const { username, mobile, password } = remember;
        if (!username || !maskMobile(mobile) || !password) throw new Error('超管登录信息不完整，未保存。');
        const id = crypto.randomUUID();
        session.login = { id, accountHint: Array.from(username)[0] + '**', mobileHint: maskMobile(mobile), enabled: true, rejected: false };
        replaceSuperLogin(session, protectFn('protect', encodeJson({ schema: 1, id, username, mobile, password }), undefined, superLoginFile));
      } else {
        // C4, C29: a pasted token or unchecked new login must never fall back to the previous account.
        replaceSuperLogin(session, null);
      }
    });
    return { savedAt: session.savedAt, expired: false };
  }

  function changeSuperLogin(id, action) {
    if (temporary || !id) throw changedSuperLogin();
    return withSuperLock(() => {
      const login = superLoginStatus();
      if (login?.id !== id) throw changedSuperLogin();
      const session = normalizeSuperSession(readDpapiJsonCached(superFile, protectFn));
      if (!session) throw changedSuperLogin();
      if (action === 'forget') {
        replaceSuperLogin(session, null);
        return null;
      }
      if (action === 'reject' && session.expired && login.enabled) login.rejected = true;
      else if (!['enable', 'disable'].includes(action) || login.rejected) throw changedSuperLogin();
      login.enabled = action === 'enable';
      writeDpapiJsonAtomic(superFile, { ...session, login }, protectFn);
      return login;
    });
  }

  function expireSuperSession(session) {
    if (temporary) {
      if (session && temporary.token !== session.token) return false;
      temporary.expired = true;
      temporary.token = '';
      return true;
    }
    if (!fs.existsSync(superFile)) return false;
    return withSuperLock(() => {
      if (!fs.existsSync(superFile)) return false;
      const current = normalizeSuperSession(readDpapiJsonCached(superFile, protectFn));
      if (!current || (session && current.token !== session.token)) return false;
      const login = superLoginStatus();
      writeDpapiJsonAtomic(superFile, { ...current, ...(login && { login }), expired: true }, protectFn);
      return true;
    });
  }

  function superStatus() {
    if (temporary) return { present: true, temporary: true, expired: temporary.expired };
    if (!fs.existsSync(superFile)) return { present: false, expired: true };
    try {
      const session = normalizeSuperSession(readDpapiJsonCached(superFile, protectFn));
      if (webOwner && session?.webOwner !== webOwner) return { present: false, expired: true };
      if (session) return { present: true, expired: session.expired, savedAt: session.savedAt || '' };
      return { present: true, expired: true, error: '超管凭证无效' };
    } catch (error) {
      if (['KEYCHAIN_UNAVAILABLE', 'LINUX_CREDENTIAL_UNAVAILABLE'].includes(error?.code)) throw error;
      return { present: true, expired: true, error: '无法解密超管凭证' };
    }
  }

  function loadChamberDirectory() {
    if (!fs.existsSync(directoryFile)) return null;
    try {
      const directory = readDpapiJsonCached(directoryFile, protectFn);
      if (directory?.schema === 1 && Array.isArray(directory.entries)) return directory;
    } catch (error) {
      if (error?.code === 'LINUX_CREDENTIAL_UNAVAILABLE') throw error;
    }
    return null;
  }

  // C4, C6: only replace the protected directory if the authorizing session is still current.
  function saveChamberDirectory(directory, session) {
    if (temporary) return false;
    return withFileLock(path.join(credRoot, 'super-session.lock'), credRoot, protectFn, () => {
      invalidateDpapiCache(superFile);
      const current = loadSuperSession();
      if (current.token !== session.token) return false;
      writeDpapiJsonAtomic(directoryFile, directory, protectFn);
      return true;
    }, { shared: true });
  }

  // C2: support both default login mobile and per-association login mobile.
  function loadDefaultMobile() {
    if (!fs.existsSync(defaultMobileFile)) return null;
    try {
      const d = readDpapiJsonCached(defaultMobileFile, protectFn);
      return /^1\d{10}$/.test(String(d?.mobile || '')) ? String(d.mobile) : null;
    } catch (error) {
      if (['KEYCHAIN_UNAVAILABLE', 'LINUX_CREDENTIAL_UNAVAILABLE'].includes(error?.code)) throw error;
      return null;
    }
  }

  function saveDefaultMobile(mobile) {
    if (!/^1\d{10}$/.test(String(mobile || ''))) throw new Error('手机号必须为 11 位数字。');
    withFileLock(path.join(credRoot, 'login-mobile.lock'), credRoot, protectFn, () => {
      writeDpapiJsonAtomic(defaultMobileFile, { schema: 1, mobile: String(mobile) }, protectFn);
    }, { shared: true });
    return maskMobile(mobile);
  }

  function readMobileBindings(read) {
    if (!fs.existsSync(chamberMobilesFile)) return { schema: 1, map: {} };
    let data;
    try { data = read(chamberMobilesFile); }
    catch (error) {
      if (['KEYCHAIN_UNAVAILABLE', 'LINUX_CREDENTIAL_UNAVAILABLE'].includes(error?.code)) throw error;
      throw new Error('无法读取协会手机号记录，未覆盖原文件。');
    }
    const isMap = value => value && typeof value === 'object' && !Array.isArray(value);
    if (!isMap(data?.map) || (data.modes !== undefined && !isMap(data.modes))) {
      throw new Error('无法读取协会手机号记录，未覆盖原文件。');
    }
    return data;
  }

  function mobileSettings() {
    const { map, modes = {} } = readMobileBindings(file => readDpapiJsonCached(file, protectFn));
    return { map, modes, defaultMobile: loadDefaultMobile() };
  }

  // C2, C4: an explicit choice overrides the last login without changing any saved identity.
  // Legacy records without a choice keep their per-identity number ahead of the shared map.
  function selectMobile(shId, session, { map, modes, defaultMobile }) {
    const mode = modes[shId];
    if (mode !== 'default') {
      if (mode !== 'custom' && maskMobile(session?.loginMobile)) {
        return { mobile: String(session.loginMobile), source: 'association-session' };
      }
      if (maskMobile(map[shId])) return { mobile: String(map[shId]), source: 'chamber-mobile-map' };
    }
    if (!defaultMobile) return null;
    return { mobile: defaultMobile, source: 'default-mobile', confirmed: session?.loginMobile === defaultMobile };
  }

  function mobileSummary(shId, session, settings) {
    const selected = selectMobile(shId, session, settings);
    if (!selected) return session ? { maskedMobile: '', hasLoginMobile: false } : {};
    return {
      maskedMobile: maskMobile(selected.mobile),
      usesDefaultMobile: selected.source === 'default-mobile',
      hasLoginMobile: true,
    };
  }

  // C2: keep the desktop map compatible. An inherited number must follow later default changes.
  function updatedMobiles(shId, mobile, read, { mode, mobileSource } = {}) {
    const record = readMobileBindings(read);
    const previous = record.modes?.[shId];
    if (!mode) {
      if (previous === 'default' && mobileSource === 'dialog') mode = 'custom';
      else if (previous) return null;
      else if (mobileSource === 'default-mobile') mode = 'default';
    }
    const next = mode === 'default' ? undefined : String(mobile);
    if (previous === mode && record.map[shId] === next) return null;
    const map = { ...record.map };
    if (next === undefined) delete map[shId];
    else map[shId] = next;
    const updated = { ...record, map };
    if (mode) updated.modes = { ...record.modes, [shId]: mode };
    return updated;
  }

  function saveChamberMobile(shId, mobile, mode = 'custom') {
    if (!/^\d+$/.test(String(shId || '')) || !maskMobile(mobile)) {
      throw new Error('协会 shId 与 11 位手机号均须有效。');
    }
    withFileLock(mobilesLock, credRoot, protectFn, () => {
      const updated = updatedMobiles(shId, mobile, readFresh, { mode });
      if (updated) writeDpapiJsonAtomic(chamberMobilesFile, updated, protectFn);
    });
    return maskMobile(mobile);
  }

  // C2, C4, C6: a directory-only card is editable before login. Match the name and ID locally.
  function setWorkbenchMobile({ action, shId, chamber, mobile }) {
    if (action !== 'use_default' && (typeof mobile !== 'string' || !maskMobile(mobile))) {
      throw Object.assign(new Error('请输入 11 位登录手机号。'), { code: 'INVALID_MOBILE' });
    }
    if (action === 'set_default' && shId === undefined && chamber === undefined) {
      return { maskedMobile: saveDefaultMobile(mobile) };
    }
    if (!['set_chamber', 'use_default'].includes(action) || typeof shId !== 'string' ||
        !/^\d+$/.test(shId) || typeof chamber !== 'string') {
      throw Object.assign(new Error('请选择要设置手机号的协会。'), { code: 'TARGET_REQUIRED' });
    }
    const directory = loadChamberDirectory()?.entries ?? [];
    const matches = row => row.shId === shId && row.chamberName === chamber;
    if (!directory.some(matches) && !listAdminRaw(directory).some(({ session }) => matches(session))) {
      throw Object.assign(new Error('协会名称和编号未能同时核对，请刷新会话后重试。'), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
    }
    const useDefault = action === 'use_default';
    const number = useDefault ? loadDefaultMobile() : mobile;
    if (!number) throw Object.assign(new Error('请先在概览中设置默认手机号。'), { code: 'DEFAULT_MOBILE_REQUIRED' });
    const hint = saveChamberMobile(shId, number, useDefault ? 'default' : 'custom');
    return { shId, maskedMobile: hint, usesDefaultMobile: useDefault };
  }

  function resolveMobileForChamber({ shId, chamber, branchId, adminId, explicitMobile } = {}) {
    if (explicitMobile) {
      if (!maskMobile(explicitMobile)) throw new Error('登录手机号必须为 11 位数字。');
      return { mobile: String(explicitMobile), source: 'explicit' };
    }
    const rows = listAdminRaw();
    let targetShId = shId && String(shId);
    // C2, C4: a full name can identify a configured directory card before its first login.
    if (!targetShId && chamber) {
      const ids = new Set();
      for (const { session } of rows) if (session.chamberName === chamber) ids.add(session.shId);
      for (const entry of loadChamberDirectory()?.entries ?? []) if (entry.chamberName === chamber) ids.add(entry.shId);
      if (ids.size > 1) {
        throw Object.assign(new Error('有多个同名协会，请确认协会编号后再登录。'), { code: 'AMBIGUOUS_ASSOCIATION' });
      }
      [targetShId] = ids;
    }
    const matched = rows.find(({ session }) =>
      session.shId === targetShId &&
      (!branchId || session.branchId === String(branchId)) && (!adminId || session.adminId === String(adminId)));
    const selected = selectMobile(targetShId, matched?.session, mobileSettings());
    return selected && !shId && targetShId ? { ...selected, shId: targetShId } : selected;
  }

  // C2: read existing MMS applicant sessions from LocalAppData and legacy .private/mms-sessions.
  function listMmsRaw() {
    const dirs = [mmsDir];
    if (legacyPrivateDir) dirs.push(path.join(legacyPrivateDir, 'mms-sessions'));
    const seen = new Set();
    const files = [];
    for (const dir of dirs) {
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (/^\d+(?:_\d+){5}\.dpapi$/.test(name) && !seen.has(name)) {
          seen.add(name);
          files.push(path.join(dir, name));
        }
      }
    }
    if (!files.length) return [];
    const parsed = readDpapiJsonBatchCached(files, protectFn);
    const out = [];
    for (let i = 0; i < parsed.length; i++) {
      const session = normalizeMmsSession(parsed[i]);
      if (session) out.push({ file: files[i], session });
    }
    return out;
  }

  function listMms({ shId = '', includeExpired = false, limit = 10 } = {}) {
    let rows = listMmsRaw().map(r => r.session);
    if (shId) rows = rows.filter(s => s.shId === String(shId));
    if (!includeExpired) rows = rows.filter(s => !s.expired);
    return { total: rows.length, items: rows.slice(0, Math.max(1, Math.min(50, limit))).map(publicMmsIdentity) };
  }

  function resolveMmsSession({ chamber, shId, userId, memberId, offerId, companyId, level } = {}) {
    const applicants = listMmsRaw();
    shId = String(shId ?? '').trim();
    let resolvedName;
    if (String(chamber ?? '').trim()) {
      const association = resolveAssociation({ chamber, shId, includeMms: true }, applicants);
      shId = association.shId;
      resolvedName = association.chamberName;
    }
    if (!shId) throw Object.assign(new Error('MMS 操作需要指定协会名称或 shId。'), { code: 'TARGET_REQUIRED' });
    let matches = applicants.filter(r => r.session.shId === shId);
    for (const [k, v] of [['userId', userId], ['memberId', memberId], ['offerId', offerId], ['companyId', companyId], ['level', level]]) {
      if (v !== undefined && v !== null && v !== '') matches = matches.filter(r => r.session[k] === String(v));
    }
    if (!matches.length) {
      throw Object.assign(new Error(`未找到协会 shId=${shId} 的 MMS 申请人会话，请调用 xhy_auth(action="login_mms") 登录。`), { code: 'MMS_NOT_FOUND' });
    }
    const valid = matches.filter(r => !r.session.expired);
    if (!valid.length) {
      throw Object.assign(new Error(`协会 shId=${shId} 的 MMS 申请人会话已过期，请重新登录。`), { code: 'MMS_EXPIRED', candidates: matches.map(r => publicMmsIdentity(r.session)) });
    }
    if (valid.length > 1) {
      throw Object.assign(new Error('匹配到多个 MMS 申请人身份，请补充 userId/memberId/offerId/level 消歧。'), { code: 'AMBIGUOUS_MMS', candidates: valid.map(r => publicMmsIdentity(r.session)) });
    }
    return resolvedName ? { ...valid[0], chamberName: resolvedName } : valid[0];
  }

  function saveMmsSession(session) {
    const s = normalizeMmsSession({
      schema: 1,
      ...session,
      kind: 'mms',
      expired: false,
      savedAt: session.savedAt || new Date().toISOString(),
    });
    if (!s) throw new Error('MMS 申请人身份或凭证无效，未保存会话。');
    const key = mmsSessionKey(s);
    const file = path.join(mmsDir, `${key}.dpapi`);
    withFileLock(path.join(mmsDir, 'store.lock'), mmsDir, protectFn, () => {
      writeDpapiJsonAtomic(file, s, protectFn);
    });
    return s;
  }

  function expireMmsSession(session) {
    const normalized = normalizeMmsSession({ ...session, kind: 'mms' });
    if (!normalized) return false;
    const key = mmsSessionKey(normalized);
    for (const dir of [mmsDir, ...(legacyPrivateDir ? [path.join(legacyPrivateDir, 'mms-sessions')] : [])]) {
      const file = path.join(dir, `${key}.dpapi`);
      if (!fs.existsSync(file)) continue;
      withFileLock(path.join(dir, 'store.lock'), dir, protectFn, () => {
        if (!fs.existsSync(file)) return;
        const cur = readDpapiJsonCached(file, protectFn);
        if (cur.token !== session.token || cur.zToken !== session.zToken) return;
        writeDpapiJsonAtomic(file, { ...cur, expired: true }, protectFn);
      });
      return true;
    }
    return false;
  }

  function resolveConsoleVersion(shId) {
    if (process.env.XHY_SUPER_CONSOLE_VERSION) return process.env.XHY_SUPER_CONSOLE_VERSION;
    const matched = listAdminRaw().find(r => r.session.shId === String(shId) && !r.session.expired && !r.session.reauthRequired && r.session.version);
    return matched?.session?.version || DEFAULT_CONSOLE_VERSION;
  }

  return {
    credRoot,
    checkStorage: () => { protectFn.cacheStamp?.(); },
    chamberDir,
    mmsDir,
    listAdmin,
    listWorkbenchAdmin,
    adminIdentity,
    setWorkbenchMobile,
    resolveAssociation,
    resolveAdminSession,
    prepareAdminSave: async session => prepareAdminRecords(adminSessionKey(session), { mobile: true, background: true }),
    saveAdminSession,
    updateAdminVersion,
    expireAdminSession,
    loadSuperSession,
    superRevision,
    saveSuperSession,
    expireSuperSession,
    superLoginStatus,
    readSuperLogin,
    changeSuperLogin,
    clearTemporarySuperSession() {
      if (temporary) expireSuperSession(temporary);
    },
    superStatus,
    loadChamberDirectory,
    saveChamberDirectory,
    loadDefaultMobile,
    saveDefaultMobile,
    saveChamberMobile,
    resolveMobileForChamber,
    listMms,
    resolveMmsSession,
    saveMmsSession,
    expireMmsSession,
    resolveConsoleVersion,
  };
}
