import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { isHostApproved } from './approval.mjs';
import { withDefaultAssociation } from './workbench-sessions.mjs';

const require = createRequire(import.meta.url);

// Public settings contracts observed on live association websites.
export const PUBLIC_FIELDS = Object.freeze({
  global: Object.freeze({
    appletCodeSwitch: 'number',
    articleShowType: 'number',
    floatImage: 'string',
    floatLink: 'string',
    menuAside: 'number',
    menuStyleType: 'number',
    themeColor: 'string',
    openGrayStyle: 'boolean',
    allowCopy: 'boolean',
    viewDisplay: 'boolean',
    showForeword: 'boolean',
    toppingColor: 'boolean',
    titleBackImg: 'string',
    titleStyle: 'number',
    globalBgImg: 'string',
    floatType: 'number',
    flipSpeed: 'number',
    themeWidth: 'number',
    moduleStyle: 'string',
  }),
  head: Object.freeze({
    logo: 'string',
    showWeather: 'boolean',
    navType: 'number',
    bgImg: 'string',
    headHeight: 'number',
    navFont: 'string',
    navFontSize: 'number',
    navSingleWidth: 'number',
    navWidth: 'number',
    pcWebShowLogin: 'boolean',
    canUserApply: 'boolean',
    bgColor: 'string',
    fontColor: 'string',
    pcWebShowSearch: 'boolean',
    showMemberCount: 'boolean',
  }),
  foot: Object.freeze({
    showContact: 'boolean',
    recordNo: 'string',
    copyright: 'string',
    zhCopyright: 'string',
    qrCode: 'string',
    qrCodeTitle: 'string',
    minaCode: 'string',
    minaCodeTitle: 'string',
    videoQrCode: 'string',
    videoQrCodeTitle: 'string',
    tikTokQrCode: 'string',
    tikTokQrCodeTitle: 'string',
    showTechnicalSupport: 'string',
    showSuggest: 'boolean',
    botType: 'number',
    policeNo: 'string',
    mobile: 'string',
    fax: 'string',
    address: 'string',
    email: 'string',
    bgColor: 'string',
    customerContent: 'string',
  }),
});

export const PUBLIC_DEFAULTS = Object.freeze({
  global: Object.freeze({
    appletCodeSwitch: 3,
    articleShowType: 1,
    floatImage: '',
    floatLink: '',
    menuAside: 1,
    menuStyleType: 1,
    themeColor: '#38809F',
    openGrayStyle: false,
    allowCopy: true,
    viewDisplay: true,
    showForeword: true,
    toppingColor: false,
    titleBackImg: '',
    titleStyle: 1,
    globalBgImg: '',
    floatType: 1,
    flipSpeed: 2,
    themeWidth: 1200,
    moduleStyle: '{"verticalSpacing":10}',
  }),
  head: Object.freeze({
    logo: '',
    showWeather: false,
    showMemberCount: false,
    navType: 1,
    bgImg: '',
    headHeight: 50,
    navFont: 'Microsoft YaHei',
    navFontSize: 14,
    navSingleWidth: '',
    navWidth: 1,
    pcWebShowLogin: false,
    canUserApply: false,
    bgColor: '',
    fontColor: '',
    pcWebShowSearch: false,
  }),
  foot: Object.freeze({
    botType: 1,
    minaCode: '',
    minaCodeTitle: '',
    qrCode: '',
    qrCodeTitle: '',
    tikTokQrCode: '',
    tikTokQrCodeTitle: '',
    videoQrCode: '',
    videoQrCodeTitle: '',
    mobile: '',
    fax: '',
    email: '',
    address: '',
    zhCopyright: '',
    copyright: '',
    recordNo: '',
    policeNo: '',
    showTechnicalSupport: '1',
    showSuggest: false,
    showContact: true,
    customerContent: '',
    bgColor: '',
  }),
});

const NUMERIC_STRING_FIELDS = {
  global: ['appletCodeSwitch'],
  head: ['navFontSize', 'navSingleWidth'],
};

const PUBLIC_OP_MAP = {
  global: { readOp: 'infoApp.web.globalSetting', writeOp: 'infoApp.web.updateGlobalSetting', label: '全局配置' },
  head: { readOp: 'infoApp.web.headSetting', writeOp: 'infoApp.web.updateHeadSetting', label: '顶部（页头）配置' },
  foot: { readOp: 'infoApp.web.footSetting', writeOp: 'infoApp.web.updateFootSetting', label: '底部（页尾）配置' },
  navigation: { readOp: 'infoApp.web.navBars', writeOp: 'infoApp.web.saveNavBars', label: '导航栏配置' },
};

// C1: self-contained website building methodology delivered on demand so work machines need no external skill docs.
export const SITE_BUILD_GUIDE = Object.freeze({
  entryModes: {
    freeDesignDefault: '未指定参考对象时，依据目标协会定位、受众任务、真实栏目与可用素材自主设计，不主动搜索其他协会官网或查询其他协会后台。',
    referenceDesign: '用户明确指定参考网站/截图/设计稿时，先区分忠实复刻（保留布局与真实多图轮播等交互）与仅参考风格；文章搬运来源不自动成为设计参考。',
    adjustExisting: '调整现有站点时基于当前盘点快照做最小差异改动，保留未涉及配置与模块；存量旧站的 showType=19 富文本做小改时原地修改即可，不强制迁移。',
  },
  stagedBuildFlow: [
    '1. 范围盘点与方案：核对 shId/siteId、公共配置、导航树、全部模块与真实栏目内容。仅预览时停在设计说明，不发任何写请求。',
    '2. 整体视觉设计：自主确定配色、版式、字体层级、模块组织与动效。新建自定义区块默认优先使用自定义动态模块（showType=100，通过 workflow.site.custom_module_save 自动校验模板、上传 fullInput 正文并回查）替代富文本模块（showType=19）；一级自定义模块可开 widthType=1 整屏铺开，也可配 xhyDataSources 接入 /pcWeb/... 动态展示列表。共享 CSS 放到会保留的模块，避免只写在待清理模块里。',
    '3. 公共配置接管：通过 workflow.site.public_update 保存 global/head/navigation/foot；顶部背景图通过 workflow.cos.upload 上传后填入 head.bgImg（Logo 与导航保持真实功能层）。null 配置须显式 initialize:true 并经人工确认；页头已初始化后再保存导航。',
    '4. 清理重复模块：确认公共页头/导航/页尾回查通过后，再通过 xhy_write 调整、下线或删除临时顶部/底部模块（删容器前先删子模块；无公共字段的内容如友情链接或服务按钮先迁入保留模块再清理）。',
    '5. 自动截图看图把关并交付：调用 workflow.site.preview 自动截取首页与内页（桌面/窄屏及页尾）预览图，先实际看图核验顶部不遮挡、无重复页头页脚、无断图与错位、内页一致；修掉明显问题并重新核验后，再交付预览链接、改动清单与未覆盖项。',
  ],
  moduleSelection: {
    preferCustom100: '新建自定义视觉区、通栏 Banner、定制卡片、以及需定制排版的动态列表（配 xhyDataSources，如 /pcWeb/article/list?sn=...、/pcWeb/activity/list、/pcWeb/chamber/branchList）默认优先使用 showType=100，替代 showType=19。',
    keepNativeWhenNeeded: '需要 JS 交互的模块（如 showType=1 首页轮播及其他轮播/查询/图表）、容器骨架（showType=0）、以及协会运营需在可视化表单里频繁调整参数的简单列表，仍选用对应原生模块。自定义页尾（foot.botType=5）走公共页尾配置，不属于首页模块。',
    custom100Syntax: '支持 {{ 表达式 }}、x-for="(item, idx) in 列表"、x-if="条件"、辅助函数 xhy$formatTime(时间, 格式) / xhy$thumb(图片, 宽度) 及 <style>；严禁 <script>、on* 事件属性、javascript: 链接、未闭合注释或未配平 {{ }}；动效用纯 CSS/SVG 实现。容器内子模块(parentId!=0)强制 widthType=2。',
  },
  visualDesign: {
    antiClutter: '消除装饰噪音：区块直接用主标题开头，不硬加英文小眉标、无交互的胶囊/角标/状态徽章、无意义的 01/02 编号或假 LIVE 装饰；不搞卡片套卡片，改用留白、1px 细分割线或浅底色区分组；单块最多 1 个主行动按钮，不堆按钮墙。',
    typography: '字号纪律：首屏以下正文收敛在最多 3 个字号阶梯（区块标题/正文/辅助），靠字重与颜色拉层次；首屏不放小于 13px 的小字；日期、序号与会员计数统一用 font-variant-numeric: tabular-nums 对齐，优先稳定中文字体栈（不强依赖外网字体）。',
    colorAndBrand: '主题克制：从目标协会行业气质与正式 Logo/素材提取配色，避免千篇一律默认蓝白或米白砖红套路；全站统一主底色、次级底色、高对比主文/次文（满足清晰可读）与 1 个主强调色。保留协会官方名称、党建/公告/入会/备案等合规刚性信息，不用生成图替代正式 Logo 或真实照片。',
    openingAndRhythm: '首屏与整页节奏：资讯/门户型协会首屏直出核心要闻与焦点内容，不强塞空洞占屏大图；品牌展示型协会可用 showType=100 整屏铺开（widthType=1）做大构图，避免固定 50/50 左文右图 + 底部 4 列数据条套路；不硬压平台公共页头（headSetting 独立跨页复用）；首屏以下用全宽色带、非对称图文与聚焦阅读区交替推进，避免往下全成清一色三列白卡片。',
    motionAndImagery: '动效与图片：动效走纯 CSS/SVG，过渡写明具体属性（transform/opacity/clip-path，禁 transition: all），140ms-240ms 顺滑缓出并尊重 @media (prefers-reduced-motion: reduce)，不做无意义晃动循环；图片宽高比匹配容器，文字压图区保证干净留白与对比度，绝不编造外链图。',
  },
  visualChecklist: [
    '首屏与整页节奏：桌面首屏打开即见重点，整页层次延续至页尾，未退化成重复三列白卡片或空洞占屏大图。',
    '字体与配色：正文不超过 3 个字号层级，日期/数字对齐（tabular-nums），无小于 13px 首屏小字，文字与背景反差清晰。',
    '零装饰噪音：无冗余英文眉标、无交互胶囊标签、无卡片套卡片、无按钮墙、无重复页头或页尾。',
    '多端核验：已实际查看桌面首屏、桌面整页与页尾、390px 窄屏及内页截图，确认无断图、无水平溢出、无遮挡错位。',
  ],
  apiRules: {
    modules: '已实测 showType: 100(自定义动态模块，默认替代19)、0(容器)、3(文字列表)、4(图文列表)、5(图文轮播列表)、19(存量富文本)。新建/更新 showType=100 优先用 workflow.site.custom_module_save；其余模块 addModule 传 parentId/showType/settings，updateModule 传 id/parentId/showType 及完整 settings；deleteModule 传 id；updateModuleStatus 无 online 参数，调用即切换状态，务必先查当前状态，禁止盲重试。',
    publicSettings: 'global.moduleStyle 须为 JSON 字符串；saveNavBars 的 navBars 须为递归 {categorySn,children} 的 JSON 字符串；普通修改务必使用 workflow.site.public_update 防止覆盖联系方式、邮编、备案或二维码。',
    homeSlides: '官网轮播 slideType=1（小程序为 0，不可混用）；按协会作用域生效，不含 siteId，多站点需注意共享影响。',
    articleMigration: '衔接文章迁移时复用栏目映射，按完整路径区分同名栏目，不擅自发布草稿或替换封面凑版面。',
  },
});

const CUSTOM_MAX_LENGTH = 200_000;
const CUSTOM_MAX_EXPRESSIONS = 500;
const CUSTOM_MAX_EXPR_LENGTH = 500;
const CUSTOM_DIRECTIVE_RE = /\sx-(if|for)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const CUSTOM_FOR_RE = /^\s*\(?\s*([A-Za-z_$][\w$]*)\s*(?:,\s*([A-Za-z_$][\w$]*)\s*)?\)?\s+in\s+([\s\S]+)$/;
const CUSTOM_RESERVED_VAR_RE = /^(__proto__|prototype|constructor)$/;
const CUSTOM_GLOBAL_RE = /(?<![.\w$])(process|globalThis|window|document|require|module|exports|eval|Function|import)\b/;
const CUSTOM_PROTO_RE = /\b(constructor|__proto__|prototype)\b/;
const CUSTOM_EXPR_RE = /\{\{([\s\S]*?)\}\}/g;
const CUSTOM_FORBIDDEN_TAG_RE = /<\/?(?:meta|base|object|embed|applet)\b/i;
const CUSTOM_EVENT_ATTR_RE = /\s(?:on[a-z]+|srcdoc)\s*=/i;
const CUSTOM_JS_URL_RE = /\b(?:href|src|action|formaction|xlink:href)\s*=\s*(?:"\s*javascript:|'\s*javascript:|javascript:)/i;

export function validateCustomModuleTemplate(html) {
  const source = String(html || '');
  if (!source.trim()) return { ok: false, message: '请填写自定义模块正文内容（html）。' };
  if (source.length > CUSTOM_MAX_LENGTH) {
    return { ok: false, message: `正文过长（上限 ${CUSTOM_MAX_LENGTH} 字符），请精简后再保存。` };
  }
  const lastCommentOpen = source.lastIndexOf('<!--');
  const lastCommentClose = source.lastIndexOf('-->');
  if (lastCommentOpen > lastCommentClose) {
    return { ok: false, message: '注释没有闭合，请检查 <!-- 与 --> 是否成对。' };
  }
  const withoutComments = source.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
  const scannable = withoutComments.replace(/<style\b[\s\S]*?(?:<\/style\s*>|$)/gi, ' ');

  if (/<\s*script/i.test(scannable)) {
    return { ok: false, message: '自定义模块正文不允许包含 <script> 标签，请改用纯 CSS/SVG 实现交互效果。' };
  }
  if (CUSTOM_FORBIDDEN_TAG_RE.test(scannable)) {
    return { ok: false, message: '自定义模块正文不允许包含 meta/base/object/embed/applet 标签。' };
  }
  if (CUSTOM_EVENT_ATTR_RE.test(scannable)) {
    return { ok: false, message: '自定义模块正文不允许使用 on* 事件属性或 srcdoc（官网渲染会被消毒清除）。' };
  }
  if (CUSTOM_JS_URL_RE.test(scannable)) {
    return { ok: false, message: '自定义模块正文不允许使用 javascript: 协议链接。' };
  }

  const openCount = scannable.split('{{').length - 1;
  const closeCount = scannable.split('}}').length - 1;
  if (openCount !== closeCount) {
    return { ok: false, message: '插值括号没有配平，请检查 {{ 和 }} 是否成对。' };
  }
  if (openCount > CUSTOM_MAX_EXPRESSIONS) {
    return { ok: false, message: `插值表达式过多（${openCount} 个，上限 ${CUSTOM_MAX_EXPRESSIONS}）。` };
  }

  const checkExpr = (raw, label) => {
    const expr = String(raw || '').trim();
    if (!expr) return '';
    if (expr.length > CUSTOM_MAX_EXPR_LENGTH) return `${label}过长（上限 ${CUSTOM_MAX_EXPR_LENGTH} 字符）。`;
    if (CUSTOM_GLOBAL_RE.test(expr)) return `${label}不允许引用全局对象（process/window/document/require/eval 等）。`;
    if (CUSTOM_PROTO_RE.test(expr)) return `${label}不允许访问 constructor/__proto__/prototype。`;
    return '';
  };

  for (const m of scannable.matchAll(CUSTOM_EXPR_RE)) {
    const err = checkExpr(m[1], '插值表达式');
    if (err) return { ok: false, message: err };
  }
  for (const m of scannable.matchAll(CUSTOM_DIRECTIVE_RE)) {
    const name = String(m[1] || '').toLowerCase();
    const val = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]);
    if (name === 'for') {
      const fm = CUSTOM_FOR_RE.exec(val || '');
      if (!fm) return { ok: false, message: `x-for 写法应为 x-for="(item, idx) in 列表"：${String(val || '').slice(0, 40)}` };
      if (CUSTOM_RESERVED_VAR_RE.test(fm[1]) || (fm[2] && CUSTOM_RESERVED_VAR_RE.test(fm[2]))) {
        return { ok: false, message: 'x-for 循环变量名不能使用 constructor/__proto__/prototype。' };
      }
      const err = checkExpr(fm[3], 'x-for 列表表达式');
      if (err) return { ok: false, message: err };
    } else {
      const err = checkExpr(val, 'x-if 条件');
      if (err) return { ok: false, message: err };
    }
  }
  return { ok: true, message: '' };
}

export function normalizeCustomDataSources(list = []) {
  if (!Array.isArray(list)) throw new Error('xhyDataSources 必须为数组。');
  const used = new Set();
  return list.map((ds, index) => {
    const label = `数据源 ${index + 1}`;
    const key = String(ds?.key || '').trim();
    if (!key) throw new Error(`${label} 缺少名称 key。`);
    if (!/^[A-Za-z_$][\w$]*$/.test(key)) {
      throw new Error(`${label} 名称「${key}」只能包含字母、数字、下划线且不能以数字开头。`);
    }
    if (used.has(key)) throw new Error(`${label} 名称「${key}」重复。`);
    used.add(key);

    const url = String(ds?.url || '').trim();
    if (!url) throw new Error(`${label} 缺少请求地址 url。`);
    const thirdParty = /^https?:\/\//i.test(url);
    if (!thirdParty && !url.startsWith('/')) {
      throw new Error(`${label} 内部接口地址必须以 / 开头（如 /pcWeb/article/list?sn=11）。`);
    }
    const method = thirdParty && String(ds?.method || '').toUpperCase() === 'POST' ? 'POST' : 'GET';
    let body = '';
    if (thirdParty && method === 'POST') {
      body = String(ds?.body ?? '').trim();
      if (body) {
        try { JSON.parse(body); }
        catch { throw new Error(`${label} 的 POST 请求体不是合法 JSON。`); }
      }
    }
    return { key, url, method, body };
  });
}

function requireNumericId(value, label) {
  const s = String(value ?? '').trim();
  if (!/^\d+$/.test(s)) throw new Error(`${label} 必须为纯数字字符串。`);
  return s;
}

function isCustomHtmlUrl(value, shId) {
  return typeof value === 'string' &&
    value.startsWith(`https://console.shanghuiyidisk.com/shy/${shId}/fullInput/`) &&
    /^https:\/\/console\.shanghuiyidisk\.com\/shy\/[0-9]+\/fullInput\/[A-Za-z0-9_./-]+\.txt$/.test(value) &&
    !value.split('/').some(seg => seg === '.' || seg === '..');
}

function isValidPublicField(section, key, value) {
  if (section === 'head' && key === 'navSingleWidth' && value === '') return true;
  const expectedType = PUBLIC_FIELDS[section]?.[key];
  return typeof value === expectedType && (expectedType !== 'number' || Number.isFinite(value));
}

function normalizePublicPatch(section, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('patch 必须为非空对象。');
  }
  const out = structuredClone(patch);
  for (const key of NUMERIC_STRING_FIELDS[section] || []) {
    if (typeof out[key] === 'string' && /^\d+$/.test(out[key]) && Number.isSafeInteger(Number(out[key]))) {
      out[key] = Number(out[key]);
    }
  }
  return out;
}

export function buildPublicUpdatePayload(section, current, patch, target, { initialize = false } = {}) {
  const fields = PUBLIC_FIELDS[section];
  if (!fields) throw new Error(`不支持的公共配置分区：${section}`);
  const normalized = normalizePublicPatch(section, patch);
  const unknownKeys = Object.keys(normalized).filter(k => !Object.hasOwn(fields, k));
  if (unknownKeys.length) {
    throw new Error(`patch 包含未在 ${section} 保存契约中的字段：${unknownKeys.join('、')}`);
  }
  if (!initialize && !Object.keys(normalized).length) {
    throw new Error('patch 不能为空。');
  }

  let base = current;
  let initializedFromNull = false;
  if (base === null || base === undefined) {
    if (!initialize) {
      const err = new Error(`当前站点 ${PUBLIC_OP_MAP[section].label} 为 null（尚未初始化）。如需初始化，请显式传 initialize: true（初始化后无法自动恢复为 null，将请求人工确认）。`);
      err.code = 'PUBLIC_SETTING_NULL';
      throw err;
    }
    base = structuredClone(PUBLIC_DEFAULTS[section]);
    initializedFromNull = true;
  } else if (initialize) {
    throw new Error(`当前站点 ${PUBLIC_OP_MAP[section].label} 已有配置，initialize 仅适用于返回 null 的未初始化配置。`);
  }

  if (typeof base !== 'object' || Array.isArray(base)) {
    throw new Error(`当前站点 ${PUBLIC_OP_MAP[section].label} 格式异常，无法安全合并。`);
  }
  if (section === 'head' && normalized.navSingleWidth === '' && typeof base.navSingleWidth === 'number') {
    throw new Error('服务端收到空的 navSingleWidth 会保留已有数值，无法借此清空；请保留原值或传明确数字。');
  }

  const merged = { ...base, ...normalized };
  if (section === 'foot' && merged.botType === 5 && !isCustomHtmlUrl(merged.customerContent, target.shId)) {
    throw new Error('自定义页尾（botType=5）的 customerContent 须为当前协会的 fullInput .txt 资源地址。');
  }

  const params = { shId: String(target.shId), siteId: String(target.siteId) };
  for (const [key, expectedType] of Object.entries(fields)) {
    if (section === 'head' && key === 'navSingleWidth' && !Object.hasOwn(merged, key)) {
      merged[key] = '';
    }
    if (section === 'global' && key === 'allowCopy' && !Object.hasOwn(merged, key)) {
      continue;
    }
    if (section === 'head' && key === 'navSingleWidth') {
      if (!isValidPublicField(section, key, merged[key])) {
        throw new Error('head.navSingleWidth 必须为数字或空字符串。');
      }
      params[key] = merged[key];
      continue;
    }
    if (!Object.hasOwn(base, key) && !Object.hasOwn(normalized, key)) {
      const fallback = PUBLIC_DEFAULTS[section]?.[key];
      if (fallback !== undefined) merged[key] = fallback;
    }
    if (!isValidPublicField(section, key, merged[key])) {
      throw new Error(`字段 ${section}.${key} 类型不符合契约（期望 ${expectedType}）。`);
    }
    params[key] = merged[key];
  }

  return {
    params,
    expectedPatch: initializedFromNull
      ? Object.fromEntries(Object.entries(params).filter(([k]) => k !== 'shId' && k !== 'siteId'))
      : normalized,
    initializedFromNull,
  };
}

export function normalizeNavTree(nodes) {
  let count = 0;
  const seen = new Set();
  function walk(rows, depth) {
    if (!Array.isArray(rows) || depth > 20) throw new Error('navBars 须为数组且层级不超过 20。');
    return rows.map(row => {
      if (!row || typeof row !== 'object' || Array.isArray(row) || ++count > 2000) {
        throw new Error('navBars 节点格式无效或数量超限。');
      }
      const sn = requireNumericId(row.categorySn, 'categorySn');
      if (sn === '0' || seen.has(sn)) throw new Error(`导航栏目 categorySn 重复或无效：${sn}`);
      seen.add(sn);
      return {
        categorySn: sn,
        children: walk(row.children === undefined ? [] : row.children, depth + 1),
      };
    });
  }
  return walk(nodes, 0);
}

function wireNavTree(nodes) {
  return nodes.map(n => ({
    categorySn: BigInt(n.categorySn) <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n.categorySn) : n.categorySn,
    children: wireNavTree(n.children),
  }));
}

function sameNavTree(actualRows, desiredTree) {
  try {
    const actual = normalizeNavTree(actualRows);
    return JSON.stringify(actual) === JSON.stringify(desiredTree);
  } catch {
    return false;
  }
}

export function buildPreviewUrls(site, siteId) {
  const cleanSiteId = String(siteId);
  const defaultPreviewUrl = `https://tencent.xiehuiyi.com/?siteId=${encodeURIComponent(cleanSiteId)}`;
  const allowedHosts = ['tencent.xiehuiyi.com'];
  let customDomainUrl = null;
  if (typeof site?.domain === 'string' && site.domain.includes('.')) {
    try {
      const parsed = new URL(site.domain.includes('://') ? site.domain : `https://${site.domain}`);
      if (!parsed.username && !parsed.password && parsed.hostname.includes('.')) {
        allowedHosts.push(parsed.host);
        customDomainUrl = `${parsed.protocol}//${parsed.host}/`;
      }
    } catch {}
  }
  return {
    primary: customDomainUrl || defaultPreviewUrl,
    defaultPreviewUrl,
    ...(customDomainUrl ? { customDomainUrl } : {}),
    allowedHosts,
  };
}

function isProtectedPath(url) {
  let pathname;
  try { pathname = decodeURIComponent(new URL(url).pathname); }
  catch { return true; }
  return /\/(admin|resource|mms)(\/|$)/i.test(pathname);
}

// C4, C6: restrict preview screenshots strictly to the target site's public pages; never open admin/resource/mms or other associations.
function validatePublicSiteUrl(rawUrl, allowedHosts, siteId) {
  let parsed;
  try { parsed = new URL(String(rawUrl || '').trim()); }
  catch { throw new Error(`预览页面地址无效：${rawUrl}`); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error(`预览页面地址必须为普通公开 http/https 链接：${rawUrl}`);
  }
  if (!allowedHosts.includes(parsed.host) || isProtectedPath(parsed.href)) {
    throw new Error(`预览页面地址超出目标站点公开范围，已拦截：${rawUrl}`);
  }
  if (parsed.host === 'tencent.xiehuiyi.com') {
    const siteIds = parsed.searchParams.getAll('siteId');
    if (siteIds.length !== 1 || siteIds[0] !== String(siteId)) {
      throw new Error(`tencent.xiehuiyi.com 预览链接必须带且仅带当前 siteId=${siteId}：${rawUrl}`);
    }
  }
  parsed.hash = '';
  return parsed.href;
}

// C1: launch headless browser across both Windows and macOS without hardcoding Windows-only Edge.
async function launchHeadlessBrowser(injectedLaunch) {
  if (typeof injectedLaunch === 'function') return injectedLaunch({ headless: true });
  const { chromium } = require('patchright');
  const channels = process.platform === 'darwin'
    ? ['chrome', 'msedge', undefined]
    : process.platform === 'win32'
      ? ['msedge', 'chrome', undefined]
      : [undefined, 'chrome', 'msedge'];
  let lastError;
  for (const channel of channels) {
    try {
      return await chromium.launch(channel ? { channel, headless: true } : { headless: true });
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`无法启动本机无头浏览器截取官网预览图（已尝试 Edge/Chrome/内置 Chromium）：${lastError?.message || '未知错误'}`);
}

export function createSiteWorkflows({ http, ledger, launchBrowser, COS: injectedCOS }) {
  async function uploadFullInputHtml(ctx, htmlText) {
    const bytes = Buffer.from(String(htmlText), 'utf8');
    const fileName = `fullInput-${Date.now()}.txt`;
    // C6: request COS STS credentials directly with admin session and consume strictly in memory.
    const authRes = await http.dispatchRaw({
      service: 'resource',
      authKind: 'admin',
      method: 'POST',
      encoding: 'form',
      routePath: '/cos/authV2',
      params: { typeName: 'fullInput', fileName },
      session: ctx.session,
      consoleVersion: ctx.consoleVersion,
      onExpired: ctx.onExpired,
      internalUnredacted: true,
    });
    const d = authRes.data;
    const c = d?.credentials;
    if (!c?.tmpSecretId || !c?.tmpSecretKey || !c?.sessionToken || !d?.key) {
      throw new Error('自定义模块正文 COS 临时授权返回不完整。');
    }
    const COS = injectedCOS || require('cos-nodejs-sdk-v5');
    const cos = new COS({
      SecretId: c.tmpSecretId,
      SecretKey: c.tmpSecretKey,
      SecurityToken: c.sessionToken,
      FileParallelLimit: 1,
      ChunkRetryTimes: 0,
      Timeout: 30000,
      AutoSwitchHost: false,
    });
    await new Promise((resolve, reject) => {
      cos.putObject({
        Bucket: 'shy-prod-1-1256800999',
        Region: 'ap-shanghai',
        Key: d.key,
        Body: Readable.from([bytes]),
        ContentLength: bytes.length,
      }, (err, result) => {
        if (err || result?.statusCode !== 200) reject(new Error('自定义模块正文上传 COS 失败。'));
        else resolve();
      });
    });
    const url = 'https://console.shanghuiyidisk.com/' + String(d.key).split('/').map(encodeURIComponent).join('/');
    if (!isCustomHtmlUrl(url, ctx.target.shId)) {
      throw new Error('上传返回的 fullInput 正文地址不符合当前协会目录规范，已中止。');
    }
    return url;
  }
  async function resolveSite(params, chooseAssociation) {
    const sitesRes = await http.executeRead({
      op: 'infoApp.web.domainSites',
      chamber: params.chamber,
      shId: params.shId,
      branchId: params.branchId,
      adminId: params.adminId,
      params: {},
    }, chooseAssociation);
    const target = {
      shId: sitesRes.identity.shId,
      branchId: sitesRes.identity.branchId,
      adminId: sitesRes.identity.adminId,
    };
    const sites = Array.isArray(sitesRes.data) ? sitesRes.data : (Array.isArray(sitesRes.data?.list) ? sitesRes.data.list : []);
    return { identity: sitesRes.identity, target, sites };
  }

  function findUniqueSite(sites, siteId) {
    const wanted = requireNumericId(siteId, 'siteId');
    const matches = sites.filter(s => String(s?.id) === wanted);
    if (matches.length !== 1) {
      throw Object.assign(new Error(`在当前协会官网站点列表中未唯一找到 siteId=${wanted}，请核对目标站点。`), { code: 'SCOPE_MISMATCH' });
    }
    return matches[0];
  }

  async function inspect(params = {}, chooseAssociation, defaultAssociation) {
    const bound = withDefaultAssociation(params, defaultAssociation, 'admin');
    const { identity, target, sites } = await resolveSite(bound, chooseAssociation);

    let site;
    if (bound.siteId !== undefined && String(bound.siteId).trim() !== '') {
      site = findUniqueSite(sites, bound.siteId);
    } else if (sites.length === 1) {
      site = sites[0];
    } else {
      return {
        ok: true,
        needsSiteSelection: true,
        identity,
        sites: sites.map(s => ({
          id: String(s.id),
          name: s.name || s.siteName || '',
          domain: s.domain || '',
          isMain: s.isMain ?? s.mainSite ?? null,
          previewUrls: buildPreviewUrls(s, s.id),
        })),
        message: sites.length === 0 ? '当前协会暂无官网站点。' : '当前协会存在多个官网站点，请指定 siteId 后重新盘点。',
        ...(bound.includeGuide !== false ? { guide: SITE_BUILD_GUIDE } : {}),
      };
    }

    const siteId = String(site.id);
    const siteParams = { shId: target.shId, siteId };
    const [globalRes, headRes, footRes, navRes] = await Promise.all([
      http.executeRead({ op: 'infoApp.web.globalSetting', ...target, params: siteParams }),
      http.executeRead({ op: 'infoApp.web.headSetting', ...target, params: siteParams }),
      http.executeRead({ op: 'infoApp.web.footSetting', ...target, params: siteParams }),
      http.executeRead({ op: 'infoApp.web.navBars', ...target, params: siteParams }),
    ]);

    const coverage = { modules: true, categories: false, slides: false, content: 'not-requested' };
    const modules = [];
    const seenModules = new Set();
    async function loadModules(parentId, depth) {
      if (depth > 8 || modules.length >= 300) {
        coverage.modules = false;
        return;
      }
      const res = await http.executeRead({
        op: 'infoApp.web.getModules',
        ...target,
        params: { shId: target.shId, siteId, parentId: String(parentId) },
      });
      const rows = Array.isArray(res.data) ? res.data : [];
      for (const row of rows) {
        const modId = String(row.id ?? '');
        if (!modId || seenModules.has(modId)) continue;
        if (modules.length >= 300) {
          coverage.modules = false;
          break;
        }
        seenModules.add(modId);
        const showType = Number(row.showType);
        modules.push({ ...row, id: modId, parentId: String(parentId), showType });
        if (showType === 0) await loadModules(modId, depth + 1);
      }
    }
    await loadModules('0', 0);

    const categories = [];
    const seenCategories = new Set();
    if (bound.includeCategories !== false) {
      coverage.categories = true;
      async function loadCategories(rows, parentSn, ancestors, depth) {
        if (depth > 8) {
          coverage.categories = false;
          return;
        }
        for (const row of rows) {
          const sn = String(row?.categorySn ?? '');
          if (!sn || seenCategories.has(sn)) continue;
          if (categories.length >= 300) {
            coverage.categories = false;
            break;
          }
          seenCategories.add(sn);
          const fullPath = [...ancestors, String(row.categoryName || '')];
          categories.push({ ...row, id: String(row.id ?? ''), categorySn: sn, parentSn: String(parentSn), path: fullPath });
          if (depth === 8) {
            coverage.categories = false;
            continue;
          }
          const childRes = await http.executeRead({
            op: 'infoApp.category.parent_list',
            ...target,
            params: { shId: target.shId, parentSn: sn },
          });
          const childList = Array.isArray(childRes.data)
            ? childRes.data
            : (Array.isArray(childRes.data?.list) ? childRes.data.list : []);
          if (!Array.isArray(childRes.data) && Number.isFinite(Number(childRes.data?.count)) && Number(childRes.data.count) > childList.length) {
            coverage.categories = false;
          }
          if (childList.length) await loadCategories(childList, sn, fullPath, depth + 1);
        }
      }
      const rootCatRes = await http.executeRead({
        op: 'infoApp.category.articleCategories',
        ...target,
        params: { shId: target.shId },
      });
      const rootRows = Array.isArray(rootCatRes.data) ? rootCatRes.data : [];
      await loadCategories(rootRows, '0', [], 0);
    }

    let slides = { scope: 'association', requested: false, rows: [], total: 0, complete: false };
    if (bound.includeSlides !== false) {
      const slideRows = [];
      let total = null;
      let complete = true;
      for (let page = 1; page <= 20; page++) {
        const res = await http.executeRead({
          op: 'infoApp.homeSlide.list',
          ...target,
          params: { shId: target.shId, page, limit: 50, slideType: 1 },
        });
        const list = Array.isArray(res.data?.list) ? res.data.list : [];
        if (total === null && Number.isFinite(Number(res.data?.count))) total = Number(res.data.count);
        slideRows.push(...list);
        if (!list.length || list.length < 50 || (total !== null && slideRows.length >= total)) break;
        if (page === 20) complete = false;
      }
      slides = { scope: 'association', requested: true, total: total ?? slideRows.length, complete, rows: slideRows };
      coverage.slides = complete;
    }

    const content = [];
    const requestedCats = Array.isArray(bound.contentCategories) ? [...new Set(bound.contentCategories.map(String))] : [];
    if (requestedCats.length) {
      for (const sn of requestedCats.slice(0, 20)) {
        const artRes = await http.executeRead({
          op: 'infoApp.article.list',
          ...target,
          params: { shId: target.shId, categorySn: sn, page: 1, size: 50, publishStatus: 1 },
        });
        const rows = (Array.isArray(artRes.data?.list) ? artRes.data.list : []).map(r => ({
          id: String(r.id ?? ''),
          title: String(r.title || ''),
          thumbImg: typeof r.thumbImg === 'string' ? r.thumbImg : '',
          publishStatus: r.publishStatus ?? null,
        }));
        const withCover = rows.filter(r => /^https?:\/\//i.test(r.thumbImg)).length;
        content.push({
          categorySn: sn,
          total: Number(artRes.data?.count ?? rows.length),
          sampleCount: rows.length,
          withCover,
          rows,
        });
      }
      coverage.content = 'sampled';
    }

    return {
      ok: true,
      identity,
      site: { ...site, id: siteId },
      previewUrls: buildPreviewUrls(site, siteId),
      publicSettings: {
        global: globalRes.data ?? null,
        head: headRes.data ?? null,
        foot: footRes.data ?? null,
        navigation: Array.isArray(navRes.data) ? navRes.data : [],
      },
      readReceipts: {
        global: globalRes.readReceiptId,
        head: headRes.readReceiptId,
        foot: footRes.readReceiptId,
        navigation: navRes.readReceiptId,
      },
      modules,
      categories,
      slides,
      content,
      coverage,
      ...(bound.includeGuide !== false ? { guide: SITE_BUILD_GUIDE } : {}),
    };
  }

  async function publicUpdate(params = {}, chooseAssociation, defaultAssociation) {
    const bound = withDefaultAssociation(params, defaultAssociation, 'admin');
    const section = String(bound.section || '').trim();
    const spec = PUBLIC_OP_MAP[section];
    if (!spec) throw new Error('section 必须为 global、head、foot 或 navigation 之一。');
    const siteId = requireNumericId(bound.siteId, 'siteId');

    const { identity, target, sites } = await resolveSite(bound, chooseAssociation);
    const site = findUniqueSite(sites, siteId);
    const previewUrls = buildPreviewUrls(site, siteId);
    const siteParams = { shId: target.shId, siteId };

    if (section === 'navigation') {
      const [headRes, navRes] = await Promise.all([
        http.executeRead({ op: 'infoApp.web.headSetting', ...target, params: siteParams }),
        http.executeRead({ op: 'infoApp.web.navBars', ...target, params: siteParams }),
      ]);
      if (!headRes.data || typeof headRes.data !== 'object') {
        throw new Error('当前站点尚未初始化页头（headSetting 为 null），请先保存或初始化页头后再更新导航。');
      }
      const desiredTree = normalizeNavTree(bound.navBars);
      const writeRes = await http.executeWrite({
        op: spec.writeOp,
        ...target,
        params: { shId: target.shId, siteId, navBars: JSON.stringify(wireNavTree(desiredTree)) },
        beforeReadId: navRes.readReceiptId,
        idempotencyKey: bound.idempotencyKey,
        reason: bound.reason || `更新站点 ${siteId} 官网导航栏`,
        requestApproval: bound.requestApproval,
        signal: bound.signal,
      });
      if (!writeRes.ok) return { ...writeRes, previewUrls };
      const afterRes = await http.executeRead({ op: spec.readOp, ...target, params: siteParams });
      const currentNav = Array.isArray(afterRes.data) ? afterRes.data : [];
      const verified = sameNavTree(currentNav, desiredTree);
      return {
        ok: true,
        identity,
        section,
        siteId,
        verified,
        writeId: writeRes.writeId,
        snapshotId: writeRes.snapshotId,
        current: currentNav,
        previewUrls,
      };
    }

    const beforeRes = await http.executeRead({ op: spec.readOp, ...target, params: siteParams });
    const built = buildPublicUpdatePayload(section, beforeRes.data ?? null, bound.patch, { shId: target.shId, siteId }, { initialize: bound.initialize === true });

    // C7, C8: existing config uses host-verified readReceiptId for autonomous reversible snapshot; null initialization omits beforeReadId to require explicit human approval.
    const writeRes = await http.executeWrite({
      op: spec.writeOp,
      ...target,
      params: built.params,
      ...(built.initializedFromNull ? {} : { beforeReadId: beforeRes.readReceiptId }),
      idempotencyKey: bound.idempotencyKey,
      reason: bound.reason || `${built.initializedFromNull ? '初始化' : '更新'}站点 ${siteId} 官网${spec.label}`,
      requestApproval: bound.requestApproval,
      signal: bound.signal,
    });
    if (!writeRes.ok) return { ...writeRes, previewUrls };

    const afterRes = await http.executeRead({ op: spec.readOp, ...target, params: siteParams });
    const currentAfter = afterRes.data ?? null;
    const mismatches = [];
    for (const [k, expectedVal] of Object.entries(built.expectedPatch)) {
      if (section === 'head' && k === 'navSingleWidth' && expectedVal === '') continue;
      if (!currentAfter || currentAfter[k] !== expectedVal) {
        mismatches.push(`${k}: 预期 ${JSON.stringify(expectedVal)}，回查为 ${JSON.stringify(currentAfter?.[k])}`);
      }
    }

    return {
      ok: true,
      identity,
      section,
      siteId,
      initializedFromNull: built.initializedFromNull,
      verified: mismatches.length === 0,
      mismatches,
      writeId: writeRes.writeId,
      snapshotId: writeRes.snapshotId,
      current: currentAfter,
      previewUrls,
    };
  }

  async function preview(params = {}, chooseAssociation, defaultAssociation) {
    const bound = withDefaultAssociation(params, defaultAssociation, 'admin');
    const siteId = requireNumericId(bound.siteId, 'siteId');
    const { identity, target, sites } = await resolveSite(bound, chooseAssociation);
    const site = findUniqueSite(sites, siteId);
    const previewUrls = buildPreviewUrls(site, siteId);

    const rawWidths = Array.isArray(bound.widths) && bound.widths.length ? bound.widths : [1440, 390];
    const widths = [...new Set(rawWidths.map(w => Math.max(320, Math.min(2560, Math.round(Number(w) || 1440)))))].slice(0, 3);
    const waitMs = Math.max(0, Math.min(10000, Number(bound.waitMs ?? 1200) || 0));
    const includeFooter = bound.includeFooter !== false;
    const autoDiscover = bound.autoDiscoverInnerPages !== false;

    const explicitPages = Array.isArray(bound.pages) && bound.pages.length
      ? bound.pages.slice(0, 5).map((p, idx) => ({
        key: String(p?.key || `page-${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_'),
        kind: ['home', 'category', 'article'].includes(p?.kind) ? p.kind : 'page',
        url: validatePublicSiteUrl(p?.url, previewUrls.allowedHosts, siteId),
      }))
      : null;

    const pagesToVisit = explicitPages || [{ key: 'home', kind: 'home', url: previewUrls.defaultPreviewUrl }];
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const screenshotDir = path.join(ledger.stateDir, 'site-previews', `${target.shId}-${siteId}-${stamp}`);
    fs.mkdirSync(screenshotDir, { recursive: true });

    const screenshots = [];
    const checks = [];
    const issues = [];
    const browser = await launchHeadlessBrowser(launchBrowser);

    try {
      async function captureSinglePage(pageSpec, width, discoverLinks) {
        const context = await browser.newContext({ viewport: { width, height: 900 } });
        const page = await context.newPage();
        const consoleErrors = [];
        const failedRequests = [];
        page.on?.('console', msg => {
          if (msg.type?.() === 'error' && consoleErrors.length < 10) consoleErrors.push(String(msg.text?.() || ''));
        });
        page.on?.('requestfailed', req => {
          if (failedRequests.length < 10) failedRequests.push(`${req.url?.() || ''} (${req.failure?.()?.errorText || 'failed'})`);
        });

        let httpStatus = null;
        let loadError = null;
        try {
          const resp = await page.goto(pageSpec.url, { waitUntil: 'networkidle', timeout: 30000 });
          httpStatus = resp?.status?.() ?? null;
        } catch (err) {
          try {
            const resp = await page.goto(pageSpec.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
            httpStatus = resp?.status?.() ?? null;
          } catch (err2) {
            loadError = String(err2?.message || err?.message || '页面加载失败');
          }
        }
        if (waitMs > 0 && typeof page.waitForTimeout === 'function') {
          await page.waitForTimeout(waitMs);
        }

        let dom = { title: '', textLength: 0, scrollWidth: width, clientWidth: width, scrollHeight: 900, brokenImages: [], headerCount: 0, footerCount: 0, links: [] };
        try {
          dom = await page.evaluate(() => {
            const imgs = Array.from(document.querySelectorAll('img'));
            const brokenImages = imgs
              .filter(img => img.src && !img.src.startsWith('data:') && img.complete && img.naturalWidth === 0)
              .map(img => img.src)
              .slice(0, 10);
            const isVisible = el => {
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            };
            const headerCount = Array.from(document.querySelectorAll('header, .web-header, .site-header, .page-header')).filter(isVisible).length;
            const footerCount = Array.from(document.querySelectorAll('footer, .web-footer, .site-footer, .page-footer')).filter(isVisible).length;
            const links = Array.from(document.querySelectorAll('a[href]'))
              .map(a => ({ href: a.href, text: (a.textContent || '').trim().slice(0, 40) }))
              .filter(a => a.href && !a.href.startsWith('javascript:'))
              .slice(0, 120);
            return {
              title: document.title || '',
              textLength: (document.body?.innerText || '').trim().length,
              scrollWidth: document.documentElement?.scrollWidth || window.innerWidth,
              clientWidth: document.documentElement?.clientWidth || window.innerWidth,
              scrollHeight: document.documentElement?.scrollHeight || window.innerHeight,
              brokenImages,
              headerCount,
              footerCount,
              links,
            };
          });
        } catch {}

        if (width >= 1024) {
          const topFile = path.join(screenshotDir, `${pageSpec.key}-${width}-top.png`);
          await page.screenshot({ path: topFile, fullPage: false });
          screenshots.push({ pageKey: pageSpec.key, kind: pageSpec.kind, url: pageSpec.url, width, view: 'top', path: topFile });
        }

        const fullFile = path.join(screenshotDir, `${pageSpec.key}-${width}-full.png`);
        await page.screenshot({ path: fullFile, fullPage: true });
        screenshots.push({ pageKey: pageSpec.key, kind: pageSpec.kind, url: pageSpec.url, width, view: 'full', path: fullFile });

        if (includeFooter && dom.scrollHeight > 1100) {
          try {
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            if (typeof page.waitForTimeout === 'function') await page.waitForTimeout(300);
            const footerFile = path.join(screenshotDir, `${pageSpec.key}-${width}-footer.png`);
            await page.screenshot({ path: footerFile, fullPage: false });
            screenshots.push({ pageKey: pageSpec.key, kind: pageSpec.kind, url: pageSpec.url, width, view: 'footer', path: footerFile });
          } catch {}
        }

        const overflowPx = Math.max(0, Number(dom.scrollWidth || 0) - Number(dom.clientWidth || 0));
        const pageIssues = [];
        if (loadError) pageIssues.push(`加载失败: ${loadError}`);
        if (httpStatus && httpStatus >= 400) pageIssues.push(`HTTP ${httpStatus}`);
        if (!loadError && dom.textLength < 20) pageIssues.push('页面正文内容过少或空白');
        if (dom.brokenImages?.length) pageIssues.push(`存在 ${dom.brokenImages.length} 张断图`);
        if (overflowPx > 4) pageIssues.push(`存在 ${overflowPx}px 水平溢出`);
        if (dom.headerCount > 1) pageIssues.push(`检测到 ${dom.headerCount} 个可见页头区域（请确认是否重复）`);
        if (dom.footerCount > 1) pageIssues.push(`检测到 ${dom.footerCount} 个可见页尾区域（请确认是否重复）`);
        if (consoleErrors.length) pageIssues.push(`存在 ${consoleErrors.length} 条控制台错误`);
        for (const msg of pageIssues) issues.push(`[${pageSpec.key}@${width}px] ${msg}`);

        checks.push({
          pageKey: pageSpec.key,
          kind: pageSpec.kind,
          url: pageSpec.url,
          finalUrl: page.url?.() || pageSpec.url,
          width,
          httpStatus,
          title: dom.title,
          textLength: dom.textLength,
          horizontalOverflowPx: overflowPx,
          brokenImages: dom.brokenImages || [],
          headerCount: dom.headerCount,
          footerCount: dom.footerCount,
          consoleErrors,
          failedRequests,
          issues: pageIssues,
        });

        let discovered = [];
        if (discoverLinks && Array.isArray(dom.links)) {
          let categoryLink = null;
          let articleLink = null;
          for (const link of dom.links) {
            let safeUrl;
            try { safeUrl = validatePublicSiteUrl(link.href, previewUrls.allowedHosts, siteId); }
            catch { continue; }
            if (safeUrl === pageSpec.url) continue;
            if (!articleLink && /\/article\//i.test(safeUrl)) {
              articleLink = { key: 'article', kind: 'article', url: safeUrl };
            } else if (!categoryLink && /\/(category|list|column|news)\b|categorySn=/i.test(safeUrl)) {
              categoryLink = { key: 'category', kind: 'category', url: safeUrl };
            }
            if (categoryLink && articleLink) break;
          }
          discovered = [categoryLink, articleLink].filter(Boolean);
        }

        await context.close();
        return discovered;
      }

      const discoveredPages = [];
      for (let i = 0; i < pagesToVisit.length; i++) {
        const spec = pagesToVisit[i];
        for (let wIdx = 0; wIdx < widths.length; wIdx++) {
          const shouldDiscover = !explicitPages && autoDiscover && i === 0 && wIdx === 0;
          const found = await captureSinglePage(spec, widths[wIdx], shouldDiscover);
          if (shouldDiscover && found.length) discoveredPages.push(...found);
        }
      }
      for (const inner of discoveredPages) {
        for (const width of widths) {
          await captureSinglePage(inner, width, false);
        }
      }
    } finally {
      await browser.close?.();
    }

    return {
      ok: true,
      identity,
      siteId,
      previewUrls,
      screenshotDir,
      screenshots,
      checks,
      issues,
      nextStep: '请读取 screenshots 中的桌面首屏(top)、整页(full)、页尾(footer)与 390px 窄屏的首页及内页截图亲自看图把关，逐项对照视觉自检标准（首屏构图、3 级字号与对比度、零装饰噪音/无重复页头页尾、无断图/水平溢出/遮挡）；修掉明显问题并复拍确认后，再将 previewUrls 交付给技术支持。',
    };
  }

  async function customModuleSave(params = {}, chooseAssociation, defaultAssociation) {
    const bound = withDefaultAssociation(params, defaultAssociation, 'admin');
    const siteId = requireNumericId(bound.siteId, 'siteId');
    const parentId = bound.parentId === undefined || bound.parentId === null || String(bound.parentId).trim() === ''
      ? '0'
      : requireNumericId(bound.parentId, 'parentId');
    const moduleId = bound.id !== undefined && bound.id !== null && String(bound.id).trim() !== ''
      ? requireNumericId(bound.id, 'id')
      : null;

    const rawHtml = String(bound.html ?? '').trim();
    if (!rawHtml) throw new Error('必须提供自定义模块正文模板（html）或当前协会的 fullInput .txt 地址。');

    const xhyDataSources = normalizeCustomDataSources(bound.xhyDataSources ?? []);
    const { identity, target, sites } = await resolveSite(bound, chooseAssociation);
    const site = findUniqueSite(sites, siteId);
    const previewUrls = buildPreviewUrls(site, siteId);

    const alreadyUrl = isCustomHtmlUrl(rawHtml, target.shId);
    if (!alreadyUrl) {
      if (/^https?:\/\/\S+$/i.test(rawHtml)) {
        throw new Error('html 若传地址，必须为当前协会的 console.shanghuiyidisk.com/shy/<shId>/fullInput/...txt 地址；传源码请直接传 HTML 模板文本。');
      }
      const check = validateCustomModuleTemplate(rawHtml);
      if (!check.ok) throw new Error(check.message);
    }

    // Mirror moduleUpdate.vue: child modules inside a container cannot expand full-width.
    let widthType = Number(bound.widthType ?? 2) === 1 ? 1 : 2;
    let moduleWidth = String(bound.moduleWidth || '100%').trim() || '100%';
    if (parentId !== '0') widthType = 2;
    if (widthType === 1) moduleWidth = '100%';

    let beforeReadId;
    if (moduleId) {
      const listRes = await http.executeRead({
        op: 'infoApp.web.getModules',
        ...target,
        params: { shId: target.shId, siteId, parentId },
      });
      const rows = Array.isArray(listRes.data) ? listRes.data : [];
      const existing = rows.find(r => String(r?.id) === moduleId);
      if (!existing) {
        throw Object.assign(new Error(`在站点 ${siteId}（parentId=${parentId}）未找到模块 id=${moduleId}。`), { code: 'SCOPE_MISMATCH' });
      }
      beforeReadId = listRes.readReceiptId;
    }

    // C8: creating a new module (+ uploading its fullInput text) requires human confirmation BEFORE touching COS or addModule.
    let writeApproval = bound.requestApproval;
    if (!moduleId) {
      if (typeof bound.requestApproval !== 'function') {
        return {
          ok: false,
          approvalRequired: true,
          message: '新增官网自定义模块（showType=100）并上传正文模板需要技术支持确认。',
          previewUrls,
        };
      }
      const decision = await bound.requestApproval({
        reason: [
          `新增官网自定义模块（showType=100，${widthType === 1 ? '整屏铺开' : `宽度 ${moduleWidth}`}）`,
          `目标协会: ${identity.chamberName || identity.shId} (shId=${identity.shId}, siteId=${siteId}, parentId=${parentId})`,
          `数据源数量: ${xhyDataSources.length}${xhyDataSources.length ? ` (${xhyDataSources.map(d => d.key).join(', ')})` : ''}`,
          bound.reason ? `业务说明: ${bound.reason}` : '',
        ].filter(Boolean).join('\n'),
        signal: bound.signal,
      });
      if (!isHostApproved(decision)) {
        return { ok: false, cancelled: true, message: '技术支持已取消新增自定义模块，未上传正文也未写入后台。', previewUrls };
      }
      writeApproval = async () => 'allowed-once';
    }

    let htmlUrl = rawHtml;
    if (!alreadyUrl) {
      const adminCtx = await http.resolveConfirmedContext({ service: 'admin', ...target }, chooseAssociation);
      htmlUrl = await uploadFullInputHtml(adminCtx, rawHtml);
    }

    const settings = { widthType, moduleWidth, html: htmlUrl, xhyDataSources };
    const writeParams = moduleId
      ? { shId: target.shId, siteId, id: moduleId, parentId, showType: 100, settings }
      : { shId: target.shId, siteId, parentId, showType: 100, settings };

    const writeRes = await http.executeWrite({
      op: moduleId ? 'infoApp.web.updateModule' : 'infoApp.web.addModule',
      ...target,
      params: writeParams,
      ...(beforeReadId ? { beforeReadId } : {}),
      idempotencyKey: bound.idempotencyKey,
      reason: bound.reason || `${moduleId ? '更新' : '新增'}站点 ${siteId} 官网自定义模块（showType=100）`,
      requestApproval: writeApproval,
      signal: bound.signal,
    });
    if (!writeRes.ok) return { ...writeRes, htmlUrl, previewUrls };

    const afterRes = await http.executeRead({
      op: 'infoApp.web.getModules',
      ...target,
      params: { shId: target.shId, siteId, parentId },
    });
    const afterRows = Array.isArray(afterRes.data) ? afterRes.data : [];
    const matched = moduleId
      ? afterRows.find(r => String(r?.id) === moduleId)
      : afterRows.find(r => Number(r?.showType) === 100 && r?.settings?.html === htmlUrl);

    return {
      ok: true,
      action: moduleId ? 'update' : 'create',
      identity,
      siteId,
      parentId,
      moduleId: matched ? String(matched.id) : moduleId,
      showType: 100,
      htmlUrl,
      settings,
      verified: Boolean(matched && Number(matched.showType) === 100 && matched.settings?.html === htmlUrl),
      writeId: writeRes.writeId,
      snapshotId: writeRes.snapshotId,
      previewUrls,
    };
  }

  return { inspect, publicUpdate, customModuleSave, preview };
}
