import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { parseFragment } from 'parse5';
import { basename, extname } from 'node:path/posix';

const asset = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|tiff?|webp|mp[34]|m4[av]|mov|webm|ogg|wav|aac|flac|avi|wmv|pdf|docx?|xlsx?|pptx?|wps|et|csv|txt|zip|rar|7z)(?:[?#]|$)/i;
const mediaTags = new Set(['img', 'video', 'audio', 'source', 'track', 'embed', 'image', 'object', 'input']);
const cssUrl = /url\(\s*(?:(["'])(.*?)\1|([^)]*?))\s*\)/gi;

// C6: external article resources must not read local services, including via redirects.
const local = new BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.168.0.0', 16], ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10]]) {
  local.addSubnet(ip, bits, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}

async function download(url, fetcher, signal, redirects = 0) {
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || redirects > 10) throw new Error('C6');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const check = (address, family) => {
    if (local.check(address, family === 6 ? 'ipv6' : 'ipv4')) throw new Error('C6');
  };
  if (isIP(host)) check(host, isIP(host));
  let response;
  if (fetcher === fetch) {
    const { address, family } = await lookup(host);
    check(address, family);
    const get = url.protocol === 'https:' ? httpsGet : httpGet;
    const stream = await new Promise((resolve, reject) => {
      get(url, { signal, family, lookup: (_, options, cb) => cb(null, address, family) }, resolve).on('error', reject);
    });
    response = new Response(stream.statusCode === 200 ? stream : null, { status: stream.statusCode, headers: stream.headers });
    if (stream.statusCode !== 200) stream.resume();
  } else {
    response = await fetcher(url.href, { signal, redirect: 'manual' });
  }
  if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.has('location')) {
    return download(new URL(response.headers.get('location'), url), fetcher, signal, redirects + 1);
  }
  if (response.status !== 200) throw new Error('C12');
  return response;
}

async function rewriteHtml(html, transfer) {
  const edits = [];
  async function css(text) {
    let result = text;
    for (const match of [...text.matchAll(cssUrl)].reverse()) {
      const src = match[2] ?? match[3];
      const url = await transfer(src);
      if (url !== src) result = result.slice(0, match.index) + 'url(' + url + ')' + result.slice(match.index + match[0].length);
    }
    return result;
  }
  async function visit(node) {
    const tag = node.tagName;
    for (const { name, value, prefix } of node.attrs || []) {
      const key = prefix ? prefix + ':' + name : name;
      const loc = node.sourceCodeLocation?.attrs?.[key];
      if (!loc) continue;
      let next = value;
      if (name === 'style') next = await css(value);
      else if (name === 'srcset' || name === 'data-srcset') {
        for (const m of [...value.matchAll(/(?:^|,)\s*(data:[^\s]+|[^\s,]+)/gi)].reverse()) {
          const i = m.index + m[0].length - m[1].length;
          next = next.slice(0, i) + await transfer(m[1]) + next.slice(i + m[1].length);
        }
      } else if (['poster', 'background', 'data-poster'].includes(name)
        || (mediaTags.has(tag) && ['src', 'data-src', 'data-original', 'data-lazy-src'].includes(name))
        || (tag === 'object' && name === 'data') || (tag === 'image' && name === 'href')
        || (name === 'href' && tag === 'a' && (asset.test(value) || node.attrs.some(a => a.name === 'download')))
        || (tag === 'iframe' && name === 'src' && asset.test(value))) next = await transfer(value);
      if (next !== value) edits.push([loc, key + '="' + next.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"']);
    }
    if (node.nodeName === '#text' && node.parentNode.tagName === 'style') {
      const next = await css(node.value);
      if (next !== node.value) edits.push([node.sourceCodeLocation, next]);
    }
    for (const child of node.childNodes || []) await visit(child);
  }
  await visit(parseFragment(html, { sourceCodeLocationInfo: true }));
  for (const [loc, replacement] of edits.sort(([a], [b]) => b.startOffset - a.startOffset)) {
    html = html.slice(0, loc.startOffset) + replacement + html.slice(loc.endOffset);
  }
  return html;
}

export async function migrateArticleMedia(input, fetcher, upload, signal) {
  const params = { ...input };
  const base = [params.sourceUrl, params.url, params.remoteUrl, params.contentUrl]
    .find(value => typeof value === 'string' && /^https?:\/\//i.test(value) && !value.includes('<'));
  const timeout = () => signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000);
  delete params.sourceUrl;
  const cache = new Map();
  const media = { uploaded: 0, retained: 0 };

  async function transfer(original) {
    if (!original || /^\s*(?:#|data:|blob:|javascript:|mailto:|tel:)/i.test(original)) return original;
    signal?.throwIfAborted();
    let key = original;
    try {
      const url = new URL(original.startsWith('//') ? 'https:' + original : original, base);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return original;
      if (url.hostname === 'file.xiehuiyi.com' || url.href.startsWith('https://pcweb.shanghuiyidisk.com/shy/')) return original;
      const fragment = url.hash;
      url.hash = '';
      key = url.href;
      if (cache.has(key)) return cache.get(key) ? cache.get(key) + fragment : original;
      const res = await download(url, fetcher, timeout());
      const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      if (type === 'text/html' || type === 'application/json') throw new Error('C12');
      const bytes = Buffer.from(await res.arrayBuffer());
      if (!bytes.length) throw new Error('C12');
      let name = basename(url.pathname) || 'media';
      if (!extname(name) && /^(image|video|audio)\//.test(type)) name += '.' + type.split('/')[1].split('+')[0];
      signal?.throwIfAborted();
      const result = await upload(name, bytes);
      cache.set(key, result.url);
      media.uploaded++;
      return result.url + fragment;
    } catch {
      signal?.throwIfAborted();
      if (!cache.has(key)) media.retained++;
      cache.set(key, null);
      return original;
    }
  }

  for (const field of ['content', 'contentUrl']) {
    if (typeof params[field] === 'string' && params[field].includes('<')) params[field] = await rewriteHtml(params[field], transfer);
  }
  if (typeof input.contentUrl === 'string' && /^https?:\/\//i.test(input.contentUrl) && !input.contentUrl.includes('<')) {
    try {
      const url = new URL(input.contentUrl);
      const res = await download(url, fetcher, timeout());
      const html = new TextDecoder('utf-8', { fatal: true }).decode(await res.arrayBuffer());
      const rewritten = await rewriteHtml(html, transfer);
      if (rewritten !== html) {
        const result = await upload('fullInput-' + Date.now() + '.txt', Buffer.from(rewritten), 'fullInput');
        params.contentUrl = result.url;
      }
    } catch {
      signal?.throwIfAborted();
      media.bodyRetained = true;
    }
  }
  for (const field of ['thumbImg', 'cover', 'poster', 'videoUrl', 'audioUrl', 'remoteUrl']) {
    if (typeof params[field] === 'string' && (field !== 'remoteUrl' || asset.test(params[field]))) params[field] = await transfer(params[field]);
  }
  signal?.throwIfAborted();
  return { params, media };
}
