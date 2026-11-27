#!/usr/bin/env node
'use strict';
// 会员导出任务工具：POST /user/getUserListForExport。请求即创建任务，没有确认步骤。
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');

const HELP = `会员导出任务工具（普通协会会话）
node member-export-cli.cjs export --sh-id ID [--branch-id 0] [--admin-id ID] --title 任务名 --fields 字段ID1,字段ID2 [--export-type default|fileExcel] --out 新文件.json
POST /user/getUserListForExport，请求即创建导出任务；接口只返回 errno/errmsg，不返回任务 ID/文件。
字段 ID 必须来自实时 /user/memberFields，不能用列名；size 固定 10000000，page 固定 1。
不自动重试；成功后到后台导出任务页核对。`;

function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return { command: 'help', o: {} };
  if (command !== 'export') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!['--sh-id', '--branch-id', '--admin-id', '--title', '--fields', '--export-type', '--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o, key)) throw Error('重复参数：' + key);
    o[key] = argv.shift();
  }
  if (!o['--sh-id'] || !o['--title'] || !o['--fields'] || !o['--out']) throw Error('必须指定 --sh-id/--title/--fields/--out');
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
  const exportTitle = String(o['--title']);
  if (!exportTitle.trim() || exportTitle.length > 100) throw Error('--title 必须为 1–100 字符');
  const fieldIds = String(o['--fields']).split(',').map(s => s.trim()).filter(Boolean);
  if (!fieldIds.length || fieldIds.length > 50) throw Error('--fields 必须为 1–50 个字段 ID');
  for (const id of fieldIds) if (!/^[0-9]{1,20}$/.test(id)) throw Error('无效字段 ID：' + id);
  const exportType = o['--export-type'] ?? 'default';
  if (!['default', 'fileExcel'].includes(exportType)) throw Error('--export-type 必须为 default/fileExcel');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request = deps.request || apiRequest;
  const response = await request(session, 'json', '/user/getUserListForExport', {
    shId: selector.shId, exportType, fieldIds, exportTitle, page: 1, size: 10000000,
  }, { timeout: 120000 });
  if (Number(response?.errno) !== 0) throw Error('会员导出请求失败：' + (response?.errmsg || 'errno=' + response?.errno));
  const report = {
    schemaVersion: 1, command: 'export', status: 'accepted',
    identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) },
    request: { exportType, exportTitle, fieldIds, page: 1, size: 10000000 },
    response: { errno: Number(response.errno), errmsg: String(response.errmsg ?? '') },
    note: '接口只表示任务请求已接受；未返回任务 ID/文件，需到后台导出任务页核对。',
  };
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({ out, status: report.status, errno: report.response.errno, fields: fieldIds.length }));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = { main, parse, HELP };
