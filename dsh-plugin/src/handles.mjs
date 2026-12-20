// C4, C5: receipt-bound, identity-bound typed resource handles eliminate bare-ID confusion across high-risk business objects.

export const POOL_KEYS = ['memberPool', 'companyPool', 'userPool'];
export const FIXED_FORM_KEYS = ['personalMemberForm', 'companyMemberForm', 'userForm', 'companyForm', 'offerForm'];

// C4, C5: real backend process.groupDetail returns data.groupUserList; fail closed (null) if no member array exists.
export function extractApprovalGroupMembers(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return null;
  for (const key of ['groupUserList', 'users', 'userList', 'groupUsers', 'list']) {
    if (Array.isArray(data[key])) return data[key];
  }
  return null;
}

// C4, C5: canonical snapshot of groupName + each member's (userId, isLeader, isChecker) for post-confirm drift detection.
export function canonicalApprovalGroupSnapshot(data) {
  const members = extractApprovalGroupMembers(data);
  if (!Array.isArray(members)) return null;
  const groupName = String(data?.groupName ?? data?.name ?? '').trim();
  const normalized = [];
  const byId = new Map();
  for (const u of members) {
    const uid = posId(u?.userId ?? u?.id);
    if (!uid || byId.has(uid)) continue;
    const item = { userId: uid, isLeader: Boolean(u?.isLeader), isChecker: Boolean(u?.isChecker) };
    byId.set(uid, item);
    normalized.push(item);
  }
  normalized.sort((a, b) => a.userId.localeCompare(b.userId));
  return {
    groupName,
    members: normalized,
    byId,
    ids: normalized.map(m => m.userId),
    digest: JSON.stringify({ groupName, members: normalized }),
  };
}
const FORM_ID_KEYS = new Set(['formId', 'signUpFormId', 'applyFormId', 'applyForm', 'form_id']);
const SIGNUP_TYPE_DOMAIN = { 1: 'activitySignUpForm', 2: 'trainingForm', 3: 'examForm' };
const SLIDE_KIND_BY_TYPE = { '0': 'miniapp_home_slide', '1': 'web_home_slide', '2': 'miniapp_activity_slide' };

const HANDLE_RE = /^h:(rr_[a-z0-9_]+):([a-z_]+):(.+)$/i;

function posId(value) {
  if (value === undefined || value === null) return '';
  const s = String(value).trim();
  return /^[1-9]\d*$/.test(s) ? s : '';
}

function rowsOf(data) {
  if (Array.isArray(data)) return data;
  return data?.list ?? data?.rows ?? data?.records ?? [];
}

function extractFormIds(value, out = new Set(), depth = 0) {
  if (value == null || depth > 6) return out;
  if (Array.isArray(value)) {
    for (const item of value) extractFormIds(item, out, depth + 1);
    return out;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (FORM_ID_KEYS.has(k)) {
        const fid = posId(v);
        if (fid) out.add(fid);
      } else if (v && typeof v === 'object') {
        extractFormIds(v, out, depth + 1);
      }
    }
  }
  return out;
}

function normPath(routePath) {
  return String(routePath || '').replace(/^\/admin\//, '/').replace(/\/+/g, '/').replace(/\/$/, '');
}

export function parseHandle(handle) {
  const m = HANDLE_RE.exec(String(handle || '').trim());
  if (!m) return null;
  return { readReceiptId: m[1], kind: m[2], key: m[3] };
}

function normalizeAdminIdentityList(row) {
  if (!row || typeof row !== 'object') return [];
  if (Array.isArray(row.identityList) && row.identityList.length > 0) {
    return row.identityList
      .filter(it => it && typeof it === 'object')
      .map(it => ({
        branchId: it.branchId === undefined || it.branchId === null || String(it.branchId).trim() === '' ? '0' : String(it.branchId).trim(),
        adminRoleIds: [...new Set((Array.isArray(it.adminRoleIds) ? it.adminRoleIds : [it.adminRoleIds])
          .filter(v => v !== undefined && v !== null && String(v).trim() !== '')
          .map(v => String(v).trim()))],
      }));
  }
  const branches = Array.isArray(row.branchIds) && row.branchIds.length > 0
    ? row.branchIds.map(v => (v == null || String(v).trim() === '' ? '0' : String(v).trim()))
    : (row.adminBranch !== undefined && row.adminBranch !== null && String(row.adminBranch).trim() !== '' ? [String(row.adminBranch).trim()] : []);
  const roles = Array.isArray(row.adminRoleIds) ? row.adminRoleIds.filter(v => v != null && String(v).trim() !== '').map(v => String(v).trim()) : [];
  return [...new Set(branches)].map(branchId => ({ branchId, adminRoleIds: roles }));
}

function dynamicFormDomain(opId, path, data) {
  if (opId === 'user_apply_config.applyTypes' || path === '/user_apply_config/applyTypes') return { domain: 'applyForm', signUpType: null };
  if (opId === 'activity._id_.detailV3' || /^\/activity\/[^/]+\/detailV3$/.test(path)) return { domain: 'activitySignUpForm', signUpType: 1 };
  if (opId === 'training.courseDetail' || opId === 'training.courseList' || path === '/training/courseDetail' || path === '/training/courseList') return { domain: 'trainingForm', signUpType: 2 };
  if (opId === 'examination.detail' || opId === 'examination.list' || path === '/examination/detail' || path === '/examination/list') return { domain: 'examForm', signUpType: 3 };
  if (opId === 'signUp.signUpInfoBySuId' || opId === 'signUp.signInfo' || path === '/signUp/signUpInfoBySuId' || path === '/signUp/signInfo') {
    const rawType = data && typeof data === 'object' ? Number(data.type) : NaN;
    const domain = SIGNUP_TYPE_DOMAIN[rawType];
    return domain ? { domain, signUpType: rawType } : null;
  }
  if (opId === 'declaration.list' || opId === 'declaration.detail' || path === '/declaration/list' || path === '/declaration/detail') return { domain: 'declarationForm', signUpType: null };
  if (opId === 'questionnaire.questionnaireList' || opId === 'questionnaire.questionnaireDetail' || path === '/questionnaire/questionnaireList' || path === '/questionnaire/questionnaireDetail') return { domain: 'questionnaireForm', signUpType: null };
  if (opId === 'memberDepartApplyType.applyTypes' || path === '/memberDepartApplyType/applyTypes') return { domain: 'departApplyForm', signUpType: null };
  if (opId === 'expertApplyType.list' || opId === 'expert.formPages' || path === '/expertApplyType/list' || path === '/expert/formPages') return { domain: 'expertForm', signUpType: null };
  return null;
}

// C4, C5: derive strongly typed object handles directly from authoritative read payloads.
export function extractTypedHandles({ readReceiptId, opId, routePath, params = {}, data, formConfigData = null }) {
  const byHandle = new Map();
  const summary = [];
  if (!readReceiptId || data == null) return { byHandle, summary };
  const path = normPath(routePath);

  const mint = (kind, key, id, label, meta) => {
    const handle = `h:${readReceiptId}:${kind}:${key}`;
    if (byHandle.has(handle)) return;
    const rec = { handle, readReceiptId, kind, key, id: String(id), ...(label ? { label: String(label) } : {}), meta };
    byHandle.set(handle, rec);
    summary.push({ handle, kind, id: String(id), ...(label ? { label: String(label) } : {}) });
  };

  if (opId === 'chamberConfig.formConfig' || path === '/chamberConfig/formConfig') {
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      for (const poolKey of POOL_KEYS) {
        const fid = posId(data[poolKey]);
        if (fid) mint('source_pool', `${poolKey}:${fid}`, fid, poolKey, { poolKey, formId: fid });
      }
      for (const formKey of FIXED_FORM_KEYS) {
        const fid = posId(data[formKey]);
        if (fid) mint('fixed_form', `${formKey}:${fid}`, fid, formKey, { formKey, formId: fid });
      }
    }
    return { byHandle, summary };
  }

  const dyn = dynamicFormDomain(opId, path, data);
  if (dyn) {
    for (const fid of extractFormIds(data)) {
      mint('dynamic_form', `${dyn.domain}:${fid}`, fid, `${dyn.domain}(${fid})`, {
        domain: dyn.domain,
        formId: fid,
        signUpType: dyn.signUpType,
      });
    }
    return { byHandle, summary };
  }

  if ((opId === 'form.pageWithAnswer' || path === '/form/pageWithAnswer') && !params?.recordId && Array.isArray(data)) {
    const formId = posId(params?.formId);
    if (!formId) return { byHandle, summary };
    const matchedPoolKey = formConfigData ? (POOL_KEYS.find(k => String(formConfigData[k] ?? '') === formId) || null) : null;
    const matchedFixedKey = formConfigData ? (FIXED_FORM_KEYS.find(k => String(formConfigData[k] ?? '') === formId) || null) : null;
    const kind = matchedPoolKey ? 'pool_field' : (formConfigData ? 'business_form_field' : 'form_field');
    const allFields = data.flatMap(page => (Array.isArray(page?.pageFieldAnswers) ? page.pageFieldAnswers : [])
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
    for (const page of data) {
      const pagePid = posId(page?.pageId ?? page?.id);
      for (const group of Array.isArray(page?.pageFieldAnswers) ? page.pageFieldAnswers : []) {
        for (const row of Array.isArray(group?.fields) ? group.fields : []) {
          if (!row || typeof row !== 'object' || row.fixed) continue;
          const fieldId = posId(row.id);
          if (!fieldId) continue;
          if (String(row.formId ?? formId) !== formId) continue;
          const rowPid = posId(row.pageId) || pagePid || '';
          const fieldName = String(row.fieldName ?? '').trim();
          const name = String(row.name ?? '').trim();
          const refId = posId(row.refId) || null;
          const key = matchedPoolKey ? `${matchedPoolKey}:${formId}:${fieldId}` : `${formId}:${fieldId}`;
          mint(kind, key, fieldId, fieldName || name || fieldId, {
            formId,
            poolKey: matchedPoolKey,
            formKey: matchedFixedKey,
            fieldId,
            pageId: rowPid,
            fieldName,
            name,
            refId,
            hasJumpRef: jumpTargets.has(fieldId),
          });
        }
      }
    }
    return { byHandle, summary };
  }

  if (opId === 'expertApply.getExpertApplyFields' || path === '/expertApply/getExpertApplyFields'
      || opId === 'memberOffer.getApplyFields' || path === '/memberOffer/getApplyFields') {
    const isExpert = opId === 'expertApply.getExpertApplyFields' || path === '/expertApply/getExpertApplyFields';
    const kind = isExpert ? 'expert_apply_field' : 'offer_apply_field';
    const applyType = isExpert ? 'expert' : 'offer';
    if (Array.isArray(data)) {
      for (const page of data) {
        const pagePid = posId(page?.pageId ?? page?.id);
        for (const group of Array.isArray(page?.pageFieldAnswers) ? page.pageFieldAnswers : []) {
          for (const row of Array.isArray(group?.fields) ? group.fields : []) {
            if (!row || typeof row !== 'object' || row.fixed) continue;
            const fieldId = posId(row.id);
            if (!fieldId) continue;
            const fieldName = String(row.fieldName ?? '').trim();
            const name = String(row.name ?? '').trim();
            mint(kind, fieldId, fieldId, fieldName || name || fieldId, {
              applyType,
              fieldId,
              pageId: posId(row.pageId) || pagePid || '',
              fieldName,
              name,
            });
          }
        }
      }
    }
    return { byHandle, summary };
  }

  if (opId === 'chamber_admin.adminList' || path === '/chamber_admin/adminList') {
    for (const r of rowsOf(data)) {
      if (!r || typeof r !== 'object') continue;
      const uid = posId(Object.hasOwn(r, 'userId') ? r.userId : r.id);
      if (!uid) continue;
      const identityList = normalizeAdminIdentityList(r);
      const branches = identityList.map(it => it.branchId);
      const name = String(r.username ?? r.realName ?? r.name ?? '').trim();
      mint('assoc_admin', uid, uid, name ? `${name}(分支:${branches.join(',') || '无'})` : `分支:${branches.join(',') || '无'}`, {
        userId: uid,
        username: name,
        isAdmin: r.isAdmin,
        branches,
        identityList,
        rawRow: r,
      });
    }
    return { byHandle, summary };
  }

  if (opId === 'user.manage.getPersonList' || path === '/user/manage/getPersonList') {
    for (const r of rowsOf(data)) {
      if (!r || typeof r !== 'object') continue;
      const uid = posId(Object.hasOwn(r, 'userId') ? r.userId : r.id);
      if (!uid) continue;
      const name = String(r.username ?? r.realName ?? r.name ?? '').trim();
      mint('person_user', uid, uid, name || uid, { userId: uid, name });
    }
    return { byHandle, summary };
  }

  if (opId === 'user.findMemberUsers' || path === '/user/findMemberUsers') {
    // C4: type=2 returns companies, never person users.
    if (Number(params?.type) === 2) return { byHandle, summary };
    for (const r of rowsOf(data)) {
      if (!r || typeof r !== 'object') continue;
      const uid = posId(r.userId ?? r.id);
      if (!uid) continue;
      const name = String(r.username ?? r.realName ?? r.name ?? '').trim();
      mint('person_user', uid, uid, name || uid, { userId: uid, name });
    }
    return { byHandle, summary };
  }

  if (opId === 'user.getMemberUsers' || path === '/user/getMemberUsers') {
    for (const r of rowsOf(data)) {
      if (!r || typeof r !== 'object') continue;
      const uid = posId(r.userId ?? r.id);
      if (!uid) continue;
      const name = String(r.username ?? r.realName ?? r.name ?? '').trim();
      mint('person_user', uid, uid, name || uid, { userId: uid, name });
    }
    return { byHandle, summary };
  }

  if (opId === 'user.memberList' || path === '/user/memberList') {
    for (const r of rowsOf(data)) {
      if (!r || typeof r !== 'object') continue;
      const memberId = posId(r.memberId ?? r.id);
      const uid = posId(r.userId);
      const name = String(r.username ?? r.realName ?? r.name ?? '').trim();
      if (memberId) {
        mint('member', memberId, memberId, name || memberId, { memberId, userId: uid || null, name });
      }
      // C4: never mint a person_user handle from MemberListItem.id/memberId when userId is null.
      if (uid) {
        mint('person_user', uid, uid, name || uid, { userId: uid, memberId: memberId || null, name });
      }
    }
    return { byHandle, summary };
  }

  if (opId === 'user.manage.getCompanyList' || path === '/user/manage/getCompanyList') {
    for (const r of rowsOf(data)) {
      if (!r || typeof r !== 'object') continue;
      const cid = posId(Object.hasOwn(r, 'companyId') ? r.companyId : r.id);
      if (!cid) continue;
      const companyName = String(r.companyName ?? r.name ?? '').trim();
      const currentAdminUserId = posId(r.adminUserId ?? r.userId) || null;
      mint('company', cid, cid, companyName || cid, { companyId: cid, companyName, currentAdminUserId });
    }
    return { byHandle, summary };
  }

  if (opId === 'process.userGroupList' || path === '/process/userGroupList') {
    const rawParamType = params?.type;
    const groupType = rawParamType !== undefined && rawParamType !== null && String(rawParamType).trim() !== ''
      ? (Number(rawParamType) === 1 ? 1 : (Number(rawParamType) === 0 ? 0 : null))
      : null;
    for (const r of rowsOf(data)) {
      if (!r || typeof r !== 'object') continue;
      const gid = posId(r.id ?? r.groupId);
      if (!gid) continue;
      const groupName = String(r.groupName ?? r.name ?? '').trim();
      const typePrefix = groupType === 1 ? '单位组' : (groupType === 0 ? '个人组' : '');
      const members = extractApprovalGroupMembers(r);
      mint('approval_group', gid, gid, [groupName || `审批组${gid}`, typePrefix].filter(Boolean).join('/'), {
        groupId: gid,
        groupName,
        groupType,
        members,
        memberIds: Array.isArray(members) ? [...new Set(members.map(u => posId(u?.userId ?? u?.id)).filter(Boolean))] : [],
      });
    }
    return { byHandle, summary };
  }

  if (opId === 'process.groupDetail' || path === '/process/groupDetail') {
    const gid = posId(params?.id ?? data?.id ?? data?.groupId);
    if (!gid) return { byHandle, summary };
    const members = extractApprovalGroupMembers(data);
    const memberIds = Array.isArray(members)
      ? [...new Set(members.map(u => posId(u?.userId ?? u?.id)).filter(Boolean))]
      : [];
    const groupName = String(data?.groupName ?? data?.name ?? '').trim();
    // C13: real Java ProcessUserGroupBo has NO type field; never fabricate or guess type from groupDetail.
    const labelCount = Array.isArray(members) ? `${memberIds.length}项` : '未取得名单';
    mint('approval_group', gid, gid, `${groupName || `审批组${gid}`}(${labelCount})`, {
      groupId: gid,
      groupName,
      groupType: null,
      members,
      memberIds,
    });
    return { byHandle, summary };
  }

  if (opId === 'infoApp.homeSlide.list' || path === '/infoApp/homeSlide/list'
      || opId === 'infoApp.homeSlide.detail' || path === '/infoApp/homeSlide/detail') {
    const rows = Array.isArray(data)
      ? data
      : (data && typeof data === 'object' && !Array.isArray(data.list) && !Array.isArray(data.rows) && data.id != null ? [data] : rowsOf(data));
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!r || typeof r !== 'object') continue;
      const sid = posId(r.id);
      if (!sid) continue;
      const st = r.slideType !== undefined && r.slideType !== null ? String(r.slideType).trim()
        : (params?.slideType !== undefined && params?.slideType !== null ? String(params.slideType).trim() : '');
      const kind = SLIDE_KIND_BY_TYPE[st] || 'home_slide';
      const publishStatus = r.publishStatus !== undefined && r.publishStatus !== null ? String(r.publishStatus).trim() : null;
      const title = String(r.slideTitle ?? r.title ?? '').trim();
      const statusTag = publishStatus === '1' ? '已上线' : (publishStatus === '0' ? '已下线' : '');
      mint(kind, sid, sid, [title || sid, statusTag].filter(Boolean).join('/'), {
        id: sid,
        slideType: st || null,
        publishStatus,
        title,
        articleId: posId(r.articleId) || null,
      });
    }
    return { byHandle, summary };
  }

  return { byHandle, summary };
}
