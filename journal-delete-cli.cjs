#!/usr/bin/env node
'use strict';
// 电子会刊删除工具：POST /periodical/deletePeriodical，随后 list 回查目标消失。
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput, previewOrProceed } = require('./packages/core/write-guard.cjs');

const HELP = `电子会刊删除工具（普通协会会话）
node journal-delete-cli.cjs delete --sh-id ID [--branch-id 0] [--admin-id ID] --id 会刊ID --out 新文件.json [--submit]
写前核对目标会刊归属；默认预览，--submit 才执行 POST /periodical/deletePeriodical 并回查目标消失。`;

function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return { command: 'help', o: {} };
  if (command !== 'delete') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (key === '--submit') { if (o.submit) throw Error('重复参数：--submit'); o.submit = true; continue; }
    if (!['--sh-id', '--branch-id', '--admin-id', '--id', '--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o, key)) throw Error('重复参数：' + key);
    o[key] = argv.shift();
  }
  if (!o['--sh-id']) throw Error('必须指定 --sh-id');
  if (!o['--id']) throw Error('必须指定 --id');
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
  const id = String(o['--id']);
  if (!/^[0-9]{1,20}$/.test(id)) throw Error('--id 必须为数字字符串');
  const outSlot = reserveOutput(o['--out']);
  try {
    const request = deps.request || apiRequest;
    const beforeList = await request(session, 'get', '/periodical/getList', { shId: selector.shId, page: 1, limit: 200 }, { timeout: 60000 });
    if (Number(beforeList?.errno) !== 0 || !Array.isArray(beforeList.data?.list)) throw Error('删除前列表查询失败');
    const target = beforeList.data.list.find(row => String(row.id) === id);
    if (!target) throw Error('删除前目标会刊不在协会列表中：' + id);
    const preview = previewOrProceed({ submit: !!o.submit, preview: { command: 'delete', identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) }, id, title: String(target.title ?? '') } });
    if (preview) { outSlot.commit(redact(preview, session)); console.log(JSON.stringify({ out: outSlot.path, preview: true, executed: false, id })); return; }
    const deleted = await request(session, 'form', '/periodical/deletePeriodical', { id }, { timeout: 60000 });
    if (Number(deleted?.errno) !== 0) throw Error('会刊删除失败：' + (deleted?.errmsg || 'errno=' + deleted?.errno));
    const list = await request(session, 'get', '/periodical/getList', { shId: selector.shId, page: 1, limit: 200 }, { timeout: 60000 });
    if (Number(list?.errno) !== 0) throw Error('删除后列表回查失败：' + (list?.errmsg || 'errno=' + list?.errno));
    const rows = list.data?.list;
    if (!Array.isArray(rows)) throw Error('删除后列表响应缺少 data.list');
    if (rows.some(row => String(row.id) === id)) throw Error('删除后列表仍存在目标会刊：' + id);
    const report = {
      schemaVersion: 1, command: 'delete', status: 'complete',
      identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) },
      deletedId: id, finalCount: Number(list.data.count ?? rows.length),
    };
    outSlot.commit(redact(report, session));
    console.log(JSON.stringify({ out: outSlot.path, status: report.status, deletedId: id, finalCount: report.finalCount }));
  } catch (e) { outSlot.abort(); throw e; }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = { main, parse, HELP };
