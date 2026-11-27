#!/usr/bin/env node
'use strict';
// 文章列表/详情只读工具：单页查询或按 ID 详情，不写文章。
const {newJson} = require('./packages/domain/article/common.cjs');
const {select} = require('./packages/domain/article/common.cjs');
const api = require('./packages/domain/article/api.cjs');

const HELP = `文章列表/详情只读工具（普通协会会话）
node article-read-cli.cjs list --sh-id ID [--branch-id 0] [--admin-id ID] [--page 1] [--size 20] [--keyword 文本] [--publish-status 0|1] [--category-sn 编码] --out 新文件.json
node article-read-cli.cjs detail --sh-id ID [--branch-id 0] [--admin-id ID] --id 文章ID --out 新文件.json
只读 /infoApp/article/list 与 /infoApp/article/{id}/detail；不新增、修改或发布文章。
list 单页 size 上限 20；当前页不是全量；不自动重试。`;

function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return { command: 'help', o: {} };
  if (!['list', 'detail', 'categories'].includes(command)) throw Error('未知命令：' + command);
  const o = {};
  const allowed = ['--sh-id', '--branch-id', '--admin-id', '--out',
    ...(command === 'list' ? ['--page', '--size', '--keyword', '--publish-status', '--category-sn'] : command === 'detail' ? ['--id'] : [])];
  while (argv.length) {
    const key = argv.shift();
    if (!allowed.includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o, key)) throw Error('重复参数：' + key);
    o[key] = argv.shift();
  }
  if (!o['--sh-id']) throw Error('必须显式指定 --sh-id');
  if (!o['--out']) throw Error('必须指定 --out 新文件');
  if (command === 'detail' && !o['--id']) throw Error('detail 需要 --id');
  return { command, o };
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, o } = parse([...argv]);
  if (command === 'help') { console.log(HELP); return; }
  const target = { shId: String(o['--sh-id']) };
  const identity = {};
  if (o['--branch-id'] !== undefined) identity.branchId = String(o['--branch-id']);
  if (o['--admin-id'] !== undefined) identity.adminId = String(o['--admin-id']);
  const { session, identity: selected } = select({ target, identity }, deps);
  let data;
  if (command === 'list') {
    const page = o['--page'] === undefined ? 1 : Number(o['--page']);
    const size = o['--size'] === undefined ? 20 : Number(o['--size']);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw Error('--page 必须为 1–100000 的整数');
    if (!Number.isSafeInteger(size) || size < 1 || size > 20) throw Error('--size 必须为 1–20 的整数');
    const params = { shId: selected.shId, branchId: selected.branchId, page, size };
    if (o['--keyword'] !== undefined) params.keyword = o['--keyword'];
    if (o['--publish-status'] !== undefined) params.publishStatus = o['--publish-status'];
    if (o['--category-sn'] !== undefined) params.categorySn = o['--category-sn'];
    data = await api.call(session, 'list', params, deps);
    if (data == null) data = { count: 0, list: [] };
    if (!data || (!Array.isArray(data.list) && Number(data.count) !== 0)) throw Error('文章列表响应缺少 data.list');
    if (!Array.isArray(data.list)) data.list = [];
    if (!Number.isSafeInteger(Number(data.count)) || Number(data.count) < 0) throw Error('文章列表 count 无效');
  } else if (command === 'categories') {
    data = { categories: await api.categories(session, deps) };
    if (!Array.isArray(data.categories)) throw Error('栏目响应必须为数组');
  } else {
    data = await api.call(session, 'detail', { shId: selected.shId, branchId: selected.branchId, id: String(o['--id']) }, deps);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('文章详情响应必须为对象');
  }
  const report = { schemaVersion: 1, command, status: 'complete', identity: selected, data };
  const out = newJson(o['--out'], report);
  console.log(JSON.stringify({ out, status: report.status, command }));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = { main, parse, HELP };
