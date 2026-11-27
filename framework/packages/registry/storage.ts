import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { canonicalJson, digest, type Json } from '../protocol/json.js';
import { fail, FrameworkError } from '../protocol/errors.js';
import { readJson, MAX_JSON_BYTES } from './files.js';
import { processIdentity } from '../windows-process/index.js';

export interface StoreHeader { schemaVersion: 1; kind: 'xhy-module-store'; storeId: string }
interface LockOwner { schemaVersion: 1; storeId: string; token: string; pid: number; host: string; ticks?: string }
const tokenPattern = /^[a-f0-9-]{36}$/;
class StoreLockBusy extends FrameworkError {
  constructor() { super('storeBusy', '模块仓库正在修改或保留中断锁；先查询 store status'); }
}
/** Wait only for failed lock acquisition. Never replay a callback that acquired the lock, or recover a lock here. */
export async function waitForStore<T>(work: () => T): Promise<T> {
  const deadline = Date.now() + 5000;
  while (true) {
    try { return work(); }
    catch (error) {
      if (!(error instanceof StoreLockBusy) || Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}

/** Registry paths are host-owned; reject links at every existing ancestor before writes. */
export function regularPath(file: string): string {
  const resolved = path.resolve(file), parsed = path.parse(resolved);
  let current = parsed.root;
  for (const segment of resolved.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    if (/[. ]$/.test(segment)) fail('inputInvalid', '仓库路径不能包含 Windows 别名段');
    current = path.join(current, segment);
    try { if (fs.lstatSync(current).isSymbolicLink()) fail('storeCorrupt', '仓库路径不能经过链接或目录联接'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return resolved;
}

export function internalPath(root: string, relative: string): string {
  const base = regularPath(root), result = path.resolve(base, relative), child = path.relative(base, result);
  if (!child || path.isAbsolute(child) || child === '..' || child.startsWith('..' + path.sep)) fail('storeCorrupt', '仓库内部路径越界');
  return regularPath(result);
}

export function durableWrite(file: string, value: unknown): void {
  const bytes = Buffer.from(canonicalJson(value) + '\n');
  if (bytes.length > MAX_JSON_BYTES) fail('inputInvalid', '仓库元数据超过 1 MiB 预算');
  regularPath(file);
  const fd = fs.openSync(file, 'wx');
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export function atomicWrite(file: string, value: unknown): void {
  regularPath(file);
  const temporary = file + '.tmp-' + randomUUID();
  durableWrite(temporary, value);
  // Never unlink the old catalog as a fallback: failed replacement leaves the prior snapshot usable.
  fs.renameSync(temporary, file);
}

export function readHeader(root: string): StoreHeader {
  try {
    const value = readJson(internalPath(root, 'store.json')) as unknown as StoreHeader;
    if (value.schemaVersion !== 1 || value.kind !== 'xhy-module-store' || !tokenPattern.test(value.storeId) || Object.keys(value).length !== 3) throw Error();
    return value;
  } catch { fail('storeCorrupt', '模块仓库未初始化、元数据损坏或路径不安全'); }
}

export function initializeStore(root: string): StoreHeader {
  const resolved = regularPath(root);
  if (fs.existsSync(resolved)) fail('inputInvalid', '初始化需要全新仓库目录');
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const stage = path.join(path.dirname(resolved), '.xhy-store-init-' + randomUUID());
  fs.mkdirSync(stage);
  const header: StoreHeader = { schemaVersion: 1, kind: 'xhy-module-store', storeId: randomUUID() };
  for (const name of ['packages', 'references', '.staging', '.trash']) fs.mkdirSync(path.join(stage, name));
  durableWrite(path.join(stage, 'store.json'), header);
  const body = { schemaVersion: 1, storeId: header.storeId, revision: 0, modules: [], references: [] };
  durableWrite(path.join(stage, 'catalog.json'), { ...body, catalogDigest: digest(body) });
  // A failed initialization remains a staging directory, never a usable store.
  fs.renameSync(stage, resolved);
  return readHeader(resolved);
}

function readOwner(root: string): LockOwner {
  try {
    const owner = readJson(internalPath(root, '.lock/owner.json')) as unknown as LockOwner;
    const keys = Object.keys(owner);
    const hasTicks = owner.ticks !== undefined;
    if (owner.schemaVersion !== 1 || !tokenPattern.test(owner.token) || !tokenPattern.test(owner.storeId) ||
        !Number.isSafeInteger(owner.pid) || owner.pid < 1 || typeof owner.host !== 'string' ||
        (hasTicks && (typeof owner.ticks !== 'string' || !/^\d+$/.test(owner.ticks))) ||
        keys.length !== (hasTicks ? 6 : 5)) throw Error();
    return owner;
  } catch { fail('storeBusy', '仓库锁缺少完整所有者记录，需人工检查；未自动清除'); }
}

function processState(owner: LockOwner): 'alive' | 'dead' | 'unknown' {
  if (owner.host !== os.hostname()) return 'unknown';
  if (owner.ticks) {
    const id = processIdentity(owner.pid, owner.ticks);
    if (id.state === 'alive') return 'alive';
    if (id.state === 'exited') return 'dead';
    return 'unknown';
  }
  try { process.kill(owner.pid, 0); return 'alive'; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'dead' : 'unknown'; }
}

export function lockStatus(root: string) {
  const header = readHeader(root), lock = internalPath(root, '.lock');
  if (!fs.existsSync(lock)) return { locked: false as const };
  const owner = readOwner(root);
  if (owner.storeId !== header.storeId) fail('storeCorrupt', '锁不属于当前模块仓库');
  return { locked: true as const, ...owner, process: processState(owner) };
}

export function recoverLock(root: string, token: string) {
  const status = lockStatus(root);
  if (!status.locked || status.token !== token || status.process !== 'dead') fail('storeBusy', '只能凭精确 token 回收已确认退出进程的锁');
  const lock = internalPath(root, '.lock'), evidence = internalPath(root, '.abandoned-lock-' + token);
  // The fixed destination remains as evidence. Two recoverers cannot move a newer lock over it.
  if (fs.existsSync(evidence)) fail('storeBusy', '该锁已处理或存在恢复证据，请重新读取状态');
  if (readOwner(root).token !== token) fail('storeBusy', '锁所有者已变化');
  try { fs.renameSync(lock, evidence); } catch { fail('storeBusy', '锁恢复竞争或文件系统拒绝；请重新读取状态'); }
  return { status: 'recovered', token };
}

export function withStoreLock<T>(root: string, work: () => T): T {
  const header = readHeader(root), lock = internalPath(root, '.lock');
  const selfIdentity = processIdentity(process.pid);
  try { fs.mkdirSync(lock); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new StoreLockBusy();
    throw error;
  }
  const owner: LockOwner = {
    schemaVersion: 1, storeId: header.storeId, token: randomUUID(), pid: process.pid, host: os.hostname(),
    ...(selfIdentity.state === 'alive' && selfIdentity.ticks ? { ticks: selfIdentity.ticks } : {}),
  };
  // A crash before this write is intentionally fail-closed: an anonymous lock is never aged out.
  try { durableWrite(path.join(lock, 'owner.json'), owner); }
  catch (error) { try { fs.rmdirSync(lock); } catch {} throw error; }
  try { return work(); }
  catch (error) {
    // Even a nested acquisition failure is no longer safe to retry after this callback has entered.
    if (error instanceof StoreLockBusy) throw new FrameworkError(error.code, error.message, error.phase);
    throw error;
  }
  finally {
    if (readOwner(root).token !== owner.token) fail('storeCorrupt', '锁所有者变化，未清除其他进程的锁');
    fs.unlinkSync(internalPath(root, '.lock/owner.json'));
    fs.rmdirSync(lock);
  }
}

export function readSealed(file: string): Record<string, Json> {
  const value = readJson(regularPath(file));
  if (!value || Array.isArray(value) || typeof value !== 'object') fail('storeCorrupt', '仓库记录结构损坏');
  return value;
}
