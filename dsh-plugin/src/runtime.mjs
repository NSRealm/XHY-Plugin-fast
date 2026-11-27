// Thin bridge from DeepSeek Harness (.dsh-plugin) to the repository's existing
// domain plugins, @xhy/framework CLI, and redacted session metadata.
// Zero duplicated business logic; never reads or exposes tokens/cookies/keys.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(THIS_DIR, '../..');

const NODE_DOMAINS = [
  'activity',
  'album',
  'article',
  'cert',
  'invoice',
  'journal',
  'member',
  'person',
  'questionnaire',
  'site',
];

function readJsonSafe(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function resolveFrameworkInfo(repoRoot = REPO_ROOT) {
  const pkgPath = path.join(repoRoot, 'framework', 'package.json');
  const cliPath = path.join(repoRoot, 'framework', 'dist', 'apps', 'cli', 'main.js');
  const pkg = fs.existsSync(pkgPath) ? readJsonSafe(pkgPath) : null;
  return {
    name: pkg?.name ?? '@xhy/framework',
    version: pkg?.version ?? 'unknown',
    distReady: fs.existsSync(cliPath),
    cliPath,
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
  };
}

export function readLegacyFreezeSummary(repoRoot = REPO_ROOT) {
  const file = path.join(repoRoot, 'contracts', 'legacy-cli-freeze.json');
  if (!fs.existsSync(file)) return null;
  const data = readJsonSafe(file);
  return {
    policy: data.policy,
    frozenAt: data.frozenAt,
    frozenLegacyCliCount: Array.isArray(data.frozenLegacyClis) ? data.frozenLegacyClis.length : 0,
    frozenLegacyHelperCount: Array.isArray(data.frozenLegacyHelpers) ? data.frozenLegacyHelpers.length : 0,
    activeInfrastructureCount: Array.isArray(data.activeInfrastructure) ? data.activeInfrastructure.length : 0,
  };
}

function resolveModuleDir(domain, repoRoot = REPO_ROOT) {
  if (domain === 'article-convert') {
    return path.join(repoRoot, 'article-convert', 'module');
  }
  if (!NODE_DOMAINS.includes(domain)) {
    throw Object.assign(new Error(`未知业务域：${domain}`), { code: 'XHY_UNKNOWN_DOMAIN' });
  }
  return path.join(repoRoot, 'plugins', domain, 'module');
}

export function listDomains(repoRoot = REPO_ROOT) {
  const domains = [];
  for (const id of NODE_DOMAINS) {
    const modFile = path.join(repoRoot, 'plugins', id, 'module', 'module.json');
    if (!fs.existsSync(modFile)) continue;
    const m = readJsonSafe(modFile);
    const ops = Array.isArray(m.operations) ? m.operations : [];
    const reads = ops.filter(o => o.effect !== 'externalWrite').length;
    const writes = ops.filter(o => o.effect === 'externalWrite').length;
    domains.push({
      id,
      moduleId: m.id,
      version: m.version,
      runtime: m.runtime?.kind ?? 'node',
      executor: ops.every(o => o.executor === 'isolated') ? 'isolated' : 'mixed',
      dir: `plugins/${id}`,
      operations: ops.length,
      reads,
      writes,
      identityTypes: [...new Set(ops.map(o => o.identityType || 'none'))].sort(),
    });
  }
  const pyFile = path.join(repoRoot, 'article-convert', 'module', 'module.json');
  if (fs.existsSync(pyFile)) {
    const m = readJsonSafe(pyFile);
    const ops = Array.isArray(m.operations) ? m.operations : [];
    domains.push({
      id: 'article-convert',
      moduleId: m.id,
      version: m.version,
      runtime: m.runtime?.kind ?? 'python',
      executor: 'isolated',
      dir: 'article-convert',
      operations: ops.length,
      reads: ops.length,
      writes: 0,
      identityTypes: ['none'],
    });
  }
  domains.sort((a, b) => a.id.localeCompare(b.id));
  const totals = {
    domains: domains.length,
    operations: domains.reduce((s, d) => s + d.operations, 0),
    reads: domains.reduce((s, d) => s + d.reads, 0),
    writes: domains.reduce((s, d) => s + d.writes, 0),
  };
  return { domains, totals };
}

export function listDomainOperations(domain, { effect, group, search } = {}, repoRoot = REPO_ROOT) {
  const modDir = resolveModuleDir(domain, repoRoot);
  const m = readJsonSafe(path.join(modDir, 'module.json'));
  const defaultLimits = m.limits ?? {};
  let ops = (m.operations ?? []).map(op => ({
    id: op.id,
    group: op.group ?? '',
    summary: op.summary ?? '',
    effect: op.effect,
    mode: op.effect === 'externalWrite' ? 'write' : 'read',
    identityType: op.identityType ?? 'none',
    executor: op.executor ?? 'isolated',
    resourceScopes: op.resourceScopes ?? [],
    limits: { ...defaultLimits, ...(op.limits ?? {}) },
  }));
  if (effect === 'read' || effect === 'externalRead') {
    ops = ops.filter(o => o.effect !== 'externalWrite');
  } else if (effect === 'write' || effect === 'externalWrite') {
    ops = ops.filter(o => o.effect === 'externalWrite');
  }
  if (group) {
    ops = ops.filter(o => o.group === group);
  }
  if (search) {
    const q = String(search).trim().toLowerCase();
    if (q) {
      ops = ops.filter(o =>
        o.id.toLowerCase().includes(q) ||
        o.group.toLowerCase().includes(q) ||
        o.summary.toLowerCase().includes(q)
      );
    }
  }
  return {
    domain,
    moduleId: m.id,
    version: m.version,
    runtime: m.runtime?.kind ?? 'node',
    total: ops.length,
    operations: ops,
  };
}

export function getOperationSchema(domain, operationId, repoRoot = REPO_ROOT) {
  const modDir = resolveModuleDir(domain, repoRoot);
  const m = readJsonSafe(path.join(modDir, 'module.json'));
  const op = (m.operations ?? []).find(o => o.id === operationId);
  if (!op) {
    throw Object.assign(new Error(`域 ${domain} 不存在操作：${operationId}`), { code: 'XHY_UNKNOWN_OPERATION' });
  }
  const inputSchema = readJsonSafe(path.join(modDir, op.inputSchema));
  const outputSchema = readJsonSafe(path.join(modDir, op.outputSchema));
  return {
    domain,
    moduleId: m.id,
    version: m.version,
    operation: {
      id: op.id,
      group: op.group ?? '',
      summary: op.summary ?? '',
      effect: op.effect,
      mode: op.effect === 'externalWrite' ? 'write' : 'read',
      identityType: op.identityType ?? 'none',
      executor: op.executor ?? 'isolated',
      resourceScopes: op.resourceScopes ?? [],
      limits: { ...(m.limits ?? {}), ...(op.limits ?? {}) },
    },
    inputSchema,
    outputSchema,
  };
}

export function listLocalSessionsRedacted(repoRoot = REPO_ROOT) {
  // Runs shy-api.cjs sessions (which only prints public identity metadata: shId, branchId, adminId, chamberName, active, expired).
  // Never prints or reads tokens/cookies/private keys.
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const credRoot = path.join(localAppData, 'XiehuiyiAdminTools');
  const sessionDir = path.join(credRoot, 'chamber-sessions');
  const superFile = path.join(credRoot, 'super-session.dpapi');
  const deployPwFile = path.join(credRoot, 'deploy-password.dpapi');
  let sessions = [];
  let sessionError = null;
  try {
    const raw = execFileSync(process.execPath, [path.join(repoRoot, 'shy-api.cjs'), 'sessions'], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    });
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      sessions = parsed.map(s => ({
        shId: String(s.shId ?? ''),
        branchId: String(s.branchId ?? '0'),
        adminId: String(s.adminId ?? ''),
        chamberName: typeof s.chamberName === 'string' ? s.chamberName : '',
        adminName: typeof s.adminName === 'string' ? s.adminName : '',
        active: Boolean(s.active),
        expired: Boolean(s.expired),
        version: typeof s.version === 'string' ? s.version : '',
      }));
    }
  } catch (err) {
    sessionError = String(err?.message ?? err).slice(0, 200);
  }
  return {
    sessions,
    sessionDirExists: fs.existsSync(sessionDir),
    superCredentialPresent: fs.existsSync(superFile),
    deployPasswordFilePresent: fs.existsSync(deployPwFile),
    ...(sessionError ? { sessionError } : {}),
  };
}

export function runFrameworkCliAsync(args, { repoRoot = REPO_ROOT, timeoutMs = 60000, signal } = {}) {
  const fw = resolveFrameworkInfo(repoRoot);
  if (!fw.distReady) {
    return Promise.reject(
      Object.assign(
        new Error('未找到 @xhy/framework 构建产物（framework/dist/apps/cli/main.js），请先执行：npm --prefix framework run build'),
        { code: 'XHY_FRAMEWORK_NOT_BUILT' }
      )
    );
  }
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [fw.cliPath, ...args],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        signal,
      },
      (error, stdout, stderr) => {
        if (error) {
          if (error.name === 'AbortError' || signal?.aborted) {
            const abortErr = new Error('Operation aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
            return;
          }
          let detail = (stderr || stdout || error.message || '').trim();
          let parsedErr = null;
          try { parsedErr = JSON.parse(stderr.trim()); } catch { /* plain text */ }
          const msg = parsedErr?.message || detail || '框架命令执行失败';
          reject(Object.assign(new Error(msg), { code: parsedErr?.code || 'XHY_FRAMEWORK_ERROR', detail: parsedErr }));
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(Object.assign(new Error('框架命令返回了非 JSON 输出'), { code: 'XHY_INVALID_OUTPUT' }));
        }
      }
    );
    child.on('error', () => { /* handled in callback */ });
  });
}

export async function getFrameworkDigest(repoRoot = REPO_ROOT) {
  const modPath = path.join(repoRoot, 'framework', 'dist', 'packages', 'runtime', 'framework.js');
  if (!fs.existsSync(modPath)) {
    throw Object.assign(new Error('框架尚未构建，请先执行 npm --prefix framework run build'), { code: 'XHY_FRAMEWORK_NOT_BUILT' });
  }
  const { pathToFileURL } = await import('node:url');
  const mod = await import(pathToFileURL(modPath).href);
  return mod.frameworkDigest();
}
