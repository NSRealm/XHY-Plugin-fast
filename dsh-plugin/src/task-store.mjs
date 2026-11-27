// Local persistent task index and framework store manager for the DSH plugin.
// Never duplicates @xhy/framework execution; tracks submitted tasks and exposes
// live status/cancel/reconcile over the exact framework CLI.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  REPO_ROOT,
  getFrameworkDigest,
  getOperationSchema,
  runFrameworkCliAsync,
} from './runtime.mjs';

const MAX_RECORDS = 200;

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
  fs.renameSync(tmp, file);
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
  constructor({ dataDir = resolveDefaultDataDir(), repoRoot = REPO_ROOT, onChange = null } = {}) {
    this.dataDir = path.resolve(dataDir);
    this.repoRoot = path.resolve(repoRoot);
    this.storeDir = path.join(this.dataDir, 'framework-store');
    this.runsDir = path.join(this.dataDir, 'runs');
    this.indexFile = path.join(this.dataDir, 'tasks-index.json');
    this.onChange = typeof onChange === 'function' ? onChange : null;
  }

  #readIndex() {
    const parsed = readJsonIfExists(this.indexFile, { schemaVersion: 1, tasks: [] });
    return Array.isArray(parsed?.tasks) ? parsed.tasks : [];
  }

  #writeIndex(tasks) {
    const trimmed = tasks.slice(0, MAX_RECORDS);
    atomicWriteJson(this.indexFile, { schemaVersion: 1, updatedAt: new Date().toISOString(), tasks: trimmed });
  }

  recordTask(entry) {
    const tasks = this.#readIndex().filter(t => t.taskId !== entry.taskId);
    tasks.unshift(entry);
    this.#writeIndex(tasks);
    this.onChange?.({ type: 'task.updated', taskId: entry.taskId, domain: entry.domain, operation: entry.operation, status: entry.status });
    return entry;
  }

  findTask(taskIdOrRunDir) {
    const tasks = this.#readIndex();
    const byId = tasks.find(t => t.taskId === taskIdOrRunDir);
    if (byId) return byId;
    const resolved = path.resolve(String(taskIdOrRunDir));
    return tasks.find(t => path.resolve(t.runDir) === resolved) ?? null;
  }

  async ensureDomainInstalled(domain, { signal } = {}) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    if (!fs.existsSync(path.join(this.storeDir, 'catalog.json'))) {
      await runFrameworkCliAsync(['store', 'init', '--store', this.storeDir], { repoRoot: this.repoRoot, signal });
    }
    const modDir = domain === 'article-convert'
      ? path.join(this.repoRoot, 'article-convert', 'module')
      : path.join(this.repoRoot, 'plugins', domain, 'module');
    const manifest = JSON.parse(fs.readFileSync(path.join(modDir, 'module.json'), 'utf8'));
    const listed = await runFrameworkCliAsync(['module', 'list', '--store', this.storeDir], { repoRoot: this.repoRoot, signal });
    const existing = (listed.modules ?? listed.installations ?? []).find(
      m => m.id === manifest.id && m.version === manifest.version && m.status === 'enabled'
    );
    if (existing) {
      return { moduleId: manifest.id, version: manifest.version, recordDigest: existing.recordDigest };
    }
    const installArgs = ['module', 'install', '--store', this.storeDir, '--directory', modDir];
    if (manifest.runtime?.kind === 'python') {
      const py = process.env.XHY_PYTHON || 'python';
      installArgs.push('--runtime', py);
    }
    const installed = await runFrameworkCliAsync(installArgs, { repoRoot: this.repoRoot, signal });
    if (installed.status !== 'enabled' && installed.recordDigest) {
      await runFrameworkCliAsync(
        ['module', 'enable', '--store', this.storeDir, '--id', manifest.id, '--version', manifest.version, '--digest', installed.recordDigest],
        { repoRoot: this.repoRoot, signal }
      );
    }
    return { moduleId: manifest.id, version: manifest.version, recordDigest: installed.recordDigest };
  }

  async buildProfile(domain, { moduleId, version, readonly = false, allowedUploadDirs } = {}) {
    const fwDigest = await getFrameworkDigest(this.repoRoot);
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const credRoot = path.join(localAppData, 'XiehuiyiAdminTools');
    const sessionDir = path.join(credRoot, 'chamber-sessions');
    const superFile = path.join(credRoot, 'super-session.dpapi');
    const deployPwFile = path.join(credRoot, 'deploy-password.dpapi');
    const protectScript = path.join(this.repoRoot, 'protect.ps1');

    const modDir = domain === 'article-convert'
      ? path.join(this.repoRoot, 'article-convert', 'module')
      : path.join(this.repoRoot, 'plugins', domain, 'module');
    const manifest = JSON.parse(fs.readFileSync(path.join(modDir, 'module.json'), 'utf8'));
    const requires = (manifest.requires ?? []).map(r => r.interface);
    const needsAdmin = requires.some(r => r.startsWith('xhy.admin.') || r === 'xhy.identity/v1');
    const needsSuper = requires.some(r => r.startsWith('xhy.super.'));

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

    const { moduleId, version } = await this.ensureDomainInstalled(domain, { signal });
    const profileObj = await this.buildProfile(domain, { moduleId, version, readonly, allowedUploadDirs });

    const runSlug = `${domain}-${operation.replace(/[^a-zA-Z0-9._-]/g, '_')}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const metaDir = path.join(this.runsDir, `${runSlug}.meta`);
    const runDir = path.join(this.runsDir, runSlug);
    fs.mkdirSync(metaDir, { recursive: true });

    const profileFile = path.join(metaDir, 'profile.json');
    const inputFile = path.join(metaDir, 'input.json');
    atomicWriteJson(profileFile, profileObj);
    atomicWriteJson(inputFile, input);

    const cliArgs = [
      'task', 'submit',
      '--store', this.storeDir,
      '--profile', profileFile,
      '--module', moduleId,
      '--operation', operation,
      '--input', inputFile,
      '--run-dir', runDir,
    ];
    if (submissionId) cliArgs.push('--submission-id', String(submissionId));
    if (schemaInfo.operation.identityType !== 'none') {
      const resolvedIdentity = identity ?? deriveIdentityFromInput(schemaInfo.operation.identityType, input);
      if (!resolvedIdentity) {
        throw Object.assign(
          new Error(`操作 ${domain}.${operation} 需要 ${schemaInfo.operation.identityType} 身份（请提供 identity 或在 input.target/identity 中提供完整标识）`),
          { code: 'XHY_IDENTITY_REQUIRED' }
        );
      }
      const identityFile = path.join(metaDir, 'identity.json');
      atomicWriteJson(identityFile, resolvedIdentity);
      cliArgs.push('--identity', identityFile);
    }

    const accepted = await runFrameworkCliAsync(cliArgs, { repoRoot: this.repoRoot, signal });
    const taskId = String(accepted.taskId ?? runSlug);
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
      createdAt: new Date().toISOString(),
      status: accepted.status ?? 'accepted',
    };
    this.recordTask(record);

    const clampWait = Math.max(0, Math.min(Number(waitMs) || 0, 30000));
    if (clampWait > 0) {
      const deadline = Date.now() + clampWait;
      while (Date.now() < deadline && !signal?.aborted) {
        await new Promise(r => setTimeout(r, 350));
        const live = await this.getTaskStatus(taskId, { signal });
        if (['completed', 'failed', 'cancelled', 'needsReview'].includes(live.status)) {
          return { executed: true, accepted, task: live };
        }
      }
    }
    const latest = await this.getTaskStatus(taskId, { signal }).catch(() => record);
    return { executed: true, accepted, task: latest };
  }

  async getTaskStatus(taskIdOrRunDir, { signal } = {}) {
    const rec = this.findTask(taskIdOrRunDir);
    const runDir = rec ? rec.runDir : path.resolve(String(taskIdOrRunDir));
    if (!fs.existsSync(runDir)) {
      throw Object.assign(new Error(`未找到任务目录：${taskIdOrRunDir}`), { code: 'XHY_TASK_NOT_FOUND' });
    }
    const live = await runFrameworkCliAsync(['task', 'status', '--run-dir', runDir], { repoRoot: this.repoRoot, signal });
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
      if (!fs.existsSync(rec.runDir)) {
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
    const res = await runFrameworkCliAsync(['task', 'cancel', '--run-dir', runDir], { repoRoot: this.repoRoot, signal });
    this.onChange?.({ type: 'task.cancelled', taskId: rec?.taskId ?? runDir });
    return res;
  }

  async reconcileTask(taskIdOrRunDir, { signal } = {}) {
    const rec = this.findTask(taskIdOrRunDir);
    const runDir = rec ? rec.runDir : path.resolve(String(taskIdOrRunDir));
    const res = await runFrameworkCliAsync(['task', 'reconcile', '--run-dir', runDir], { repoRoot: this.repoRoot, signal });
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
