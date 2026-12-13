import { createHash } from 'node:crypto';
import { parseFragment, serialize } from 'parse5';
import { readSafeHtmlFile } from './site-helpers.mjs';

export function* elements(node) {
  for (const child of node.childNodes || []) {
    if (!child.tagName) continue;
    yield child;
    yield* elements(child.content || child);
  }
}

function checkDrawing(node) {
  const name = node.tagName.toLowerCase();
  if (['script', 'foreignobject', 'iframe', 'object', 'embed', 'set', 'animate', 'animatemotion', 'animatetransform'].includes(name)) {
    throw new Error(`绘图不允许包含 <${name}>，动效请用模块内 CSS。`);
  }
  for (const { name, value } of node.attrs) {
    const external = [...value.matchAll(/url\(([^)]*)\)/gi)].some(match => !/^['"]?#[\w:.-]+['"]?$/.test(match[1].trim()));
    if (/^on|^srcdoc$/i.test(name) || (name === 'href' && !value.startsWith('#')) || external) {
      throw new Error('SVG 仅允许图内引用，不允许事件或外部资源。');
    }
  }
}

// C10: separate drawings may reuse gradient and clip identifiers in the same page.
function drawing(source, prefix) {
  const fragment = parseFragment(source.trim());
  const [root] = fragment.childNodes;
  if (fragment.childNodes.length !== 1 || root?.tagName !== 'svg' || !/<\/svg\s*>$/i.test(source.trim())) {
    throw new Error('每幅图请提供一个完整的 <svg>…</svg>。');
  }
  const box = root.attrs.find(a => a.name === 'viewBox')?.value.trim().split(/[\s,]+/).map(Number);
  if (box?.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) {
    throw new Error('请为 SVG 设置有效的 viewBox，方便窄屏等比缩放。');
  }
  const ids = new Set();
  const refs = new Set();
  function ref(id) {
    refs.add(id);
    return prefix + id;
  }
  for (const node of elements(fragment)) {
    checkDrawing(node);
    if (node.tagName === 'style') throw new Error('请将绘图样式放在模块根类名下，SVG 内使用 class 或行内样式。');
    for (const attr of node.attrs) {
      if (attr.name === 'id') {
        if (ids.has(attr.value)) throw new Error(`同一幅 SVG 中 id 重复：${attr.value}`);
        ids.add(attr.value);
        attr.value = prefix + attr.value;
      } else if (attr.name === 'href') {
        attr.value = '#' + ref(attr.value.slice(1));
      } else if (['aria-labelledby', 'aria-describedby'].includes(attr.name)) {
        attr.value = attr.value.split(/\s+/).map(ref).join(' ');
      } else {
        attr.value = attr.value.replace(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/gi, (_, id) => `url(#${ref(id)})`);
      }
    }
  }
  for (const id of refs) if (!ids.has(id)) throw new Error(`SVG 中引用的 #${id} 未定义。`);
  return serialize(fragment);
}

export function composeArtwork(html, artwork = {}, index, credRoot) {
  if (!artwork || typeof artwork !== 'object' || Array.isArray(artwork)) throw new Error('artwork 须为按图名组织的对象。');
  const used = new Set();
  let seq = 0;
  const result = html.replace(/<!--\s*xhy-art:([\w-]+)\s*-->/g, (_, key) => {
    if (!Object.hasOwn(artwork, key)) throw new Error(`未提供 artwork.${key} 的 SVG。`);
    const art = artwork[key];
    const svg = typeof art === 'string' ? art : readSafeHtmlFile(art?.svgFile, { svg: true, credRoot });
    used.add(key);
    const hash = createHash('sha256').update(html).update(svg).digest('hex').slice(0, 10);
    return drawing(svg, `xhy-${hash}-${index}-${seq++}-`);
  });
  for (const key of Object.keys(artwork)) {
    if (!used.has(key)) throw new Error(`请在模块 HTML 中放置 <!--xhy-art:${key}-->。`);
  }
  if (result.includes('<!--xhy-art:')) throw new Error('绘图位置标记无效，请使用 <!--xhy-art:图名-->，图名使用字母、数字、下划线或短横线。');
  if (/<svg\b/i.test(result)) {
    for (const node of elements(parseFragment(result))) {
      if (node.namespaceURI.endsWith('/svg')) checkDrawing(node);
    }
  }
  return result;
}
