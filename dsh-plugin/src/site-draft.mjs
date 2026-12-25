import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { parseFragment, serialize } from 'parse5';
import { elements } from './site-artwork.mjs';
import { renderTemplate } from './site-template.mjs';
import { classifyPageAudit, evaluatePageAuditInBrowser, extractArticleListSns, runWithConcurrency } from './site-helpers.mjs';

const escape = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const px = (value, fallback) => Number(value) > 0 ? Number(value) : fallback;
const color = (value, fallback) => /^#[\da-f]{3,8}$/i.test(value) ? value : fallback;
const publicFields = ['id', 'name', 'title', 'foreword', 'summary', 'thumbImg', 'publishTime', 'createTime', 'categorySn', 'categoryName', 'startTime', 'endTime', 'cover', 'coverImg', 'logo'];

// C4, C6, C10: use scoped reads and only pass public display fields to templates.
async function sampleSource(ds, read, samples) {
  const parsed = extractArticleListSns(ds.url);
  const url = new URL(ds.url, 'https://pcweb.xiehuiyi.com');
  const size = Math.min(40, Math.max(1, Number(url.searchParams.get('size') || url.searchParams.get('limit')) || 8));
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  let rows;
  if (parsed.isArticleList && parsed.sns.length) {
    const lists = await runWithConcurrency(parsed.sns, 4, sn => read('infoApp.article.list', { categorySn: sn, page, size, publishStatus: 1 }));
    rows = lists.flatMap(data => data?.list || []);
    if (lists.length > 1) rows.sort((a, b) => String(b.publishTime || '').localeCompare(String(a.publishTime || '')));
  } else if (ds.url.startsWith('/pcWeb/activity/list')) {
    rows = (await read('activity.list', { page, limit: size, publishStatus: 1 }))?.list;
  } else if (ds.url.startsWith('/pcWeb/chamber/branchList')) {
    const data = await read('chamber_branch.listWithOutSettledChamber', {});
    rows = Array.isArray(data) ? data : data?.list;
  } else {
    if (!Object.hasOwn(samples, ds.key) || !Array.isArray(samples[ds.key])) {
      throw new Error(`本地不调用外部数据源，请在该模块 previewData.${ds.key} 提供公开展示样本数组。`);
    }
    return samples[ds.key];
  }
  return (rows || []).slice(0, size).map(row => Object.fromEntries(publicFields
    .filter(key => ['string', 'number', 'boolean'].includes(typeof row[key]))
    .map(key => [key, row[key]])));
}

function projectedModules(plan) {
  const { currentModules, preparedModules, keepIds, replace, projectedOrderByParent } = plan;
  const updates = new Map(preparedModules.filter(m => m.id).map(m => [m.id, m]));
  const newBySlot = new Map(preparedModules.filter(m => !m.id).map(m => [m.slotKey, m]));
  const existingMap = new Map();
  // C10: preserve moduleStatusChanges online override even when the same module is also updated in preparedModules.
  const old = currentModules.filter(m => !replace || keepIds.includes(m.id)).map(m => {
    const item = updates.has(m.id)
      ? { ...updates.get(m.id), online: m.online }
      : { ...m.settings, id: m.id, parentId: m.parentId, online: m.online, existing: true, type: m.showType };
    existingMap.set(String(m.id), item);
    return item;
  });
  if (projectedOrderByParent && typeof projectedOrderByParent === 'object') {
    const ordered = [];
    const seen = new Set();
    for (const keys of Object.values(projectedOrderByParent)) {
      for (const key of keys) {
        if (seen.has(key)) continue;
        if (key.startsWith('__slot:')) {
          const mod = newBySlot.get(key.slice(7));
          if (mod) { ordered.push(mod); seen.add(key); }
        } else {
          const mod = existingMap.get(key);
          if (mod) { ordered.push(mod); seen.add(key); }
        }
      }
    }
    for (const m of old) if (!seen.has(String(m.id))) ordered.push(m);
    for (const m of preparedModules) if (!m.id && !seen.has(`__slot:${m.slotKey}`)) ordered.push(m);
    return ordered;
  }
  return [...old, ...preparedModules.filter(m => !m.id)];
}

async function draftMarkup(plan, { http, fetcher, isCustomHtmlUrl }, notes, problems) {
  const { target, site, settings, navigation, categories } = plan;
  const { global = {}, head = {}, foot = {} } = settings;
  const cache = new Map();
  async function read(op, params) {
    const key = JSON.stringify([op, params]);
    if (!cache.has(key)) cache.set(key, http.executeRead({ op, ...target, params: { shId: target.shId, ...params } }).then(res => res.data));
    return cache.get(key);
  }
  async function source(text) {
    if (!isCustomHtmlUrl(text, target.shId)) return text;
    const res = await fetcher(text, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error('读取当前协会已上传的模板失败。');
    return res.text();
  }
  const NATIVE_TYPE_LABELS = { 0: '容器', 1: '首页轮播', 2: '日期块文章列表', 3: '文字列表', 4: '图文列表', 5: '图文轮播列表', 8: '会刊', 9: '广告图', 10: '风采轮播', 11: '快捷入口', 19: '富文本' };
  const names = new Map(categories.map(c => [String(c.categorySn), c.categoryName]));
  const modules = projectedModules(plan);
  const renderedSlots = new Set();
  async function piece(mod) {
    const label = mod.slotKey || `模块 ${mod.id}`;
    const showType = mod.existing ? mod.type : (mod.showType ?? 100);
    const width = /^\d+(\.\d+)?%$/.test(mod.moduleWidth) ? mod.moduleWidth : '100%';
    const style = `width:${width};max-width:${Number(mod.widthType) === 1 ? '100%' : 'var(--draft-width)'}`;
    // C10: hide offline modules in preview whether untouched or edited simultaneously via preparedModules + moduleStatusChanges.
    if (Number(mod.online) === 0) {
      if (!mod.existing && mod.slotKey) renderedSlots.add(mod.slotKey);
      return '';
    }
    if (showType === 0) {
      if (!mod.existing && mod.slotKey) renderedSlots.add(mod.slotKey);
      return `<div class="draft-container" data-draft="${escape(label)}" style="${style}">${await group(mod.id || null, mod.existing ? null : mod.slotKey)}</div>`;
    }
    let content = '';
    try {
      if (showType !== 100 && !(mod.existing && showType === 19)) {
        const typeLabel = NATIVE_TYPE_LABELS[showType] ? `${NATIVE_TYPE_LABELS[showType]}(showType=${showType})` : `showType=${showType}`;
        if (mod.existing) {
          notes.add('保留的原生模块仅标出位置，实际尺寸和交互以写后复核为准。');
          content = `<div class="draft-native">${escape(mod.title || label)} · 原生模块 ${escape(typeLabel)}</div>`;
        } else {
          notes.add('原生模块在本地预览仅标出位置与绑定摘要，实际样式与交互以写后 workflow.site.preview 复核为准。');
          const ns = mod.nativeSettings || {};
          const title = ns.title || label;
          const rawSns = [ns.categorySn, ...(Array.isArray(ns.categorySns) ? ns.categorySns : String(ns.categorySns || '').split(','))]
            .map(s => String(s ?? '').trim())
            .filter(Boolean);
          const catSummary = rawSns.length
            ? ` · 栏目：${[...new Set(rawSns)].map(sn => names.get(sn) || sn).join('、')}`
            : '';
          content = `<div class="draft-native">${escape(title)} · 原生模块 ${escape(typeLabel)}${escape(catSummary)}</div>`;
          if (mod.slotKey) renderedSlots.add(mod.slotKey);
        }
      } else {
        const html = await source(mod.existing ? mod.html : mod.htmlText);
        if (!html || /^https?:\/\/\S+$/i.test(html)) throw new Error('未能读取模块正文。');
        const data = Object.create(null);
        for (const ds of mod.xhyDataSources || []) {
          const rows = await sampleSource(ds, read, mod.previewData || {});
          if (!rows.length) throw new Error(`数据源 ${ds.key} 没有展示内容。`);
          data[ds.key] = rows;
        }
        content = renderTemplate(html, data);
        if (!mod.existing && mod.slotKey) renderedSlots.add(mod.slotKey);
      }
    } catch (err) {
      if (!mod.existing) throw new Error(`${label} 本地预览失败。${err.message}`);
      notes.add(`${label} 保留原样，本地仅标出位置。`);
      content = `<div class="draft-native">${escape(label)} · 保留原样</div>`;
    }
    return `<div class="${mod.existing ? 'draft-existing' : 'module-wrap'}" data-draft="${escape(label)}" style="${style}">${content}</div>`;
  }
  async function group(parentId, parentSlotKey = null) {
    const children = parentSlotKey
      ? modules.filter(m => m.parentSlotKey === parentSlotKey || (parentId && m.parentId === parentId))
      : modules.filter(m => !m.parentSlotKey && m.parentId === parentId);
    return (await runWithConcurrency(children, 4, piece)).join('');
  }

  const body = await group('0');
  for (const mod of plan.preparedModules) {
    if (!renderedSlots.has(mod.slotKey)) problems.add(`${mod.slotKey} 未能展示，请检查父容器是否可见。`);
  }
  const nav = navigation.map(n => `<li>${escape(n.categoryName || names.get(String(n.categorySn)) || n.categorySn)}</li>`).join('');
  const name = escape(site.name || site.siteName);
  const logo = head.logo ? `<img alt="" src="${escape(head.logo)}">` : '';
  // C10, C11: mirror the console's height allowance and proportional width limits.
  const headHeight = px(head.headHeight, 50);
  const singleRow = Number(head.navType ?? 1) === 1;
  const logoHeight = Math.min(px(head.logoHeight, singleRow ? Math.round(headHeight * .6) : 70), Math.max(24, headHeight - 16));
  const themeWidth = px(global.themeWidth, 1200);
  const contentWidth = themeWidth <= 100 ? themeWidth + 'vw' : themeWidth + 'px';
  const logoWidth = singleRow ? '560px' : `max(0px, calc(${contentWidth} - 241px))`;
  const logoLeft = head.logoAlign === 2 ? '24px' : head.logoAlign === 1
    ? `max(${singleRow ? 40 : 0}px, (100% - ${contentWidth}) / 2)` : '16px';
  const contact = foot.showContact === false ? [] : [foot.address, foot.mobile, foot.email];
  const codes = ['qrCode', 'minaCode', 'videoQrCode', 'tikTokQrCode'].filter(k => foot[k])
    .map(k => `<figure><img src="${escape(foot[k])}" width="100" height="100" alt=""><figcaption>${escape(foot[k + 'Title'])}</figcaption></figure>`).join('');
  const customFoot = foot.botType === 5;
  const legal = [foot.zhCopyright, foot.copyright, foot.recordNo, foot.policeNo].filter(Boolean).map(escape).join('　');
  const footer = customFoot
    ? renderTemplate(plan.changes.foot?.footerHtml ?? await source(foot.customerContent), {}, { footer: true })
      + (legal ? `<div style="text-align:center;padding:12px">${legal}</div>` : '')
    : codes + [...contact.filter(Boolean).map(escape), legal].filter(Boolean).join('　');
  let spacing = 10;
  try { spacing = Math.max(0, Number(JSON.parse(global.moduleStyle).verticalSpacing) || 0); } catch {}
  const shell = `${global.globalBgImg ? `<img class="draft-bg" src="${escape(global.globalBgImg)}" alt="">` : ''}<header>${head.bgImg ? `<img class="draft-bg" src="${escape(head.bgImg)}" alt="">` : ''}<div>${logo}${name}</div></header>
    ${nav ? `<nav><ul>${nav}</ul></nav>` : ''}<main>${body}</main>${footer ? `<footer>${footer}</footer>` : ''}`;
  const staticPage = await embedImages(shell, fetcher, problems);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${name} · 本地预览</title>
<style>
:root{--draft-width:${px(global.themeWidth, 1200)}px}
*{box-sizing:border-box}body{margin:0;font:16px/1.6 "Microsoft YaHei","PingFang SC",sans-serif;color:#172536}a{color:inherit;text-decoration:none}
body>header{background:${color(head.bgColor, '#fff')};color:${color(head.fontColor, '#172536')};position:relative}
body>header>div,body>nav>ul{max-width:var(--draft-width);margin:auto;padding:0 16px;display:flex;align-items:center;gap:16px;position:relative}
body>header>div{min-height:${headHeight}px;font-size:clamp(18px,2.5vw,26px);font-weight:bold;${logo && head.logoAlign ? `max-width:none;padding-left:${logoLeft}` : ''}}
body>header>div img{max-width:min(100%,${logoWidth});height:${logoHeight}px;object-fit:contain;object-position:left center;transform:translateX(${head.logoAlign ? Number(head.logoOffsetX) || 0 : 0}px)}
.draft-bg{position:absolute;width:100%;height:100%;object-fit:cover}
body>.draft-bg{position:fixed;z-index:-1}
body>nav{background:${color(global.themeColor, '#255468')};color:white}
body>nav>ul{list-style:none;flex-wrap:wrap;column-gap:clamp(16px,3vw,48px);font-size:${px(head.navFontSize,16)}px;min-height:48px}
body>main,.draft-container{display:flex;align-items:flex-start;justify-content:center;flex-wrap:wrap;row-gap:${spacing}px}
body>footer{font-size:14px;${customFoot ? `background:white;border-top:3px solid ${color(global.themeColor, '#255468')}` : `background:${color(foot.bgColor, '#f3f5f7')};text-align:center;padding:24px 12px`}}
body>footer>figure{display:inline-block;margin:10px;vertical-align:middle}
.draft-native{text-align:center;padding:24px;background:#eef1f2;color:#566571}
@media(max-width:640px){body>nav>ul{overflow:auto;flex-wrap:nowrap;white-space:nowrap;font-size:14px;gap:12px;padding:0 12px;min-height:42px}}
</style></head><body>${staticPage}</body></html>`;
}

// C6, C10: no browser requests, session headers or executable code in the saved preview.
async function embedImages(html, fetcher, problems) {
  const fragment = parseFragment(html);
  const jobs = new Map();
  const replace = (url, put) => {
    if (!url || url.startsWith('#') || url.startsWith('data:image/')) return;
    if (!jobs.has(url)) jobs.set(url, []);
    jobs.get(url).push(put);
  };
  for (const node of elements(fragment)) {
    const src = node.attrs.find(a => a.name === 'src');
    if (node.tagName === 'img' && src) replace(src.value, value => { src.value = value; });
    const css = node.tagName === 'style' ? node.childNodes[0] : node.attrs.find(a => a.name === 'style');
    for (const match of (css?.value || '').matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi)) {
      replace(match[1], value => { css.value = css.value.replaceAll(match[0], `url("${value}")`); });
    }
  }
  await runWithConcurrency([...jobs], 6, async ([url, setters]) => {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' || u.username || u.password || u.port ||
          !/^(?:file\.xiehuiyi\.com|(?:[\w-]+\.)*shanghuiyidisk\.com)$/i.test(u.hostname)) throw new Error();
      const response = await fetcher(u.href, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000) });
      const mime = response.headers.get('content-type')?.split(';')[0];
      if (!response.ok || !/^image\/[\w+.-]+$/i.test(mime)) throw new Error();
      const value = `data:${mime};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`;
      for (const set of setters) set(value);
    } catch {
      problems.add('有图片无法嵌入本地预览，请检查协会图片链接或改用内联 SVG。');
      for (const set of setters) set('');
    }
  });
  return serialize(fragment);
}

async function captureDraft(plan, options, localPreviewId) {
  const notes = new Set(['页头、导航和页尾为本地近似布局，动态内容使用抽样，写后须在官网复核。']);
  const problems = new Set();
  const html = await draftMarkup(plan, options, notes, problems);
  const screenshotDir = path.join(options.stateDir, 'site-drafts', localPreviewId);
  fs.mkdirSync(screenshotDir, { recursive: true });
  const htmlPath = path.join(screenshotDir, 'index.html');
  fs.writeFileSync(htmlPath, html, { mode: 0o600 });
  const screenshots = [];
  const p0 = [...problems], p1 = [];
  const browser = await options.launch();
  try {
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, javaScriptEnabled: false, offline: true, reducedMotion: 'reduce' });
      try {
        const page = await context.newPage();
        await page.setContent(html, { waitUntil: 'load' });
        const dom = await page.evaluate(evaluatePageAuditInBrowser);
        const audit = classifyPageAudit({ pageSpec: { key: 'local', kind: 'draft' }, width, dom, requireCredit: Boolean(plan.changes.foot?.footerHtml) });
        p0.push(...audit.taggedP0);
        p1.push(...audit.taggedP1);
        const shot = async view => {
          const file = path.join(screenshotDir, `draft-${width}-${view}.png`);
          await page.screenshot({ path: file, fullPage: view === 'full', animations: 'disabled' });
          if (!fs.statSync(file).size) throw new Error('本地截图为空，请重新预览。');
          screenshots.push({ width, view, path: file });
        };
        if (width >= 1024) await shot('top');
        await shot('full');
        if (dom.scrollHeight > 1100) {
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await shot('footer');
        }
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
  return { htmlPath, screenshotDir, screenshots, notes: [...notes], auditSummary: { p0Count: p0.length, p1Count: p1.length, p0, p1 } };
}

function fingerprint(plan) {
  const json = JSON.stringify(plan, (_key, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]));
    }
    return value;
  });
  return createHash('sha256').update(json).digest('hex');
}

// C4, C5, C10: issue one review per target and consume it before uploading anything.
export function createDraftReviews(options) {
  const latest = new Map();
  const scope = (target, siteId) => JSON.stringify([target.shId, target.branchId, target.adminId, siteId]);
  function begin(target, siteId, previousDraftId) {
    const key = scope(target, siteId);
    const previous = previousDraftId && latest.get(key);
    if (previousDraftId && (previous?.id !== previousDraftId || !previous?.draft)) {
      throw new Error('未找到本站上一轮草稿，请使用最近的 draftId 或重新传完整草稿。');
    }
    const revision = { id: randomUUID(), draft: previous?.draft, round: (previous?.round || 0) + 1 };
    latest.set(key, revision);
    return revision;
  }
  function lookup(target, siteId, id) {
    const revision = latest.get(scope(target, siteId));
    return revision?.id === id && revision?.ready ? revision : null;
  }
  async function preview(revision, plan, draft) {
    const result = await captureDraft(plan, options, revision.id);
    const ready = result.auditSummary.p0Count === 0 && latest.get(scope(plan.target, plan.siteId)) === revision;
    Object.assign(revision, { ready, digest: fingerprint(plan), draft: structuredClone(draft) });
    return {
      ok: true, stage: 'local_preview', siteId: plan.siteId, ...result, readyForReview: ready,
      draftId: revision.id, round: revision.round,
      refine: '修改 htmlFile 或 svgFile 后，原协会和 siteId 加 previousDraftId=本轮 draftId 再调 local_preview 即可复拍。内联源码修改请重传草稿。',
      ...(ready ? { localPreviewId: revision.id, applyWorkflow: 'workflow.site.' + plan.kind } : {}),
      nextStep: ready
        ? `请亲自看桌面与窄屏截图，精修绘图、留白、标题和图文比例后重新 local_preview。只看效果或无法看图时停在草稿。确认无明显问题再调用 workflow.site.${plan.kind}，传原协会、siteId、localPreviewId 和 visualReview（具体看图结论），无需重传草稿。写后用 workflow.site.preview 复核。`
        : '当前版本不可写入。请查看最新一轮截图，修正 P0 问题并重新运行 workflow.site.local_preview。',
    };
  }
  function consume(plan, id, review) {
    const revision = lookup(plan.target, plan.siteId, id);
    if (!revision || revision.digest !== fingerprint(plan)) {
      return { ok: false, stage: 'review', code: 'LOCAL_PREVIEW_REQUIRED', message: '需要当前协会、身份和站点的最新草稿截图。请先以同样的草稿参数运行 workflow.site.local_preview，精修后重新截图。' };
    }
    if (typeof review !== 'string' || !review.trim()) {
      return { ok: false, stage: 'review', code: 'VISUAL_REVIEW_REQUIRED', message: '请先查看本轮桌面与窄屏截图，修正问题并复拍，传 visualReview 说明具体看图结论。' };
    }
    latest.delete(scope(plan.target, plan.siteId));
  }
  return { begin, preview, lookup, consume };
}

