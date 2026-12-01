import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SESSION_ID = /^session-xhy-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function createWorkbenchSessions({ credStore, stateDir }) {
  const directory = path.join(stateDir, 'workbench-sessions');

  function get(sessionId) {
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return undefined;
    return JSON.parse(fs.readFileSync(path.join(directory, `${sessionId}.json`), 'utf8'));
  }

  async function open({ sourceSessionId, shId, branchId, adminId }, { sessions, sessionController, workspaceRegistry }) {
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

    const sessionId = `session-xhy-${randomUUID()}`;
    const file = path.join(directory, `${sessionId}.json`);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(association), { encoding: 'utf8', flag: 'wx' });
    try {
      await sessionController.create({ sessionId, ...location });
    } catch (error) {
      if (!sessions.get(sessionId)) fs.rmSync(file, { force: true });
      throw error;
    }
    return { sessionId };
  }

  return { get, open };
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
