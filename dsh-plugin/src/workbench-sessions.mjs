import fs from 'node:fs';
import path from 'node:path';

const SESSION_ID = /^session-(?:xhy-)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

// C1: Harness 0.4 的新会话从默认环境的主目录开始，0.3 直接使用工作区路径。
function mainDirectory(registry, workspace) {
  return workspace.defaultEnvironmentId === undefined
    ? workspace.path
    : registry.environments.mainDirectory(workspace.defaultEnvironmentId);
}

function sessionLocation(registry, sourceSessionId, cwd) {
  const workspaces = registry.list();
  const owner = workspaces.find(item => item.sessionIds.includes(sourceSessionId));
  if (owner) return { workspaceId: owner.id };

  // C1, C4: 多个工作区可以共用主目录。归属不明确时只沿用当前目录。
  const matches = workspaces.filter(item => {
    const directory = mainDirectory(registry, item);
    return directory && path.relative(directory, cwd) === '';
  });
  return matches.length === 1 ? { workspaceId: matches[0].id } : { cwd };
}

// C15: Harness 默认按 UTF-8 截到 80 字节，长协会名也要保留完整的本地日期和时间。
function associationTitle({ chamberName, shId }, maxBytes = 80) {
  const now = new Date();
  const digits = (...parts) => parts.map(n => String(n).padStart(2, '0')).join('');
  const date = digits(now.getFullYear() % 100, now.getMonth() + 1, now.getDate());
  const time = digits(now.getHours(), now.getMinutes(), now.getSeconds());
  const suffix = `${date}-${time}`;
  const name = chamberName.trim() || `协会 ${shId} `;
  if (Buffer.byteLength(name + suffix) <= maxBytes) return name + suffix;
  let remaining = maxBytes - Buffer.byteLength('…' + suffix);
  let prefix = '';
  for (const char of name) {
    remaining -= Buffer.byteLength(char);
    if (remaining < 0) break;
    prefix += char;
  }
  return prefix ? prefix + '…' + suffix : suffix;
}

export function createWorkbenchSessions({ credStore, stateDir }) {
  const directory = path.join(stateDir, 'workbench-sessions');
  const opening = new Set();

  function bindingFile(sessionId) {
    if (typeof sessionId === 'string' && SESSION_ID.test(sessionId)) return path.join(directory, `${sessionId}.json`);
  }

  function hasAssociation(sessionId) {
    const file = bindingFile(sessionId);
    return Boolean(file && (sessionId.startsWith('session-xhy-') || fs.existsSync(file)));
  }

  function get(sessionId) {
    if (hasAssociation(sessionId)) return JSON.parse(fs.readFileSync(bindingFile(sessionId), 'utf8'));
  }

  async function createAssociationSession({ sourceSessionId, shId, branchId, adminId }, host) {
    const { sessions, sessionController, workspaceRegistry } = host;
    const cwd = sessions.get(sourceSessionId)?.header.cwd;
    if (!cwd) throw new Error('请先打开一个有工作目录的 Harness 会话。');

    // C4: recheck the exact card identity against the current credentials before creating a session.
    if (![shId, branchId, adminId].every(id => typeof id === 'string' && /^\d+$/.test(id))) {
      throw new Error('无法核对该卡片的协会和管理员身份，请刷新会话。');
    }
    const { session } = credStore.resolveAdminSession({ shId, branchId, adminId });
    const association = { shId, branchId, adminId, chamberName: String(session.chamberName || '') };
    const location = sessionLocation(workspaceRegistry, sourceSessionId, cwd);

    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const { sessionId } = await sessionController.create(location);
    fs.writeFileSync(bindingFile(sessionId), JSON.stringify(association), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    try {
      const title = associationTitle(association, host.get?.('sessionTitle')?.config?.maxTitleBytes);
      await sessionController.rename({ sessionId, title });
    } catch {
      // C5, C15: 会话已绑定，命名失败时仍打开同一个会话，避免用户重试又建一个。
      host.logger?.warn?.('已开启协会会话，Harness 未能设置会话名称。');
    }
    return { sessionId };
  }

  function open(request, host) {
    const result = createAssociationSession(request, host);
    opening.add(result);
    return result.finally(() => opening.delete(result));
  }

  // C4: Harness can name a blank workspace session to reuse. Skip bound drafts at that entry point without altering their history or association.
  function protectOrdinaryDrafts({ sessionController, workspaceRegistry }) {
    const create = sessionController.create;
    const previous = Object.getOwnPropertyDescriptor(sessionController, 'create');
    let active = true;
    async function createOrdinaryDraft(request, ...args) {
      if (!active || !request.workspaceId || !request.sessionId) return create.call(this, request, ...args);
      if (opening.size) await Promise.allSettled([...opening]);
      if (!hasAssociation(request.sessionId)) return create.call(this, request, ...args);

      const { sessionId, ...location } = request;
      const workspace = workspaceRegistry.get(request.workspaceId);
      if (workspace) {
        const members = new Set(workspace.sessionIds);
        const archived = new Set(workspaceRegistry.archivedSessionIds);
        const { items } = await this.list({}, new AbortController().signal);
        if (opening.size) await Promise.allSettled([...opening]);
        const start = mainDirectory(workspaceRegistry, workspace);
        const reusable = items.find(item => {
          const preset = item.projections?.values?.agentPreset;
          return item.blank && item.origin !== 'subagent' && members.has(item.sessionId) && !archived.has(item.sessionId)
            && (!item.cwd || !start || path.relative(start, item.cwd) === '')
            && (!request.agentPreset || typeof preset !== 'string' || preset === request.agentPreset)
            && !hasAssociation(item.sessionId);
        });
        if (reusable) location.sessionId = reusable.sessionId;
      }
      return create.call(this, location, ...args);
    }

    sessionController.create = createOrdinaryDraft;
    return () => {
      active = false;
      if (Object.getOwnPropertyDescriptor(sessionController, 'create')?.value !== createOrdinaryDraft) return;
      if (previous) Object.defineProperty(sessionController, 'create', previous);
      else delete sessionController.create;
    };
  }

  return { get, open, protectOrdinaryDrafts };
}

// C4: explicit selectors stay with the normal identity resolver. Implicit admin identity only follows its own association.
export function withDefaultAssociation(target, association, service = target.service) {
  if (!association || service === 'super') return target;
  const shId = String(target.shId ?? '').trim();
  const chamber = String(target.chamber ?? '').trim();
  if ((shId && shId !== association.shId) || (chamber && chamber !== association.chamberName)) return target;
  if (service === 'super-admin-path' && String(target.params?.shId ?? '').trim()) return target;

  const scoped = { ...target, shId: association.shId };
  if (service === 'mms' || service === 'super-admin-path') return scoped;

  const branchId = String(target.branchId ?? '').trim();
  const adminId = String(target.adminId ?? '').trim();
  if ((branchId && branchId !== association.branchId) || (adminId && adminId !== association.adminId)) return scoped;
  return { ...scoped, branchId: association.branchId, adminId: association.adminId };
}
