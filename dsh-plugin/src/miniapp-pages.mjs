import fs from 'node:fs';

// C1, C16: keep the native user pages separate from the console menu and operation index.
let index;
export function miniappPages() {
  if (!index) {
    const data = JSON.parse(fs.readFileSync(new URL('../../data/miniapp-pages.json', import.meta.url), 'utf8'));
    const byRoute = new Map(data.pages.map(p => [p.route, p]));
    const byId = new Map(data.pages.map(p => [p.id, p]));
    if (byRoute.size !== 289 || byId.size !== 289 || data.pages.length !== 289) throw new Error('小程序页面目录不完整。');
    index = { ...data, byRoute, byId };
  }
  return index;
}

export function pageKey(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, '').replace(/^(?:微信)?小程序的?/, '')
    .replace(/(?:的?页面路径|的?路径|页面|(?<!首)页)$/, '');
}

// C16, C17: only the registered native route may reach the code generator.
export function miniappRoute(input) {
  return input.trim().replace(/^\//, '').split('?')[0].replace(/\.html$/i, '');
}

export function matchPages(query) {
  const { pages, byId, byRoute } = miniappPages();
  const input = String(query ?? '').trim();
  const direct = byId.get(input.toUpperCase()) || byRoute.get(miniappRoute(input));
  if (direct) return [{ page: direct, exact: true }];
  const q = pageKey(input);
  if (!q && input) return [];
  const matches = pages.flatMap(page => {
    const labels = [page.label, page.title, ...page.aliases].filter(Boolean).map(pageKey);
    const types = page.iconTypes.map(k => k.toLowerCase());
    const exact = (labels.includes(q) || types.includes(q)) && !(page.entryReview?.displayTitleOnly && q === pageKey(page.title));
    const score = !q ? 1 : exact ? 10 : labels.some(s => s.includes(q)) ? 7
      : page.route.toLowerCase().includes(q) || types.some(s => s.includes(q)) || Object.keys(page.params).some(k => k.toLowerCase() === q) ? 6
      : labels.some(s => s.length >= 2 && q.includes(s)) ? 4 : (page.domain + page.summary).includes(q) ? 2 : 0;
    return score ? [{ page, exact, score: score + (q && page.kind === 'page' ? 1 : 0) }] : [];
  }).sort((a, b) => b.score - a.score);
  return matches.some(m => m.score >= 6) ? matches.filter(m => m.score >= 6) : matches;
}

const entryModes = {
  no_params: '无需页面参数', optional: '有可选参数', required: '需要页面参数',
  context: '依赖前序流程', special: '仅限专用扫码流程', relay: '中转页', placeholder: '占位页',
};

export function describePage(page, detail = false) {
  const { id, label, kind, route, target, required, oneOf, params, links, entryReview } = page;
  const keys = Object.keys(params);
  const paramStatus = entryModes[entryReview?.mode] || (keys.length ? undefined : '未观察到参数');
  const pageOnly = entryReview?.mode === 'required' && !entryReview.incoming?.length && !links.length
    && Object.values(params).flat().every(ref => ref.startsWith('mina/' + route + '.js:'));
  return {
    id, label, kind, route, ...(target && { target }),
    lookup: detail ? page.lookup : { mode: page.lookup.mode, ...(page.lookup.business && { business: page.lookup.business }) },
    ...(detail && page.selectors && { selectors: page.selectors }),
    ...(pageOnly && { sourceNotice: '已核对页面读取逻辑，未找到直接跳转或发码调用，尚不能确认菜单提供此入口。' }),
    params: keys, optional: page.optional, ...(paramStatus && { paramStatus }),
    ...(entryReview && { entryReview: detail ? entryReview : { group: entryReview.group, mode: entryReview.mode, reason: entryReview.reason,
      ...(entryReview.added && { added: entryReview.added }), ...(entryReview.conditions && { conditions: entryReview.conditions }),
      ...(entryReview.via && { via: entryReview.via }), ...(entryReview.alternatives && { alternatives: entryReview.alternatives }) } }),
    ...(required && { required }), ...(oneOf && { oneOf }),
    ...(detail && { summary: page.summary, aliases: page.aliases, iconTypes: page.iconTypes,
      paramSources: params, links, registration: 'app.json:' + page.appLine }),
  };
}

export function findMiniappPages({ query = '', offset = 0, limit = 8, entryMode, entryGroup } = {}) {
  const all = matchPages(query).filter(({ page }) =>
    (!entryGroup || page.entryReview.group === entryGroup)
    && (!entryMode || entryMode === 'reviewed' || page.entryReview.mode === entryMode));
  const stats = miniappPages().nativeReview;
  const start = Math.max(0, Math.trunc(Number(offset)) || 0);
  const end = start + Math.max(1, Math.min(15, Number(limit) || 8));
  return {
    mode: 'miniapp', total: all.length, offset: start, ...(end < all.length && { nextOffset: end }),
    items: all.slice(start, end).map(({ page }) => describePage(page, all.length <= 3)),
    ...(entryMode && { entryMode }), ...(entryGroup && { entryGroup }),
    ...((entryMode || entryGroup) && { counts: entryGroup ? stats.groups[entryGroup]?.counts : stats.counts }),
    note: 'lookup.mode=name 可传 itemName 按业务名称定位，分类可传 categoryName，子项可用 parentName 限定所属业务。configured 用协会入口名，record 要从实际业务流程进入。required 为入口必填，alternatives 各组选一，conditions 为条件限制。指定协会用 workflow.miniapp.resolve_page 核对。',
  };
}

// C4, C6, C16: accept one registered native route and its declared fields. Keep a long business ID as text.
export function parseMiniappPath(input, extra = {}) {
  if (typeof input !== 'string' || !extra || Array.isArray(extra) || typeof extra !== 'object') throw new Error('请提供小程序路径和页面参数对象。');
  const raw = input.trim();
  const [, query = ''] = raw.split('?');
  const page = miniappPages().byRoute.get(miniappRoute(raw));
  if (!page || raw.includes('#') || raw.split('?').length > 2) throw new Error('请使用目录中已注册的小程序页面路径。');
  const fields = {};
  function put(key, value, fromPath) {
    const selector = page.id === 'P017' && key === 'type' && ['7', '9'].includes(String(value));
    if (!selector && page.entryReview.callerOnly?.includes(key)) throw new Error(key + ' 是上游附带字段，当前页面不会读取。' + page.entryReview.reason);
    if (!selector && !Object.hasOwn(page.params, key) || page.entryReview.scanOnly?.includes(key)
        || /^(?:key|mobile|scene|webUrl|fileUrl|url|detail|attachment|shareVal|imageData|ticket|clientId|wxOpenid|\$dataKey|\$pageData)$/i.test(key)) {
      throw new Error('该参数不属于已核实的普通页面跳转参数，请核对页面详情。');
    }
    if (typeof value !== 'string' && typeof value !== 'boolean' && !Number.isSafeInteger(value)) {
      throw new Error('页面参数须为文本、整数或布尔值，长编号请传完整字符串。');
    }
    const text = String(value);
    if (/[\u0000-\u001f\u007f]|(?:token|secret|password|authorization|验证码|密码)\s*[:=]/i.test(text)) throw new Error('页面参数中不能包含凭证或控制字符。');
    if (Object.hasOwn(fields, key) && (fromPath || fields[key] !== text)) throw new Error('页面参数重复或与路径冲突，请只指定一个值。');
    if (key !== 'wxStoreAppId' && /^(?:id|.*Id|.*Ids|ids)$/u.test(key) && text !== '' && !(/(?:Ids|ids)$/.test(key) || key === 'tagId'
      ? /^[1-9]\d*(?:,[1-9]\d*)*$/.test(text) : /^[1-9]\d*$/.test(text))) throw new Error(key + ' 需要有效的业务编号。');
    fields[key] = text;
  }
  if (query) {
    for (const pair of query.split('&')) {
      const equal = pair.indexOf('=');
      if (equal < 1) throw new Error('请核对小程序页面参数格式。');
      put(pair.slice(0, equal), decodeURIComponent(pair.slice(equal + 1).replace(/\+/g, ' ')), true);
    }
  }
  for (const [k, v] of Object.entries(extra)) put(k, v, false);
  return { page, fields };
}

export function miniappPath(page, fields) {
  const query = Object.keys(fields).sort().map(k => k + '=' + encodeURIComponent(fields[k]).replace(/%2C/gi, ',')).join('&');
  return page.route + (query ? '?' + query : '');
}

const uses = (fields, selector) => {
  const [name, value] = selector.split('=');
  return Boolean(fields[name]?.trim()) && (value === undefined || fields[name] === value);
};

// C4, C13, C16: query, workflow generation and direct super-admin calls enforce the same entry conditions.
export function pageProblem(page, fields) {
  const review = page.entryReview;
  if (page.kind === 'placeholder') return '这是占位页，没有可用的业务入口。';
  if (page.kind === 'relay') return '这是兼容中转页，请核对其目标页面 ' + page.target + '。';
  if (review.mode === 'context') return review.reason + '不能独立出码，请先查看「' + review.via.label + '」。';
  if (review.mode === 'special' || ['P021', 'P253', 'P284'].includes(page.id)) return review.reason;
  // C4, C16: 无参数是现场扫码入口，指定会议时不可让小程序静默忽略冲突的标识。
  if (page.id === 'P289' && (Object.keys(fields).length > 1 || Object.values(fields).some(value => !value.trim()))) {
    return '请仅提供一个会议码或会议编号，打开扫码入口时请省略参数。';
  }
  const missing = (page.required || []).filter(k => !fields[k]?.trim());
  if (missing.length) return '还需要页面参数 ' + missing.join('、') + '。' + review.reason;
  if (page.oneOf && page.oneOf.filter(k => fields[k]).length !== 1) return '请在 ' + page.oneOf.join('、') + ' 中提供一个参数。';
  if (review.alternatives && !review.alternatives.some(group => group.every(s => uses(fields, s)))) return review.reason;
  for (const rule of review.conditions || []) {
    if (!uses(fields, rule.when)) continue;
    if (rule.blocked) return rule.blocked;
    if (!rule.need.every(k => uses(fields, k))) return review.reason;
  }
  if (['P005', 'P081'].includes(page.id)) {
    const flags = ['isLive', 'checkIn', 'checkOut', 'showSignCode', 'companyPreResubmit'].filter(key => fields[key]);
    if (flags.length > 1) return '现场报名、签到、签退、出示入场码与重新预报名使用不同入口，请只选一项。';
  }
  if (page.id === 'P186') {
    const type = fields.type || fields.memberType;
    if (!['1', '2', '3'].includes(type) || fields.type && fields.memberType && fields.type !== fields.memberType
        || fields.groupType != null && (type !== '2' || !['industry', 'tag'].includes(fields.groupType))
        || fields.tagGroupIds != null && fields.groupType !== 'tag') return review.reason;
  }
  if (page.id === 'P127') {
    const flags = [fields.activeScoreboardVis, fields.contributionScoreboardVis];
    if (!flags.every(x => ['true', 'false', '0', '1'].includes(x)) || !flags.some(x => x === 'true' || x === '1')) return review.reason;
  }
  if (page.id === 'P119' && fields.type != null && !['1', '4', '6', '7'].includes(fields.type)) return review.reason;
  if (page.id === 'P274' && fields.showType != null && !['1', '2', '3', '4'].includes(fields.showType)) return review.reason;
  if (page.id === 'P212' && fields.mode === 'wrong' && fields.exerciseId) return review.reason;
  if (page.id === 'P129' && fields.changeType != null && !['2', '3'].includes(fields.changeType)) return review.reason;
  if (page.id === 'P143' && fields.applyId && fields.applyTemplateId) return '请选择已有退会申请或新申请模板中的一个。';
  if (page.id === 'P082' && fields.centralized != null && !['0', '1'].includes(fields.centralized)) return '日程集中显示参数 centralized 仅支持 0 或 1。';
  return '';
}

export function checkCodeType(codeType = 'wxacode', path = '') {
  if (!['wxacode', 'qrcode'].includes(codeType)) throw new Error('请选择圆形小程序码 wxacode 或方形二维码 qrcode。');
  if (codeType === 'qrcode' && Buffer.byteLength(path, 'utf8') > 128) throw new Error('方形二维码的完整页面路径不能超过 128 字节。');
  return codeType;
}
