import { parse } from 'parse5';
import { ADMIN_ORIGIN } from './sign.mjs';

const entry = ADMIN_ORIGIN + '/console/';

// C2, C6: inspect only the public entry page. Never follow redirects, load scripts or forward login headers.
async function fetchConsoleVersion(fetcher) {
  try {
    const response = await fetcher(entry, {
      method: 'GET', redirect: 'error', credentials: 'omit',
      headers: { Accept: 'text/html', 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error();
    const versions = new Set();
    function visit(node) {
      if (node.tagName === 'script') {
        const src = node.attrs.find(attr => attr.name === 'src')?.value;
        if (!src) return;
        const url = new URL(src, entry);
        const version = url.pathname.match(/^\/console-vue\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})\//)?.[1];
        if (version && ['http:', 'https:'].includes(url.protocol)) versions.add(version);
      }
      for (const child of node.childNodes || []) visit(child);
    }
    visit(parse(await response.text()));
    if (versions.size !== 1) throw new Error();
    return [...versions][0];
  } catch {
    throw Object.assign(new Error('暂时无法确认后台新版本，请稍后重试。原登录凭证已保留。'), { code: 'CONSOLE_VERSION_FETCH_FAILED' });
  }
}

// C2, C4: parallel requests may share the public page, but each uses its own session for verification.
export function createConsoleVersionLookup(fetcher) {
  let pending;
  return () => pending ??= fetchConsoleVersion(fetcher).finally(() => { pending = undefined; });
}
