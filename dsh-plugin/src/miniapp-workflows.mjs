import path from 'node:path';
import fs from 'node:fs';
import { analyzeIntent } from './intent.mjs';
import { applyFields, candidates, lookupBusiness, lookupRegistration, lookupWithApproval, sameAssociation, stop } from './miniapp-lookup.mjs';
import {
  checkCodeType, describePage, matchPages, miniappPages, miniappPath, miniappRoute, pageKey, pageProblem, parseMiniappPath,
} from './miniapp-pages.mjs';

// C4, C16: only send the authenticated association's ID to the super-admin endpoint.
export const verifiedMiniappPage = Symbol('verifiedMiniappPage');
// C4, C13, C16: these detail routes can verify a supplied native identifier directly.
const directReads = {
  P009: ['infoApp.article._id_.detail'],
  P026: ['knowledgeRace.getKnowledgeRaceDetail', 'raceId'],
  P027: ['knowledgeRace.getKnowledgeRaceDetail', 'raceId'],
  P033: ['exhibition.detail'], P034: ['exhibition.detail'],
  P035: ['product.detail', 'id', 'productName'],
  P146: ['supplyDemand.detail._id_'], P150: ['periodical.getDetail'],
  P171: ['adSpace.detail'], P213: ['dailyAnswer.detail', 'examinationId'],
  P215: ['training.courseDetail', 'courseId'], P221: ['examination.detail'],
  P224: ['continueEducation.detail'], P225: ['continueEducation.detail'],
  P269: ['declaration.detail'], P270: ['declaration.detail'],
};
const activityOrTraining = new Set(['P084', 'P092', 'P098', 'P111']);
const businessField = page => page.lookup.key || 'id';

function selectItem(rows, identity, id, name, nameKey, source) {
  if (!Array.isArray(rows)) stop('未能读取目标协会的数据，请核对会话。');
  const options = [];
  for (const item of rows) {
    if (!item || item.deleted || item.publishStatus != null && ![1, '1', true].includes(item.publishStatus)) continue;
    if (id && String(item.id) !== id) continue;
    const title = String(item[nameKey] ?? '').trim();
    if (name && !title.includes(name)) continue;
    sameAssociation(item, identity);
    if (!/^[1-9]\d*$/.test(String(item.id))) stop('缺少可核实的业务编号。');
    options.push({ id: String(item.id), title });
  }
  const exact = options.filter(o => !name || o.title === name);
  if (exact.length === 1) return { ...exact[0], source };
  const choices = exact.length ? exact : options;
  return candidates(choices.length ? '请按编号选择具体内容。' : '没有找到匹配且已发布的内容，请核对协会、名称或编号。', choices);
}

// C4, C13, C16: P230 opens a questionnaire. P231 needs both the option and its owning questionnaire.
const voteKeys = ['voteName', 'questionName', 'optionName', 'questionnaireId', 'questionId', 'optionId'];
function voteId(value, label) {
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !/^[1-9]\d*$/.test(String(value))) {
    stop('请核对' + label + '编号，长编号需使用完整字符串。');
  }
  return String(value);
}

function voteSelection(params, page, fields, itemName) {
  const optionPage = page.id === 'P231';
  const target = {};
  for (const key of voteKeys) {
    if (!Object.hasOwn(params, key)) continue;
    if (key.endsWith('Id')) target[key] = voteId(params[key], key);
    else {
      if (typeof params[key] !== 'string' || !params[key].trim()) stop('请填写有效的投票评选、题目或选项名称。');
      target[key] = params[key].trim();
    }
  }
  if (itemName) {
    const key = optionPage ? 'optionName' : /题目/.test(params.query) ? 'questionName' : 'voteName';
    if (target[key] && target[key] !== itemName) stop('具体内容的名称与投票查询条件不一致。');
    target[key] = itemName;
  }
  if (!optionPage && (target.optionName || target.optionId)) stop('选项详情应使用参评选项页 P231。');
  if (page.id === 'P232' && (target.questionName || target.questionId)) stop('投票排行展示整场评选，请按评选名称核对。');
  for (const [key, value] of Object.entries(optionPage ? { questionnaireId: fields.qId, optionId: fields.id } : { questionnaireId: fields.id })) {
    if (value === undefined) continue;
    if (target[key] && target[key] !== value) stop('投票编号与页面参数不一致，请核对评选和选项。');
    target[key] = voteId(value, key);
  }
  return target;
}

async function checkVote({ page, target, identity, read, dataset }) {
  const { voteName, questionnaireId, questionName, questionId, optionName, optionId } = target;
  const needsOption = page.id === 'P231';
  const needsQuestion = needsOption || questionName || questionId;
  if (!Object.keys(target).length) return;
  if (needsOption && !(optionName || optionId)) return candidates('请提供要打开的参评选项名称或选项编号。');
  const source = questionnaireId ? 'questionnaire.questionnaireDetail' : 'questionnaire.questionnaireList';
  let votes;
  if (questionnaireId) {
    votes = [await read(source, { id: questionnaireId })];
  } else {
    const data = await dataset(source, { type: 2, publishStatus: 1, ...(voteName && { title: voteName }) }, { size: 100, sizeParam: 'limit' });
    if (!data.complete) return candidates('投票评选名单不完整，无法确认唯一结果，请指定评选名称或编号。');
    votes = data.rows;
  }
  const matches = [];
  const children = 'questionnaire.questionsWithOptions';
  const seen = new Set();
  for (const vote of votes) {
    if (!vote || vote.deleted || Number(vote.type) !== 2 || Number(vote.publishStatus) !== 1) continue;
    sameAssociation(vote, identity);
    const id = voteId(vote.id, '评选');
    if (questionnaireId && id !== questionnaireId) stop('返回的评选编号与指定编号不一致。');
    if (seen.has(id)) stop('评选列表出现重复编号，无法确认名单完整。');
    seen.add(id);
    const parent = { questionnaireId: id, voteName: String(vote.title ?? '').trim() };
    if (voteName && !parent.voteName.includes(voteName)) continue;
    if (!needsQuestion) {
      matches.push(parent);
      continue;
    }
    const questions = await read(children, { questionnaireId: id, sortType: 1 });
    if (!Array.isArray(questions)) stop('未能核对评选下的题目。');
    for (const question of questions) {
      if (question?.deleted) continue;
      sameAssociation(question, identity);
      if (String(question?.questionnaireId) !== id) stop('题目与所属投票评选不一致。');
      const row = { ...parent, questionId: voteId(question.id, '题目'), questionName: String(question.questionTitle ?? '').trim() };
      if (questionId && row.questionId !== questionId || questionName && !row.questionName.includes(questionName)) continue;
      if (!needsOption) {
        matches.push({ ...row, questionCount: questions.length });
        continue;
      }
      if (!Array.isArray(question.list)) stop('未能核对该题的选项。');
      for (const option of question.list) {
        if (option?.deleted) continue;
        sameAssociation(option, identity);
        if (String(option?.questionId) !== row.questionId) stop('参评选项与所属题目不一致。');
        const entry = { ...row, optionId: voteId(option.id, '选项'), optionName: String(option.option ?? '').trim() };
        if (optionId && entry.optionId !== optionId || optionName && !entry.optionName.includes(optionName)) continue;
        matches.push(entry);
      }
    }
  }
  const exact = matches.filter(row => Object.entries(target).every(([key, value]) => row[key] === value));
  if (exact.length !== 1) {
    const options = exact.length ? exact : matches;
    const message = options.length ? '找到同名或近似结果，请按候选的完整名称和编号确认评选、题目或选项。'
      : '未找到符合全部条件的已发布投票评选、题目或选项，请核对名称与所属评选。';
    return candidates(message, options.map(({ questionCount, ...selector }) => selector));
  }
  const [row] = exact;
  return { ...row, id: row.optionId || row.questionnaireId, title: row.optionName || row.questionName || row.voteName,
    source: needsQuestion ? children : source };
}

// C4, C16: the material page calls the registration configuration "id". The sign-in page expects a person instead.
async function checkActivity({ page, fields, identity, read, dataset, itemName }) {
  const material = page.id === 'P109';
  const needsRegistration = material || ['P084', 'P086', 'P106', 'P107', 'P111', 'P113'].includes(page.id);
  let id = material ? '' : page.id === 'P102' ? fields.subjectId : page.id === 'P103' ? fields.activityId : fields.id;
  const suId = material ? fields.id : fields.suId;
  if (suId && !id) {
    const info = await read('signUp.signUpInfoBySuId', { suId });
    sameAssociation(info, identity);
    if (info?.deleted || String(info?.id) !== suId || Number(info.type) !== 1 || !/^[1-9]\d*$/.test(String(info.subjectId))) {
      stop('未能核实活动报名配置，请确认填写的是本协会的活动报名配置编号。');
    }
    id = String(info.subjectId);
  }
  if (!id && !itemName) return;
  let item;
  if (identity.branchId === '0') {
    item = selectItem(await read('homeIcon.activityList', {}), identity, id, itemName, 'title', 'homeIcon.activityList');
  } else {
    const data = await dataset('activity.list', { publishStatus: 1, ...(itemName && { title: itemName }) }, { size: 100, sizeParam: 'limit' });
    if (!data.complete) return candidates('分会活动列表不完整，无法核对活动。');
    item = selectItem(data.rows, identity, id, itemName, 'title', 'activity.list');
  }
  if (item.ok === false) return item;
  if (page.id === 'P152') {
    if (fields.type !== '1') return candidates('按活动名查询评论请指定活动评论列表。');
    return { ...item, pageParams: { id: item.id, type: '1' } };
  }
  if (!(suId || needsRegistration || ['P102', 'P103'].includes(page.id))) return item;
  const detail = await read('activity._id_.detailV3', { id: item.id });
  const info = detail?.signUpInfo;
  sameAssociation(detail?.activity, identity);
  if (page.id === 'P102' || page.id === 'P103') {
    const activity = detail?.activity;
    const extra = page.id === 'P102' ? activity?.activityType : activity?.albumId;
    if (String(activity?.id) !== item.id || !/^[1-9]\d*$/.test(String(extra))) stop('活动与报名查询类型或直播相册不匹配。');
    return { ...item, source: 'activity._id_.detailV3', pageParams: page.id === 'P102'
      ? { subjectId: item.id, subjectType: String(extra) } : { activityId: item.id, albumId: String(extra) } };
  }
  sameAssociation(info, identity);
  if (String(detail?.activity?.id) !== item.id || !info || info.deleted || Number(info.type) !== 1
      || String(info.subjectId) !== item.id || !/^[1-9]\d*$/.test(String(info.id)) || suId && suId !== String(info.id)) {
    stop('活动和报名配置不匹配，请回到活动详情核对。');
  }
  if (material || page.id === 'P086' || page.id === 'P113') return { ...item, activityId: item.id, id: String(info.id), source: 'activity._id_.detailV3' };
  fields.suId = String(info.id);
  return { ...item, suId: fields.suId };
}

// C4, C13, C16: name resolution and raw paths share the same association checks.
async function checkBusiness(ctx) {
  const { page, fields, identity, read, itemName, categoryName, query } = ctx;
  const { mode, resolver, reason } = page.lookup;
  if (['context', 'special', 'relay', 'placeholder'].includes(page.entryReview.mode)) return;
  if (!itemName && !categoryName && !ctx.parentName && pageProblem(page, fields)
      && resolver !== 'activity' && !['P226', 'P277'].includes(page.id)) return;
  if (resolver === 'activity' || page.id === 'P103' && pageKey(query) === '活动照片直播') {
    if (categoryName) stop('活动详情请使用 itemName 指定活动名称。');
    if (page.id === 'P111' && fields.type != null && !['1', '2', '3'].includes(fields.type)) return candidates(page.entryReview.reason);
    if (activityOrTraining.has(page.id) && fields.type && fields.type !== '1') {
      if (!itemName) return candidates('请同时提供该报名事项的名称以核对活动以外的报名类型。');
      return lookupRegistration(ctx);
    }
    return checkActivity(ctx);
  }
  const id = fields[businessField(page)];
  if (directReads[page.id] && id && !categoryName && !ctx.parentName) {
    const [op, key = 'id', title = 'title'] = directReads[page.id];
    const detail = await read(op, { [key]: id });
    sameAssociation(detail, identity);
    if (['P035', 'P146'].includes(page.id) && !(Number(detail?.audit) === 1 && Number(detail?.online) === 1)) return candidates('未找到审核通过且已上线的内容。');
    if (page.id === 'P171' && !(Number(detail?.online) === 1 && detail.article)) return candidates('该广告未上线或没有关联文章。');
    const item = selectItem([detail], identity, id, itemName, title, op);
    if (item.ok === false) return item;
    if (page.id === 'P027') {
      const rule = String(detail.rankRule ?? 0);
      if (fields.rankRule != null && fields.rankRule !== rule) stop('排名规则与竞赛详情不一致。');
      fields.rankRule = rule;
    }
    if (page.id === 'P146' && fields.type) item.pageParams = { id, type: String(detail.type) };
    return item;
  }
  if (mode === 'name') return lookupBusiness(ctx);
  if (mode === 'approval' && itemName) return lookupWithApproval(ctx);
  if (itemName || categoryName) return candidates(reason || '该入口不能按此名称核实业务编号，请核对具体页面或首页入口。');
}

function iconDestination(icon) {
  const { byRoute, pages } = miniappPages();
  const raw = String(icon.pagePath || '').trim();
  const page = raw ? byRoute.get(miniappRoute(raw))
    : ['memberApply', 'callBook', 'customLayout', 'wxStoreHome', 'minaBox', 'utilBox'].includes(icon.typeName) ? pages.find(p => p.iconTypes.includes(icon.typeName)) : null;
  if (!page || (icon.typeName && icon.typeName !== 'iconDiy' && !page.iconTypes.includes(icon.typeName))) return null;
  try {
    let params;
    if (['minaBox', 'utilBox'].includes(icon.typeName)) {
      if (!icon.id) return null;
      params = { [icon.typeName === 'minaBox' ? 'iconId' : 'id']: icon.id };
    } else if (['customLayout', 'wxStoreHome', 'newList', 'activity'].includes(icon.typeName)) {
      const config = typeof icon.otherSet === 'string' && icon.otherSet ? JSON.parse(icon.otherSet) : icon.otherSet;
      if (icon.typeName === 'newList' && config?.val || icon.typeName === 'activity' && config?.categorySn) return null;
      if (icon.typeName === 'wxStoreHome') {
        if (!config?.wxStoreAppId) return null;
        params = { wxStoreAppId: config.wxStoreAppId };
      }
      if (icon.typeName === 'customLayout' && config?.val) params = { val: config.val, title: icon.iconName || '自定义布局页面' };
    }
    const { fields } = parseMiniappPath(raw || page.route, params);
    return { page, fields, name: String(icon.iconName || ''), type: icon.typeName, path: miniappPath(page, fields) };
  } catch {
    return null;
  }
}

function selectPage({ query, pageId, path: input, pageParams, itemName, categoryName }, icons) {
  const q = String(query || '').trim();
  const key = pageKey(q);
  const queryPath = /^\/?(?:pages|package-[\w-]+)\//.test(q) ? q : '';
  const explicit = input || queryPath;
  const pinned = pageId && miniappPages().byId.get(String(pageId).trim().toUpperCase());
  if (pageId && !pinned) stop('未找到此页面编号。');
  const named = key ? icons.filter(icon => pageKey(icon.iconName) === key) : [];
  const linked = (named.length ? named : icons).map(iconDestination).filter(Boolean);
  if (named.length && linked.length !== named.length) return candidates('同名入口存在未核实的跳转路径，请核对该协会首页配置。');
  const matches = q ? matchPages(q) : [];
  const exact = matches.filter(m => m.exact && m.page.kind !== 'relay').map(m => m.page);
  let page = explicit ? parseMiniappPath(explicit).page : pinned;
  if (pinned && page !== pinned) stop('页面编号与路径不一致。');
  if (page && q && (exact.length ? !exact.includes(page) : !matches.some(m => m.page === page) && !named.length)) {
    stop('指定页面与查询名称不一致。');
  }
  const choices = [...new Set([...exact, ...linked.filter(() => named.length).map(link => link.page)])];
  if (!page && choices.length === 1) page = choices[0];
  if (!page && !choices.length && matches.length === 1 && matches[0].exact) page = matches[0].page;
  if (!page) {
    const options = choices.length ? choices : matches.map(m => m.page);
    return candidates(options.length ? '请按页面编号选择目标页面。' : '未找到目标页面，请提供页面名称、编号或原生路径。', options.map(p => describePage(p)));
  }
  const { fields } = parseMiniappPath(explicit || page.route, pageParams);
  if (page.id === 'P212' && key === '错题集') {
    if (fields.mode && fields.mode !== 'wrong') stop('错题集需要 mode=wrong。');
    fields.mode = 'wrong';
  }
  if (input && queryPath && queryPath.includes('?')) {
    const other = parseMiniappPath(queryPath, pageParams);
    if (miniappPath(page, fields) !== miniappPath(other.page, other.fields)) stop('查询路径与指定路径的参数不一致。');
  }
  // C4, C16: a single registered route can open different lists. Match the requested variant before using an icon.
  const selector = page.selectors?.find(s => s.names.some(name => pageKey(name) === key));
  const variant = selector ? { fixed: selector.fields } : page.links.find(link => link.alias && pageKey(link.alias) === key);
  for (const [name, value] of Object.entries(variant?.fixed || {})) {
    if (fields[name] != null && fields[name] !== value) stop('指定参数与页面名称不一致。');
    fields[name] = value;
  }
  const defaultName = !variant && [page.title, page.label, ...page.aliases].some(name => name && pageKey(name) === key);
  const byNumber = (!q && pinned || q.toUpperCase() === page.id) && !Object.keys(fields).length;
  const otherVariant = values => page.id !== 'P129' && (defaultName || byNumber) && (page.route === 'pages/question/questStart/questStart' && values.type
    || page.links.some(link => link.alias && !page.required?.length && Object.entries(link.fixed).every(([k, v]) => values[k] === v)));
  if (otherVariant(fields)) stop('该参数指向其他入口，请按目标名称或完整路径选择。');
  const related = linked.filter(link => link.page === page && !otherVariant(link.fields));
  const specific = Boolean(explicit || itemName || categoryName || Object.keys(fields).length);
  const configured = related.filter(link => !specific || link.path === miniappPath(page, fields));
  const distinct = [...new Map(configured.map(link => [link.path, link])).values()];
  if (distinct.length > 1) {
    return candidates('该协会配置了多个不同入口，请选择完整路径。', distinct.map(({ name, path }) => ({ name, path })));
  }
  if (named.length && !related.length) stop('同名图标与指定页面指向不同入口。');
  if (named.length && !configured.length && (variant || !exact.includes(page))) stop('指定参数与协会图标路径不一致。');
  const icon = distinct[0];
  if (icon && !specific) Object.assign(fields, icon.fields);
  return { page, fields, icon };
}

// C4, C16: an association-scoped lookup only verifies the identifiers it actually used.
function unverifiedParams(page, fields, business) {
  const checked = new Set(['title']);
  if (page.id === 'P129') checked.add('changeType');
  if (page.id === 'P119') checked.add('type');
  if (page.id === 'P274') checked.add('showType');
  if (page.id === 'P186') for (const key of ['type', 'memberType', 'groupType']) checked.add(key);
  if (page.id === 'P127') for (const key of page.required) checked.add(key);
  for (const link of page.links) {
    if (!link.fixed || link.source.startsWith('mina/')) continue;
    if (link.params.every(k => fields[k] && (link.fixed[k] == null || link.fixed[k] === fields[k]))) {
      for (const key of Object.keys(link.fixed)) checked.add(key);
    }
  }
  if (business) {
    if (business.pageParams) {
      for (const [k, v] of Object.entries(business.pageParams)) if (v === fields[k]) checked.add(k);
    } else checked.add(businessField(page));
    if (page.id === 'P231' && fields.qId === business.questionnaireId) checked.add('qId');
    if (business.suId) checked.add('suId');
    if (page.id === 'P027') checked.add('rankRule');
    if (page.id === 'P082') checked.add('centralized');
    if ((activityOrTraining.has(page.id) && fields.type === '1')
        || (['P017', 'P117'].includes(page.id) && ['7', '9'].includes(fields.type))) checked.add('type');
  }
  return Object.keys(fields).some(k => !checked.has(k));
}

export async function resolveMiniappPage(http, params, chooseAssociation, signal, generation) {
  // C4, C16: never discard a business filter accidentally placed alongside the association selector.
  const allowed = ['chamber', 'shId', 'branchId', 'adminId', 'query', 'pageId', 'path', 'pageParams', 'itemName', 'parentName', 'categoryName', 'offline', 'task', 'codeType', ...voteKeys];
  if (Object.keys(params).some(k => !allowed.includes(k))) stop('请把业务编号等页面参数放在 pageParams 中。');
  const { chamber, shId, branchId, adminId, offline } = params;
  const itemName = String(params.itemName ?? '').trim();
  const parentName = String(params.parentName ?? '').trim();
  const categoryName = String(params.categoryName ?? '').trim();
  if (itemName && categoryName) stop('请分别指定内容详情或分类列表。');
  let identity;
  let icons = [];
  if (!offline && (chamber || shId)) {
    const result = await http.executeRead({ op: 'homeIcon.list', chamber, shId, branchId, adminId, params: { location: 1 } }, chooseAssociation, undefined, signal);
    const target = result.identity;
    identity = { shId: target.shId, chamberName: target.chamberName, adminId: target.adminId, branchId: target.branchId };
    if (!Array.isArray(result.data)) stop('未能读取该协会的首页入口。');
    icons = result.data.filter(row => row && !row.deleted && ![false, 0, '0'].includes(row.online) && Number(row.location ?? 1) === 1);
    for (const icon of icons) sameAssociation(icon, identity);
  }
  const genericVote = pageKey(params.query) === '投票评选';
  const voteLookup = voteKeys.some(key => Object.hasOwn(params, key)) || Boolean(genericVote && itemName);
  const optionLookup = Object.hasOwn(params, 'optionName') || Object.hasOwn(params, 'optionId');
  const formAlias = itemName && !params.path && !params.pageId &&
    new Map([['问卷调查', '问卷调查填写'], ['调查问卷', '问卷调查填写'], ['问卷', '问卷调查填写'],
      ['信息采集', '信息收集填写'], ['信息收集', '信息收集填写'], ['信息搜集', '信息收集填写']]).get(pageKey(params.query));
  const selector = voteLookup && (!params.query || genericVote)
    ? { ...params, query: '', pageId: params.pageId || (params.path ? undefined : optionLookup ? 'P231' : 'P230') }
    : formAlias ? { ...params, query: formAlias } : params;
  const useCatalog = (itemName || categoryName) && matchPages(selector.query).some(m => m.exact && m.page.lookup.mode === 'name');
  const selected = selectPage(selector, voteLookup || parentName || useCatalog ? [] : icons);
  if (!selected.page) return selected;
  const { page, fields, icon } = selected;
  if (parentName && !page.lookup.parent) stop('该页面不支持用上级业务名称筛选。');
  const votePage = page.lookup.resolver === 'vote';
  if (voteLookup && !votePage || votePage && categoryName) stop('投票评选查询条件仅适用于投票评选详情或参评选项详情。');
  const targetVote = votePage && voteSelection(params, page, fields, itemName);
  let business;
  if (identity) {
    if (fields.branchId && identity.branchId !== '0' && fields.branchId !== identity.branchId) stop('指定分会与当前分会身份不一致。');
    const target = { shId: identity.shId, branchId: identity.branchId, adminId: identity.adminId };
    const read = async (op, args) => {
      const path = op === 'infoApp.article._id_.detail' ? '/infoApp/article/' + args.id + '/detail'
        : op === 'supplyDemand.detail._id_' ? '/supplyDemand/detail/' + args.id
        : op === 'activity._id_.detailV3' ? '/activity/' + args.id + '/detailV3' : undefined;
      return (await http.executeRead({ op, ...target, path, params: args }, undefined, undefined, signal)).data;
    };
    const dataset = async (op, args, paginate) =>
      (await http.executeReadDataset({ op, ...target, params: args, paginate }, undefined, undefined, signal)).dataset;
    const generate = generation && {
      requestApproval: generation.requestApproval, signal,
      writeList: (op, args) => http.executeWrite({ op, ...target, params: args, signal, requestApproval: generation.requestApproval,
        reason: '为' + page.label + '核对当前协会已确认的列表' }),
    };
    business = votePage ? await checkVote({ page, target: targetVote, identity, read, dataset })
      : await checkBusiness({ page, fields, identity, itemName, parentName, categoryName, query: params.query, read, dataset, generate });
    if (business?.ok === false) return { ...business, identity, page: describePage(page) };
    if (business) applyFields(fields, business.pageParams || { [businessField(page)]: business.id });
    if (page.id === 'P231' && business) fields.qId = business.questionnaireId;
  }
  const path = miniappPath(page, fields);
  if (business) parseMiniappPath(path);
  const configured = icon?.path === path;
  const message = pageProblem(page, fields) || (!identity ? '仅查询本地目录，指定协会后可核对实际入口。'
    : !configured && unverifiedParams(page, fields, business) ? '尚未在该协会核实这些业务参数，请选择协会实际配置的入口。' : '');
  return {
    ok: true, ready: !message, ...(message && { message }), identity,
    page: describePage(page, true), path, pageParams: fields, source: business?.source || (icon ? 'homeIcon.list' : 'catalog'),
    ...(business?.questionCount && { notice: business.questionCount === 1
      ? '打开所属投票评选页，唯一的题目默认展开。'
      : '打开所属投票评选页，包含多道题，请点选「' + business.questionName + '」。小程序不支持用路径直接展开指定题目。' }),
    ...(icon && { iconName: icon.name, typeName: icon.type }), ...(business && { business }),
  };
}

// C4, C5, C16: direct getWxCode calls and workflows share the same checked path, type and write ledger.
export async function bindMiniappCode(http, request, params, target) {
  if (!/^[1-9]\d*$/.test(target.shId) || !params?.path || Object.keys(params).some(k => !['path', 'shId', 'codeType'].includes(k))) {
    stop('超管出码须指定唯一协会及小程序路径，业务参数只支持 shId、path、codeType。');
  }
  const { page, fields } = parseMiniappPath(params.path);
  const path = miniappPath(page, fields);
  const codeType = checkCodeType(params.codeType, path);
  const problem = pageProblem(page, fields);
  if (problem) stop(problem);
  const proof = request[verifiedMiniappPage];
  if (proof) {
    if (!proof.ready || proof.identity?.shId !== target.shId || proof.path !== path) stop('目标协会或页面路径与核对结果不一致。');
  } else if (Object.keys(fields).some(k => k !== 'title')) {
    const resolved = await resolveMiniappPage(http, { shId: target.shId, branchId: request.branchId, adminId: request.adminId, path }, undefined, request.signal);
    if (!resolved.ready || resolved.path !== path) stop(resolved.message || '请先核对所属协会及页面参数。');
  }
  return { shId: target.shId, path, codeType };
}

// C6, C16: fetch only the image returned by the service, without sending the admin session.
async function saveCode(url, writeId, stateDir, fetcher, signal) {
  const timeout = AbortSignal.timeout(30000);
  const res = await fetcher(url, { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) throw new Error('下载图片失败。');
  const bytes = Buffer.from(await res.arrayBuffer());
  const jpeg = bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) && bytes.subarray(-2).equals(Buffer.from([255, 217]));
  const png = bytes.subarray(0, 16).equals(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
    && bytes.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'));
  if (!jpeg && !png) throw new Error('图片格式不符。');
  const dir = path.join(stateDir, 'miniapp-codes');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, writeId + (jpeg ? '.jpg' : '.png'));
  fs.writeFileSync(file, bytes, { flag: 'wx' });
  return file;
}

export function createMiniappWorkflows({ http, ledger, fetcher }) {
  return async function run(generate, params, { chooseAssociation, requestApproval, signal }) {
    if (!generate) return resolveMiniappPage(http, params, chooseAssociation, signal);
    if (params.offline || !(params.shId || params.chamber)) stop('生成二维码需要指定目标协会或打开协会会话。');
    const codeType = checkCodeType(params.codeType);
    const intent = analyzeIntent(params.task || params.query);
    if (intent.fullyNegated || intent.negatedText || intent.isReadOnlyQuery && params.task) stop('仅查询或禁止生成时请使用 workflow.miniapp.resolve_page。');
    const resolved = await resolveMiniappPage(http, params, chooseAssociation, signal, { requestApproval });
    if (!resolved.ready) return { ...resolved, ok: false, generated: false };
    const { identity, path: pagePath } = resolved;
    const write = await http.executeWrite({
      op: 'super.chamber.getWxCode', shId: identity.shId, [verifiedMiniappPage]: resolved,
      params: { shId: identity.shId, path: pagePath, codeType }, requestApproval, signal,
      task: params.task, reason: '生成' + (identity.chamberName || identity.shId) + '小程序「' + resolved.page.label + '」二维码',
    });
    const result = { ...resolved, generated: true, codeType, writeId: write.writeId, snapshotId: write.snapshotId };
    try {
      const url = new URL(write.data);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error();
      const tenant = /^\/shy\/(\d+)\/qrCode\//.exec(url.pathname);
      if (tenant && tenant[1] !== identity.shId) throw new Error();
      result.imageUrl = url.href;
      result.imageFile = await saveCode(url.href, write.writeId, ledger.stateDir, fetcher, signal);
    } catch {
      result.warning = result.imageUrl ? '出码已成功，图片未能保存，请使用图片链接，勿重复出码。' : '接口已返回成功，未能核实图片地址。请按写入回执核对，勿重复出码。';
    }
    return result;
  };
}
