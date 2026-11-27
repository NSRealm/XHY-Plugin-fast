#!/usr/bin/env node
'use strict';
// 会员字段元数据只读工具：GET /user/memberFields，不写业务数据。
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');

const HELP = `会员字段元数据只读工具（普通协会会话）
node member-meta-cli.cjs fields --sh-id ID [--branch-id 0] [--admin-id ID] --member-type 1|2 --out 新文件.json
只读 GET /user/memberFields；返回导出字段页面/字段元数据，不写会员或表单。
member-type 1 个人、2 单位；不自动重试。`;

function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return { command: 'help', o: {} };
  if (command !== 'fields') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!['--sh-id', '--branch-id', '--admin-id', '--member-type', '--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o, key)) throw Error('重复参数：' + key);
    o[key] = argv.shift();
  }
  if (!o['--sh-id']) throw Error('必须显式指定 --sh-id');
  if (!o['--member-type']) throw Error('必须指定 --member-type 1|2');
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
  const memberType = Number(o['--member-type']);
  if (![1, 2].includes(memberType)) throw Error('--member-type 必须为 1/2');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request = deps.request || apiRequest;
  const response = await request(session, 'get', '/user/memberFields', { shId: selector.shId, memberType }, { timeout: 60000 });
  if (Number(response?.errno) !== 0) throw Error('会员字段查询失败：' + (response?.errmsg || 'errno=' + response?.errno));
  const data = response.data;
  if (!Array.isArray(data)) throw Error('会员字段响应必须为数组');
  const report = {
    schemaVersion: 1, command: 'fields', status: 'complete',
    identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) },
    data,
  };
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({ out, status: report.status, pages: data.length }));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = { main, parse, HELP };
