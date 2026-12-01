import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  dpapiProtect,
  invalidateDpapiCache,
  localCredRoot,
  readDpapiJsonBatchCached,
  readDpapiJsonCached,
} from './dpapi.mjs';

const LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(4));

function isDeadLock(file) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8').trim());
    if (!o || o.host !== os.hostname() || !Number.isSafeInteger(o.pid) || o.pid < 1 || !o.token) return null;
    try { process.kill(o.pid, 0); return null; } catch (e) { return e.code === 'ESRCH' ? o : null; }
  } catch { return null; }
}

function withFileLock(lockFile, dir, protectFn, fn) {
  fs.mkdirSync(dir, { recursive: true });
  try { protectFn('acl', '', dir); } catch {}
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
function writeDpapiJsonAtomic(filePath, obj, protectFn) {
  const cipher = protectFn('protect', Buffer.from(JSON.stringify(obj), 'utf8').toString('base64'));
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, cipher, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, filePath);
    invalidateDpapiCache(filePath);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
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
  return a.expired === b.expired ? (b.savedAt || '').localeCompare(a.savedAt || '') : a.expired ? 1 : -1;
}

export function createCredentialStore({ credRoot = localCredRoot(), legacyPrivateDir = null, protectFn = dpapiProtect } = {}) {
  const chamberDir = path.join(credRoot, 'chamber-sessions');
  const mmsDir = path.join(credRoot, 'mms-sessions');
  const superFile = path.join(credRoot, 'super-session.dpapi');
  const directoryFile = path.join(credRoot, 'workbench-association-directory.dpapi');
  const defaultMobileFile = path.join(credRoot, 'login-mobile.dpapi');
  const chamberMobilesFile = path.join(credRoot, 'chamber-mobiles.dpapi');

  // C2: read existing three-part chamber-sessions/*.dpapi AND legacy single-file session.dpapi, merging & deduplicating by (shId, branchId, adminId).
  function listAdminRaw() {
    const candidates = [];
    for (const dir of [chamberDir, path.join(chamberDir, 'sessions'), ...(legacyPrivateDir ? [path.join(legacyPrivateDir, 'sessions')] : [])]) {
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (/^\d+_\d+_\d+\.dpapi$/.test(name)) {
          candidates.push({ file: path.join(dir, name), tier: dir === chamberDir ? 0 : 1 });
        }
      }
    }
    const legacySingleFiles = [
      path.join(chamberDir, 'session.dpapi'),
      path.join(chamberDir, 'active-session.dpapi'),
      path.join(credRoot, 'session.dpapi'),
      ...(legacyPrivateDir ? [path.join(legacyPrivateDir, 'session.dpapi'), path.join(legacyPrivateDir, 'active-session.dpapi')] : []),
    ];
    for (const lf of legacySingleFiles) {
      if (fs.existsSync(lf)) candidates.push({ file: lf, tier: 2 });
    }
    if (!candidates.length) return [];

    const files = candidates.map(c => c.file);
    const parsed = readDpapiJsonBatchCached(files, protectFn);
    const dedup = new Map();
    for (let i = 0; i < parsed.length; i++) {
      const s = parsed[i];
      if (!s || !s.shId || !s.adminId || !s.token || !s.zToken) continue;
      const normalized = { ...s, shId: String(s.shId), branchId: String(s.branchId ?? '0'), adminId: String(s.adminId) };
      const idKey = `${normalized.shId}_${normalized.branchId}_${normalized.adminId}`;
      const cand = { file: files[i], tier: candidates[i].tier, session: normalized };
      const prev = dedup.get(idKey);
      if (!prev) {
        dedup.set(idKey, cand);
      } else if (cand.tier < prev.tier || (cand.tier === prev.tier && String(cand.session.savedAt || '') > String(prev.session.savedAt || ''))) {
        dedup.set(idKey, cand);
      }
    }
    return [...dedup.values()].sort((a, b) => a.file.localeCompare(b.file));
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
    return { total, items: rows.slice(0, Math.max(1, Math.min(50, limit))).map(publicAdminIdentity) };
  }

  function listWorkbenchAdmin({ directory = [], chamberQuery = '', offset = 0, limit = 30 } = {}) {
    const sessions = listAdminRaw().map(row => row.session);
    const savedChambers = new Set(sessions.map(session => session.shId));
    const saved = filterByChamberName(sessions, chamberQuery).sort(activeSessionsFirst).map(publicAdminIdentity);
    const unlogged = filterByChamberName(directory.filter(entry => !savedChambers.has(entry.shId)), chamberQuery)
      .map(({ shId, chamberName }) => ({ shId, chamberName, unlogged: true }));
    const rows = saved.concat(unlogged);
    return { savedTotal: sessions.length, total: rows.length, items: rows.slice(offset, offset + limit) };
  }

  // C4: resolve exactly one matching association identity; fail fast on ambiguity or mismatch.
  function resolveAdminSession({ chamber, shId, branchId, adminId, allowExpired = false } = {}) {
    const requestedName = String(chamber ?? '').trim();
    const requestedId = String(shId ?? '').trim();
    if (!requestedName && !requestedId) {
      throw Object.assign(new Error('必须明确指定目标协会（chamber 协会名 或 shId），禁止猜测协会。'), { code: 'TARGET_REQUIRED' });
    }
    const all = listAdminRaw();
    let matches = all;
    if (requestedName) {
      const exact = all.filter(r => r.session.chamberName === requestedName);
      matches = exact.length ? exact : all.filter(r => (r.session.chamberName || '').includes(requestedName));
    }
    if (requestedId) {
      const byId = all.filter(r => r.session.shId === requestedId);
      if (requestedName && (matches.length || byId.length) && !matches.some(r => r.session.shId === requestedId)) {
        const associations = new Map();
        for (const { session } of [...matches, ...byId]) {
          associations.set(session.shId, { shId: session.shId, chamberName: session.chamberName || '' });
        }
        const reason = `输入的协会名称「${requestedName}」与协会编号 ${requestedId}（${byId[0]?.session.chamberName || '本机未能核对名称'}）不一致。请确认本次操作的目标协会。`;
        throw Object.assign(new Error(reason), {
          code: 'ASSOCIATION_CONFIRMATION_REQUIRED',
          chamber: requestedName,
          shId: requestedId,
          candidates: [...associations.values()],
        });
      }
      matches = byId;
    }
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
    const valid = allowExpired ? matches : matches.filter(r => !r.session.expired);
    if (!valid.length) {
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

  function saveAdminSession(session) {
    const normalized = {
      schema: 1,
      ...session,
      shId: String(session.shId),
      branchId: String(session.branchId ?? '0'),
      adminId: String(session.adminId),
      expired: false,
      savedAt: session.savedAt || new Date().toISOString(),
    };
    const file = path.join(chamberDir, `${normalized.shId}_${normalized.branchId}_${normalized.adminId}.dpapi`);
    withFileLock(path.join(chamberDir, 'store.lock'), chamberDir, protectFn, () => {
      writeDpapiJsonAtomic(file, normalized, protectFn);
    });
    if (/^1\d{10}$/.test(String(normalized.loginMobile || ''))) {
      saveChamberMobile(normalized.shId, normalized.loginMobile);
    }
    return normalized;
  }

  // C2: expiring one association session never affects any other saved session (including legacy single-file sessions).
  function expireAdminSession(session) {
    const file = path.join(chamberDir, `${session.shId}_${session.branchId ?? '0'}_${session.adminId}.dpapi`);
    return withFileLock(path.join(chamberDir, 'store.lock'), chamberDir, protectFn, () => {
      if (fs.existsSync(file)) {
        const cur = readDpapiJsonCached(file, protectFn);
        if (cur.token !== session.token || cur.zToken !== session.zToken) return false;
        writeDpapiJsonAtomic(file, { ...cur, expired: true, lastCheckedAt: new Date().toISOString(), lastCheckStatus: 'expired' }, protectFn);
        return true;
      }
      writeDpapiJsonAtomic(file, {
        schema: 1,
        ...session,
        shId: String(session.shId),
        branchId: String(session.branchId ?? '0'),
        adminId: String(session.adminId),
        expired: true,
        lastCheckedAt: new Date().toISOString(),
        lastCheckStatus: 'expired',
      }, protectFn);
      return true;
    });
  }

  function loadSuperSession() {
    if (!fs.existsSync(superFile)) {
      throw Object.assign(new Error('尚未保存超管凭证，请调用 xhy_auth(action="prompt_super") 弹窗录入。'), { code: 'SUPER_NOT_FOUND' });
    }
    const s = readDpapiJsonCached(superFile, protectFn);
    if (s?.schema !== 1 || !s.token || !s.zToken) {
      throw Object.assign(new Error('超管凭证无效，请调用 xhy_auth(action="prompt_super") 重新录入。'), { code: 'SUPER_INVALID' });
    }
    if (s.expired) {
      throw Object.assign(new Error('超管凭证已过期，请调用 xhy_auth(action="prompt_super") 弹窗更新。'), { code: 'SUPER_EXPIRED' });
    }
    return s;
  }

  function saveSuperSession({ token, zToken }) {
    const cleanToken = String(token || '').replace(/^Bearer\s+/i, '').trim();
    const cleanZ = String(zToken || '').trim();
    if (!cleanToken || !cleanZ) throw new Error('超管 token 与 zToken 不能为空。');
    const s = { schema: 1, token: cleanToken, zToken: cleanZ, savedAt: new Date().toISOString(), expired: false };
    withFileLock(path.join(credRoot, 'super-session.lock'), credRoot, protectFn, () => {
      writeDpapiJsonAtomic(superFile, s, protectFn);
    });
    return { savedAt: s.savedAt, expired: false };
  }

  function expireSuperSession(session) {
    if (!fs.existsSync(superFile)) return false;
    return withFileLock(path.join(credRoot, 'super-session.lock'), credRoot, protectFn, () => {
      if (!fs.existsSync(superFile)) return false;
      const cur = readDpapiJsonCached(superFile, protectFn);
      if (session && (cur.token !== session.token || cur.zToken !== session.zToken)) return false;
      writeDpapiJsonAtomic(superFile, { ...cur, expired: true }, protectFn);
      return true;
    });
  }

  function superStatus() {
    if (!fs.existsSync(superFile)) return { present: false, expired: true };
    try {
      const s = readDpapiJsonCached(superFile, protectFn);
      return { present: true, expired: Boolean(s.expired), savedAt: s.savedAt || '' };
    } catch {
      return { present: true, expired: true, error: '无法解密超管凭证' };
    }
  }

  function loadChamberDirectory() {
    if (!fs.existsSync(directoryFile)) return null;
    try {
      const directory = readDpapiJsonCached(directoryFile, protectFn);
      if (directory?.schema === 1 && Array.isArray(directory.entries)) return directory;
    } catch {}
    return null;
  }

  // C4, C6: only replace the protected directory if the authorizing session is still current.
  function saveChamberDirectory(directory, session) {
    return withFileLock(path.join(credRoot, 'super-session.lock'), credRoot, protectFn, () => {
      const current = loadSuperSession();
      if (current.token !== session.token || current.zToken !== session.zToken) return false;
      writeDpapiJsonAtomic(directoryFile, directory, protectFn);
      return true;
    });
  }

  // C2: support both default login mobile and per-association login mobile.
  function loadDefaultMobile() {
    if (!fs.existsSync(defaultMobileFile)) return null;
    try {
      const d = readDpapiJsonCached(defaultMobileFile, protectFn);
      return /^1\d{10}$/.test(String(d?.mobile || '')) ? String(d.mobile) : null;
    } catch { return null; }
  }

  function saveDefaultMobile(mobile) {
    if (!/^1\d{10}$/.test(String(mobile || ''))) throw new Error('手机号必须为 11 位数字。');
    withFileLock(path.join(credRoot, 'login-mobile.lock'), credRoot, protectFn, () => {
      writeDpapiJsonAtomic(defaultMobileFile, { schema: 1, mobile: String(mobile) }, protectFn);
    });
    return maskMobile(mobile);
  }

  function loadChamberMobiles() {
    if (!fs.existsSync(chamberMobilesFile)) return {};
    try {
      const d = readDpapiJsonCached(chamberMobilesFile, protectFn);
      return d && typeof d.map === 'object' ? d.map : {};
    } catch { return {}; }
  }

  function saveChamberMobile(shId, mobile) {
    if (!/^\d+$/.test(String(shId || '')) || !/^1\d{10}$/.test(String(mobile || ''))) {
      throw new Error('协会 shId 与 11 位手机号均须有效。');
    }
    withFileLock(path.join(credRoot, 'chamber-mobiles.lock'), credRoot, protectFn, () => {
      const map = loadChamberMobiles();
      map[String(shId)] = String(mobile);
      writeDpapiJsonAtomic(chamberMobilesFile, { schema: 1, map }, protectFn);
    });
    return maskMobile(mobile);
  }

  function resolveMobileForChamber({ shId, chamber, explicitMobile } = {}) {
    if (explicitMobile) {
      if (!/^1\d{10}$/.test(String(explicitMobile))) throw new Error('登录手机号必须为 11 位数字。');
      return { mobile: String(explicitMobile), source: 'explicit' };
    }
    const all = listAdminRaw();
    const matched = all.find(({ session }) => shId
      ? session.shId === String(shId)
      : chamber && session.chamberName === String(chamber));
    if (matched && /^1\d{10}$/.test(String(matched.session.loginMobile || ''))) {
      return { mobile: String(matched.session.loginMobile), source: 'association-session' };
    }
    const targetShId = shId || matched?.session?.shId;
    if (targetShId) {
      const map = loadChamberMobiles();
      if (/^1\d{10}$/.test(String(map[String(targetShId)] || ''))) {
        return { mobile: String(map[String(targetShId)]), source: 'chamber-mobile-map' };
      }
    }
    const def = loadDefaultMobile();
    if (def) return { mobile: def, source: 'default-mobile' };
    return null;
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
      const s = parsed[i];
      if (!s || s.kind !== 'mms' || !s.shId || !s.userId || !s.token || !s.zToken) continue;
      out.push({ file: files[i], session: { ...s, shId: String(s.shId), userId: String(s.userId), memberId: String(s.memberId ?? '0'), offerId: String(s.offerId ?? '0'), companyId: String(s.companyId ?? '0'), level: String(s.level ?? '0') } });
    }
    return out;
  }

  function listMms({ shId = '', includeExpired = false, limit = 10 } = {}) {
    let rows = listMmsRaw().map(r => r.session);
    if (shId) rows = rows.filter(s => s.shId === String(shId));
    if (!includeExpired) rows = rows.filter(s => !s.expired);
    return { total: rows.length, items: rows.slice(0, Math.max(1, Math.min(50, limit))).map(publicMmsIdentity) };
  }

  function resolveMmsSession({ shId, userId, memberId, offerId, companyId, level } = {}) {
    if (!shId) throw Object.assign(new Error('MMS 操作必须显式指定 shId。'), { code: 'TARGET_REQUIRED' });
    let matches = listMmsRaw().filter(r => r.session.shId === String(shId));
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
    return valid[0];
  }

  function saveMmsSession(session) {
    const s = {
      schema: 1,
      kind: 'mms',
      ...session,
      shId: String(session.shId),
      userId: String(session.userId),
      memberId: String(session.memberId ?? '0'),
      offerId: String(session.offerId ?? '0'),
      companyId: String(session.companyId ?? '0'),
      level: String(session.level ?? '0'),
      expired: false,
      savedAt: session.savedAt || new Date().toISOString(),
    };
    const key = [s.shId, s.userId, s.memberId, s.offerId, s.companyId, s.level].join('_');
    const file = path.join(mmsDir, `${key}.dpapi`);
    withFileLock(path.join(mmsDir, 'store.lock'), mmsDir, protectFn, () => {
      writeDpapiJsonAtomic(file, s, protectFn);
    });
    return s;
  }

  function expireMmsSession(session) {
    const key = [session.shId, session.userId, session.memberId ?? '0', session.offerId ?? '0', session.companyId ?? '0', session.level ?? '0'].join('_');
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
    const matched = listAdminRaw().find(r => r.session.shId === String(shId) && !r.session.expired && r.session.version);
    return matched?.session?.version || '5.10.0.1110.1820';
  }

  return {
    credRoot,
    chamberDir,
    mmsDir,
    listAdmin,
    listWorkbenchAdmin,
    resolveAdminSession,
    saveAdminSession,
    expireAdminSession,
    loadSuperSession,
    saveSuperSession,
    expireSuperSession,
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
