#!/usr/bin/env node
'use strict';
// 会员列表只读工具：仅调用 POST /admin/user/memberList，不写业务数据。
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, identity, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');

const HELP = `会员列表只读工具（普通协会会话）
node member-list-cli.cjs list --sh-id ID [--branch-id 0] [--admin-id ID] [--page 1] [--size 20] [--keyword 文本] [--member-type 0|1|2] [--out 新文件.json]
只读 POST /user/memberList；返回 data.count/data.list，不写会员。
size 上限 100；当前页不是全量，需自行分页；不自动重试。`;

function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return { command: 'help', o: {} };
  if (command !== 'list') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!['--sh-id', '--branch-id', '--admin-id', '--page', '--size', '--keyword', '--member-type', '--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o, key)) throw Error('重复参数：' + key);
    o[key] = argv.shift();
  }
  if (!o['--sh-id']) throw Error('必须显式指定 --sh-id');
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
  const page = o['--page'] === undefined ? 1 : Number(o['--page']);
  const size = o['--size'] === undefined ? 20 : Number(o['--size']);
  const keyword = o['--keyword'] ?? '';
  const memberType = o['--member-type'] === undefined ? 0 : Number(o['--member-type']);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw Error('--page 必须为 1–100000 的整数');
  if (!Number.isSafeInteger(size) || size < 1 || size > 100) throw Error('--size 必须为 1–100 的整数');
  if (typeof keyword !== 'string' || keyword.length > 100) throw Error('--keyword 必须为不超过 100 字符的字符串');
  if (![0, 1, 2].includes(memberType)) throw Error('--member-type 必须为 0/1/2');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request = deps.request || apiRequest;
  const response = await request(session, 'json', '/user/memberList', {
    shId: selector.shId, page, size, keyword, memberType, searchCondition: [],
  }, { timeout: 60000 });
  if (Number(response?.errno) !== 0) throw Error('会员列表查询失败：' + (response?.errmsg || 'errno=' + response?.errno));
  const data = response.data;
  if (!data || !Array.isArray(data.list)) throw Error('会员列表响应缺少 data.list');
  const count = Number(data.count);
  if (!Number.isSafeInteger(count) || count < 0) throw Error('会员列表响应 count 无效');
  const report = {
    schemaVersion: 1, command: 'list', status: 'complete',
    identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) },
    data: { count, list: data.list },
  };
  if (o['--out']) {
  _outSlot.commit(redact(report, session));
    console.log(JSON.stringify({ out, status: report.status }));
  } else console.log(JSON.stringify(redact(report, session), null, 2));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = { main, parse, HELP };
