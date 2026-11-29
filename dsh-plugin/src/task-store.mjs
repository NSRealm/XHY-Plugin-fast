// Local persistent task index and framework store manager for the DSH plugin.
// Never duplicates @xhy/framework execution; tracks submitted tasks and exposes
// live status/cancel/reconcile over the exact framework CLI.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  REPO_ROOT,
  findSystemPython,
  getFrameworkDigest,
  getModulePackageDigest,
  getOperationSchema,
  resolveFrameworkInfo,
  resolveModuleDir,
  runFrameworkCliAsync,
} from './runtime.mjs';

const MAX_RECORDS = 200;
const terminalStatuses = new Set(['completed', 'failed', 'cancelled', 'needsReview']);
const storeInitializations = new Map();
const domainPreparations = new Map();
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const hashPattern = /^[a-f0-9]{64}$/;

function waitForPending(map, key, work, signal) {
  signal?.throwIfAborted();
  let pending = map.get(key);
  if (!pending) {
    pending = Promise.resolve().then(work).finally(() => map.delete(key));
    map.set(key, pending);
  }
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function moduleError(code, message) {
  return Object.assign(new Error(message), { code });
}

function checkModuleReceipt(receipt, id, version, expectedPackageDigest) {
  if (receipt?.id !== id || receipt?.version !== version || typeof receipt.enabled !== 'boolean' ||
      !hashPattern.test(receipt.recordDigest ?? '') || !hashPattern.test(receipt.packageDigest ?? '')) {
    throw moduleError('XHY_INVALID_OUTPUT', '框架返回的模块记录不符合契约');
  }
  if (receipt.packageDigest !== expectedPackageDigest) throw moduleError('versionMismatch', '仓库中的同版本模块与插件来源包摘要不一致');
}

export function resolveDefaultDataDir() {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(dshHome, 'xhy-admin');
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n', 'utf8');
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try { fs.renameSync(tmp, file); }
  finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}

function readJsonIfExists(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export class XhyTaskStore {
  constructor({ dataDir = resolveDefaultDataDir(), repoRoot = REPO_ROOT, onChange = null, runFramework = runFrameworkCliAsync } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.repoRoot = path.resolve(repoRoot);
    this.storeDir = path.join(this.dataDir, 'framework-store');
    this.runsDir = path.join(this.dataDir, 'runs');
    this.indexFile = path.join(this.dataDir, 'tasks-index.json');
    this.taskIndexDir = path.join(this.dataDir, 'task-index');
    this.onChange = typeof onChange === 'function' ? onChange : null;
    this.runFramework = runFramework;
  }

  #legacyIndex() {
    const parsed = readJsonIfExists(this.indexFile, { schemaVersion: 1, tasks: [] });
    return Array.isArray(parsed?.tasks) ? parsed.tasks.filter(task => typeof task?.taskId === 'string' && typeof task.runDir === 'string') : [];
  }

  #entryFile(taskId) { return path.join(this.taskIndexDir, sha256(taskId) + '.json'); }

  #readIndex() {
    const entries = new Map(this.#legacyIndex().map(task => [task.taskId, { task, updatedAt: Date.parse(task.createdAt) || 0 }]));
    for (const file of fs.existsSync(this.taskIndexDir) ? fs.readdirSync(this.taskIndexDir) : []) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const entry = readJsonIfExists(path.join(this.taskIndexDir, file), null);
      if (entry?.task?.taskId) entries.set(entry.task.taskId, entry);
    }
    const ordered = [...entries.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    const byDirectory = new Map();
    for (const { task } of ordered) if (!byDirectory.has(task.runDir)) byDirectory.set(task.runDir, task);
    return [...byDirectory.values()];
  }

  recordTask(entry) {
    // Each task owns one atomic index entry. Independent hosts never replace one another's list.
    atomicWriteJson(this.#entryFile(entry.taskId), { schemaVersion: 1, updatedAt: Date.now(), task: entry });
    this.onChange?.({ type: 'task.updated', taskId: entry.taskId, domain: entry.domain, operation: entry.operation, status: entry.status });
    return entry;
  }

  findTask(taskIdOrRunDir) {
    const byId = readJsonIfExists(this.#entryFile(String(taskIdOrRunDir)), null)?.task ??
      this.#legacyIndex().find(t => t.taskId === taskIdOrRunDir);
    if (byId) return byId;
    const resolved = path.resolve(String(taskIdOrRunDir));
    return this.#readIndex().find(t => path.resolve(t.runDir) === resolved) ?? null;
  }

  async selectDomainRuntime(domain) {
    const modDir = resolveModuleDir(domain, this.repoRoot);
    const manifest = JSON.parse(fs.readFileSync(path.join(modDir, 'module.json'), 'utf8'));
    const { runtime } = manifest;
    const readiness = resolveFrameworkInfo(this.repoRoot);
    if (!readiness.executionReady) {
      throw moduleError(readiness.issues[0].code, readiness.issues.map(issue => issue.message).join('\n'));
    }
    const frameworkNode = readiness.frameworkNode;
    const python = runtime.kind === 'python' ? await findSystemPython(runtime, this.repoRoot) : null;
    const runtimeKey = sha256(JSON.stringify([frameworkNode, python])).slice(0, 32);
    // Each system interpreter selects its own installations. Existing tasks retain their original store.
    const storeDir = path.join(this.dataDir, 'framework-stores', runtimeKey);
    return { modDir, manifest, frameworkNode, python, storeDir };
  }

  async ensureDomainInstalled(domain, { signal } = {}) {
    signal?.throwIfAborted();
    const { modDir, manifest, frameworkNode, python, storeDir } = await this.selectDomainRuntime(domain);
    const { id, version } = manifest;
    const key = JSON.stringify([storeDir, modDir, id, version]);
    const call = args => this.runFramework(args, { repoRoot: this.repoRoot, frameworkNode });
    return waitForPending(domainPreparations, key, async () => {
      const packageDigest = await getModulePackageDigest(modDir, this.repoRoot);
      if (!fs.existsSync(path.join(storeDir, 'catalog.json'))) {
        await waitForPending(storeInitializations, storeDir, () => call(['store', 'init', '--store', storeDir, '--if-missing', 'true']));
      }
      const exact = ['--store', storeDir, '--id', id, '--version', version];
      const listed = await call(['module', 'list', ...exact]);
      if (!Array.isArray(listed) || listed.length > 1 || (listed.length && (listed[0]?.id !== id || listed[0]?.version !== version))) {
        throw moduleError('XHY_INVALID_OUTPUT', '框架返回的精确模块列表不符合契约');
      }
      let record = listed[0];
      if (record?.status === 'unavailable' && record.state === 'installed') {
        throw moduleError(record.error?.code ?? 'dependencyUnavailable', record.error?.message ?? '已安装模块不可用');
      }
      if (!record || (record.state === 'removed' && record.status === 'removed' && record.enabled === false && hashPattern.test(record.recordDigest ?? ''))) {
        const args = ['module', 'install', '--store', storeDir, '--directory', modDir, '--package-digest', packageDigest];
        if (python) args.push('--runtime', python.executable);
        record = await call(args);
        if (!['installed', 'already-installed'].includes(record?.status)) throw moduleError('XHY_INVALID_OUTPUT', '框架返回的安装状态不符合契约');
      } else if (record.state !== 'installed' || record.status !== (record.enabled ? 'available' : 'disabled')) {
        throw moduleError('XHY_INVALID_OUTPUT', '框架返回的模块状态不符合契约');
      }
      checkModuleReceipt(record, id, version, packageDigest);
      const expectedRuntime = python ?? frameworkNode;
      if (record.runtime?.sha256 !== expectedRuntime.sha256 || typeof record.runtime.executable !== 'string' ||
          path.relative(record.runtime.executable, expectedRuntime.executable) !== '') {
        throw moduleError('versionMismatch', '模块安装记录与本次选择的系统解释器不一致');
      }
      if (!record.enabled) {
        const enabled = await call(['module', 'enable', ...exact, '--digest', record.recordDigest]);
        if (enabled?.status !== 'enabled' || enabled.state !== 'installed' || enabled.enabled !== true ||
            enabled.id !== id || enabled.version !== version || enabled.recordDigest !== record.recordDigest) {
          throw moduleError('XHY_INVALID_OUTPUT', '框架返回的模块启用回执不符合契约');
        }
      }
      return { moduleId: id, version, recordDigest: record.recordDigest, packageDigest, storeDir, frameworkNode };
    }, signal);
  }

  async buildProfile(domain, { moduleId, version, packageDigest, readonly = false, allowedUploadDirs } = {}) {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const credRoot = path.join(localAppData, 'XiehuiyiAdminTools');
    const sessionDir = path.join(credRoot, 'chamber-sessions');
    const superFile = path.join(credRoot, 'super-session.dpapi');
    const deployPwFile = path.join(credRoot, 'deploy-password.dpapi');
    const protectScript = path.join(this.repoRoot, 'protect.ps1');

    const modDir = resolveModuleDir(domain, this.repoRoot);
    const manifest = JSON.parse(fs.readFileSync(path.join(modDir, 'module.json'), 'utf8'));
    const requires = (manifest.requires ?? []).map(r => r.interface);
    const needsAdmin = requires.some(r => r.startsWith('xhy.admin.') || r === 'xhy.identity/v1');
    const needsSuper = requires.some(r => r.startsWith('xhy.super.'));
    const fwDigest = needsAdmin || needsSuper ? await getFrameworkDigest(this.repoRoot) : null;

    const providers = [];
    if (needsAdmin) {
      providers.push({
        id: 'xhy-admin-dsh',
        kind: 'xhy-admin',
        origin: 'https://www.shanghuiyi.com',
        sessionDir,
        protectScript,
        ...(Array.isArray(allowedUploadDirs) ? { allowedUploadDirs } : {}),
        frameworkDigest: fwDigest,
      });
    }
    if (needsSuper) {
      providers.push({
        id: 'xhy-super-dsh',
        kind: 'xhy-super',
        origin: 'https://www.shanghuiyi.com',
        credentialFile: superFile,
        protectScript,
        chamberSessionDir: sessionDir,
        deployOrigin: 'https://wd.xiehuiyi.com',
        ...(fs.existsSync(deployPwFile) ? { deployPasswordFile: deployPwFile } : {}),
        ...(Array.isArray(allowedUploadDirs) ? { allowedUploadDirs } : {}),
        frameworkDigest: fwDigest,
      });
    }

    const modEntry = {
      id: moduleId,
      version,
      ...(packageDigest ? { digest: packageDigest } : {}),
      ...(readonly ? { allowEffects: ['none', 'local', 'externalRead'] } : {}),
      config: {},
    };
    return {
      schemaVersion: 1,
      id: `dsh-${domain}-${readonly ? 'ro' : 'rw'}`,
      ...(providers.length ? { platformProviders: providers } : {}),
      modules: [modEntry],
      bindings: {},
    };
  }

  #submissionStatus(runDir, submissionId, storeDir, signal) {
    return this.runFramework(['task', 'submission-status', '--store', storeDir, '--submission-id', submissionId, '--run-dir', runDir],
      { repoRoot: this.repoRoot, signal });
  }

  #bindSubmissionStore(submissionId, storeDir) {
    const conflict = () => moduleError('dependencyConflict', '该 submissionId 已绑定原解释器的任务仓库，可通过 xhy_task_status 回查原任务。');
    const key = sha256(JSON.stringify({ submissionId }));
    const legacyReceipt = path.join(this.storeDir, 'submissions', key + '.json');
    if (storeDir !== this.storeDir && fs.existsSync(legacyReceipt)) throw conflict();
    const file = path.join(this.runsDir, 'submission-' + key + '.json');
    let fd;
    try { fd = fs.openSync(file, 'wx', 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const binding = readJsonIfExists(file, null);
      if (typeof binding?.storeDir !== 'string') throw moduleError('storeBusy', '提交仓库登记暂不可读，请回查原任务。');
      if (path.relative(binding.storeDir, storeDir)) throw conflict();
      return;
    }
    try {
      fs.writeFileSync(fd, JSON.stringify({ storeDir }));
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
  }

  async submitTask({
    domain,
    operation,
    input,
    identity,
    submit = false,
    readonly = false,
    submissionId,
    allowedUploadDirs,
    waitMs = 0,
    signal,
  }) {
    const schemaInfo = getOperationSchema(domain, operation, this.repoRoot);
    const isWrite = schemaInfo.operation.effect === 'externalWrite';

    if (isWrite && readonly) {
      throw Object.assign(
        new Error(`只读策略（readonly=true）硬拦截写操作 ${domain}.${operation}`),
        { code: 'XHY_READONLY_BLOCKED' }
      );
    }
    if (isWrite && submit !== true) {
      return {
        preview: true,
        executed: false,
        domain,
        operation,
        effect: schemaInfo.operation.effect,
        identityType: schemaInfo.operation.identityType,
        summary: schemaInfo.operation.summary,
        message: `写操作 ${domain}.${operation} 默认受保护；核对目标与参数后需显式传入 submit: true 才真正提交执行。`,
      };
    }

    const identityType = schemaInfo.operation.identityType;
    const resolvedIdentity = identityType === 'none' ? null : identity ?? deriveIdentityFromInput(identityType, input);
    if (identityType !== 'none' && !resolvedIdentity) {
      throw moduleError('XHY_IDENTITY_REQUIRED', `操作 ${domain}.${operation} 需要 ${identityType} 身份（请提供 identity 或在 input.target/identity 中提供完整标识）`);
    }
    if (resolvedIdentity && resolvedIdentity.kind !== identityType) {
      throw moduleError('XHY_IDENTITY_MISMATCH', `操作 ${domain}.${operation} 需要 ${identityType} 身份`);
    }
    const explicitSubmission = submissionId !== undefined;
    submissionId ??= crypto.randomUUID();
    if (typeof submissionId !== 'string' || !/^[a-zA-Z0-9._-]{1,128}$/.test(submissionId)) {
      throw moduleError('XHY_INVALID_SUBMISSION_ID', 'submissionId 必须为 1–128 位字母、数字、点、下划线或连字符');
    }
    const installed = await this.ensureDomainInstalled(domain, { signal });
    const { moduleId, version, storeDir = this.storeDir, frameworkNode } = installed;
    const profileObj = await this.buildProfile(domain, { ...installed, readonly, allowedUploadDirs });

    const runSlug = `task-${sha256(submissionId)}`;
    const runDir = path.join(this.runsDir, runSlug);
    fs.mkdirSync(this.runsDir, { recursive: true });
    // Concurrent callers sharing a submissionId share the execution directory, but never overwrite each other's inputs.
    const metaDir = fs.mkdtempSync(path.join(this.runsDir, 'submit-meta-'));

    const profileFile = path.join(metaDir, 'profile.json');
    const inputFile = path.join(metaDir, 'input.json');
    atomicWriteJson(profileFile, profileObj);
    atomicWriteJson(inputFile, input);

    const cliArgs = [
      'task', 'submit',
      '--store', storeDir,
      '--profile', profileFile,
      '--module', moduleId,
      '--operation', operation,
      '--input', inputFile,
      '--run-dir', runDir,
      '--submission-id', submissionId,
    ];
    if (resolvedIdentity) {
      const identityFile = path.join(metaDir, 'identity.json');
      atomicWriteJson(identityFile, resolvedIdentity);
      cliArgs.push('--identity', identityFile);
    }

    signal?.throwIfAborted();
    if (explicitSubmission) this.#bindSubmissionStore(submissionId, storeDir);
    let accepted;
    try {
      // Once dispatched, let the framework finish its bounded acquisition and durable receipt.
      // Task cancellation is addressed to the original task through xhy_task_status.
      accepted = await this.runFramework(cliArgs, { repoRoot: this.repoRoot, frameworkNode });
      if (accepted?.runDir !== runDir || accepted?.submissionId !== submissionId || typeof accepted.taskId !== 'string' ||
          !['accepted', 'unknown'].includes(accepted.acceptance)) {
        throw Object.assign(moduleError('XHY_INVALID_OUTPUT', '框架返回的任务受理回执不符合契约'), { transportUnknown: true });
      }
    } catch (error) {
      const receipt = error.detail?.submission;
      const known = receipt?.runDir === runDir && receipt.submissionId === submissionId && typeof receipt.taskId === 'string';
      if (!known && !error.transportUnknown) throw error;
      const observed = known || !explicitSubmission
        ? await this.#submissionStatus(runDir, submissionId, storeDir).catch(() => null)
        : null;
      accepted = {
        submissionId, runDir, taskId: known ? receipt.taskId : `pending-${sha256(submissionId)}`,
        acceptance: 'unknown', state: { status: 'acceptance-unknown' },
        ...(observed?.taskId && (!known || observed.taskId === receipt.taskId) ? observed : {}),
        submissionError: error.code ?? 'XHY_FRAMEWORK_ERROR',
      };
    }
    const taskId = accepted.taskId;
    const record = {
      taskId,
      domain,
      moduleId,
      version,
      operation,
      effect: schemaInfo.operation.effect,
      mode: isWrite ? 'write' : 'read',
      readonly: Boolean(readonly),
      runDir,
      storeDir,
      submissionId,
      createdAt: new Date().toISOString(),
      status: accepted.state?.status ?? (accepted.acceptance === 'accepted' ? 'accepted' : 'acceptance-unknown'),
    };
    this.recordTask(record);

    let task = { ...record, ...accepted.state };
    const deadline = performance.now() + Math.max(0, Math.min(Number(waitMs) || 0, 30000));
    while (accepted.acceptance === 'accepted' && !terminalStatuses.has(task.status) && !signal?.aborted) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) break;
      await delay(Math.min(350, remaining), undefined, { signal }).catch(error => { if (!signal?.aborted) throw error; });
      if (!signal?.aborted) task = await this.getTaskStatus(taskId, { signal }).catch(() => task);
    }
    return { executed: accepted.acceptance === 'accepted', accepted, task };
  }

  async getTaskStatus(taskIdOrRunDir, { signal } = {}) {
    const rec = this.findTask(taskIdOrRunDir);
    const runDir = rec ? rec.runDir : path.resolve(String(taskIdOrRunDir));
    if (rec?.status === 'acceptance-unknown' && rec.submissionId) {
      const observed = await this.#submissionStatus(runDir, rec.submissionId, rec.storeDir ?? this.storeDir, signal);
      if (observed.acceptance !== 'accepted') return { ...rec, ...observed.state };
      const task = { ...rec, ...observed.state, taskId: observed.taskId, runDir };
      this.recordTask({ ...rec, taskId: task.taskId, status: task.status });
      return task;
    }
    if (!fs.existsSync(runDir)) {
      throw Object.assign(new Error(`未找到任务目录：${taskIdOrRunDir}`), { code: 'XHY_TASK_NOT_FOUND' });
    }
    const live = await this.runFramework(['task', 'status', '--run-dir', runDir], { repoRoot: this.repoRoot, signal });
    const merged = {
      ...(rec ?? { taskId: live.taskId, runDir }),
      ...live,
      runDir,
    };
    if (rec && rec.status !== live.status) {
      this.recordTask({
        ...rec,
        status: live.status,
        finishedAt: live.finishedAt ?? rec.finishedAt ?? null,
        businessWriteAccepted: Boolean(live.businessWriteAccepted),
        acceptedWriteCount: Number(live.acceptedWriteCount ?? 0),
        unresolvedEffects: Number(live.unresolvedEffects ?? 0),
      });
    }
    return merged;
  }

  async listTasks({ limit = 50, refreshLive = true, signal } = {}) {
    const records = this.#readIndex().slice(0, Math.max(1, Math.min(Number(limit) || 50, MAX_RECORDS)));
    if (!refreshLive) return records;
    const out = [];
    for (const rec of records) {
      if (rec.status !== 'acceptance-unknown' && !fs.existsSync(rec.runDir)) {
        out.push({ ...rec, missingOnDisk: true });
        continue;
      }
      if (['completed', 'failed', 'cancelled'].includes(rec.status) && rec.finishedAt) {
        // Still cheap to read live for recent tasks if needed; refresh active/non-terminal immediately.
        out.push(rec);
        continue;
      }
      try {
        const live = await this.getTaskStatus(rec.taskId, { signal });
        out.push({
          ...rec,
          status: live.status,
          cleanupStatus: live.cleanupStatus,
          startedAt: live.startedAt ?? rec.createdAt,
          finishedAt: live.finishedAt ?? null,
          businessWriteAccepted: Boolean(live.businessWriteAccepted),
          acceptedWriteCount: Number(live.acceptedWriteCount ?? 0),
          unresolvedEffects: Number(live.unresolvedEffects ?? 0),
          error: live.error ?? null,
        });
      } catch {
        out.push(rec);
      }
    }
    return out;
  }

  async cancelTask(taskIdOrRunDir, { signal } = {}) {
    const rec = this.findTask(taskIdOrRunDir);
    const runDir = rec ? rec.runDir : path.resolve(String(taskIdOrRunDir));
    if (rec?.status === 'acceptance-unknown') {
      const observed = await this.getTaskStatus(taskIdOrRunDir, { signal });
      if (observed.status === 'acceptance-unknown') return observed;
    }
    const res = await this.runFramework(['task', 'cancel', '--run-dir', runDir], { repoRoot: this.repoRoot, signal });
    this.onChange?.({ type: 'task.cancelled', taskId: rec?.taskId ?? runDir });
    return res;
  }

  async reconcileTask(taskIdOrRunDir, { signal } = {}) {
    const rec = this.findTask(taskIdOrRunDir);
    const runDir = rec ? rec.runDir : path.resolve(String(taskIdOrRunDir));
    if (rec?.status === 'acceptance-unknown') {
      const observed = await this.getTaskStatus(taskIdOrRunDir, { signal });
      if (observed.status === 'acceptance-unknown') return observed;
    }
    const res = await this.runFramework(['task', 'reconcile', '--run-dir', runDir], { repoRoot: this.repoRoot, signal });
    const latest = await this.getTaskStatus(rec?.taskId ?? runDir, { signal }).catch(() => res);
    this.onChange?.({ type: 'task.reconciled', taskId: rec?.taskId ?? runDir, status: latest.status });
    return latest;
  }
}

function deriveIdentityFromInput(identityType, input) {
  if (!input || typeof input !== 'object') return null;
  if (identityType === 'association') {
    const shId = input?.target?.shId;
    if (!shId) return null;
    const branchId = input?.target?.branchId ?? input?.identity?.branchId ?? '0';
    const adminId = input?.identity?.adminId;
    return {
      kind: 'association',
      shId: String(shId),
      branchId: String(branchId),
      ...(adminId ? { adminId: String(adminId) } : {}),
    };
  }
  if (identityType === 'super') {
    const shId = input?.target?.shId;
    return {
      kind: 'super',
      ...(shId ? { shId: String(shId) } : {}),
      scope: 'all',
    };
  }
  return null;
}
