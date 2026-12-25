import { sitePreviewWrite } from './verify-target.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { composeArtwork } from './site-artwork.mjs';
import { createDraftReviews } from './site-draft.mjs';
import { withDefaultAssociation } from './workbench-sessions.mjs';
import {
  buildDesignProjection,
  classifyPageAudit,
  collectNavCategorySns,
  collectQueryableDescendants,
  computeLeafMetrics,
  evaluatePageAuditInBrowser,
  extractArticleListSns,
  readSafeHtmlFile,
  runWithConcurrency,
  validateArticleLinks,
  validateScopedCss,
} from './site-helpers.mjs';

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
    logoHeight: 'number',
    logoAlign: 'number',
    logoOffsetX: 'number',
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
    logoHeight: null,
    logoAlign: null,
    logoOffsetX: null,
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
    botType: 5,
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
  footer: '按官网风格单独设计自定义页脚（默认 botType=5），保留公开联系方式和二维码。整页传 publicSettings.foot.patch.htmlFile 或 html，单改用 section="foot" 和 patch，未初始化时在 patch 同级加 initialize:true。用 <!--xhy-support--> 放置“本站由协会易提供技术支持”（https://www.xiehuiyi.com/），未写自动补。版权和备案由系统显示。仅换模块保留页脚用 keepFooter:true。',
  entryModes: {
    freeDesignDefault: '未指定参考对象时，依据目标协会定位、受众任务、真实栏目与可用素材自主设计，不主动搜索其他协会官网或查询其他协会后台。',
    referenceDesign: '用户明确指定参考网站/截图/设计稿时，先区分忠实复刻（保留布局与真实多图轮播等交互）与仅参考风格；文章搬运来源不自动成为设计参考。',
    adjustExisting: '调整现有站点时基于当前盘点快照做最小差异改动，保留未涉及配置与模块；存量旧站的 showType=19 富文本做小改时原地修改即可，不强制迁移。',
  },
  stagedBuildFlow: [
    '1. 调用 workflow.site.inspect(view="design")，按协会行业、正式素材和栏目样本设计首页，自绘主视觉和配套图标。优先用 htmlFile 写模块草稿。',
    '2. 用 workflow.site.local_preview 传 siteId 和整页的 publicSettings、navigation、modules，或单模块 html/htmlFile，或公共 section。查看返回的桌面和窄屏图，逐轮修正构图、图文比例、溢出和体检问题，每次改稿必须重新预览。只看效果时交付本地文件并停止。',
    '3. 看图通过才调用返回的 applyWorkflow（整页为 workflow.site.compose_apply），传原协会、siteId、最新 localPreviewId 和 visualReview 看图结论。无法看图则停在草稿。首次接管 null 配置须 initialize:true，导航需先初始化页头。',
    '4. 旧模块清理与回滚保障：compose_apply 的 replace_all 模式会在新模块回查就绪后按先子后父自动清理旧模块，并保留整页改前基线快照支持 workflow.snapshot.restore 整页还原。',
    '5. 自动截图与 DOM/网络体检并交付：调用 workflow.site.preview 自动截取首页与内页（桌面/窄屏及页尾）预览图并产出 P0/P1 体检单，先实际看图并修掉 P0/P1 问题复拍确认后，再交付预览链接与改动清单。',
  ],
  moduleSelection: {
    preferCustom100: '文字列表类（含日期块公告、纯文字新闻和多栏目文字列表）统一用自定义模块 showType=100，通过 xhyDataSources 绑定文章栏目。原生 2/3 仅供识别和维护存量模块。品牌主视觉区、定制通栏 Banner、定制信息卡片及需复杂定制排版/无 JS Tab 的动态列表（配 xhyDataSources，如 /pcWeb/infoApp/article/list?categorySns=...、/pcWeb/activity/list、/pcWeb/chamber/branchList）使用 showType=100（替代存量 showType=19）；避免所有区块一刀切堆砌 showType=100。',
    keepNativeWhenNeeded: '除文字列表类外，原生能力可满足时优先混排原生模块，已实测 showType 及核心 settings：0=容器；1=首页轮播(配 homeSlide slideType=1)；2=日期块文章列表(左日期块右标题，title/categorySn/moduleWidth/moduleHeight必填/hasMore/moreTag/fontSize)；3=文字列表(title/categorySn支持逗号多栏目/articleGroupStyle 1单栏2多栏/moduleWidth/moduleHeight必填/fontSize/hasMore/moreTag/showTime/showBranchTags)；4=图文列表(左图右文含摘要与栏目角标，title/categorySn/moduleWidth/moduleHeight必填否则零高度/hasMore/moreTag/showTime/fontSize/articleGroupStyle)；5=图文轮播列表(四列横排图文轮播，title/categorySn/moduleWidth/hasMore/moreTag)；8=会刊(title/showTitle/journalStyle/branchShowType/hasMore/moreTag/moduleWidth)；9=广告图(title/adBanner/adLink/adModuleHeight/moduleWidth)；10=风采轮播(title/selectType/categorySn可关联文章栏目/articleIds/videoIds/showColumnsNum/moduleWidth)；11=快捷入口(title/iconType/linkList[{iconType,logo,text,url,iconClass}]/moduleWidth)；19=存量富文本(customerContent/moduleWidth)。其余未覆盖原生模块须以站点 existingModules 或后台实测为准，禁止臆造。local_preview 与 compose_apply 均支持在 modules[] 中按 showType + settings 混排原生模块与 showType=100（容器可配 slotKey 并在子模块用 parentSlotKey 关联）。自定义页尾（foot.botType=5）走公共页尾配置，不属于首页模块。',
    custom100Syntax: '支持 {{ 表达式 }}、x-for="(item, idx) in dataSources.<key>"（运行时 dataSources.<key> 已解包为数组，勿再写 .list）、x-if="条件"、辅助函数 xhy$formatTime(时间)（默认 {y}-{m}-{d}，勿传 YYYY-MM-DD）/ xhy$thumb(图片, 宽度) 及 <style>；栏目与详情链接须用完整三级路径 /article/{L1}_{L2}_{L3}_{articleId}.html?siteId=<siteId>（可直接复用 design 盘点 categoryTree 中的 listUrl，详情页将末尾 _0.html 改为 _{{ item.id }}.html）；多栏目紧凑切换可用纯 CSS radio + :checked 实现无 JS Tab；严禁 <script>、on* 事件属性、javascript: 链接、未闭合注释或未配平 {{ }}。容器内子模块(parentId!=0)强制 widthType=2。',
  },
  visualDesign: {
    logo: 'logoHeight 24–140px',
    artwork: '主动提炼一个行业图形母题，用 SVG 路径、分层色面、渐变和留白绘制原创主视觉及同风格服务图标。正式 Logo、人物与活动照片用原素材。标题和按钮用 HTML，装饰图 aria-hidden="true"，主体图加 title，设置 viewBox，窄屏重新构图。用模块根类控制颜色和轻动效，照顾减少动态效果偏好。',
    artworkInput: '可直接写内联 SVG，或在模块 html/htmlFile 放 <!--xhy-art:hero-->，同一模块传 artwork:{hero:{svgFile:"绝对路径.svg"}} 或 artwork:{hero:"<svg viewBox=…>…</svg>"}。自动隔离渐变和裁剪 ID。列表用 x-for="item in dataSources.news" 和 {{ item.title }}。外部数据源只传 previewData:{news:[…]} 展示样本。',
    antiClutter: '去廉价噪音、留功能质感：避免无意义的英文小眉标、假 LIVE 徽章、01/02 装饰编号、卡片套卡片与按钮墙；但允许克制的功能性分类标签、低饱和几何/行业 SVG 细线底纹与高对比强调条，用留白、1px 分割线和微质感拉开信息层次。',
    typography: '字号与层级张力：首屏以下正文收敛在 3 个以内清晰阶梯（区块标题/正文/辅助），同时鼓励主视觉/区块主标题与正文拉开鲜明字号与字重反差（如权威机构可用衬线展示标题配无衬线正文）；首屏不放小于 13px 的小字；日期、序号与统计数字用 font-variant-numeric: tabular-nums 对齐，优先稳定中文字体栈。',
    colorAndBrand: '主题克制与品牌辨识：从目标协会行业气质与正式 Logo/素材提取配色，避免千篇一律默认蓝白或米白砖红套路；全站统一主底色、次级底色、高对比主文/次文与 1 个主强调色（必要时配 1 个低占比暖/冷点缀色）。保留协会官方名称、党建/公告/入会/备案等合规刚性信息，不用生成图替代正式 Logo 或真实照片。',
    openingAndRhythm: '按协会气质定构图与节奏：区分三类正向范式——①权威门户型（首屏焦点要闻/公告直出 + 纯 CSS Tab 紧凑切换多栏目，避免无限平铺拉长）、②产业服务型（核心资质/标准/培训入口直达 + 实景/装备精选陈列）、③品牌展示型（widthType=1 整屏通栏大构图 + 行业价值主张）；避免固定 50/50 左文右图配底部 4 列数据条套路，不硬压平台公共页头，首屏以下用全宽色带、非对称图文与聚焦阅读区交替推进。',
    motionAndImagery: '动效与图片：动效走纯 CSS/SVG，过渡写明具体属性（transform/opacity/clip-path，禁 transition: all），140ms-240ms 顺滑缓出并尊重 @media (prefers-reduced-motion: reduce)，不做无意义晃动循环；图片宽高比匹配容器（人像优先 1:1 或 3:4 防拉伸，统一 object-fit: cover），文字压图区保证渐变遮罩与对比度，绝不编造外链图。',
  },
  visualChecklist: [
    '首屏与整页节奏：桌面首屏打开即见重点，按协会气质匹配构图并用纯 CSS Tab 或非对称布局控制纵向紧凑度，未退化成重复三列白卡片。',
    '字体与配色：展示标题与正文有清晰反差，正文不超过 3 个字号层级，日期/数字对齐（tabular-nums），无小于 13px 首屏小字，文字与背景反差清晰。',
    '去噪与链接有效：无廉价装饰噪音与重复页头/页尾；全部“更多”及文章详情链接均为完整三级路径且未指向空白/下线栏目。',
    '多端核验：已实际查看桌面首屏、桌面整页与页尾、390px 窄屏及内页截图，确认无断图、无人像拉伸、无水平溢出、无遮挡错位。',
  ],
  apiRules: {
    modules: '文字列表类（含日期块公告、纯文字新闻和多栏目文字列表）统一用自定义模块 showType=100，通过 xhyDataSources 绑定文章栏目。原生 2/3 仅供识别和维护存量模块。已实测 showType: 0(容器)、1(首页轮播，配 homeSlide slideType=1)、2(日期块文章列表: categorySn/moduleHeight必填)、3(文字列表: categorySn/articleGroupStyle/moduleHeight必填/fontSize/hasMore/moreTag/showTime/showBranchTags)、4(图文列表: categorySn/moduleHeight必填/hasMore/moreTag/showTime/fontSize)、5(图文轮播列表: categorySn/hasMore/moreTag)、8(会刊: journalStyle/branchShowType/showTitle/hasMore/moreTag)、9(广告图: adBanner/adLink/adModuleHeight)、10(风采轮播: selectType/categorySn/articleIds/videoIds/showColumnsNum)、11(快捷入口: iconType/linkList)、19(存量富文本: customerContent)、100(自定义动态模块，默认替代19)；其余未覆盖原生模块以实测为准。整页混排、调整模块排序（moduleOrder）与切换模块上下线（moduleStatusChanges）统一先经 workflow.site.local_preview 本地预览看图，再通过 workflow.site.compose_apply 写入；单改 showType=100 用 workflow.site.custom_module_save；禁止直接 xhy_write 底层 infoApp.web.* 写接口。',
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
const CUSTOM_BAD_DATE_FMT_RE = /xhy\$formatTime\s*\([^)]*['"`][^'"`]*(?:YYYY|MM|DD)[^'"`]*['"`]/;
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
    if (CUSTOM_BAD_DATE_FMT_RE.test(expr)) return `${label}中的 xhy$formatTime 占位符应为 {y}-{m}-{d}（默认可省略第二参数），请勿使用 YYYY-MM-DD。`;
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
      throw new Error(`${label} 内部接口地址必须以 / 开头（如 /pcWeb/infoApp/article/list?categorySns=11）。`);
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

// C11: the console saves automatic logo settings as null.
const logoFields = ['logoHeight', 'logoAlign', 'logoOffsetX'];

function isValidPublicField(section, key, value) {
  if (section === 'head' && logoFields.includes(key) && value === null) return true;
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

export function buildPublicUpdatePayload(section, current, patch, target, { initialize = false, footerHtml } = {}) {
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
      const err = new Error(`当前站点 ${PUBLIC_OP_MAP[section].label} 为 null（尚未初始化）。如需初始化，请显式传 initialize: true（初始化后无法自动恢复为 null）。`);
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
  if (section === 'head') {
    for (const [key, min, max] of [['logoHeight', 24, 140], ['logoAlign', 0, 2], ['logoOffsetX', -120, 120]]) {
      const value = normalized[key];
      if (value != null && (!Number.isFinite(value) || value < min || value > max || (key === 'logoAlign' && !Number.isInteger(value)))) {
        throw new Error(`head.${key} 须在 ${min} 至 ${max} 之间，或传 null 跟随默认。`);
      }
    }
    if (!merged.logoAlign && normalized.logoOffsetX) throw new Error('水平微调 Logo 前请设置 logoAlign 为 1 或 2。');
    if (!merged.logoAlign) merged.logoOffsetX = null;
    for (const key of logoFields) {
      if (merged[key] === 0) merged[key] = null;
      if (Object.hasOwn(normalized, key)) normalized[key] = merged[key];
    }
  }
  if (section === 'foot' && merged.botType === 5 && !footerHtml && !isCustomHtmlUrl(merged.customerContent, target.shId)) {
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
    if ((!Object.hasOwn(base, key) || base[key] === null || base[key] === undefined) && !Object.hasOwn(normalized, key)) {
      const fallback = section === 'foot' && key === 'botType' ? 1 : PUBLIC_DEFAULTS[section]?.[key];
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

export function createSiteWorkflows({ http, ledger, credRoot, launchBrowser, fetcher = fetch, COS: injectedCOS }) {
  const reviews = createDraftReviews({ http, fetcher, isCustomHtmlUrl, stateDir: ledger.stateDir, launch: () => launchHeadlessBrowser(launchBrowser) });
  let uploadSeq = 0;

  async function uploadFullInputHtml(ctx, htmlText) {
    const bytes = Buffer.from(String(htmlText), 'utf8');
    // C5: keep filename strictly numeric for compatibility while guaranteeing uniqueness across concurrent uploads.
    const fileName = `fullInput-${Date.now()}${String(++uploadSeq).padStart(4, '0')}.txt`;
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
  // C4, C10, C18: bind the exact footer markup to the review before uploading it.
  async function prepareFooter(patch, target) {
    const { html, htmlFile, customerContent, ...fields } = patch;
    if (fields.botType !== undefined && fields.botType !== 5) throw new Error('自定义页脚请使用 botType=5。');
    if ([html, htmlFile, customerContent].filter(v => v !== undefined).length !== 1) {
      throw new Error('请根据全站风格单独设计页脚，传 publicSettings.foot.patch.html 或 htmlFile，已有自定义稿可传 customerContent 地址。');
    }
    let source = html;
    if (htmlFile !== undefined) source = readSafeHtmlFile(htmlFile, { credRoot });
    if (customerContent !== undefined) {
      if (!isCustomHtmlUrl(customerContent, target.shId)) throw new Error('自定义页脚须使用当前协会的 fullInput .txt 资源地址。');
      const response = await fetcher(customerContent, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('读取当前协会自定义页脚失败。');
      source = await response.text();
    }
    if (typeof source !== 'string' || !source.trim() || /^https?:\/\/\S+$/i.test(source.trim())) {
      throw new Error('请提供自定义页脚的 HTML 正文。');
    }
    const credit = '本站由<a href="https://www.xiehuiyi.com/" target="_blank" rel="noopener noreferrer">协会易</a>提供技术支持';
    const footerHtml = source.includes('<!--xhy-support-->')
      ? source.replaceAll('<!--xhy-support-->', credit)
      : source.includes('提供技术支持') ? source : source + '<div style="padding:12px;text-align:center;font-size:14px">' + credit + '</div>';
    const template = validateCustomModuleTemplate(footerHtml);
    if (!template.ok) throw new Error(template.message);
    const scope = validateScopedCss(footerHtml);
    if (!scope.ok) throw new Error(scope.issues.join('；'));
    return {
      footerHtml,
      patch: { ...fields, botType: 5, showTechnicalSupport: '0', customerContent: source === footerHtml && customerContent ? customerContent : '' },
    };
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

  async function loadAllSiteModules(target, siteId) {
    const modules = [];
    const seenModules = new Set();
    let complete = true;
    async function walk(parentId, depth) {
      if (depth > 8 || modules.length >= 300) {
        complete = false;
        return;
      }
      const res = await http.executeRead({
        op: 'infoApp.web.getModules',
        ...target,
        params: { shId: target.shId, siteId: String(siteId), parentId: String(parentId) },
      });
      const rows = Array.isArray(res.data) ? res.data : [];
      for (const row of rows) {
        const modId = String(row.id ?? '');
        if (!modId || seenModules.has(modId)) continue;
        if (modules.length >= 300) {
          complete = false;
          break;
        }
        seenModules.add(modId);
        const showType = Number(row.showType);
        modules.push({ ...row, id: modId, parentId: String(parentId), showType });
        if (showType === 0) await walk(modId, depth + 1);
      }
    }
    await walk('0', 0);
    return { modules, complete };
  }

  async function loadAllCategories(target) {
    const categories = [];
    const seenCategories = new Set();
    let complete = true;
    async function walkCategories(rows, parentSn, ancestors, depth) {
      if (depth > 8) {
        complete = false;
        return;
      }
      const batch = [];
      for (const row of rows) {
        const sn = String(row?.categorySn ?? '');
        if (!sn || seenCategories.has(sn)) continue;
        if (categories.length + batch.length >= 300) {
          complete = false;
          break;
        }
        seenCategories.add(sn);
        const fullPath = [...ancestors, String(row.categoryName || '')];
        const node = { ...row, id: String(row.id ?? ''), categorySn: sn, parentSn: String(parentSn), path: fullPath };
        categories.push(node);
        batch.push({ sn, fullPath });
      }
      if (!batch.length || depth === 8) {
        if (batch.length && depth === 8) complete = false;
        return;
      }
      const childLists = await runWithConcurrency(batch, 6, async item => {
        const childRes = await http.executeRead({
          op: 'infoApp.category.parent_list',
          ...target,
          params: { shId: target.shId, parentSn: item.sn },
        });
        const childList = Array.isArray(childRes.data)
          ? childRes.data
          : (Array.isArray(childRes.data?.list) ? childRes.data.list : []);
        if (!Array.isArray(childRes.data) && Number.isFinite(Number(childRes.data?.count)) && Number(childRes.data.count) > childList.length) {
          complete = false;
        }
        return childList;
      });
      for (let i = 0; i < batch.length; i++) {
        if (childLists[i].length) {
          await walkCategories(childLists[i], batch[i].sn, batch[i].fullPath, depth + 1);
        }
      }
    }
    const rootCatRes = await http.executeRead({
      op: 'infoApp.category.articleCategories',
      ...target,
      params: { shId: target.shId },
    });
    const rootRows = Array.isArray(rootCatRes.data) ? rootCatRes.data : [];
    await walkCategories(rootRows, '0', [], 0);
    return { categories, complete };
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
    const modRes = await loadAllSiteModules(target, siteId);
    const modules = modRes.modules;
    coverage.modules = modRes.complete;

    let categories = [];
    if (bound.view === 'design' || bound.includeCategories !== false) {
      const catRes = await loadAllCategories(target);
      categories = catRes.categories;
      coverage.categories = catRes.complete;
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

    const navigation = Array.isArray(navRes.data) ? navRes.data : [];
    const readReceipts = {
      global: globalRes.readReceiptId,
      head: headRes.readReceiptId,
      foot: footRes.readReceiptId,
      navigation: navRes.readReceiptId,
    };

    // C1: design view emits a compact (<10KB) design-oriented projection with leaf visual metrics while keeping aesthetic guardrails.
    if (bound.view === 'design') {
      const parentSet = new Set(categories.map(c => String(c.parentSn ?? '0')));
      const navSet = collectNavCategorySns(navigation);
      const explicitSns = Array.isArray(bound.sampleCategories) ? bound.sampleCategories.map(String) : [];
      const explicitSet = new Set(explicitSns);
      const rawMaxSampled = bound.maxSampledCategories === undefined ? 20 : Number(bound.maxSampledCategories);
      const maxSampled = Math.max(0, Math.min(40, Number.isFinite(rawMaxSampled) ? Math.trunc(rawMaxSampled) : 20));
      const rawSampleSize = bound.sampleSize === undefined ? 8 : Number(bound.sampleSize);
      const sampleSize = Math.max(4, Math.min(12, Number.isFinite(rawSampleSize) ? Math.trunc(rawSampleSize) : 8));

      const queryableLeaves = categories.filter(c => {
        if (c.online === 0) return false;
        const isListNum = c.isList !== undefined && c.isList !== null ? Number(c.isList) : null;
        if (isListNum === 2 || isListNum === 0) return false;
        return isListNum === 1 || !parentSet.has(c.categorySn);
      });

      const prioritized = [
        ...queryableLeaves.filter(c => explicitSet.has(c.categorySn)),
        ...queryableLeaves.filter(c => !explicitSet.has(c.categorySn) && navSet.has(c.categorySn)),
        ...queryableLeaves.filter(c => !explicitSet.has(c.categorySn) && !navSet.has(c.categorySn)),
      ].slice(0, maxSampled);

      const sampledStats = new Map();
      await runWithConcurrency(prioritized, 8, async cat => {
        try {
          const artRes = await http.executeRead({
            op: 'infoApp.article.list',
            ...target,
            params: { shId: target.shId, categorySn: cat.categorySn, page: 1, size: sampleSize, publishStatus: 1 },
          });
          const list = Array.isArray(artRes.data?.list) ? artRes.data.list : [];
          const total = Number(artRes.data?.count ?? list.length);
          sampledStats.set(cat.categorySn, computeLeafMetrics(list, total));
        } catch {
          sampledStats.set(cat.categorySn, { articleCount: 0, layoutHint: 'empty' });
        }
      });

      coverage.content = 'design-sampled';
      coverage.sampledLeaves = sampledStats.size;
      coverage.totalQueryableLeaves = queryableLeaves.length;

      const designGuide = bound.includeGuide !== false
        ? {
          stagedBuildFlow: [
            '按栏目样本和协会气质规划原生与自定义模块混排（自定义写 htmlFile/SVG，原生传 showType+settings），提交 workflow.site.local_preview。',
            '看桌面和窄屏图，修正后重拍。写入用返回的 applyWorkflow，传原协会、siteId、最新 localPreviewId 和 visualReview。',
            '回查后运行 workflow.site.preview，复核首页、原生交互、内页和链接，修好再交付。',
          ],
          moduleSelection: {
            nativeFirst: '文字列表（含日期块）用自定义100+xhyDataSources。原生优先：容器(0)/轮播(1)/图文(4)/图文轮播(5)/会刊(8)/广告图(9)/风采轮播(10)/快捷入口(11)。',
            showTypes: '存量：2日期块/3文字/19富文本。2/3/4须传moduleHeight；容器配slotKey/parentSlotKey。',
          },
          footer: SITE_BUILD_GUIDE.footer,
          visualDesign: {
            ...SITE_BUILD_GUIDE.visualDesign,
            typography: '标题与正文拉开字号和字重，首屏文字≥13px，正文最多三级。日期和数字用 tabular-nums 对齐。',
            colorAndBrand: '根据协会正式 Logo 和素材提取主色，统一底色、文字和强调色。保留正式名称、党建、公告、入会和备案等信息。',
            antiClutter: '避免装饰编号、假 LIVE、无意义英文、卡片嵌套与按钮墙。用留白、细线和低饱和行业纹样分层。',
            motionAndImagery: '图片适配容器比例，人像勿拉伸，叠字加遮罩。CSS/SVG 动效明确过渡属性，140–240ms 缓出，尊重减少动态效果偏好。',
            openingAndRhythm: '门户突出焦点要闻和公告；产业服务突出资质、标准、培训入口；品牌展示用通栏大构图。按栏目有图率选版式，避免重复平铺。',
          },
          visualChecklist: ['首屏重点突出，避免重复白卡。', '标题层次清晰，文字对比充足。', '检查更多和详情链接的三级路径、栏目及页脚署名。', '查看桌面和390px首页、内页和页脚，无断图、变形、遮挡或溢出。'],
        }
        : undefined;

      return buildDesignProjection({
        identity,
        site,
        previewUrls: buildPreviewUrls(site, siteId),
        globalSetting: globalRes.data ?? null,
        headSetting: headRes.data ?? null,
        footSetting: footRes.data ?? null,
        navigation,
        readReceipts,
        modules,
        categories,
        slides,
        sampledStats,
        coverage,
        guide: designGuide,
      });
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
        navigation,
      },
      readReceipts,
      modules,
      categories,
      slides,
      content,
      coverage,
      ...(bound.includeGuide !== false ? { guide: SITE_BUILD_GUIDE } : {}),
    };
  }

  async function writePublic({ bound, identity, target, siteId, siteParams, previewUrls, currentReceipts, plannedPublic, desiredNavTree }) {
    const section = bound.section;
    const spec = PUBLIC_OP_MAP[section];
    if (section === 'navigation') {
      const desiredTree = desiredNavTree;
      const writeRes = await http.executeWrite({
        [sitePreviewWrite]: true,
        op: spec.writeOp,
        ...target,
        params: { shId: target.shId, siteId, navBars: JSON.stringify(wireNavTree(desiredTree)) },
        beforeReadId: currentReceipts.navigation,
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

    const built = plannedPublic.get(section);
    const writeRes = await http.executeWrite({
      [sitePreviewWrite]: true,
      op: spec.writeOp,
      ...target,
      params: built.params,
      ...(built.initializedFromNull ? {} : { beforeReadId: currentReceipts[section] }),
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
      if (currentAfter && section === 'head' && logoFields.includes(k) && expectedVal === null && (currentAfter[k] == null || currentAfter[k] === 0)) continue;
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
    const foot = await http.executeRead({ op: PUBLIC_OP_MAP.foot.readOp, ...target, params: { shId: target.shId, siteId } });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const screenshotDir = path.join(ledger.stateDir, 'site-previews', `${target.shId}-${siteId}-${stamp}`);
    fs.mkdirSync(screenshotDir, { recursive: true });

    const screenshots = [];
    const checks = [];
    const p0Issues = [];
    const p1Issues = [];
    const issues = [];
    const browser = await launchHeadlessBrowser(launchBrowser);

    try {
      async function captureSinglePage(pageSpec, width, discoverLinks) {
        const context = await browser.newContext({ viewport: { width, height: 900 } });
        const page = await context.newPage();
        const consoleErrors = [];
        const failedRequests = [];
        const apiFailures = [];
        const pendingApiChecks = [];
        page.on?.('console', msg => {
          if (msg.type?.() === 'error' && consoleErrors.length < 10) consoleErrors.push(String(msg.text?.() || ''));
        });
        page.on?.('requestfailed', req => {
          if (failedRequests.length < 10) failedRequests.push(`${req.url?.() || ''} (${req.failure?.()?.errorText || 'failed'})`);
        });
        page.on?.('response', res => {
          const url = String(res?.url?.() || '');
          if (!/\/pcWeb\//i.test(url) || apiFailures.length >= 15) return;
          const status = Number(res?.status?.() ?? 200);
          if (status >= 400) {
            apiFailures.push({ url: url.slice(0, 160), status, level: 'P0' });
            return;
          }
          if (typeof res?.json === 'function') {
            pendingApiChecks.push((async () => {
              try {
                const body = await res.json();
                if (body && typeof body === 'object') {
                  if (Object.hasOwn(body, 'errno') && Number(body.errno) !== 0) {
                    apiFailures.push({ url: url.slice(0, 160), status, errno: body.errno, errmsg: String(body.errmsg || '').slice(0, 80), level: 'P0' });
                  } else if (/\/pcWeb\/(?:(?:infoApp\/)?article\/list|activity\/list|chamber\/branchList)\b/i.test(url)) {
                    const list = Array.isArray(body?.data?.list) ? body.data.list : (Array.isArray(body?.data) ? body.data : null);
                    if (Array.isArray(list) && list.length === 0) {
                      apiFailures.push({ url: url.slice(0, 160), status, emptyList: true, level: 'P0' });
                    }
                  }
                }
              } catch {}
            })());
          }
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
        if (pendingApiChecks.length) await Promise.allSettled(pendingApiChecks);

        let dom = {
          title: '',
          textLength: 0,
          scrollWidth: width,
          clientWidth: width,
          scrollHeight: 900,
          brokenImages: [],
          distortedImages: [],
          overflowElements: [],
          navWrap: { itemCount: 0, wrapped: false, topSpreadPx: 0 },
          moduleAnomalies: [],
          smallTextCount: 0,
          smallTextSamples: [],
          headerCount: 0,
          footerCount: 0,
          links: [],
        };
        try {
          dom = await page.evaluate(evaluatePageAuditInBrowser);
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

        const audit = classifyPageAudit({
          pageSpec,
          requireCredit: foot.data?.botType === 5,
          width,
          httpStatus,
          loadError,
          dom,
          consoleErrors,
          failedRequests,
          apiFailures,
        });
        p0Issues.push(...audit.taggedP0);
        p1Issues.push(...audit.taggedP1);
        issues.push(...audit.taggedP0, ...audit.taggedP1);

        checks.push({
          pageKey: pageSpec.key,
          kind: pageSpec.kind,
          url: pageSpec.url,
          finalUrl: page.url?.() || pageSpec.url,
          width,
          httpStatus,
          title: dom.title,
          textLength: dom.textLength,
          horizontalOverflowPx: audit.overflowPx,
          ...(dom.overflowElements?.length ? { overflowElements: dom.overflowElements } : {}),
          brokenImages: dom.brokenImages || [],
          ...(dom.distortedImages?.length ? { distortedImages: dom.distortedImages } : {}),
          ...(dom.navWrap?.itemCount ? { navWrap: dom.navWrap } : {}),
          ...(dom.moduleAnomalies?.length ? { moduleAnomalies: dom.moduleAnomalies } : {}),
          ...(dom.smallTextCount ? { smallTextCount: dom.smallTextCount, smallTextSamples: dom.smallTextSamples } : {}),
          ...(apiFailures.length ? { apiFailures } : {}),
          headerCount: dom.headerCount,
          footerCount: dom.footerCount,
          consoleErrors,
          failedRequests,
          findings: audit.findings,
          issues: audit.pageIssues,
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
            if (!categoryLink && /\/(?:category|list|column|news)\b|categorySn=|\/article\/\d+_\d+_\d+_0\.html/i.test(safeUrl)) {
              categoryLink = { key: 'category', kind: 'category', url: safeUrl };
            } else if (!articleLink && /\/article\/\d+_\d+_\d+_[1-9]\d*\.html|\/article\//i.test(safeUrl) && !/\/article\/\d+_\d+_\d+_0\.html/i.test(safeUrl)) {
              articleLink = { key: 'article', kind: 'article', url: safeUrl };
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
      auditSummary: {
        p0Count: p0Issues.length,
        p1Count: p1Issues.length,
        p0: p0Issues,
        p1: p1Issues,
      },
      checks,
      issues,
      nextStep: '请读取 screenshots 中的桌面首屏(top)、整页(full)、页尾(footer)与 390px 窄屏的首页及内页截图亲自看图把关，结合 auditSummary 中的 P0/P1 体检项修掉明显问题并复拍确认后，再将 previewUrls 交付给技术支持。',
    };
  }

  async function writeModule({ bound, identity, target, siteId, previewUrls, preparedModules, chooseAssociation }) {
    const [{ id: moduleId, parentId, widthType, moduleWidth, htmlText: rawHtml, alreadyUrl, xhyDataSources }] = preparedModules;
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
      [sitePreviewWrite]: true,
      op: moduleId ? 'infoApp.web.updateModule' : 'infoApp.web.addModule',
      ...target,
      params: writeParams,
      ...(moduleId ? { snapshot: { op: 'infoApp.web.getModules', params: { shId: target.shId, siteId, parentId } } } : {}),
      idempotencyKey: bound.idempotencyKey,
      reason: bound.reason || `${moduleId ? '更新' : '新增'}站点 ${siteId} 官网自定义模块（showType=100）`,
      requestApproval: bound.requestApproval,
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

  function moduleDepthMap(modulesList) {
    const byId = new Map(modulesList.map(m => [String(m.id), m]));
    const depthOf = m => {
      let d = 0;
      let cur = m;
      const seen = new Set();
      while (cur && String(cur.parentId ?? '0') !== '0' && d < 12) {
        const pid = String(cur.parentId);
        if (seen.has(pid)) break;
        seen.add(pid);
        d++;
        cur = byId.get(pid);
      }
      return d;
    };
    return { byId, depthOf };
  }

  function sortModulesChildrenFirst(modulesList) {
    const { depthOf } = moduleDepthMap(modulesList);
    return [...modulesList].sort((a, b) => depthOf(b) - depthOf(a));
  }

  function sortModulesParentsFirst(modulesList) {
    const { depthOf } = moduleDepthMap(modulesList);
    return [...modulesList].sort((a, b) => depthOf(a) - depthOf(b));
  }

  // C1, C4, C5, C6: batch site composition with preflight validation, baseline snapshot, concurrent COS upload, and ordered sync.
  async function changeSite(action, params = {}, chooseAssociation, defaultAssociation) {
    const request = withDefaultAssociation(params, defaultAssociation, 'admin');
    const siteId = requireNumericId(request.siteId, 'siteId');
    const { identity, target, sites } = await resolveSite(request, chooseAssociation);
    const site = findUniqueSite(sites, siteId);
    const previewOnly = action === 'local_preview';
    const revision = previewOnly ? reviews.begin(target, siteId, request.previousDraftId) : reviews.lookup(target, siteId, request.localPreviewId);
    const keys = ['section', 'navBars', 'initialize', 'patch', 'mode', 'modules', 'publicSettings', 'navigation',
      'sharedCss', 'allowClearAllModules', 'keepModuleIds', 'keepFooter', 'moduleOrder', 'moduleStatusChanges',
      'id', 'parentId', 'widthType', 'moduleWidth',
      'html', 'htmlFile', 'artwork', 'xhyDataSources', 'previewData'];
    const provided = Object.fromEntries(keys.filter(k => Object.hasOwn(request, k)).map(k => [k, request[k]]));
    const draft = Object.keys(provided).length ? structuredClone(provided) : revision?.draft;
    if (!draft) return { ok: false, stage: 'review', code: 'LOCAL_PREVIEW_REQUIRED', message: '请传入当前站点的草稿参数运行 workflow.site.local_preview，查看最新截图。' };
    const kind = previewOnly
      ? (draft.section ? 'public_update' : draft.html !== undefined || draft.htmlFile !== undefined ? 'custom_module_save' : 'compose_apply')
      : action;
    const bound = { ...request, ...draft };
    if (kind === 'public_update') {
      const { section, patch, initialize, navBars } = draft;
      if (!Object.hasOwn(PUBLIC_OP_MAP, section)) throw new Error('section 必须为 global、head、foot 或 navigation 之一。');
      bound.mode = 'upsert';
      bound.publicSettings = section === 'navigation' ? undefined : { [section]: { patch, initialize } };
      bound.navigation = section === 'navigation' ? navBars : undefined;
      bound.modules = undefined;
    } else if (kind === 'custom_module_save') {
      bound.mode = 'upsert';
      bound.modules = [draft];
      bound.publicSettings = bound.navigation = undefined;
    }
    const mode = bound.mode === undefined ? 'replace_all' : String(bound.mode);
    if (!['replace_all', 'upsert'].includes(mode)) {
      throw new Error('mode 必须为 replace_all 或 upsert。');
    }

    const rawPublic = bound.publicSettings;
    if (rawPublic !== undefined && (!rawPublic || typeof rawPublic !== 'object' || Array.isArray(rawPublic))) {
      throw new Error('publicSettings 必须为对象（支持 global、head、foot 分区）。');
    }
    const rawModules = bound.modules === undefined ? [] : bound.modules;
    if (!Array.isArray(rawModules)) {
      throw new Error('modules 必须为数组。');
    }
    const rawKeepIds = bound.keepModuleIds === undefined ? [] : bound.keepModuleIds;
    if (!Array.isArray(rawKeepIds)) {
      throw new Error('keepModuleIds 必须为模块 ID 数组。');
    }
    const rawModuleOrder = bound.moduleOrder === undefined ? [] : bound.moduleOrder;
    if (!Array.isArray(rawModuleOrder)) {
      throw new Error('moduleOrder 必须为数组（元素为 { id, sortOrder }）。');
    }
    const rawModuleStatus = bound.moduleStatusChanges === undefined ? [] : bound.moduleStatusChanges;
    if (!Array.isArray(rawModuleStatus)) {
      throw new Error('moduleStatusChanges 必须为数组（元素为 { id, online }）。');
    }
    const hasPublic = Boolean(rawPublic && Object.keys(rawPublic).length);
    const hasNav = bound.navigation !== undefined;
    const hasModuleOrder = rawModuleOrder.length > 0;
    const hasModuleStatus = rawModuleStatus.length > 0;
    if (!hasPublic && !hasNav && !rawModules.length && !hasModuleOrder && !hasModuleStatus && !(bound.modules !== undefined && bound.allowClearAllModules === true)) {
      throw new Error('compose_apply 至少需要提供 publicSettings、navigation、modules、moduleOrder 或 moduleStatusChanges 之一。');
    }

    const previewUrls = buildPreviewUrls(site, siteId);
    const siteParams = { shId: target.shId, siteId };

    const hasDataSources = rawModules.some(m => Array.isArray(m?.xhyDataSources) && m.xhyDataSources.length > 0);
    const hasArticleLinks = rawModules.some(m => m?.htmlFile || typeof m?.html === 'string' && /\/article\/\d+_\d+_\d+_/.test(m.html));
    const hasNativeCategoryRef = rawModules.some(m => m?.settings && (m.settings.categorySn !== undefined || m.settings.categorySns !== undefined));
    const [globalRes, headRes, footRes, navRes, modRes, catRes] = await Promise.all([
      http.executeRead({ op: 'infoApp.web.globalSetting', ...target, params: siteParams }),
      http.executeRead({ op: 'infoApp.web.headSetting', ...target, params: siteParams }),
      http.executeRead({ op: 'infoApp.web.footSetting', ...target, params: siteParams }),
      http.executeRead({ op: 'infoApp.web.navBars', ...target, params: siteParams }),
      loadAllSiteModules(target, siteId),
      (hasDataSources || hasArticleLinks || hasNativeCategoryRef || hasNav) ? loadAllCategories(target) : Promise.resolve({ categories: [], complete: true }),
    ]);

    const currentPublic = {
      global: globalRes.data ?? null,
      head: headRes.data ?? null,
      foot: footRes.data ?? null,
    };
    const currentReceipts = {
      global: globalRes.readReceiptId,
      head: headRes.readReceiptId,
      foot: footRes.readReceiptId,
      navigation: navRes.readReceiptId,
    };
    const currentNav = Array.isArray(navRes.data) ? navRes.data : [];
    const currentModules = modRes.modules;
    const currentModMap = new Map(currentModules.map(m => [String(m.id), m]));

    const catBySn = new Map(catRes.categories.map(c => [String(c.categorySn), c]));
    const childrenByParent = new Map();
    for (const c of catRes.categories) {
      const p = String(c.parentSn ?? '0');
      if (!childrenByParent.has(p)) childrenByParent.set(p, []);
      childrenByParent.get(p).push(c);
    }

    const preflightErrors = [];
    if (bound.modules !== undefined && rawModules.length === 0 && mode === 'replace_all' && currentModules.length > 0 && bound.allowClearAllModules !== true) {
      preflightErrors.push({
        field: 'modules',
        code: 'EMPTY_MODULES_REPLACE_BLOCKED',
        message: 'replace_all 模式下传入空 modules[] 会清空全部现有模块；如需清空请显式传 allowClearAllModules: true，仅更新公共配置/导航请省略 modules 或改用 mode="upsert"。',
      });
    }

    const keepModuleIdSet = new Set();
    for (const rawKeepId of rawKeepIds) {
      try {
        const kid = requireNumericId(rawKeepId, 'keepModuleIds');
        if (!currentModMap.has(kid)) {
          preflightErrors.push({ field: 'keepModuleIds', message: `keepModuleIds 中的模块 id=${kid} 在站点 ${siteId} 不存在。` });
        } else {
          keepModuleIdSet.add(kid);
        }
      } catch (err) {
        preflightErrors.push({ field: 'keepModuleIds', message: err.message });
      }
    }

    // C10: validate preview-gated moduleOrder (infoApp.web.move) and moduleStatusChanges (infoApp.web.updateModuleStatus).
    const plannedModuleOrder = [];
    for (const item of rawModuleOrder) {
      if (!item || typeof item !== 'object') {
        preflightErrors.push({ field: 'moduleOrder', message: 'moduleOrder 每项必须为 { id, sortOrder } 对象。' });
        continue;
      }
      try {
        const mid = requireNumericId(item.id, 'moduleOrder.id');
        const sortOrder = Number(item.sortOrder);
        if (!Number.isInteger(sortOrder) || sortOrder < 0) {
          preflightErrors.push({ field: 'moduleOrder', message: `moduleOrder[${mid}].sortOrder 必须为非负整数。` });
        } else if (!currentModMap.has(mid)) {
          preflightErrors.push({ field: 'moduleOrder', message: `moduleOrder 中的模块 id=${mid} 在站点 ${siteId} 不存在。` });
        } else {
          plannedModuleOrder.push({ id: mid, sortOrder });
        }
      } catch (err) {
        preflightErrors.push({ field: 'moduleOrder', message: err.message });
      }
    }
    if (plannedModuleOrder.length) {
      const siblingCounts = new Map();
      for (const m of currentModules) {
        const pid = String(m.parentId ?? '0');
        siblingCounts.set(pid, (siblingCounts.get(pid) || 0) + 1);
      }
      const checkedMoveParents = new Set();
      for (const ord of plannedModuleOrder) {
        const pid = String(currentModMap.get(ord.id)?.parentId ?? '0');
        if (checkedMoveParents.has(pid)) continue;
        checkedMoveParents.add(pid);
        if ((siblingCounts.get(pid) || 0) > 500) {
          preflightErrors.push({ field: 'moduleOrder', message: `父容器 parentId=${pid} 下模块数超过 500，后端不支持拖拽排序。` });
        }
      }
    }
    const plannedModuleStatusChanges = [];
    for (const item of rawModuleStatus) {
      if (!item || typeof item !== 'object') {
        preflightErrors.push({ field: 'moduleStatusChanges', message: 'moduleStatusChanges 每项必须为 { id, online } 对象。' });
        continue;
      }
      try {
        const mid = requireNumericId(item.id, 'moduleStatusChanges.id');
        const rawOnline = item.online;
        const desiredOnline = rawOnline === true || rawOnline === 1 || rawOnline === '1' ? 1
          : (rawOnline === false || rawOnline === 0 || rawOnline === '0' ? 0 : null);
        if (desiredOnline === null) {
          preflightErrors.push({ field: 'moduleStatusChanges', message: `moduleStatusChanges[${mid}].online 必须为 boolean 或 0/1。` });
        } else if (!currentModMap.has(mid)) {
          preflightErrors.push({ field: 'moduleStatusChanges', message: `moduleStatusChanges 中的模块 id=${mid} 在站点 ${siteId} 不存在。` });
        } else {
          plannedModuleStatusChanges.push({ id: mid, online: desiredOnline });
        }
      } catch (err) {
        preflightErrors.push({ field: 'moduleStatusChanges', message: err.message });
      }
    }

    const plannedPublic = new Map();
    const fullBuild = mode === 'replace_all' && rawModules.length > 0 && bound.keepFooter !== true;
    if (fullBuild && !rawPublic?.foot) {
      preflightErrors.push({ field: 'publicSettings.foot', code: 'FOOTER_DESIGN_REQUIRED', message: SITE_BUILD_GUIDE.footer });
    }
    if (bound.keepFooter === true && rawPublic?.foot) {
      preflightErrors.push({ field: 'keepFooter', message: '保留原页脚时请省略 publicSettings.foot，修改页脚时请去掉 keepFooter。' });
    }
    if (hasPublic) {
      for (const [section, rawSpec] of Object.entries(rawPublic)) {
        if (!['global', 'head', 'foot'].includes(section)) {
          preflightErrors.push({ field: `publicSettings.${section}`, message: `不支持的公共配置分区：${section}` });
          continue;
        }
        if (!rawSpec || typeof rawSpec !== 'object' || Array.isArray(rawSpec)) {
          preflightErrors.push({ field: `publicSettings.${section}`, message: `${section} 配置必须为对象` });
          continue;
        }
        const hasPatchKey = Object.hasOwn(rawSpec, 'patch');
        let patch = hasPatchKey ? rawSpec.patch : rawSpec;
        const initialize = hasPatchKey ? rawSpec.initialize === true : false;
        try {
          let footerHtml;
          if (section === 'foot' && patch) {
            const custom = patch.botType === 5 || patch.html !== undefined || patch.htmlFile !== undefined ||
              (patch.botType === undefined && (fullBuild || initialize || patch.customerContent !== undefined));
            if (custom) ({ patch, footerHtml } = await prepareFooter(patch, target));
            else if (patch.botType !== undefined) patch = { ...patch, showTechnicalSupport: '1' };
          }
          const built = buildPublicUpdatePayload(section, currentPublic[section], patch, { shId: target.shId, siteId }, { initialize, footerHtml });
          if (footerHtml) built.footerHtml = footerHtml;
          plannedPublic.set(section, built);
        } catch (err) {
          if (err.code === 'SECRET_PATH_BLOCKED') throw err;
          preflightErrors.push({ field: `publicSettings.${section}`, code: err.code || 'PUBLIC_PREFLIGHT_ERROR', message: err.message });
        }
      }
    }

    let desiredNavTree = null;
    if (hasNav) {
      const headReady = Boolean(currentPublic.head && typeof currentPublic.head === 'object') || plannedPublic.has('head');
      if (!headReady) {
        preflightErrors.push({
          field: 'navigation',
          code: 'HEAD_REQUIRED',
          message: '当前站点尚未初始化页头（headSetting 为 null），请同时在 publicSettings.head 中传 initialize: true 后再保存导航。',
        });
      }
      try {
        desiredNavTree = normalizeNavTree(bound.navigation);
      } catch (err) {
        preflightErrors.push({ field: 'navigation', message: err.message });
      }
    }

    const sharedCss = bound.sharedCss === undefined ? '' : String(bound.sharedCss || '').trim();
    if (sharedCss) {
      const wrappedCss = `<style>\n${sharedCss}\n</style><div class="xhy-shared-check"></div>`;
      const tplCheck = validateCustomModuleTemplate(wrappedCss);
      if (!tplCheck.ok) preflightErrors.push({ field: 'sharedCss', message: tplCheck.message });
      const scopeCheck = validateScopedCss(wrappedCss);
      if (!scopeCheck.ok) {
        for (const msg of scopeCheck.issues) preflightErrors.push({ field: 'sharedCss', message: msg });
      }
    }

    const extractNativeCategorySns = settings => {
      const sns = [];
      const addVal = val => {
        if (val === undefined || val === null) return;
        if (Array.isArray(val)) {
          for (const item of val) addVal(item);
          return;
        }
        for (const part of String(val).split(',')) {
          const trimmed = part.trim();
          if (trimmed) sns.push(trimmed);
        }
      };
      addVal(settings?.categorySn);
      addVal(settings?.categorySns);
      return [...new Set(sns)];
    };

    const preparedModules = [];
    const updatedIds = new Set();
    const seenSlotKeys = new Set();
    const declaredContainers = new Map();
    let sharedCssInjected = false;
    for (let idx = 0; idx < rawModules.length; idx++) {
      const m = rawModules[idx] || {};
      const slotKey = String(m.slotKey || `module-${idx + 1}`);
      if (seenSlotKeys.has(slotKey)) {
        preflightErrors.push({ slotKey, field: 'slotKey', message: `模块 slotKey(${slotKey}) 重复，请为每个模块指定唯一标识。` });
      }
      seenSlotKeys.add(slotKey);

      let showType = 100;
      if (m.showType !== undefined && m.showType !== null && String(m.showType).trim() !== '') {
        const parsedType = Number(m.showType);
        if (!Number.isInteger(parsedType) || parsedType < 0) {
          preflightErrors.push({ slotKey, field: 'showType', message: 'showType 必须为非负整数（自定义模块为 100，原生模块如 0/1/3/4/5 等）。' });
        } else if (kind === 'custom_module_save' && parsedType !== 100) {
          preflightErrors.push({ slotKey, field: 'showType', message: 'custom_module_save 仅用于 showType=100，原生模块请走 compose_apply。' });
        } else {
          showType = parsedType;
        }
      }

      let parentId = '0';
      const parentSlotKey = m.parentSlotKey !== undefined && m.parentSlotKey !== null && String(m.parentSlotKey).trim() !== ''
        ? String(m.parentSlotKey).trim()
        : null;
      try {
        parentId = m.parentId !== undefined && m.parentId !== null && String(m.parentId).trim() !== ''
          ? requireNumericId(m.parentId, 'parentId')
          : '0';
      } catch (err) {
        preflightErrors.push({ slotKey, field: 'parentId', message: err.message });
      }
      if (parentSlotKey) {
        if (parentId !== '0') {
          preflightErrors.push({ slotKey, field: 'parentSlotKey', message: 'parentSlotKey 与非零 parentId 不能同时传入。' });
        } else if (!declaredContainers.has(parentSlotKey)) {
          preflightErrors.push({ slotKey, field: 'parentSlotKey', message: `未找到先序声明的容器模块 slotKey=${parentSlotKey}（须先声明 showType=0 的父容器再声明子模块）。` });
        }
      }
      if (parentId !== '0' && currentModMap.get(parentId)?.showType !== 0) {
        preflightErrors.push({ slotKey, field: 'parentId', message: `站点 ${siteId} 未找到父容器 ${parentId}。` });
      }

      let moduleId = null;
      if (m.id !== undefined && m.id !== null && String(m.id).trim() !== '') {
        try {
          moduleId = requireNumericId(m.id, 'id');
          const existing = currentModMap.get(moduleId);
          if (updatedIds.has(moduleId)) {
            preflightErrors.push({ slotKey, field: 'id', message: `同一模块 ${moduleId} 不能重复提交。` });
          } else if (parentSlotKey) {
            preflightErrors.push({ slotKey, field: 'parentSlotKey', message: '更新已有模块（含 id）时不能通过 parentSlotKey 变更父容器。' });
          } else if (!existing || String(existing.parentId) !== parentId) {
            preflightErrors.push({ slotKey, field: 'id', code: 'SCOPE_MISMATCH', message: `在站点 ${siteId}（parentId=${parentId}）未找到模块 id=${moduleId}` });
          }
          updatedIds.add(moduleId);
        } catch (err) {
          preflightErrors.push({ slotKey, field: 'id', message: err.message });
        }
      }

      const inContainer = parentId !== '0' || Boolean(parentSlotKey);

      if (showType !== 100) {
        if (m.html !== undefined || m.htmlFile !== undefined || m.artwork !== undefined || m.xhyDataSources !== undefined) {
          preflightErrors.push({ slotKey, field: 'settings', message: `原生模块(showType=${showType})请通过 settings 对象传参，不要传 html/htmlFile/artwork/xhyDataSources。` });
        }
        const rawSettings = m.settings === undefined && showType === 0 ? {} : m.settings;
        if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
          preflightErrors.push({ slotKey, field: 'settings', message: `原生模块(showType=${showType})必须提供对象形式的 settings。` });
        }
        const nativeSettings = rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings)
          ? structuredClone(rawSettings)
          : {};
        if (m.widthType !== undefined && nativeSettings.widthType === undefined) {
          nativeSettings.widthType = Number(m.widthType) === 1 ? 1 : 2;
        }
        if (m.moduleWidth !== undefined && nativeSettings.moduleWidth === undefined) {
          nativeSettings.moduleWidth = m.moduleWidth;
        }
        if (inContainer && Number(nativeSettings.widthType) === 1) {
          nativeSettings.widthType = 2;
        }
        if (nativeSettings.moduleWidth !== undefined && nativeSettings.moduleWidth !== null && String(nativeSettings.moduleWidth).trim() !== '') {
          const normalizedWidth = String(nativeSettings.moduleWidth).trim();
          if (typeof nativeSettings.moduleWidth === 'number' || !/^(?:100|[1-9]?\d(?:\.\d+)?)%$/.test(normalizedWidth)) {
            preflightErrors.push({
              slotKey,
              field: 'moduleWidth',
              message: `moduleWidth(${JSON.stringify(nativeSettings.moduleWidth)}) 必须为百分比字符串（如 "100%" 或 "50%"），不能传像素或纯数字。`,
            });
          } else {
            nativeSettings.moduleWidth = normalizedWidth;
          }
        }
        if ([2, 3, 4].includes(showType)) {
          const mh = Number(nativeSettings.moduleHeight);
          if (!Number.isFinite(mh) || mh <= 0) {
            preflightErrors.push({
              slotKey,
              field: 'moduleHeight',
              code: 'NATIVE_MODULE_HEIGHT_REQUIRED',
              message: `原生列表模块(showType=${showType})须在 settings 中提供正数 moduleHeight（如 360），否则线上可能零高度不可见。`,
            });
          }
        }
        for (const sn of extractNativeCategorySns(nativeSettings)) {
          const cat = catBySn.get(sn);
          if (!cat) {
            preflightErrors.push({
              slotKey,
              field: 'settings',
              message: `原生模块引用的栏目编号 ${sn} 在当前协会中不存在。`,
            });
          } else if (cat.online === 0) {
            preflightErrors.push({
              slotKey,
              field: 'settings',
              message: `原生模块引用的栏目「${cat.categoryName}」(${sn}) 已下线。`,
            });
          } else if (Number(cat.isList) === 2) {
            const availableChildren = collectQueryableDescendants(childrenByParent, sn);
            preflightErrors.push({
              slotKey,
              field: 'settings',
              code: 'CONTAINER_CATEGORY_NOT_QUERYABLE',
              message: `原生模块绑定了父容器栏目「${cat.categoryName}」(${sn}, isList=2)，请改用其可查子栏目：${availableChildren.map(c => `${c.sn}(${c.name})`).join('、') || '无可用子栏目'}`,
              availableChildren,
            });
          }
        }
        const widthType = inContainer ? 2 : (Number(nativeSettings.widthType ?? 2) === 1 ? 1 : 2);
        const moduleWidth = widthType === 1 ? '100%' : (typeof nativeSettings.moduleWidth === 'string' && nativeSettings.moduleWidth ? nativeSettings.moduleWidth : '100%');
        const prepared = { slotKey, id: moduleId, parentId, parentSlotKey, showType, widthType, moduleWidth, nativeSettings };
        if (showType === 0) declaredContainers.set(slotKey, prepared);
        preparedModules.push(prepared);
        continue;
      }

      let widthType = Number(m.widthType ?? 2) === 1 ? 1 : 2;
      if (inContainer) widthType = 2;
      let moduleWidth = m.moduleWidth === undefined || m.moduleWidth === null || String(m.moduleWidth).trim() === ''
        ? '100%'
        : String(m.moduleWidth).trim();
      if (typeof m.moduleWidth === 'number' || !/^(?:100|[1-9]?\d(?:\.\d+)?)%$/.test(moduleWidth)) {
        preflightErrors.push({
          slotKey,
          field: 'moduleWidth',
          message: `moduleWidth(${JSON.stringify(m.moduleWidth)}) 必须为百分比字符串（如 "100%" 或 "50%"），不能传像素或纯数字。`,
        });
      }
      if (widthType === 1) moduleWidth = '100%';

      let htmlText = '';
      if (m.htmlFile && m.html) {
        preflightErrors.push({ slotKey, field: 'html', message: 'html 与 htmlFile 不能同时传入，请二选一。' });
      } else if (m.htmlFile) {
        try {
          htmlText = readSafeHtmlFile(m.htmlFile, { credRoot }).trim();
        } catch (err) {
          if (err?.code === 'SECRET_PATH_BLOCKED') throw err;
          preflightErrors.push({ slotKey, field: 'htmlFile', message: err.message });
        }
      } else {
        htmlText = String(m.html ?? '').trim();
        if (!htmlText) {
          preflightErrors.push({ slotKey, field: 'html', message: '必须提供模块正文 html 或 htmlFile。' });
        }
      }

      try {
        htmlText = composeArtwork(htmlText, m.artwork, idx, credRoot);
      } catch (err) {
        if (err?.code === 'SECRET_PATH_BLOCKED') throw err;
        preflightErrors.push({ slotKey, field: 'artwork', message: err.message });
      }
      const alreadyUrl = isCustomHtmlUrl(htmlText, target.shId);
      if (htmlText && !alreadyUrl) {
        if (/^https?:\/\/\S+$/i.test(htmlText)) {
          preflightErrors.push({
            slotKey,
            field: 'html',
            message: 'html 若传地址，必须为当前协会的 console.shanghuiyidisk.com/shy/<shId>/fullInput/...txt 地址。',
          });
        } else {
          if (sharedCss && !sharedCssInjected) {
            htmlText = `<style>\n${sharedCss}\n</style>\n${htmlText}`;
            sharedCssInjected = true;
          }
          const tplCheck = validateCustomModuleTemplate(htmlText);
          if (!tplCheck.ok) {
            preflightErrors.push({ slotKey, field: 'template', message: tplCheck.message });
          }
          const scopeCheck = validateScopedCss(htmlText);
          if (!scopeCheck.ok) {
            for (const msg of scopeCheck.issues) {
              preflightErrors.push({ slotKey, field: 'css', message: msg });
            }
          }
          const linkCheck = validateArticleLinks(htmlText, catRes.categories, siteId);
          if (!linkCheck.ok) {
            for (const issue of linkCheck.issues) {
              preflightErrors.push({
                slotKey,
                field: 'links',
                code: issue.code,
                href: issue.href,
                ...(issue.suggested ? { suggested: issue.suggested } : {}),
                message: issue.message,
              });
            }
          }
        }
      }

      let xhyDataSources = [];
      try {
        xhyDataSources = normalizeCustomDataSources(m.xhyDataSources ?? []);
        for (const ds of xhyDataSources) {
          const parsedDs = extractArticleListSns(ds.url);
          if (!parsedDs.isArticleList) continue;
          if (parsedDs.invalidPath) {
            preflightErrors.push({
              slotKey,
              field: 'xhyDataSources',
              code: 'INVALID_DATASOURCE_PATH',
              message: `数据源 ${ds.key} 路径 ${parsedDs.pathname} 不存在，请改用 /pcWeb/infoApp/article/list?categorySns=...`,
            });
          }
          if (parsedDs.hasWrongParam) {
            preflightErrors.push({
              slotKey,
              field: 'xhyDataSources',
              code: 'INVALID_DATASOURCE_PARAM',
              message: `数据源 ${ds.key} 请使用 categorySns= 参数（线上 /pcWeb/infoApp/article/list 不使用 sn= 或 categorySn=）。`,
            });
          }
          if (!parsedDs.sns.length) {
            preflightErrors.push({
              slotKey,
              field: 'xhyDataSources',
              message: `数据源 ${ds.key} 缺少栏目编号参数 categorySns=。`,
            });
            continue;
          }
          for (const sn of parsedDs.sns) {
            const cat = catBySn.get(sn);
            if (!cat) {
              preflightErrors.push({
                slotKey,
                field: 'xhyDataSources',
                message: `数据源 ${ds.key} 引用的栏目编号 ${sn} 在当前协会中不存在。`,
              });
            } else if (cat.online === 0) {
              preflightErrors.push({
                slotKey,
                field: 'xhyDataSources',
                message: `数据源 ${ds.key} 引用的栏目「${cat.categoryName}」(${sn}) 已下线。`,
              });
            } else if (Number(cat.isList) === 2) {
              const availableChildren = collectQueryableDescendants(childrenByParent, sn);
              preflightErrors.push({
                slotKey,
                field: 'xhyDataSources',
                code: 'CONTAINER_CATEGORY_NOT_QUERYABLE',
                message: `数据源 ${ds.key} 绑定了父容器栏目「${cat.categoryName}」(${sn}, isList=2)，请改用其可查子栏目：${availableChildren.map(c => `${c.sn}(${c.name})`).join('、') || '无可用子栏目'}`,
                availableChildren,
              });
            }
          }
        }
      } catch (err) {
        preflightErrors.push({ slotKey, field: 'xhyDataSources', message: err.message });
      }

      preparedModules.push({ slotKey, id: moduleId, parentId, parentSlotKey, showType: 100, widthType, moduleWidth, htmlText, alreadyUrl, xhyDataSources, previewData: m.previewData });
    }

    if (sharedCss && !sharedCssInjected && rawModules.length > 0) {
      preflightErrors.push({ field: 'sharedCss', message: '传入了 sharedCss，但没有可用于注入的源码模块（全部为原生模块或已有 fullInput URL）。' });
    }

    if (preflightErrors.length) {
      if (!previewOnly && kind !== 'compose_apply') {
        const first = preflightErrors[0];
        throw Object.assign(new Error(first.message), { code: first.code });
      }
      return {
        ok: false,
        stage: 'preflight',
        siteId,
        identity,
        errors: preflightErrors,
        message: preflightErrors.map(e => (e.slotKey ? `[${e.slotKey}] ${e.message}` : e.message)).join('；'),
      };
    }

    const replace = mode === 'replace_all' && (preparedModules.length > 0 || bound.allowClearAllModules === true);
    const keepIds = new Set(keepModuleIdSet);
    for (const ord of plannedModuleOrder) keepIds.add(ord.id);
    for (const sc of plannedModuleStatusChanges) keepIds.add(sc.id);
    for (const mod of preparedModules) {
      if (mod.id) keepIds.add(mod.id);
      if (mod.parentId !== '0') keepIds.add(mod.parentId);
    }
    for (const id of keepIds) {
      const parent = currentModMap.get(id)?.parentId;
      if (parent && parent !== '0') keepIds.add(parent);
    }
    const statusOverrideMap = new Map(plannedModuleStatusChanges.map(s => [s.id, s.online]));
    // C10: mirror compose_apply execution order (add new modules -> delete unkept -> SortDragEnable.arrangeSort per parentId) so local preview & expectedMovedByParent match backend exactly.
    const survivingCurrent = replace ? currentModules.filter(m => keepIds.has(String(m.id))) : currentModules;
    const projectedByParent = new Map();
    for (const m of survivingCurrent) {
      const pid = String(m.parentId ?? '0');
      if (!projectedByParent.has(pid)) projectedByParent.set(pid, []);
      projectedByParent.get(pid).push({
        key: String(m.id),
        existing: true,
        module: {
          ...m,
          ...(statusOverrideMap.has(String(m.id)) ? { online: statusOverrideMap.get(String(m.id)) } : {}),
        },
      });
    }
    const containerIdBySlotKey = new Map(
      preparedModules.filter(m => m.showType === 0 && m.id).map(m => [m.slotKey, String(m.id)]),
    );
    for (const mod of preparedModules) {
      if (mod.id) continue;
      // C10: map parentSlotKey targeting an existing container onto that container's real moduleId so existing children and new children share one sibling list.
      const pid = mod.parentSlotKey
        ? (containerIdBySlotKey.get(mod.parentSlotKey) || `__slot:${mod.parentSlotKey}`)
        : String(mod.parentId ?? '0');
      if (!projectedByParent.has(pid)) projectedByParent.set(pid, []);
      projectedByParent.get(pid).push({
        key: `__slot:${mod.slotKey}`,
        existing: false,
        slotKey: mod.slotKey,
      });
    }
    const touchedMoveParents = new Set();
    for (const ord of plannedModuleOrder) {
      for (const [pid, list] of projectedByParent) {
        const idx = list.findIndex(item => item.key === ord.id);
        if (idx !== -1) {
          const [self] = list.splice(idx, 1);
          const total = list.length + 1;
          const pos = ord.sortOrder > total || ord.sortOrder <= 0 ? 1 : ord.sortOrder;
          list.splice(pos - 1, 0, self);
          for (let i = 0; i < list.length; i++) {
            if (list[i].existing && list[i].module) list[i].module.sortOrder = i + 1;
          }
          touchedMoveParents.add(pid);
          break;
        }
      }
    }
    const expectedMovedByParent = new Map();
    for (const pid of touchedMoveParents) {
      expectedMovedByParent.set(pid, projectedByParent.get(pid).map(item => item.key));
    }
    const projectedOrderByParent = Object.fromEntries(
      [...projectedByParent.entries()].map(([pid, list]) => [pid, list.map(item => item.key)]),
    );
    const previewModules = [];
    for (const list of projectedByParent.values()) {
      for (const item of list) {
        if (item.existing && item.module) previewModules.push(item.module);
      }
    }

    const plan = {
      target, siteId, kind, mode, replace, keepIds: [...keepIds], site: { name: site.name || site.siteName },
      currentModules: previewModules, projectedOrderByParent, currentPublic, currentNav, preparedModules,
      moduleOrder: plannedModuleOrder, moduleStatusChanges: plannedModuleStatusChanges,
      changes: Object.fromEntries(plannedPublic), desiredNavTree,
      settings: Object.fromEntries(['global', 'head', 'foot'].map(k => [k, plannedPublic.get(k)?.params ?? currentPublic[k] ?? {}])),
      navigation: desiredNavTree ?? currentNav,
      categories: catRes.categories.map(({ categorySn, categoryName }) => ({ categorySn, categoryName })),
    };
    bound.signal?.throwIfAborted();
    if (previewOnly) return { identity, ...await reviews.preview(revision, plan, draft) };
    const denied = reviews.consume(plan, bound.localPreviewId, bound.visualReview);
    if (denied) return denied;
    const context = { bound, identity, target, siteId, previewUrls };
    if (kind === 'custom_module_save') return writeModule({ ...context, preparedModules, chooseAssociation });
    const footer = plannedPublic.get('foot');
    const uploadFooter = footer?.footerHtml && !footer.params.customerContent;
    const adminCtx = kind === 'compose_apply' || uploadFooter
      ? await http.resolveConfirmedContext({ service: 'admin', ...target }, chooseAssociation) : null;
    if (uploadFooter) {
      const url = await uploadFullInputHtml(adminCtx, footer.footerHtml);
      footer.params.customerContent = url;
      footer.expectedPatch.customerContent = url;
    }
    if (kind === 'public_update') return writePublic({ ...context, siteParams, currentReceipts, plannedPublic, desiredNavTree });

    const baselineSnapshot = ledger.saveSnapshot({
      target: adminCtx.target,
      opId: 'workflow.site.compose_apply',
      routePath: '/infoApp/web/composeApply',
      method: 'WORKFLOW',
      encoding: 'json',
      writeParams: {
        siteId,
        mode,
        publicSections: [...plannedPublic.keys()],
        hasNavigation: desiredNavTree !== null,
        moduleCount: preparedModules.length,
      },
      snapshotSource: 'workflow.site.compose_apply:baseline',
      beforeData: {
        kind: 'site_compose_baseline',
        siteId,
        publicSettings: {
          ...currentPublic,
          navigation: currentNav,
        },
        modules: currentModules,
      },
      restoreHint: '调用 workflow.snapshot.restore 传入本 snapshotId 可还原改前公共配置、导航与模块',
    });

    const uploadedUrls = await runWithConcurrency(preparedModules, 4, async mod => (
      mod.showType !== 100 ? null : (mod.alreadyUrl ? mod.htmlText : uploadFullInputHtml(adminCtx, mod.htmlText))
    ));

    const batchReason = bound.reason || `整页更新站点 ${siteId} 官网（${mode}）`;
    const subKey = suffix => (bound.idempotencyKey ? `${String(bound.idempotencyKey).trim()}:${suffix}` : undefined);
    const completedSteps = [];
    const publicResults = {};
    const moduleResults = [];
    const deletedModuleIds = [];

    try {
      for (const section of ['global', 'head', 'foot']) {
        const built = plannedPublic.get(section);
        if (!built) continue;
        const spec = PUBLIC_OP_MAP[section];
        const writeRes = await http.executeWrite({
          [sitePreviewWrite]: true,
          op: spec.writeOp,
          ...target,
          params: built.params,
          ...(built.initializedFromNull ? {} : { beforeReadId: currentReceipts[section] }),
          idempotencyKey: subKey(`public:${section}`),
          reason: `${batchReason} - ${spec.label}`,
          requestApproval: bound.requestApproval,
          signal: bound.signal,
        });
        publicResults[section] = { writeId: writeRes.writeId, snapshotId: writeRes.snapshotId, initializedFromNull: built.initializedFromNull };
        completedSteps.push(`public:${section}`);
      }

      if (desiredNavTree !== null) {
        const navWriteRes = await http.executeWrite({
          [sitePreviewWrite]: true,
          op: 'infoApp.web.saveNavBars',
          ...target,
          params: { shId: target.shId, siteId, navBars: JSON.stringify(wireNavTree(desiredNavTree)) },
          beforeReadId: currentReceipts.navigation,
          idempotencyKey: subKey('navigation'),
          reason: `${batchReason} - 导航栏`,
          requestApproval: bound.requestApproval,
          signal: bound.signal,
        });
        publicResults.navigation = { writeId: navWriteRes.writeId, snapshotId: navWriteRes.snapshotId };
        completedSteps.push('navigation');
      }

      const keptIds = new Set(keepIds);
      const resolvedIdBySlotKey = new Map();
      const matchesModuleRecord = (r, mr) => (
        String(r.id) === String(mr.moduleId) &&
        String(r.parentId ?? '0') === String(mr.parentId ?? '0') &&
        (mr.showType === 100
          ? r.settings?.html === mr.htmlUrl
          : Number(r.showType) === mr.showType)
      );

      for (let i = 0; i < preparedModules.length; i++) {
        const mod = preparedModules[i];
        let effectiveParentId = mod.parentId;
        if (mod.parentSlotKey) {
          let resolvedParent = resolvedIdBySlotKey.get(mod.parentSlotKey);
          if (!resolvedParent) {
            const probe = await loadAllSiteModules(target, siteId);
            const knownIds = new Set([...currentModMap.keys(), ...resolvedIdBySlotKey.values()]);
            const candidate = probe.modules.find(r => !knownIds.has(String(r.id)) && Number(r.showType) === 0);
            if (candidate) {
              resolvedParent = String(candidate.id);
              resolvedIdBySlotKey.set(mod.parentSlotKey, resolvedParent);
              keptIds.add(resolvedParent);
              const parentRes = moduleResults.find(mr => mr.slotKey === mod.parentSlotKey);
              if (parentRes) parentRes.moduleId = resolvedParent;
            }
          }
          if (!resolvedParent) {
            throw new Error(`无法解析新建父容器 ${mod.parentSlotKey} 的模块 ID，已停止写入子模块 ${mod.slotKey}。`);
          }
          effectiveParentId = resolvedParent;
        }
        const htmlUrl = uploadedUrls[i];
        const settings = mod.showType === 100
          ? {
            widthType: mod.widthType,
            moduleWidth: mod.moduleWidth,
            html: htmlUrl,
            xhyDataSources: mod.xhyDataSources,
          }
          : mod.nativeSettings;
        const writeParams = mod.id
          ? { shId: target.shId, siteId, id: mod.id, parentId: effectiveParentId, showType: mod.showType, settings }
          : { shId: target.shId, siteId, parentId: effectiveParentId, showType: mod.showType, settings };
        const writeRes = await http.executeWrite({
          [sitePreviewWrite]: true,
          op: mod.id ? 'infoApp.web.updateModule' : 'infoApp.web.addModule',
          ...target,
          params: writeParams,
          ...(mod.id ? {
            snapshot: {
              op: 'infoApp.web.getModules',
              params: { shId: target.shId, siteId, parentId: effectiveParentId },
            },
          } : {}),
          idempotencyKey: subKey(`mod:${i}:${mod.slotKey}`),
          reason: `${batchReason} - 模块 ${mod.slotKey}`,
          requestApproval: bound.requestApproval,
          signal: bound.signal,
        });
        if (mod.id) keptIds.add(mod.id);
        const createdId = writeRes.data?.id !== undefined && writeRes.data?.id !== null ? String(writeRes.data.id) : null;
        const finalId = mod.id || createdId;
        if (finalId) {
          keptIds.add(finalId);
          resolvedIdBySlotKey.set(mod.slotKey, finalId);
        }
        moduleResults.push({
          slotKey: mod.slotKey,
          action: mod.id ? 'update' : 'create',
          showType: mod.showType,
          parentId: effectiveParentId,
          moduleId: finalId,
          ...(mod.showType === 100
            ? { htmlUrl, widthType: mod.widthType, moduleWidth: mod.moduleWidth }
            : { settings: mod.nativeSettings }),
          writeId: writeRes.writeId,
          snapshotId: writeRes.snapshotId,
        });
        completedSteps.push(`module:${mod.slotKey}`);
      }

      const midModules = await loadAllSiteModules(target, siteId);
      const matchedIds = new Set(moduleResults.map(mr => mr.moduleId).filter(Boolean));
      for (const mr of moduleResults) {
        if (!mr.moduleId) {
          const hit = midModules.modules.find(r =>
            !matchedIds.has(String(r.id)) &&
            !currentModMap.has(String(r.id)) &&
            Number(r.showType) === mr.showType &&
            String(r.parentId ?? '0') === String(mr.parentId ?? '0') &&
            (mr.showType === 100
              ? r.settings?.html === mr.htmlUrl
              : (mr.settings?.title === undefined || r.settings?.title === mr.settings.title) &&
                (mr.settings?.categorySn === undefined || String(r.settings?.categorySn ?? '') === String(mr.settings.categorySn))),
          ) || (mr.showType !== 100
            ? midModules.modules.find(r =>
              !matchedIds.has(String(r.id)) &&
              !currentModMap.has(String(r.id)) &&
              Number(r.showType) === mr.showType &&
              String(r.parentId ?? '0') === String(mr.parentId ?? '0'),
            )
            : null);
          if (hit) {
            mr.moduleId = String(hit.id);
            matchedIds.add(mr.moduleId);
          }
        }
        if (mr.moduleId) keptIds.add(mr.moduleId);
      }
      const allNewPresent = moduleResults.every(mr =>
        midModules.modules.some(r => matchesModuleRecord(r, mr)),
      );

      const shouldDeleteOld = replace && currentModules.length > 0;
      if (shouldDeleteOld) {
        if (!allNewPresent) {
          throw new Error('新模块回查未全部确认就绪，已暂停清理旧模块以防页面缺失。');
        }
        const toDelete = sortModulesChildrenFirst(
          currentModules.filter(m => !keptIds.has(String(m.id))),
        );
        for (const oldMod of toDelete) {
          await http.executeWrite({
            [sitePreviewWrite]: true,
            op: 'infoApp.web.deleteModule',
            ...target,
            params: { shId: target.shId, siteId, id: String(oldMod.id) },
            snapshot: {
              op: 'infoApp.web.getModules',
              params: { shId: target.shId, siteId, parentId: String(oldMod.parentId ?? '0') },
            },
            idempotencyKey: subKey(`delete:${oldMod.id}`),
            reason: `${batchReason} - 清理旧模块 ${oldMod.id}`,
            requestApproval: bound.requestApproval,
            signal: bound.signal,
          });
          deletedModuleIds.push(String(oldMod.id));
          completedSteps.push(`delete:${oldMod.id}`);
        }
      }

      const moduleOrderResults = [];
      for (const ord of plannedModuleOrder) {
        const moveRes = await http.executeWrite({
          [sitePreviewWrite]: true,
          op: 'infoApp.web.move',
          ...target,
          params: { id: ord.id, sortOrder: ord.sortOrder },
          snapshot: {
            op: 'infoApp.web.getModules',
            params: { shId: target.shId, siteId, parentId: String(currentModMap.get(ord.id)?.parentId ?? '0') },
          },
          idempotencyKey: subKey(`move:${ord.id}:${ord.sortOrder}`),
          reason: `${batchReason} - 调整模块 ${ord.id} 排序至 ${ord.sortOrder}`,
          requestApproval: bound.requestApproval,
          signal: bound.signal,
        });
        moduleOrderResults.push({ moduleId: ord.id, sortOrder: ord.sortOrder, writeId: moveRes.writeId });
        completedSteps.push(`move:${ord.id}`);
      }

      const moduleStatusResults = [];
      for (const sc of plannedModuleStatusChanges) {
        const curMod = currentModMap.get(sc.id);
        const curOnline = Number(curMod?.online ?? curMod?.publishStatus ?? 1) === 1 ? 1 : 0;
        if (curOnline === sc.online) {
          moduleStatusResults.push({ moduleId: sc.id, online: sc.online, skipped: true });
          continue;
        }
        const statusRes = await http.executeWrite({
          [sitePreviewWrite]: true,
          op: 'infoApp.web.updateModuleStatus',
          ...target,
          params: { shId: target.shId, siteId, id: sc.id },
          snapshot: {
            op: 'infoApp.web.getModules',
            params: { shId: target.shId, siteId, parentId: String(curMod?.parentId ?? '0') },
          },
          idempotencyKey: subKey(`status:${sc.id}:${sc.online}`),
          reason: `${batchReason} - 切换模块 ${sc.id} 为${sc.online ? '上线' : '下线'}`,
          requestApproval: bound.requestApproval,
          signal: bound.signal,
        });
        moduleStatusResults.push({ moduleId: sc.id, online: sc.online, writeId: statusRes.writeId });
        completedSteps.push(`status:${sc.id}`);
      }

      const finalModRes = await loadAllSiteModules(target, siteId);
      if (footer?.footerHtml) {
        const after = await http.executeRead({ op: PUBLIC_OP_MAP.foot.readOp, ...target, params: siteParams });
        publicResults.foot.verified = Object.entries(footer.expectedPatch).every(([key, value]) => after.data?.[key] === value);
      }
      const finalNavRes = desiredNavTree !== null
        ? await http.executeRead({ op: 'infoApp.web.navBars', ...target, params: siteParams })
        : null;
      const modulesVerified = moduleResults.every(mr =>
        finalModRes.modules.some(r => matchesModuleRecord(r, mr)),
      );
      const statusVerified = plannedModuleStatusChanges.every(sc => {
        const row = finalModRes.modules.find(r => String(r.id) === sc.id);
        return row && (Number(row.online ?? row.publishStatus ?? 1) === 1 ? 1 : 0) === sc.online;
      });
      const navVerified = desiredNavTree === null
        ? true
        : sameNavTree(Array.isArray(finalNavRes?.data) ? finalNavRes.data : [], desiredNavTree);

      // C10: verify actual post-move sibling order (including newly created modules resolved from __slot: tokens) against SortDragEnable-simulated expectedMovedByParent.
      let orderVerified = true;
      const slotToFinalId = new Map(moduleResults.filter(mr => mr.slotKey && mr.moduleId).map(mr => [mr.slotKey, String(mr.moduleId)]));
      for (const [rawPid, expectedTokens] of expectedMovedByParent) {
        const pid = rawPid.startsWith('__slot:') ? (slotToFinalId.get(rawPid.slice(7)) || resolvedIdBySlotKey.get(rawPid.slice(7)) || '') : rawPid;
        const expectedOrder = expectedTokens.map(tok => (tok.startsWith('__slot:')
          ? (slotToFinalId.get(tok.slice(7)) || resolvedIdBySlotKey.get(tok.slice(7)) || '')
          : tok));
        if (!pid || expectedOrder.some(x => !x)) {
          orderVerified = false;
          break;
        }
        const expectedSet = new Set(expectedOrder);
        const actualOrder = finalModRes.modules
          .filter(m => String(m.parentId ?? '0') === pid && expectedSet.has(String(m.id)))
          .map(m => String(m.id));
        if (JSON.stringify(actualOrder) !== JSON.stringify(expectedOrder)) {
          orderVerified = false;
          break;
        }
      }
      if (orderVerified) {
        const declaredByParent = new Map();
        for (const mr of moduleResults) {
          const pid = String(mr.parentId ?? '0');
          if (expectedMovedByParent.has(pid)) continue;
          if (!declaredByParent.has(pid)) declaredByParent.set(pid, []);
          if (mr.moduleId) declaredByParent.get(pid).push(String(mr.moduleId));
        }
        for (const [pid, expectedOrder] of declaredByParent) {
          if (expectedOrder.length < 2) continue;
          const expectedSet = new Set(expectedOrder);
          const actualOrder = finalModRes.modules
            .filter(m => String(m.parentId ?? '0') === pid && expectedSet.has(String(m.id)))
            .map(m => String(m.id));
          if (JSON.stringify(actualOrder) !== JSON.stringify(expectedOrder)) {
            orderVerified = false;
            break;
          }
        }
      }

      return {
        ok: true,
        siteId,
        mode,
        identity,
        baselineSnapshotId: baselineSnapshot.snapshotId,
        publicResults,
        moduleResults,
        ...(moduleOrderResults.length ? { moduleOrderResults } : {}),
        ...(moduleStatusResults.length ? { moduleStatusResults } : {}),
        deletedModuleIds,
        keptModuleIds: [...keepModuleIdSet],
        finalModuleCount: finalModRes.modules.length,
        orderVerified,
        ...(!orderVerified ? {
          orderWarning: plannedModuleOrder.length
            ? '后端最终模块顺序与 moduleOrder 预期顺序不一致，请检查后台模块列表。'
            : '部分模块最终顺序与声明顺序不一致（通常发生在更新与新增混排时），请通过 workflow.site.local_preview 与 workflow.site.compose_apply 传入 moduleOrder 调整排序。',
        } : {}),
        verified: publicResults.foot?.verified !== false && modulesVerified && navVerified && statusVerified && (!plannedModuleOrder.length || orderVerified),
        previewUrls,
      };
    } catch (err) {
      return {
        ok: false,
        stage: 'apply',
        siteId,
        identity,
        code: err?.code || 'COMPOSE_APPLY_ERROR',
        error: err?.message || String(err),
        baselineSnapshotId: baselineSnapshot.snapshotId,
        partialResult: {
          completedSteps,
          publicResults,
          moduleResults,
          deletedModuleIds,
        },
        previewUrls,
      };
    }
  }

  async function restoreComposeBaseline({ snapshotId, snap, requestApproval, signal }) {
    const base = snap.beforeData;
    const siteId = requireNumericId(base.siteId, 'siteId');
    const target = {
      shId: snap.target.shId,
      branchId: snap.target.branchId,
      adminId: snap.target.adminId,
    };
    const siteParams = { shId: target.shId, siteId };

    const [globalRes, headRes, footRes, navRes, curModRes] = await Promise.all([
      http.executeRead({ op: 'infoApp.web.globalSetting', ...target, params: siteParams }),
      http.executeRead({ op: 'infoApp.web.headSetting', ...target, params: siteParams }),
      http.executeRead({ op: 'infoApp.web.footSetting', ...target, params: siteParams }),
      http.executeRead({ op: 'infoApp.web.navBars', ...target, params: siteParams }),
      loadAllSiteModules(target, siteId),
    ]);

    const preRestoreSnap = ledger.saveSnapshot({
      target: snap.target,
      opId: 'workflow.site.compose_apply',
      routePath: '/infoApp/web/composeApply',
      method: 'WORKFLOW',
      encoding: 'json',
      writeParams: { restoreFromSnapshotId: snapshotId, siteId },
      snapshotSource: `pre-restore:${snapshotId}`,
      beforeData: {
        kind: 'site_compose_baseline',
        siteId,
        publicSettings: {
          global: globalRes.data ?? null,
          head: headRes.data ?? null,
          foot: footRes.data ?? null,
          navigation: Array.isArray(navRes.data) ? navRes.data : [],
        },
        modules: curModRes.modules,
      },
      restoreHint: '还原前的当前整页状态快照',
    });

    const skippedNullSections = [];
    const curPublic = { global: globalRes.data ?? null, head: headRes.data ?? null, foot: footRes.data ?? null };
    const curReceipts = { global: globalRes.readReceiptId, head: headRes.readReceiptId, foot: footRes.readReceiptId, navigation: navRes.readReceiptId };
    const restoreKey = suffix => `restore:${snapshotId}:${preRestoreSnap.snapshotId}:${suffix}`;

    for (const section of ['global', 'head', 'foot']) {
      const oldSec = base.publicSettings?.[section];
      if (!oldSec || typeof oldSec !== 'object') {
        if (curPublic[section] !== null) skippedNullSections.push(section);
        continue;
      }
      const patch = {};
      for (const k of Object.keys(PUBLIC_FIELDS[section])) {
        if (section === 'head' && logoFields.includes(k)) {
          if (oldSec[k] != null || curPublic.head?.[k] != null) patch[k] = oldSec[k] || null;
          continue;
        }
        if (!Object.hasOwn(oldSec, k) || oldSec[k] === undefined || oldSec[k] === null) continue;
        if (section === 'head' && k === 'navSingleWidth' && oldSec[k] === '' && typeof curPublic.head?.navSingleWidth === 'number') continue;
        patch[k] = PUBLIC_FIELDS[section][k] === 'string' && typeof oldSec[k] === 'number'
          ? String(oldSec[k])
          : oldSec[k];
      }
      if (!Object.keys(patch).length) continue;
      if (curPublic[section] && Object.entries(patch).every(([k, v]) => curPublic[section][k] === v)) continue;
      const built = buildPublicUpdatePayload(section, curPublic[section], patch, { shId: target.shId, siteId }, { initialize: curPublic[section] == null });
      await http.executeWrite({
        [sitePreviewWrite]: true,
        op: PUBLIC_OP_MAP[section].writeOp,
        ...target,
        params: built.params,
        ...(curPublic[section] != null ? { beforeReadId: curReceipts[section] } : {}),
        idempotencyKey: restoreKey(`public:${section}`),
        reason: `根据整页快照 ${snapshotId} 还原 ${PUBLIC_OP_MAP[section].label}`,
        requestApproval,
        signal,
      });
    }

    if (Array.isArray(base.publicSettings?.navigation) && (headRes.data || (base.publicSettings?.head && typeof base.publicSettings.head === 'object'))) {
      const navTree = normalizeNavTree(base.publicSettings.navigation);
      if (!sameNavTree(Array.isArray(navRes.data) ? navRes.data : [], navTree)) {
        await http.executeWrite({
          [sitePreviewWrite]: true,
          op: 'infoApp.web.saveNavBars',
          ...target,
          params: { shId: target.shId, siteId, navBars: JSON.stringify(wireNavTree(navTree)) },
          beforeReadId: curReceipts.navigation,
          idempotencyKey: restoreKey('navigation'),
          reason: `根据整页快照 ${snapshotId} 还原官网导航栏`,
          requestApproval,
          signal,
        });
      }
    }

    const oldMods = sortModulesParentsFirst(Array.isArray(base.modules) ? base.modules : []);
    const { depthOf } = moduleDepthMap(oldMods);
    const oldToNewId = new Map();
    const recreatedIds = new Set();

    const createOldModule = async (m, parentId) => {
      const writeRes = await http.executeWrite({
        [sitePreviewWrite]: true,
        op: 'infoApp.web.addModule',
        ...target,
        params: {
          shId: target.shId,
          siteId,
          parentId: String(parentId),
          showType: Number(m.showType),
          settings: m.settings || {},
        },
        idempotencyKey: restoreKey(`add:${m.id}`),
        reason: `根据整页快照 ${snapshotId} 重建模块 ${m.id}`,
        requestApproval,
        signal,
      });
      const newId = writeRes.data?.id !== undefined && writeRes.data?.id !== null ? String(writeRes.data.id) : null;
      if (newId) {
        oldToNewId.set(String(m.id), newId);
        recreatedIds.add(newId);
      }
      return newId;
    };

    const byDepth = new Map();
    for (const m of oldMods) {
      const d = depthOf(m);
      if (!byDepth.has(d)) byDepth.set(d, []);
      byDepth.get(d).push(m);
    }
    const existingCurIds = new Set(curModRes.modules.map(cm => String(cm.id)));
    for (const d of [...byDepth.keys()].sort((a, b) => a - b)) {
      const levelMods = byDepth.get(d);
      for (const m of levelMods) {
        const rawParent = String(m.parentId ?? '0');
        const mappedParent = rawParent === '0' ? '0' : (oldToNewId.get(rawParent) || rawParent);
        await createOldModule(m, mappedParent);
      }
      const missingContainer = levelMods.some(m => Number(m.showType) === 0 && !oldToNewId.has(String(m.id)));
      if (missingContainer) {
        const afterLevel = await loadAllSiteModules(target, siteId);
        for (const m of levelMods) {
          if (!oldToNewId.has(String(m.id))) {
            const hit = afterLevel.modules.find(r =>
              !existingCurIds.has(String(r.id)) &&
              !recreatedIds.has(String(r.id)) &&
              Number(r.showType) === Number(m.showType) &&
              JSON.stringify(r.settings || {}) === JSON.stringify(m.settings || {}),
            );
            if (hit) {
              oldToNewId.set(String(m.id), String(hit.id));
              recreatedIds.add(String(hit.id));
            }
          }
        }
      }
    }

    const toDelete = sortModulesChildrenFirst(
      curModRes.modules.filter(m => !recreatedIds.has(String(m.id))),
    );
    let deletedModuleCount = 0;
    for (const m of toDelete) {
      await http.executeWrite({
        [sitePreviewWrite]: true,
        op: 'infoApp.web.deleteModule',
        ...target,
        params: { shId: target.shId, siteId, id: String(m.id) },
        idempotencyKey: restoreKey(`del:${m.id}`),
        reason: `根据整页快照 ${snapshotId} 清理非基线模块 ${m.id}`,
        requestApproval,
        signal,
      });
      deletedModuleCount++;
    }

    const hadOfflineOldModules = oldMods.some(m => Number(m.online) === 0);
    return {
      ok: true,
      compositeRestore: true,
      restoredFrom: snapshotId,
      preRestoreSnapshotId: preRestoreSnap.snapshotId,
      siteId,
      skippedNullSections,
      restoredModuleCount: oldMods.length,
      deletedModuleCount,
      ...(hadOfflineOldModules ? { note: '基线中存在原为下线状态（online=0）的模块，addModule 重建后默认可能处于上线状态，请按需核对上下线状态。' } : {}),
    };
  }

  return { inspect, changeSite, restoreComposeBaseline, preview };
}
