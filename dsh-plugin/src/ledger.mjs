import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { localCredRoot, redact } from './dpapi.mjs';
import { extractTypedHandles, parseHandle } from './handles.mjs';

function canonicalJson(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(val).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(val[k])).join(',') + '}';
}

export function createWriteLedger({ stateDir = path.join(localCredRoot(), 'dsh-state') } = {}) {
  const ledgerFile = path.join(stateDir, 'write-ledger.json');
  const objectStateFile = path.join(stateDir, 'object-state.json');
  const objectStateLock = path.join(stateDir, 'object-state.lock');
  const snapshotsDir = path.join(stateDir, 'snapshots');
  const readReceipts = new Map();
  const reservedReceipts = new Map();
  const SCOPE_LEASE_MS = 5 * 60 * 1000;
  const LOCK_STALE_MS = 5000;
  const sleepBuf = new Int32Array(new SharedArrayBuffer(4));

  function ensureDirs() {
    fs.mkdirSync(snapshotsDir, { recursive: true, mode: 0o700 });
  }

  function atomicReplace(tmp, dest) {
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        fs.renameSync(tmp, dest);
        return;
      } catch (err) {
        if ((err?.code === 'EPERM' || err?.code === 'EBUSY') && attempt < 5) {
          Atomics.wait(sleepBuf, 0, 0, 5 * (attempt + 1));
          continue;
        }
        try { fs.unlinkSync(tmp); } catch {}
        throw err;
      }
    }
  }

  // C4, C5: cross-instance file mutex so Harness and MCP sharing stateDir coordinate epochs and in-flight scopes atomically.
  function withObjectStateLock(fn) {
    ensureDirs();
    let acquired = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      try {
        const fd = fs.openSync(objectStateLock, 'wx', 0o600);
        fs.writeSync(fd, `${process.pid}:${Date.now()}`);
        fs.closeSync(fd);
        acquired = true;
        break;
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
        try {
          const st = fs.statSync(objectStateLock);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            try { fs.unlinkSync(objectStateLock); } catch {}
            continue;
          }
        } catch {}
        Atomics.wait(sleepBuf, 0, 0, 5);
      }
    }
    if (!acquired) throw new Error('等待跨实例对象状态锁超时，请稍后重试。');
    try {
      return fn();
    } finally {
      try { fs.unlinkSync(objectStateLock); } catch {}
    }
  }

  function readObjectState() {
    if (!fs.existsSync(objectStateFile)) return { epochs: {}, scopes: {} };
    try {
      const parsed = JSON.parse(fs.readFileSync(objectStateFile, 'utf8'));
      const now = Date.now();
      const rawScopes = parsed && typeof parsed.scopes === 'object' && parsed.scopes ? parsed.scopes : {};
      const scopes = {};
      for (const [k, v] of Object.entries(rawScopes)) {
        if (v && typeof v === 'object' && Number(v.expiresAtMs || 0) > now) scopes[k] = v;
      }
      const epochs = parsed && typeof parsed.epochs === 'object' && parsed.epochs ? parsed.epochs : {};
      return { epochs, scopes };
    } catch {
      return { epochs: {}, scopes: {} };
    }
  }

  function writeObjectState(state) {
    ensureDirs();
    const tmp = `${objectStateFile}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    atomicReplace(tmp, objectStateFile);
  }

  // C4, C5: monotonic per-object mutation epoch persisted in stateDir invalidates prior receipts and in-flight reads across all plugin instances.
  function snapshotEpochs(objectKeys = []) {
    const { epochs } = readObjectState();
    const snap = {};
    for (const k of objectKeys) {
      if (k) snap[String(k)] = Number(epochs[String(k)] || 0);
    }
    return snap;
  }

  function bumpMutationEpoch(objectKeys = []) {
    const keys = [...new Set(objectKeys.filter(Boolean).map(String))];
    if (!keys.length) return;
    withObjectStateLock(() => {
      const state = readObjectState();
      for (const key of keys) {
        state.epochs[key] = Number(state.epochs[key] || 0) + 1;
      }
      writeObjectState(state);
    });
  }

  function readLedger() {
    if (!fs.existsSync(ledgerFile)) return { entries: {} };
    try { return JSON.parse(fs.readFileSync(ledgerFile, 'utf8')); }
    catch { return { entries: {} }; }
  }

  function writeLedger(data) {
    ensureDirs();
    const tmp = `${ledgerFile}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, ledgerFile);
  }

  function latestFormConfigData(expectedTarget) {
    let matched = null;
    for (const rec of readReceipts.values()) {
      if (rec.stale) continue;
      if (rec.opId !== 'chamberConfig.formConfig' && rec.routePath !== '/chamberConfig/formConfig') continue;
      if (String(expectedTarget?.shId || '') !== rec.target.shId) continue;
      if (expectedTarget?.branchId !== undefined && String(expectedTarget.branchId ?? '0') !== rec.target.branchId) continue;
      if (expectedTarget?.adminId !== undefined && String(expectedTarget.adminId || '') !== rec.target.adminId) continue;
      matched = rec.data;
    }
    return matched;
  }

  // C4, C5: issue read receipts bound to exact identity, pre-dispatch object mutation epoch, and typed resource handles.
  function recordReadReceipt({ target, opId, routePath, method, encoding, params, data, objectKeys = [], startEpochs = null }) {
    const readReceiptId = `rr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const keys = Array.isArray(objectKeys) ? objectKeys.filter(Boolean).map(String) : [];
    const endEpochs = snapshotEpochs(keys);
    const baselineEpochs = startEpochs || endEpochs;
    const stale = Boolean(startEpochs && keys.some(k => (endEpochs[k] || 0) !== (baselineEpochs[k] || 0)));
    const formConfigData = (opId === 'form.pageWithAnswer' || routePath === '/form/pageWithAnswer')
      ? latestFormConfigData(target)
      : null;
    const { byHandle, summary } = extractTypedHandles({
      readReceiptId,
      opId,
      routePath,
      params,
      data,
      formConfigData,
    });
    readReceipts.set(readReceiptId, {
      readReceiptId,
      createdAtMs: Date.now(),
      target: {
        service: String(target?.service || 'admin'),
        shId: String(target?.shId || ''),
        branchId: String(target?.branchId ?? '0'),
        adminId: String(target?.adminId || ''),
        userId: String(target?.userId || ''),
      },
      opId: opId || null,
      routePath,
      method,
      encoding,
      params,
      data,
      objectKeys: keys,
      startEpochs: baselineEpochs,
      stale,
      typedHandles: byHandle,
      handleSummary: summary,
    });
    if (readReceipts.size > 120) {
      const oldest = readReceipts.keys().next().value;
      readReceipts.delete(oldest);
    }
    return readReceiptId;
  }

  function getReceiptHandles(readReceiptId) {
    return readReceipts.get(String(readReceiptId || ''))?.handleSummary || [];
  }

  // C4, C5: resolve a typed resource handle against its verified, non-stale, identity-bound read receipt.
  function resolveHandle(handle, expectedTarget, allowedKinds = null) {
    const parsed = parseHandle(handle);
    if (!parsed) return { ok: false, reason: 'INVALID_HANDLE' };
    const rec = getVerifiedReadReceipt(parsed.readReceiptId, expectedTarget);
    if (!rec) return { ok: false, reason: 'RECEIPT_EXPIRED_OR_STALE', readReceiptId: parsed.readReceiptId };
    const obj = rec.typedHandles?.get(String(handle).trim());
    if (!obj) return { ok: false, reason: 'HANDLE_NOT_FOUND', readReceiptId: parsed.readReceiptId };
    if (Array.isArray(allowedKinds) && allowedKinds.length > 0 && !allowedKinds.includes(obj.kind)) {
      return { ok: false, reason: 'HANDLE_TYPE_MISMATCH', actualKind: obj.kind, expectedKinds: allowedKinds, object: obj };
    }
    return { ok: true, receipt: rec, object: obj };
  }

  function getVerifiedReadReceipt(readReceiptId, expectedTarget) {
    const rec = readReceipts.get(String(readReceiptId || ''));
    if (!rec) return null;
    if (Date.now() - rec.createdAtMs > 15 * 60 * 1000) {
      readReceipts.delete(rec.readReceiptId);
      return null;
    }
    if (rec.stale) {
      readReceipts.delete(rec.readReceiptId);
      return null;
    }
    if (Array.isArray(rec.objectKeys) && rec.objectKeys.length) {
      const { epochs } = readObjectState();
      if (rec.objectKeys.some(k => Number(epochs[k] || 0) !== Number(rec.startEpochs?.[k] || 0))) {
        readReceipts.delete(rec.readReceiptId);
        return null;
      }
    }
    if (String(expectedTarget?.shId || '') !== rec.target.shId) return null;
    if (expectedTarget?.branchId !== undefined && String(expectedTarget.branchId ?? '0') !== rec.target.branchId) return null;
    if (expectedTarget?.adminId !== undefined && String(expectedTarget.adminId || '') !== rec.target.adminId) return null;
    if (expectedTarget?.userId !== undefined && String(expectedTarget.userId || '') !== rec.target.userId) return null;
    return rec;
  }

  // C4, C5: two-phase cross-instance reservation atomically verifies persisted epochs and acquires the shared scope lease in stateDir.
  function reserveWriteReceipt({ readReceiptId, scopeKey, ownerToken }) {
    const rid = readReceiptId ? String(readReceiptId) : '';
    const rec = rid ? readReceipts.get(rid) : null;
    if (rid) {
      if (!rec) return { ok: false, reason: 'RECEIPT_CONSUMED' };
      const holder = reservedReceipts.get(rid);
      if (holder && holder !== ownerToken) return { ok: false, reason: 'RECEIPT_IN_FLIGHT' };
    }
    const needsDiskCheck = Boolean(scopeKey || (rec?.objectKeys?.length));
    if (needsDiskCheck) {
      const diskRes = withObjectStateLock(() => {
        const state = readObjectState();
        if (rec?.objectKeys?.some(k => Number(state.epochs[k] || 0) !== Number(rec.startEpochs?.[k] || 0))) {
          readReceipts.delete(rid);
          return { ok: false, reason: 'RECEIPT_CONSUMED' };
        }
        if (scopeKey) {
          const holder = state.scopes[scopeKey];
          if (holder && holder.ownerToken !== ownerToken) return { ok: false, reason: 'SCOPE_IN_FLIGHT' };
          state.scopes[scopeKey] = { ownerToken, pid: process.pid, expiresAtMs: Date.now() + SCOPE_LEASE_MS };
          writeObjectState(state);
        }
        return { ok: true };
      });
      if (!diskRes.ok) return diskRes;
    }
    if (rid) reservedReceipts.set(rid, ownerToken);
    return { ok: true };
  }

  function releaseWriteReceipt({ readReceiptId, scopeKey, ownerToken } = {}) {
    const rid = readReceiptId ? String(readReceiptId) : '';
    if (rid && reservedReceipts.get(rid) === ownerToken) reservedReceipts.delete(rid);
    if (scopeKey) {
      withObjectStateLock(() => {
        const state = readObjectState();
        if (state.scopes[scopeKey]?.ownerToken === ownerToken) {
          delete state.scopes[scopeKey];
          writeObjectState(state);
        }
      });
    }
  }

  function commitWriteReceipt({ readReceiptId, scopeKey, ownerToken, invalidate } = {}) {
    const rid = readReceiptId ? String(readReceiptId) : '';
    if (rid) {
      readReceipts.delete(rid);
      if (reservedReceipts.get(rid) === ownerToken) reservedReceipts.delete(rid);
    }
    if (invalidate) invalidateReadReceipts(invalidate);
    if (scopeKey) {
      withObjectStateLock(() => {
        const state = readObjectState();
        if (state.scopes[scopeKey]?.ownerToken === ownerToken) {
          delete state.scopes[scopeKey];
          writeObjectState(state);
        }
      });
    }
  }

  // C4, C5: consume used read receipts and invalidate stale receipts for the mutated object after a write succeeds.
  function consumeReadReceipt(readReceiptId) {
    if (!readReceiptId) return false;
    reservedReceipts.delete(String(readReceiptId));
    return readReceipts.delete(String(readReceiptId));
  }

  function invalidateReadReceipts({ target, routePath, matchParams } = {}) {
    let removed = 0;
    for (const [rid, rec] of readReceipts.entries()) {
      if (target) {
        if (String(target.shId || '') !== rec.target.shId) continue;
        if (target.service && String(target.service) !== rec.target.service) continue;
        if (target.branchId !== undefined && String(target.branchId ?? '0') !== rec.target.branchId) continue;
        if (target.adminId !== undefined && String(target.adminId || '') !== rec.target.adminId) continue;
      }
      if (routePath && rec.routePath !== routePath) continue;
      if (matchParams && Object.entries(matchParams).some(([k, v]) => String(rec.params?.[k] ?? '') !== String(v))) continue;
      readReceipts.delete(rid);
      removed++;
    }
    return removed;
  }

  // C5: deterministic idempotency key prevents duplicate write dispatch and dirty data.
  function computeKey({ idempotencyKey, service, shId, branchId, adminId, method, path: routePath, params }) {
    if (idempotencyKey && typeof idempotencyKey === 'string') return `user:${idempotencyKey.trim()}`;
    const raw = canonicalJson({ service, shId: String(shId || ''), branchId: String(branchId || '0'), adminId: String(adminId || ''), method, path: routePath, params });
    return 'auto:' + crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
  }

  // C5: reject duplicates and prune ONLY expired terminal auto-key entries; never evict pending, unknown, or explicit idempotency keys.
  function beginWrite({ key, isExplicitKey, summary, target, opId, routePath, allowRetryFailed = false }) {
    const ledger = readLedger();
    const existing = ledger.entries[key];
    if (existing) {
      const ageMs = Date.now() - Date.parse(existing.createdAt || 0);
      const retryableFailed = allowRetryFailed && !isExplicitKey && existing.status === 'failed';
      const activeDup = !retryableFailed && (isExplicitKey || existing.status === 'pending' || existing.status === 'unknown' || ageMs < 10 * 60 * 1000);
      if (activeDup) {
        const err = new Error(`检测到重复写入（状态=${existing.status}，写入ID=${existing.writeId}），已拦截以防止脏数据。如需确认结果请先只读查询；确认需重新发起请传新的 idempotencyKey。`);
        err.code = 'DUPLICATE_WRITE_BLOCKED';
        err.existing = existing;
        throw err;
      }
    }
    const writeId = `w_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const entry = {
      writeId,
      key,
      status: 'pending',
      opId: opId || null,
      path: routePath,
      target,
      summary,
      createdAt: new Date().toISOString(),
    };
    ledger.entries[key] = entry;

    const now = Date.now();
    const prunable = Object.keys(ledger.entries)
      .filter(k => {
        const e = ledger.entries[k];
        if (!k.startsWith('auto:')) return false;
        if (e.status !== 'completed' && e.status !== 'failed') return false;
        return (now - Date.parse(e.createdAt || 0)) >= 10 * 60 * 1000;
      })
      .sort((a, b) => (ledger.entries[a].createdAt || '').localeCompare(ledger.entries[b].createdAt || ''));

    const totalKeys = Object.keys(ledger.entries).length;
    if (totalKeys > 500 && prunable.length > 0) {
      const toRemove = Math.min(prunable.length, totalKeys - 500);
      for (const old of prunable.slice(0, toRemove)) delete ledger.entries[old];
    }
    writeLedger(ledger);
    return entry;
  }

  function finishWrite(key, patch) {
    const ledger = readLedger();
    if (!ledger.entries[key]) return;
    ledger.entries[key] = { ...ledger.entries[key], ...patch, finishedAt: new Date().toISOString() };
    writeLedger(ledger);
  }

  function listWrites(limit = 20) {
    const ledger = readLedger();
    return Object.values(ledger.entries)
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .slice(0, limit);
  }

  // C6: redact secrets before persisting the snapshot.
  function saveSnapshot({ target, opId, routePath, method, encoding, writeParams, snapshotSource, snapshotRequest, beforeData, restoreHint, secrets = [], requestParams }) {
    ensureDirs();
    const snapshotId = `snap_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const record = redact({
      snapshotId,
      createdAt: new Date().toISOString(),
      target,
      opId: opId || null,
      routePath,
      method,
      encoding,
      writeParams,
      snapshotSource,
      snapshotRequest: snapshotRequest || null,
      beforeData,
      restoreHint: restoreHint || (beforeData == null ? '无改前原始数据，已记录操作参数元数据快照' : '使用 beforeData 调用对应的 add/update 接口还原'),
    }, secrets, requestParams);
    fs.writeFileSync(path.join(snapshotsDir, `${snapshotId}.json`), JSON.stringify(record), { mode: 0o600 });
    return record;
  }

  function getSnapshot(snapshotId) {
    if (!/^snap_[a-z0-9_]+$/i.test(String(snapshotId || ''))) throw new Error('无效的 snapshotId。');
    const file = path.join(snapshotsDir, `${snapshotId}.json`);
    if (!fs.existsSync(file)) throw new Error(`未找到改前快照：${snapshotId}`);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  function listSnapshots({ shId = '', limit = 20 } = {}) {
    if (!fs.existsSync(snapshotsDir)) return [];
    const files = fs.readdirSync(snapshotsDir).filter(f => f.endsWith('.json')).sort().reverse();
    const out = [];
    for (const f of files) {
      if (out.length >= limit) break;
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(snapshotsDir, f), 'utf8'));
        if (shId && String(rec?.target?.shId || '') !== String(shId)) continue;
        out.push({
          snapshotId: rec.snapshotId,
          createdAt: rec.createdAt,
          shId: rec.target?.shId || '',
          chamberName: rec.target?.chamberName || '',
          opId: rec.opId,
          routePath: rec.routePath,
          restoreHint: rec.restoreHint,
        });
      } catch {}
    }
    return out;
  }

  return {
    recordReadReceipt,
    getVerifiedReadReceipt,
    getReceiptHandles,
    resolveHandle,
    snapshotEpochs,
    bumpMutationEpoch,
    reserveWriteReceipt,
    releaseWriteReceipt,
    commitWriteReceipt,
    consumeReadReceipt,
    invalidateReadReceipts,
    computeKey,
    beginWrite,
    finishWrite,
    listWrites,
    saveSnapshot,
    getSnapshot,
    listSnapshots,
    stateDir,
  };
}
