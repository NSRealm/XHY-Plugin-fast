import fs from 'node:fs';
import { webServices } from './platform/index.mjs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fieldDiscovery } from './field-discovery.mjs';
import { buildBehaviorIndex, buildObjectIndex } from './behavior-index.mjs';
import { buildContractIndex } from './contract-recall.mjs';
import { distinct, isImpact, SITE_PREVIEW_OPS, taskRoute, writeRequirements } from './discovery.mjs';
import { analyzeIntent, BATCH_RE, deriveFacets, switchDirection, targetCount } from './intent.mjs';

const DEFAULT_CATALOG_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/catalog.json');

const DOMAIN_DESCRIPTIONS = new Map(Object.entries({
  activity: '活动、报名、签到与现场运营',
  activityVote: '活动表决任务',
  album: '相册、视频与图片',
  approval: '审批流程、节点配置与审批组',
  article: '文章、新闻动态、评论与发布审核',
  branch: '分会、分支机构与组织管理',
  cert: '证书模板、审核、颁发与查询',
  commerce: '供需对接、商家权益、商品、企业风采与广告位',
  committeeActivityTopic: '专委会活动主题',
  commonMenu: '协会常用菜单',
  community: '交流论坛、诚信评价、换届选举与专题文件',
  declare: '项目申报、申请人、评审与表决',
  document: '电子签章、文档与文件配置',
  exam: '技能考试、在线考试、知识竞赛与每日答题',
  exhibition: '展会、宴会排座与驿站管理',
  expert: '专家库、专家入库申请、分类与抽签',
  invoice: '订单、发票、支付与劳务代开',
  journal: '会刊',
  member: '会员、等级、职务、会费、报名费用与入退会',
  message: '短信记录、消息通知、回执消息与提醒任务',
  person: '个人、单位、人员资料与联系人',
  practitioner: '从业人员、执业岗位、从业类型与机构管理',
  productLib: '产品库',
  questionnaire: '问卷、表单、字段池与答卷统计',
  secretariatDept: '秘书处部门',
  sign: '签名码与签名状态',
  site: '官网、栏目、域名与证书部署',
  system: '系统设置、管理员账号、角色权限与通用服务',
  training: '在线培训、继续教育、在线课堂与学时',
}));

const sha256 = value => createHash('sha256').update(value).digest('hex');
const indexField = value => String(value ?? '').replace(/\r\n|[\r\n\t]/g, ' ');

function indexRow(entry) {
  const fields = [indexField(entry.id), indexField(entry.summary)];
  if (entry.keywords?.length) fields.push(entry.keywords.map(indexField).join('、'));
  return fields.join('\t');
}

const USAGE_LABELS = {
  reachable: '常规页面有触发链，但当前后端源码未匹配',
  conditional: '仅默认隐藏路由有触发链，且当前后端源码未匹配',
  untriggered: '前端保留调用代码但未找到有效触发入口，且后端未匹配',
  detached: '页面路由未注册或组件未挂载，且后端未匹配',
  'import-only': '前端仅导入未调用，且后端未匹配',
  'definition-only': '前端仅定义接口未调用，且后端未匹配',
};

function compactUsage(evidence) {
  const usage = evidence?.frontendUsage;
  if (!usage) return undefined;
  const pages = (usage.pages || [])
    .map(p => (p.menu?.length ? p.menu.join('/') : p.page) + (p.hidden ? '(隐藏路由)' : ''))
    .filter(Boolean)
    .slice(0, 2);
  const alt = usage.alternative;
  return {
    status: usage.status,
    reason: usage.reason,
    ...(pages.length ? { pages } : {}),
    ...(alt ? {
      alternative: {
        relation: alt.relation,
        reason: alt.reason,
        ops: alt.operations.map(o => o.id),
      },
    } : {}),
  };
}

function detail(entry) {
  const { id, summary, kind, domain, effect, verified, sig, tips, discoveryOnly, discoveryReason, supersededBy, authOnly } = entry;
  const hints = [];
  if (id === 'workflow.site.local_preview') hints.push('建站按全站风格单独设计自定义页脚，传 publicSettings.foot.patch.htmlFile 或 html。用 <!--xhy-support--> 放置协会易技术支持链接。仅替换首页模块并保留原页脚时传 keepFooter:true。');
  if (entry.evidence?.routeStatus) hints.push('当前后端源码未找到相同服务、方法和路径，不能据此确认接口可用或只读。');
  if (entry.evidence?.runtimePath) hints.push('读写以具体路径匹配到的操作为准。');
  const fu = entry.evidence?.frontendUsage;
  if (fu) {
    hints.push(`前端复核状态：${fu.status}（${USAGE_LABELS[fu.status] || fu.reason}）。`);
    if (fu.alternative) {
      const ops = fu.alternative.operations.map(o => o.id).join('、');
      const rel = fu.alternative.relation === 'current' ? '当前页面做法' : '相近功能（不可直接互换）';
      hints.push(`${rel}：${ops}。${fu.alternative.reason}`);
    }
  }
  if (entry.distinguishFrom || entry.evidence?.distinguishFrom) hints.push(`易混区分：${entry.distinguishFrom || entry.evidence.distinguishFrom}`);
  if (entry.sourceSignature) hints.push('按 sig 区分路径、URL、请求体和文件。declaredConstraints 包含其他校验组，不能全部视为本操作必填。');
  if (supersededBy) hints.push('已迁移，请按替代 ID 重新取详情。');
  else if (discoveryOnly) hints.push('仅供发现，执行工具会拦截此接口。');
  else if (entry.evidence?.routeStatus || entry.evidence?.runtimePath) hints.push('仅列出来源，核对对应业务页面和实际地址后再选择操作。');
  else if (authOnly) hints.push('通过 xhy_auth 管理后台登录，登录票据由登录流程处理。');
  else {
    if (kind === 'workflow') hints.push('通过 xhy_workflow 传 name 调用。');
    else if (SITE_PREVIEW_OPS.has(id)) hints.push('须先调用 workflow.site.local_preview 本地预览并看图精修，再通过 workflow.site.public_update / custom_module_save / compose_apply 写入后台；直接 xhy_write 会被拦截。');
    else if (effect === 'read') hints.push('通过 xhy_read 传 op 查询。');
    else hints.push('通过 xhy_write 传 op。');
    if (effect === 'reversible') hints.push('可逆写入前先留存改前快照。');
    else if (effect !== 'read') hints.push('实际执行前须由用户明确确认。');
  }
  if (sig === '(p?: Record<string, any>)' && !entry.backendRequest && !entry.frontendRequest) hints.push('目录尚未列明具体参数。');

  const result = {
    id, summary, kind, domain, effect, verified, sig, tips, discoveryOnly, discoveryReason, supersededBy, hints,
    ...((entry.entity || entry.evidence?.entity) ? { entity: entry.entity || entry.evidence.entity } : {}),
    ...((entry.scope || entry.evidence?.scope) ? { scope: entry.scope || entry.evidence.scope } : {}),
    ...((entry.sideEffects?.length || entry.evidence?.sideEffects?.length) ? { sideEffects: entry.sideEffects || entry.evidence.sideEffects } : {}),
    ...((entry.distinguishFrom || entry.evidence?.distinguishFrom) ? { distinguishFrom: entry.distinguishFrom || entry.evidence.distinguishFrom } : {}),
    ...((entry.distinguish || entry.evidence?.distinguish) ? { distinguish: entry.distinguish || entry.evidence.distinguish } : {}),
  };
  if (kind !== 'endpoint') return result;

  const { service, method, encoding, pathKind, path, associationOnly, frontendRequest, backendRequest, executionService, multipartFieldsOnly } = entry;
  const queryFields = frontendRequest?.queryFields || entry.queryFields;
  if (!path && frontendRequest?.pathVariants?.length > 1) hints.push('请从 pathVariants 选择与本次操作对应的 path。');
  else if (!path && !frontendRequest?.pathVariants?.length) hints.push('请提供前端配置中的具体 path。');
  if (frontendRequest) hints.push('frontendRequest 记录冻结前端的请求方式及观察到的传参。');
  if (backendRequest) hints.push('backendRequest.inputs 记录后端入参，body 描述整个请求体，context 由后端注入。');
  if (executionService) hints.push(`使用本次协会会话请求 ${method} ${catalogRequestPath(executionService, path)}。`);
  if (queryFields?.length && !discoveryOnly) {
    const body = frontendRequest?.bodyType === 'array' ? 'JSON 数组请求体' : 'JSON 请求体';
    hints.push(`query 传 URL 参数，params 传${body}。`);
  }
  if (multipartFieldsOnly) hints.push('multipart 文本字段通过 params 提供。');
  const placeholders = pathKind === 'template' && path
    ? [...new Set(Array.from(path.matchAll(/\{([^{}]+)\}/g), match => match[1]))]
    : undefined;
  return { ...result, service, method, encoding, pathKind, path, placeholders, queryFields, associationOnly, authOnly, executionService, frontendRequest, backendRequest };
}

const SYNONYMS = [
  ['高级会员', ['会员等级', 'job', 'jobId', 'memberList', 'stats']],
  ['普通会员', ['会员等级', 'job', 'jobId', 'memberList', 'stats']],
  ['会员等级', ['job', 'listV2', 'memberList', 'stats']],
  ['多少', ['人数', '统计', 'count', 'stats']],
  ['人数', ['统计', 'count', 'stats', 'list']],
  ['专委会', ['分支', 'branch', 'chamber_branch']],
  ['分会', ['分支', 'branch', 'chamber_branch']],
  ['分支机构', ['branch', 'chamber_branch', 'listWithOutSettledChamber']],
  ['开票', ['发票', 'invoice', 'orderList']],
  ['待开票', ['发票', 'invoice', 'orderList', 'invoiceStatus']],
  ['寸照', ['免冠寸照', '照片', 'person', 'photo']],
  ['持证', ['证书', 'cert', 'searchMemberCerts']],
  ['任职', ['职务', 'offer', 'memberOffer']],
  ['跟进', ['follow', 'memberFollow']],
  ['报名', ['参会', 'activity_user', 'registration']],
  ['签到', ['checkin', 'checkRecord', 'activity_user']],
  ['官网', ['站点', 'site', 'webSetting', 'infoApp']],
  ['建站', ['官网', '官网搭建', 'site', 'inspect', 'local_preview', 'compose_apply', 'preview']],
  ['搭建官网', ['官网搭建', '建站', 'site', 'inspect', 'local_preview', 'compose_apply', 'preview']],
  ['本地预览', ['local_preview', '自主绘图', '精修', '草稿']],
  ['自主绘图', ['local_preview', 'SVG', 'artwork']],
  ['自定义模块', ['自定义动态模块', 'showType', '100', 'custom_module_save', 'site']],
  ['页头', ['顶部', 'headSetting', 'updateHeadSetting', 'public_update']],
  ['页尾', ['页脚', '底部', 'footSetting', 'updateFootSetting', 'public_update']],
  ['页脚', ['页尾', '底部', 'footSetting', 'updateFootSetting', 'local_preview', 'public_update']],
  ['预览图', ['截图', '预览', '验收', 'preview', 'site']],
  ['证书部署', ['ssl', 'https', 'addHttps', 'deploy']],
  ['部署', ['deploy', 'ssl']],
  ['备注', ['updateNote', 'note', 'remark']],
  ['申请人', ['mms', 'declaration', 'declare']],
  ['项目申报', ['declare', 'declaration', 'mms']],
  ['微信文章', ['wechat', 'article', 'convert', 'crawl']],
  ['还原', ['回滚', '快照', 'snapshot', 'restore']],
  ['还没发', ['待颁发', '未颁发', 'searchMemberCerts']],
  ['未发出去', ['待颁发', '未颁发', 'searchMemberCerts']],
  ['没发出去', ['待颁发', '未颁发', 'searchMemberCerts']],
  ['导出来', ['导出', 'export']],
  ['撤下来', ['下线', '取消', '删除', 'online', 'delete']],
  ['新录', ['新增', '新建', '添加', 'save', 'add']],
  ['补录', ['memberShip', 'add', '缴费记录', '会费']],
  ['交过几次会费', ['会费', '缴费记录', '缴纳记录', 'getRecordByMemberId', 'memberShip']],
  ['交过会费', ['会费', '缴费记录', '缴纳记录', 'getRecordByMemberId', 'memberShip']],
  ['轮播', ['homeSlide', '轮播图', 'viewCarousel']],
  ['转到', ['转会', '分支机构', '归属', 'batchTransferMember']],
  ['转分会', ['转会', '分支机构', '归属', 'batchTransferMember']],
  ['打分', ['评分', 'score', 'scoreAnswerList']],
  ['选了什么', ['答案', '选项', '占比', 'answerStat']],
  ['改坏', ['还原', '回滚', '快照', 'snapshot', 'restore']],
  ['短信内容', ['短信正文', 'record_list', '发送状态']],
  ['入会申请详情', ['入会申请', '填报详情', 'getAnswerDetail', 'apply_user']],
  ['删除', ['移除']],
  ['移除', ['删除']],
  ['踢出', ['移除', '删除', 'saveGroupUser']],
  ['早鸟票', ['票种', '收费项', 'fee', 'signUp']],
  ['收费档位', ['票种', '收费项', 'fee', 'signUp']],
  ['抽成', ['分账', '比例', 'billingRatio']],
  ['首屏', ['首页', '轮播', '焦点图', 'homeSlide']],
  ['焦点图', ['轮播图', 'homeSlide', '首页轮播']],
  ['年费', ['会费', '缴费记录', 'memberShip']],
  ['头衔', ['职务', '任职', '等级']],
  ['后台号', ['管理员', '管理账号']],
  ['等着批', ['待审核', 'auditList']],
  ['导成', ['导出', 'export']],
  ['清掉', ['删除', '清理', 'delete']],
  ['往前挪', ['排序', '上移', 'move', 'sortOrder']],
  ['往后挪', ['排序', '下移', 'move', 'sortOrder']],
  ['挪一位', ['排序', '上移', 'move', 'sortOrder']],
  ['签过到', ['已签到', '签到名单', 'check_list']],
  ['自己报名', ['自主报名', '报名开关', 'updateSignInfo']],
  ['停售', ['下线', '停用', 'online']],
  ['停卖', ['下线', '停用', 'online']],
  ['别再卖', ['下线', '停用', 'online', 'fee']],
  ['评审小组', ['评审工作组', '工作组', 'getDeclareRecordsForAssign']],
  ['安排好', ['已分配', '分配']],
  ['评了', ['评审专家', '已分配', 'getRoundsByRecordId']],
  ['来评', ['评审专家', '已分配', 'removeExpertToRecord']],
  ['建档', ['新增', '录入', 'save']],
  ['录进去', ['新增', '录入', 'save']],
  ['滚动大图', ['轮播图', '轮播', 'homeSlide']],
  ['百分之几', ['占比', '比例', 'answerStat']],
  ['百分比', ['占比', '比例', 'answerStat']],
  ['再抽', ['继续抽取', '抽签', 'saveAndExtract']],
  ['抽一轮', ['继续抽取', '抽签', 'saveAndExtract']],
  ['转去', ['转会', '分支机构', '归属', 'batchTransferMember']],
  ['换到', ['转会', '分支机构', '归属', 'batchTransferMember']],
];

// C1, C4: concept normalization maps diverse colloquial phrasings directly onto canonical entity keys (__entity_<key>) and action signals.
const CONCEPT_PATTERNS = [
  ['__entity_company_admin', /(?:单位|企业|公司|机构)(?:的|里|内|下|中|对应)?(?:后台|系统)?(?:管理员|负责人|后台号|管理账号)/],
  ['__entity_assoc_admin', /(?:协会|商会|学会|本会|总会|分会|后台|系统)(?:的|里|内|下|中)?(?:后台)?(?:管理员|管理账号|管理员权限)/],
  ['__entity_approval_group', /(?:审批|流程(?:用户)?)(?:组|小组)|初审(?:这)?组|复审(?:这)?组|终审(?:这)?组/],
  ['__entity_declaration_expert', /专家评审组|评审工作组|专家工作组|评审小组|已分配.*(?:评审)?专家|(?:哪几位|哪些|交给).{0,6}专家|来评/],
  ['__entity_declaration', /项目申报|项目申请|申报记录|申报评审|评审意见|评审结果/],
  ['__entity_activity_signup_fee', /(?:活动|年会)?报名(?:收费|费用|票种)|收费档位|早鸟票|收费项(?!目申报)/],
  ['__entity_activity_billing_ratio', /分账比例|抽成比例|分成比例|分账/],
  ['__entity_miniapp_carousel', /小程序.{0,6}(?:首屏|首页|活动)?(?:轮播|焦点图|滚动大图|滚动.{0,4}图)|首屏轮播|首页轮播|焦点图|滚动大图|横幅|banner/i],
  ['__entity_web_carousel', /官网.{0,8}(?:视图轮播|轮播区|大轮播|轮播模块)|视图轮播/],
  ['__entity_member_level', /会员等级|会员职务|会籍等级|头衔/],
  ['__entity_member_offer', /会员任职|任职申请|任职记录|兼任|担任/],
  ['__entity_member_fee', /会费|年费|缴费记录|交费记录|缴费明细/],
  ['__entity_member_apply', /入会申请|申请入会|入库申请/],
  ['__entity_member_depart', /退会申请|退会|退籍/],
  ['__entity_member_cert', /持证记录|会员证书|电子证书|待颁发证书|已作废.*证|领证申请|颁证|发证/],
  ['__entity_cert_template', /证书模板|证书样式|证书底图|证书审核流程/],
  ['__entity_invoice_order', /发票|开票|对公转账|线下支付|线下汇款|订单|退款|劳务代开/],
  ['__entity_training', /培训|课程|网课|在线课堂|继续教育|学时|课时/],
  ['__entity_exam', /考试|技能考|竞赛|每日答题/],
  ['__entity_questionnaire', /问卷|调研|调查表|答卷|答题|选项占比/],
  ['__entity_sms_message', /短信|验证码流水|通知记录|回执消息|催办|提醒/],
  ['__entity_category', /文章栏目|新闻栏目|官网栏目|栏目排序|商会指南/],
  ['__entity_article', /文章|新闻动态|资讯|公告|稿件/],
  ['__entity_activity_signup', /报名名单|参会者|报名人员|签到|签过到|签退|自主报名|自己报名|按公司汇总.*报名|按企业.*报名/],
  ['__entity_activity', /活动|参会|年会|论坛/],
  ['__entity_web_site', /官网|站点|页头|页尾|页脚|导航|logo|配色|自定义模块/i],
  ['__entity_branch', /转会|转分会|换分会|调分会|分支归属|调到.*分会|转去.*分会|转到.*分会|分会|专委会/],
  ['__entity_member', /在册会员|会员名单|会员列表|会员总数|几位会员/],
  ['__entity_expert', /专家库|专家资料|新录.*专家|专家抽签|专家抽取|专家手机号/],
  ['__entity_exhibition_banquet', /展会|宴会|排座|桌次/],
  ['__entity_activity_vote', /表决|投票/],
  ['__entity_journal', /会刊|期刊/],
  ['__entity_album', /相册|图库|照片|视频/],
  ['__entity_member_follow', /跟进记录|回访记录/],
  ['__entity_practitioner', /从业人员|从业机构|从业类型|执业岗位|从业评价/],
  ['__act_delete', /删除|移除|移出(?:去)?|删掉|删去|去掉|踢出|清理|清除|清掉|作废/],
  ['__act_assign', /更换|换给|换成|改成|设为|设置为|指定为|改任|变更为|授予/],
  ['__act_offline', /下线|撤下|停用|停掉|停售|停卖|别再卖|下架|关闭|取消展示|停止展示/],
  ['__act_online', /上线|上架|启用|开启|恢复展示/],
  ['__act_export', /导出|导成|拉一份.*汇总表|下载.*表/],
  ['__act_import', /导入|批量录/],
  ['__act_audit', /审核|审批|评审|复核|驳回|通过或淘汰|等着批|待审核/],
];

function extractConcepts(text) {
  const s = String(text || '');
  const out = [];
  for (const [tag, re] of CONCEPT_PATTERNS) {
    if (re.test(s)) out.push(tag);
  }
  return out;
}

// C13: strip negated clarification clauses before indexing verified behavior/tips so "不是X" never boosts queries for X.
const NEGATED_CLAUSE_RE = /(?:而?且?)?(?:并不是|并非总是|并非|不是|不会|不能|不可|无法|不执行|不修改|不创建|不改变|不负责|不代表|不等于|无须|无需|不含|未包含|不保存|不提交|不要)[^，。；！？]*/g;
function positiveText(text) {
  return String(text || '').replace(NEGATED_CLAUSE_RE, ' ');
}

const FILLER_RE = /请帮我|帮我查|帮我把|帮我给|帮我|麻烦|请问|我想|我要|能否|能不能|可不可以|想要|想看看|想查|查一下|查一查|查查|看一下|看一看|看看|找一下|有没有|有哪些|有什么|是什么|怎么|如何|刚刚|刚才|昨天|今天|前天|现在|目前|已经|还没|还未|尚未|这个|那个|某个|某位|某名|某条|某篇|某家|某次|某种|某场|一个|一位|一名|一条|一笔|一张|一篇|一份|一场|一批|这些|那些|这份|这种|大家|所有人|一下子|一下|给我看|给我|(?<=^|[，。、\s])[给把将]|(?<!目)的|了(?!解)|[吗呢么吧啊]/g;
function stripFillers(query) {
  return String(query || '').replace(FILLER_RE, ' ').replace(/\s+/g, ' ').trim();
}

function stripPolitePrefix(query) {
  return String(query || '').trim().replace(/^(?:请帮我|帮我|麻烦|请问|我想|我要|能否|能不能|可不可以|可以|请)+/, '').trim();
}

function workflowSummary(summary) {
  return String(summary || '')
    .replace(/^先用\s*workflow\.site\.local_preview[^。]*。/, '')
    .replace(/（[^）]*）/g, ' ')
    .split(/[。；：:]/)[0];
}

function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const tokens = new Set();
  for (const m of s.matchAll(/[a-z0-9]+/g)) {
    const w = m[0];
    tokens.add(w);
    if (w.length >= 4) {
      for (const part of w.split(/(?=[A-Z])|[_-]/)) if (part.length >= 2) tokens.add(part);
    }
  }
  const camel = String(text || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  for (const m of camel.matchAll(/[a-z]{2,}/g)) tokens.add(m[0]);
  for (const m of s.matchAll(/[\u4e00-\u9fa5]+/g)) {
    const run = m[0];
    tokens.add(run);
    for (let i = 0; i < run.length - 1; i++) tokens.add(run.slice(i, i + 2));
    for (let i = 0; i < run.length - 2; i++) tokens.add(run.slice(i, i + 3));
  }
  return [...tokens];
}

// C4, C13: preserve the original text for permissions and actions. Only normalize the search projection.
function businessTerms(text) {
  const payment = /缴费|付款|支付|订单|会费|年费|交钱|交费|款项/.test(text);
  if (/论坛|帖子|主题帖/.test(text)) text = text.replace(/回复(?!了|给|消息|通知)/g, '回帖');
  if (/考试|考生|答卷|试卷|考卷|卷子/.test(text)) {
    text = text.replace(/卷子|试卷/g, '考卷').replace(/(?:题目|试题)(?:和|与|及)(?:作答|答案)/g, '试题与答案')
      .replace(/分值/g, '分数').replace(/报名的考生/g, '报名考生');
  }
  return text
    .replace(/分会(?=的?(?:历程|换届|届次|资料|详情))/g, '分支机构')
    .replace(/(?:第?几届|届次)/g, '届数')
    .replace(/选举的?投票/g, '选举')
    .replace(/费(?:用)?的?收费(?=类型|分类)/g, '费用')
    .replace(/还没(?:做完|办完|完成)|尚未完成/g, '未完成')
    .replace(/怎么配的|怎么设置的|如何配置的/g, '配置')
    .replace(/交费/g, '缴费')
    .replace(/(?:得|必须|需)(?=缴费)/g, '需要')
    .replace(/(?:允许|能够|还能|可以)(?:提交)?申请/g, '可申请')
    .replace(/绑(?:着|的是|的|了)/g, '绑定的')
    .replace(/(机构|部门|单位)的(?=[一-龥]{2})/g, '$1')
    .replace(/(?:详细|具体)(?:信息|资料|内容)/g, '详情')
    .replace(/排行榜|榜单/g, '排名')
    .replace(/菜单树/g, '路由权限')
    .replace(/报(?:上|了|过|完|好)(?:了)?名/g, '报名')
    .replace(/(?:还没|尚未|没有|未|没)(?:填(?:写|完)?|作答|答完)(?!报|充)/g, '未提交')
    .replace(/网课/g, '课程')
    .replace(/(?:第?[零一二两三四五六七八九十百\d]+|这|那|每|各|几)章(?!节|程|印)/g, '章节')
    .replace(/底版/g, '底板')
    .replace(/证书的模板/g, '证书模板')
    .replace(/(?:第[零一二两三四五六七八九十百\d]+|[这那一]道)题(?!目|库)/g, '题目')
    .replace(/(?:选择|单选|多选|判断|填空|问答)题/g, '题目')
    .replace(/线上培训/g, '在线培训')
    .replace(/申报项目/g, '项目申报')
    .replace(/培训的?课(?:程)?(?!时|表|包)/g, '培训课程')
    .replace(/一?门课(?:程)?/g, '课程')
    .replace(/(?:寄送|邮寄|快递|收件|配送)地址/g, '收货地址')
    .replace(/学员(?:花名册|名单)?|人名(?!单)/g, '人员')
    .replace(/花名册|列(?:个|一份|张)单子/g, '列表')
    .replace(/(?:还没|尚未|没有|未|没)交(?:上来|齐|上)?(?!易|流|通|接|换)/g, payment ? '未支付' : '未提交');
}

// C4, C13: score object coverage in the main operation title separately from menu and parameter text.
function objectPairs(text) {
  const nouns = text.replace(/分页|查询|查看|获取|列表|详情|信息|资料|新增|创建|更新|修改|删除|导出|导入|指定|异步|任务|支持|名单/g, ' ');
  return new Set([...nouns.matchAll(/(?=([一-龥]{2}))/g)].map(m => m[1]));
}

function objectWeights(text, frequencies, count) {
  const weights = [];
  let sum = 0;
  for (const pair of objectPairs(text)) {
    const n = frequencies.get(pair);
    if (!n) continue;
    const weight = Math.log(1 + count / n);
    weights.push([pair, weight]);
    sum += weight;
  }
  return weights.map(([pair, weight]) => [pair, weight / sum]);
}

// C4, C13: keep both ends of compound objects, e.g. 培训 / 报名人员 and 培训 / 课程 / 章节.
function objectScope(headline, required) {
  const noun = headline
    .replace(/^(?:分页|查询|按关键词|按筛选条件|查看|获取|新增|更新|创建|修改|更换|编辑|删除|导入|导出|异步|提交|批量|为指定|指定|在线)+/, '')
    .replace(/的/g, '')
    .split(/列表|清单|名单|详情|信息|任务|及|与|或|并|、/, 1)[0];
  const batch = /批量/.test(headline) || required?.some(key => /Ids$/.test(key));
  return {
    noun,
    parent: noun.length >= 4 ? noun.slice(0, 2) : '',
    qualifiers: noun.length >= 6 ? [...objectPairs(noun.slice(2, -2))] : [],
    child: noun.slice(-2),
    batch: Boolean(batch),
  };
}

// C4, C13: use verified parameter roles for ranking only. An observed page argument need not be required.
const OBJECT_KEYS = [
  [/分支机构|分会/, 'branchId'], [/收纳盒/, 'boxId'], [/考卷/, 'paperId'],
  [/课程|培训/, 'courseId'], [/章节/, 'sectionId'], [/展会/, 'exhibitionId'],
  [/会员/, 'memberId'], [/专家/, 'expertId'], [/问卷/, 'questionnaireId'],
  [/题目/, 'questionId'], [/活动/, 'activityId'], [/证书/, 'certId'],
  [/相册/, 'albumId'], [/单位|公司/, 'companyId'], [/栏目/, 'categoryId'],
];
const CONTENT_KEYS = [
  [/封面|配图|缩略图/, 'thumbImg'], [/底板/, 'pages'], [/标题|名字|名称/, 'title'],
  [/排序|顺序/, 'sortOrder'], [/说明|描述|介绍/, 'description'],
  [/(?:开始|起始)(?:时间|日期?)/, 'startTime'], [/(?:结束|截止)(?:时间|日期?)/, 'endTime'],
];
const REGISTRATION_DOMAINS = /继续教育|培训|活动|展会|考试/g;

// C4, C13: a restricted list, a binding or a status lookup has a narrower scope than its parent menu.
function readQualifiers(terms) {
  const cues = terms.match(/可申请|需要缴费|绑定|换届|届数|历程|报名考生|试题|答案|配置(?!了|过|的)/g) || [];
  return [...new Set(cues)];
}

// C4, C5: constrain only explicit operations. A general update has no authority to replace a swap or resend.
function matchesOperation(source, verb, count, terms) {
  const { headline, scope, profile } = source;
  if (!profile || !headline.includes(verb)) return false;
  if (verb === '离任') return scope.batch === (count === 'many')
    && profile.required.has(scope.batch ? 'offerIds' : 'offerId');
  if (verb === '通知') {
    if (!headline.includes('任务')) return false;
    if (/选中|勾选|指定|这几|那几/.test(terms)) return profile.required.has(count === 'many' ? 'executorIds' : 'executorId');
    if (/所有|全部|都|一键/.test(terms)) return profile.required.has('taskId') && !profile.required.has('executorIds');
    return profile.required.has('executorId');
  }
  if (verb === '重发') {
    const scopeWords = terms.replace(/没发成功/g, '失败').match(/回执|缴费|失败/g);
    return scopeWords ? scopeWords.every(word => headline.includes(word)) : headline.includes('短信');
  }
  if (verb === '交换') return !/宴会|晚宴|桌位/.test(terms) && /座位|座次|位子|席位/.test(headline);
  if (verb === '取消') return /定时/.test(headline);
  return true;
}

function verifiedProfile(ev, actions) {
  if (!ev?.sourceChecked || !ev.behavior || ev.routeStatus) return null;
  const behavior = businessTerms(positiveText(ev.behavior));
  const required = new Set(ev.required);
  const passed = new Set(ev.passed);
  const fields = new Set([...required, ...passed, ...(ev.params || [])]);
  const subject = behavior.split(/[，。；]/, 1)[0];
  return { required, passed, fields, behavior, subject, actions };
}

// C4, C13: a shared entity can span several controllers. Only trust recurring title terms unique to one family.
function familyOwners(sources) {
  const terms = new Map();
  const sizes = new Map();
  for (const { profile, family, entity, objects, headline } of sources) {
    if (!profile || !entity) continue;
    sizes.set(family, (sizes.get(family) || 0) + 1);
    for (const pair of objects) {
      const owner = terms.get(pair);
      if (!owner) terms.set(pair, { family, entity, titles: [headline] });
      else if (owner.family === family && owner.entity === entity) owner.titles.push(headline);
      else owner.family = null;
    }
  }
  const owners = new Map();
  for (const [pair, { family, entity, titles }] of terms) {
    if (!family || titles.length < 3 || titles.length < sizes.get(family) * 0.6) continue;
    // C4: where the pair always belongs to a longer name, require the whole name (e.g. 继续教育).
    const first = titles[0];
    let start = first.indexOf(pair), end = start + pair.length;
    while (start > 0 && titles.every(t => t.includes(first.slice(start - 1, end)))) start--;
    while (end < first.length && titles.every(t => t.includes(first.slice(start, end + 1)))) end++;
    owners.set(pair, { family, entity, name: first.slice(start, end) });
  }
  return owners;
}

function requestedFamilies(owners, weights, terms) {
  const selected = new Map();
  for (const [word] of weights) {
    const owner = owners.get(word);
    if (!owner || !terms.includes(owner.name)) continue;
    const { entity, family } = owner;
    if (!selected.has(entity)) selected.set(entity, family);
    else if (selected.get(entity) !== family) selected.set(entity, null);
  }
  return selected;
}

// C4, C13: moving one item may renumber neighbours. The input selects a position or a collection-wide rule.
function sortScope(profile, headline) {
  if (!profile) return null;
  if (profile.required.has('sortBy') || /重排|重置.*排序|重新整理.*排序/.test(headline)) return 'all';
  if (profile.required.has('id') && !/批量/.test(headline)) return 'one';
  return null;
}

// C4, C13: only a verified operation on the same object may narrow the candidate set.
function matchesObjectRequest(entry, source, facet, { name, detail, visibility, fields, count }) {
  const { headline, profile, scope } = source;
  const base = name.replace(/^业务/, '');
  if (!headline.includes(base)) return false;
  if (detail) return entry.effect === 'read' && headline.endsWith(base + '详情') && profile.required.has('id');
  if (entry.effect === 'read' || !facet.actions.some(action => action === 'update' || action === 'status')) return false;
  if (visibility) {
    if (!/显示|展示|可见|隐藏/.test(headline) || !/显示|展示|可见|隐藏/.test(profile.subject)) return false;
    const cardinality = entry.evidence.scope?.cardinality;
    return count === 'many' ? cardinality === 'batch' && scope.batch
      : cardinality === 'single' && !scope.batch && profile.required.has('id');
  }
  return facet.action === 'update' && count !== 'many' && profile.required.has('id')
    && fields.length > 0 && fields.every(([cue, key]) => cue.test(headline) && profile.required.has(key) && profile.passed.has(key));
}

// C13: two list searches can share a subject without sharing an endpoint or parameter contract.
function listSubject(headline) {
  return headline.match(/^(?:分页)?查询(?:指定)?(?:商会|协会)?(?:后台)?的?([一-龥]{2,12})列表$/)?.[1];
}

// C4: the distance moved and the destination index do not count as additional targets.
function requestedSortScope(terms) {
  if (/全部|所有|整体|重置|按.{1,8}(?:重排|排序)/.test(terms)) return 'all';
  const targets = terms.replace(/(?:挪|移|排到|调到|往[上下前后]调)(?:了|动|第)?[一二两三四五六七八九十百\d]+个?(?:位置|位|格|名)/g, '');
  const count = targetCount(targets);
  if (count === 'many') return null;
  return count === 'one' || /上移|下移|往[前后上下][挪调移]|挪一位/.test(terms) ? 'one' : null;
}

function evidenceFactor(source, terms, roles, fields, count, direction, registration) {
  const profile = source.profile;
  if (!profile) return 1;
  const { noun, child, parent } = source.scope;
  const exact = noun.length >= 2 && terms.includes(noun);
  const nested = parent && terms.includes(parent) && terms.includes(child);
  const confirmed = noun.length >= 2 && (profile.subject.includes(noun) || profile.actions.some(action => action.includes(noun)));
  let factor = 1;
  // C4: the registration owner determines which parent identifier can be used.
  if (registration && source.registration && registration !== source.registration) return 0.45;
  if (direction === 'create') {
    // C4, C13: a lookup with initialization or a full replacement is not an ordinary creation.
    if (/^(?:分页)?(?:查询|获取)|^全量更新/.test(source.headline)) return 0.35;
    if (exact && confirmed && /^(?:新建|创建|新增|添加)/.test(source.headline)) factor *= 1.6;
  }
  if (direction !== 'read' && confirmed && (exact || nested)) factor *= 1.25;
  if (!exact && !nested) return factor;
  // C4: different branches may have the same parent and leaf, such as follow-up types and service types.
  if (direction !== 'read' && source.scope.qualifiers.some(word => terms.includes(word) && profile.subject.includes(word))) factor *= 1.5;
  for (const [cue, key] of roles) {
    if (!cue.test(profile.subject) && !cue.test(source.headline)) continue;
    if (count === 'many' && profile.required.has(key + 's')) factor *= 1.4;
    if (!nested || !cue.test(profile.subject)) continue;
    if (profile.required.has(key) && profile.passed.has(key)) factor *= 2;
    else if (profile.required.has(key) || profile.passed.has(key)) factor *= 1.4;
    else if (direction !== 'read') factor *= 1.25;
  }
  for (const [cue, key] of fields) {
    if (!profile.fields.has(key)) continue;
    factor *= cue.test(profile.behavior) ? 1.85 : 1.45;
  }
  return Math.min(factor, 3);
}

// C4, C13: distinguish the object following the creation verb from a parent given earlier in the request.
function creationTarget(text) {
  const tail = text.split(/新建|新增|创建|添加|新加|增设|加上|(?<!参|附)[加添建](?=[一个场条份项门])/).at(-1);
  if (!tail || tail === text) return [];
  const noun = tail.split(/[，。！？、]|叫|名为|标题|名称|并|用来/, 1)[0]
    .replace(/^(?:这|那|一)?[个份场期篇条门项套种张道节]/, '').replace(/^新的?/, '');
  const pairs = [...objectPairs(noun.replace(/小程序|官网|网站|后台|管理端/g, ' '))];
  const distinct = pairs.filter(pair => !text.slice(0, -tail.length).includes(pair));
  return distinct.length ? distinct : pairs;
}

function prioritizeCreationTarget(scored, terms, roles, sourceText, idxByEntry) {
  const focus = creationTarget(terms);
  if (!focus.length) return;
  const matches = [];
  let best = 0;
  for (const item of scored) {
    best = Math.max(best, item.score);
    const source = sourceText[idxByEntry.get(item.entry)];
    if (!source.profile || !/^(?:新增|创建|添加|新建)/.test(source.headline)) continue;
    if (roles.length && !roles.some(([cue, key]) => cue.test(source.headline) || source.profile.fields.has(key))) continue;
    if (focus.includes(source.scope.child) && source.scope.qualifiers.length
        && !source.scope.qualifiers.some(word => terms.includes(word))) continue;
    if (focus.some(pair => source.headline.includes(pair) && source.profile.subject.includes(pair))) {
      const parentBound = roles.some(([cue, key]) => source.profile.passed.has(key) || source.profile.required.has(key)
        || (focus.includes(source.scope.child) && cue.test(source.scope.parent) && cue.test(source.profile.subject)));
      matches.push({ item, parentBound });
    }
  }
  for (const { item, parentBound } of matches) {
    if (item.score >= best * 0.2 || parentBound && item.score >= best * 0.1) item.score += best * 0.9;
  }
}

// C4, C13: normalize the object being looked up without changing intent, service or write filters.
function normalizeSearchTerms(query, verb, collection) {
  const terms = [];
  if (verb) terms.push(verb);
  if (verb === '取消' && /短信/.test(query)) terms.push('定时任务');
  if (collection) terms.push('列表');
  if (/发布审批|发布审核/.test(query) && /大会|活动|峰会|论坛|年会/.test(query)) terms.push('活动发布审核记录');
  if (/在册的?会员|会员花名册/.test(query)) terms.push('在册会员名单');
  if (/年费|会费/.test(query) && /缴费记录|明细|流水|补录|补上|补记/.test(query)) {
    terms.push('会员会费缴纳记录');
    if (/总共|汇总|总额|合计/.test(query)) terms.push('金额汇总');
  }
  if (/抽中|中奖|获奖/.test(query) && /人员|名单|人名|谁/.test(query)) terms.push('中奖人员名单');
  if (/专家/.test(query) && /打分|评分/.test(query) && /分类|类别|一类/.test(query)) terms.push('专家评审打分类别');
  if (/继续教育/.test(query)) {
    if (/考试/.test(query)) terms.push('继续教育考试');
    if (/课程|培训课|门课|什么课|哪些课/.test(query)) terms.push('继续教育培训课程');
  }
  if (/年会|峰会|论坛|研讨会|沙龙|讲座|大会/.test(query)) terms.push('活动');
  if (/日程|议程|时段安排/.test(query)) terms.push('活动日程');
  if (/新闻稿|稿件|新闻动态/.test(query)) terms.push('文章');
  if (/专家库|评审老师/.test(query)) terms.push('专家信息');
  if (/发证(?:用的?)?模板|办证(?:用的?)?模板/.test(query)) terms.push('证书模板');
  if (/持证人|领过证|已经?领(?:到|了)?证/.test(query)) terms.push('持证记录');
  if (/省市区|省辖|地市|行政区划|下辖区县/.test(query)) terms.push('下一级行政区划');
  if (/列表|表格|名单/.test(query) && /搜索条件|筛选条件|用于搜索|可搜索|可筛选|列.*(?:筛选|搜索)/.test(query)
      && /列|字段|表头/.test(query)) terms.push('可用于搜索的字段', '列配置');
  if (/报名/.test(query) && /订单|开票|付了多少/.test(query)) terms.push('报名订单');
  if (/没付|未付|待付|未支付|待支付/.test(query)) terms.push('待支付订单');
  if (/总价|多少钱|金额|那笔钱|[\d一二三四五六七八九十百千万][块元]/.test(query) && /报名|订单|缴费/.test(query)) terms.push('金额');
  if (/明细|流水/.test(query)) terms.push('记录');
  if (/短信/.test(query) && /发过|发的|发送|发给/.test(query)) terms.push('短信发送记录');
  if (BATCH_RE.test(query) && /删除|移除|删掉|清掉/.test(verb || query)) terms.push('批量删除');
  if (/(?:寄送|邮寄|快递|收件|配送)地址|寄(?:往|到|去)哪(?:儿|里)?/.test(query)) terms.push('收货地址');
  if (/(?:协会|商会|社团)(?:概况|介绍|简介)/.test(query)) {
    const collection = /下一级|下级|子栏目|各栏|几栏|哪些栏|多少栏|栏目列表|下面|底下/.test(query)
      && !/详情|正文|编号|序号|[iI][dD]/.test(query);
    terms.push(collection ? '商会简介列表' : '商会简介');
  }
  if (/(?:显示|可见|展示)(?:的|哪些|哪几)?列(?!表)|表头(?:列)?|列显隐/.test(query)
      && !/导入|导出|Excel|模板/i.test(query)) terms.push('展示列配置');
  return [query, ...terms].join(' ');
}

function expandQuery(query, verb, collection) {
  const cleaned = stripFillers(normalizeSearchTerms(query, verb, collection));
  const base = tokenize(cleaned || query);
  const extra = new Set(base);
  const lower = String(query || '').toLowerCase();
  for (const [trigger, alts] of SYNONYMS) {
    if (lower.includes(trigger.toLowerCase())) {
      for (const a of alts) for (const t of tokenize(a)) extra.add(t);
    }
  }
  return { base, expanded: [...extra], cleaned };
}

const ACTION_CUES = [
  // C1: queries about export tasks should rank the task lookup ahead of new exports.
  ['export', /导出(?!任务\s*的?\s*(?:列表|记录|状态|进度|结果))|导成(?:表|excel|word|清单|文件)/i],
  ['sync', /同步|补齐/],
  ['save', /保存|存下来/],
  ['read', /查询|查一查|查一下|查查|查看|看一下|看一看|看看|找一下|哪些|多少|给我看/],
  ['update', /更新|修改|调整|更换|编辑|改完/],
  ['delete', /删除|移除/],
  ['create', /新增|新建|创建|添加|发起|补录/],
];

export function catalogRequestPath(service, routePath) {
  if (service !== 'admin' || !routePath?.startsWith('/') || routePath.startsWith('//')) return routePath;
  const prefixed = routePath.startsWith('/admin/') ? routePath : '/admin' + routePath;
  return prefixed.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
}

export function pathMatchesEntry(entry, path) {
  if (!path) return true;
  const provided = catalogRequestPath(entry.service, path);
  const variants = entry.frontendRequest?.pathVariants;
  if (variants?.length) return variants.some(variant => catalogRequestPath(entry.service, variant.path) === provided);
  if (!entry.path) return true;
  const expected = catalogRequestPath(entry.service, entry.path);
  if (expected === provided) return true;
  if (!expected.includes('{')) return false;
  const pattern = expected.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+');
  return new RegExp('^' + pattern + '$').test(provided);
}

// C1: self-contained in-memory catalog compiled into the plugin bundle; zero source-code or external-doc dependency.
export function createCatalogIndex(catalogFile = DEFAULT_CATALOG_FILE, { linuxWeb = false } = {}) {
  const bytes = fs.readFileSync(catalogFile);
  const raw = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  // C25, C33: filter before building lookup tables, page trees, rankings and the full index.
  if (linuxWeb) {
    raw.entries = raw.entries.filter(entry => webServices.includes(entry.executionService || entry.service)
      || entry.id === 'workflow.snapshot.list');
    const byOp = new Map(raw.entries.map(e => [e.id, e]));
    for (const [name, page] of Object.entries(raw.discovery?.pages ?? {})) {
      const ops = page.ops.filter(id => byOp.has(id));
      if (!ops.length) delete raw.discovery.pages[name];
      else if (ops.length !== page.ops.length) {
        const read = ops.filter(id => byOp.get(id).effect === 'read').length;
        const unknown = ops.filter(id => byOp.get(id).effect === 'unknown').length;
        Object.assign(page, { ops, read, unknown, write: ops.length - read - unknown });
      }
    }
  }
  const catalogRev = linuxWeb ? sha256('linux-web:' + sha256(bytes)) : sha256(bytes);
  const entries = raw.entries || [];
  const knowledge = raw.discovery?.operations ?? {};
  const pagesIndex = raw.discovery?.pages ?? {};
  const entityLabels = raw.discovery?.entities ?? {};
  const canonicalEntityKeys = new Set(Object.keys(entityLabels).map(k => k.toLowerCase()));
  // C4: concrete paths must retain the association scope of their templates and known variants.
  const routePatterns = entries.filter(e => e.path?.includes('{') || e.frontendRequest?.pathVariants?.length);
  const byId = new Map();
  const byPath = new Map();
  const docTokens = [];
  const summaryTokens = [];
  const entryFacets = [];
  const sourceText = [];
  const objectFrequency = new Map();
  const bmFields = [];
  const conceptSets = [];
  const entryEntities = [];
  const compiledDistinguish = [];
  const df = new Map();
  const byDomain = new Map();
  let fullIndex;
  let sumSummaryLen = 0, sumActionLen = 0, sumAliasLen = 0, sumPageLen = 0, sumDetailLen = 0;

  const toTf = tokens => {
    const m = new Map();
    for (const t of tokens) m.set(t, (m.get(t) || 0) + 1);
    return m;
  };

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    e.evidence = knowledge[e.id];
    const usagePages = (e.evidence?.frontendUsage?.pages || [])
      .map(p => (p.menu || []).join('/')).filter(Boolean);
    const rawTitle = e.evidence?.title;
    const auditedActions = (e.evidence?.actions || []).filter(a => a && a !== rawTitle);
    const allPages = [...new Set([...(e.evidence?.menus || []), ...usagePages])];
    const entKey = e.entity || e.evidence?.entity || '';
    const entLabel = entKey ? (entityLabels[entKey] || '') : '';
    const aliases = e.evidence?.aliases || [];
    const wave = e.evidence?.wave1;
    // C13: only the published retrieval projection can improve ranking, never unknowns or sibling variants.
    const projection = wave?.retrievalText || wave?.summary;
    // C13: exclude raw backend comment titles (evidence.title and mirrored action[0]); index audited UI actions, menus and positive verified behavior.
    const headline = businessTerms((e.summary || '').split(/[（(。；，]/, 1)[0]);
    const objects = objectPairs(e.kind === 'workflow' ? (e.summary || '').split(/[。；]/, 1)[0] : headline.split(/[或及与]/, 1)[0]);
    for (const pair of objects) objectFrequency.set(pair, (objectFrequency.get(pair) || 0) + 1);
    sourceText.push({
      objects,
      headline,
      registration: headline.includes('报名') ? headline.match(REGISTRATION_DOMAINS)?.[0] : null,
      scope: objectScope(headline, e.evidence?.required),
      family: e.id.split('.', 1)[0],
      profile: verifiedProfile(e.evidence, auditedActions),
      actions: auditedActions.join(' '),
      pages: allPages.join(' '),
      pagesLower: allPages.map(p => p.toLowerCase()),
      behavior: positiveText(e.evidence?.behavior || ''),
      waveTokens: projection ? new Set(tokenize(positiveText(projection))) : null,
      aliases,
      entity: entKey,
      entityLabel: entLabel,
    });
    entryFacets.push(deriveFacets(e));
    // C1: an operation must appear once across the domain and full indexes.
    if (byId.has(e.id)) throw new Error(`目录含重复操作 ID「${e.id}」。`);
    byId.set(e.id, e);
    const pKey = [e.service, catalogRequestPath(e.service, e.path)].join(':');
    if (!byPath.has(pKey)) byPath.set(pKey, []);
    byPath.get(pKey).push(e);
    if (!byDomain.has(e.domain)) byDomain.set(e.domain, []);
    byDomain.get(e.domain).push(e);

    const summaryForIndex = e.kind === 'workflow' ? workflowSummary(e.summary) : e.summary;
    const sumToks = tokenize(summaryForIndex);
    const actToks = tokenize(auditedActions.join(' '));
    const aliasToks = tokenize([...(e.keywords || []), ...aliases, entLabel,
      ...(e.evidence?.routeStatus === 'frontend-only' ? usagePages : [])].join(' '));
    const pageToks = tokenize(allPages.join(' '));
    const detailToks = tokenize([e.id, e.path, e.name, e.domain, positiveText(e.evidence?.behavior || ''),
      ...(e.kind === 'workflow' ? [] : [e.sig, positiveText(e.tips || '')])].join(' '));
    sumSummaryLen += Math.max(1, sumToks.length);
    sumActionLen += Math.max(1, actToks.length);
    sumAliasLen += Math.max(1, aliasToks.length);
    sumPageLen += Math.max(1, pageToks.length);
    sumDetailLen += Math.max(1, detailToks.length);
    bmFields.push({
      summary: { tf: toTf(sumToks), len: Math.max(1, sumToks.length) },
      action: { tf: toTf(actToks), len: Math.max(1, actToks.length) },
      alias: { tf: toTf(aliasToks), len: Math.max(1, aliasToks.length) },
      page: { tf: toTf(pageToks), len: Math.max(1, pageToks.length) },
      detail: { tf: toTf(detailToks), len: Math.max(1, detailToks.length) },
    });

    const cTags = new Set(extractConcepts([summaryForIndex, ...auditedActions, ...(e.keywords || []), ...aliases, entLabel].join(' ')));
    const eEntSet = new Set();
    for (const ek of [entKey, ...(e.entities || []), ...(e.evidence?.entities || [])]) {
      if (!ek) continue;
      const low = ek.toLowerCase();
      eEntSet.add(low);
      cTags.add(`__entity_${low}`);
    }
    entryEntities.push(eEntSet);
    conceptSets.push(cTags);
    const rawDist = e.distinguish || e.evidence?.distinguish;
    compiledDistinguish.push(rawDist ? {
      preferRes: (rawDist.preferWhen || []).map(p => new RegExp(p, 'i')),
      excludeRes: (rawDist.excludeWhen || []).map(p => new RegExp(p, 'i')),
      conflictsWith: new Set(rawDist.conflictsWith || []),
    } : null);

    const baseSummarySize = sumToks.length;
    summaryTokens.push({ set: new Set([...sumToks, ...aliasToks]), size: baseSummarySize });
    const tokSet = new Set([...sumToks, ...aliasToks, ...detailToks, ...(e.evidence?.routeStatus === 'frontend-only' ? pageToks : [])]);
    docTokens.push(tokSet);
    for (const t of tokSet) df.set(t, (df.get(t) || 0) + 1);
  }

  const N = entries.length || 1;
  const avgLen = {
    summary: sumSummaryLen / N,
    action: sumActionLen / N,
    alias: sumAliasLen / N,
    page: sumPageLen / N,
    detail: sumDetailLen / N,
  };
  const bm25Term = (field, avg, tok, idf, b = 0.2) => {
    const tf = field.tf.get(tok);
    if (!tf) return 0;
    const k1 = 1.2;
    return idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (field.len / (avg || 1)))));
  };
  const domains = [...byDomain.keys()].sort();
  const ownersByTerm = familyOwners(sourceText);
  const resolveObject = buildObjectIndex(entries, sourceText);
  let behaviorIndex, contractIndex;
  const domainCounts = Object.fromEntries(domains.map(domain => [domain, byDomain.get(domain).length]));
  const services = [...new Set(entries.map(entry => entry.service))].sort();

  function find({ query = '', domain = '', service = 'all', effect = 'all', page = '', entity = '', action = '', channel = '', limit = 6 } = {}) {
    const k = Math.max(1, Math.min(15, Number(limit) || 6));
    const qStr = String(query || '').trim();
    const qLower = qStr.toLowerCase();
    const pageLower = String(page || '').trim().toLowerCase();
    const entityLower = String(entity || '').trim().toLowerCase();
    const actionFilter = String(action || '').trim().toLowerCase();
    const channelFilter = String(channel || '').trim().toLowerCase();
    const hasStructuredFilter = Boolean(pageLower || entityLower || actionFilter || channelFilter);
    const request = /^(GET|POST|PUT|DELETE|PATCH)\s+(\/\S+)$/i.exec(qStr);
    const exact = byId.get(qStr);
    const natural = !request && !exact && /[一-龥]/.test(qStr);
    const impact = natural && isImpact(qStr);
    const question = natural && (impact || isReadQuestion(qStr));
    // C4, C13: NEVER bypass fieldDiscovery or taskRoute when structured filters (page/entity/action/channel) are supplied; always intersect and report conflicts.
    const field = !request && !exact && fieldDiscovery(qStr, question, effect);
    const idxByEntry = new Map(entries.map((e, idx) => [e, idx]));
    const filterSummary = () => [page && `page=${page}`, entity && `entity=${entity}`, action && `action=${action}`, channel && `channel=${channel}`].filter(Boolean).join('、');
    function matchesFilters(e) {
      if (domain && e.domain !== domain) return false;
      if (service && service !== 'all' && e.service !== service) return false;
      if (effect === 'read' && e.effect !== 'read') return false;
      if (effect === 'write' && (e.effect === 'read' || e.effect === 'unknown' || e.evidence?.routeStatus)) return false;
      const idx = idxByEntry.get(e);
      if (pageLower) {
        const pagesArr = idx !== undefined ? sourceText[idx].pagesLower : [];
        if (!pagesArr.some(p => p.includes(pageLower))) return false;
      }
      if (entityLower) {
        const entSet = idx !== undefined ? entryEntities[idx] : new Set([String(e.entity || e.evidence?.entity || '').toLowerCase()].filter(Boolean));
        const entLab = (idx !== undefined ? sourceText[idx].entityLabel : '').toLowerCase();
        // C4: exact match for canonical entity keys (so entity="member" never pulls in member_fee/member_cert/member_offer).
        if (canonicalEntityKeys.has(entityLower)) {
          if (!entSet.has(entityLower)) return false;
        } else if (![...entSet].some(x => x.includes(entityLower)) && !entLab.includes(entityLower)) {
          return false;
        }
      }
      if (actionFilter) {
        const ef = idx !== undefined ? entryFacets[idx] : deriveFacets(e);
        if (ef.action !== actionFilter && !ef.actions?.includes(actionFilter)) return false;
      }
      if (channelFilter) {
        const ef = idx !== undefined ? entryFacets[idx] : deriveFacets(e);
        if (ef.channel !== channelFilter && !ef.channels?.includes(channelFilter)) return false;
      }
      return true;
    }
    if (exact) return matchesFilters(exact) ? { totalMatched: 1, items: [exact] } : { totalMatched: 0, items: [] };
    if (/^(?:\/?superAdmin\/chamber\/|superAdmin\s+chamber\s+)?getWxCode$/i.test(qStr) && service !== 'admin') {
      const items = ['super.chamber.getWxCode', 'workflow.miniapp.generate_qrcode', 'sms.getWxCode']
        .map(id => byId.get(id)).filter(item => item && matchesFilters(item));
      return { items: items.slice(0, k), totalMatched: items.length };
    }
    if (field) {
      // C4: explicitly block conflict when a business-form/local-scope task is combined with entity="source_pool_field".
      if (entityLower === 'source_pool_field' && field.targetScope === 'business_form') {
        field.guide.filter = '当前任务限定在业务表单或局部范围，与筛选条件 entity="source_pool_field"（全局级联源字段池）冲突；已拦截以防误删源字段池。';
        return { totalMatched: 0, items: [], fieldGuide: field.guide, readOnly: true, note: field.guide.filter };
      }
      let candidateIds = [...field.ids];
      // C4: ONLY include workflow.field.delete_from_source_pool when the task is explicitly DELETING from a source pool (never for create/update/isRequired).
      if (entityLower === 'source_pool_field' && field.targetScope === 'source_pool' && field.isDelete && !field.readOnly) {
        candidateIds = ['workflow.field.delete_from_source_pool', ...candidateIds];
      }
      const items = candidateIds.map(id => byId.get(id)).filter(e => e && matchesFilters(e) && (!field.readOnly || e.effect === 'read'));
      if (field.guide.xhy_read?.steps.some(step => !items.includes(byId.get(step.op)))) delete field.guide.xhy_read;
      if (!items.length) {
        field.guide.filter = hasStructuredFilter
          ? `当前结构化筛选条件（${filterSummary()}）与该字段/表单任务的业务范围无交集，请核对目标页面、业务对象或去掉冲突筛选条件。`
          : '当前筛选下没有对应操作，请去掉筛选条件重新查询。字段池使用 admin 服务，表单接口在 questionnaire 域。';
      }
      return { totalMatched: items.length, items: items.slice(0, k), fieldGuide: field.guide, readOnly: field.readOnly, ...(items.length ? {} : { note: field.guide.filter }) };
    }
    // C4, C13: on read-only queries, only allow read-shaped frontend-only entries (NEVER write/delete frontend-only entries like declaration.removeExpertToRecord).
    const isReadSafeFrontendOnly = (e, ef) => (
      e.evidence?.routeStatus === 'frontend-only'
      && (!ef?.action || ef.action === 'read' || ef.action === 'template')
    );
    const route = natural && taskRoute(qStr, question);
    if (route) {
      // C4, C5, C13: require a single verified object/action match and run it through the original filters.
      if (route.referent && !question && effect !== 'read') {
        const { noun, verb } = route.referent;
        const removal = verb === '删除';
        const matches = entries.filter((entry, i) => {
          const { profile, headline, scope } = sourceText[i];
          if (!profile || scope.batch || entry.effect === 'read' || entry.discoveryOnly || entry.supersededBy) return false;
          if (!profile.subject.includes(noun) || ![...profile.required].some(key => /^(?:id|.+Id)$/.test(key) && key !== 'shId')) return false;
          return removal
            ? entryFacets[i].action === 'delete' && headline.replace(/^(?:逻辑|软)?删除(?:指定)?/, '') === noun
            : entryFacets[i].action === 'status' && headline.replace(/^(?:切换|设置)/, '').replace(/(?:上下线|上线或下线)(?:状态)?$/, '') === noun;
        });
        if (matches.length === 1) {
          const result = find({ query: verb + noun, domain, service, effect, page, entity, action, channel, limit: 1 });
          if (result.items[0] === matches[0]) return { ...result, routed: true, totalMatched: 1,
            note: '已定位到' + noun + '的' + verb + '操作。执行前请核对当前协会及具体记录编号。' };
        }
      }
      // C4, C13: resolve a shared batch action by its exact input keys and verified upstream reads.
      if (route.binding && !question && !impact && !route.readOnly) {
        const targets = entries.filter((entry, i) => {
          const { profile } = sourceText[i];
          return profile && !entry.discoveryOnly && !entry.supersededBy && !entry.evidence.duplicateOf
            && entryFacets[i].action === 'delete' && entry.evidence.scope?.cardinality === 'batch'
            && profile.required.size === route.binding.length && route.binding.every(key => profile.required.has(key) && profile.passed.has(key))
            && route.ids.some(id => entry.evidence.relatedReads?.includes(id));
        });
        if (targets.length === 1 && matchesFilters(targets[0])) route.ids.unshift(targets[0].id);
        else {
          route.readOnly = true;
          route.note = '当前范围内未唯一匹配所选对象的操作，请核对报名名单和目标范围。';
        }
      }
      const items = route.ids.map(id => byId.get(id)).filter(e => {
        if (!e || !matchesFilters(e)) return false;
        if (!route.readOnly) return true;
        if (e.effect === 'read') return true;
        const idx = idxByEntry.get(e);
        const ef = idx !== undefined ? entryFacets[idx] : deriveFacets(e);
        return !impact && isReadSafeFrontendOnly(e, ef);
      });
      const conflictNote = hasStructuredFilter && !items.length
        ? `当前结构化筛选条件（${filterSummary()}）与该业务任务的目标接口无交集，请核对筛选条件是否与业务目标冲突。`
        : '';
      const note = [conflictNote, route.note, knowledge[route.inspect]?.behavior].filter(Boolean).join(' ');
      return { items: items.slice(0, k), totalMatched: items.length, readOnly: route.readOnly, note, routed: true };
    }
    // C4, C5: use a unique matching action to find related reads, never infer a deletion from the table alone.
    if (impact && /删除|移除|删掉/.test(qStr)) {
      const object = qStr.split(/删除|移除|删掉/).at(-1)
        .replace(/^(?:这个|该|一个|某个|这条)/,'').replace(/(?:造成|产生|有何|有什么|会|后|前|的?影响|的?后果|的?风险).*$/,'');
      if (object.length >= 2) {
        const actions = distinct(entries.filter(e => !e.discoveryOnly && !e.supersededBy && !e.authOnly &&
          (!domain || e.domain === domain) && (service === 'all' || e.service === service) &&
          writeRequirements(e) && [e.summary, ...(e.evidence?.actions || [])].some(name => name?.includes(object))));
        const action = actions.length === 1 && actions[0];
        const evidence = action?.evidence;
        const reads = [action && writeRequirements(action)?.source, ...(evidence?.earlierReads || []), ...(evidence?.relatedReads || [])];
        const related = distinct(reads.map(id => byId.get(id)).filter(e => e?.effect === 'read' && matchesFilters(e)));
        if (related.length) return { items: related.slice(0,k), totalMatched: related.length, readOnly: true,
          note: [evidence.behavior, '关联查询来自页面调用或涉及的数据表，不能证明覆盖全部影响。'].filter(Boolean).join(' ') };
      }
    }
    const filteredIdx = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.supersededBy && !request && e.id.toLowerCase() !== qLower) continue;
      if (!matchesFilters(e)) continue;
      // C1, C4: collapse secondary duplicate aliases (_2/_3/inner-admin) when their canonical endpoint is available under the same filters.
      if (!request && e.id.toLowerCase() !== qLower && e.evidence?.duplicateOf) {
        const canonical = byId.get(e.evidence.duplicateOf);
        if (canonical && matchesFilters(canonical)) continue;
      }
      if (impact && e.effect !== 'read') continue;
      if (question && e.effect !== 'read' && !isReadSafeFrontendOnly(e, entryFacets[i])) continue;
      if (e.id.startsWith('super.field.') && service === 'all' && !qLower.includes('super.field') && qStr) continue;
      filteredIdx.push(i);
    }

    if (!qStr) {
      const top = filteredIdx
        .map(i => entries[i])
        .sort((a, b) => (b.kind === 'workflow' ? 2 : b.verified ? 1 : 0) - (a.kind === 'workflow' ? 2 : a.verified ? 1 : 0))
        .slice(0, k);
      return { totalMatched: filteredIdx.length, items: top, domains: { ...domainCounts } };
    }

    if (request) {
      const method = request[1].toUpperCase();
      const candidates = filteredIdx.map(i => entries[i]).filter(e => e.method === method);
      const exact = candidates.filter(e => (
        e.path &&
        catalogRequestPath(e.service, e.path) === catalogRequestPath(e.service, request[2])
      ));
      const items = exact.length ? exact : candidates.filter(e => (
        (e.path?.includes('{') || e.frontendRequest?.pathVariants?.length) && pathMatchesEntry(e, request[2])
      ));
      return { totalMatched: items.length, items: items.slice(0, k) };
    }

    const intentObj = analyzeIntent(qStr);
    // C4, C5: resolve a pronoun only to the object of a preceding state clause. Never restore its action.
    const antecedent = intentObj.positiveText.includes('它')
      && intentObj.clauses[0]?.compact.match(/^[这那该][笔个条张份]([一-龥]{2,10})不用再处理了?$/)?.[1];
    const searchQuery = natural && intentObj.positiveText
      ? (antecedent ? intentObj.positiveText.replace('它', antecedent) : intentObj.positiveText) : qStr;
    const politeStripped = stripPolitePrefix(searchQuery);
    const politeLower = politeStripped.toLowerCase();
    const departureEdit = intentObj.action === 'update' && /改|编辑|更新/.test(searchQuery)
      && /离任(?:的)?(?:日期|时间|原因|备注|附件|详情|记录)/.test(searchQuery);
    const verb = natural && !question ? (departureEdit ? '离任' : intentObj.spokenVerb) : '';
    const terms = natural ? businessTerms(searchQuery) : searchQuery;
    const collection = question && /哪些|都有谁|哪几|清单|列一下|列出来|都有什么|都有啥|列表/.test(terms)
      && !/详情|明细|单个|[这那某该](?:一?[个条份场项篇]|笔)|编号|字段|筛选|权限|流程|配置|盘点|和|以及|指派|分配|查不到|找不到|核对|比对/.test(searchQuery);
    const { base, expanded, cleaned } = expandQuery(terms, verb, collection);
    const weights = natural ? objectWeights(cleaned, objectFrequency, N) : [];
    const detail = question && /详情|这门|那门|该课|编号/.test(terms) && !collection;
    const continuing = /继续教育/.test(searchQuery);
    const educationObject = continuing && !/表单|字段|小程序|二维码|页面|路径|导入|导出模板/.test(searchQuery)
      ? /报名/.test(terms) || /学员/.test(searchQuery) ? /报名/
        : /套餐/.test(searchQuery) ? /套餐/
        : /考试/.test(searchQuery) ? /考试/
        : /课程|培训课|门课|什么课|哪些课/.test(terms) ? /课程/ : null
      : null;
    const ordinaryTraining = !continuing && /培训课|在线培训|普通培训/.test(terms);
    const direction = !question && intentObj.action;
    const transition = natural && !question && switchDirection(intentObj.positiveText);
    // C4, C13: generating a code or a file can update an existing record. Reserve the extra weight for record edits.
    const creating = direction === 'create' && (verb === '新增' || /新增|新建|新添|创建|添加|补录|录入/.test(searchQuery));
    const updating = direction === 'update' && /改|换|编辑|更新|更正|修正|修一下|挪|调到|调至/.test(searchQuery);
    const editing = (creating || updating) && !(intentObj.positiveActions.has('create') && intentObj.positiveActions.has('update'));
    const preciseVerb = ['交换', '离任', '重发', '取消', '通知'].includes(verb);
    const stateChange = !question && terms.match(/必修|选修|回避/)?.[0];
    const visibility = (direction === 'status' || direction === 'update') && /隐藏|显示|展示|可见|藏起来|先藏/.test(terms);
    const count = editing || direction === 'delete' || direction === 'audit' || visibility || preciseVerb || stateChange ? targetCount(searchQuery) : null;
    const qualifiers = question ? readQualifiers(terms) : [];
    const sharedTags = question && /共同|共有|都有的/.test(terms) && /标签/.test(terms);
    const sorting = direction === 'sort' ? requestedSortScope(terms) : null;
    const families = requestedFamilies(ownersByTerm, weights, terms);
    const soleOwner = families.size === 1 && families.values().next().value;
    const roles = OBJECT_KEYS.filter(([cue]) => cue.test(terms));
    const fields = editing ? CONTENT_KEYS.filter(([cue]) => cue.test(terms)) : [];
    const aggregate = question && /多少|总量|总数|人数|合计|统计|汇总|分布/.test(terms) && !/明细|逐条/.test(terms);
    const joinGroup = creating && terms.match(/(?:加进|拉进|添到)[^，。]{0,16}(部门|小组|团队)/)?.[1];
    const object = natural && !impact && !intentObj.fullyNegated && (detail || visibility && count || updating && fields.length)
      ? resolveObject(terms) : null;
    const owners = terms.includes('报名') ? new Set(terms.match(REGISTRATION_DOMAINS)) : null;
    const registration = owners?.size === 1 ? owners.values().next().value : null;
    const exportList = direction === 'export' && /名单|列表|清单|筛选/.test(terms) && !/图片|扫描件|附件/.test(terms);
    const qConcepts = natural ? extractConcepts(searchQuery) : [];
    const qEntKeys = qConcepts.filter(t => t.startsWith('__entity_')).map(t => t.slice(9));
    const qActConcepts = qConcepts.filter(t => t.startsWith('__act_'));
    const filteredIdSet = new Set(filteredIdx.map(i => entries[i].id));
    const intent = ACTION_CUES.find(([, cue]) => cue.test(searchQuery));
    const context = intent ? tokenize(stripFillers(searchQuery).replace(intent[1], '')) : [];
    let scored = [];
    const suppressedByTwin = new Set();
    const semantic = natural && !impact && !intentObj.fullyNegated && (question || updating)
      ? (behaviorIndex ??= buildBehaviorIndex(sourceText)).retrieve(terms) : null;
    const contract = natural && !impact && !intentObj.fullyNegated && (question || direction)
      ? (contractIndex ??= buildContractIndex(entries, sourceText)).retrieve(terms, question ? 'read' : direction, count) : null;

    for (const i of filteredIdx) {
      const e = entries[i];
      const tSet = docTokens[i];
      const sSet = summaryTokens[i];
      const ef = entryFacets[i];
      const bf = bmFields[i];
      const cSet = conceptSets[i];
      const eEntSet = entryEntities[i];
      const dist = compiledDistinguish[i];

      // C4, C5: hard facet exclusion (not soft score reduction) for strictly incompatible actors, directions, channels, and structured distinguish rules.
      if (natural) {
        const source = sourceText[i];
        if (transition && source.profile && e.effect !== 'read' && ef.actions.includes('status')
            && switchDirection(source.headline) === -transition) continue;
        if (departureEdit && count === 'many' && e.effect !== 'read') continue;
        if (preciseVerb && e.effect !== 'read' && !matchesOperation(source, verb, count, terms)) continue;
        if (stateChange && count && source.profile && e.effect !== 'read'
            && source.headline.includes(stateChange) && source.scope.batch !== (count === 'many')) continue;
        if (sharedTags && source.profile) {
          const signUp = /报名|参会|活动身份/.test(terms);
          if (signUp && source.profile.required.has('subjectIds')) continue;
          if (!signUp && /会员|单位|个人/.test(terms) && source.profile.required.has('signUserIds')) continue;
        }
        if (sorting === 'one' && ef.action === 'sort' && sortScope(source.profile, source.headline) === 'all') continue;
        // C4, C13: updates to counters after deletion do not make a delete endpoint an editor.
        if (ef.action === 'delete' && !intentObj.positiveActions.has('delete')
            && /^(?:批量|逻辑|软)*(?:删除|移除)/.test(e.summary)) continue;
        // C4, C13: do not rank a destructive alternative for a creation request, even as a fallback.
        // C4, C13: a verified single departure ends an appointment, even when its storage uses a soft delete.
        if (ef.action === 'delete' && !(verb === '离任' && source.profile?.required.has('offerId'))
            && !ef.actions.includes(direction) && !intentObj.positiveActions.has('delete') && !question
            && (direction === 'create' || /删除|移除|清空|清除/.test(e.summary))) continue;
        if (direction === 'delete' && ef.actions.includes('create') && !ef.actions.includes('delete')) continue;
        if (educationObject && (!e.id.startsWith('continueEducation.') || !educationObject.test(e.summary))) continue;
        if (continuing && /^(?:training|examination|dailyAnswer)\./.test(e.id)) continue;
        if (ordinaryTraining && e.id.startsWith('continueEducation.')) continue;
        if (intentObj.actor === 'admin' && ef.actor === 'mms') continue;
        if (intentObj.action === 'import' && ef.action === 'export' && !ef.actions?.includes('import')) continue;
        if (intentObj.action === 'export' && ef.action === 'import' && !ef.actions?.includes('export')) continue;
        if (intentObj.action === 'template' && ef.action !== 'template' && !ef.actions?.includes('template')) continue;
        if (intentObj.action === 'audit' && !ef.actions?.includes('audit') && ['submit', 'export', 'notify', 'read'].includes(ef.action)) continue;
        if (intentObj.channel === 'miniapp' && ef.channel === 'web' && !ef.channels?.includes('miniapp')) continue;
        if (intentObj.adminKind === 'company' && e.id.startsWith('chamber_admin.')) continue;
        if (intentObj.adminKind === 'association' && e.id === 'user.manage.changeCompanyAdmin') continue;
        // C4: exclude endpoints whose action is explicitly forbidden in negated clauses unless positive clauses request that action on another target.
        if (ef.action && intentObj.forbiddenActions?.has(ef.action) && !intentObj.positiveActions?.has(ef.action)) continue;
        // C4, C13: apply structured distinguish exclusion rules programmatically when a conflicting twin is available.
        if (dist) {
          const preferHit = dist.preferRes.some(r => r.test(searchQuery));
          const excludeHit = dist.excludeRes.some(r => r.test(searchQuery));
          if (excludeHit && !preferHit && [...dist.conflictsWith].some(cid => filteredIdSet.has(cid))) {
            continue;
          }
          if (preferHit && !excludeHit) {
            for (const cid of dist.conflictsWith) suppressedByTwin.add(cid);
          }
        }
      }

      let score = 0;

      const idLow = String(e.id || '').toLowerCase();
      const pathLow = String(e.path || '').toLowerCase();
      if (idLow === qLower || (pathLow && pathLow === qLower)) score += 100;
      else if ((pathLow && pathLow.includes(qLower)) || idLow.includes(qLower)) score += 35;

      const sumLow = String(e.summary || '').toLowerCase();
      if (sumLow && (sumLow.includes(qLower) || (politeLower.length >= 2 && sumLow.includes(politeLower)))) score += 30;
      const allKeywords = [...(e.keywords || []), ...(sourceText[i].aliases || [])];
      if (allKeywords.some(kw => {
        const kwLow = kw.toLowerCase();
        return kwLow === qLower || qLower.includes(kwLow)
          || (politeLower.length >= 2 && (kwLow === politeLower || politeLower.includes(kwLow)))
          || (politeLower.length >= 4 && kwLow.includes(politeLower));
      })) score += 28;

      // C1, C4: field-weighted BM25 across summary, aliases/keywords, audited UI actions, console pages, and detail/behavior.
      const waveTokens = natural && sourceText[i].waveTokens;
      let waveScore = 0, waveHits = 0;
      for (const tok of base) {
        const idf = Math.log(1 + N / (1 + (df.get(tok) || 1)));
        if (waveTokens && tok.length >= 2 && waveTokens.has(tok)) {
          waveHits++;
          // C13: a phrase in a conditional branch alone must not get the title boost.
          const card = e.evidence.wave1.answerCard;
          waveScore += idf * (tok.length >= 3 && (!card || card.title.includes(tok)) ? 2.5 : 1);
        }
        const sScore = bm25Term(bf.summary, avgLen.summary, tok, idf, 0.1) * 2.6;
        const aScore = bm25Term(bf.alias, avgLen.alias, tok, idf, 0.1) * 2.5;
        const acScore = bm25Term(bf.action, avgLen.action, tok, idf, 0.15) * 0.9;
        const pgScore = bm25Term(bf.page, avgLen.page, tok, idf, 0.15) * 0.6;
        const dScore = bm25Term(bf.detail, avgLen.detail, tok, idf, 0.2) * 0.8;
        score += Math.max(sScore, aScore) + acScore * 0.35 + pgScore * 0.25 + dScore * 0.4;
      }
      for (const tok of expanded) {
        if (tSet.has(tok)) {
          const idf = Math.log(1 + N / (1 + (df.get(tok) || 1)));
          const sHit = bm25Term(bf.summary, avgLen.summary, tok, idf, 0.1);
          score += sHit > 0 ? sHit * 1.15 : idf * 0.85;
        }
      }
      // C1, C4: connect canonical catalog entity tags (__entity_<key>) directly into retrieval scoring.
      if (qEntKeys.length) {
        const canonicalHits = qEntKeys.filter(ek => eEntSet.has(ek)).length;
        const conceptHits = qEntKeys.filter(ek => cSet.has(`__entity_${ek}`)).length;
        if (canonicalHits > 0) score *= (1 + 0.30 * Math.min(canonicalHits, 2));
        else if (conceptHits > 0) score *= 1.08;
        else score *= 0.78;
      }
      if (qActConcepts.length && qActConcepts.some(t => cSet.has(t))) {
        score *= 1.08;
      }
      // C4, C13: structured distinguish preference & demotion scoring.
      if (natural && dist) {
        const preferHit = dist.preferRes.some(r => r.test(searchQuery));
        const excludeHit = dist.excludeRes.some(r => r.test(searchQuery));
        if (preferHit && !excludeHit) score *= 1.38;
        else if (excludeHit && !preferHit) score *= 0.2;
      }

      if (natural && e.evidence) {
        const { behavior } = sourceText[i];
        let behaviorBonus = 0;
        for (const word of base) {
          if (word.length < 2) continue;
          if (behavior && behavior.includes(word)) behaviorBonus += word.length * 0.25;
        }
        score += Math.min(behaviorBonus, 5);
      }
      // C4, C13: a semantic-only match can supply a read candidate, never a new write.
      if (score <= 0 && question && e.effect === 'read' && (semantic?.scores.get(i) >= 0.25 || contract?.has(i))) score = 1;
      if (score <= 0) continue;

      // C1, C4, C13: reward summary/action coverage rather than relying on exact-string memorization or crushing unmatched routes.
      if (natural && base.length) {
        let sumHits = 0;
        for (const tok of base) if (sSet.set.has(tok)) sumHits++;
        const coverage = sumHits / base.length;
        const precision = sSet.size ? sumHits / Math.max(sSet.size, base.length) : 0;
        score *= (0.65 + 0.85 * coverage + 0.25 * Math.min(precision, 1));
        if (waveHits >= 3) score += waveScore * (0.8 + waveHits / base.length);
      }
      if (politeLower && sumLow === politeLower && (!e.discoveryOnly || e.evidence?.frontendUsage?.status === 'reachable')) score += 25;

      if (e.kind === 'workflow') {
        const wfCoreHit = (e.keywords || []).some(kw => {
          const low = kw.toLowerCase();
          return qLower.includes(low) || low.includes(qLower) || base.some(tok => tok.length >= 2 && low.includes(tok));
        });
        score *= wfCoreHit ? 1.55 : 0.85;
      } else if (e.verified) score *= 1.2;
      else if (e.discoveryOnly && e.evidence?.frontendUsage?.status !== 'reachable') score *= 0.92;
      else if (!e.searchAction && !e.evidence?.routeStatus && e.sig === '(p?: Record<string, any>)') score *= 0.8;

      // Keep curated primary searchAction preference among backend variants while giving frontend-only entries equal action matching.
      const entryAction = e.searchAction || (e.evidence?.routeStatus ? ef.action : null);
      if (intent && entryAction) {
        if (intent[0] === entryAction && context.filter(token => tSet.has(token)).length >= 2) score *= 1.65;
        else if (intent[0] !== entryAction) score *= 0.7;
      }

      if (natural) {
        const idSum = `${e.id} ${e.summary || ''}`;
        if (weights.length) {
          const { objects, headline, scope } = sourceText[i];
          let coverage = 0, hits = 0;
          for (const [pair, weight] of weights) if (objects.has(pair)) {
            coverage += weight;
            hits++;
          }
          const shape = detail ? /详情/.test(headline) : collection && /列表|清单|名单|分页查询/.test(headline);
          const precision = hits / Math.max(1, objects.size);
          const exactObject = shape && hits >= 2 && precision === 1;
          score *= 1 + coverage * (shape ? 0.4 + precision * (exactObject ? 5 : 2) : 0.15);
          if (scope.parent && terms.includes(scope.parent) && terms.includes(scope.child)
              && (shape || ef.actions.includes(direction))) score *= 1.35;
          if (exportList && ef.action === 'export' && /扫描件|附件|单张|单份/.test(headline)) score *= 0.5;
          if (count && ef.actions.includes(direction) && scope.batch) score *= count === 'many' ? 1.65 : 0.4;
          const { profile, family, entity } = sourceText[i];
          // C13: distinguish a grouped result from a list of raw records with a total count.
          if (aggregate && profile && e.evidence.scope?.cardinality === 'aggregate'
              && /统计|汇总|人数|分布/.test(headline) && !/明细|分页/.test(headline)
              && weights.some(([word]) => objects.has(word) && !/统计|汇总|人数|分布|数据|协会|总数|数量/.test(word))) {
            const period = /上月|上个月|本月|去年|今年|近.{1,4}[天月年]/.test(terms);
            score *= period && profile.required.has('startTime') && profile.required.has('endTime') ? 1.8 : 1.45;
          }
          // C13: a specialised grouping or mode needs evidence in the request.
          if (question && profile && ef.action === 'read') {
            const group = headline.match(/^按([一-龥]{2,8})分组查询/)?.[1];
            if (group && !terms.includes(group) && !/分组|分开/.test(terms)
                && [...profile.fields].some(key => /Mode$|^groupBy$/.test(key))) score *= 0.6;
          }
          if (profile && stateChange && ef.actions.includes('status') && headline.includes(stateChange)) score *= 3;
          if (question && profile && /组.{0,8}(?:谁|成员|人员)/.test(terms) && profile.required.has('groupId')) score *= 1.5;
          if (profile && qualifiers.length && ef.action === 'read') {
            const hits = qualifiers.filter(word => headline.includes(word));
            if (hits.length) {
              const bound = roles.some(([, key]) => profile.required.has(key));
              const confirmed = hits.some(word => profile.subject.includes(word) || profile.actions.some(a => a.includes(word)));
              score *= 1 + Math.min(2, hits.length) * 0.6 + (bound ? 0.6 : 0) + (confirmed ? 0.6 : 0);
            }
          }
          const owner = families.get(entity);
          if (profile && families.size && !hasStructuredFilter) {
            if (owner && owner !== family) score *= 0.3;
            else if (ef.actions.includes(direction) && fields.some(([, key]) => profile.passed.has(key))) {
              // C4: a date or name alone cannot establish ownership of the record being edited.
              if (family === owner) score *= 2;
              else if (soleOwner && !families.has(entity)) score *= 0.5;
            }
          }
          if (sorting && ef.action === 'sort' && sortScope(profile, headline) === sorting) {
            score *= sorting === 'one' && profile.required.has('sortOrder') ? 2 : 1.6;
          }
          // C13: a nested edit targets the child mentioned in both the title and the checked behaviour.
          if (updating && ef.action === 'update' && profile && roles.some(([cue, key]) => {
            const parent = profile.subject.match(cue)?.[0];
            return parent && profile.passed.has(key) && weights.some(([word]) =>
              headline.includes(word) && profile.subject.includes(parent + word) && !roles.some(([re]) => re.test(word)));
          })) score *= 1.4;
          if ((editing && ef.actions.includes(direction)) || (question && ef.action === 'read')) {
            score *= evidenceFactor(sourceText[i], terms, roles, fields, count, question ? 'read' : direction, registration);
          }
        }
        // C4, C13: rank the requested action within a business object, after the normal scope filters.
        if (verb) {
          const aligned = preciseVerb ? e.effect !== 'read'
            : direction === 'sort' ? ef.actions.includes('sort')
            : verb === '复制' ? /复制/.test(e.summary)
            : verb === '新增' ? ef.actions.includes('create')
            : verb === '修改' ? ef.actions.includes('update')
            : verb === '导出' ? ef.actions.includes('export')
            : verb === '导入' ? ef.actions.includes('import') : ef.actions.includes('delete');
          if (aligned) score *= preciseVerb || verb === '复制' ? 2.5 : 1.6;
        }
        if (intentObj.actor === 'mms' && ef.actor === 'mms') score *= 1.4;
        if (intentObj.action && ef.action) {
          const actMatch = intentObj.action === ef.action || ef.actions?.includes(intentObj.action);
          // C4, C13: a sort or status change can also update data without being a general edit.
          if (editing && actMatch && ['sort', 'status', 'notify'].includes(ef.action)
              && !(updating && /^(?:修改|编辑)/.test(e.summary) && ef.action === 'status')) score *= 0.5;
          else if (actMatch) score *= editing ? 1.8 : 1.25;
          else if (editing && (ef.action === 'create' || ef.action === 'update')) score *= 0.5;
          else if (['create', 'delete', 'export', 'import', 'audit', 'status', 'sort', 'notify'].includes(intentObj.action) && ef.action === 'read') score *= 0.5;
          else if (intentObj.action === 'import' && ef.action === 'template') score *= 0.25;
          else if ((intentObj.action === 'delete' && ef.action === 'create') || (intentObj.action === 'create' && ef.action === 'delete')) score *= 0.2;
        }
        if (intentObj.channel === 'web' && ef.channel === 'miniapp' && !ef.channels?.includes('web')) score *= 0.35;

        // C4: prevent opposite business entities and mismatched sub-objects from misranking.
        if (qStr.includes('入会') && !qStr.includes('退会') && /退会|depart/i.test(idSum)) score *= 0.15;
        if (qStr.includes('退会') && !qStr.includes('入会') && /入会|apply_user/i.test(idSum)) score *= 0.15;
        if (qStr.includes('问卷') && !qStr.includes('会员') && e.id.startsWith('workflow.member.')) score *= 0.2;
        if (qStr.includes('专家') && !qStr.includes('会员') && e.id.startsWith('workflow.member.')) score *= 0.2;
        if (qStr.includes('管理员') && !/报名|活动|备注/.test(qStr) && e.id === 'signUp.importAdminRemark') score *= 0.2;
        if (/已分配.*评审专家|评审专家/.test(qStr) && !/工作组|评审组/.test(qStr) && /工作组|deleteGroup/i.test(idSum)) score *= 0.25;
        if (/打分|评分结果|得分/.test(qStr) && !/类别|分类|评分项|模板/.test(qStr) && /category|类别|分类/.test(idSum)) score *= 0.45;
      }
      scored.push({ entry: e, score });
    }

    if (natural && creating && editing && count !== 'many') prioritizeCreationTarget(scored, terms, roles, sourceText, idxByEntry);
    if (suppressedByTwin.size) {
      for (const item of scored) {
        if (suppressedByTwin.has(item.entry.id)) {
          const d = compiledDistinguish[entries.indexOf(item.entry)];
          const selfPref = d?.preferRes?.some(r => r.test(searchQuery)) && !d?.excludeRes?.some(r => r.test(searchQuery));
          if (!selfPref) item.score *= 0.45;
        }
      }
    }
    if (semantic?.scores.size) {
      const best = scored.reduce((a, b) => !a || a.score < b.score ? b : a, null);
      // C1, C13: preserve exact catalog names and aliases even if a neighbouring action is semantically similar.
      const exactName = best && [best.entry.summary, ...(best.entry.keywords || []), ...sourceText[idxByEntry.get(best.entry)].aliases]
        .some(name => name === searchQuery || name === politeStripped);
      if (best && !exactName && sourceText[idxByEntry.get(best.entry)].profile && best.entry.kind !== 'workflow'
          && !suppressedByTwin.has(best.entry.id)) {
        const leader = idxByEntry.get(best.entry);
        const lead = semantic.scores.get(leader) || 0;
        const peak = best.score;
        for (const item of scored) {
          const i = idxByEntry.get(item.entry);
          const similarity = semantic.scores.get(i) || 0;
          if (similarity < 0.25 || similarity <= lead || item.score < peak * 0.1 || suppressedByTwin.has(item.entry.id)) continue;
          if (question ? item.entry.effect !== 'read' : entryFacets[i].action !== direction || item.entry.effect === 'read') continue;
          // C4: do not transfer an edit to another business because the fields have similar names.
          if (!question && sourceText[i].family !== sourceText[leader].family) {
            if (soleOwner && sourceText[leader].family === soleOwner) continue;
            if (!fields.some(([, key]) => sourceText[i].profile.required.has(key)
                && !sourceText[leader].profile.passed.has(key))) continue;
          }
          if (!semantic.addsEvidence(i, leader, best.entry.summary)) continue;
          if (['记录', '详情', '列表'].some(shape => terms.includes(shape) && best.entry.summary.includes(shape) && !item.entry.summary.includes(shape))) continue;
          item.score += peak * Math.min(1.2, 11 * (similarity - lead));
        }
      }
    }
    // C4, C13: contract evidence can only rerank operations that passed every normal filter.
    if (contract?.size && scored.length) {
      const best = scored.reduce((a, b) => a.score >= b.score ? a : b);
      if (![best.entry.summary, ...sourceText[idxByEntry.get(best.entry)].aliases, ...(best.entry.keywords || [])].includes(politeStripped)) {
        const peak = best.score;
        for (const item of scored) {
          const confidence = contract.get(idxByEntry.get(item.entry));
          if (!confidence || suppressedByTwin.has(item.entry.id)) continue;
          if (!question && (item.entry.effect === 'read' || item.score < peak * 0.15)) continue;
          item.score += peak * confidence;
        }
      }
    }
    scored.sort((a, b) => b.score - a.score);
    // C4, C5: a matched transition cannot be replaced by creating its parent or editing a different record.
    if (!question && scored.length && contract?.get(idxByEntry.get(scored[0].entry)) >= 0.85) {
      const family = sourceText[idxByEntry.get(scored[0].entry)].family;
      scored = scored.filter(({ entry }) => {
        const i = idxByEntry.get(entry);
        return sourceText[i].family === family && contract.has(i) && !suppressedByTwin.has(entry.id);
      });
    }
    if (object && (!detail || terms.replace(/的/g, '').includes(object.name + '详情'))
        && !/下面|下属|关联的|底下|所属的/.test(terms)) {
      const matched = scored.filter(({ entry }) => {
        const i = idxByEntry.get(entry);
        return !suppressedByTwin.has(entry.id) && object.matches(i, question)
          && matchesObjectRequest(entry, sourceText[i], entryFacets[i], { name: object.name, detail, visibility, fields, count });
      });
      if (matched.length && (visibility || matched[0].score >= scored[0].score * 0.2)) {
        scored = matched;
      }
    }
    // C4, C5: adding a person needs identifiers for both sides of the relationship.
    if (joinGroup && count !== 'many') {
      const targets = scored.filter(({ entry }) => {
        const i = idxByEntry.get(entry);
        const { profile, headline } = sourceText[i];
        return profile && entryFacets[i].action === 'create' && !suppressedByTwin.has(entry.id)
          && headline.includes(joinGroup + '成员') && profile.required.has('id')
          && ['userId', 'memberId'].some(key => profile.required.has(key) && profile.passed.has(key));
      });
      if (targets.length === 1 && targets[0].score >= scored[0].score * 0.5) {
        scored = targets;
      }
    }
    // C4: when an explicit destination matches a verified move, exclude edits and other objects.
    if (sorting === 'one' && scored.length) {
      const i = idxByEntry.get(scored[0].entry);
      const { family, profile } = sourceText[i];
      if (profile?.required.has('sortOrder') && entryFacets[i].action === 'sort') {
        const moves = scored.filter(({ entry }) => {
          const j = idxByEntry.get(entry);
          return sourceText[j].family === family && entryFacets[j].action === 'sort'
            && sortScope(sourceText[j].profile, sourceText[j].headline) === 'one';
        });
        if (moves.length) scored = moves;
      }
    }
    // C13: keep a named report or service separate from unrelated totals.
    if (aggregate && scored[0]?.entry.evidence?.scope?.cardinality === 'aggregate') {
      const headline = sourceText[idxByEntry.get(scored[0].entry)].headline.toLowerCase();
      const report = terms.toLowerCase().match(/[a-z]{2,}|看板/g)?.find(word => headline.includes(word));
      if (report) {
        scored = scored.filter(({ entry }) => sourceText[idxByEntry.get(entry)].headline.toLowerCase().includes(report));
      }
    }
    const first = scored[0]?.entry;
    if (question && first?.evidence?.routeStatus === 'frontend-only'
        && first.evidence.frontendUsage?.alternative?.relation !== 'current'
        && !hasStructuredFilter && politeStripped !== first.summary) {
      const old = sourceText[idxByEntry.get(first)];
      const subject = listSubject(old.headline);
      if (subject && old.entity && terms.includes(subject)) {
        const same = scored.filter(({ entry }) => {
          const candidate = sourceText[idxByEntry.get(entry)];
          return entry.effect === 'read' && candidate.profile && candidate.entity === old.entity
            && entry.service === first.service && !suppressedByTwin.has(entry.id)
            && listSubject(candidate.headline) === subject;
        });
        if (same.length === 1) scored = [same[0], scored[0]];
      }
    }
    // C4, C5, C13: a checked child with an explicit delete action takes precedence over its container.
    if (natural && direction === 'delete' && count === 'one' && soleOwner) {
      const target = terms.match(/(?:删除|删掉|移除)(?:这|那|一|该)(?:一)?[篇条项个份张]([一-龥]{2,8})[。！!]*$/)?.[1];
      if (target) {
        const matches = scored.filter(({ entry }) => {
          const i = idxByEntry.get(entry);
          const { family, profile, headline } = sourceText[i];
          return family === soleOwner && entryFacets[i].action === 'delete' && !sourceText[i].scope.batch
            && /^(?:逻辑|软)?删除/.test(headline) && headline.endsWith(target)
            && profile?.required.has('id') && profile.subject.includes(target);
        });
        if (matches.length === 1) scored.splice(0, scored.length, matches[0]);
      }
    }
    const scores = new Map(scored.map(x => [x.entry.id, x.score]));
    const ranked = scored.map(x => x.entry);
    // C4, C13: never substitute an unmatched route with an unrelated operation; surface audited current/related guidance.
    if (natural && ranked[0]?.evidence?.routeStatus) {
      const top = ranked[0];
      const fu = top.evidence.frontendUsage;
      const alt = fu?.alternative;
      if (alt?.relation === 'current') {
        const currentOps = distinct(alt.operations.map(o => byId.get(o.id))
          .filter(e => e && matchesFilters(e) && (!question || e.effect === 'read')));
        const note = `${top.id} 后端未匹配（${USAGE_LABELS[fu.status] || fu.status}），旧地址不可直接互换。当前页面使用 ${alt.operations.map(o => o.id).join('、')}：${alt.reason}`;
        if (currentOps.length) {
          const combined = distinct([...currentOps, ...(impact ? [] : [top])]);
          return { totalMatched: combined.length, items: combined.slice(0, k), readOnly: question, note, routed: true };
        }
        return { totalMatched: 1, items: [top], readOnly: question, note };
      }
      if (alt?.relation === 'related') {
        const relIds = alt.operations.map(o => o.id).join('、');
        const note = `${top.id} 后端未匹配（${USAGE_LABELS[fu.status] || fu.status}），不可直接套用其他接口。相近功能仅供分辨：${relIds}（${alt.reason}）`;
        return { totalMatched: 1, items: [top], readOnly: question, note };
      }
      const statusText = fu ? (USAGE_LABELS[fu.status] || fu.status) : '当前前后端源码均未找到该旧目录入口';
      const note = `${top.id} ${statusText}，不能改用其他业务的同名接口。${fu?.reason || ''}`.trim();
      return { totalMatched: 1, items: [top], readOnly: question, note };
    }
    // C4, C5, C13: a verified sync may itself add or remove records. Keep unrelated manual writes out of its alternatives.
    const sync = natural && direction === 'update' && intent?.[0] === 'sync' && searchQuery.includes('同步')
      && ranked[0]?.evidence?.sourceChecked && ranked[0].summary.includes('同步');
    // C4, C13: alternatives for a scoped change must preserve the requested operation and cardinality.
    const scopedAction = sync ? '同步' : stateChange || (antecedent && direction === 'status' && terms.includes('关闭') ? '关闭' : null);
    const candidates = scopedAction && ranked[0]?.evidence?.sourceChecked && ranked[0].summary.includes(scopedAction)
      ? ranked.filter(entry => entry.effect === 'read' || entry.summary?.includes(scopedAction)) : ranked;
    const items = natural ? distinct(candidates) : ranked;
    return { totalMatched: items.length, items: items.slice(0, k), scores,
      ...(question ? { readOnly: true } : {}),
      ...(impact ? { note: '仅做影响核查，候选不能证明完整影响范围。未核实的关联需说明。' } : {}) };
  }

  function lookup({ op, path: routePath, service = 'admin', method } = {}) {
    if (op && byId.has(op)) return byId.get(op);
    if (routePath) {
      const list = byPath.get([service, catalogRequestPath(service, routePath)].join(':')) || [];
      if (method) {
        const verb = String(method).toUpperCase();
        return list.find(e => e.method === verb) ||
          routePatterns.find(e => e.service === service && e.method === verb && pathMatchesEntry(e, routePath)) ||
          null;
      }
      if (list.length) return list[0];
    }
    return null;
  }

  function formatCompact(result) {
    const lines = [];
    if (result.domains) {
      const summary = Object.entries(result.domains).map(([d, c]) => `${d}(${c})`).join(' ');
      lines.push(`domains[${entries.length}]: ${summary}`);
    }
    lines.push(`matched=${result.totalMatched} showing=${result.items.length}`);
    if (result.fieldGuide) lines.push(JSON.stringify(result.fieldGuide));
    for (let i = 0; i < result.items.length; i++) {
      const e = result.items[i];
      const tag = e.supersededBy ? '已迁移至 ' + e.supersededBy
        : e.discoveryOnly ? '仅供发现'
        : e.authOnly ? 'xhy_auth'
        : e.effect === 'read' ? 'read'
        : e.effect === 'reversible' ? 'reversible(auto+snapshot)'
        : e.effect;
      const head = e.kind === 'workflow'
        ? `[${i + 1}] ${e.id} | WORKFLOW | ${tag}`
        : `[${i + 1}] ${e.id} | ${e.service} ${e.method}(${e.encoding}) ${e.path || '(dynamic)'} | ${tag}${e.verified || e.discoveryOnly ? '' : ' [unverified-frontend]'}`;
      lines.push(head);
      lines.push(`  ${e.summary}`);
      if (e.sig) lines.push(`  sig: ${e.sig}`);
      if (e.tips) lines.push(`  tip: ${e.tips}`);
      if (!e.supersededBy && e.discoveryReason) lines.push('  ' + e.discoveryReason);
    }
    return lines.join('\n');
  }

  function overview() {
    const header = `mode=overview catalogRev=${catalogRev} total=${entries.length} domains=${domains.length}`;
    return [header, ...domains.map(domain => {
      const list = byDomain.get(domain);
      const example = list.find(entry => entry.verified) ?? list[0];
      const description = DOMAIN_DESCRIPTIONS.get(domain) ?? indexField(example.summary);
      return `${domain}\t${list.length}\t${description}`;
    })].join('\n');
  }

  function domainTable(domain) {
    const list = byDomain.get(domain);
    if (!list) return undefined;
    return [
      `mode=domain domain=${domain} catalogRev=${catalogRev} count=${list.length}`,
      ...list.map(entry => `${indexField(entry.id)}:${indexField(entry.summary)}`),
    ].join('\n');
  }

  // C1, C4: browse real console menu/page trees to narrow 2080 endpoints down to the 3-20 ops triggered on a specific page.
  function pagesTable(pageQuery = '') {
    const allPages = Object.entries(pagesIndex);
    const q = String(pageQuery || '').trim();
    if (!q) {
      const groups = new Map();
      for (const [p, meta] of allPages) {
        const top = p.split('/')[0] || p;
        if (!groups.has(top)) groups.set(top, []);
        groups.get(top).push([p, meta.ops.length]);
      }
      const rows = [...groups.entries()]
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
        .map(([top, items]) => {
          const samples = items.sort((a, b) => b[1] - a[1]).slice(0, 4).map(([p, n]) => `${p}(${n})`).join('、');
          return `${top}\t${items.length}页\t${samples}`;
        });
      return [`mode=pages catalogRev=${catalogRev} totalPages=${allPages.length} groups=${groups.size}`, ...rows].join('\n');
    }
    const qLow = q.toLowerCase();
    const exact = allPages.filter(([p]) => p.toLowerCase() === qLow);
    const matched = exact.length ? exact : allPages.filter(([p]) => p.toLowerCase().includes(qLow));
    if (!matched.length) {
      return `未找到匹配「${q}」的后台页面。\n${pagesTable('')}`;
    }
    const shown = matched.sort((a, b) => b[1].ops.length - a[1].ops.length).slice(0, 8);
    const lines = [`mode=pages query=${indexField(q)} catalogRev=${catalogRev} matchedPages=${matched.length} showing=${shown.length}`];
    for (const [pageName, meta] of shown) {
      lines.push(`## ${pageName} (read=${meta.read} write=${meta.write}${meta.unknown ? ` unknown=${meta.unknown}` : ''} total=${meta.ops.length})`);
      for (const opId of meta.ops) {
        const e = byId.get(opId);
        if (!e) continue;
        const ef = deriveFacets(e);
        const ent = e.entity || e.evidence?.entity || '';
        lines.push(`${indexField(e.id)}\t${e.effect}${ef.action ? '/' + ef.action : ''}\t${ent}\t${indexField(e.summary)}`);
      }
    }
    return lines.join('\n');
  }

  function candidates({ query, domain, service, effect, page, entity, action, channel, limit = 12 }) {
    const result = find({ query, domain, service, effect, page, entity, action, channel, limit });
    const scope = JSON.stringify({
      domain: domain || 'all',
      service: service || 'all',
      effect: effect || 'all',
      ...(page ? { page } : {}),
      ...(entity ? { entity } : {}),
      ...(action ? { action } : {}),
      ...(channel ? { channel } : {}),
    });
    return [
      `mode=candidates catalogRev=${catalogRev} scope=${scope} matched=${result.totalMatched} showing=${result.items.length}`,
      ...result.items.map(indexRow),
      ...(result.note ? [result.note] : []),
      ...result.items.filter(e => e.evidence?.routeStatus).map(e => {
        const fu = e.evidence.frontendUsage;
        const alt = fu?.alternative;
        const status = fu ? `${fu.status}（${USAGE_LABELS[fu.status] || fu.reason}）` : 'catalog-only';
        const altText = alt ? `；${alt.relation === 'current' ? '当前页面做法' : '相近功能'}：${alt.operations.map(o => o.id).join('、')}（${alt.reason}）` : '';
        return `${e.id} 前端核对：${status}${altText}`;
      }),
      ...result.items.flatMap(e => !result.readOnly && !e.evidence?.routeStatus && writeRequirements(e) ? [e.id+' '+writeRequirements(e).instruction] : []),
      ...(result.fieldGuide ? ['fieldGuide=' + JSON.stringify(result.fieldGuide)] : []),
    ].join('\n');
  }

  // C4, C5: single shared read/write query boundary from intent.mjs (identical between discovery and verify-target).
  const MEMBER_IMPORT_RE = /^(?:(?:批量)?导入(?:个人)?会员(?:名单)?|(?:个人)?会员(?:名单)?(?:批量)?导入)$/;
  function isReadQuestion(keyword) {
    return analyzeIntent(keyword).isReadOnlyQuery;
  }
  const ACTION_RANKING = [
    [/导入模板|下载.*模板/, /模板|template|getImportExcel/i],
    [/导入|导进[来去]/, /导入|import/i],
    [/导出|批量导出|导成(?:表|excel|word|清单|文件)/i, /导出|export/i],
    [/新增|新建|创建|添加|补录|补登|新添|录进去/, /新增|新建|创建|添加|补录|保存|create|add|save/i],
    [/更新|修改|调整/, /更新|修改|调整|update|edit/i],
    [/删除|移除/, /删除|移除|delete|remove/i],
    [/上传/, /上传|upload/i],
  ];

  function actionMatcher(keyword) {
    for (const [trigger, matcher] of ACTION_RANKING) if (trigger.test(keyword)) return matcher;
    return null;
  }

  function entryMatchesAction(entry, matcher) {
    return matcher.test([entry.id, entry.summary, ...(entry.keywords || [])].join(' '));
  }

  function sigParams(entry) {
    const text = String(entry.sig || '').replace(/\/\*[\s\S]*?\*\//g, '');
    const start = text.indexOf('{');
    if (start < 0) return null;
    const names = [];
    let depth = 0;
    let token = '';
    for (let index = start; index < text.length; index++) {
      const ch = text[index];
      if (ch === '{' || ch === '[') {
        depth++;
        if (depth === 1) token = '';
        continue;
      }
      if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) break;
        continue;
      }
      if (depth !== 1) continue;
      if (/[A-Za-z_$]/.test(ch)) token += ch;
      else if ((ch === ':' || ch === '?') && token) {
        if (!names.includes(token)) names.push(token);
        token = '';
      } else {
        token = '';
      }
    }
    return names.length ? names.slice(0, 12) : null;
  }

  function declaredParams(entry) {
    if (entry.kind === 'workflow') return sigParams(entry);
    const names = new Set();
    for (const match of String(entry.path || '').matchAll(/\{([^{}]+)\}/g)) names.add(match[1]);
    for (const field of entry.queryFields || entry.frontendRequest?.queryFields || []) names.add(field);
    for (const input of entry.backendRequest?.inputs || []) {
      if (!input?.name) continue;
      if (input.in === 'path' || input.clientRequired) names.add(input.name);
    }
    return names.size ? [...names].slice(0, 12) : null;
  }

  function compactItem(entry, { readIntent = false, fieldGuide, pageFilter = '' } = {}) {
    const limits = [];
    const discoverOnly = Boolean(entry.supersededBy || entry.discoveryOnly || entry.authOnly);
    const knownRead = entry.effect === 'read' && !discoverOnly;
    // C4: for a read question an unverified operation is discovery-only; its limit text must not mention writes.
    const readOnlyDiscovery = readIntent && !knownRead && !discoverOnly;
    const unresolved = entry.evidence?.routeStatus || entry.evidence?.runtimePath;
    const fu = compactUsage(entry.evidence);
    if (unresolved) limits.push(entry.evidence.runtimePath
      ? '动态地址，先按具体路径核实读写。'
      : fu
        ? `${USAGE_LABELS[fu.status] || '后端未匹配'}，仅供核对前端入口，不可按名称或请求方法推断读写。`
        : '当前前后端源码均未找到该旧目录入口，仅供核对来源。');
    if (entry.supersededBy) limits.push(`已迁移，改用 ${entry.supersededBy} 取详情。`);
    else if (entry.discoveryOnly) limits.push(`仅供发现：${String(entry.discoveryReason || '需核实请求契约').slice(0, 80)}`);
    else if (entry.authOnly) limits.push('由 xhy_auth 登录流程处理，普通工具不可执行。');
    else if (entry.effect !== 'read' && !readOnlyDiscovery && !unresolved) {
      if (SITE_PREVIEW_OPS.has(entry.id)) {
        limits.push('须先经 workflow.site.local_preview 本地预览并看图精修，再由建站工作流写入后台（禁止直接 xhy_write）。');
      } else {
        limits.push(entry.kind === 'workflow'
          ? `属性为 ${entry.effect}，执行前须确认，由 xhy_workflow 受理。`
          : `属性为 ${entry.effect}，执行前须确认，由 xhy_write 受理。`);
      }
    }
    let usage;
    if (entry.supersededBy) usage = `xhy_find(ops=["${entry.supersededBy}"])`;
    else if (discoverOnly) usage = `不可直接执行，仅 xhy_find(ops=["${entry.id}"]) 看详情`;
    else if (unresolved) usage = `xhy_find(ops=["${entry.id}"]) 核对来源`;
    else if (readOnlyDiscovery) {
      usage = `xhy_find(ops=["${entry.id}"]) 仅查看详情`;
      limits.push('只读意图：读写属性未核实，未提供执行方式。');
    } else if (SITE_PREVIEW_OPS.has(entry.id)) usage = '须先 workflow.site.local_preview 本地预览，再经建站工作流写入（xhy_write 会拦截）';
    else if (entry.kind === 'workflow') usage = `xhy_workflow(name="${entry.id}", params={…})`;
    else if (entry.effect === 'read') usage = `xhy_read(op="${entry.id}", …)`;
    else usage = `xhy_write(op="${entry.id}", …)`;
    const params = entry.supersededBy ? null : declaredParams(entry);
    const evidence = entry.evidence;
    const guard = writeRequirements(entry);
    if (entry.effect === 'write' && evidence?.effectProof) {
      const kind = evidence.effectProof.kind;
      if (kind === 'file') limits.push('会生成或上传文件。');
      if (kind === 'redis') limits.push('可能改变缓存或队列状态。');
    }
    const bindings = evidence?.bindings;
    const bodyParams = bindings ? bindings.params?.slice(0,12) : params;
    const sourceParams = evidence?.required?.filter(p => !['shId','branchId'].includes(p) && (!bindings || bindings.params?.includes(p)));
    const sig = entry.sig && entry.sig.length > 400 ? `${entry.sig.slice(0, 400)}…` : entry.sig;
    const fieldOp = /^(?:super\.field\.|form\.|chamberConfig\.formConfig|user\.memberFields|user_apply_config\.applyTypes|declaration\.form\.|declaration\.(?:list|detail)$)/.test(entry.id);
    const covered = (fieldGuide?.impact && ['form.delete', 'form.pageWithAnswer'].includes(entry.id))
      || (fieldGuide?.scope && entry.id === 'chamberConfig.formConfig');
    const rawPages = evidence?.menus?.length
      ? evidence.menus
      : (evidence?.frontendUsage?.pages || []).map(p => (p.menu?.length ? p.menu.join('/') : p.page)).filter(Boolean);
    const pfLow = String(pageFilter || '').trim().toLowerCase();
    const pages = (pfLow
      ? [...rawPages.filter(p => p.toLowerCase().includes(pfLow)), ...rawPages.filter(p => !p.toLowerCase().includes(pfLow))]
      : rawPages).slice(0, 2);
    const scopeObj = entry.scope || evidence?.scope;
    const showScope = scopeObj && (scopeObj.cascade || scopeObj.replacesWholeSet || ['global_cascade', 'whole_group', 'branch_or_all', 'all_branches', 'business_form', 'apply_config', 'channel'].includes(scopeObj.level));
    return {
      id: entry.id,
      kind: entry.kind,
      domain: entry.domain,
      effect: entry.effect,
      summary: entry.summary,
      ...(bodyParams || sourceParams?.length ? { params: [...new Set([...(bodyParams || []), ...(sourceParams || [])])] } : {}),
      ...(bindings?.body ? { body: 'array' } : {}),
      ...(bindings?.files ? { files: bindings.files } : {}),
      ...(bindings?.query ? { query: bindings.query } : {}),
      ...(bindings?.path ? { pathFields: bindings.path } : {}),
      ...(guard && !readIntent && !unresolved ? { writeCheck: guard } : {}),
      ...(!readIntent && entry.effect !== 'read' && evidence?.earlierReads ? { earlierReads: evidence.earlierReads } : {}),
      ...(!readIntent && !guard?.source && evidence?.relatedReads ? { possibleReads: evidence.relatedReads.slice(0,2) } : {}),
      ...(pages.length ? { pages } : {}),
      ...((entry.entity || evidence?.entity) ? { entity: entry.entity || evidence.entity } : {}),
      ...(showScope ? { scope: scopeObj } : {}),
      ...((entry.sideEffects?.length || evidence?.sideEffects?.length) ? { sideEffects: entry.sideEffects || evidence.sideEffects } : {}),
      ...((entry.distinguishFrom || evidence?.distinguishFrom) ? { distinguishFrom: entry.distinguishFrom || evidence.distinguishFrom } : {}),
      ...(fu ? { frontendUsage: fu } : {}),
      ...(evidence?.behavior && !fieldGuide ? { behavior: evidence.behavior.slice(0,170) } : {}),
      ...(evidence?.wave1 && !fieldGuide ? { wave1: evidence.wave1.answerCard
        ? '静态依据含条件及未知项，按 ops 查看完整说明。'
        : evidence.wave1.summary } : {}),
      ...(evidence?.issues?.includes('signature-gap') ? { contractNote: '旧签名有缺项，按 ops 查看源码入参及前端传参。' } : {}),
      usage,
      ...(sig ? { sig } : {}),
      ...(fieldOp || fieldGuide ? { service: entry.service } : {}),
      ...(entry.tips && fieldOp && !covered ? { tips: entry.tips } : {}),
      ...(limits.length ? { limits } : {}),
    };
  }

  // C1: a compact contract-first candidate list so a known business task takes one search step.
  function compactCandidates({ query = '', domain, service, effect, page, entity, action, channel, limit = 3 } = {}) {
    const keyword = String(query || '').trim();
    const explicitEffect = effect && effect !== 'all' ? effect : undefined;
    const question = /[一-龥]/.test(keyword) && isReadQuestion(keyword);
    const ranking = explicitEffect || question || action ? null : actionMatcher(keyword);
    const memberImport = MEMBER_IMPORT_RE.test(keyword);
    const result = find({
      query: memberImport ? '导入会员' : keyword,
      domain, service, effect: explicitEffect, page, entity, action, channel,
      limit: ranking || question ? 15 : limit,
    });
    const impact = /[一-龥]/.test(keyword) && isImpact(keyword);
    const readIntent = result.readOnly ?? (question && (!action || action === 'read'));
    let items = readIntent
      ? result.items.filter(item => {
          if (item.effect === 'read') return true;
          if (impact || item.evidence?.routeStatus !== 'frontend-only') return false;
          const ef = deriveFacets(item);
          return !ef.action || ef.action === 'read' || ef.action === 'template';
        })
      : result.items;
    if (readIntent && /会员(?:名单)?(?:批量)?导入/.test(keyword)) {
      const checks = new Set(['user.memberList', 'workflow.member.reconcile']);
      items.sort((a, b) => Number(checks.has(b.id)) - Number(checks.has(a.id)));
    }
    if (ranking && !result.fieldGuide && !result.routed && !readIntent) {
      // C4: promote explicit action matches only when they remain domain- and score-relevant.
      const scores = result.scores;
      const topScore = scores?.get(items[0]?.id) || 0;
      const domainText = stripFillers(keyword).replace(/批量导入|导入|批量导出|导出|新增|新建|创建|添加|更新|修改|调整|删除|移除|删掉|上传/g, ' ');
      const domainToks = tokenize(domainText).filter(t => t.length >= 2);
      items = items.map((entry, index) => {
        const entryScore = scores?.get(entry.id) || 0;
        const entryIdx = entries.indexOf(entry);
        const tSet = entryIdx >= 0 ? docTokens[entryIdx] : null;
        const domainOk = !domainToks.length || (tSet && domainToks.some(t => tSet.has(t)));
        const scoreOk = !topScore || entryScore >= topScore * 0.55;
        const hit = entryMatchesAction(entry, ranking) && domainOk && scoreOk ? 1 : 0;
        return { entry, index, hit };
      })
        .sort((left, right) => right.hit - left.hit || left.index - right.index)
        .map(item => item.entry);
    }
    items = items.slice(0, limit);
    return JSON.stringify({
      mode: 'candidates',
      catalogRev,
      scope: {
        domain: domain || 'all',
        service: service || 'all',
        effect: explicitEffect || 'all',
        ...(page ? { page } : {}),
        ...(entity ? { entity } : {}),
        ...(action ? { action } : {}),
        ...(channel ? { channel } : {}),
        ...(readIntent ? { intent: 'read' } : {}),
      },
      matched: result.totalMatched,
      showing: items.length,
      ...(result.note ? { note: result.note } : {}),
      ...(result.fieldGuide ? { fieldGuide: result.fieldGuide } : {}),
      items: items.map(item => compactItem(item, { readIntent, fieldGuide: result.fieldGuide, pageFilter: page })),
    });
  }

  function details(ops) {
    const items = [...new Set(ops)].map(id => {
      const entry = lookup({ op: id });
      return entry ? { ...detail(entry), evidence: entry.evidence, writeCheck: writeRequirements(entry) } : { id, error: '未找到操作 ID。' };
    });
    return JSON.stringify({ mode: 'details', catalogRev, items });
  }

  function getFullIndex() {
    if (!fullIndex) {
      const body = entries.map(indexRow).join('\n');
      fullIndex = Object.freeze({ catalogRev, indexHash: sha256(body), count: entries.length, body });
    }
    return fullIndex;
  }

  return {
    frontendVersion: raw.legacyObservation?.frontendVersion ?? raw.frontendVersion,
    observedAt: raw.interfaceSource?.frozenAt?.slice(0, 10) ?? raw.observedAt,
    catalogRelease: raw.interfaceSource?.release ?? null,
    catalogRev,
    total: entries.length,
    services,
    find,
    lookup,
    formatCompact,
    overview,
    domainTable,
    pagesTable,
    candidates,
    compactCandidates,
    details,
    getFullIndex,
  };
}
