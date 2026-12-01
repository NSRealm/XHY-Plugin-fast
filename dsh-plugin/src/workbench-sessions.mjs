import fs from 'node:fs';
import path from 'node:path';

const SESSION_ID = /^session-(?:xhy-)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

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

  async function createAssociationSession({ sourceSessionId, shId, branchId, adminId }, { sessions, sessionController, workspaceRegistry }) {
    const cwd = sessions.get(sourceSessionId)?.header.cwd;
    if (!cwd) throw new Error('请先打开一个有工作目录的 Harness 会话。');

    // C4: recheck the exact card identity against the current credentials before creating a session.
    if (![shId, branchId, adminId].every(id => typeof id === 'string' && /^\d+$/.test(id))) {
      throw new Error('无法核对该卡片的协会和管理员身份，请刷新会话。');
    }
    const { session } = credStore.resolveAdminSession({ shId, branchId, adminId });
    const association = { shId, branchId, adminId, chamberName: String(session.chamberName || '') };
    const workspaces = workspaceRegistry.list();
    const workspace = workspaces.find(item => item.sessionIds.includes(sourceSessionId))
      ?? workspaces.find(item => path.relative(item.path, cwd) === '');
    const location = workspace ? { workspaceId: workspace.id } : { cwd };

    fs.mkdirSync(directory, { recursive: true });
    const { sessionId } = await sessionController.create(location);
    fs.writeFileSync(bindingFile(sessionId), JSON.stringify(association), { encoding: 'utf8', flag: 'wx' });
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
        const reusable = items.find(item => {
          const preset = item.projections?.values?.agentPreset;
          return item.blank && item.origin !== 'subagent' && members.has(item.sessionId) && !archived.has(item.sessionId)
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
