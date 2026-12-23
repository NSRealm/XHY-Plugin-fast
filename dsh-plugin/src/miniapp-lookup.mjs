import { miniappPages, pageKey } from './miniapp-pages.mjs';
import { isHostApproved } from './approval.mjs';

export function stop(message) {
  throw Object.assign(new Error(message), { code: 'MINIAPP_TARGET_UNVERIFIED' });
}

export function sameAssociation(row, identity) {
  if (row?.shId != null && String(row.shId) !== identity.shId) stop('查询结果不属于目标协会，已停止。');
  if (identity.branchId !== '0' && row?.branchId != null && String(row.branchId) !== identity.branchId) {
    stop('查询结果不属于目标分会，已停止。');
  }
}

export function candidates(message, choices = []) {
  return { ok: false, ready: false, message, total: choices.length, candidates: choices.slice(0, 10) };
}

// C4, C16: keep long IDs as strings and never replace a conflicting caller-supplied value.
function identifier(value, label) {
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !/^[1-9]\d*$/.test(String(value))) {
    stop('未取得有效的' + label + '编号，无法核对跳转。');
  }
  return String(value);
}

export function applyFields(fields, verified) {
  for (const [k, v] of Object.entries(verified)) {
    if (fields[k] != null && fields[k] !== v) stop('指定参数 ' + k + ' 与核实的业务内容不一致。');
    fields[k] = v;
  }
}

const on = value => [true, 1, '1'].includes(value);
const present = value => value !== undefined && value !== null;
const pageOf = number => miniappPages().byId.get('P' + String(number).padStart(3, '0'));

// C13, C16: subject types 7, 9 and 13 come from the native form, not the admin questionnaire list.
async function questionnaire({ page, itemName, fields, identity, read, dataset }) {
  const key = page.id === 'P118' ? 'subjectType' : 'type';
  const type = fields[key] || (page.id === 'P017' ? '7' : '');
  const kind = ({ 7: 0, 9: 4, 13: 6 })[type];
  if (kind == null) return candidates('请指定问卷调查填写页、信息收集填写页、作品投稿填写页或对应的提交记录页。');
  if (!itemName && !fields.id) return;
  let source = page.lookup.op;
  let rows;
  if (fields.id) {
    source = 'questionnaire.questionnaireDetail';
    const row = await read(source, { id: fields.id });
    if (!row || row.type == null || Number(row.type) !== kind) stop('返回的问卷类型与指定小程序页面不一致。');
    rows = [row];
  } else {
    const data = await dataset(source, { type: kind, title: itemName, publishStatus: 1 }, { size: 100, sizeParam: 'limit' });
    if (!data.complete) return candidates('列表不完整，无法确认唯一的问卷、信息收集或投稿。');
    rows = data.rows;
  }
  const matches = [];
  for (const row of rows) {
    if (!row || row.deleted || row.type == null || Number(row.type) !== kind || !on(row.publishStatus)) continue;
    sameAssociation(row, identity);
    const id = identifier(row.id, '问卷');
    const title = String(row.title || '').trim();
    if (fields.id && id !== fields.id || itemName && !title.includes(itemName)) continue;
    const pageParams = { id };
    if (page.id !== 'P017' || fields.type) pageParams[key] = type;
    matches.push({ id, title, pageParams });
  }
  return choose(matches, itemName, source);
}

function choose(matches, name, source, parentName) {
  const exact = matches.filter(m => (!name || m.title === name) && (!parentName || m.parentName === parentName));
  if (exact.length === 1) return { ...exact[0], source };
  const choices = exact.length ? exact : matches;
  const message = choices.length
    ? '有同名或近似结果，请按完整名称和候选 pageParams 确认目标。'
    : '未找到符合全部条件的可用内容，请核对所属协会、名称、编号和发布状态。';
  return candidates(message, choices);
}

// C4, C13: filter records after the backend query too, including when the user supplies an ID.
function allowed(row, page, args, query) {
  const def = page.lookup;
  if (!row || on(row.deleted) || present(row.publishStatus) && !on(row.publishStatus)
      || present(row.online) && !on(row.online) || present(row.isShow) && !on(row.isShow)) return false;
  for (const key of ['type', 'subjectType', 'pointType']) {
    if (present(args[key]) && present(row[key]) && String(row[key]) !== String(args[key]) && def.shape !== 'tags') return false;
  }
  switch (def.check) {
    case 'application': return on(row.online);
    case 'advert': return on(row.online);
    case 'product': return on(row.audit) && on(row.online);
    case 'membership': return on(row.enable);
    case 'departure': return on(row.online) && Number(row.processType) === 15;
    case 'vote': return on(row.online);
    case 'receipt': return Boolean(row.sendTime);
    case 'work': return [1, 2].includes(Number(row.auditStatus));
    case 'practitioner': return on(row.auditStatus) && (!present(row.registrationStatus) || on(row.registrationStatus));
    case 'branch': return (!present(row.upline) || on(row.upline)) && (pageKey(query) !== '专委会详情' || Number(row.branchType) === 2);
    case 'album': {
      const kind = Number(row.type);
      if (page.id === 'P103') return kind === 1;
      if (page.id === 'P283') return kind === 4;
      if (['相册详情', '照片相册详情'].includes(pageKey(query))) return kind === 1;
      if (['视频相册详情', '视频详情'].includes(pageKey(query))) return kind === 2;
      return [1, 2].includes(kind);
    }
  }
  if (['P155', 'P156'].includes(page.id)) return on(row.auditStatus) && on(row.publishStatus);
  if (page.id === 'P208') return Number(row.type) === 1;
  return true;
}

function flatten(rows, childKey) {
  if (!Array.isArray(rows)) stop('未能核对完整分类树。');
  return rows.flatMap(row => {
    if (!row || on(row.deleted) || row.isShow === false || present(row.online) && !on(row.online)) return [];
    return [row, ...(row[childKey] ? flatten(row[childKey], childKey) : [])];
  });
}

async function fetchRows(ctx, page, name, parent) {
  const { read, dataset, identity, fields, query } = ctx;
  const def = page.lookup;
  const args = { ...def.args };
  if (name && def.search) args[def.search] = name;
  if (def.branch) args.branchId = identity.branchId;
  if (page.id === 'P183' && fields.searchType) args.type = Number(fields.searchType);
  if (page.id === 'P208') args.type = 1;
  if (parent) args[def.parentKey] = parent.id;
  if (def.check === 'point') args.pointType = Number(fields.pointType || 3);
  if (def.check === 'practitionerType') args.subjectType = ['P194', 'P196'].includes(page.id) ? 2 : 1;
  if (def.check === 'points') {
    if (!['1', '2'].includes(fields.type)) stop('请指定用户积分明细或会员积分明细。');
    args.pointType = Number(fields.type);
    args.year = fields.searchYear || new Date().getFullYear();
    if (!/^\d{4}$/.test(String(args.year))) stop('积分年份应为四位数字。');
  }
  if (def.check === 'supplyTag') {
    if (!['1', '3'].includes(fields.type)) stop('请指定供求标签或项目合作标签。');
    args.type = fields.type === '1' ? 19 : 20;
  }
  let rows;
  if (def.shape) {
    const result = await read(def.op, args);
    if (def.shape === 'tree') rows = flatten(result, 'list');
    else if (def.shape === 'tags') rows = flatten(result, 'childTags');
    else rows = def.shape === 'list' ? result?.list : result;
  } else {
    const data = await dataset(def.op, args, { size: def.size || 100, sizeParam: def.sizeParam || 'size' });
    if (data.complete !== true) stop('未能核对完整名单，无法判断是否重名。请核对查询条件。');
    rows = data.rows;
  }
  if (!Array.isArray(rows)) stop('后台未返回可核对的业务列表。');
  const result = [];
  for (const row of rows) {
    if (!allowed(row, page, args, query)) continue;
    sameAssociation(row, identity);
    if (parent && present(row[def.parentKey]) && String(row[def.parentKey]) !== parent.id) {
      stop('结果与所属' + def.business + '不一致。');
    }
    const title = String(row[def.check === 'points' && fields.type === '2' ? 'memberName' : def.name] ?? '').trim();
    if (name && !title.includes(name)) continue;
    const id = identifier(row[def.value || 'id'], page.label);
    result.push({ id, title, row });
  }
  return result;
}

// C4, C16: only return fields derived from the selected rows. The caller verifies every other field separately.
function destination(page, fields, match, parent) {
  const def = page.lookup;
  const { id, title, row } = match;
  const out = { [def.key]: id };
  if (def.parentField) out[def.parentField] = parent.id;
  switch (def.check) {
    case 'application':
      out.processTemplateId = identifier(row.processTemplateId, '流程模板');
      out.formId = identifier(row.formId, '审批表单');
      break;
    case 'package':
      out.feeId = identifier(row.feeId, '套餐费用');
      break;
    case 'lesson':
      if (Number(row.sectionId) > 0) out.sectionId = identifier(row.sectionId, '课时章节');
      break;
    case 'point':
      out.pointType = String(row.pointType);
      if (!['2', '3'].includes(out.pointType)) stop('请指定会员积分或专家积分规则。');
      break;
    case 'points':
      out.type = fields.type;
      out.searchYear = fields.searchYear || String(new Date().getFullYear());
      if (fields.type === '2') out.memberId = identifier(row.memberId, '会员');
      break;
    case 'membership':
      out.formId = identifier(row.formId, '申请表单');
      if (row.practitionerType) out.practitionerType = identifier(row.practitionerType, '从业类型');
      out.hasDocTemplate = row.docTemplate ? '1' : '0';
      if (title) out.customApplyName = title;
      break;
    case 'supplyTag':
      out.tagName = title;
      out.type = fields.type;
      break;
    case 'directory':
      if (fields.type && fields.type !== '2' || fields.memberType && fields.memberType !== '2') stop('只有单位会员名录支持按标签组定位。');
      out.memberType = '2';
      out.groupType = 'tag';
      break;
    case 'branch':
      if (page.id === 'P176' && fields.branchType) out.branchType = String(row.branchType);
      break;
  }
  if (page.id === 'P183') {
    if (![1, 2].includes(Number(row.type))) stop('未能确认人员证书或企业证书。');
    out.searchType = String(row.type);
  }
  return out;
}

async function completeDestination(ctx, match) {
  const { fields, page, read, identity } = ctx;
  const out = match.pageParams;
  if (page.lookup.check === 'advert') {
    const row = await read('adSpace.detail', { id: match.id });
    sameAssociation(row, identity);
    if (String(row?.id) !== match.id || !on(row.online) || !row.article) stop('广告位未关联已上线的文章。');
  }
  if (page.lookup.check === 'rank') {
    const row = await read('knowledgeRace.getKnowledgeRaceDetail', { raceId: match.id });
    sameAssociation(row, identity);
    if (String(row?.id) !== match.id || row.deleted || !on(row.publishStatus)) stop('竞赛详情与排名入口不一致。');
    out.rankRule = String(row.rankRule ?? 0);
  }
  if (page.lookup.check === 'exercise') {
    if (fields.mode === 'wrong') {
      out.mode = 'wrong';
    } else {
      const exam = await read('examination.detail', { id: match.id });
      sameAssociation(exam, identity);
      if (String(exam?.id) !== match.id || exam.deleted || !on(exam.openExercise)) stop('未核实该考试已开启刷题。');
      out.exerciseId = identifier(exam.exerciseId, '练习');
    }
  }
  return match;
}

// C4, C13, C16: banquet tables and resource groups belong to one activity and one visible resource.
async function lookupTable(ctx) {
  const { page, fields, identity, read, dataset, itemName, parentName } = ctx;
  const def = page.lookup;
  const isGroup = page.id === 'P100';
  const requested = fields[def.key];
  const pinnedActivity = isGroup ? fields.aId : undefined;
  const pinnedResource = isGroup ? fields.id : undefined;
  if (!parentName && !pinnedActivity) {
    return candidates('请提供所属活动名称 parentName（资源分组页也可传活动编号 aId）以核对桌组或资源分组。');
  }
  if (!itemName && !requested) return candidates('请同时指定' + def.business + '中的桌组或分组名称。');
  let activityRows;
  if (identity.branchId === '0') {
    activityRows = await read('homeIcon.activityList', {});
    if (!Array.isArray(activityRows)) stop('未能读取目标协会的活动列表。');
  } else {
    const data = await dataset('activity.list', { publishStatus: 1, ...(parentName && { title: parentName }) }, { size: 100, sizeParam: 'limit' });
    if (data.complete !== true) stop('分会活动列表不完整，无法核对桌组或资源分组。');
    activityRows = data.rows;
  }
  const activities = [];
  for (const row of activityRows) {
    if (!row || on(row.deleted) || present(row.publishStatus) && !on(row.publishStatus)) continue;
    sameAssociation(row, identity);
    const id = identifier(row.id, '活动');
    const title = String(row.title ?? '').trim();
    if (pinnedActivity && id !== pinnedActivity || parentName && !title.includes(parentName)) continue;
    activities.push({ id, title });
  }
  const matches = [];
  for (const act of activities) {
    const resources = await read('banquet.resourceList', { shId: identity.shId, activityId: act.id });
    if (!Array.isArray(resources)) stop('未能读取活动的资源列表。');
    for (const resource of resources) {
      if (!resource || on(resource.deleted) || present(resource.onShow) && !on(resource.onShow)) continue;
      sameAssociation(resource, identity);
      if (present(resource.activityId) && String(resource.activityId) !== act.id) stop('资源与所属活动不一致。');
      const resourceId = identifier(resource.id, '活动资源');
      if (pinnedResource && resourceId !== pinnedResource) continue;
      const resourceName = String(resource.resourceName ?? '').trim();
      const data = await dataset('banquet.tableList', { shId: identity.shId, activityId: act.id, resourceId }, { size: 100, sizeParam: 'size' });
      if (data.complete !== true) stop('未能核对完整的桌组/资源分组列表，无法判断是否重名。');
      for (const table of data.rows) {
        if (!table || on(table.deleted)) continue;
        sameAssociation(table, identity);
        if (present(table.activityId) && String(table.activityId) !== act.id) stop('分组与所属活动不一致。');
        if (present(table.resourceId) && String(table.resourceId) !== resourceId) stop('分组与所属活动资源不一致。');
        const tableId = identifier(table.id, '桌组');
        const banquetNo = identifier(table.sortOrder, '桌号');
        if (requested && requested !== tableId) continue;
        const rawName = String(table.tableName ?? '').trim();
        const title = rawName || (banquetNo + '号');
        if (itemName && !title.includes(itemName)) continue;
        const pageParams = isGroup ? { id: resourceId, aId: act.id, tId: tableId } : { banquetId: tableId, banquetNo };
        if (isGroup) {
          if (fields.tit != null) pageParams.tit = resourceName;
          if (fields.resourceLink != null) pageParams.resourceLink = identifier(resource.resourceLink, '资源链接文章');
        } else {
          if (fields.tableName != null) pageParams.tableName = title;
          if (fields.resourceName != null) pageParams.resourceName = resourceName;
          if (fields.resourceLink != null) pageParams.resourceLink = identifier(resource.resourceLink, '资源链接文章');
        }
        matches.push({ id: tableId, title, resourceId, resourceName, parentId: act.id, parentName: act.title, pageParams });
      }
    }
  }
  return choose(matches, itemName, def.op, parentName);
}

export async function lookupBusiness(ctx) {
  const { page, fields, parentName, categoryName } = ctx;
  const def = page.lookup;
  if (categoryName && !def.category) stop('请提供具体业务的 itemName，当前入口不按分类定位。');
  if (def.resolver === 'questionnaire') return questionnaire(ctx);
  if (def.resolver === 'table') return lookupTable(ctx);
  const name = ctx.itemName || categoryName;
  const requested = fields[def.key];
  if (!name && !requested && !parentName) return;
  if (def.check === 'directory' && !name && !fields.tagGroupIds) return;
  if (def.check === 'directory' && !name && fields.tagGroupIds.includes(',')) return candidates('请指定单个要核对的标签组。');
  let parents = [null];
  if (def.parent) {
    const pinned = def.parentField && fields[def.parentField];
    if (!name && !requested) return candidates('请同时指定' + def.business + '中的具体内容名称。');
    parents = (await fetchRows(ctx, pageOf(def.parent), parentName)).filter(row => !pinned || pinned === row.id);
  }
  const matches = [];
  for (const parent of parents) {
    const rows = await fetchRows(ctx, page, name, parent);
    for (const entry of rows) {
      const { id, title } = entry;
      if (requested && requested !== (def.check === 'supplyTag' ? title : id)) continue;
      const pageParams = destination(page, fields, entry, parent);
      matches.push({ id, title, pageParams, ...(parent && { parentName: parent.title, parentId: parent.id }) });
    }
  }
  const chosen = choose(matches, name, def.op, parentName);
  if (chosen.ok === false) return chosen;
  return completeDestination(ctx, chosen);
}

// C4, C13, C16: non-activity sign-up pages use the subject's own registration configuration.
export async function lookupRegistration(ctx) {
  const { fields, page, read, identity } = ctx;
  const target = { 2: 215, 3: 221, 4: 33, 5: 224 }[fields.type];
  if (!target || fields.type === '5' && page.id !== 'P098') return candidates('请从对应的报名详情核对报名类型和费用。');
  const subject = await lookupBusiness({ ...ctx, page: pageOf(target), fields: { id: fields.id } });
  if (!subject || subject.ok === false) return subject;
  const pageParams = { id: subject.id, type: fields.type };
  if (page.id !== 'P098') {
    const registration = await read('signUp.signInfo', { subjectId: subject.id, type: fields.type });
    sameAssociation(registration, identity);
    if (!registration || registration.deleted || String(registration.type) !== fields.type
        || String(registration.subjectId) !== subject.id) stop('报名配置与事项或报名类型不匹配。');
    pageParams.suId = identifier(registration.id, '报名配置');
  }
  return { ...subject, pageParams };
}

// C4, C5, C13: list calls with writes require host approval. Read-only page discovery never dispatches them.
export async function lookupWithApproval(ctx) {
  const { page, fields, itemName, identity, generate } = ctx;
  const { listOp, reason } = page.lookup;
  if (!itemName) return;
  if (!generate?.requestApproval) return candidates(reason + '按名称查找需要在生成工作流中确认此操作，或提供已核实的编号。');
  const { requestApproval, signal, writeList } = generate;
  const approved = await requestApproval({ reason: '为' + identity.chamberName + '（' + identity.shId + '）的「' + itemName
    + '」查找' + page.label + '并生成二维码。' + reason + '确认允许查询该列表并在唯一匹配时出码吗？', signal });
  if (!isHostApproved(approved)) return candidates('已取消列表查询和出码。');
  const journal = page.id === 'P150';
  const supply = page.id === 'P146';
  const params = journal ? { title: itemName, publishStatus: true, limit: 100 }
    : supply ? { keyWord: itemName, online: 1, audit: 1, size: 100, ...(fields.type && { type: Number(fields.type) }) }
    : { keyword: itemName, size: 100 };
  const matches = [];
  const receipts = [];
  const seen = new Set();
  let total;
  for (let current = 1; ; current++) {
    const result = await writeList(listOp, { ...params, page: current });
    receipts.push(result.writeId);
    const data = result.data;
    if (current === 1 && (journal && !data || page.id === 'P182' && data && !Object.keys(data).length)) break;
    const count = Number(data?.count ?? data?.total);
    if (!Number.isSafeInteger(count) || count < 0 || total != null && total !== count || !Array.isArray(data?.list)
        || count > 0 && !data.list.length) stop('列表不完整，已停止出码。');
    total = count;
    for (const row of data.list) {
      sameAssociation(row, identity);
      const id = identifier(row.id, page.label);
      if (seen.has(id)) stop('分页结果有重复编号，已停止出码。');
      seen.add(id);
      if (row.deleted || fields.id && fields.id !== id) continue;
      if (supply ? !on(row.audit) || !on(row.online) || row.isExpire : !on(row.publishStatus)) continue;
      const title = String(supply || journal ? row.title : row.fileName).trim();
      if (!title.includes(itemName)) continue;
      const pageParams = { id };
      if (supply) {
        if (![0, 1, 2].includes(Number(row.type)) || fields.type && String(row.type) !== fields.type) continue;
        pageParams.type = String(row.type);
      }
      matches.push({ id, title, pageParams });
    }
    if (seen.size > count) stop('列表总数与实际返回内容不一致。');
    if (seen.size === count) break;
  }
  return { ...choose(matches, itemName, listOp), lookupWriteIds: receipts };
}
