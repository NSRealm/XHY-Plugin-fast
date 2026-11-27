#!/usr/bin/env node
'use strict';
// 证书模板只读工具：GET /cert/certList。
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');

const HELP = `证书模板只读工具（普通协会会话）
node cert-templates-cli.cjs list --sh-id ID [--branch-id 0] [--admin-id ID] [--type 1|2] --out 新文件.json
只读 GET /cert/certList；返回证书模板列表，不生成/修改/删除模板。
不自动重试。`;

function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return { command: 'help', o: {} };
  if (command !== 'list') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!['--sh-id', '--branch-id', '--admin-id', '--type', '--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o, key)) throw Error('重复参数：' + key);
    o[key] = argv.shift();
  }
  if (!o['--sh-id'] || !o['--out']) throw Error('必须指定 --sh-id/--out');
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
  const query = {};
  if (o['--type'] !== undefined) {
    const type = Number(o['--type']);
    if (![1, 2].includes(type)) throw Error('--type 必须为 1/2');
    query.type = type;
  }
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request = deps.request || apiRequest;
  const response = await request(session, 'get', '/cert/certList', query, { timeout: 60000 });
  if (Number(response?.errno) !== 0) throw Error('证书模板查询失败：' + (response?.errmsg || 'errno=' + response?.errno));
  const list = response.data;
  if (!Array.isArray(list)) throw Error('证书模板响应必须为数组');
  const report = { schemaVersion: 1, command: 'list', status: 'complete', identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) }, data: list };
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({ out, status: report.status, templates: list.length }));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = { main, parse, HELP };
