#!/usr/bin/env node
'use strict';
// 持证记录只读工具：POST /cert/searchMemberCerts。
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');

const HELP = `持证记录只读工具（普通协会会话）
node cert-records-cli.cjs list --sh-id ID [--branch-id 0] [--admin-id ID] --cert-id 模板ID --cert-type 1|2 [--page 1] [--size 20] [--keyword 文本] --out 新文件.json
只读 POST /cert/searchMemberCerts；返回 data.total/data.list，不生成/修改/颁发/删除证书。
size 上限 20；当前页不是全量；不自动重试。`;

function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return { command: 'help', o: {} };
  if (command !== 'list') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!['--sh-id', '--branch-id', '--admin-id', '--cert-id', '--cert-type', '--page', '--size', '--keyword', '--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o, key)) throw Error('重复参数：' + key);
    o[key] = argv.shift();
  }
  if (!o['--sh-id'] || !o['--cert-id'] || !o['--cert-type'] || !o['--out']) throw Error('必须指定 --sh-id/--cert-id/--cert-type/--out');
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
  const certIdStr = String(o['--cert-id']);
  if (!/^[1-9][0-9]{0,19}$/.test(certIdStr)) throw Error('--cert-id 必须为正整数');
  const certId = Number.isSafeInteger(Number(certIdStr)) ? Number(certIdStr) : certIdStr;
  const certType = String(o['--cert-type']);
  if (!['1', '2'].includes(certType)) throw Error('--cert-type 必须为 1/2');
  const page = o['--page'] === undefined ? 1 : Number(o['--page']);
  const size = o['--size'] === undefined ? 20 : Number(o['--size']);
  if (!Number.isSafeInteger(page) || page < 1) throw Error('--page 必须为正整数');
  if (!Number.isSafeInteger(size) || size < 1 || size > 20) throw Error('--size 必须为 1–20 的整数');
  const keyword = o['--keyword'] ?? '';
  if (typeof keyword !== 'string' || keyword.length > 100) throw Error('--keyword 必须为不超过 100 字符的字符串');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request = deps.request || apiRequest;
  const response = await request(session, 'json', '/cert/searchMemberCerts', {
    shId: selector.shId, mcIds: '', keyword, certType, certId, page, size,
  }, { timeout: 60000 });
  if (Number(response?.errno) !== 0) throw Error('持证记录查询失败：' + (response?.errmsg || 'errno=' + response?.errno));
  const data = response.data;
  if (!data || !Array.isArray(data.list)) throw Error('持证记录响应缺少 data.list');
  const total = Number(data.total);
  if (!Number.isSafeInteger(total) || total < 0) throw Error('持证记录响应 total 无效');
  const report = {
    schemaVersion: 1, command: 'list', status: 'complete',
    identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) },
    data: { certId, certType: Number(certType), page, size, keyword, total, list: data.list },
  };
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({ out, status: report.status, total }));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = { main, parse, HELP };
