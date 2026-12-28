import crypto from 'node:crypto';
import { isHostApproved } from './approval.mjs';
import { pathMatchesEntry } from './catalog.mjs';
import { SITE_PREVIEW_OPS, writeRequirements } from './discovery.mjs';
import { redact } from './dpapi.mjs';
import { canonicalApprovalGroupSnapshot } from './handles.mjs';
import { analyzeIntent, deriveFacets, DYNAMIC_FORM_PATTERNS, FUTURE_DEFERRED_RE, GROUP_CREATE_RE, GROUP_EXISTING_HINT_RE, GROUP_MUTATION_RE, switchDirection } from './intent.mjs';

export const sitePreviewWrite = Symbol('sitePreviewWrite');
export const safeWorkflowWrite = Symbol('safeWorkflowWrite');

// C4, C5: resolve exact identities and IDs from local receipts before snapshot, approval or dispatch.
function stop(message) {
  throw Object.assign(new Error(message), { code: 'WRITE_TARGET_UNVERIFIED' });
}

function id(value) {
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !/^[1-9]\d*$/.test(String(value))) {
    stop('请使用查询结果中完整的目标编号，长编号须传字符串。');
  }
  return String(value);
}

function rowsOf(data) {
  if (Array.isArray(data)) return data;
  return data?.list ?? data?.rows ?? data?.records ?? [];
}

const POOL_KEYS = ['memberPool', 'companyPool', 'userPool'];
const FIXED_FORM_KEYS = ['personalMemberForm', 'companyMemberForm', 'userForm', 'companyForm', 'offerForm'];
const DYNAMIC_FORM_META = Object.fromEntries(DYNAMIC_FORM_PATTERNS.map(([k, , ops, signUpType]) => [k, { ops, signUpType }]));
const SIGNUP_SHARED_OPS = new Set(['signUp.signUpInfoBySuId', 'signUp.signInfo']);
const FORM_ID_KEYS = new Set(['formId', 'signUpFormId', 'applyFormId', 'applyForm', 'form_id']);

function extractFormIds(value, out = new Set(), depth = 0) {
  if (value == null || depth > 6) return out;
  if (Array.isArray(value)) {
    for (const item of value) extractFormIds(item, out, depth + 1);
    return out;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (FORM_ID_KEYS.has(k) && v !== undefined && v !== null && /^[1-9]\d*$/.test(String(v))) {
        out.add(String(v));
      } else if (v && typeof v === 'object') {
        extractFormIds(v, out, depth + 1);
      }
    }
  }
  return out;
}

// C4: unified form-scope & dynamic-source proof shared across form.delete and form.deleteByFieldName.
function verifyFormScope({ form, config, request, guide, intent, ctx, ledger, catalog, allowSourcePool = true, explicitFormId }) {
  const source = POOL_KEYS.find(key => String(config[key] ?? '') === form);
  const fixedFormKey = FIXED_FORM_KEYS.find(key => String(config[key] ?? '') === form);
  const intentSpec = request?.intentSpec && typeof request.intentSpec === 'object' ? request.intentSpec : null;
  if (guide?.formKey && POOL_KEYS.includes(guide.formKey) && !source) stop('配置回执中没有该源池。');
  if (intentSpec?.scope === 'single_form' && (source || request.poolKey)) {
    stop('intentSpec.scope="single_form" 声明仅操作业务表单，禁止传入源字段池或 poolKey。');
  }
  if (intentSpec?.scope === 'global_pool' && !source) {
    stop('intentSpec.scope="global_pool" 声明操作源字段池，但目标 formId 不属于任何源字段池。');
  }
  if (source) {
    if (!allowSourcePool) {
      stop(`按字段名取消勾选仅用于业务表单，严禁传入源字段池 ${source}（formId=${form}）。`);
    }
    // C4: never delete a source field pool row when the user asked to preserve the pool, named any business form (fixed or dynamic), or only mentioned the pool as field provenance.
    if (intent?.negatedPoolMention || intent?.hasAnyBusinessForm || intent?.hasPoolProvenance) {
      stop('任务明确要求保留字段池或仅操作业务表单（含入会申请/活动报名等动态表单），禁止删除源字段池（删源池会联带删除所有引用字段）。');
    }
    // C4: backend FormServiceImpl.deleteField cascades to all referencing ref_id rows; cannot delete source pool while preserving a business form or limiting to a local business scope.
    if (intent?.negatedBusinessFormMention || intent?.hasLocalScopeConstraint) {
      stop('后端删除源字段池字段会联带逻辑删除全协会所有引用该字段的业务表单，无法保留其他表单或仅限于局部业务范围，已拦截删除源字段池。');
    }
    if (source !== request.poolKey || guide?.formKey !== source) stop('请在 task 中明确源字段池，核对 poolKey 与配置回执。');
  } else {
    const checkFormId = explicitFormId !== undefined ? explicitFormId : request.formId;
    if (request.poolKey || id(checkFormId) !== form || (guide?.formKey && String(config[guide.formKey] ?? '') !== form)) {
      stop('业务表单编号与查询或任务不一致。');
    }
    if (intent?.positiveForms?.length === 1 && fixedFormKey !== intent.positiveForms[0]) {
      stop(`任务指向固定业务表单 ${intent.positiveForms[0]}，与提交的 formId=${form} 不一致。`);
    }
    // C4: dynamic business forms must never submit one of the 5 fixed config forms and must prove formId (and XhySignUpInfo.type) from their authoritative source receipt.
    if (intent?.hasDynamicForm && intent.positiveForms.length === 0) {
      if (fixedFormKey) {
        stop(`任务针对动态业务表单，禁止提交固定配置表单 ${fixedFormKey}（formId=${form}），请先查询对应业务表单来源获取真实 formId。`);
      }
      if (intent.dynamicForms.length > 0) {
        const metas = intent.dynamicForms.map(k => DYNAMIC_FORM_META[k]).filter(Boolean);
        const allowedOps = [...new Set(metas.flatMap(m => m.ops))];
        const srcEntries = allowedOps.map(op => catalog.lookup({ op })).filter(Boolean);
        const srcRec = ledger.getVerifiedReadReceipt(request.formSourceReadId, ctx.target);
        const matchedSrc = srcRec && srcEntries.find(src =>
          srcRec.target.service === ctx.target.service && srcRec.method === src.method && pathMatchesEntry(src, srcRec.routePath));
        if (!matchedSrc) {
          stop(`删除动态业务表单字段须提供同身份来源查询回执 formSourceReadId（允许：${allowedOps.join(' / ')}）以核对 formId 归属。`);
        }
        if (SIGNUP_SHARED_OPS.has(matchedSrc.id)) {
          const expectedTypes = new Set(metas.map(m => m.signUpType).filter(t => t != null));
          const rawType = srcRec.data && typeof srcRec.data === 'object' ? srcRec.data.type : undefined;
          const actualType = rawType === undefined || rawType === null || String(rawType).trim() === '' ? NaN : Number(rawType);
          if (expectedTypes.size > 0 && !expectedTypes.has(actualType)) {
            stop(`报名配置回执类型 type=${String(rawType)} 与目标动态表单不符（活动=1、培训=2、考试=3），禁止跨业务复用回执。`);
          }
        }
        if (!extractFormIds(srcRec.data).has(form)) {
          stop(`formSourceReadId 回执中不包含待删除的业务表单 formId=${form}，请核对业务表单来源。`);
        }
      }
    }
  }
  return { source, fixedFormKey };
}

function verifyPoolProvenance({ targetRow, config, request, intent, ctx, ledger, catalog }) {
  if (!targetRow || !intent?.hasPoolProvenance) return null;
  const refId = targetRow.refId === undefined || targetRow.refId === null ? '' : String(targetRow.refId).trim();
  if (!refId || refId === '0') {
    stop('任务指定删除来自字段池的引用字段，但目标字段缺少有效 refId，请核对目标字段。');
  }
  if (intent.positivePools.length === 1) {
    const expectedPool = intent.positivePools[0];
    const expectedPoolFormId = config[expectedPool] ? String(config[expectedPool]) : '';
    if (!expectedPoolFormId) stop(`配置回执中缺少 ${expectedPool} 的 formId，无法核对来源 refId。`);
    const poolRec = ledger.getVerifiedReadReceipt(request.poolReadId, ctx.target);
    const pagesEntry = catalog.lookup({ op: 'form.pageWithAnswer' });
    if (!poolRec || poolRec.target.service !== ctx.target.service || poolRec.routePath !== pagesEntry.path || poolRec.method !== pagesEntry.method
        || poolRec.params?.recordId || !Array.isArray(poolRec.data) || String(poolRec.params?.formId ?? '') !== expectedPoolFormId) {
      stop(`任务指定删除来自 ${expectedPool} 的引用字段，须提供同身份该源池（formId=${expectedPoolFormId}）的 form.pageWithAnswer 回执 poolReadId 核对 refId 归属。`);
    }
    const poolRows = poolRec.data.flatMap(page => (page?.pageFieldAnswers || []).flatMap(group => group?.fields || []));
    if (!poolRows.some(r => String(r.id) === refId)) {
      stop(`目标字段的来源 refId=${refId} 不属于 ${expectedPool}（formId=${expectedPoolFormId}），已拦截。`);
    }
    return expectedPool;
  }
  return null;
}

function fieldRows({ receipt, config, target, request, guide, intent, ctx, ledger, catalog }) {
  const form = id(receipt.params.formId);
  if (receipt.params.recordId || !Array.isArray(receipt.data)) stop('请先省略 recordId 查询完整表单结构。');
  const { source } = verifyFormScope({ form, config, request, guide, intent, ctx, ledger, catalog, allowSourcePool: true });
  const rows = receipt.data.flatMap(page => (page?.pageFieldAnswers || []).flatMap(group => group?.fields || []));
  if (rows.some(row => Array.isArray(row.option) && row.option.some(opt => String(opt.j).split(',').includes(target)))) stop('字段被选项关联跳转，不能删除。');
  const deletable = rows.filter(row => String(row.formId) === form && !row.fixed);
  const targetRow = deletable.find(row => String(row.id) === target) || null;
  const verifiedPool = !source ? verifyPoolProvenance({ targetRow, config, request, intent, ctx, ledger, catalog }) : null;
  return { rows: deletable, source, form, targetRow, verifiedPool };
}

function hasNonEmptyParam(v) {
  if (v === undefined || v === null) return false;
  if (Array.isArray(v)) return v.some(item => item !== undefined && item !== null && String(item).trim() !== '');
  return String(v).trim() !== '';
}

// C4: mirror ChamberRoutingServiceImpl.updateAdmin (only isAdmin==0 on an EXISTING admin revokes; if old==null backend enters addAdmin!) and normalizeIdentities.
function resolveEffectiveAdminIdentities(params, intent) {
  const isRevoke = params.isAdmin === 0 || params.isAdmin === '0';
  const deletedTrue = params.deleted === true || params.deleted === 1 || params.deleted === '1' || params.deleted === 'true';
  const deletedFalse = params.deleted === false || params.deleted === 0 || params.deleted === '0' || params.deleted === 'false';
  if (!isRevoke && deletedTrue) {
    stop('后端仅按 isAdmin=0 撤销协会后台管理员；未传 isAdmin=0 时传 deleted=true 会被后端改写为 deleted=false 并执行授权更新，参数冲突已拦截。');
  }
  if (isRevoke && deletedFalse) {
    stop('撤销协会后台管理员时 isAdmin=0 与 deleted=false 冲突，请核对参数后再提交。');
  }
  const pos = intent?.positiveText || '';
  const neg = intent?.negatedText || '';
  const hasRevokeVerb = /取消|撤销|移除|解除|去掉|收回|剥夺|停用/.test(pos);
  const startsWithRevoke = /^(?:请|帮我|麻烦|把|将|只|仅)*(?:取消|撤销|移除|解除|去掉|收回|剥夺|停用)/.test(pos);
  const hasGrantVerb = !startsWithRevoke && /新增|新建|创建|添加|设为|设置为|指定为|升级为|任命为|变成|变为|改为|改成|换成|转为|授予|赋予|赋权|(?<!取消|撤销|移除|解除|去掉|收回|剥夺)(?:给|为|向).{0,8}授权/.test(pos);
  // C4: mirror adminList.vue#L530 (delAdmin isAdmin=0 revokes ALL branches) vs #L614 (removeIdentity sends isAdmin>=1 + remaining identityList).
  const negPreservesScope = /(?:总会|主会|协会|分会|分支|专委会|其他|其余|原有|原来|管理员|权限|身份|角色)/.test(neg);
  const posPartialScope = /(?:只|仅|单独|部分).{0,12}(?:分会|分支|专委会|角色|身份)|(?:撤销|取消|移除|解除|去掉).{0,10}(?:分会|分支|专委会)(?:的)?管理员|(?:移除|删除|去掉).{0,8}(?:一个|单个|某个|该)(?:分会|分支|身份|角色)/.test(pos);
  const isPartialRevoke = hasRevokeVerb && (negPreservesScope || posPartialScope);
  if (isRevoke && isPartialRevoke) {
    stop('isAdmin=0 会彻底撤销该管理员在总会及全部分会的全部后台管理员身份；仅移除某个分会或部分身份并保留其余权限时，须传 isAdmin>=1 并提交保留后的 identityList。');
  }
  const taskFullRevoke = hasRevokeVerb && !hasGrantVerb && !isPartialRevoke;
  if (taskFullRevoke && !isRevoke) {
    stop('任务要求撤销协会后台管理员权限，必须显式传 isAdmin=0（不能传 isAdmin=1 或省略 isAdmin）。');
  }
  if (isRevoke && !hasRevokeVerb) {
    stop('撤销协会后台管理员（isAdmin=0）必须在 task 中明确取消/撤销/移除权限意图，不能在授予或编辑任务中传 isAdmin=0。');
  }
  if (isPartialRevoke && !isRevoke && (!Array.isArray(params.identityList) || params.identityList.length === 0)) {
    stop('移除部分分会/分支管理员身份并保留其余权限时，须显式传保留后的非空 identityList（每项含 branchId 与 adminRoleIds）。');
  }
  if (isRevoke && (hasNonEmptyParam(params.identityList) || hasNonEmptyParam(params.adminRoleIds) || hasNonEmptyParam(params.branchIds) || hasNonEmptyParam(params.adminBranch))) {
    stop('撤销协会后台管理员（isAdmin=0）禁止附带 adminRoleIds / branchIds / adminBranch / identityList 等授权参数（防后端走 addAdmin 反向授权）。');
  }
  if (isRevoke) {
    return { revoked: true, partialRevoke: false, effectiveBranches: new Set(), summary: '撤销协会后台管理员身份（isAdmin=0）' };
  }
  const toIdSet = arr => [...new Set((Array.isArray(arr) ? arr : [arr]).filter(v => v !== undefined && v !== null && String(v).trim() !== '').map(v => String(v).trim()))].sort();
  if (Array.isArray(params.identityList) && params.identityList.length > 0) {
    const seenBranches = new Set();
    const effBranches = [];
    const effRoles = new Set();
    const formatted = [];
    for (const item of params.identityList) {
      if (!item || typeof item !== 'object') stop('identityList 每项必须为包含 branchId 与 adminRoleIds 的对象。');
      const bId = item.branchId === undefined || item.branchId === null || String(item.branchId).trim() === '' ? '0' : String(item.branchId).trim();
      if (seenBranches.has(bId)) stop(`identityList 包含重复分支 branchId=${bId}。`);
      seenBranches.add(bId);
      effBranches.push(bId);
      const roles = toIdSet(item.adminRoleIds);
      if (!roles.length) stop(`identityList 分支 ${bId} 缺少有效的 adminRoleIds。`);
      for (const r of roles) effRoles.add(r);
      formatted.push(`分支${bId}:角色${roles.join(',')}`);
    }
    const sortedBranches = [...effBranches].sort();
    const sortedRoles = [...effRoles].sort();
    if (params.branchIds !== undefined) {
      const topBranches = toIdSet(params.branchIds);
      if (JSON.stringify(topBranches) !== JSON.stringify(sortedBranches)) {
        stop(`params.identityList（分支 ${sortedBranches.join(',')}）与顶层 branchIds（${topBranches.join(',')}）冲突，后端优先使用 identityList，请统一后再提交。`);
      }
    }
    if (params.adminRoleIds !== undefined) {
      const topRoles = toIdSet(params.adminRoleIds);
      if (JSON.stringify(topRoles) !== JSON.stringify(sortedRoles)) {
        stop(`params.identityList（角色 ${sortedRoles.join(',')}）与顶层 adminRoleIds（${topRoles.join(',')}）冲突，后端优先使用 identityList，请统一后再提交。`);
      }
    }
    if (params.adminBranch !== undefined && params.adminBranch !== null && String(params.adminBranch).trim() !== '') {
      const ab = String(params.adminBranch).trim();
      if (!seenBranches.has(ab)) {
        stop(`params.adminBranch（${ab}）不在 identityList 分支（${sortedBranches.join(',')}）中，请核对后再提交。`);
      }
    }
    return {
      revoked: false,
      partialRevoke: isPartialRevoke,
      effectiveBranches: seenBranches,
      summary: `${isPartialRevoke ? '移除部分身份后' : ''}生效身份=[${formatted.join('；')}]`,
    };
  }
  const branches = params.branchIds !== undefined ? toIdSet(params.branchIds) : (params.adminBranch !== undefined ? toIdSet(params.adminBranch) : []);
  const roles = params.adminRoleIds !== undefined ? toIdSet(params.adminRoleIds) : [];
  const parts = [
    params.isAdmin !== undefined ? `isAdmin=${params.isAdmin}` : null,
    branches.length ? `分支=${branches.join(',')}` : null,
    roles.length ? `角色=${roles.join(',')}` : null,
  ].filter(Boolean);
  return {
    revoked: false,
    partialRevoke: isPartialRevoke,
    effectiveBranches: branches.length ? new Set(branches) : null,
    summary: parts.join('，') || '按提交参数更新',
  };
}

function extractRowAdminBranches(row) {
  if (!row || typeof row !== 'object') return null;
  if (Array.isArray(row.identityList) && row.identityList.length > 0) {
    return new Set(row.identityList.map(it => (it?.branchId == null || String(it.branchId).trim() === '' ? '0' : String(it.branchId).trim())));
  }
  if (Array.isArray(row.branchIds) && row.branchIds.length > 0) {
    return new Set(row.branchIds.map(v => (v == null || String(v).trim() === '' ? '0' : String(v).trim())));
  }
  if (row.adminBranch !== undefined && row.adminBranch !== null && String(row.adminBranch).trim() !== '') {
    return new Set([String(row.adminBranch).trim()]);
  }
  return null;
}

// C4: verify actual before->after branch identity diff against requested removals, preserves, structured intentSpec, and target branch scope (0=总会, >0=分会).
function verifyAdminIdentityDiff({ beforeRow, eff, intent, intentSpec }) {
  const afterBranches = eff.effectiveBranches;
  const beforeBranches = extractRowAdminBranches(beforeRow);
  if (intentSpec && typeof intentSpec === 'object') {
    if (intentSpec.direction === 'revoke_all' && !eff.revoked) {
      stop('intentSpec.direction="revoke_all" 要求彻底撤销全部管理员权限，必须传 isAdmin=0。');
    }
    if ((intentSpec.direction === 'revoke_partial' || intentSpec.direction === 'grant') && eff.revoked) {
      stop(`intentSpec.direction="${intentSpec.direction}" 与 isAdmin=0（彻底撤销）冲突，已拦截。`);
    }
    if (Array.isArray(intentSpec.keepBranches) && intentSpec.keepBranches.length) {
      for (const kb of intentSpec.keepBranches.map(v => String(v).trim())) {
        if (!afterBranches || !afterBranches.has(kb)) {
          stop(`intentSpec.keepBranches 要求保留分支 ${kb}，但变更后分支中未包含 ${kb}，已拦截。`);
        }
      }
    }
    if (Array.isArray(intentSpec.removeBranches) && intentSpec.removeBranches.length) {
      for (const rb of intentSpec.removeBranches.map(v => String(v).trim())) {
        if (afterBranches?.has(rb)) {
          stop(`intentSpec.removeBranches 要求移除分支 ${rb}，但变更后分支中仍包含 ${rb}，已拦截。`);
        }
        if (beforeBranches && !beforeBranches.has(rb)) {
          stop(`intentSpec.removeBranches 指定移除分支 ${rb}，但原管理员并不持有该分支。`);
        }
      }
    }
  }
  if (eff.revoked) return '';
  const pos = intent?.positiveText || '';
  const neg = intent?.negatedText || '';
  const posBranch = /分会|分支|专委会/.test(pos);
  const posHead = /总会|主会|本会|总部/.test(pos);
  const negKeepHead = /总会|主会|本会|总部/.test(neg);
  const negKeepBranch = /分会|分支|专委会/.test(neg);

  if (negKeepHead && (!afterBranches || !afterBranches.has('0'))) {
    stop('任务要求保留总会（branchId=0）管理员权限，但提交的身份中未保留 branchId=0，变更方向错误，已拦截。');
  }
  if (negKeepBranch && (!afterBranches || ![...afterBranches].some(b => b !== '0'))) {
    stop('任务要求保留分会/分支管理员权限，但提交的身份中未保留任何分会（branchId>0），变更方向错误，已拦截。');
  }
  if (eff.partialRevoke) {
    if (posBranch && !posHead) {
      if (beforeBranches) {
        const removed = [...beforeBranches].filter(b => !afterBranches?.has(b));
        const added = [...(afterBranches || [])].filter(b => !beforeBranches.has(b));
        if (removed.includes('0')) {
          stop('任务仅要求撤销分会管理员权限，禁止移除原有总会（branchId=0）身份，已拦截。');
        }
        if (!removed.some(b => b !== '0')) {
          stop('任务要求撤销分会管理员权限，但提交的 identityList 未移除任何原有分会（branchId>0）身份，已拦截。');
        }
        if (added.length > 0) {
          stop(`撤销分会管理员权限任务不应新增其他分支身份（新增分支：${added.join(',')}），已拦截。`);
        }
      }
    } else if (posHead && !posBranch) {
      if (afterBranches?.has('0')) {
        stop('任务要求撤销总会（branchId=0）管理员权限，但提交的身份中仍包含 branchId=0，已拦截。');
      }
      if (!afterBranches || ![...afterBranches].some(b => b !== '0')) {
        stop('仅撤销总会管理员权限并保留分会身份时，提交的 identityList 必须保留至少一个分会（branchId>0）。');
      }
      if (beforeBranches) {
        const removed = [...beforeBranches].filter(b => !afterBranches.has(b));
        if (removed.some(b => b !== '0')) {
          stop(`任务仅要求撤销总会管理员权限，禁止移除原有分会身份（${removed.filter(b => b !== '0').join(',')}），已拦截。`);
        }
      }
    }
  } else {
    if (posBranch && !posHead) {
      if (!afterBranches || ![...afterBranches].some(b => b !== '0')) {
        stop('任务要求设置为分会/分支管理员，但提交的分支仅包含总会（branchId=0）或缺少有效分会编号（branchId>0），已拦截。');
      }
    }
    if (posHead && !posBranch) {
      if (!afterBranches || !afterBranches.has('0')) {
        stop('任务要求设置为总会管理员，但提交的分支未包含总会（branchId=0），已拦截。');
      }
    }
  }
  if (beforeBranches && afterBranches) {
    const beforeArr = [...beforeBranches].sort();
    const afterArr = [...afterBranches].sort();
    const removed = beforeArr.filter(b => !afterBranches.has(b));
    const added = afterArr.filter(b => !beforeBranches.has(b));
    const kept = afterArr.filter(b => beforeBranches.has(b));
    const diffParts = [
      removed.length ? `移除分支 ${removed.join(',')}` : null,
      added.length ? `新增分支 ${added.join(',')}` : null,
      kept.length ? `保留分支 ${kept.join(',')}` : null,
    ].filter(Boolean);
    return `；原分支=[${beforeArr.join(',')}] -> 变更后=[${afterArr.join(',')}]${diffParts.length ? `（${diffParts.join('，')}）` : ''}`;
  }
  return '';
}

const SLIDE_TYPE_LABELS = { '0': '小程序首页', '1': '官网首页', '2': '小程序活动' };
// C4: match carousel destination slots directly so article subjects containing "活动" (e.g. "活动新闻") never mask 小程序首页轮播.
const MINIAPP_HOME_SLOT_RE = /小程序首页(?:轮播)?|(?<!官网)首页轮播/;
const MINIAPP_ACTIVITY_SLOT_RE = /小程序活动(?:页|频道)?轮播|小程序活动(?:页|频道)|活动(?:页|频道)?轮播|(?:放到|发到|加到|加入|添加到|上)小程序活动(?=$|[，。！])/;

// C4, C13: enforce direction-aligned payStatus on polymorphic offline payment audit endpoints (PayNotifyServiceImpl#L2337 & tranBuss.vue#L439: 1=确认到账, -4=驳回修改, -3=终止).
const OFFLINE_PAY_STATUS_LABELS = { '1': '确认到账', '-4': '驳回修改', '-3': '终止' };
function verifyOfflinePayStatus({ entry, params, intent, intentSpec }) {
  if (!entry || (entry.id !== 'pay_notify.updateOfflinePay' && entry.id !== 'pay_notify.batchAuditOfflinePay')) return;
  const raw = params?.payStatus;
  const ps = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!Object.hasOwn(OFFLINE_PAY_STATUS_LABELS, ps)) {
    stop(`${entry.id} 必须传合法 payStatus：1=确认到账、-4=驳回修改、-3=终止（当前值：${ps || '空'}）。`);
  }
  if (intentSpec?.direction) {
    const dirMap = { confirm_paid: '1', reject_for_edit: '-4', terminate: '-3' };
    if (Object.hasOwn(dirMap, intentSpec.direction) && ps !== dirMap[intentSpec.direction]) {
      stop(`intentSpec.direction="${intentSpec.direction}" 要求 payStatus=${dirMap[intentSpec.direction]}（${OFFLINE_PAY_STATUS_LABELS[dirMap[intentSpec.direction]]}），与提交的 payStatus=${ps}（${OFFLINE_PAY_STATUS_LABELS[ps]}）冲突，已拦截。`);
    }
  }
  const rawPos = intent?.positiveText || '';
  if (!rawPos) return;
  // Strip past-state participial modifiers like "驳回的对公转账" before determining target action direction.
  const pos = rawPos.replace(/(?:之前|先前|此前|上次|已|被)?驳回(?:过)?的/g, '');
  const wantsConfirm = /(?:确认|核准|审核通过|通过|标记为?已|设为已|改为已).{0,10}(?:到账|支付|付款|收款|缴费)|已到账|已支付|确认到账|审核通过/.test(pos);
  const wantsReject = /驳回|打回|退回修改|退回重填|拒绝|不通过|没收到钱|未收到.{0,8}重新上传|重新上传凭证|重传凭证/.test(pos);
  const wantsTerminate = /终止|作废|关闭订单|标记未到账/.test(pos);
  const hitCount = [wantsConfirm, wantsReject, wantsTerminate].filter(Boolean).length;
  if (hitCount > 1) {
    stop('线下支付审核任务同时命中多种相反审核方向（确认到账/驳回修改/终止），已拦截写入，请拆分为单一明确操作或使用单义工作流 workflow.offline_pay.*。');
  }
  if (wantsConfirm && ps !== '1') {
    stop(`任务要求确认线下支付已到账/审核通过（payStatus=1），禁止传相反状态 payStatus=${ps}（${OFFLINE_PAY_STATUS_LABELS[ps]}），建议改用 workflow.offline_pay.confirm。`);
  }
  if (wantsReject && ps !== '-4') {
    stop(`任务要求驳回对公转账/线下支付（payStatus=-4），禁止传相反状态 payStatus=${ps}（${OFFLINE_PAY_STATUS_LABELS[ps]}），建议改用 workflow.offline_pay.reject_for_edit 或 pay_notify.reject。`);
  }
  if (wantsTerminate && ps !== '-3') {
    stop(`任务要求终止对公转账/线下支付订单（payStatus=-3），禁止传相反状态 payStatus=${ps}（${OFFLINE_PAY_STATUS_LABELS[ps]}），建议改用 workflow.offline_pay.terminate。`);
  }
}

// C4, C13: AdminFormController.isRequired#L259 defaults omitted `required` to "1" (true); require explicit boolean and verify direction against task.
function verifyFormFieldToggle({ entry, params, intent }) {
  if (!entry || entry.id !== 'form.isRequired') return;
  const raw = params?.required;
  const s = raw === undefined || raw === null ? '' : String(raw).trim().toLowerCase();
  const isTrue = raw === true || raw === 1 || s === 'true' || s === '1';
  const isFalse = raw === false || raw === 0 || s === 'false' || s === '0';
  if (!isTrue && !isFalse) {
    stop('form.isRequired 必须显式传布尔参数 required（true=必填，false=取消必填）；漏传时后端默认开启必填(1)，已拦截。');
  }
  const pos = intent?.positiveText || '';
  if (!pos) return;
  const wantsOff = /(?:去掉|取消|关闭|移除|解除|撤掉|删掉|非必填|选填|不必填|不是必填|不强制)/.test(pos);
  const wantsOn = !wantsOff && /(?:设为|设成|设置为|改为|改成|开启|打开).{0,8}(?:必填|强制填写)/.test(pos);
  if (wantsOff && isTrue) {
    stop('任务要求取消/去掉必填，禁止传 required=true（请传 required=false）。');
  }
  if (wantsOn && isFalse) {
    stop('任务要求设为必填，禁止传 required=false（请传 required=true）。');
  }
}

function assertFacetCompatible(entry, intent, found) {
  if (!entry || !intent) return;
  // C4: independently block field-deletion endpoints whenever the task mutates a field attribute (e.g. "去掉必填限制/校验"), regardless of discovery ranking.
  if (['form.delete', 'form.deleteByFieldName', 'form.deleteApplyField'].includes(entry.id) && intent.isFieldAttributeMutation) {
    stop(`任务仅调整字段属性（如取消必填/可见/可编辑/可导出限制或校验），禁止调用字段删除接口 ${entry.id}；请改用对应属性接口（如 form.isRequired / form.onShow / form.editable / form.canExport）。`);
  }
  const ef = deriveFacets(entry);
  // C4, C13: an explicit request to enable must not execute a disable-only operation, or vice versa.
  const transition = switchDirection(intent.positiveText);
  if (transition && entry.evidence?.sourceChecked && ef.actions.includes('status')
      && switchDirection(entry.summary) === -transition) stop('操作的启停方向与任务要求相反，已拦截。');
  if (intent.actor === 'admin' && ef.actor === 'mms') {
    stop(`当前任务属于协会后台管理操作，禁止调用申请人端（mms）接口 ${entry.id}。`);
  }
  if (intent.action === 'import' && ef.action === 'export') {
    stop(`任务要求执行导入操作，禁止调用导出接口 ${entry.id}。`);
  }
  if (intent.action === 'export' && ef.action === 'import') {
    stop(`任务要求执行导出操作，禁止调用导入接口 ${entry.id}。`);
  }
  if (intent.action === 'audit' && ['submit', 'export', 'notify'].includes(ef.action)) {
    stop(`任务为提交评审/审核意见，禁止调用提醒、导出或申请人提交接口 ${entry.id}。`);
  }
  if (intent.action === 'delete' && !ef.actions?.includes('delete') && ['create', 'export', 'import', 'notify'].includes(ef.action)) {
    stop(`任务为删除/移除操作，与接口 ${entry.id} 的操作方向冲突。`);
  }
  if (intent.action === 'create' && !ef.actions?.includes('create') && ['delete', 'export'].includes(ef.action)) {
    stop(`任务为新增/创建操作，与接口 ${entry.id} 的操作方向冲突。`);
  }
  if (intent.action === 'template' && ef.action !== 'template') {
    stop(`任务为下载导入模板，禁止调用非模板接口 ${entry.id}。`);
  }
  if (intent.channel === 'miniapp' && ef.channel === 'web') {
    stop(`任务指定小程序渠道，禁止调用官网接口 ${entry.id}。`);
  }
  if (intent.adminKind === 'company' && entry.id.startsWith('chamber_admin.')) {
    stop(`单位/企业管理员任务禁止调用协会后台管理员接口 ${entry.id}。`);
  }
  if (intent.adminKind === 'association' && entry.id === 'user.manage.changeCompanyAdmin') {
    stop('协会后台管理员任务禁止调用单位管理员接口 user.manage.changeCompanyAdmin。');
  }
  if (entry.id === 'infoApp.homeSlide.add' && (/视图轮播|同步到官网|官网视图/.test(intent.positiveText) || (found?.routed && found.items?.[0]?.id === 'infoApp.web.addArticleToViewCarousel'))) {
    stop('同步文章到官网视图轮播模块须使用 infoApp.web.addArticleToViewCarousel，禁止改用普通首页轮播接口 infoApp.homeSlide.add。');
  }
  // C4: fail-closed when negated clauses explicitly forbid this operation's action type without a positive write request for the same action.
  if (ef.action && intent.forbiddenActions?.has(ef.action) && !intent.positiveActions?.has(ef.action)) {
    stop(`任务明确禁止执行该类写操作（${ef.action}），已拦截接口 ${entry.id}。`);
  }
  const top = found?.items?.[0];
  if (top?.evidence?.routeStatus === 'frontend-only' && top.evidence?.frontendUsage?.alternative?.relation !== 'current' && top.id !== entry.id) {
    stop(`该任务对应的前端入口 ${top.id} 在当前后端未匹配且无确认替代接口，禁止改用 ${entry.id}。`);
  }
  // C4, C13: enforce structured catalog distinguish.excludeWhen rules directly at write execution time to block cross-object and opposite-direction writes (e.g. photo-wall time on signup-close, markAvoided on continue-extract, reject on confirm-paid).
  const dist = entry.distinguish || entry.evidence?.distinguish;
  if (dist && intent.positiveText) {
    const pos = intent.positiveText;
    const preferHit = (dist.preferWhen || []).some(p => new RegExp(p, 'i').test(pos));
    const excludeHit = (dist.excludeWhen || []).some(p => new RegExp(p, 'i').test(pos));
    if (excludeHit && !preferHit) {
      const altHint = (dist.alternatives || []).map(a => `${a.op}（${a.when}）`).join(' / ');
      stop(`任务意图与接口 ${entry.id} 的适用范围冲突（${entry.distinguishFrom || entry.evidence?.distinguishFrom || '业务对象或操作方向不匹配'}）${altHint ? `；请核对是否应改用 ${altHint}` : ''}。`);
    }
  }
}

// C4, C5: resolve and enforce typed targetHandle / personHandle bindings directly on xhy_write when provided.
function resolveWriteHandles({ entry, path, params, request, ctx, ledger }) {
  const intentSpec = request?.intentSpec && typeof request.intentSpec === 'object' ? request.intentSpec : null;
  let boundBeforeReadId = request.beforeReadId;
  let boundPersonReadId = request.personReadId;
  let targetHandleObj = null;

  if (request.targetHandle) {
    let allowedKinds = null;
    if (entry?.id === 'form.delete') {
      if (request.formId || intentSpec?.scope === 'single_form') allowedKinds = ['business_form_field', 'form_field'];
      else if (request.poolKey || intentSpec?.scope === 'global_pool') allowedKinds = ['pool_field', 'form_field'];
      else allowedKinds = ['pool_field', 'business_form_field', 'form_field'];
    } else if (entry?.id === 'form.deleteByFieldName') {
      allowedKinds = ['business_form_field', 'form_field'];
    } else if (entry?.id === 'form.deleteApplyField') {
      allowedKinds = intentSpec?.applyType === 'expert' ? ['expert_apply_field']
        : intentSpec?.applyType === 'offer' ? ['offer_apply_field']
        : ['expert_apply_field', 'offer_apply_field'];
    } else if (entry?.id === 'chamber_admin.updateAdmin') {
      allowedKinds = (params.isAdmin === 0 || params.isAdmin === '0' || intentSpec?.direction === 'revoke_all' || intentSpec?.direction === 'revoke_partial')
        ? ['assoc_admin']
        : ['assoc_admin', 'person_user'];
    } else if (entry?.id === 'user.manage.changeCompanyAdmin') {
      allowedKinds = ['company'];
    } else if (entry?.id === 'process.saveGroupUser') {
      allowedKinds = ['approval_group'];
    } else if (entry?.id === 'infoApp.homeSlide.online' || entry?.id === 'infoApp.homeSlide._id_.delete') {
      allowedKinds = intentSpec?.channel === 'miniapp_home' ? ['miniapp_home_slide']
        : intentSpec?.channel === 'miniapp_activity' ? ['miniapp_activity_slide']
        : intentSpec?.channel === 'web_home' ? ['web_home_slide']
        : ['miniapp_home_slide', 'miniapp_activity_slide', 'web_home_slide', 'home_slide'];
    }
    const res = ledger.resolveHandle(request.targetHandle, ctx.target, allowedKinds);
    if (!res.ok) {
      if (res.reason === 'HANDLE_TYPE_MISMATCH') {
        stop(`targetHandle 类型不匹配：收到 ${res.actualKind}，本操作仅接受 ${allowedKinds.join(' / ')}。`);
      }
      if (res.reason === 'RECEIPT_EXPIRED_OR_STALE') {
        stop('targetHandle 对应的查询回执已过期、被消费或目标对象已被修改，请重新查询最新数据。');
      }
      stop('无效或不存在的 targetHandle，请使用同身份 xhy_read 返回的 handles。');
    }
    targetHandleObj = res.object;
    if (boundBeforeReadId && String(boundBeforeReadId) !== res.receipt.readReceiptId) {
      stop('targetHandle 与 beforeReadId 指向不同的查询回执，已拦截。');
    }
    boundBeforeReadId = res.receipt.readReceiptId;
    // C4: enforce exact wire-ID equality between the resolved typed handle and final request target.
    if (entry?.id === 'infoApp.homeSlide._id_.delete') {
      const pathId = id(path.split('/').at(-2));
      if (pathId !== targetHandleObj.id) stop(`targetHandle 目标编号（${targetHandleObj.id}）与请求路径编号（${pathId}）不一致，已拦截。`);
    } else if (entry?.id === 'form.delete' || entry?.id === 'form.deleteApplyField' || entry?.id === 'infoApp.homeSlide.online') {
      if (id(params.id) !== targetHandleObj.id) stop(`targetHandle 目标编号（${targetHandleObj.id}）与 params.id（${params.id}）不一致，已拦截。`);
    } else if (entry?.id === 'form.deleteByFieldName') {
      if (id(params.formId) !== targetHandleObj.meta?.formId) stop(`targetHandle 所属表单（${targetHandleObj.meta?.formId}）与 params.formId（${params.formId}）不一致，已拦截。`);
    } else if (entry?.id === 'chamber_admin.updateAdmin') {
      if (id(params.userId) !== targetHandleObj.id) stop(`targetHandle 人员编号（${targetHandleObj.id}）与 params.userId（${params.userId}）不一致，已拦截。`);
    } else if (entry?.id === 'user.manage.changeCompanyAdmin') {
      if (id(params.companyId) !== targetHandleObj.id) stop(`targetHandle 单位编号（${targetHandleObj.id}）与 params.companyId（${params.companyId}）不一致，已拦截。`);
    } else if (entry?.id === 'process.saveGroupUser') {
      if (id(params.groupId) !== targetHandleObj.id) stop(`targetHandle 审批组编号（${targetHandleObj.id}）与 params.groupId（${params.groupId}）不一致，已拦截。`);
    }
  }

  if (request.personHandle && entry?.id === 'user.manage.changeCompanyAdmin') {
    const res = ledger.resolveHandle(request.personHandle, ctx.target, ['person_user', 'assoc_admin']);
    if (!res.ok) {
      if (res.reason === 'HANDLE_TYPE_MISMATCH') {
        stop(`personHandle 类型不匹配：收到 ${res.actualKind}，接任单位管理员仅接受 person_user / assoc_admin 句柄（不可传 member 句柄）。`);
      }
      stop('无效或已失效的 personHandle，请重新查询接任人员。');
    }
    if (id(params.userId) !== res.object.id) {
      stop(`personHandle 人员编号（${res.object.id}）与 params.userId（${params.userId}）不一致，已拦截。`);
    }
    if (boundPersonReadId && String(boundPersonReadId) !== res.receipt.readReceiptId) {
      stop('personHandle 与 personReadId 指向不同的查询回执，已拦截。');
    }
    boundPersonReadId = res.receipt.readReceiptId;
  }

  return { boundBeforeReadId, boundPersonReadId, targetHandleObj };
}

export async function verifyTarget({ spec, params, ctx, ledger, catalog, request, fetchLive }) {
  if (request[safeWorkflowWrite]) return null;
  const { task, configReadId, requestApproval, signal } = request;
  const intentSpec = request?.intentSpec && typeof request.intentSpec === 'object' ? request.intentSpec : null;
  const path = spec.routePath.replace(/^\/admin\//, '/').replace(/\/+/g, '/').replace(/\/$/, '');
  const actual = spec.service === 'admin' || spec.service === 'super-admin-path' || spec.routePath.startsWith('/admin/')
    ? catalog.lookup({ path, method: spec.method, service: 'admin' }) : spec.entry;
  const entry = actual ?? spec.entry;
  // C10: direct writes to website public settings or modules must go through local-preview workflows or snapshot restore.
  if (SITE_PREVIEW_OPS.has(entry?.id)) {
    if (request[sitePreviewWrite]) return;
    throw Object.assign(
      new Error(`禁止直接通过 xhy_write 调用 ${entry.id} 修改官网配置或模块。请先用 workflow.site.local_preview 本地预览并看图精修，再通过 workflow.site.public_update、workflow.site.custom_module_save 或 workflow.site.compose_apply 写入后台。`),
      { code: 'LOCAL_PREVIEW_REQUIRED' },
    );
  }
  const { boundBeforeReadId: beforeReadId, boundPersonReadId: effectivePersonReadId, targetHandleObj } = resolveWriteHandles({
    entry, path, params, request, ctx, ledger,
  });
  const rule = entry && writeRequirements(entry, params);
  const intent = typeof task === 'string' ? analyzeIntent(task) : null;
  // C4, C5: fail-closed global write gate — block fully negated tasks, read-only/interrogative queries, and mixed negated tasks lacking any positive write action.
  if (intent?.fullyNegated) stop('任务为否定或禁止执行语句，已拦截写操作。');
  if (intent?.hasReadOnlyPositive || intent?.isReadOnlyQuery) stop('任务意图为只读查询或核查，已拦截写操作。');
  if (intent?.negatedText && !intent.hasPositiveWriteAction) stop('任务包含禁止/否定约束且缺少明确正向写指令，已拦截写操作。');
  // C4, C13: enforce payStatus and form.isRequired boolean direction BEFORE distinguish checks so opposite or omitted defaults are always caught deterministically.
  verifyOfflinePayStatus({ entry, params, intent, intentSpec });
  verifyFormFieldToggle({ entry, params, intent });
  const found = typeof task === 'string' && catalog.find({query:task,limit:3});
  if (found?.readOnly) stop('只读核查任务不能执行写操作。');
  // C4, C5: independently verify actor, action direction, channel, and unmatched-route constraints on ALL writes.
  if (intent) assertFacetCompatible(entry, intent, found);
  // C4, C5, C16: hold the same association/page lock for direct and workflow requests until the ledger is settled.
  if (entry?.id === 'super.chamber.getWxCode') {
    if (found?.fieldGuide || found?.routed && !found.items.some(item => item.id === entry.id)) stop('待生成的小程序码与业务任务不一致。');
    if (intent?.negatedText || intent?.forbiddenActions.has('create')) stop('任务中包含禁止生成的要求。');
    const reservation = {
      ownerToken: crypto.randomUUID(),
      scopeKey: ledger.computeKey({ service: spec.service, shId: ctx.target.shId, path: spec.routePath, method: spec.method, params }),
    };
    if (!ledger.reserveWriteReceipt(reservation).ok) stop('正在为该协会生成同一页面的二维码，请等待已有请求完成。');
    return reservation;
  }
  if (!rule && !/\/(?:batch)?(?:delete|remove)/i.test(path)) {
    if (found?.routed && found.items[0]?.path !== entry?.path) stop('待执行接口与业务任务不一致。');
    if (found?.fieldGuide && found.items[0]?.path !== entry?.path) stop('待执行接口与字段任务不一致。');
    if (task && /删除|移除/.test(intent?.positiveText || '') && writeRequirements(entry ?? {})) stop('操作参数与删除任务不一致。');
    // C4, C5, C13: tiered write risk confirmation — gate ONLY on source-verified external_notify sideEffects (never loose action/word regexes) and mixed-negation writes.
    const sideEffects = entry?.sideEffects || entry?.evidence?.sideEffects || [];
    const riskReasons = [];
    if (sideEffects.includes('external_notify')) riskReasons.push('经源码核实存在外发通知/短信/消息副作用');
    if (intent?.negatedText) riskReasons.push(`任务含禁止/保留约束（${intent.negatedText}）`);
    if (riskReasons.length) {
      const keys = Object.entries(params || {}).filter(([k, v]) => /ids?$/i.test(k) && /^\d+(,\d+)*$/.test(String(v)));
      const keyStr = keys.length ? ' ' + keys.map(([k, v]) => `${k}=${v}`).join(' ') : '';
      const reason = redact(`协会 ${ctx.target.shId} 分会 ${ctx.target.branchId} 管理员 ${ctx.target.adminId}，${entry?.summary || path}${keyStr}（${riskReasons.join('；')}）。请核对操作范围后确认执行。`);
      const approved = isHostApproved(await requestApproval?.({ reason, signal }));
      if (!approved) stop('未取得操作确认，本次未执行。');
    }
    return null;
  }
  if (!entry || spec.service !== entry.service || spec.method !== entry.method) stop('此操作须使用已核实的服务和操作 ID。');
  const issue = rule?.object === '待颁发证书';
  const groupSave = entry.id === 'process.saveGroupUser';
  const adminUpdate = entry.id === 'chamber_admin.updateAdmin';
  const companyAdminUpdate = entry.id === 'user.manage.changeCompanyAdmin';
  const slideAdd = entry.id === 'infoApp.homeSlide.add';
  const slideOnline = entry.id === 'infoApp.homeSlide.online';
  const slideDelete = entry.id === 'infoApp.homeSlide._id_.delete';
  const formDeleteByName = entry.id === 'form.deleteByFieldName';
  const applyFieldDelete = entry.id === 'form.deleteApplyField';
  if (adminUpdate && intent?.adminKind !== 'association') {
    stop('修改协会后台管理员权限须在 task 中明确协会后台管理员目标；单位/企业管理员请使用 user.manage.changeCompanyAdmin。');
  }
  if (companyAdminUpdate && intent?.adminKind !== 'company') {
    stop('更换单位/企业管理员须在 task 中明确单位/企业管理员目标；协会后台管理员请使用 chamber_admin.updateAdmin。');
  }
  const verb = issue ? /颁发|发证/
    : groupSave ? GROUP_MUTATION_RE
    : adminUpdate ? /新增|新建|创建|添加|修改|编辑|更新|保存|设为|设置为|指定为|升级为|任命为|变成|变为|改为|改成|换成|转为|授予|赋予|赋权|授权|取消|撤销|移除|解除|去掉|收回|停用/
    : companyAdminUpdate ? /更换|修改|编辑|更新|设为|设置为|指定为|改成|换成|变成|变为|改为|变更/
    : slideAdd ? /新增|添加|发到|放到|加入|推送|同步|上/
    : slideOnline ? /撤下|下线|上线|上架|启用|停用|关闭|开启|隐藏|展示|恢复|移除|删除/
    : slideDelete ? /删除|删掉|删去|彻底移除|永久删除|清除/
    : formDeleteByName ? /取消勾选|删除|移除|删掉|删去|去掉/
    : applyFieldDelete ? /删除|移除|删掉|删去|去掉/
    : /删除|移除|取消勾选|删掉|删去|去掉|只删|仅删|清空|清除|撤销/;
  // C4, C5: test action verbs strictly against positiveText, never falling back to negated raw text.
  if (typeof task !== 'string' || !intent?.positiveText || !verb.test(intent.positiveText)) {
    stop('请提供明确正向操作目标的业务原话 task，并先用 xhy_find 核对。');
  }
  const selected = found.items[0];
  const slideRouteMatched = (slideOnline || (slideDelete && /删除|删掉|删去|彻底移除|永久删除|清除/.test(intent.positiveText)))
    && found.items.some(i => i.id === entry.id && i.effect !== 'read');
  if (!slideAdd && !slideRouteMatched && (!selected || selected.effect === 'read' || selected.path !== entry.path || selected.service !== entry.service || selected.method !== entry.method)) {
    stop('任务与待执行操作不符，请重新核对业务对象和操作范围。');
  }
  const batch = /批量|多个|多条|多篇|一批|全部/.test(intent.positiveText);
  const bulk = rule?.scope ? rule.scope === 'batch' : /批量|batch/i.test(entry.summary + path);
  if (!['group', 'admin', 'company_admin', 'slide', 'slide_online', 'slide_delete', 'form_delete_by_name', 'apply_field_delete'].includes(rule?.scope) && bulk !== batch) {
    stop('单条与批量范围不符，请明确目标范围。');
  }
  const get = (key, op) => {
    const rec = ledger.getVerifiedReadReceipt(key, ctx.target);
    const source = catalog.lookup({op});
    if (!rec || rec.target.service !== ctx.target.service || rec.routePath !== source.path || rec.method !== source.method) {
      stop('请先用同一协会、分会和管理员身份执行 '+op+'，提供最新未消费的查询回执。');
    }
    return rec;
  };
  let detail = '';
  let reservation = null;
  let postApprovalLiveCheck = null;
  const ownerToken = crypto.randomUUID();
  // C4, C5: keep read-receipt verification strictly per-identity, but lock write concurrency by association-level business object (shId + objectId).
  const writeScopePrefix = `${ctx.target.service}:${ctx.target.shId}`;
  const reserve = (readReceiptId, scopeKey) => {
    const res = ledger.reserveWriteReceipt({ readReceiptId, scopeKey, ownerToken });
    if (!res.ok) {
      stop(res.reason === 'SCOPE_IN_FLIGHT' || res.reason === 'RECEIPT_IN_FLIGHT'
        ? '该查询回执或目标对象正在等待确认/写入中，请等待前序写入完成后重新查询最新数据再提交。'
        : '查询回执已被消费或失效，请重新查询最新数据后再提交。');
    }
    reservation = { readReceiptId, scopeKey, ownerToken };
  };
  if (groupSave) {
    // C4, C5: backend reads users[].userId exclusively; reject entries missing userId so diff and backend cannot diverge.
    if (params.users !== undefined) {
      if (!Array.isArray(params.users)) stop('users 必须为完整组员数组。');
      for (const u of params.users) {
        if (!u || typeof u !== 'object' || u.userId === undefined || u.userId === null || String(u.userId).trim() === '') {
          stop('审批组成员 users[] 每项必须传有效 userId（后端按 userId 保存，不接受仅传 id）。');
        }
        id(u.userId);
      }
    }
    if (params.groupId == null || String(params.groupId).trim() === '') {
      const compactPos = intent.positiveText;
      if (!GROUP_CREATE_RE.test(compactPos) || GROUP_EXISTING_HINT_RE.test(compactPos)) {
        stop('修改已有审批组或向审批组增删成员必须先查 process.userGroupList / process.groupDetail 提供 groupId 和最新 beforeReadId，不能省略 groupId 新建审批组。');
      }
      return null;
    }
    const receipt = get(beforeReadId, rule.source);
    const gid = id(params.groupId);
    if (String(receipt.params?.id ?? '') !== gid) stop('process.groupDetail 回执与待修改审批组 groupId 不一致。');
    reserve(beforeReadId, `${writeScopePrefix}:process.saveGroupUser:${gid}`);
    const beforeSnap = canonicalApprovalGroupSnapshot(receipt.data);
    if (!beforeSnap) {
      ledger.releaseWriteReceipt(reservation);
      stop('未从 process.groupDetail 回执取得原组员列表。');
    }
    const submitted = Array.isArray(params.users) ? params.users : [];
    const submittedIds = new Set(submitted.map(u => String(u.userId)));
    const existingIds = beforeSnap.ids;
    const existingSet = new Set(existingIds);
    const removed = existingIds.filter(uid => !submittedIds.has(uid)).length;
    const change = submitted.length === 0 && existingIds.length > 0
      ? '，将清空全部原组员'
      : removed > 0 ? `，将移除 ${removed} 名原组员` : '';
    detail = ` 审批组 ${gid}（原组员 ${existingIds.length} 人，本次提交 ${submitted.length} 人${change}）`;
    // C4, C5: right after user approval (inside the lock, immediately before dispatch), re-fetch live groupDetail full snapshot (groupName + userId + isLeader + isChecker) so external web-console mutations are NEVER silently overwritten.
    if (typeof fetchLive === 'function') {
      postApprovalLiveCheck = async () => {
        const liveRes = await fetchLive('process.groupDetail', { id: gid });
        const postSnap = canonicalApprovalGroupSnapshot(liveRes?.data);
        if (!postSnap) {
          stop(`提交前实时复核失败：未从线上 process.groupDetail 取得审批组 ${gid} 的有效成员列表，已中止保存以防覆盖原有成员。`);
        }
        if (postSnap.digest !== beforeSnap.digest) {
          const postSet = new Set(postSnap.ids);
          const extAdded = postSnap.ids.filter(uid => !existingSet.has(uid));
          const extRemoved = existingIds.filter(uid => !postSet.has(uid));
          const roleChanged = postSnap.members
            .filter(m => {
              const prev = beforeSnap.byId.get(m.userId);
              return prev && (prev.isLeader !== m.isLeader || prev.isChecker !== m.isChecker);
            })
            .map(m => m.userId);
          const parts = [
            postSnap.groupName !== beforeSnap.groupName ? `组名变更「${beforeSnap.groupName}」->「${postSnap.groupName}」` : '',
            extAdded.length ? `+外部新增[${extAdded.join(',')}]` : '',
            extRemoved.length ? `-外部移除[${extRemoved.join(',')}]` : '',
            roleChanged.length ? `成员[${roleChanged.join(',')}]组长/审核权限变更` : '',
          ].filter(Boolean);
          stop(`审批组 ${gid} 线上状态已发生外部变更（${parts.join('，')}），为防覆盖外部新增或修改已中止保存，请重新查询最新名单后再提交（或改用 workflow.approval_group.add_members / remove_members）。`);
        }
      };
    }
  } else if (adminUpdate) {
    // C4: evaluate revocation/partial-removal first; backend ChamberAdminServiceImpl.updateAdmin#L50 strictly requires params.userId (never params.id alone).
    const eff = resolveEffectiveAdminIdentities(params, intent);
    const uid = id(params.userId);
    const rec = ledger.getVerifiedReadReceipt(beforeReadId, ctx.target);
    const requireExistingAdminList = eff.revoked || eff.partialRevoke;
    const allowedOpIds = requireExistingAdminList
      ? ['chamber_admin.adminList']
      : ['chamber_admin.adminList', 'user.manage.getPersonList', 'user.findMemberUsers'];
    const allowedOps = allowedOpIds.map(op => catalog.lookup({ op })).filter(Boolean);
    const matchedSource = rec && allowedOps.find(src => rec.target.service === ctx.target.service && rec.method === src.method && pathMatchesEntry(src, rec.routePath));
    if (!matchedSource) {
      stop(requireExistingAdminList
        ? '撤销协会后台管理员或移除其部分分会身份必须先用同一身份查询 chamber_admin.adminList 核实当前管理员记录，并提供最新 beforeReadId。'
        : '修改或授予协会后台管理员权限前，请先用同一身份查询 chamber_admin.adminList、user.manage.getPersonList 或 user.findMemberUsers(type!=2) 并提供最新 beforeReadId。');
    }
    if (matchedSource.id === 'user.findMemberUsers' && Number(rec.params?.type) === 2) {
      stop('user.findMemberUsers(type=2) 返回的是单位列表而非人员列表，请传 type!=2（如 type=0）查询人员。');
    }
    const rows = rowsOf(rec.data);
    const rowUserId = r => {
      if (!r || typeof r !== 'object') return '';
      if (matchedSource.id === 'user.findMemberUsers') return String(r.userId ?? r.id ?? '').trim();
      if (Object.hasOwn(r, 'userId')) return r.userId == null ? '' : String(r.userId).trim();
      return r.id == null ? '' : String(r.id).trim();
    };
    const matchedAdminRow = Array.isArray(rows) ? rows.find(r => rowUserId(r) === uid) : null;
    if (!matchedAdminRow) {
      stop(requireExistingAdminList
        ? `目标 userId=${uid} 不在当前协会管理员列表 chamber_admin.adminList 回执中，禁止执行撤销或身份移除操作。`
        : '目标 userId 不在查询回执中，请先核对人员或管理员列表。');
    }
    const diffSummary = verifyAdminIdentityDiff({ beforeRow: matchedAdminRow, eff, intent, intentSpec });
    reserve(beforeReadId, `${writeScopePrefix}:chamber_admin.updateAdmin:${uid}`);
    detail = ` 协会后台管理员 userId=${uid}（${eff.summary}${diffSummary}）`;
  } else if (companyAdminUpdate) {
    // C4: verify BOTH companyId (from user.manage.getCompanyList) and real userId (from user.findMemberUsers(type!=2) / user.getMemberUsers [XhyUser.id] / getPersonList / memberList.userId, never MemberListItem.id/memberId).
    const cid = id(params.companyId);
    const uid = id(params.userId);
    const compRec = get(beforeReadId, 'user.manage.getCompanyList');
    const compRows = rowsOf(compRec.data);
    const rowCompanyId = r => {
      if (!r || typeof r !== 'object') return '';
      if (Object.hasOwn(r, 'companyId')) return r.companyId == null ? '' : String(r.companyId).trim();
      return r.id == null ? '' : String(r.id).trim();
    };
    const compRow = Array.isArray(compRows) ? compRows.find(r => rowCompanyId(r) === cid) : null;
    if (!compRow) stop(`目标单位 companyId=${cid} 不在 user.manage.getCompanyList 查询回执中，请先核对目标单位。`);
    const curCompAdmin = compRow.adminUserId ?? compRow.userId;
    if (curCompAdmin !== undefined && curCompAdmin !== null && String(curCompAdmin).trim() === uid) {
      stop(`人员 userId=${uid} 已是目标单位 companyId=${cid} 的当前管理员，未发生变更，已拦截。`);
    }
    const personRec = ledger.getVerifiedReadReceipt(effectivePersonReadId, ctx.target);
    const allowedPersonOps = ['user.findMemberUsers', 'user.getMemberUsers', 'user.manage.getPersonList', 'user.memberList']
      .map(op => catalog.lookup({ op })).filter(Boolean);
    const matchedPerson = personRec && allowedPersonOps.find(src =>
      personRec.target.service === ctx.target.service && personRec.method === src.method && pathMatchesEntry(src, personRec.routePath));
    if (!matchedPerson) {
      stop('更换单位/企业管理员须同时提供同身份人员查询回执 personReadId（user.findMemberUsers(type!=2) / user.getMemberUsers / user.manage.getPersonList / user.memberList）以核对真实 userId。');
    }
    if (matchedPerson.id === 'user.findMemberUsers' && Number(personRec.params?.type) === 2) {
      stop('user.findMemberUsers(type=2) 返回的是单位列表而非人员列表，请传 type=0 重新查询接任人员。');
    }
    const personRows = rowsOf(personRec.data);
    // C4: MemberListItem.getId() returns memberId (NOT userId), while user.findMemberUsers(type!=2) and user.getMemberUsers return XhyUser whose user ID is row.id.
    const rowPersonUserId = r => {
      if (!r || typeof r !== 'object') return '';
      if (matchedPerson.id === 'user.memberList') {
        return r.userId == null ? '' : String(r.userId).trim();
      }
      if (matchedPerson.id === 'user.findMemberUsers' || matchedPerson.id === 'user.getMemberUsers') {
        return r.userId != null && String(r.userId).trim() !== '' ? String(r.userId).trim() : (r.id == null ? '' : String(r.id).trim());
      }
      if (Object.hasOwn(r, 'userId')) return r.userId == null ? '' : String(r.userId).trim();
      return r.id == null ? '' : String(r.id).trim();
    };
    const personRow = Array.isArray(personRows) ? personRows.find(r => rowPersonUserId(r) === uid) : null;
    if (!personRow) stop(`目标接任人员 userId=${uid} 不在 personReadId 人员查询回执的有效 userId 中（注意会员列表 id 为 memberId 而非 userId），请核对目标人员。`);
    reserve(beforeReadId, `${writeScopePrefix}:user.manage.changeCompanyAdmin:${cid}`);
    const compLabel = compRow.companyName || compRow.name || '';
    const personLabel = personRow.username || personRow.realName || personRow.name || '';
    detail = ` 单位管理员变更（单位 ${cid}${compLabel ? `「${compLabel}」` : ''}，接任人 userId=${uid}${personLabel ? `「${personLabel}」` : ''}）`;
  } else if (slideAdd) {
    // C4: verify slideType matches requested destination slot (0=miniapp home with mandatory articleId per AdminHomeSlideController#L145, 1=website home, 2=miniapp activity).
    const st = params.slideType === undefined || params.slideType === null ? '' : String(params.slideType).trim();
    if (!Object.hasOwn(SLIDE_TYPE_LABELS, st)) {
      stop('infoApp.homeSlide.add 必须显式传合法 slideType：0=小程序首页、1=官网首页、2=小程序活动。');
    }
    if (intentSpec?.channel) {
      const expectedMap = { miniapp_home: '0', web_home: '1', miniapp_activity: '2' };
      if (intentSpec.channel === 'web_view_carousel') {
        stop('intentSpec.channel="web_view_carousel" 必须使用 infoApp.web.addArticleToViewCarousel 或 workflow.carousel.publish，禁止调用 infoApp.homeSlide.add。');
      }
      if (Object.hasOwn(expectedMap, intentSpec.channel) && st !== expectedMap[intentSpec.channel]) {
        stop(`intentSpec.channel="${intentSpec.channel}" 要求 slideType=${expectedMap[intentSpec.channel]}，与提交的 slideType=${st} 冲突，已拦截。`);
      }
    }
    if (intent.channel === 'unknown') {
      stop('请先在 task 中明确轮播渠道（小程序首页 slideType=0、官网首页 slideType=1 或小程序活动 slideType=2）。');
    }
    if (intent.channel === 'both') {
      stop('单次 infoApp.homeSlide.add 仅能投放单一渠道；同时投放小程序与官网请分别执行（小程序用 infoApp.homeSlide.add 传 slideType=0/2，官网视图轮播用 infoApp.web.addArticleToViewCarousel）。');
    }
    if (intent.channel === 'miniapp') {
      if (st === '1') stop('任务指定小程序轮播，禁止传官网首页轮播参数 slideType=1（小程序首页请传 0，小程序活动请传 2）。');
      const wantsMiniHome = MINIAPP_HOME_SLOT_RE.test(intent.positiveText);
      const wantsMiniActivity = MINIAPP_ACTIVITY_SLOT_RE.test(intent.positiveText);
      if (wantsMiniHome && wantsMiniActivity) {
        stop('单次 infoApp.homeSlide.add 仅支持一个小程序轮播位，请分别提交小程序首页（slideType=0）与小程序活动（slideType=2）。');
      }
      if (wantsMiniHome && st !== '0') {
        stop('任务指定小程序首页轮播，slideType 必须为 0（不能传小程序活动 slideType=2）。');
      }
      if (wantsMiniActivity && st !== '2') {
        stop('任务指定小程序活动轮播，slideType 必须为 2（不能传小程序首页 slideType=0）。');
      }
      if (!wantsMiniHome && !wantsMiniActivity) {
        stop('任务仅提及小程序轮播，请明确目标是小程序首页轮播（slideType=0）还是小程序活动轮播（slideType=2）。');
      }
    } else if (intent.channel === 'web' && st !== '1') {
      stop('任务指定官网首页轮播，slideType 必须为 1（不能误传小程序 slideType=0/2）。');
    }
    if (st === '0') {
      if (params.articleId === undefined || params.articleId === null || String(params.articleId).trim() === '') {
        stop('小程序首页轮播（slideType=0）按后端要求必须传 articleId。');
      }
      id(params.articleId);
    }
    detail = ` 轮播渠道=${SLIDE_TYPE_LABELS[st]}（slideType=${st}${st === '0' ? `，articleId=${params.articleId}` : ''}）`;
  } else if (slideOnline || slideDelete) {
    // C4: bind strictly to the authoritative wire target (path {id} for /{id}/delete, params.id for /online), matching channel slideType and direction-aligned publishStatus.
    if (intent.channel === 'unknown' || intent.channel === 'both') {
      stop('请先在 task 中明确单一轮播渠道（小程序首页、小程序活动或官网首页），切勿跨渠道修改或删除轮播。');
    }
    let sid;
    if (slideDelete) {
      const pathId = id(path.split('/').at(-2));
      if (params.id !== undefined && params.id !== null && String(params.id).trim() !== '') {
        const bodyId = id(params.id);
        if (bodyId !== pathId) {
          stop(`请求路径中的轮播图编号（${pathId}）与 params.id（${bodyId}）不一致，确认目标与后端实际删除目标冲突，已拦截。`);
        }
      }
      sid = pathId;
    } else {
      sid = id(params.id);
    }
    const rec = ledger.getVerifiedReadReceipt(beforeReadId, ctx.target);
    const allowedSlideOps = ['infoApp.homeSlide.list', 'infoApp.homeSlide.detail'].map(op => catalog.lookup({ op })).filter(Boolean);
    const matchedSlide = rec && allowedSlideOps.find(src => rec.target.service === ctx.target.service && rec.method === src.method && pathMatchesEntry(src, rec.routePath));
    if (!matchedSlide) {
      stop('调整或删除轮播图前，请先用同一身份查询 infoApp.homeSlide.list 或 infoApp.homeSlide.detail 并提供最新 beforeReadId。');
    }
    const slideRows = Array.isArray(rec.data) ? rec.data : (rec.data && !Array.isArray(rec.data?.list) && !Array.isArray(rec.data?.rows) && rec.data.id != null ? [rec.data] : rowsOf(rec.data));
    const slideRow = Array.isArray(slideRows) ? slideRows.find(r => String(r?.id ?? '') === sid) : null;
    if (!slideRow) stop(`目标轮播图 id=${sid} 不在查询回执中，请先核对轮播列表。`);
    const rawSlideType = slideRow.slideType ?? rec.params?.slideType;
    const rowSlideType = rawSlideType === undefined || rawSlideType === null ? '' : String(rawSlideType).trim();
    if (intent.channel === 'miniapp') {
      if (rowSlideType === '1') stop('目标轮播图属于官网首页（slideType=1），禁止在小程序轮播任务中修改。');
      const wantsMiniHome = MINIAPP_HOME_SLOT_RE.test(intent.positiveText);
      const wantsMiniActivity = MINIAPP_ACTIVITY_SLOT_RE.test(intent.positiveText);
      if (wantsMiniHome && !wantsMiniActivity && rowSlideType && rowSlideType !== '0') {
        stop(`任务指向小程序首页轮播，但目标轮播图 slideType=${rowSlideType} 不匹配。`);
      }
      if (wantsMiniActivity && !wantsMiniHome && rowSlideType && rowSlideType !== '2') {
        stop(`任务指向小程序活动轮播，但目标轮播图 slideType=${rowSlideType} 不匹配。`);
      }
    } else if (intent.channel === 'web' && rowSlideType && rowSlideType !== '1') {
      stop(`任务指向官网首页轮播，但目标轮播图属于小程序（slideType=${rowSlideType}），禁止跨渠道修改。`);
    }
    let statusDesc = '删除';
    if (slideDelete && intentSpec?.direction && intentSpec.direction !== 'delete') {
      stop(`intentSpec.direction="${intentSpec.direction}" 非永久删除意图，禁止调用 infoApp.homeSlide._id_.delete。`);
    }
    if (intentSpec?.channel) {
      const expectedMap = { miniapp_home: '0', web_home: '1', miniapp_activity: '2' };
      if (Object.hasOwn(expectedMap, intentSpec.channel) && rowSlideType && rowSlideType !== expectedMap[intentSpec.channel]) {
        stop(`intentSpec.channel="${intentSpec.channel}" 与目标轮播图渠道 slideType=${rowSlideType} 不匹配，已拦截。`);
      }
    }
    if (slideOnline) {
      const ps = params.publishStatus === undefined || params.publishStatus === null ? '' : String(params.publishStatus).trim();
      if (ps !== '0' && ps !== '1') {
        stop('infoApp.homeSlide.online 必须传合法 publishStatus（0=下线/撤下，1=上线）。');
      }
      if (intentSpec?.direction === 'offline' && ps !== '0') {
        stop('intentSpec.direction="offline" 要求 publishStatus=0，与提交的 publishStatus=1 冲突，已拦截。');
      }
      if (intentSpec?.direction === 'online' && ps !== '1') {
        stop('intentSpec.direction="online" 要求 publishStatus=1，与提交的 publishStatus=0 冲突，已拦截。');
      }
      // C4: zero-regex state-aware no-op guard catches inverted online/offline toggles directly from live publishStatus.
      const curPs = slideRow.publishStatus !== undefined && slideRow.publishStatus !== null ? String(slideRow.publishStatus).trim() : '';
      if (curPs && curPs === ps) {
        stop(`目标轮播图 id=${sid} 当前状态已是${ps === '1' ? '已上线(1)' : '已下线(0)'}，本次提交未改变状态，疑似上下线方向写反，已拦截。`);
      }
      // C4: strip current-state participial modifiers ("正在展示的"/"展示中的"/"已下线的") and deferred future clauses ("过几天再上") before detecting target action; fail-closed on conflict.
      const actionText = intent.positiveText
        .replace(FUTURE_DEFERRED_RE, '')
        .replace(/(?:正在|当前|目前|已经?|处于|原本|本来)(?:展示|上线|上架|播放|显示|开启|启用|隐藏|下线|停用)中?的?/g, '')
        .replace(/(?:展示|上线|上架|播放|显示|启用)中的/g, '');
      const wantsOff = /撤下|下线|隐藏|先藏|藏起来|关闭|停用|取消展示|停止展示|不再展示|暂不展示|暂停展示|移除|删除/.test(actionText);
      const wantsOn = /(?:(?<!取消|停止|不再|不|暂不|暂停)展示|上线|上架|启用|开启|恢复)/.test(actionText);
      if (wantsOff && wantsOn) {
        stop('任务同时命中上线与下线方向词，目标状态冲突，已拦截写入。');
      }
      if (!wantsOff && !wantsOn) {
        stop('请在 task 中明确要下线/撤下（publishStatus=0）还是上线/展示（publishStatus=1）轮播图。');
      }
      if (wantsOff && ps !== '0') {
        stop('任务要求撤下/下线/取消展示轮播图，publishStatus 必须为 0（禁止传 1 上线）。');
      }
      if (wantsOn && ps !== '1') {
        stop('任务要求上线/启用轮播图，publishStatus 必须为 1（禁止传 0 下线）。');
      }
      statusDesc = ps === '0' ? '下线（publishStatus=0）' : '上线（publishStatus=1）';
      if (curPs === '1' || curPs === '0') {
        statusDesc += `，原状态=${curPs === '1' ? '已上线(1)' : '已下线(0)'}`;
      }
    }
    reserve(beforeReadId, `${writeScopePrefix}:homeSlide:${sid}`);
    const label = SLIDE_TYPE_LABELS[rowSlideType] || (rowSlideType ? `slideType=${rowSlideType}` : '未知渠道');
    const titleText = slideRow.slideTitle || slideRow.title || '';
    const statusParts = statusDesc.split('，原状态=');
    detail = ` 轮播图 ${sid}${titleText ? `「${titleText}」` : ''}（渠道=${label}，操作=${statusParts[0]}）${statusParts[1] ? `（原状态=${statusParts[1]}）` : ''}`;
  } else if (formDeleteByName) {
    // C4: form.deleteByFieldName shares unified form-scope & provenance verification and can NEVER target a source field pool.
    const config = get(configReadId, 'chamberConfig.formConfig').data;
    if (!config || !Object.keys(config).length) stop('未取得表单配置。');
    const receipt = get(beforeReadId, 'form.pageWithAnswer');
    if (receipt.params.recordId || !Array.isArray(receipt.data)) stop('请先省略 recordId 查询完整表单结构。');
    const form = id(receipt.params.formId);
    const paramFormId = id(params.formId);
    if (paramFormId !== form) stop(`params.formId(${paramFormId}) 与 form.pageWithAnswer 回执 formId(${form}) 不一致。`);
    const targetPageId = id(params.pageId);
    const targetFieldName = String(params.fieldName ?? '').trim();
    if (!targetFieldName) stop('form.deleteByFieldName 必须提供非空 fieldName。');
    verifyFormScope({ form, config, request, guide: found.fieldGuide, intent, ctx, ledger, catalog, allowSourcePool: false, explicitFormId: paramFormId });
    const allRows = receipt.data.flatMap(page => (page?.pageFieldAnswers || []).flatMap(group => group?.fields || []));
    const matchedRows = [];
    for (const page of receipt.data) {
      const pagePid = page?.pageId ?? page?.id;
      for (const group of page?.pageFieldAnswers || []) {
        for (const row of group?.fields || []) {
          const rowPid = row?.pageId ?? pagePid;
          if (rowPid !== undefined && rowPid !== null && String(rowPid) !== targetPageId) continue;
          if (String(row?.formId ?? form) !== form || row?.fixed) continue;
          const rField = String(row?.fieldName ?? '').trim();
          const rName = String(row?.name ?? '').trim();
          if (rField === targetFieldName || rName === targetFieldName) matchedRows.push(row);
        }
      }
    }
    if (!matchedRows.length) {
      stop(`在业务表单 ${form} 的第 ${targetPageId} 页未找到可删除的字段「${targetFieldName}」，请核对 pageId 与 fieldName。`);
    }
    for (const mr of matchedRows) {
      const mid = String(mr.id ?? '');
      if (mid && allRows.some(row => Array.isArray(row.option) && row.option.some(opt => String(opt.j).split(',').includes(mid)))) {
        stop(`字段「${targetFieldName}」（id=${mid}）被选项关联跳转，不能删除。`);
      }
      verifyPoolProvenance({ targetRow: mr, config, request, intent, ctx, ledger, catalog });
    }
    reserve(beforeReadId, `${writeScopePrefix}:form.delete:${form}`);
    detail = ` 业务表单 ${form} 第 ${targetPageId} 页按字段名「${targetFieldName}」取消勾选 ${matchedRows.length} 行（不删除源字段池）`;
  } else if (applyFieldDelete) {
    // C4: form.deleteApplyField strictly binds business type (专家申请 vs 任职申请) to its exact FormPageBo receipt and only matches non-fixed fields (never page.id or formId).
    const targetId = id(params.id);
    const pos = intent.positiveText;
    const wantsExpertApply = intentSpec?.applyType === 'expert' || (!intentSpec?.applyType && (/专家申请|专家入会|专家入库/.test(pos) || intent.dynamicForms.includes('expertForm')));
    const wantsOfferApply = intentSpec?.applyType === 'offer' || (!intentSpec?.applyType && (/任职申请|任职字段/.test(pos) || intent.dynamicForms.includes('offerApplyForm')));
    if (wantsExpertApply === wantsOfferApply) {
      stop('移除申请字段配置须在 task（或 intentSpec.applyType）中明确是专家申请字段（expertApply.getExpertApplyFields）还是任职申请字段（memberOffer.getApplyFields），禁止混用或省略业务类型。');
    }
    if (targetHandleObj) {
      const expectedHandleKind = wantsExpertApply ? 'expert_apply_field' : 'offer_apply_field';
      if (targetHandleObj.kind !== expectedHandleKind) {
        stop(`targetHandle 类型（${targetHandleObj.kind}）与目标申请类型（${wantsExpertApply ? '专家申请' : '任职申请'}）不匹配，已拦截。`);
      }
    }
    const expectedApplyOp = wantsExpertApply ? 'expertApply.getExpertApplyFields' : 'memberOffer.getApplyFields';
    const rec = get(beforeReadId, expectedApplyOp);
    if (!Array.isArray(rec.data)) stop(`未从 ${expectedApplyOp} 回执取得申请表单页结构。`);
    const applyFields = rec.data.flatMap(page =>
      (Array.isArray(page?.pageFieldAnswers) ? page.pageFieldAnswers : [])
        .flatMap(group => (Array.isArray(group?.fields) ? group.fields : [])),
    ).filter(f => f && typeof f === 'object' && !f.fixed);
    const matchedField = applyFields.find(f => String(f.id ?? '') === targetId);
    if (!matchedField) {
      stop(`编号 ${targetId} 不是 ${expectedApplyOp} 回执中可删除的申请字段 ID（注意不可传页面 ID、表单 ID 或固定字段 ID）。`);
    }
    reserve(beforeReadId, `${writeScopePrefix}:form.deleteApplyField:${targetId}`);
    const fLabel = matchedField.fieldName || matchedField.name || '';
    detail = ` ${wantsExpertApply ? '专家申请' : '任职申请'}字段配置 id=${targetId}${fLabel ? `「${fLabel}」` : ''}（不删除源字段池）`;
  } else if (rule?.source) {
    const receipt = get(beforeReadId, rule.source);
    const raw = rule.target === 'path' ? path.split('/').at(-2) : params[rule.target];
    if (rule.target === 'path' && params.id !== undefined && params.id !== null && String(params.id).trim() !== '' && id(params.id) !== id(raw)) {
      stop(`请求路径中的目标编号（${raw}）与 params.id（${params.id}）不一致，已拦截。`);
    }
    const ids = bulk ? (Array.isArray(raw) ? raw : String(raw).split(',')).map(id) : [id(raw)];
    if (!ids.length || new Set(ids).size !== ids.length) stop('未选择记录或编号重复。');
    if (rule.target === 'articleIds' && !Array.isArray(raw)) stop('articleIds 必须为编号数组。');
    if (rule.target === 'ids') params.ids = ids.join(',');
    let rows = rowsOf(receipt.data);
    if (!Array.isArray(rows)) stop('未取得可核对的记录列表。');
    if (rule.object === '已作废会员证书') rows = rows.filter(row => row.state === 2);
    if (entry.id === 'cert.batchDeleteMemberCertImg') {
      const cert = id(params.certId);
      rows = rows.filter(row => String(row.certId ?? receipt.params.certId) === cert);
    }
    if (issue) rows = rows.filter(row => row.state === 0);
    let formScopeKey = null;
    if (entry.id === 'form.delete') {
      const config = get(configReadId, 'chamberConfig.formConfig').data;
      if (!config || !Object.keys(config).length) stop('未取得表单配置。');
      const checked = fieldRows({ receipt, config, target: ids[0], request, guide: found.fieldGuide, intent, ctx, ledger, catalog });
      rows = checked.rows;
      formScopeKey = `${writeScopePrefix}:form.delete:${checked.form}`;
      detail = checked.source
        ? ` 源字段池 ${checked.source}（表单 ${checked.form}，将同时逻辑删除所有直接引用 refId=${ids[0]} 的业务表单字段）`
        : ` 业务表单 ${checked.form}（不删除源字段池${checked.targetRow?.refId ? `，来源${checked.verifiedPool ? ` ${checked.verifiedPool}` : ''} refId=${checked.targetRow.refId}` : ''}）`;
    }
    const available = new Set(rows.map(row => String(row[rule.key])));
    if (ids.some(n => !available.has(n))) stop('编号不属于查询回执中的可操作记录。请核对目标、来源及固定字段。');
    reserve(beforeReadId, formScopeKey);
    detail += ' '+rule.object+' '+ids.length+' 条，编号 '+ids.join('、');
  } else {
    const keys = Object.entries(params).filter(([k,v]) => /ids?$/i.test(k) && /^\d+(,\d+)*$/.test(String(v)));
    if (Array.isArray(params)) keys.push(['ids',params.map(row=>id(row.id)).join(',')]);
    detail = ' '+path+' '+keys.map(([k,v])=>k+'='+v).join(' ');
  }
  const reason = redact('协会 '+ctx.target.shId+' 分会 '+ctx.target.branchId+' 管理员 '+ctx.target.adminId+'，'+entry.summary+detail+'。'+(entry.evidence?.behavior || '请核对操作范围。'));
  let approved = false;
  try {
    approved = isHostApproved(await requestApproval?.({reason,signal}));
  } catch (err) {
    if (reservation) ledger.releaseWriteReceipt(reservation);
    throw err;
  }
  if (!approved) {
    if (reservation) ledger.releaseWriteReceipt(reservation);
    stop('未取得操作确认，本次未执行。');
  }
  if (postApprovalLiveCheck) {
    try {
      await postApprovalLiveCheck();
    } catch (err) {
      if (reservation) ledger.releaseWriteReceipt(reservation);
      throw err;
    }
  }
  return reservation;
}
