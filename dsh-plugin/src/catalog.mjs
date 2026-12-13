import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DEFAULT_CATALOG_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/catalog.json');

const DOMAIN_DESCRIPTIONS = new Map(Object.entries({
  activity: '活动、报名、签到与现场运营',
  activityVote: '活动表决任务',
  actorType: '从业类型维护',
  album: '相册、视频与图片',
  article: '文章、资讯与发布审核',
  branch: '分会、分支机构与组织管理',
  cert: '证书模板、审核、颁发与查询',
  committeeActivityTopic: '专委会活动主题',
  commonMenu: '协会常用菜单',
  declare: '项目申报、申请人、评审与表决',
  document: '文档与文件配置',
  expertApplyType: '专家申请类型',
  invoice: '订单、发票、支付与开票',
  journal: '会刊',
  member: '会员、等级、职务、会费与入退会',
  person: '个人、单位、人员资料与联系人',
  practitionerType: '从业类型查询',
  productLib: '产品库',
  questionnaire: '问卷、表单、考试与答卷',
  secretariatDept: '秘书处部门',
  sign: '签名码与签名状态',
  site: '官网、栏目、域名与证书部署',
  system: '系统、身份、权限、配置与通用服务',
}));

const sha256 = value => createHash('sha256').update(value).digest('hex');
const indexField = value => String(value ?? '').replace(/\r\n|[\r\n\t]/g, ' ');

function indexRow(entry) {
  const fields = [indexField(entry.id), indexField(entry.summary)];
  if (entry.keywords?.length) fields.push(entry.keywords.map(indexField).join('、'));
  return fields.join('\t');
}

function detail(entry) {
  const { id, summary, kind, domain, effect, verified, sig, tips, discoveryOnly, discoveryReason, supersededBy, authOnly } = entry;
  const hints = [];
  if (supersededBy) hints.push('已迁移，请按替代 ID 重新取详情。');
  else if (discoveryOnly) hints.push('仅供发现，执行工具会拦截此接口。');
  else if (authOnly) hints.push('通过 xhy_auth 管理后台登录，登录票据由登录流程处理。');
  else {
    if (kind === 'workflow') hints.push('通过 xhy_workflow 传 name 调用。');
    else if (effect === 'read') hints.push('通过 xhy_read 传 op 查询。');
    else hints.push('通过 xhy_write 传 op。');
    if (effect === 'reversible') hints.push('可逆写入前先留存改前快照。');
    else if (effect !== 'read') hints.push('实际执行前须由用户明确确认。');
  }
  if (sig === '(p?: Record<string, any>)' && !entry.backendRequest && !entry.frontendRequest) hints.push('目录尚未列明具体参数。');

  const result = { id, summary, kind, domain, effect, verified, sig, tips, discoveryOnly, discoveryReason, supersededBy, hints };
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
  ['页尾', ['底部', 'footSetting', 'updateFootSetting', 'public_update']],
  ['预览图', ['截图', '预览', '验收', 'preview', 'site']],
  ['证书部署', ['ssl', 'https', 'addHttps', 'deploy']],
  ['部署', ['deploy', 'ssl']],
  ['备注', ['updateNote', 'note', 'remark']],
  ['申请人', ['mms', 'declaration', 'declare']],
  ['项目申报', ['declare', 'declaration', 'mms']],
  ['微信文章', ['wechat', 'article', 'convert', 'crawl']],
  ['还原', ['回滚', '快照', 'snapshot', 'restore']],
];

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

function expandQuery(query) {
  const base = tokenize(query);
  const extra = new Set(base);
  const lower = String(query || '').toLowerCase();
  for (const [trigger, alts] of SYNONYMS) {
    if (lower.includes(trigger.toLowerCase())) {
      for (const a of alts) for (const t of tokenize(a)) extra.add(t);
    }
  }
  return { base, expanded: [...extra] };
}

const ACTION_CUES = [
  // C1: queries about export tasks should rank the task lookup ahead of new exports.
  ['export', /导出(?!任务\s*的?\s*(?:列表|记录|状态|进度|结果))|导成表/],
  ['sync', /同步|补齐/],
  ['save', /保存|存下来/],
  ['read', /查询|查一查|查看|看看|哪些|多少|给我看/],
  ['update', /更新|修改|调整|更换|编辑|改完/],
  ['delete', /删除|移除/],
  ['create', /新增|新建|创建|添加|发起/],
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
export function createCatalogIndex(catalogFile = DEFAULT_CATALOG_FILE) {
  const bytes = fs.readFileSync(catalogFile);
  const raw = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  const catalogRev = sha256(bytes);
  const entries = raw.entries || [];
  // C4: concrete paths must retain the association scope of their templates and known variants.
  const routePatterns = entries.filter(e => e.path?.includes('{') || e.frontendRequest?.pathVariants?.length);
  const byId = new Map();
  const byPath = new Map();
  const docTokens = [];
  const df = new Map();
  const byDomain = new Map();
  let fullIndex;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    // C1: an operation must appear once across the domain and full indexes.
    if (byId.has(e.id)) throw new Error(`目录含重复操作 ID「${e.id}」。`);
    byId.set(e.id, e);
    const pKey = [e.service, catalogRequestPath(e.service, e.path)].join(':');
    if (!byPath.has(pKey)) byPath.set(pKey, []);
    byPath.get(pKey).push(e);
    if (!byDomain.has(e.domain)) byDomain.set(e.domain, []);
    byDomain.get(e.domain).push(e);

    const text = [e.id, e.path, e.name, e.domain, e.summary, ...(e.keywords || []), e.sig, e.tips || ''].join(' ');
    const toks = tokenize(text);
    const tokSet = new Set(toks);
    docTokens.push(tokSet);
    for (const t of tokSet) df.set(t, (df.get(t) || 0) + 1);
  }

  const N = entries.length || 1;
  const domains = [...byDomain.keys()].sort();
  const domainCounts = Object.fromEntries(domains.map(domain => [domain, byDomain.get(domain).length]));
  const services = [...new Set(entries.map(entry => entry.service))].sort();

  function find({ query = '', domain = '', service = 'all', effect = 'all', limit = 6 } = {}) {
    const k = Math.max(1, Math.min(15, Number(limit) || 6));
    const qStr = String(query || '').trim();
    const qLower = qStr.toLowerCase();
    const request = /^(GET|POST|PUT|DELETE|PATCH)\s+(\/\S+)$/i.exec(qStr);
    const filteredIdx = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.supersededBy && !request && e.id.toLowerCase() !== qLower) continue;
      if (domain && e.domain !== domain) continue;
      if (service && service !== 'all' && e.service !== service) continue;
      if (effect === 'read' && e.effect !== 'read') continue;
      if (effect === 'write' && e.effect === 'read') continue;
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

    const { base, expanded } = expandQuery(qStr);
    const intent = ACTION_CUES.find(([, cue]) => cue.test(qStr));
    const context = intent ? tokenize(qStr.replace(intent[1], '')) : [];
    const scored = [];

    for (const i of filteredIdx) {
      const e = entries[i];
      const tSet = docTokens[i];
      let score = 0;

      const idLow = String(e.id || '').toLowerCase();
      const pathLow = String(e.path || '').toLowerCase();
      if (idLow === qLower || (pathLow && pathLow === qLower)) score += 100;
      else if ((pathLow && pathLow.includes(qLower)) || idLow.includes(qLower)) score += 35;

      if ((e.summary || '').toLowerCase().includes(qLower)) score += 30;
      if ((e.keywords || []).some(kw => kw.toLowerCase() === qLower || qLower.includes(kw.toLowerCase()))) score += 28;

      for (const tok of base) {
        if (tSet.has(tok)) score += Math.log(1 + N / (1 + (df.get(tok) || 1))) * 2.2;
      }
      for (const tok of expanded) {
        if (tSet.has(tok)) score += Math.log(1 + N / (1 + (df.get(tok) || 1))) * 0.9;
      }

      if (score <= 0) continue;
      if (e.kind === 'workflow') score *= 2.2;
      else if (e.verified) score *= 1.25;
      else if (!e.searchAction && e.sig === '(p?: Record<string, any>)') score *= 0.75;
      if (intent && e.searchAction) {
        if (intent[0] === e.searchAction && context.filter(token => tSet.has(token)).length >= 2) score *= 2;
        else if (intent[0] !== e.searchAction) score *= 0.7;
      }
      scored.push({ entry: e, score });
    }

    scored.sort((a, b) => b.score - a.score);
    return {
      totalMatched: scored.length,
      items: scored.slice(0, k).map(x => x.entry),
    };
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
    for (let i = 0; i < result.items.length; i++) {
      const e = result.items[i];
      const tag = e.supersededBy ? '已迁移至 ' + e.supersededBy
        : e.discoveryOnly ? '仅供发现'
        : e.authOnly ? 'xhy_auth'
        : e.effect === 'read' ? 'read'
        : e.effect === 'reversible' ? 'reversible(auto+snapshot)'
        : e.effect === 'irreversible' ? 'irreversible' : 'unknown';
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

  function candidates({ query, domain, service, effect, limit = 12 }) {
    const result = find({ query, domain, service, effect, limit });
    const scope = JSON.stringify({ domain: domain || 'all', service: service || 'all', effect: effect || 'all' });
    return [
      `mode=candidates catalogRev=${catalogRev} scope=${scope} matched=${result.totalMatched} showing=${result.items.length}`,
      ...result.items.map(indexRow),
    ].join('\n');
  }

  // C4, C5: a question about an earlier action must never suggest repeating that action.
  const QUESTION_INTENT_RE = /吗|呢|么|？|\?|哪些|哪位|哪个|哪家|谁|多少|几个|什么|如何|怎么|是否|有没有|查看|查询|查一查|看看|核对|核验|比对|对比|查不到|找不到|检查|统计/;
  const READ_NOUN_RE = /列表|名单|记录|详情|情况|状态|结果|进度/;
  const MUTATION_VERB_RE = /新增|新建|创建|添加|更新|修改|调整|删除|移除|保存|发布|提交|导入|上传|部署|设为|设置为|批量设置/;
  const PASSIVE_STATE_RE = /(?:被|已|已经)(?:删除|禁用|启用|更新|修改|拒绝|通过|审核|导入|移除|添加|创建|发布|提交)|(?:导入|导出|上传|提交|发布|更新|修改|删除|部署)(?:任务)?(?:的)?(?:结果|记录|情况|状态|进度|成功|失败|完成|了)/;
  const MEMBER_IMPORT_RE = /^(?:(?:批量)?导入(?:个人)?会员(?:名单)?|(?:个人)?会员(?:名单)?(?:批量)?导入)$/;
  const ACTION_RANKING = [
    [/导入|批量导入/, /导入|import/i],
    [/导出|批量导出/, /导出|export/i],
    [/新增|新建|创建|添加/, /新增|新建|创建|添加|create|add/i],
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

  function compactItem(entry, { readIntent = false } = {}) {
    const limits = [];
    const discoverOnly = Boolean(entry.supersededBy || entry.discoveryOnly || entry.authOnly);
    const knownRead = entry.effect === 'read' && !discoverOnly;
    // C4: for a read question an unverified operation is discovery-only; its limit text must not mention writes.
    const readOnlyDiscovery = readIntent && !knownRead && !discoverOnly;
    if (entry.supersededBy) limits.push(`已迁移，改用 ${entry.supersededBy} 取详情。`);
    else if (entry.discoveryOnly) limits.push(`仅供发现：${String(entry.discoveryReason || '需核实请求契约').slice(0, 80)}`);
    else if (entry.authOnly) limits.push('由 xhy_auth 登录流程处理，普通工具不可执行。');
    else if (entry.effect !== 'read' && !readOnlyDiscovery) {
      limits.push(entry.kind === 'workflow'
        ? `属性为 ${entry.effect}，执行前须确认，由 xhy_workflow 受理。`
        : `属性为 ${entry.effect}，执行前须确认，由 xhy_write 受理。`);
    }
    let usage;
    if (entry.supersededBy) usage = `xhy_find(ops=["${entry.supersededBy}"])`;
    else if (discoverOnly) usage = `不可直接执行，仅 xhy_find(ops=["${entry.id}"]) 看详情`;
    else if (readOnlyDiscovery) {
      usage = `xhy_find(ops=["${entry.id}"]) 仅查看详情`;
      limits.push('只读意图：读写属性未核实，未提供执行方式。');
    } else if (entry.kind === 'workflow') usage = `xhy_workflow(name="${entry.id}", params={…})`;
    else if (entry.effect === 'read') usage = `xhy_read(op="${entry.id}", …)`;
    else usage = `xhy_write(op="${entry.id}", …)`;
    const params = entry.supersededBy ? null : declaredParams(entry);
    const sig = entry.sig && entry.sig.length > 400 ? `${entry.sig.slice(0, 400)}…` : entry.sig;
    return {
      id: entry.id,
      kind: entry.kind,
      domain: entry.domain,
      effect: entry.effect,
      summary: entry.summary,
      ...(params ? { params } : {}),
      usage,
      ...(sig ? { sig } : {}),
      ...(limits.length ? { limits } : {}),
    };
  }

  // C1: a compact contract-first candidate list so a known business task takes one search step.
  function compactCandidates({ query = '', domain, service, effect, limit = 3 } = {}) {
    const keyword = String(query || '').trim();
    const explicitEffect = effect && effect !== 'all' ? effect : undefined;
    const readIntent = !explicitEffect && (
      QUESTION_INTENT_RE.test(keyword) || PASSIVE_STATE_RE.test(keyword)
      || (READ_NOUN_RE.test(keyword) && !MUTATION_VERB_RE.test(keyword))
    );
    const ranking = explicitEffect || readIntent ? null : actionMatcher(keyword);
    const memberImport = MEMBER_IMPORT_RE.test(keyword);
    const result = find({ query: memberImport ? '导入会员' : keyword, domain, service, effect: explicitEffect, limit: ranking || readIntent ? 15 : limit });
    let items = readIntent
      ? result.items.filter(item => item.effect !== 'reversible' && item.effect !== 'irreversible')
      : result.items;
    if (readIntent && /会员(?:名单)?(?:批量)?导入/.test(keyword)) {
      const checks = new Set(['user.memberList', 'workflow.member.reconcile']);
      items.sort((a, b) => Number(checks.has(b.id)) - Number(checks.has(a.id)));
    }
    if (ranking) {
      // C4: an explicit import/export/create request must surface the matching operation first.
      items = items.map((entry, index) => ({ entry, index, hit: entryMatchesAction(entry, ranking) ? 1 : 0 }))
        .sort((left, right) => right.hit - left.hit || left.index - right.index)
        .map(item => item.entry);
    }
    items = items.slice(0, limit);
    return JSON.stringify({
      mode: 'candidates',
      catalogRev,
      scope: { domain: domain || 'all', service: service || 'all', effect: explicitEffect || 'all', ...(readIntent ? { intent: 'read' } : {}) },
      matched: result.totalMatched,
      showing: items.length,
      items: items.map(item => compactItem(item, { readIntent })),
    });
  }

  function details(ops) {
    const items = [...new Set(ops)].map(id => {
      const entry = lookup({ op: id });
      return entry ? detail(entry) : { id, error: '未找到操作 ID。' };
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
    candidates,
    compactCandidates,
    details,
    getFullIndex,
  };
}
