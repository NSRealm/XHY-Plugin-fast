#!/usr/bin/env node
'use strict';
// 电子会刊分类只读工具：GET /classification/getList type=4。
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');

const HELP = `电子会刊分类只读工具（普通协会会话）
node journal-categories-cli.cjs list --sh-id ID [--branch-id 0] [--admin-id ID] --out 新文件.json
只读 GET /classification/getList type=4；返回会刊分类列表，不新增/修改/删除分类。
不自动重试。`;

function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return { command: 'help', o: {} };
  if (command !== 'list') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!['--sh-id', '--branch-id', '--admin-id', '--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o, key)) throw Error('重复参数：' + key);
    o[key] = argv.shift();
  }
  if (!o['--sh-id']) throw Error('必须指定 --sh-id');
  if (!o['--out']) throw Error('必须指定 --out 新文件');
  return { command, o };
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const { command, o } = parse([...argv]);
  if (command === 'help') { console.log(HELP); return; }
  const selector = { shId: String(o['--sh-id']) };
  if (o['--branch-id'] !== undefined) selector.branchId = String(o['--branch-id']);
  if (o['--admin-id'] !== undefined) selector.adminId = String(o['--admin-id']);
  const session = (deps.load || loadSession)(selector);
  if (!session) throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request = deps.request || apiRequest;
  const response = await request(session, 'get', '/classification/getList', { shId: selector.shId, type: 4, size: 0, page: 1 }, { timeout: 60000 });
  if (Number(response?.errno) !== 0) throw Error('会刊分类查询失败：' + (response?.errmsg || 'errno=' + response?.errno));
  const list = response.data?.list;
  if (!Array.isArray(list)) throw Error('会刊分类响应缺少 data.list');
  const report = {
    schemaVersion: 1, command: 'list', status: 'complete',
    identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) }, data: list,
  };
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({ out, status: report.status, categories: list.length }));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = { main, parse, HELP };
