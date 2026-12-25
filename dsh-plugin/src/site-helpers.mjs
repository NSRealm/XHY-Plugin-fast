import fs from 'node:fs';
import path from 'node:path';
import { localCredRoot } from './dpapi.mjs';

export async function runWithConcurrency(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const cap = Math.max(1, Math.min(Number(limit) || 1, list.length));
  const results = new Array(list.length);
  let cursor = 0;
  async function runner() {
    while (cursor < list.length) {
      const idx = cursor++;
      results[idx] = await worker(list[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: cap }, runner));
  return results;
}

function isSubPath(targetPath, parentDir) {
  const normTarget = path.resolve(targetPath);
  const normParent = path.resolve(parentDir);
  const rel = path.relative(
    process.platform === 'win32' ? normParent.toLowerCase() : normParent,
    process.platform === 'win32' ? normTarget.toLowerCase() : normTarget,
  );
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const ALLOWED_HTML_EXT_RE = /\.(?:html?|txt)$/i;
const SENSITIVE_NAME_RE = /^(?:\.env(?:\.|$)|credentials\b|id_rsa|id_ed25519)|\.(?:pem|key|p12|pfx|dpapi)$/i;

// C6: allow reading local HTML drafts only from non-credential files with explicit HTML/text extensions.
export function readSafeHtmlFile(filePath, { credRoot = localCredRoot(), svg = false } = {}) {
  const allowed = svg ? /\.svg$/i : ALLOWED_HTML_EXT_RE;
  const label = svg ? 'svgFile' : 'htmlFile';
  const raw = String(filePath || '').trim();
  if (!raw) throw Object.assign(new Error(`${label} 不能为空。`), { code: 'INVALID_HTML_FILE' });
  const resolved = path.resolve(raw);
  if (!allowed.test(resolved)) {
    throw Object.assign(new Error(`${label} 仅支持 ${svg ? '.svg' : '.html/.htm/.txt'} 文件：${path.basename(resolved)}`), { code: 'INVALID_HTML_FILE' });
  }
  const baseName = path.basename(resolved);
  if (SENSITIVE_NAME_RE.test(baseName)) {
    throw Object.assign(new Error(`禁止通过 ${label} 读取敏感文件：${baseName}`), { code: 'SECRET_PATH_BLOCKED' });
  }
  if (!fs.existsSync(resolved)) {
    throw Object.assign(new Error(`${label} 不存在：${raw}`), { code: 'HTML_FILE_NOT_FOUND' });
  }
  const real = fs.realpathSync(resolved);
  const realBase = path.basename(real);
  if (!allowed.test(real) || SENSITIVE_NAME_RE.test(realBase)) {
    throw Object.assign(new Error(`禁止通过 ${label} 读取该目标文件：${realBase}`), { code: 'SECRET_PATH_BLOCKED' });
  }
  const blockedDirs = [...new Set([credRoot, localCredRoot()].filter(Boolean))];
  for (const dir of blockedDirs) {
    if (dir && fs.existsSync(dir)) {
      const realDir = fs.realpathSync(dir);
      if (isSubPath(real, realDir)) {
        throw Object.assign(new Error('禁止读取本机凭证目录中的文件作为模块 HTML。'), { code: 'SECRET_PATH_BLOCKED' });
      }
    }
  }
  const parts = real.split(path.sep).map(s => s.toLowerCase());
  if (parts.some(seg => seg === '.private' || seg === '.ssh' || seg === '.aws')) {
    throw Object.assign(new Error('禁止读取受保护隐藏目录中的文件作为模块 HTML。'), { code: 'SECRET_PATH_BLOCKED' });
  }
  const stat = fs.statSync(real);
  if (!stat.isFile()) {
    throw Object.assign(new Error(`${label} 必须是普通文件：${raw}`), { code: 'INVALID_HTML_FILE' });
  }
  return fs.readFileSync(real, 'utf8');
}

function stripCssCommentsAndStrings(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const ch = css[i];
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) break;
      out += ' ';
      i = end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += quote;
      i++;
      while (i < css.length) {
        if (css[i] === '\\' && i + 1 < css.length) {
          i += 2;
          continue;
        }
        if (css[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      out += quote;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function splitTopLevel(text, delimiter) {
  const parts = [];
  let buf = '';
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') parenDepth++;
    else if (ch === ')' && parenDepth > 0) parenDepth--;
    else if (ch === '[') bracketDepth++;
    else if (ch === ']' && bracketDepth > 0) bracketDepth--;
    if (ch === delimiter && parenDepth === 0 && bracketDepth === 0) {
      parts.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) parts.push(buf);
  return parts;
}

function extractCssBlocks(css) {
  const blocks = [];
  let i = 0;
  let headerStart = 0;
  while (i < css.length) {
    if (css[i] === ';') {
      headerStart = i + 1;
      i++;
      continue;
    }
    if (css[i] === '{') {
      const prelude = css.slice(headerStart, i).trim();
      let depth = 1;
      let j = i + 1;
      while (j < css.length && depth > 0) {
        if (css[j] === '{') depth++;
        else if (css[j] === '}') depth--;
        j++;
      }
      const body = css.slice(i + 1, depth === 0 ? j - 1 : j);
      blocks.push({ prelude, body });
      headerStart = j;
      i = j;
      continue;
    }
    i++;
  }
  return blocks;
}

const FORBIDDEN_HOST_CLASS_RE = /(?:^|[\s>+~,(])(?:\.header|\.footer|\.nav-top-wrap|\.nav-top-new-warp|\.nav-box|\.nav-wrap|\.nav-child-box|\.mobile-nav-bar|\.web-header|\.web-footer|\.site-header|\.site-footer|\.page-header|\.page-footer|\.page-warp|\.page-content|\.sr-platform|\.module-box|\.module-wrap)(?=$|[\s>+~.:#[,)])/;
const BARE_HOST_NAV_RE = /^\.nav-item(?=$|[\s>+~.:#[,)])/;
const BARE_GLOBAL_LEAD_RE = /^(?:\*|html|body|header|footer|nav|main|section|article|aside|a|p|div|span|ul|ol|li|img|button|input|textarea|select|table|h[1-6]|svg|path|g|circle|rect|ellipse|line|polygon|polyline|text|use|stop)(?=$|[\s>+~:.[])/i;

function checkCssDeclarationsAreXhyVarsOnly(body) {
  const decls = splitTopLevel(body, ';').map(s => s.trim()).filter(Boolean);
  for (const decl of decls) {
    const colon = decl.indexOf(':');
    if (colon === -1) return false;
    const prop = decl.slice(0, colon).trim();
    if (!prop.startsWith('--xhy-')) return false;
  }
  return true;
}

// Allow :root when it only defines --xhy-* CSS variables and allow module-scoped rules, while rejecting host-polluting selectors.
export function validateScopedCss(html) {
  const source = String(html || '').replace(/<!--[\s\S]*?(?:-->|$)/g, ' ');
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
  const issues = [];

  function inspectCss(cssText) {
    for (const block of extractCssBlocks(cssText)) {
      const prelude = block.prelude.trim();
      if (!prelude) continue;
      if (prelude.startsWith('@')) {
        if (/^@(?:media|supports|container|layer)\b/i.test(prelude)) {
          inspectCss(block.body);
        }
        continue;
      }
      const selectors = splitTopLevel(prelude, ',').map(s => s.trim()).filter(Boolean);
      const isOnlyRoot = selectors.length > 0 && selectors.every(sel => sel === ':root');
      if (isOnlyRoot) {
        if (!checkCssDeclarationsAreXhyVarsOnly(block.body)) {
          issues.push(':root 块内仅允许声明 --xhy-* 自定义变量，请勿写入全局样式属性');
        }
        continue;
      }
      for (const sel of selectors) {
        if (sel === ':root') {
          issues.push('请将 :root 变量单独放在只含 --xhy-* 声明的 :root 块中');
          continue;
        }
        if (FORBIDDEN_HOST_CLASS_RE.test(sel) || BARE_HOST_NAV_RE.test(sel)) {
          issues.push(`禁止覆盖宿主页头/页尾/布局类名：${sel.slice(0, 60)}`);
          continue;
        }
        if (BARE_GLOBAL_LEAD_RE.test(sel)) {
          issues.push(`CSS 选择器必须挂载在模块根类名下（如 .xhy-m-hero ...），禁止裸写全局选择器：${sel.slice(0, 60)}`);
        }
      }
    }
  }

  for (const match of source.matchAll(styleRe)) {
    const cleaned = stripCssCommentsAndStrings(match[1] || '');
    inspectCss(cleaned);
    if (issues.length >= 8) break;
  }
  return { ok: issues.length === 0, issues: [...new Set(issues)] };
}

export function extractArticleListSns(url) {
  const raw = String(url || '').trim();
  if (!raw || /^https?:\/\//i.test(raw)) return { isArticleList: false, sns: [] };
  let parsed;
  try { parsed = new URL(raw, 'https://pcweb.xiehuiyi.com'); }
  catch { return { isArticleList: false, sns: [] }; }
  const isShortPath = /^\/pcWeb\/article\/list\/?$/i.test(parsed.pathname);
  const isOfficialPath = /^\/pcWeb\/infoApp\/article\/list\/?$/i.test(parsed.pathname);
  if (!isShortPath && !isOfficialPath) {
    return { isArticleList: false, sns: [] };
  }
  const officialVal = parsed.searchParams.get('categorySns');
  const legacySn = parsed.searchParams.get('sn');
  const legacyCategorySn = parsed.searchParams.get('categorySn');
  const hasWrongParam = !officialVal && Boolean(legacySn || legacyCategorySn);
  const candidates = [officialVal, legacySn, legacyCategorySn].filter(Boolean);
  const sns = [...new Set(
    candidates.flatMap(v => String(v).split(',')).map(s => s.trim()).filter(Boolean),
  )];
  return {
    isArticleList: true,
    invalidPath: isShortPath,
    hasWrongParam,
    pathname: parsed.pathname,
    sns,
  };
}

export function buildCategoryChain(sn, catBySn) {
  const chain = [];
  const seen = new Set();
  let cur = String(sn ?? '').trim();
  while (cur && cur !== '0' && !seen.has(cur) && chain.length < 6) {
    seen.add(cur);
    chain.unshift(cur);
    const node = catBySn.get(cur);
    if (!node) break;
    cur = String(node.parentSn ?? '0').trim();
  }
  return chain;
}

export function buildCategoryRouteUrls(chain, siteId = '', { includeDetail = true } = {}) {
  const segs = Array.isArray(chain) ? chain.filter(Boolean) : [];
  if (!segs.length) return {};
  const l1 = segs[0] || '0';
  const l2 = segs[1] || '0';
  const l3 = segs[2] || '0';
  const suffix = siteId ? `?siteId=${siteId}` : '';
  return {
    listUrl: `/article/${l1}_${l2}_${l3}_0.html${suffix}`,
    ...(includeDetail ? { detailUrl: `/article/${l1}_${l2}_${l3}_{{ item.id }}.html${suffix}` } : {}),
  };
}

const ARTICLE_HREF_RE = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
const ARTICLE_PATH_RE = /^\/article\/(\d+)_(\d+)_(\d+)_([^.?#]+)\.html(?:\?[^#]*)?(?:#.*)?$/i;

export function validateArticleLinks(html, categories = [], siteId = '') {
  if (!Array.isArray(categories) || !categories.length) return { ok: true, issues: [] };
  const source = String(html || '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<style\b[\s\S]*?(?:<\/style\s*>|$)/gi, ' ');
  const catBySn = new Map(categories.map(c => [String(c.categorySn), c]));
  const issues = [];
  const seen = new Set();

  for (const m of source.matchAll(ARTICLE_HREF_RE)) {
    const rawHref = String(m[1] ?? m[2] ?? '').trim();
    if (!rawHref) continue;
    const pm = ARTICLE_PATH_RE.exec(rawHref);
    if (!pm) continue;
    const [, l1, l2, l3, articleId] = pm;
    const targetSn = l3 !== '0' ? l3 : (l2 !== '0' ? l2 : l1);
    if (!targetSn || targetSn === '0') continue;

    const targetCat = catBySn.get(targetSn);
    if (!targetCat) continue;

    if (targetCat.online === 0) {
      const key = `offline:${rawHref}`;
      if (!seen.has(key)) {
        seen.add(key);
        issues.push({
          code: 'OFFLINE_ARTICLE_LINK_CATEGORY',
          href: rawHref,
          message: `链接 ${rawHref} 指向已下线栏目「${targetCat.categoryName || targetSn}」(${targetSn})。`,
        });
      }
      continue;
    }

    const chain = buildCategoryChain(targetSn, catBySn);
    const exp1 = chain[0] || '0';
    const exp2 = chain[1] || '0';
    const exp3 = chain[2] || '0';
    if (l1 !== exp1 || l2 !== exp2 || l3 !== exp3) {
      const suffix = siteId ? `?siteId=${siteId}` : '';
      const suggested = `/article/${exp1}_${exp2}_${exp3}_${articleId}.html${suffix}`;
      const key = `hier:${rawHref}`;
      if (!seen.has(key)) {
        seen.add(key);
        issues.push({
          code: 'INVALID_ARTICLE_LINK_HIERARCHY',
          href: rawHref,
          suggested,
          message: `链接 ${rawHref} 缺少完整三级栏目路径（前台路由将无法跳转或丢失侧栏），请改为 ${suggested}`,
        });
      }
    }
    if (issues.length >= 10) break;
  }
  return { ok: issues.length === 0, issues };
}

export function collectQueryableDescendants(childrenByParent, parentSn) {
  const out = [];
  const queue = [...(childrenByParent.get(String(parentSn)) || [])];
  const seen = new Set();
  while (queue.length && out.length < 15) {
    const node = queue.shift();
    const sn = String(node?.categorySn ?? '');
    if (!sn || seen.has(sn)) continue;
    seen.add(sn);
    if (node.online !== 0 && Number(node.isList) !== 2) {
      out.push({ sn, name: String(node.categoryName || '') });
    }
    const kids = childrenByParent.get(sn) || [];
    queue.push(...kids);
  }
  return out;
}

export function collectNavCategorySns(navRows = []) {
  const set = new Set();
  function walk(rows) {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      const sn = String(row?.categorySn ?? '').trim();
      if (sn) set.add(sn);
      if (Array.isArray(row?.children)) walk(row.children);
    }
  }
  walk(navRows);
  return set;
}

function projectNavTree(rows = []) {
  if (!Array.isArray(rows)) return [];
  return rows.map(row => {
    const children = projectNavTree(row?.children);
    return {
      sn: String(row?.categorySn ?? ''),
      name: String(row?.categoryName || row?.originName || ''),
      ...(children.length ? { children } : {}),
    };
  }).filter(n => n.sn);
}

function inferLayoutHint(metrics) {
  if (!metrics || metrics.articleCount === 0) return 'empty';
  if (metrics.coverRate >= 0.7) return 'featured-photo-grid';
  if (metrics.coverRate > 0) return 'split-featured-plus-list';
  if (metrics.avgTitleLen <= 24) return 'compact-two-column-list';
  return 'text-dense-notice-board';
}

export function computeLeafMetrics(articles = [], totalCount = 0) {
  const rows = Array.isArray(articles) ? articles : [];
  let coverCount = 0;
  let forewordCount = 0;
  let titleLenSum = 0;
  let latestDate = '';
  let sampleCover = '';
  let sampleTitle = '';

  for (const r of rows) {
    const title = String(r?.title || '').trim();
    titleLenSum += title.length;
    if (title && !sampleTitle) {
      sampleTitle = title.length > 28 ? `${title.slice(0, 27)}…` : title;
    }
    const thumb = typeof r?.thumbImg === 'string' ? r.thumbImg.trim() : '';
    if (/^https?:\/\//i.test(thumb)) {
      coverCount++;
      if (!sampleCover) sampleCover = thumb;
    }
    const foreword = String(r?.foreword || r?.summary || '').trim();
    if (foreword) forewordCount++;
    const dt = String(r?.publishTime || r?.createTime || '').trim().slice(0, 10);
    if (dt && dt > latestDate) latestDate = dt;
  }

  const count = Number.isFinite(Number(totalCount)) ? Number(totalCount) : rows.length;
  const coverRate = rows.length ? Math.round((coverCount / rows.length) * 100) / 100 : 0;
  const forewordRate = rows.length ? Math.round((forewordCount / rows.length) * 100) / 100 : 0;
  const avgTitleLen = rows.length ? Math.round(titleLenSum / rows.length) : 0;
  const metrics = {
    articleCount: count,
    coverRate,
    forewordRate,
    avgTitleLen,
    ...(latestDate ? { latestDate } : {}),
    ...(sampleTitle ? { sampleTitle } : {}),
    ...(sampleCover ? { sampleCover } : {}),
  };
  metrics.layoutHint = inferLayoutHint(metrics);
  return metrics;
}

export function buildDesignProjection({
  identity,
  site,
  previewUrls,
  globalSetting,
  headSetting,
  footSetting,
  navigation,
  readReceipts,
  modules,
  categories,
  slides,
  sampledStats,
  coverage,
  guide,
}) {
  const childrenMap = new Map();
  for (const c of categories) {
    const p = String(c.parentSn ?? '0');
    if (!childrenMap.has(p)) childrenMap.set(p, []);
    childrenMap.get(p).push(c);
  }

  const siteIdStr = String(site?.id ?? '').trim();
  const roots = categories.filter(c => String(c.parentSn ?? '0') === '0');
  const seen = new Set();
  function toTree(nodes, ancestorSns = []) {
    const out = [];
    for (const c of nodes) {
      const sn = String(c.categorySn);
      if (seen.has(sn)) continue;
      seen.add(sn);
      const chain = [...ancestorSns, sn];
      const kids = toTree(childrenMap.get(sn) || [], chain);
      const isListNum = c.isList !== undefined && c.isList !== null ? Number(c.isList) : null;
      const kind = isListNum === 2 ? 'container' : (isListNum === 0 ? 'single_page' : 'list');
      const queryable = c.online !== 0 && isListNum !== 2;
      const stats = sampledStats.get(sn);
      const routes = queryable
        ? buildCategoryRouteUrls(chain, siteIdStr, { includeDetail: false })
        : {};
      const node = {
        sn,
        name: String(c.categoryName || ''),
        ...(kind !== 'list' ? { kind } : {}),
        ...(!queryable ? { queryable: false } : {}),
        ...(c.online === 0 ? { online: 0 } : {}),
        ...routes,
        ...(stats || {}),
        ...(kids.length ? { children: kids } : {}),
      };
      out.push(node);
    }
    return out;
  }

  const categoryTree = toTree(roots, []);
  const slideCovers = (slides?.rows || [])
    .map(r => r?.imgUrl || r?.slideImg || r?.thumbImg || r?.img || '')
    .filter(u => typeof u === 'string' && /^https?:\/\//i.test(u))
    .slice(0, 5);

  const visualContext = {
    global: globalSetting == null
      ? { isNull: true }
      : {
        isNull: false,
        themeColor: globalSetting.themeColor || '',
        themeWidth: globalSetting.themeWidth ?? 1200,
        titleStyle: globalSetting.titleStyle ?? 1,
        ...(globalSetting.globalBgImg ? { globalBgImg: globalSetting.globalBgImg } : {}),
      },
    head: headSetting == null
      ? { isNull: true }
      : {
        isNull: false,
        logo: headSetting.logo || '',
        logoHeight: headSetting.logoHeight || null,
        logoAlign: headSetting.logoAlign || null,
        logoOffsetX: headSetting.logoOffsetX || null,
        navType: headSetting.navType ?? 1,
        headHeight: headSetting.headHeight ?? 50,
        ...(headSetting.bgColor ? { bgColor: headSetting.bgColor } : {}),
        ...(headSetting.fontColor ? { fontColor: headSetting.fontColor } : {}),
        ...(headSetting.bgImg ? { bgImg: headSetting.bgImg } : {}),
      },
    foot: footSetting == null
      ? { isNull: true }
      : {
        isNull: false,
        botType: footSetting.botType ?? 1,
        ...(footSetting.bgColor ? { bgColor: footSetting.bgColor } : {}),
        ...(footSetting.recordNo ? { recordNo: footSetting.recordNo } : {}),
        hasContact: Boolean(footSetting.mobile || footSetting.email || footSetting.address),
        hasQrCode: Boolean(footSetting.qrCode || footSetting.minaCode || footSetting.videoQrCode || footSetting.tikTokQrCode),
        ...Object.fromEntries(['customerContent', 'showContact', ...(footSetting.showContact === false ? [] : ['mobile', 'fax', 'address', 'email']), 'qrCode', 'qrCodeTitle',
          'minaCode', 'minaCodeTitle', 'videoQrCode', 'videoQrCodeTitle', 'tikTokQrCode', 'tikTokQrCodeTitle']
          .filter(key => footSetting[key] || footSetting[key] === false).map(key => [key, footSetting[key]])),
      },
    slides: { total: slides?.total ?? 0, covers: slideCovers },
  };

  const existingModules = (modules || []).map(m => ({
    id: String(m.id),
    parentId: String(m.parentId ?? '0'),
    showType: Number(m.showType),
    ...(m.online !== undefined ? { online: m.online } : {}),
    ...(m.settings?.widthType !== undefined ? { widthType: m.settings.widthType } : {}),
    ...(m.settings?.moduleWidth ? { moduleWidth: m.settings.moduleWidth } : {}),
    ...(m.settings?.title ? { title: m.settings.title } : {}),
    ...(m.settings?.categorySn ? { categorySn: m.settings.categorySn } : {}),
    ...(m.settings?.html ? { html: m.settings.html } : {}),
    ...(Array.isArray(m.settings?.xhyDataSources) && m.settings.xhyDataSources.length
      ? { dataSourceUrls: m.settings.xhyDataSources.map(d => String(d?.url || '')).filter(Boolean) }
      : {}),
  }));

  return {
    ok: true,
    view: 'design',
    identity,
    site: { id: String(site.id), name: site.name || site.siteName || '', domain: site.domain || '' },
    previewUrls,
    visualContext,
    navigation: projectNavTree(navigation),
    categoryTree,
    existingModules,
    readReceipts,
    coverage,
    ...(guide ? { guide } : {}),
  };
}

// Executed inside Playwright browser page context during workflow.site.preview.
export function evaluatePageAuditInBrowser() {
  const imgs = Array.from(document.querySelectorAll('img'));
  const brokenImages = imgs
    .filter(img => img.src && img.complete && img.naturalWidth === 0)
    .map(img => img.src.startsWith('data:') ? '内嵌图片' : img.src)
    .slice(0, 10);

  const distortedImages = [];
  for (const img of imgs) {
    if (!img.src || img.src.startsWith('data:image/svg') || /\.svg(\?|$)/i.test(img.src)) continue;
    if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) continue;
    const r = img.getBoundingClientRect();
    if (r.width < 48 || r.height < 48) continue;
    const style = window.getComputedStyle(img);
    if (['cover', 'contain', 'scale-down'].includes(style.objectFit)) continue;
    const natRatio = img.naturalWidth / img.naturalHeight;
    const renRatio = r.width / r.height;
    const ratioDiff = Math.max(natRatio / renRatio, renRatio / natRatio);
    if (ratioDiff > 2.0) {
      distortedImages.push({
        src: img.src.startsWith('data:') ? '内嵌图片' : img.src.slice(0, 120),
        ratioDiff: Math.round(ratioDiff * 10) / 10,
        objectFit: style.objectFit || 'fill',
      });
      if (distortedImages.length >= 5) break;
    }
  }

  const isVisible = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const topVisible = selector => {
    const visible = Array.from(document.querySelectorAll(selector)).filter(isVisible);
    return visible.filter(el => !visible.some(other => other !== el && other.contains(el)));
  };
  const headerCount = topVisible('header, .header, .nav-top-wrap, .mobile-nav-bar, .web-header, .site-header, .page-header').length;
  const footers = topVisible('footer, .footer, .web-footer, .site-footer, .page-footer');
  const footerCount = footers.length;
  // C18: check the rendered link and line on both desktop and narrow screens.
  const footerText = footers.map(el => el.innerText).join('').replace(/\s/g, '');
  const creditLinks = footers.flatMap(el => Array.from(el.querySelectorAll('a'))).filter(a =>
    a.innerText?.trim() === '协会易' && a.href === 'https://www.xiehuiyi.com/' &&
    a.parentElement.innerText.replace(/\s/g, '').includes('本站由协会易提供技术支持') &&
    a.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && isVisible(a) && getComputedStyle(a).pointerEvents !== 'none');
  const footerCredit = footerText.split('本站由协会易提供技术支持').length === 2 && creditLinks.length === 1;

  const clientWidth = document.documentElement?.clientWidth || window.innerWidth;
  const scrollWidth = document.documentElement?.scrollWidth || window.innerWidth;
  const scrollHeight = document.documentElement?.scrollHeight || window.innerHeight;

  const overflowElements = [];
  if (scrollWidth > clientWidth + 4) {
    const candidates = [];
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('.sr-platform')) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const overRight = r.right - clientWidth;
      if (overRight > 2 || r.left < -2) {
        const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
        candidates.push({
          selector: `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}`,
          width: Math.round(r.width),
          overflowPx: Math.round(Math.max(overRight, -r.left)),
          area: r.width * r.height,
        });
      }
    }
    candidates.sort((a, b) => b.overflowPx - a.overflowPx || a.area - b.area);
    const seenSel = new Set();
    for (const item of candidates) {
      if (seenSel.has(item.selector)) continue;
      seenSel.add(item.selector);
      overflowElements.push({ selector: item.selector, width: item.width, overflowPx: item.overflowPx });
      if (overflowElements.length >= 5) break;
    }
  }

  const navItems = Array.from(document.querySelectorAll('.header .nav-box > .nav-item, .nav-wrap .nav-item, .nav-box .nav-list > *, nav > ul > li, .pc-nav .nav-item'))
    .filter(el => isVisible(el) && (!el.classList.contains('nav-item') || el.querySelector('.nav-title, a')));
  let navWrap = { itemCount: navItems.length, wrapped: false, topSpreadPx: 0 };
  if (navItems.length >= 2) {
    const rects = navItems.map(el => el.getBoundingClientRect());
    const tops = rects.map(r => r.top);
    const bottoms = rects.map(r => r.bottom);
    const maxTop = Math.max(...tops);
    const minTop = Math.min(...tops);
    const minBottom = Math.min(...bottoms);
    const spread = Math.round(maxTop - minTop);
    // True multi-row wrap: at least one nav item starts near/below the bottom of another item (not merely vertically centered).
    const wrapped = spread > 12 && maxTop >= minBottom - 4;
    navWrap = { itemCount: navItems.length, wrapped, topSpreadPx: spread };
  }

  const moduleAnomalies = [];
  const moduleWraps = Array.from(document.querySelectorAll('.module-box, .module-wrap'));
  const seenWrap = new Set();
  for (const box of moduleWraps) {
    const target = box.classList.contains('module-box') ? (box.querySelector('.module-wrap') || box) : box;
    if (seenWrap.has(target) || target.closest('.sr-platform')) continue;
    seenWrap.add(target);
    const isCustom100 = target.classList.contains('module-wrap');
    if (isCustom100 && target.querySelector('.module100-invalid')) {
      moduleAnomalies.push({ level: 'P0', reason: '自定义模块模板配置有误(.module100-invalid)' });
      continue;
    }
    const r = target.getBoundingClientRect();
    const textLen = (target.innerText || '').trim().length;
    const mediaCount = target.querySelectorAll('img, svg, video').length;
    if (isCustom100 && (r.height === 0 || (textLen < (target.hasAttribute('data-draft') ? 1 : 10) && mediaCount === 0))) {
      moduleAnomalies.push({ level: 'P0', reason: `自定义模块空渲染或高度为0(height=${Math.round(r.height)}, textLen=${textLen})` });
    } else if (clientWidth >= 1024 && r.height > 2400) {
      moduleAnomalies.push({ level: 'info', reason: `单模块桌面高度偏高(${Math.round(r.height)}px)` });
    }
    if (moduleAnomalies.length >= 8) break;
  }

  const smallTextSamples = [];
  let smallTextCount = 0;
  for (const el of document.querySelectorAll('.module-wrap p, .module-wrap span, .module-wrap a, .module-wrap li, .module-wrap div')) {
    if (el.closest('.sr-platform')) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const hasDirectText = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim().length >= 4);
    if (!hasDirectText) continue;
    const fsPx = parseFloat(window.getComputedStyle(el).fontSize || '14');
    if (Number.isFinite(fsPx) && fsPx < 12) {
      smallTextCount++;
      if (smallTextSamples.length < 3) {
        smallTextSamples.push({ text: (el.textContent || '').trim().slice(0, 24), fontSize: Math.round(fsPx * 10) / 10 });
      }
    }
  }

  const links = Array.from(document.querySelectorAll('a[href]'))
    .map(a => ({ href: a.href, text: (a.textContent || '').trim().slice(0, 40) }))
    .filter(a => a.href && !a.href.startsWith('javascript:'))
    .slice(0, 120);

  return {
    title: document.title || '',
    textLength: (document.body?.innerText || '').trim().length,
    scrollWidth,
    clientWidth,
    scrollHeight,
    brokenImages,
    distortedImages,
    overflowElements,
    navWrap,
    moduleAnomalies,
    smallTextCount,
    smallTextSamples,
    headerCount,
    footerCount,
    footerCredit,
    links,
  };
}

export function classifyPageAudit({ pageSpec, width, httpStatus, loadError, dom, requireCredit = false, consoleErrors = [], failedRequests = [], apiFailures = [] }) {
  const overflowPx = Math.max(0, Number(dom.scrollWidth || 0) - Number(dom.clientWidth || 0));
  const p0 = [];
  const p1 = [];
  const info = [];

  if (loadError) p0.push(`加载失败: ${loadError}`);
  if (httpStatus && httpStatus >= 400) p0.push(`HTTP ${httpStatus}`);
  if (!loadError && dom.textLength < 20 && pageSpec.kind !== 'draft') p0.push('页面正文内容过少或空白');
  if (dom.brokenImages?.length) p0.push(`存在 ${dom.brokenImages.length} 张断图`);
  if (overflowPx > 4) {
    const topEl = dom.overflowElements?.[0];
    p0.push(`存在 ${overflowPx}px 水平溢出${topEl ? `（${topEl.selector} 宽 ${topEl.width}px）` : ''}`);
  }
  if (dom.headerCount > 1) p0.push(`检测到 ${dom.headerCount} 个可见页头区域（请确认是否重复）`);
  if (dom.footerCount > 1) p0.push(`检测到 ${dom.footerCount} 个可见页尾区域（请确认是否重复）`);
  if (requireCredit && !dom.footerCredit) p0.push('页脚须显示一次“本站由协会易提供技术支持”，协会易须链接到 https://www.xiehuiyi.com/。可用 <!--xhy-support--> 定位署名。');
  for (const af of apiFailures) {
    p0.push(af.emptyList
      ? `数据源返回空列表: ${af.url}`
      : `数据源异常(${af.errno ?? `HTTP ${af.status}`}): ${af.url}`);
  }
  for (const ma of dom.moduleAnomalies || []) {
    if (ma.level === 'P0') p0.push(ma.reason);
    else info.push(ma.reason);
  }

  if (dom.navWrap?.wrapped) {
    p1.push(`主导航发生换行（${dom.navWrap.itemCount} 项，纵向跨度 ${dom.navWrap.topSpreadPx}px）`);
  }
  if (dom.distortedImages?.length) {
    p1.push(`存在 ${dom.distortedImages.length} 张比例失真图片（建议设置 object-fit: cover）`);
  }
  if ((dom.smallTextCount || 0) > 0) {
    p1.push(`模块内存在 ${dom.smallTextCount} 处小于 12px 的正文字号`);
  }
  if (consoleErrors.length) p1.push(`存在 ${consoleErrors.length} 条控制台错误`);
  if (failedRequests.length) p1.push(`存在 ${failedRequests.length} 个失败网络请求`);

  const tag = `[${pageSpec.key}@${width}px]`;
  const taggedP0 = p0.map(m => `${tag}[P0] ${m}`);
  const taggedP1 = p1.map(m => `${tag}[P1] ${m}`);
  return {
    overflowPx,
    findings: { p0, p1, info },
    taggedP0,
    taggedP1,
    pageIssues: [...p0.map(m => `[P0] ${m}`), ...p1.map(m => `[P1] ${m}`)],
  };
}
