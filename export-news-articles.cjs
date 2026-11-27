#!/usr/bin/env node
'use strict';
// 导出指定协会“新闻动态”全部文章的标题与所属栏目为 JSON。
// 只读：仅调用 POST /infoApp/article/list，不做任何写操作。
// 用法：node export-news-articles.cjs --sh-id 968 --out ../outputs/江苏省自动化学会_新闻动态文章.json
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, identity } = require('./shy-api.cjs');

const PAGE_SIZE = 1000; // 实测服务端接受 size=1000 并返回全部记录

function parseArgs(argv) {
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!['--sh-id', '--branch-id', '--admin-id', '--out', '--page-size'].includes(key) || !argv.length) {
      throw new Error('无效参数：' + key + '\n用法：--sh-id <协会ID> [--branch-id N] [--admin-id ID] [--out 文件] [--page-size N]');
    }
    o[key.slice(2)] = argv.shift();
  }
  return o;
}

async function fetchAll(session, pageSize, request = apiRequest) {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new Error('--page-size 范围为 1～1000。');
  const all = [];
  const seen = new Set();
  let page = 1;
  let count = null;
  for (;;) {
    const res = await request(session, 'json', '/infoApp/article/list', {
      page, size: pageSize, publishStatus: '', tagId: '',
    }, { timeout: 60000 });
    const data = res?.data;
    if (!data || !Array.isArray(data.list)) throw new Error('文章列表响应格式异常，导出已停止。');
    const list = data.list;
    if (!(typeof data.count === 'number' || (typeof data.count === 'string' && /^\d+$/.test(data.count))) ||
        !Number.isSafeInteger(Number(data.count)) || Number(data.count) < 0) throw new Error('文章总数缺失或无效，无法确认完整性。');
    const currentCount = Number(data.count);
    if (count === null) count = currentCount;
    if (count !== currentCount) throw new Error('导出期间文章总数发生变化，请稍后重新导出。');
    for (const row of list) {
      const id = row?.id;
      if (!((typeof id === 'string' && /^\d+$/.test(id)) || (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0))) throw new Error('文章ID缺失、无效或精度已丢失，导出已停止。');
      const key = BigInt(id).toString();
      if (seen.has(key)) throw new Error('分页出现重复文章ID：' + key + '，无法确认完整性。');
      seen.add(key);
    }
    all.push(...list);
    process.stderr.write('第 ' + page + ' 页：' + list.length + ' 条，累计 ' + all.length + '/' + count + '\n');
    if (all.length > count) throw new Error('返回文章数超过总数，导出已停止。');
    if (all.length === count) break;
    if (list.length === 0) throw new Error('分页提前结束，文章未全部获取，导出已停止。');
    page += 1;
    if (page > 200) throw new Error('分页超过 200 页，已停止以避免异常循环。');
  }
  return { all, count };
}

function buildArticle(row) {
  const category = [row.categoryName, row.category].find(v => typeof v === 'string' && v.trim());
  return {
    id: row.id,
    title: (row.title ?? '').toString().trim(),
    所属栏目: category?.trim() || (row.categorySn != null && String(row.categorySn) !== '' ? '栏目名称未知（ID：' + row.categorySn + '）' : '栏目信息缺失'),
    categorySn: row.categorySn,
    publishStatus: row.publishStatus,
    publishTime: row.publishTime ?? null,
  };
}

async function main(argv = process.argv.slice(2), {load = loadSession, request = apiRequest} = {}) {
  const o = parseArgs(argv);
  const selector = {};
  if (o['sh-id']) selector.shId = String(o['sh-id']);
  if (o['branch-id']) selector.branchId = String(o['branch-id']);
  if (o['admin-id']) selector.adminId = String(o['admin-id']);
  const session = load(selector);
  if (!session) throw new Error('没有匹配的缓存会话，请先运行 node shy-api.cjs login。');
  process.stderr.write('使用身份：' + JSON.stringify(identity(session)) + '\n');

  const pageSize = Number(o['page-size'] || PAGE_SIZE);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1000) throw new Error('--page-size 范围为 1～1000。');

  const defaultDir = path.join(__dirname, 'outputs');
  if (!o.out) fs.mkdirSync(defaultDir, {recursive:true});
  const out = path.resolve(o.out || path.join(defaultDir, 'news-articles-' + session.shId + '.json'));
  if (!fs.existsSync(path.dirname(out)) || !fs.statSync(path.dirname(out)).isDirectory()) throw new Error('输出目录不存在：' + path.dirname(out));
  if (fs.existsSync(out)) throw new Error('输出文件已存在，请使用新的文件名：' + out);
  // 请求前预留文件，验证写权限并避免同名并发导出覆盖。
  const fd = fs.openSync(out, 'wx', 0o600);
  let complete = false;
  try {
  const { all, count } = await fetchAll(session, pageSize, request);
  const articles = all.map(buildArticle);

  const byCategory = Object.create(null);
  for (const a of articles) byCategory[a.所属栏目] = (byCategory[a.所属栏目] || 0) + 1;

  const result = {
    shId: session.shId,
    chamberName: session.chamberName,
    exportedAt: new Date().toISOString(),
    completeness: '已核对各页总数一致、文章ID唯一且数量相符；接口不提供快照，无法排除等量增删或内容变更。',
    endpoint: 'POST /infoApp/article/list',
    totalCount: count,
    exportedCount: articles.length,
    categoryCount: Object.keys(byCategory).length,
    categories: Object.entries(byCategory)
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => ({ name, count: n })),
    articles,
  };

  fs.writeFileSync(fd, JSON.stringify(result, null, 2));
  complete = true;
  process.stderr.write('已导出 ' + articles.length + ' 条文章（栏目 ' + result.categoryCount + ' 个）到 ' + out + '\n');
  process.stdout.write(JSON.stringify({ out, exportedCount: articles.length, totalCount: count, categoryCount: result.categoryCount }) + '\n');
  } finally {
    fs.closeSync(fd);
    if (!complete) fs.unlinkSync(out);
  }
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = e.exitCode || 1; });
module.exports = { fetchAll, buildArticle, parseArgs, main };
