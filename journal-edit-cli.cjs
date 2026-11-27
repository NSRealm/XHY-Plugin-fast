#!/usr/bin/env node
'use strict';
// 电子会刊编辑工具：POST /periodical/updatePeriodical，随后 list 回查。
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');

const HELP = `电子会刊编辑工具（普通协会会话）
node journal-edit-cli.cjs update --sh-id ID [--branch-id 0] [--admin-id ID] --id 会刊ID --title 新标题 [--publish-status 0|1] [--tag-id ID] --out 新文件.json
基于当前列表行补全 publishTime/thumbImg/resourcePath/roleCode，只改 title/publishStatus/tagId。
编辑后按 /periodical/getList 回查标题、状态、标签；不自动重试。`;

function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return { command: 'help', o: {} };
  if (command !== 'update') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!['--sh-id', '--branch-id', '--admin-id', '--id', '--title', '--publish-status', '--tag-id', '--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o, key)) throw Error('重复参数：' + key);
    o[key] = argv.shift();
  }
  if (!o['--sh-id'] || !o['--id'] || !o['--title'] || !o['--out']) throw Error('必须指定 --sh-id/--id/--title/--out');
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
  const publishStatus = o['--publish-status'] === undefined ? undefined : Number(o['--publish-status']);
  if (publishStatus !== undefined && ![0, 1].includes(publishStatus)) throw Error('--publish-status 必须为 0/1');
  const tagId = o['--tag-id'] !== undefined ? String(o['--tag-id']) : undefined;
  if (tagId !== undefined && !/^[0-9]{1,20}$/.test(tagId)) throw Error('--tag-id 必须为数字字符串');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request = deps.request || apiRequest;
  const list = await request(session, 'get', '/periodical/getList', { shId: selector.shId, page: 1, limit: 200 }, { timeout: 60000 });
  if (Number(list?.errno) !== 0) throw Error('会刊列表查询失败：' + (list?.errmsg || 'errno=' + list?.errno));
  const rows = list.data?.list;
  if (!Array.isArray(rows)) throw Error('会刊列表响应缺少 data.list');
  const row = rows.find(item => String(item.id) === id);
  if (!row) throw Error('会刊不存在或不在当前列表：' + id);
  const form = {
    id, shId: selector.shId, title: String(o['--title']), publishTime: row.publishTime, thumbImg: row.thumbImg,
    resourcePath: row.resourcePath, publishStatus: publishStatus === undefined ? row.publishStatus : publishStatus,
    tagId: tagId === undefined ? (row.tagId ?? '') : tagId, roleCode: row.roleCode,
  };
  const updated = await request(session, 'form', '/periodical/updatePeriodical', form, { timeout: 60000 });
  if (Number(updated?.errno) !== 0) throw Error('会刊编辑失败：' + (updated?.errmsg || 'errno=' + updated?.errno));
  const after = await request(session, 'get', '/periodical/getList', { shId: selector.shId, page: 1, limit: 200 }, { timeout: 60000 });
  if (Number(after?.errno) !== 0) throw Error('编辑后列表回查失败：' + (after?.errmsg || 'errno=' + after?.errno));
  const afterRows = after.data?.list;
  if (!Array.isArray(afterRows)) throw Error('编辑后列表响应缺少 data.list');
  const found = afterRows.find(item => String(item.id) === id);
  if (!found) throw Error('编辑后列表找不到会刊：' + id);
  if (String(found.title) !== form.title) throw Error('编辑后标题未生效');
  if (Number(found.publishStatus) !== Number(form.publishStatus)) throw Error('编辑后状态未生效');
  if (String(found.tagId ?? '') !== String(form.tagId ?? '')) throw Error('编辑后标签未生效');
  const report = {
    schemaVersion: 1, command: 'update', status: 'complete',
    identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) },
    journalId: id, before: { title: row.title, publishStatus: row.publishStatus, tagId: row.tagId ?? '' },
    after: { title: found.title, publishStatus: found.publishStatus, tagId: found.tagId ?? '' },
  };
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({ out, status: report.status, journalId: id, after: report.after }));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = { main, parse, HELP };
