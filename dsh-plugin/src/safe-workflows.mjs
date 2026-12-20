import crypto from 'node:crypto';
import { isHostApproved } from './approval.mjs';
import { redact } from './dpapi.mjs';
import { canonicalApprovalGroupSnapshot, extractApprovalGroupMembers, FIXED_FORM_KEYS, POOL_KEYS } from './handles.mjs';
import { safeWorkflowWrite } from './verify-target.mjs';

// C4, C5: single-purpose, incremental, typed-handle safe workflows for the 4 high-risk business areas.
const SLIDE_CHANNEL_META = {
  miniapp_home: { slideType: '0', handleKind: 'miniapp_home_slide', label: '小程序首页轮播' },
  miniapp_activity: { slideType: '2', handleKind: 'miniapp_activity_slide', label: '小程序活动轮播' },
  web_home: { slideType: '1', handleKind: 'web_home_slide', label: '官网首页轮播' },
  web_view_carousel: { slideType: null, handleKind: null, label: '官网视图轮播模块' },
};

function stop(message, code = 'WRITE_TARGET_UNVERIFIED') {
  throw Object.assign(new Error(message), { code });
}

function posId(value, label = '编号') {
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !/^[1-9]\d*$/.test(String(value))) {
    stop(`请提供有效的正整数${label}（长编号须传字符串）。`);
  }
  return String(value);
}

// C4: strict user-input branchId validator — NEVER default missing/null/empty branchId to '0' (Headquarters).
function branchIdStr(value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    stop('必须显式提供有效分支编号 branchId（总会请显式传 0，分会传正整数），禁止省略或传 null。');
  }
  const s = String(value).trim();
  if (!/^(?:0|[1-9]\d*)$/.test(s)) stop(`无效的分支编号 branchId=${s}（总会为 0，分会为正整数）。`);
  return s;
}

// Server-side response parser ONLY (backend adminList rows may omit branchId for headquarters).
function serverBranchIdStr(value) {
  if (value === undefined || value === null || String(value).trim() === '') return '0';
  const s = String(value).trim();
  return /^(?:0|[1-9]\d*)$/.test(s) ? s : '0';
}

function rowsOf(data) {
  if (Array.isArray(data)) return data;
  return data?.list ?? data?.rows ?? data?.records ?? [];
}

function normalizeAdminIdentityList(row) {
  if (!row || typeof row !== 'object') return [];
  if (Array.isArray(row.identityList) && row.identityList.length > 0) {
    return row.identityList
      .filter(it => it && typeof it === 'object')
      .map(it => ({
        branchId: serverBranchIdStr(it.branchId),
        adminRoleIds: [...new Set((Array.isArray(it.adminRoleIds) ? it.adminRoleIds : [it.adminRoleIds])
          .filter(v => v !== undefined && v !== null && String(v).trim() !== '')
          .map(v => String(v).trim()))].sort(),
      }))
      .sort((a, b) => a.branchId.localeCompare(b.branchId));
  }
  const branches = Array.isArray(row.branchIds) && row.branchIds.length > 0
    ? row.branchIds.map(serverBranchIdStr)
    : (row.adminBranch !== undefined && row.adminBranch !== null && String(row.adminBranch).trim() !== '' ? [serverBranchIdStr(row.adminBranch)] : []);
  const roles = [...new Set((Array.isArray(row.adminRoleIds) ? row.adminRoleIds : [])
    .filter(v => v !== undefined && v !== null && String(v).trim() !== '')
    .map(v => String(v).trim()))].sort();
  return [...new Set(branches)].sort().map(branchId => ({ branchId, adminRoleIds: roles }));
}

function canonicalIdentities(list) {
  return JSON.stringify(
    [...list]
      .map(it => ({ branchId: String(it.branchId), adminRoleIds: [...new Set((it.adminRoleIds || []).map(String))].sort() }))
      .sort((a, b) => a.branchId.localeCompare(b.branchId)),
  );
}

function formatIdentityList(list) {
  return list.map(it => `分支${it.branchId}:角色[${it.adminRoleIds.join(',')}]`).join('；');
}

function formatBranchDiff(beforeList, afterList) {
  const beforeSet = new Set(beforeList.map(it => it.branchId));
  const afterSet = new Set(afterList.map(it => it.branchId));
  const beforeArr = [...beforeSet].sort();
  const afterArr = [...afterSet].sort();
  const added = afterArr.filter(b => !beforeSet.has(b));
  const removed = beforeArr.filter(b => !afterSet.has(b));
  const kept = afterArr.filter(b => beforeSet.has(b));
  const parts = [
    added.length ? `+新增分支 ${added.join(',')}` : null,
    removed.length ? `-移除分支 ${removed.join(',')}` : null,
    kept.length ? `保留分支 ${kept.join(',')}` : null,
  ].filter(Boolean);
  return {
    beforeBranches: beforeArr,
    afterBranches: afterArr,
    addedBranches: added,
    removedBranches: removed,
    keptBranches: kept,
    text: `原分支=[${beforeArr.join(',') || '无'}] -> 变更后=[${afterArr.join(',') || '无'}]${parts.length ? `（${parts.join('，')}）` : ''}`,
  };
}

function extractFormIds(value, out = new Set(), depth = 0) {
  if (value == null || depth > 6) return out;
  if (Array.isArray(value)) {
    for (const item of value) extractFormIds(item, out, depth + 1);
    return out;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (['formId', 'signUpFormId', 'applyFormId', 'applyForm', 'form_id'].includes(k) && v != null && /^[1-9]\d*$/.test(String(v))) {
        out.add(String(v));
      } else if (v && typeof v === 'object') {
        extractFormIds(v, out, depth + 1);
      }
    }
  }
  return out;
}

export function createSafeWorkflows({ http, ledger, catalog }) {
  function requireHandle(handle, target, allowedKinds, label) {
    const res = ledger.resolveHandle(handle, target, allowedKinds);
    if (!res.ok) {
      if (res.reason === 'HANDLE_TYPE_MISMATCH') {
        stop(`${label}句柄类型不匹配：收到 ${res.actualKind}，本操作仅接受 ${allowedKinds.join(' / ')}。`);
      }
      if (res.reason === 'RECEIPT_EXPIRED_OR_STALE') {
        stop(`${label}句柄对应的查询回执已过期、被消费或线上对象已发生变更，请重新查询最新数据。`);
      }
      stop(`无效或不存在的${label}句柄，请使用同身份 xhy_read 返回的 handles。`);
    }
    return res;
  }

  async function confirmOrStop({ ctx, summary, requestApproval, signal }) {
    if (typeof requestApproval !== 'function') {
      stop('当前运行环境缺少操作确认回调，为保护线上数据已拒绝静默写入。');
    }
    const reason = redact(`协会 ${ctx.target.shId} 分会 ${ctx.target.branchId} 管理员 ${ctx.target.adminId}，${summary}`);
    const approved = isHostApproved(await requestApproval({ reason, signal }));
    if (!approved) stop('未取得操作确认，本次未执行。');
    return reason;
  }

  async function withScopeLock({ readReceiptId, scopeKey, invalidate }, fn) {
    const ownerToken = crypto.randomUUID();
    const res = ledger.reserveWriteReceipt({ readReceiptId, scopeKey, ownerToken });
    if (!res.ok) {
      stop(res.reason === 'SCOPE_IN_FLIGHT' || res.reason === 'RECEIPT_IN_FLIGHT'
        ? '目标对象正在等待确认或写入中，请等待前序写入完成后重新查询最新数据再提交。'
        : '查询回执已被消费或目标数据已更新，请重新查询最新数据后再提交。');
    }
    const reservation = { readReceiptId: readReceiptId || null, scopeKey: scopeKey || null, ownerToken };
    let committed = false;
    try {
      const result = await fn();
      ledger.commitWriteReceipt({ ...reservation, invalidate });
      committed = true;
      return result;
    } catch (err) {
      if (!committed) {
        if (err?.code === 'TRANSPORT_UNKNOWN') ledger.commitWriteReceipt({ ...reservation, invalidate });
        else ledger.releaseWriteReceipt(reservation);
      }
      throw err;
    }
  }

  async function resolveIdentity(params, chooseAssociation) {
    const { chamber, shId, branchId, adminId } = params || {};
    const ctx = await http.resolveConfirmedContext({ service: 'admin', chamber, shId, branchId, adminId }, chooseAssociation);
    const targetArgs = { shId: ctx.target.shId, branchId: ctx.target.branchId, adminId: ctx.target.adminId };
    return { ctx, targetArgs, scopePrefix: `${ctx.target.service}:${ctx.target.shId}`, assocTarget: { service: ctx.target.service, shId: ctx.target.shId } };
  }

  function resolvePersonEntries({ items = [], personReadId, target, label = '人员' }) {
    if (!Array.isArray(items) || !items.length) stop(`请提供非空的${label}列表。`);
    let personRows = null;
    let personSourceOp = null;
    if (personReadId) {
      const rec = ledger.getVerifiedReadReceipt(personReadId, target);
      const allowed = ['user.findMemberUsers', 'user.getMemberUsers', 'user.manage.getPersonList', 'user.memberList', 'chamber_admin.adminList']
        .map(op => catalog.lookup({ op })).filter(Boolean);
      const matched = rec && allowed.find(src => rec.target.service === target.service && rec.method === src.method && rec.routePath === src.path);
      if (!matched) stop('personReadId 必须为同身份的人员/管理员查询回执。');
      if (matched.id === 'user.findMemberUsers' && Number(rec.params?.type) === 2) {
        stop('user.findMemberUsers(type=2) 返回的是单位列表而非人员列表，请传 type!=2。');
      }
      personSourceOp = matched.id;
      personRows = rowsOf(rec.data);
    }
    const out = [];
    const seen = new Set();
    for (const item of items) {
      let uid = '';
      let name = '';
      let extra = {};
      if (typeof item === 'string' && item.startsWith('h:')) {
        const resolved = requireHandle(item, target, ['person_user', 'assoc_admin'], label);
        uid = resolved.object.meta.userId;
        name = resolved.object.meta.name || resolved.object.meta.username || '';
      } else if (item && typeof item === 'object' && typeof item.handle === 'string') {
        const resolved = requireHandle(item.handle, target, ['person_user', 'assoc_admin'], label);
        uid = resolved.object.meta.userId;
        name = item.name || resolved.object.meta.name || resolved.object.meta.username || '';
      } else if (item && typeof item === 'object') {
        if (item.userId === undefined || item.userId === null || String(item.userId).trim() === '') {
          stop(`${label}项必须提供真实 userId 或 person_user 句柄（不可仅传 id/memberId）。`);
        }
        uid = posId(item.userId, 'userId');
        name = String(item.name ?? item.username ?? '').trim();
        extra = { ...item };
        delete extra.handle;
        if (personRows) {
          const found = personRows.find(r => {
            if (!r || typeof r !== 'object') return false;
            const rowUid = personSourceOp === 'user.memberList'
              ? (r.userId == null ? '' : String(r.userId).trim())
              : (r.userId != null && String(r.userId).trim() !== '' ? String(r.userId).trim() : (r.id == null ? '' : String(r.id).trim()));
            return rowUid === uid;
          });
          if (!found) stop(`${label} userId=${uid} 不在 personReadId 回执的有效人员中。`);
          if (!name) name = String(found.username ?? found.realName ?? found.name ?? '').trim();
        }
      } else {
        uid = posId(item, 'userId');
      }
      if (!seen.has(uid)) {
        seen.add(uid);
        out.push({ ...extra, userId: uid, ...(name ? { name } : {}) });
      }
    }
    return out;
  }

  // C4, C13: enforce approval-group subject handle kind based on XhyProcessGroup.type (0=person_user/assoc_admin, 1=company).
  function resolveApprovalMembers({ items = [], groupType = 0, personReadId, companyReadId, target, label = '成员' }) {
    if (Number(groupType) !== 1) {
      return resolvePersonEntries({ items, personReadId, target, label: `个人审批组${label}` });
    }
    if (!Array.isArray(items) || !items.length) stop(`请提供非空的单位审批组${label}列表。`);
    let companyRows = null;
    if (companyReadId) {
      const rec = ledger.getVerifiedReadReceipt(companyReadId, target);
      const compOp = catalog.lookup({ op: 'user.manage.getCompanyList' });
      if (!rec || !compOp || rec.target.service !== target.service || rec.method !== compOp.method || rec.routePath !== compOp.path) {
        stop('companyReadId 必须为同身份的 user.manage.getCompanyList 查询回执。');
      }
      companyRows = rowsOf(rec.data);
    }
    const out = [];
    const seen = new Set();
    for (const item of items) {
      let cid = '';
      let name = '';
      let extra = {};
      if (typeof item === 'string' && item.startsWith('h:')) {
        const resolved = requireHandle(item, target, ['company'], `单位审批组（type=1）${label}`);
        cid = resolved.object.meta.companyId;
        name = resolved.object.meta.companyName || '';
      } else if (item && typeof item === 'object' && typeof item.handle === 'string') {
        const resolved = requireHandle(item.handle, target, ['company'], `单位审批组（type=1）${label}`);
        cid = resolved.object.meta.companyId;
        name = item.name || resolved.object.meta.companyName || '';
      } else if (item && typeof item === 'object') {
        const rawId = item.companyId ?? item.userId;
        if (rawId === undefined || rawId === null || String(rawId).trim() === '') {
          stop(`单位审批组（type=1）${label}必须提供 company 句柄或 companyId / userId。`);
        }
        cid = posId(rawId, '单位编号');
        name = String(item.companyName ?? item.name ?? '').trim();
        extra = { ...item };
        delete extra.handle;
        delete extra.companyId;
        if (companyRows) {
          const found = companyRows.find(r => r && typeof r === 'object' && String(Object.hasOwn(r, 'companyId') ? (r.companyId ?? '') : (r.id ?? '')).trim() === cid);
          if (!found) stop(`单位编号 ${cid} 不在 companyReadId 回执的有效单位中。`);
          if (!name) name = String(found.companyName ?? found.name ?? '').trim();
        }
      } else {
        cid = posId(item, '单位编号');
      }
      if (!seen.has(cid)) {
        seen.add(cid);
        // Backend ProcessGroupUserDto stores subjectId in users[].userId even for company groups (type=1).
        out.push({ ...extra, userId: cid, ...(name ? { name } : {}) });
      }
    }
    return out;
  }

  // C4, C13: real ProcessUserGroupBo (process.groupDetail) has NO type field; resolve authoritative groupType strictly from process.userGroupList(type=0/1) and fail closed if unprovable.
  async function resolveAuthoritativeGroupType({ groupId, groupMeta, targetArgs, chooseAssociation, signal }) {
    const [res0, res1] = await Promise.all([
      http.executeRead({ op: 'process.userGroupList', ...targetArgs, params: { type: 0 } }, chooseAssociation, undefined, signal),
      http.executeRead({ op: 'process.userGroupList', ...targetArgs, params: { type: 1 } }, chooseAssociation, undefined, signal),
    ]);
    const list0 = rowsOf(res0.data);
    const list1 = rowsOf(res1.data);
    const inPersonal = Array.isArray(list0) && list0.some(r => r && typeof r === 'object' && String(r.id ?? r.groupId ?? '').trim() === groupId);
    const inCompany = Array.isArray(list1) && list1.some(r => r && typeof r === 'object' && String(r.id ?? r.groupId ?? '').trim() === groupId);
    if (inPersonal && inCompany) {
      stop(`审批组 ${groupId} 同时出现在个人组与单位组列表（process.userGroupList）中，无法安全判定类型，已中止写入。`);
    }
    if (!inPersonal && !inCompany) {
      stop(`无法通过 process.userGroupList(type=0/1) 确认审批组 ${groupId} 是个人用户组还是单位审批组（groupDetail 返回对象不含 type 字段），为防传错人员/单位编号已中止写入。`);
    }
    const liveType = inCompany ? 1 : 0;
    if (groupMeta?.groupType != null && liveType !== groupMeta.groupType) {
      stop(`审批组 ${groupId} 的组类型已发生变更（原 type=${groupMeta.groupType} -> 现 type=${liveType}），请重新查询后再操作。`);
    }
    return liveType;
  }

  async function assertNoGroupDriftAfterConfirm({ groupId, confirmedBeforeSnap, targetArgs, chooseAssociation, signal }) {
    const postLive = await http.executeRead({ op: 'process.groupDetail', ...targetArgs, params: { id: groupId } }, chooseAssociation, undefined, signal);
    const postSnap = canonicalApprovalGroupSnapshot(postLive.data);
    if (!postSnap) {
      stop(`确认后提交前复核失败：未从线上 process.groupDetail 取得审批组 ${groupId} 的有效成员列表，已中止提交以防覆盖原有成员。`);
    }
    if (postSnap.digest !== confirmedBeforeSnap.digest) {
      const confirmedSet = new Set(confirmedBeforeSnap.ids);
      const postSet = new Set(postSnap.ids);
      const extAdded = postSnap.ids.filter(id => !confirmedSet.has(id));
      const extRemoved = confirmedBeforeSnap.ids.filter(id => !postSet.has(id));
      const roleChanged = postSnap.members
        .filter(m => {
          const prev = confirmedBeforeSnap.byId.get(m.userId);
          return prev && (prev.isLeader !== m.isLeader || prev.isChecker !== m.isChecker);
        })
        .map(m => m.userId);
      const parts = [
        postSnap.groupName !== confirmedBeforeSnap.groupName ? `组名变更「${confirmedBeforeSnap.groupName}」->「${postSnap.groupName}」` : '',
        extAdded.length ? `+外部新增[${extAdded.join(',')}]` : '',
        extRemoved.length ? `-外部移除[${extRemoved.join(',')}]` : '',
        roleChanged.length ? `成员[${roleChanged.join(',')}]组长/审核权限变更` : '',
      ].filter(Boolean);
      stop(`确认期间审批组 ${groupId} 在后台发生外部变更（${parts.join('，')}），为防覆盖外部新增或修改已中止提交，请重新发起以基于最新状态确认。`);
    }
    return postLive.readReceiptId;
  }

  // ==================== 1. Approval Group Incremental Workflows ====================
  async function approvalGroupAddMembers(params, { requestApproval, signal, chooseAssociation }) {
    const { ctx, targetArgs, scopePrefix, assocTarget } = await resolveIdentity(params, chooseAssociation);
    const addInput = params.companyHandles?.length ? params.companyHandles
      : (params.userHandles?.length ? params.userHandles : params.addUsers);

    let groupId;
    let handleRec = null;
    let groupMeta = null;
    if (params.groupHandle) {
      const resolved = requireHandle(params.groupHandle, ctx.target, ['approval_group'], '审批组');
      handleRec = resolved.receipt;
      groupMeta = resolved.object.meta;
      groupId = groupMeta.groupId;
    } else {
      groupId = posId(params.groupId, '审批组 groupId');
    }

    const scopeKey = `${scopePrefix}:process.saveGroupUser:${groupId}`;
    const invalidate = { target: assocTarget, routePath: '/process/groupDetail', matchParams: { id: groupId } };
    return withScopeLock({ readReceiptId: handleRec?.readReceiptId, scopeKey, invalidate }, async () => {
      // C4, C5, C13: resolve real groupType from process.userGroupList(type=0/1) and re-fetch live groupDetail inside the lock.
      const groupType = await resolveAuthoritativeGroupType({ groupId, groupMeta, targetArgs, chooseAssociation, signal });
      const live = await http.executeRead({ op: 'process.groupDetail', ...targetArgs, params: { id: groupId } }, chooseAssociation, undefined, signal);
      let beforeReadId = live.readReceiptId;
      const d = live.data;
      const toAddCandidates = resolveApprovalMembers({
        items: addInput, groupType, personReadId: params.personReadId, companyReadId: params.companyReadId, target: ctx.target, label: '待新增成员',
      });
      const beforeSnap = canonicalApprovalGroupSnapshot(d);
      if (!beforeSnap) {
        stop('未从 process.groupDetail 回执取得有效原组员列表（缺少 groupUserList），已拦截保存以防覆盖原有成员。');
      }
      const existingMembers = extractApprovalGroupMembers(d);
      const groupName = beforeSnap.groupName || String(groupMeta?.groupName ?? '').trim();
      const normalizedExisting = existingMembers.map(u => {
        const uid = posId(u?.userId ?? u?.id, '原有成员 userId');
        return { ...(u && typeof u === 'object' ? u : {}), userId: uid };
      });
      const beforeIds = beforeSnap.ids;
      const beforeSet = new Set(beforeIds);
      let driftNote = '';
      if (Array.isArray(groupMeta?.members)) {
        const snapIds = [...new Set((groupMeta.memberIds || []).map(String))];
        const snapSet = new Set(snapIds);
        const extAdded = beforeIds.filter(id => !snapSet.has(id));
        const extRemoved = snapIds.filter(id => !beforeSet.has(id));
        if (extAdded.length || extRemoved.length) {
          const parts = [extAdded.length ? `+外部新增[${extAdded.join(',')}]` : '', extRemoved.length ? `-外部移除[${extRemoved.join(',')}]` : ''].filter(Boolean);
          driftNote = `（已按锁内最新线上名单合并，检测到查询后外部变更：${parts.join('，')}）`;
        }
      }
      const actuallyAdded = toAddCandidates.filter(u => !beforeSet.has(u.userId));
      if (!actuallyAdded.length) {
        stop(`所选成员（${toAddCandidates.map(u => u.userId).join(',')}）均已在审批组 ${groupId} 中，无需重复保存。`);
      }
      const mergedUsers = [...normalizedExisting, ...actuallyAdded];
      const afterIds = mergedUsers.map(u => u.userId);
      const finalName = params.groupName || groupName;
      const unitLabel = groupType === 1 ? '家单位' : '人';
      const summary = `增量新增${groupType === 1 ? '单位' : ''}审批组成员：审批组 ${groupId}${finalName ? `「${finalName}」` : ''}，原 ${beforeIds.length} ${unitLabel} [${beforeIds.join(',')}] -> 变更后 ${afterIds.length} ${unitLabel}（+新增 ${actuallyAdded.length} ${unitLabel}：[${actuallyAdded.map(u => u.userId).join(',')}]；移除 0 ${unitLabel}）${driftNote}。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      // C4, C5: post-confirmation live full-snapshot drift check inside lock — fail closed if web console mutated members, roles, or groupName while approval dialog was open.
      beforeReadId = await assertNoGroupDriftAfterConfirm({ groupId, confirmedBeforeSnap: beforeSnap, targetArgs, chooseAssociation, signal });
      const payload = { groupId, ...(finalName ? { groupName: finalName } : {}), type: groupType, users: mergedUsers };
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'process.saveGroupUser',
        ...targetArgs,
        params: payload,
        beforeReadId,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return {
        ...writeRes,
        workflow: 'workflow.approval_group.add_members',
        groupId,
        groupType,
        diff: { before: beforeIds, after: afterIds, added: actuallyAdded.map(u => u.userId), removed: [] },
      };
    });
  }

  async function approvalGroupRemoveMembers(params, { requestApproval, signal, chooseAssociation }) {
    const { ctx, targetArgs, scopePrefix, assocTarget } = await resolveIdentity(params, chooseAssociation);
    const rawRemove = params.removeCompanyHandles?.length ? params.removeCompanyHandles
      : (params.removeUserHandles?.length ? params.removeUserHandles : params.removeUserIds);
    if (!Array.isArray(rawRemove) || !rawRemove.length) stop('请提供非空的 removeUserIds / removeUserHandles / removeCompanyHandles。');

    let groupId;
    let handleRec = null;
    let groupMeta = null;
    if (params.groupHandle) {
      const resolved = requireHandle(params.groupHandle, ctx.target, ['approval_group'], '审批组');
      handleRec = resolved.receipt;
      groupMeta = resolved.object.meta;
      groupId = groupMeta.groupId;
    } else {
      groupId = posId(params.groupId, '审批组 groupId');
    }

    const scopeKey = `${scopePrefix}:process.saveGroupUser:${groupId}`;
    const invalidate = { target: assocTarget, routePath: '/process/groupDetail', matchParams: { id: groupId } };
    return withScopeLock({ readReceiptId: handleRec?.readReceiptId, scopeKey, invalidate }, async () => {
      // C4, C5, C13: resolve real groupType from process.userGroupList(type=0/1) and re-fetch live groupDetail inside the lock.
      const groupType = await resolveAuthoritativeGroupType({ groupId, groupMeta, targetArgs, chooseAssociation, signal });
      const live = await http.executeRead({ op: 'process.groupDetail', ...targetArgs, params: { id: groupId } }, chooseAssociation, undefined, signal);
      let beforeReadId = live.readReceiptId;
      const d = live.data;
      const allowedHandleKinds = groupType === 1 ? ['company'] : ['person_user', 'assoc_admin'];
      const removeIds = [...new Set(rawRemove.map(item => {
        if (typeof item === 'string' && item.startsWith('h:')) {
          const resolved = requireHandle(item, ctx.target, allowedHandleKinds, `${groupType === 1 ? '单位' : '个人'}审批组待移除成员`);
          return groupType === 1 ? resolved.object.meta.companyId : resolved.object.meta.userId;
        }
        return posId(item?.companyId ?? item?.userId ?? item, groupType === 1 ? '待移除单位编号' : '待移除成员 userId');
      }))];
      const removeSet = new Set(removeIds);
      const beforeSnap = canonicalApprovalGroupSnapshot(d);
      if (!beforeSnap) {
        stop('未从 process.groupDetail 回执取得有效原组员列表（缺少 groupUserList），已拦截保存以防覆盖原有成员。');
      }
      const existingMembers = extractApprovalGroupMembers(d);
      const groupName = beforeSnap.groupName || String(groupMeta?.groupName ?? '').trim();
      const normalizedExisting = existingMembers.map(u => {
        const uid = posId(u?.userId ?? u?.id, '原有成员 userId');
        return { ...(u && typeof u === 'object' ? u : {}), userId: uid };
      });
      const beforeIds = beforeSnap.ids;
      const beforeSet = new Set(beforeIds);
      let driftNote = '';
      if (Array.isArray(groupMeta?.members)) {
        const snapIds = [...new Set((groupMeta.memberIds || []).map(String))];
        const snapSet = new Set(snapIds);
        const extAdded = beforeIds.filter(id => !snapSet.has(id));
        const extRemoved = snapIds.filter(id => !beforeSet.has(id));
        if (extAdded.length || extRemoved.length) {
          const parts = [extAdded.length ? `+外部新增[${extAdded.join(',')}]` : '', extRemoved.length ? `-外部移除[${extRemoved.join(',')}]` : ''].filter(Boolean);
          driftNote = `（已按锁内最新线上名单合并，检测到查询后外部变更：${parts.join('，')}）`;
        }
      }
      const actuallyRemoved = beforeIds.filter(uid => removeSet.has(uid));
      if (!actuallyRemoved.length) {
        stop(`待移除成员（${removeIds.join(',')}）当前均不在审批组 ${groupId} 中，未发生变更。`);
      }
      const remaining = normalizedExisting.filter(u => !removeSet.has(u.userId));
      if (remaining.length === 0 && params.allowEmpty !== true) {
        stop(`移除成员 [${actuallyRemoved.join(',')}] 后将清空审批组 ${groupId} 的全部成员；如确需清空，请显式传 allowEmpty: true。`);
      }
      const afterIds = remaining.map(u => u.userId);
      const finalName = params.groupName || groupName;
      const unitLabel = groupType === 1 ? '家单位' : '人';
      const warn = remaining.length === 0 ? '（⚠️ 将清空全部原组员）' : '';
      const summary = `增量移除${groupType === 1 ? '单位' : ''}审批组成员：审批组 ${groupId}${finalName ? `「${finalName}」` : ''}，原 ${beforeIds.length} ${unitLabel} [${beforeIds.join(',')}] -> 变更后 ${afterIds.length} ${unitLabel}（-移除 ${actuallyRemoved.length} ${unitLabel}：[${actuallyRemoved.join(',')}]）${warn}${driftNote}。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      // C4, C5: post-confirmation live full-snapshot drift check inside lock — fail closed if web console mutated members, roles, or groupName while approval dialog was open.
      beforeReadId = await assertNoGroupDriftAfterConfirm({ groupId, confirmedBeforeSnap: beforeSnap, targetArgs, chooseAssociation, signal });
      const payload = { groupId, ...(finalName ? { groupName: finalName } : {}), type: groupType, users: remaining };
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'process.saveGroupUser',
        ...targetArgs,
        params: payload,
        beforeReadId,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return {
        ...writeRes,
        workflow: 'workflow.approval_group.remove_members',
        groupId,
        groupType,
        diff: { before: beforeIds, after: afterIds, added: [], removed: actuallyRemoved },
      };
    });
  }

  async function approvalGroupCreate(params, { requestApproval, signal, chooseAssociation }) {
    if (params.groupId !== undefined || params.groupHandle !== undefined) {
      stop('workflow.approval_group.create 仅用于新建审批组；修改已有审批组请改用 workflow.approval_group.add_members 或 remove_members。');
    }
    const groupName = String(params.groupName ?? '').trim();
    if (!groupName) stop('新建审批组必须提供非空 groupName。');
    const groupType = params.type === undefined || params.type === null ? 0 : Number(params.type);
    if (groupType !== 0 && groupType !== 1) {
      stop('新建审批组 type 仅支持 0（个人用户组）或 1（单位审批组）。');
    }
    const { ctx, targetArgs } = await resolveIdentity(params, chooseAssociation);
    const memberInput = params.companyHandles?.length ? params.companyHandles
      : (params.userHandles?.length ? params.userHandles : params.users);
    const users = memberInput?.length
      ? resolveApprovalMembers({
        items: memberInput, groupType, personReadId: params.personReadId, companyReadId: params.companyReadId, target: ctx.target, label: '初始成员',
      })
      : [];
    const unitLabel = groupType === 1 ? '家单位' : '人';
    const summary = `新建${groupType === 1 ? '单位' : '个人'}审批组「${groupName}」（type=${groupType}，初始成员 ${users.length} ${unitLabel}：[${users.map(u => u.userId).join(',') || '空'}]）。`;
    await confirmOrStop({ ctx, summary, requestApproval, signal });
    const writeRes = await http.executeWrite({
      [safeWorkflowWrite]: true,
      op: 'process.saveGroupUser',
      ...targetArgs,
      params: { groupName, type: groupType, users },
      idempotencyKey: params.idempotencyKey,
      reason: params.reason || summary,
      requestApproval,
      signal,
    }, chooseAssociation);
    return {
      ...writeRes,
      workflow: 'workflow.approval_group.create',
      groupName,
      groupType,
      users: users.map(u => u.userId),
    };
  }

  async function assertNoAdminDriftAfterConfirm({ uid, confirmedBeforeList, ctx, targetArgs, chooseAssociation, signal }) {
    const postInfo = await loadAdminListRow({ ctx, targetArgs, uid, adminHandle: null, chooseAssociation, signal });
    const postList = normalizeAdminIdentityList(postInfo.row);
    if (canonicalIdentities(postList) !== canonicalIdentities(confirmedBeforeList)) {
      stop(`确认期间协会后台管理员 userId=${uid} 的权限在后台发生外部变更（原=[${formatIdentityList(confirmedBeforeList) || '无'}] -> 现=[${formatIdentityList(postList) || '无'}]），为防覆盖外部变更已中止提交，请重新发起以基于最新权限确认。`);
    }
    return postInfo.beforeReadId;
  }

  // ==================== 2. Admin & Company Admin Safe Workflows ====================
  async function loadAdminListRow({ ctx, targetArgs, uid, adminHandle, chooseAssociation, signal }) {
    let targetUid = uid;
    let snapRow = null;
    if (adminHandle) {
      const resolved = requireHandle(adminHandle, ctx.target, ['assoc_admin'], '协会管理员');
      targetUid = resolved.object.meta.userId;
      snapRow = resolved.object.meta.rawRow || null;
    }
    // C4, C5: ALWAYS re-fetch live chamber_admin.adminList inside the lock so concurrent web-console branch changes are never lost.
    const live = await http.executeRead({ op: 'chamber_admin.adminList', ...targetArgs, params: {} }, chooseAssociation, undefined, signal);
    const rows = rowsOf(live.data);
    const row = Array.isArray(rows)
      ? rows.find(r => r && typeof r === 'object' && String(Object.hasOwn(r, 'userId') ? (r.userId ?? '') : (r.id ?? '')).trim() === targetUid)
      : null;
    let driftNote = '';
    if (snapRow && row) {
      const snapBranches = new Set(normalizeAdminIdentityList(snapRow).map(it => it.branchId));
      const liveBranches = new Set(normalizeAdminIdentityList(row).map(it => it.branchId));
      const extAdded = [...liveBranches].filter(b => !snapBranches.has(b)).sort();
      const extRemoved = [...snapBranches].filter(b => !liveBranches.has(b)).sort();
      if (extAdded.length || extRemoved.length) {
        const parts = [extAdded.length ? `+外部新增分支[${extAdded.join(',')}]` : '', extRemoved.length ? `-外部移除分支[${extRemoved.join(',')}]` : ''].filter(Boolean);
        driftNote = `（已按锁内最新线上权限合并，检测到查询后外部变更：${parts.join('，')}）`;
      }
    }
    return { beforeReadId: live.readReceiptId, row: row || null, userId: targetUid, driftNote };
  }

  async function adminGrantBranches(params, { requestApproval, signal, chooseAssociation }) {
    const { ctx, targetArgs, scopePrefix, assocTarget } = await resolveIdentity(params, chooseAssociation);
    if (!Array.isArray(params.grants) || !params.grants.length) {
      stop('workflow.admin.grant_branches 必须提供非空 grants 数组（每项含 branchId 与 adminRoleIds）。');
    }
    const parsedGrants = [];
    const seenGrantBranches = new Set();
    for (const g of params.grants) {
      if (!g || typeof g !== 'object') stop('grants 每项必须为 { branchId, adminRoleIds } 对象。');
      const bid = branchIdStr(g.branchId);
      if (seenGrantBranches.has(bid)) stop(`grants 中包含重复分支 branchId=${bid}。`);
      seenGrantBranches.add(bid);
      const roles = [...new Set((Array.isArray(g.adminRoleIds) ? g.adminRoleIds : [g.adminRoleIds])
        .filter(v => v !== undefined && v !== null && String(v).trim() !== '')
        .map(v => posId(v, 'adminRoleId')))].sort();
      if (!roles.length) stop(`分支 ${bid} 缺少有效的 adminRoleIds。`);
      parsedGrants.push({ branchId: bid, adminRoleIds: roles });
    }

    let uid;
    let userName = '';
    let handleRec = null;
    let isAdminHandle = false;
    if (params.userHandle) {
      const resolved = requireHandle(params.userHandle, ctx.target, ['person_user', 'assoc_admin'], '目标人员');
      uid = resolved.object.meta.userId;
      userName = resolved.object.meta.name || resolved.object.meta.username || '';
      handleRec = resolved.receipt;
      isAdminHandle = resolved.object.kind === 'assoc_admin';
    } else {
      uid = posId(params.userId, 'userId');
      if (params.beforeReadId) {
        resolvePersonEntries({ items: [{ userId: uid }], personReadId: params.beforeReadId, target: ctx.target, label: '目标人员' });
      }
    }

    const scopeKey = `${scopePrefix}:chamber_admin.updateAdmin:${uid}`;
    const invalidate = { target: assocTarget, routePath: '/chamber_admin/adminList' };
    return withScopeLock({ readReceiptId: handleRec?.readReceiptId, scopeKey, invalidate }, async () => {
      const existingInfo = await loadAdminListRow({
        ctx, targetArgs, uid,
        adminHandle: isAdminHandle ? params.userHandle : null,
        chooseAssociation, signal,
      });
      const beforeList = normalizeAdminIdentityList(existingInfo.row);
      if (!userName && existingInfo.row) {
        userName = String(existingInfo.row.username ?? existingInfo.row.realName ?? existingInfo.row.name ?? '').trim();
      }
      const preserveExisting = params.preserveExisting !== false;
      const mergedMap = new Map();
      if (preserveExisting) {
        for (const it of beforeList) mergedMap.set(it.branchId, { branchId: it.branchId, adminRoleIds: [...it.adminRoleIds] });
      }
      for (const g of parsedGrants) {
        mergedMap.set(g.branchId, { branchId: g.branchId, adminRoleIds: [...g.adminRoleIds] });
      }
      const afterList = [...mergedMap.values()].sort((a, b) => a.branchId.localeCompare(b.branchId));
      if (beforeList.length > 0 && canonicalIdentities(beforeList) === canonicalIdentities(afterList)) {
        stop(`协会后台管理员 userId=${uid} 当前已具备完全相同的分支与角色配置（${formatIdentityList(beforeList)}），未发生变更。`);
      }
      const diff = formatBranchDiff(beforeList, afterList);
      const summary = `授予/更新协会后台管理员权限：userId=${uid}${userName ? `「${userName}」` : ''}，${diff.text}；生效身份=[${formatIdentityList(afterList)}]${existingInfo.driftNote || ''}。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      const postReadId = await assertNoAdminDriftAfterConfirm({ uid, confirmedBeforeList: beforeList, ctx, targetArgs, chooseAssociation, signal });
      const payload = {
        userId: uid,
        isAdmin: 1,
        identityList: afterList.map(it => ({
          branchId: Number(it.branchId),
          adminRoleIds: it.adminRoleIds.map(r => (Number.isSafeInteger(Number(r)) ? Number(r) : r)),
        })),
      };
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'chamber_admin.updateAdmin',
        ...targetArgs,
        params: payload,
        beforeReadId: postReadId,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return { ...writeRes, workflow: 'workflow.admin.grant_branches', userId: uid, diff, identityList: afterList };
    });
  }

  async function adminRevokeBranches(params, { requestApproval, signal, chooseAssociation }) {
    const { ctx, targetArgs, scopePrefix, assocTarget } = await resolveIdentity(params, chooseAssociation);
    if (!Array.isArray(params.removeBranchIds) || !params.removeBranchIds.length) {
      stop('workflow.admin.revoke_branches 必须提供非空 removeBranchIds 数组。');
    }
    const removeBranches = [...new Set(params.removeBranchIds.map(branchIdStr))];
    const removeSet = new Set(removeBranches);
    const keepBranches = Array.isArray(params.keepBranchIds) ? [...new Set(params.keepBranchIds.map(branchIdStr))] : [];
    for (const kb of keepBranches) {
      if (removeSet.has(kb)) stop(`分支 ${kb} 同时出现在 removeBranchIds 与 keepBranchIds 中，参数冲突。`);
    }

    let uid;
    let handleRec = null;
    if (params.adminHandle) {
      const resolved = requireHandle(params.adminHandle, ctx.target, ['assoc_admin'], '协会管理员');
      uid = resolved.object.meta.userId;
      handleRec = resolved.receipt;
    } else {
      uid = posId(params.userId, 'userId');
    }

    const scopeKey = `${scopePrefix}:chamber_admin.updateAdmin:${uid}`;
    const invalidate = { target: assocTarget, routePath: '/chamber_admin/adminList' };
    return withScopeLock({ readReceiptId: handleRec?.readReceiptId, scopeKey, invalidate }, async () => {
      const existingInfo = await loadAdminListRow({ ctx, targetArgs, uid, adminHandle: params.adminHandle, chooseAssociation, signal });
      if (!existingInfo.row) {
        stop(`目标 userId=${uid} 不在当前协会管理员列表 chamber_admin.adminList 中，禁止执行撤销操作。`);
      }
      const beforeList = normalizeAdminIdentityList(existingInfo.row);
      const beforeSet = new Set(beforeList.map(it => it.branchId));
      const missing = removeBranches.filter(b => !beforeSet.has(b));
      if (missing.length) {
        stop(`管理员 userId=${uid} 当前并不拥有待移除分支 [${missing.join(',')}]（当前分支：[${[...beforeSet].sort().join(',')}]）。`);
      }
      const afterList = beforeList.filter(it => !removeSet.has(it.branchId));
      if (!afterList.length) {
        stop(`移除分支 [${removeBranches.join(',')}] 后将不剩任何管理员分支身份；如确需彻底撤销全部管理员权限，请改用 workflow.admin.revoke_all。`);
      }
      const afterSet = new Set(afterList.map(it => it.branchId));
      const droppedKeep = keepBranches.filter(b => !afterSet.has(b));
      if (droppedKeep.length) {
        stop(`要求保留的分支 [${droppedKeep.join(',')}] 不在变更后身份中，已拦截。`);
      }
      const userName = String(existingInfo.row.username ?? existingInfo.row.realName ?? existingInfo.row.name ?? '').trim();
      const diff = formatBranchDiff(beforeList, afterList);
      const summary = `移除协会后台管理员部分分支身份：userId=${uid}${userName ? `「${userName}」` : ''}，${diff.text}；保留身份=[${formatIdentityList(afterList)}]${existingInfo.driftNote || ''}。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      const postReadId = await assertNoAdminDriftAfterConfirm({ uid, confirmedBeforeList: beforeList, ctx, targetArgs, chooseAssociation, signal });
      const payload = {
        userId: uid,
        isAdmin: 1,
        identityList: afterList.map(it => ({
          branchId: Number(it.branchId),
          adminRoleIds: it.adminRoleIds.map(r => (Number.isSafeInteger(Number(r)) ? Number(r) : r)),
        })),
      };
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'chamber_admin.updateAdmin',
        ...targetArgs,
        params: payload,
        beforeReadId: postReadId,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return { ...writeRes, workflow: 'workflow.admin.revoke_branches', userId: uid, diff, identityList: afterList };
    });
  }

  async function adminRevokeAll(params, { requestApproval, signal, chooseAssociation }) {
    if (params.grants !== undefined || params.identityList !== undefined || params.branchIds !== undefined || params.adminRoleIds !== undefined) {
      stop('workflow.admin.revoke_all 用于彻底撤销全部管理员身份，禁止附带 grants / identityList / branchIds / adminRoleIds；若仅移除部分分支请改用 workflow.admin.revoke_branches。');
    }
    const { ctx, targetArgs, scopePrefix, assocTarget } = await resolveIdentity(params, chooseAssociation);
    let uid;
    let handleRec = null;
    if (params.adminHandle) {
      const resolved = requireHandle(params.adminHandle, ctx.target, ['assoc_admin'], '协会管理员');
      uid = resolved.object.meta.userId;
      handleRec = resolved.receipt;
    } else {
      uid = posId(params.userId, 'userId');
    }

    const scopeKey = `${scopePrefix}:chamber_admin.updateAdmin:${uid}`;
    const invalidate = { target: assocTarget, routePath: '/chamber_admin/adminList' };
    return withScopeLock({ readReceiptId: handleRec?.readReceiptId, scopeKey, invalidate }, async () => {
      const existingInfo = await loadAdminListRow({ ctx, targetArgs, uid, adminHandle: params.adminHandle, chooseAssociation, signal });
      if (!existingInfo.row) {
        stop(`目标 userId=${uid} 不在当前协会管理员列表 chamber_admin.adminList 中，禁止执行彻底撤销（防后端走 addAdmin 反向授权）。`);
      }
      const beforeList = normalizeAdminIdentityList(existingInfo.row);
      const userName = String(existingInfo.row.username ?? existingInfo.row.realName ?? existingInfo.row.name ?? '').trim();
      const diff = formatBranchDiff(beforeList, []);
      const summary = `⚠️ 彻底撤销协会后台管理员全部身份（isAdmin=0）：userId=${uid}${userName ? `「${userName}」` : ''}，${diff.text}${existingInfo.driftNote || ''}。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      const postReadId = await assertNoAdminDriftAfterConfirm({ uid, confirmedBeforeList: beforeList, ctx, targetArgs, chooseAssociation, signal });
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'chamber_admin.updateAdmin',
        ...targetArgs,
        params: { userId: uid, isAdmin: 0 },
        beforeReadId: postReadId,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return { ...writeRes, workflow: 'workflow.admin.revoke_all', userId: uid, diff };
    });
  }

  async function companyAdminTransfer(params, { requestApproval, signal, chooseAssociation }) {
    const { ctx, targetArgs, scopePrefix, assocTarget } = await resolveIdentity(params, chooseAssociation);
    let companyId;
    let companyName = '';
    let currentAdminUserId = null;
    let compReadId = null;
    if (params.companyHandle) {
      const resolved = requireHandle(params.companyHandle, ctx.target, ['company'], '单位');
      companyId = resolved.object.meta.companyId;
      companyName = resolved.object.meta.companyName || '';
      currentAdminUserId = resolved.object.meta.currentAdminUserId || null;
      compReadId = resolved.receipt.readReceiptId;
    } else {
      companyId = posId(params.companyId, 'companyId');
      const rec = ledger.getVerifiedReadReceipt(params.beforeReadId, ctx.target);
      const compOp = catalog.lookup({ op: 'user.manage.getCompanyList' });
      if (!rec || rec.routePath !== compOp?.path || rec.method !== compOp?.method) {
        stop('请提供 companyHandle 或同身份 user.manage.getCompanyList 查询回执 beforeReadId。');
      }
      const compRow = rowsOf(rec.data).find(r => String(Object.hasOwn(r || {}, 'companyId') ? (r.companyId ?? '') : (r?.id ?? '')).trim() === companyId);
      if (!compRow) stop(`目标单位 companyId=${companyId} 不在 user.manage.getCompanyList 回执中。`);
      companyName = String(compRow.companyName ?? compRow.name ?? '').trim();
      currentAdminUserId = compRow.adminUserId != null ? String(compRow.adminUserId) : (compRow.userId != null ? String(compRow.userId) : null);
      compReadId = rec.readReceiptId;
    }

    let newUserId;
    let newUserName = '';
    if (params.newAdminHandle) {
      const resolved = requireHandle(params.newAdminHandle, ctx.target, ['person_user', 'assoc_admin'], '接任单位管理员');
      newUserId = resolved.object.meta.userId;
      newUserName = resolved.object.meta.name || resolved.object.meta.username || '';
    } else {
      if (!params.personReadId) stop('更换单位管理员须提供 person_user 句柄 newAdminHandle，或同时提供 userId 与人员查询回执 personReadId。');
      const [person] = resolvePersonEntries({ items: [{ userId: params.userId }], personReadId: params.personReadId, target: ctx.target, label: '接任单位管理员' });
      newUserId = person.userId;
      newUserName = person.name || '';
    }

    if (currentAdminUserId && String(currentAdminUserId) === String(newUserId)) {
      stop(`人员 userId=${newUserId}${newUserName ? `「${newUserName}」` : ''} 已是单位 ${companyId}${companyName ? `「${companyName}」` : ''} 的当前管理员，未发生变更。`);
    }

    const scopeKey = `${scopePrefix}:user.manage.changeCompanyAdmin:${companyId}`;
    const invalidate = { target: assocTarget, routePath: '/user/manage/getCompanyList' };
    return withScopeLock({ readReceiptId: compReadId, scopeKey, invalidate }, async () => {
      const summary = `更换单位/企业管理员（不影响协会后台管理员权限）：单位 ${companyId}${companyName ? `「${companyName}」` : ''}，${currentAdminUserId ? `原管理员 userId=${currentAdminUserId} -> ` : ''}接任人 userId=${newUserId}${newUserName ? `「${newUserName}」` : ''}。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'user.manage.changeCompanyAdmin',
        ...targetArgs,
        params: { companyId, userId: newUserId },
        beforeReadId: compReadId,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return {
        ...writeRes,
        workflow: 'workflow.company_admin.transfer',
        companyId,
        userId: newUserId,
        previousAdminUserId: currentAdminUserId,
      };
    });
  }

  // ==================== 3. Field Deletion Safe Workflows ====================
  async function loadFormConfig({ ctx, targetArgs, configReadId, chooseAssociation, signal }) {
    if (configReadId) {
      const rec = ledger.getVerifiedReadReceipt(configReadId, ctx.target);
      const op = catalog.lookup({ op: 'chamberConfig.formConfig' });
      if (rec && rec.routePath === op?.path && rec.method === op?.method && rec.data && Object.keys(rec.data).length) {
        return { config: rec.data, configReadId: rec.readReceiptId };
      }
    }
    const live = await http.executeRead({ op: 'chamberConfig.formConfig', ...targetArgs, params: {} }, chooseAssociation, undefined, signal);
    if (!live.data || !Object.keys(live.data).length) stop('未取得协会表单配置 chamberConfig.formConfig。');
    return { config: live.data, configReadId: live.readReceiptId };
  }

  function scanPageFields(pages, formId) {
    const allFields = pages.flatMap(page => (Array.isArray(page?.pageFieldAnswers) ? page.pageFieldAnswers : [])
      .flatMap(group => (Array.isArray(group?.fields) ? group.fields : [])));
    const jumpTargets = new Set();
    for (const row of allFields) {
      if (!Array.isArray(row?.option)) continue;
      for (const opt of row.option) {
        for (const tid of String(opt?.j ?? '').split(',')) {
          const clean = tid.trim();
          if (clean) jumpTargets.add(clean);
        }
      }
    }
    const flattened = [];
    for (const page of pages) {
      const pagePid = page?.pageId ?? page?.id ?? '';
      for (const group of Array.isArray(page?.pageFieldAnswers) ? page.pageFieldAnswers : []) {
        for (const row of Array.isArray(group?.fields) ? group.fields : []) {
          if (!row || typeof row !== 'object') continue;
          if (String(row.formId ?? formId) !== String(formId)) continue;
          flattened.push({ row, pageId: String(row.pageId ?? pagePid ?? '') });
        }
      }
    }
    return { flattened, jumpTargets };
  }

  async function fieldRemoveFromBusinessForm(params, { requestApproval, signal, chooseAssociation }) {
    const { ctx, targetArgs, scopePrefix, assocTarget } = await resolveIdentity(params, chooseAssociation);
    const { config } = await loadFormConfig({ ctx, targetArgs, configReadId: params.configReadId, chooseAssociation, signal });

    let formId = '';
    let formLabel = '';
    if (params.formHandle) {
      const resolved = requireHandle(params.formHandle, ctx.target, ['fixed_form', 'dynamic_form'], '业务表单');
      formId = resolved.object.meta.formId;
      formLabel = resolved.object.label || formId;
    }

    let fieldHandleObj = null;
    let fieldHandleRec = null;
    if (params.fieldHandle) {
      const resolved = requireHandle(params.fieldHandle, ctx.target, ['business_form_field', 'form_field'], '业务表单字段');
      fieldHandleObj = resolved.object;
      fieldHandleRec = resolved.receipt;
      if (formId && formId !== fieldHandleObj.meta.formId) {
        stop(`业务表单句柄 formId=${formId} 与字段句柄所属表单 formId=${fieldHandleObj.meta.formId} 不一致。`);
      }
      if (params.formId !== undefined && params.formId !== null && String(params.formId).trim() !== '' && posId(params.formId, 'formId') !== fieldHandleObj.meta.formId) {
        stop(`fieldHandle 所属表单 formId=${fieldHandleObj.meta.formId} 与 params.formId=${params.formId} 冲突，已拦截。`);
      }
      // C4: reject ANY conflicting fieldId / pageId / fieldName supplied alongside fieldHandle so a "手机号" handle can never delete "邮箱".
      if (params.fieldId !== undefined && params.fieldId !== null && String(params.fieldId).trim() !== '' && posId(params.fieldId, 'fieldId') !== fieldHandleObj.meta.fieldId) {
        stop(`fieldHandle 指向字段 id=${fieldHandleObj.meta.fieldId}，与 params.fieldId=${params.fieldId} 冲突，已拦截。`);
      }
      if (params.pageId !== undefined && params.pageId !== null && String(params.pageId).trim() !== '' && fieldHandleObj.meta.pageId && posId(params.pageId, 'pageId') !== fieldHandleObj.meta.pageId) {
        stop(`fieldHandle 指向第 ${fieldHandleObj.meta.pageId} 页，与 params.pageId=${params.pageId} 冲突，已拦截。`);
      }
      const handleFieldName = String(fieldHandleObj.meta.fieldName ?? '').trim();
      const paramFieldName = params.fieldName !== undefined && params.fieldName !== null ? String(params.fieldName).trim() : '';
      if (paramFieldName && handleFieldName && paramFieldName !== handleFieldName) {
        stop(`fieldHandle 指向字段「${handleFieldName}」，与 params.fieldName「${paramFieldName}」冲突，已拦截。`);
      }
      formId = fieldHandleObj.meta.formId;
    }

    if (!formId) formId = posId(params.formId, '业务表单 formId');

    // C4: hard physical boundary — business-form removal can NEVER target a source field pool formId.
    const matchedPool = POOL_KEYS.find(k => String(config[k] ?? '') === formId);
    if (matchedPool) {
      stop(`workflow.field.remove_from_business_form 仅允许操作业务表单，严禁传入源字段池 ${matchedPool}（formId=${formId}）；若确需全局级联删除源字段池请改用 workflow.field.delete_from_source_pool。`);
    }

    const fixedKey = FIXED_FORM_KEYS.find(k => String(config[k] ?? '') === formId) || null;
    if (!fixedKey && !params.formHandle) {
      if (!params.formSourceReadId) {
        stop(`目标表单 formId=${formId} 不属于 5 个固定配置表单，删除动态业务表单字段须提供 dynamic_form 句柄 formHandle 或来源查询回执 formSourceReadId 核实归属。`);
      }
      const srcRec = ledger.getVerifiedReadReceipt(params.formSourceReadId, ctx.target);
      if (!srcRec || !extractFormIds(srcRec.data).has(formId)) {
        stop(`formSourceReadId 回执中不包含待操作的业务表单 formId=${formId}。`);
      }
    }
    if (!formLabel) formLabel = fixedKey ? `${fixedKey}(${formId})` : `业务表单(${formId})`;

    const mode = params.mode || (!fieldHandleObj && params.fieldId === undefined && params.fieldName ? 'by_name' : 'by_id');
    const scopeKey = `${scopePrefix}:form.delete:${formId}`;
    const invalidate = { target: assocTarget, routePath: '/form/pageWithAnswer' };
    return withScopeLock({ readReceiptId: fieldHandleRec?.readReceiptId, scopeKey, invalidate }, async () => {
      let pages;
      let pageReadId;
      if (fieldHandleRec && Array.isArray(fieldHandleRec.data)) {
        pages = fieldHandleRec.data;
        pageReadId = fieldHandleRec.readReceiptId;
      } else {
        const live = await http.executeRead({ op: 'form.pageWithAnswer', ...targetArgs, params: { formId } }, chooseAssociation, undefined, signal);
        if (!Array.isArray(live.data)) stop(`未取得业务表单 ${formId} 的字段结构。`);
        pages = live.data;
        pageReadId = live.readReceiptId;
      }
      const { flattened, jumpTargets } = scanPageFields(pages, formId);

      const verifyProvenance = async row => {
        if (!params.poolProvenanceHandle && !params.poolKey) return '';
        const refId = row.refId != null && String(row.refId).trim() !== '' && String(row.refId).trim() !== '0' ? String(row.refId).trim() : '';
        if (!refId) stop('指定了来源字段池校验，但目标业务表单字段缺少有效 refId。');
        if (params.poolProvenanceHandle) {
          const resolved = requireHandle(params.poolProvenanceHandle, ctx.target, ['pool_field', 'source_pool'], '来源字段池');
          if (resolved.object.kind === 'pool_field' && resolved.object.meta.fieldId !== refId) {
            stop(`目标业务表单字段 refId=${refId} 与指定源池字段句柄（id=${resolved.object.meta.fieldId}）不匹配。`);
          }
          if (resolved.object.kind === 'source_pool') {
            const poolLive = await http.executeRead({ op: 'form.pageWithAnswer', ...targetArgs, params: { formId: resolved.object.meta.formId } }, chooseAssociation, undefined, signal);
            const poolFields = scanPageFields(Array.isArray(poolLive.data) ? poolLive.data : [], resolved.object.meta.formId).flattened;
            if (!poolFields.some(f => String(f.row.id) === refId)) {
              stop(`目标字段 refId=${refId} 不属于来源字段池 ${resolved.object.meta.poolKey}。`);
            }
            return `，来源 ${resolved.object.meta.poolKey} refId=${refId}`;
          }
          return `，来源 ${resolved.object.meta.poolKey} refId=${refId}`;
        }
        const expectedPoolFormId = String(config[params.poolKey] ?? '');
        if (!expectedPoolFormId) stop(`配置回执中缺少来源字段池 ${params.poolKey}。`);
        const poolLive = await http.executeRead({ op: 'form.pageWithAnswer', ...targetArgs, params: { formId: expectedPoolFormId } }, chooseAssociation, undefined, signal);
        const poolFields = scanPageFields(Array.isArray(poolLive.data) ? poolLive.data : [], expectedPoolFormId).flattened;
        if (!poolFields.some(f => String(f.row.id) === refId)) {
          stop(`目标字段 refId=${refId} 不属于来源字段池 ${params.poolKey}。`);
        }
        return `，来源 ${params.poolKey} refId=${refId}`;
      };

      if (mode === 'by_name') {
        const targetPageId = posId(params.pageId ?? fieldHandleObj?.meta.pageId, 'pageId');
        const targetFieldName = String(params.fieldName ?? fieldHandleObj?.meta.fieldName ?? '').trim();
        if (!targetFieldName) stop('按字段名取消勾选必须提供非空 fieldName 与 pageId。');
        const matched = flattened.filter(({ row, pageId }) => {
          if (row.fixed) return false;
          if (pageId && pageId !== targetPageId) return false;
          return String(row.fieldName ?? '').trim() === targetFieldName || String(row.name ?? '').trim() === targetFieldName;
        });
        if (!matched.length) stop(`在业务表单 ${formId} 第 ${targetPageId} 页未找到可移除的字段「${targetFieldName}」。`);
        let provNote = '';
        for (const { row } of matched) {
          if (jumpTargets.has(String(row.id))) stop(`字段「${targetFieldName}」(id=${row.id}) 被选项关联跳转引用，不能删除。`);
          provNote = (await verifyProvenance(row)) || provNote;
        }
        const summary = `仅从业务表单 ${formLabel} 第 ${targetPageId} 页按字段名「${targetFieldName}」取消勾选 ${matched.length} 行（绝不删除源字段池${provNote}）。`;
        await confirmOrStop({ ctx, summary, requestApproval, signal });
        const writeRes = await http.executeWrite({
          [safeWorkflowWrite]: true,
          op: 'form.deleteByFieldName',
          ...targetArgs,
          params: { formId, pageId: targetPageId, fieldName: targetFieldName },
          beforeReadId: pageReadId,
          idempotencyKey: params.idempotencyKey,
          reason: params.reason || summary,
          requestApproval,
          signal,
        }, chooseAssociation);
        return { ...writeRes, workflow: 'workflow.field.remove_from_business_form', mode: 'by_name', formId, pageId: targetPageId, fieldName: targetFieldName, sourcePoolTouched: false };
      }

      const targetFieldId = fieldHandleObj ? fieldHandleObj.meta.fieldId : posId(params.fieldId, '字段 fieldId');
      const matched = flattened.find(({ row }) => !row.fixed && String(row.id) === targetFieldId);
      if (!matched) stop(`业务表单 ${formId} 中不存在可删除的非固定字段 id=${targetFieldId}。`);
      if (jumpTargets.has(targetFieldId)) stop(`字段 id=${targetFieldId} 被选项关联跳转引用，不能删除。`);
      const provNote = await verifyProvenance(matched.row);
      const fLabel = String(matched.row.fieldName ?? matched.row.name ?? '').trim();
      const summary = `仅从业务表单 ${formLabel} 移除字段 id=${targetFieldId}${fLabel ? `「${fLabel}」` : ''}（绝不删除源字段池${provNote}）。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'form.delete',
        ...targetArgs,
        params: { id: targetFieldId },
        beforeReadId: pageReadId,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return { ...writeRes, workflow: 'workflow.field.remove_from_business_form', mode: 'by_id', formId, fieldId: targetFieldId, sourcePoolTouched: false };
    });
  }

  async function fieldRemoveApplyField(params, { requestApproval, signal, chooseAssociation }) {
    const applyType = String(params.applyType || '').trim();
    if (applyType !== 'expert' && applyType !== 'offer') {
      stop('workflow.field.remove_apply_field 必须显式指定 applyType："expert"（专家申请）或 "offer"（任职申请）。');
    }
    const { ctx, targetArgs, scopePrefix, assocTarget } = await resolveIdentity(params, chooseAssociation);
    const expectedKind = applyType === 'expert' ? 'expert_apply_field' : 'offer_apply_field';
    const sourceOp = applyType === 'expert' ? 'expertApply.getExpertApplyFields' : 'memberOffer.getApplyFields';
    const typeLabel = applyType === 'expert' ? '专家申请' : '任职申请';

    let targetId;
    let handleRec = null;
    let fieldLabel = '';
    if (params.fieldHandle) {
      const resolved = requireHandle(params.fieldHandle, ctx.target, [expectedKind], `${typeLabel}字段`);
      targetId = resolved.object.meta.fieldId;
      if (params.fieldId !== undefined && params.fieldId !== null && String(params.fieldId).trim() !== '' && posId(params.fieldId, 'fieldId') !== targetId) {
        stop(`fieldHandle 指向字段 id=${targetId}，与 params.fieldId=${params.fieldId} 冲突，已拦截。`);
      }
      fieldLabel = resolved.object.meta.fieldName || resolved.object.meta.name || '';
      handleRec = resolved.receipt;
    } else {
      targetId = posId(params.fieldId, '申请字段 fieldId');
    }

    const scopeKey = `${scopePrefix}:form.deleteApplyField:${targetId}`;
    const invalidate = { target: assocTarget, routePath: catalog.lookup({ op: sourceOp })?.path };
    return withScopeLock({ readReceiptId: handleRec?.readReceiptId, scopeKey, invalidate }, async () => {
      let beforeReadId = handleRec?.readReceiptId;
      if (!handleRec) {
        const live = await http.executeRead({ op: sourceOp, ...targetArgs, params: params.sourceParams || {} }, chooseAssociation, undefined, signal);
        if (!Array.isArray(live.data)) stop(`未从 ${sourceOp} 取得${typeLabel}字段结构。`);
        const fields = live.data.flatMap(p => (Array.isArray(p?.pageFieldAnswers) ? p.pageFieldAnswers : [])
          .flatMap(g => (Array.isArray(g?.fields) ? g.fields : []))).filter(f => f && typeof f === 'object' && !f.fixed);
        const matched = fields.find(f => String(f.id ?? '') === targetId);
        if (!matched) stop(`编号 ${targetId} 不是 ${sourceOp} 中可删除的非固定${typeLabel}字段 ID（不可传页面 ID 或表单 ID）。`);
        fieldLabel = String(matched.fieldName ?? matched.name ?? '').trim();
        beforeReadId = live.readReceiptId;
      }
      const summary = `移除${typeLabel}字段配置 id=${targetId}${fieldLabel ? `「${fieldLabel}」` : ''}（不删除源字段池）。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'form.deleteApplyField',
        ...targetArgs,
        params: { id: targetId },
        beforeReadId,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return { ...writeRes, workflow: 'workflow.field.remove_apply_field', applyType, fieldId: targetId };
    });
  }

  async function fieldDeleteFromSourcePool(params, { requestApproval, signal, chooseAssociation }) {
    const poolKey = String(params.poolKey || '').trim();
    if (!POOL_KEYS.includes(poolKey)) {
      stop(`workflow.field.delete_from_source_pool 必须显式指定合法 poolKey（${POOL_KEYS.join(' / ')}）。`);
    }
    if (params.confirmGlobalCascade !== true) {
      stop('删除源字段池字段会联带逻辑删除全协会所有直接引用该字段的业务表单字段；如确需全局级联删除请显式传 confirmGlobalCascade: true，若仅删除单个业务表单字段请改用 workflow.field.remove_from_business_form。');
    }
    const { ctx, targetArgs, scopePrefix, assocTarget } = await resolveIdentity(params, chooseAssociation);
    const { config } = await loadFormConfig({ ctx, targetArgs, configReadId: params.configReadId, chooseAssociation, signal });
    const poolFormId = posId(config[poolKey], `源字段池 ${poolKey} formId`);

    let targetFieldId;
    let handleRec = null;
    if (params.fieldHandle) {
      const resolved = requireHandle(params.fieldHandle, ctx.target, ['pool_field', 'form_field'], '源字段池字段');
      if (resolved.object.meta.formId !== poolFormId) {
        stop(`字段句柄所属表单 formId=${resolved.object.meta.formId} 不是源字段池 ${poolKey}（formId=${poolFormId}）。`);
      }
      targetFieldId = resolved.object.meta.fieldId;
      if (params.fieldId !== undefined && params.fieldId !== null && String(params.fieldId).trim() !== '' && posId(params.fieldId, 'fieldId') !== targetFieldId) {
        stop(`fieldHandle 指向源池字段 id=${targetFieldId}，与 params.fieldId=${params.fieldId} 冲突，已拦截。`);
      }
      handleRec = resolved.receipt;
    } else {
      targetFieldId = posId(params.fieldId, '源池字段 fieldId');
    }

    const scopeKey = `${scopePrefix}:form.delete:${poolFormId}`;
    const invalidate = { target: assocTarget, routePath: '/form/pageWithAnswer' };
    return withScopeLock({ readReceiptId: handleRec?.readReceiptId, scopeKey, invalidate }, async () => {
      let pages;
      let pageReadId;
      if (handleRec && Array.isArray(handleRec.data)) {
        pages = handleRec.data;
        pageReadId = handleRec.readReceiptId;
      } else {
        const live = await http.executeRead({ op: 'form.pageWithAnswer', ...targetArgs, params: { formId: poolFormId } }, chooseAssociation, undefined, signal);
        if (!Array.isArray(live.data)) stop(`未取得源字段池 ${poolKey} 的字段结构。`);
        pages = live.data;
        pageReadId = live.readReceiptId;
      }
      const { flattened, jumpTargets } = scanPageFields(pages, poolFormId);
      const matched = flattened.find(({ row }) => !row.fixed && String(row.id) === targetFieldId);
      if (!matched) stop(`源字段池 ${poolKey}(formId=${poolFormId}) 中不存在可删除的非固定字段 id=${targetFieldId}。`);
      if (jumpTargets.has(targetFieldId)) stop(`源池字段 id=${targetFieldId} 被选项关联跳转引用，不能删除。`);

      // C4: best-effort blast-radius scan over configured fixed forms so human approval shows concrete impacted forms.
      const impactedFixedForms = [];
      for (const fk of FIXED_FORM_KEYS) {
        const fid = String(config[fk] ?? '').trim();
        if (!/^[1-9]\d*$/.test(fid)) continue;
        try {
          const r = await http.executeRead({ op: 'form.pageWithAnswer', ...targetArgs, params: { formId: fid } }, chooseAssociation, undefined, signal);
          if (Array.isArray(r.data)) {
            const { flattened: fRows } = scanPageFields(r.data, fid);
            if (fRows.some(({ row }) => String(row.refId ?? '') === targetFieldId)) impactedFixedForms.push(`${fk}(${fid})`);
          }
        } catch {}
      }
      const fLabel = String(matched.row.fieldName ?? matched.row.name ?? '').trim();
      const impactText = impactedFixedForms.length
        ? `已检出受影响固定业务表单：${impactedFixedForms.join('、')}，另包含所有引用该字段的动态业务表单`
        : '将联带逻辑删除全协会所有直接引用该字段的固定及动态业务表单字段';
      const summary = `⚠️ 全局级联删除源字段池 ${poolKey}(formId=${poolFormId}) 字段 id=${targetFieldId}${fLabel ? `「${fLabel}」` : ''}（${impactText}）。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'form.delete',
        ...targetArgs,
        params: { id: targetFieldId },
        beforeReadId: pageReadId,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return {
        ...writeRes,
        workflow: 'workflow.field.delete_from_source_pool',
        poolKey,
        poolFormId,
        fieldId: targetFieldId,
        impactedFixedForms,
      };
    });
  }

  // ==================== 4. Carousel Safe Workflows ====================
  async function carouselPublish(params, { requestApproval, signal, chooseAssociation }) {
    const channel = String(params.channel || '').trim();
    const meta = SLIDE_CHANNEL_META[channel];
    if (!meta) {
      stop('workflow.carousel.publish 必须显式指定 channel：miniapp_home / miniapp_activity / web_home / web_view_carousel。');
    }
    const { ctx, targetArgs } = await resolveIdentity(params, chooseAssociation);

    if (channel === 'web_view_carousel') {
      const articleId = posId(params.articleId ?? params.slideData?.articleId, 'articleId');
      const payload = { ...(params.slideData && typeof params.slideData === 'object' ? params.slideData : {}), articleId };
      const summary = `同步文章 articleId=${articleId} 到${meta.label}（不会修改小程序首页轮播）。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'infoApp.web.addArticleToViewCarousel',
        ...targetArgs,
        params: payload,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return { ...writeRes, workflow: 'workflow.carousel.publish', channel, articleId };
    }

    const slideData = params.slideData && typeof params.slideData === 'object' ? { ...params.slideData } : {};
    if (params.articleId !== undefined) slideData.articleId = params.articleId;
    if (channel === 'miniapp_home') {
      slideData.articleId = posId(slideData.articleId, '小程序首页轮播 articleId');
    }
    slideData.slideType = Number(meta.slideType);
    if (slideData.shId === undefined) slideData.shId = ctx.target.shId;
    const summary = `投放至${meta.label}（slideType=${meta.slideType}${slideData.articleId ? `，articleId=${slideData.articleId}` : ''}）。`;
    await confirmOrStop({ ctx, summary, requestApproval, signal });
    const writeRes = await http.executeWrite({
      [safeWorkflowWrite]: true,
      op: 'infoApp.homeSlide.add',
      ...targetArgs,
      params: slideData,
      idempotencyKey: params.idempotencyKey,
      reason: params.reason || summary,
      requestApproval,
      signal,
    }, chooseAssociation);
    return { ...writeRes, workflow: 'workflow.carousel.publish', channel, slideType: Number(meta.slideType) };
  }

  async function resolveSlideForChannel({ ctx, targetArgs, channel, slideHandle, slideId, beforeReadId, chooseAssociation, signal }) {
    const meta = SLIDE_CHANNEL_META[channel];
    if (!meta || !meta.handleKind) {
      stop('请指定有效的普通轮播渠道 channel：miniapp_home / miniapp_activity / web_home（官网视图轮播请走 workflow.site.*）。');
    }
    if (slideHandle) {
      const resolved = requireHandle(slideHandle, ctx.target, [meta.handleKind], meta.label);
      return {
        meta,
        sid: resolved.object.meta.id,
        publishStatus: resolved.object.meta.publishStatus,
        title: resolved.object.meta.title || '',
        beforeReadId: resolved.receipt.readReceiptId,
      };
    }
    const sid = posId(slideId, '轮播图 slideId');
    let rec = beforeReadId ? ledger.getVerifiedReadReceipt(beforeReadId, ctx.target) : null;
    const listOp = catalog.lookup({ op: 'infoApp.homeSlide.list' });
    const detailOp = catalog.lookup({ op: 'infoApp.homeSlide.detail' });
    if (!rec || (rec.routePath !== listOp?.path && rec.routePath !== detailOp?.path)) {
      const live = await http.executeRead({
        op: 'infoApp.homeSlide.list',
        ...targetArgs,
        params: { shId: ctx.target.shId, slideType: Number(meta.slideType) },
      }, chooseAssociation, undefined, signal);
      rec = ledger.getVerifiedReadReceipt(live.readReceiptId, ctx.target);
    }
    const rows = Array.isArray(rec?.data)
      ? rec.data
      : (rec?.data && !Array.isArray(rec.data.list) && !Array.isArray(rec.data.rows) && rec.data.id != null ? [rec.data] : rowsOf(rec?.data));
    const row = Array.isArray(rows) ? rows.find(r => String(r?.id ?? '') === sid) : null;
    if (!row) stop(`在${meta.label}中未找到轮播图 id=${sid}，请核对渠道与编号。`);
    const actualSt = String(row.slideType ?? rec?.params?.slideType ?? '').trim();
    if (actualSt && actualSt !== meta.slideType) {
      stop(`轮播图 id=${sid} 属于 slideType=${actualSt}，与指定渠道 ${channel}（slideType=${meta.slideType}）不匹配。`);
    }
    return {
      meta,
      sid,
      publishStatus: row.publishStatus !== undefined && row.publishStatus !== null ? String(row.publishStatus).trim() : null,
      title: String(row.slideTitle ?? row.title ?? '').trim(),
      beforeReadId: rec.readReceiptId,
    };
  }

  async function carouselSetStatus(params, { requestApproval, signal, chooseAssociation }) {
    const targetStatus = String(params.targetStatus || '').trim();
    if (targetStatus !== 'offline' && targetStatus !== 'online') {
      stop('workflow.carousel.set_status 必须显式指定 targetStatus："offline"（下线/撤下）或 "online"（上线）。');
    }
    const desired = targetStatus === 'online' ? '1' : '0';
    const { ctx, targetArgs, scopePrefix, assocTarget } = await resolveIdentity(params, chooseAssociation);
    const resolved = await resolveSlideForChannel({
      ctx, targetArgs, channel: String(params.channel || '').trim(),
      slideHandle: params.slideHandle, slideId: params.slideId, beforeReadId: params.beforeReadId,
      chooseAssociation, signal,
    });
    // C4: zero-regex state-aware no-op guard prevents inverted online/offline toggles.
    if (resolved.publishStatus !== null && resolved.publishStatus === desired) {
      stop(`${resolved.meta.label} #${resolved.sid}${resolved.title ? `「${resolved.title}」` : ''} 当前状态已是「${desired === '1' ? '已上线' : '已下线'}」，无需重复设置；若需切换请传 targetStatus="${desired === '1' ? 'offline' : 'online'}"。`);
    }
    const scopeKey = `${scopePrefix}:homeSlide:${resolved.sid}`;
    const invalidate = { target: assocTarget, routePath: '/infoApp/homeSlide/list' };
    return withScopeLock({ readReceiptId: resolved.beforeReadId, scopeKey, invalidate }, async () => {
      const curLabel = resolved.publishStatus === '1' ? '已上线(1)' : (resolved.publishStatus === '0' ? '已下线(0)' : '未知');
      const nextLabel = desired === '1' ? '已上线(1)' : '已下线(0)';
      const summary = `调整${resolved.meta.label}状态：#${resolved.sid}${resolved.title ? `「${resolved.title}」` : ''}，当前状态=${curLabel} -> 变更为=${nextLabel}。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'infoApp.homeSlide.online',
        ...targetArgs,
        params: { id: resolved.sid, publishStatus: Number(desired) },
        beforeReadId: resolved.beforeReadId,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return {
        ...writeRes,
        workflow: 'workflow.carousel.set_status',
        channel: params.channel,
        slideId: resolved.sid,
        beforeStatus: resolved.publishStatus,
        afterStatus: desired,
      };
    });
  }

  async function carouselDelete(params, { requestApproval, signal, chooseAssociation }) {
    const { ctx, targetArgs, scopePrefix, assocTarget } = await resolveIdentity(params, chooseAssociation);
    const resolved = await resolveSlideForChannel({
      ctx, targetArgs, channel: String(params.channel || '').trim(),
      slideHandle: params.slideHandle, slideId: params.slideId, beforeReadId: params.beforeReadId,
      chooseAssociation, signal,
    });
    const scopeKey = `${scopePrefix}:homeSlide:${resolved.sid}`;
    const invalidate = { target: assocTarget, routePath: '/infoApp/homeSlide/list' };
    return withScopeLock({ readReceiptId: resolved.beforeReadId, scopeKey, invalidate }, async () => {
      const summary = `⚠️ 永久删除${resolved.meta.label} #${resolved.sid}${resolved.title ? `「${resolved.title}」` : ''}（若仅需暂时撤下请改用 workflow.carousel.set_status）。`;
      await confirmOrStop({ ctx, summary, requestApproval, signal });
      const writeRes = await http.executeWrite({
        [safeWorkflowWrite]: true,
        op: 'infoApp.homeSlide._id_.delete',
        path: `/infoApp/homeSlide/${resolved.sid}/delete`,
        ...targetArgs,
        params: {},
        beforeReadId: resolved.beforeReadId,
        idempotencyKey: params.idempotencyKey,
        reason: params.reason || summary,
        requestApproval,
        signal,
      }, chooseAssociation);
      return { ...writeRes, workflow: 'workflow.carousel.delete', channel: params.channel, slideId: resolved.sid };
    });
  }

  // ==================== 5. Single-Purpose Offline Payment Audit Workflows ====================
  async function runOfflinePayAction({ workflowName, fixedStatus, label, requireConfirm = false }, params, { requestApproval, signal, chooseAssociation }) {
    if (params.payStatus !== undefined && params.payStatus !== null && String(params.payStatus).trim() !== String(fixedStatus)) {
      stop(`${workflowName} 固定绑定 payStatus=${fixedStatus}（${label}），禁止传入冲突的 payStatus=${params.payStatus}。`);
    }
    const notifyId = posId(params.notifyId, '支付记录 notifyId');
    const { ctx, targetArgs } = await resolveIdentity(params, chooseAssociation);
    const useRejectNotify = workflowName === 'workflow.offline_pay.reject_for_edit' && params.notifyPayer === true;
    const summary = `线下支付单义审核（${label}）：notifyId=${notifyId}，payStatus=${fixedStatus}${useRejectNotify ? '（将通知付款人）' : ''}。`;
    if (requireConfirm || useRejectNotify) {
      await confirmOrStop({ ctx, summary, requestApproval, signal });
    }
    const payload = useRejectNotify
      ? {
        notifyId,
        ...(params.tips !== undefined ? { tips: params.tips } : {}),
        ...(params.note !== undefined ? { note: params.note } : {}),
      }
      : {
        notifyId,
        payStatus: fixedStatus,
        ...(params.payTicket !== undefined ? { payTicket: params.payTicket } : {}),
        ...(params.note !== undefined ? { note: params.note } : {}),
        ...(params.tips !== undefined ? { tips: params.tips } : {}),
        ...(params.totalFee !== undefined ? { totalFee: params.totalFee } : {}),
      };
    const writeRes = await http.executeWrite({
      [safeWorkflowWrite]: true,
      op: useRejectNotify ? 'pay_notify.reject' : 'pay_notify.updateOfflinePay',
      ...targetArgs,
      params: payload,
      idempotencyKey: params.idempotencyKey,
      reason: params.reason || summary,
      requestApproval,
      signal,
    }, chooseAssociation);
    return { ...writeRes, workflow: workflowName, notifyId, payStatus: fixedStatus };
  }

  const offlinePayConfirm = (params, extra) => runOfflinePayAction(
    { workflowName: 'workflow.offline_pay.confirm', fixedStatus: 1, label: '确认到账', requireConfirm: false }, params, extra,
  );
  const offlinePayRejectForEdit = (params, extra) => runOfflinePayAction(
    { workflowName: 'workflow.offline_pay.reject_for_edit', fixedStatus: -4, label: '驳回修改', requireConfirm: false }, params, extra,
  );
  const offlinePayTerminate = (params, extra) => runOfflinePayAction(
    { workflowName: 'workflow.offline_pay.terminate', fixedStatus: -3, label: '终止订单', requireConfirm: false }, params, extra,
  );

  const HANDLERS = {
    'workflow.approval_group.add_members': approvalGroupAddMembers,
    'approval_group.add_members': approvalGroupAddMembers,
    'workflow.approval_group.remove_members': approvalGroupRemoveMembers,
    'approval_group.remove_members': approvalGroupRemoveMembers,
    'workflow.approval_group.create': approvalGroupCreate,
    'approval_group.create': approvalGroupCreate,
    'workflow.admin.grant_branches': adminGrantBranches,
    'admin.grant_branches': adminGrantBranches,
    'workflow.admin.revoke_branches': adminRevokeBranches,
    'admin.revoke_branches': adminRevokeBranches,
    'workflow.admin.revoke_all': adminRevokeAll,
    'admin.revoke_all': adminRevokeAll,
    'workflow.company_admin.transfer': companyAdminTransfer,
    'company_admin.transfer': companyAdminTransfer,
    'workflow.field.remove_from_business_form': fieldRemoveFromBusinessForm,
    'field.remove_from_business_form': fieldRemoveFromBusinessForm,
    'workflow.field.remove_apply_field': fieldRemoveApplyField,
    'field.remove_apply_field': fieldRemoveApplyField,
    'workflow.field.delete_from_source_pool': fieldDeleteFromSourcePool,
    'field.delete_from_source_pool': fieldDeleteFromSourcePool,
    'workflow.carousel.publish': carouselPublish,
    'carousel.publish': carouselPublish,
    'workflow.carousel.set_status': carouselSetStatus,
    'carousel.set_status': carouselSetStatus,
    'workflow.carousel.delete': carouselDelete,
    'carousel.delete': carouselDelete,
    'workflow.offline_pay.confirm': offlinePayConfirm,
    'offline_pay.confirm': offlinePayConfirm,
    'workflow.offline_pay.reject_for_edit': offlinePayRejectForEdit,
    'offline_pay.reject_for_edit': offlinePayRejectForEdit,
    'workflow.offline_pay.terminate': offlinePayTerminate,
    'offline_pay.terminate': offlinePayTerminate,
  };

  function has(name) {
    return Object.hasOwn(HANDLERS, name);
  }

  async function run({ name, params = {}, requestApproval, signal }, chooseAssociation) {
    const fn = HANDLERS[name];
    if (!fn) return null;
    return fn(params, { requestApproval, signal, chooseAssociation });
  }

  return { has, run };
}
