#!/usr/bin/env node
'use strict';
// 持证记录详情只读工具：GET /cert/certDetail。
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');

const HELP = `持证记录详情只读工具（普通协会会话）
node cert-detail-cli.cjs detail --sh-id ID [--branch-id 0] [--admin-id ID] --member-cert-id 记录ID --out 新文件.json
只读 GET /cert/certDetail；返回持证记录详情，不生成/修改/颁发/删除证书。
不自动重试。`;

function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return { command: 'help', o: {} };
  if (command !== 'detail') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!['--sh-id', '--branch-id', '--admin-id', '--member-cert-id', '--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o, key)) throw Error('重复参数：' + key);
    o[key] = argv.shift();
  }
  if (!o['--sh-id'] || !o['--member-cert-id'] || !o['--out']) throw Error('必须指定 --sh-id/--member-cert-id/--out');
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
  const memberCertId = String(o['--member-cert-id']);
  if (!/^[0-9]{1,20}$/.test(memberCertId)) throw Error('--member-cert-id 必须为数字字符串');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request = deps.request || apiRequest;
  const response = await request(session, 'get', '/cert/certDetail', { memberCertId }, { timeout: 60000 });
  if (Number(response?.errno) !== 0) throw Error('持证记录详情查询失败：' + (response?.errmsg || 'errno=' + response?.errno));
  const data = response.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('持证记录详情必须为对象');
  const report = {
    schemaVersion: 1, command: 'detail', status: 'complete',
    identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) },
    memberCertId, data,
  };
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({ out, status: report.status, memberCertId, certId: data.certId ?? null }));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = { main, parse, HELP };
