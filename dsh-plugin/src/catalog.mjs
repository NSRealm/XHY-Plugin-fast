import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_CATALOG_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/catalog.json');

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

// C1: self-contained in-memory catalog compiled into the plugin bundle; zero source-code or external-doc dependency.
export function createCatalogIndex(catalogFile = DEFAULT_CATALOG_FILE) {
  const raw = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
  const entries = raw.entries || [];
  const byId = new Map();
  const byPath = new Map();
  const docTokens = [];
  const df = new Map();
  const domainCounts = new Map();

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    byId.set(e.id, e);
    const pKey = `${e.service}:${e.path}`;
    if (!byPath.has(pKey)) byPath.set(pKey, []);
    byPath.get(pKey).push(e);
    domainCounts.set(e.domain, (domainCounts.get(e.domain) || 0) + 1);

    const text = [e.id, e.path, e.name, e.domain, e.summary, ...(e.keywords || []), e.sig, e.tips || ''].join(' ');
    const toks = tokenize(text);
    const tokSet = new Set(toks);
    docTokens.push(tokSet);
    for (const t of tokSet) df.set(t, (df.get(t) || 0) + 1);
  }

  const N = entries.length || 1;

  function find({ query = '', domain = '', service = 'all', effect = 'all', limit = 6 } = {}) {
    const k = Math.max(1, Math.min(15, Number(limit) || 6));
    const qStr = String(query || '').trim();
    const filteredIdx = [];
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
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
      return { totalMatched: filteredIdx.length, items: top, domains: Object.fromEntries([...domainCounts.entries()].sort()) };
    }

    const { base, expanded } = expandQuery(qStr);
    const qLower = qStr.toLowerCase();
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
      else if (e.verified) score *= 1.8;
      else if (e.sig === '(p?: Record<string, any>)') score *= 0.75;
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
      const list = byPath.get(`${service}:${routePath}`) || entries.filter(e => e.path === routePath);
      if (method) {
        const m = String(method).toUpperCase();
        const exact = list.find(e => e.method === m);
        if (exact) return exact;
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
      const tag = e.effect === 'read' ? 'read' : e.effect === 'reversible' ? 'reversible(auto+snapshot)' : e.effect === 'irreversible' ? 'irreversible(confirm)' : 'unknown(confirm)';
      const head = e.kind === 'workflow'
        ? `[${i + 1}] ${e.id} | WORKFLOW | ${tag}`
        : `[${i + 1}] ${e.id} | ${e.service} ${e.method}(${e.encoding}) ${e.path || '(dynamic)'} | ${tag}${e.verified ? '' : ' [unverified-frontend]'}`;
      lines.push(head);
      lines.push(`  ${e.summary}`);
      if (e.sig) lines.push(`  sig: ${e.sig}`);
      if (e.tips) lines.push(`  tip: ${e.tips}`);
    }
    return lines.join('\n');
  }

  return {
    frontendVersion: raw.frontendVersion,
    observedAt: raw.observedAt,
    total: entries.length,
    find,
    lookup,
    formatCompact,
  };
}
