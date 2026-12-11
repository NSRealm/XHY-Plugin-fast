import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { localCredRoot, redact } from './dpapi.mjs';

function canonicalJson(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(val).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(val[k])).join(',') + '}';
}

export function createWriteLedger({ stateDir = path.join(localCredRoot(), 'dsh-state') } = {}) {
  const ledgerFile = path.join(stateDir, 'write-ledger.json');
  const snapshotsDir = path.join(stateDir, 'snapshots');
  const readReceipts = new Map();

  function ensureDirs() {
    fs.mkdirSync(snapshotsDir, { recursive: true });
  }

  function readLedger() {
    if (!fs.existsSync(ledgerFile)) return { entries: {} };
    try { return JSON.parse(fs.readFileSync(ledgerFile, 'utf8')); }
    catch { return { entries: {} }; }
  }

  function writeLedger(data) {
    ensureDirs();
    const tmp = `${ledgerFile}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, ledgerFile);
  }

  // C7: issue host-verified read receipts bound to exact identity so autonomous reversible writes cannot use forged snapshots.
  function recordReadReceipt({ target, opId, routePath, method, encoding, params, data }) {
    const readReceiptId = `rr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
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
    });
    if (readReceipts.size > 120) {
      const oldest = readReceipts.keys().next().value;
      readReceipts.delete(oldest);
    }
    return readReceiptId;
  }

  function getVerifiedReadReceipt(readReceiptId, expectedTarget) {
    const rec = readReceipts.get(String(readReceiptId || ''));
    if (!rec) return null;
    if (Date.now() - rec.createdAtMs > 15 * 60 * 1000) {
      readReceipts.delete(rec.readReceiptId);
      return null;
    }
    if (String(expectedTarget?.shId || '') !== rec.target.shId) return null;
    if (expectedTarget?.branchId !== undefined && String(expectedTarget.branchId ?? '0') !== rec.target.branchId) return null;
    if (expectedTarget?.adminId !== undefined && String(expectedTarget.adminId || '') !== rec.target.adminId) return null;
    if (expectedTarget?.userId !== undefined && String(expectedTarget.userId || '') !== rec.target.userId) return null;
    return rec;
  }

  // C5: deterministic idempotency key prevents duplicate write dispatch and dirty data.
  function computeKey({ idempotencyKey, service, shId, branchId, adminId, method, path: routePath, params }) {
    if (idempotencyKey && typeof idempotencyKey === 'string') return `user:${idempotencyKey.trim()}`;
    const raw = canonicalJson({ service, shId: String(shId || ''), branchId: String(branchId || '0'), adminId: String(adminId || ''), method, path: routePath, params });
    return 'auto:' + crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24);
  }

  // C5: reject duplicates and prune ONLY expired terminal auto-key entries; never evict pending, unknown, or explicit idempotency keys.
  function beginWrite({ key, isExplicitKey, summary, target, opId, routePath }) {
    const ledger = readLedger();
    const existing = ledger.entries[key];
    if (existing) {
      const ageMs = Date.now() - Date.parse(existing.createdAt || 0);
      const activeDup = isExplicitKey || existing.status === 'pending' || existing.status === 'unknown' || ageMs < 10 * 60 * 1000;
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

  // C6, C7: persist redacted pre-change snapshot (or metadata-only snapshot when beforeData is unavailable) before writes.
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
    fs.writeFileSync(path.join(snapshotsDir, `${snapshotId}.json`), JSON.stringify(record), 'utf8');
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
