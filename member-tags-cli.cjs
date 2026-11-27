#!/usr/bin/env node
'use strict';
// 会员标签只读/增删工具：GET /tag/batchGetSubjectTags；
// POST /tag/batchAddSubjectTags、/tag/batchDeleteSubjectTags。
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { previewOrProceed } = require('./packages/core/write-guard.cjs');

const HELP = `会员标签工具（普通协会会话）
node member-tags-cli.cjs member --sh-id ID [--branch-id 0] [--admin-id ID] --member-id 会员ID --out 新文件.json
node member-tags-cli.cjs groups --sh-id ID [--branch-id 0] [--admin-id ID] --out 新文件.json
node member-tags-cli.cjs add --sh-id ID [--branch-id 0] [--admin-id ID] --member-id 会员ID --tag-id 标签ID [--submit]
node member-tags-cli.cjs remove --sh-id ID [--branch-id 0] [--admin-id ID] --member-id 会员ID --tag-id 标签ID [--submit]
member 只读；add/remove 写前查询当前标签并默认预览，--submit 才写入；subjectType 固定 1（会员）。`;

function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return { command: 'help', o: {} };
  if (!['member', 'groups', 'add', 'remove'].includes(command)) throw Error('未知命令：' + command);
  const o = {};
  const allowed = ['--sh-id', '--branch-id', '--admin-id', '--member-id', ...(command === 'member' || command === 'groups' ? ['--out'] : ['--tag-id'])];
  while (argv.length) {
    const key = argv.shift();
    if (key === '--submit' && ['add', 'remove'].includes(command)) { if (o.submit) throw Error('重复参数：--submit'); o.submit = true; continue; }
    if (!allowed.includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o, key)) throw Error('重复参数：' + key);
    o[key] = argv.shift();
  }
  if (!o['--sh-id']) throw Error('必须指定 --sh-id');
  if (command !== 'groups' && !o['--member-id']) throw Error('必须指定 --member-id');
  if ((command === 'member' || command === 'groups') && !o['--out']) throw Error(command + ' 需要 --out 新文件');
  if (!['member', 'groups'].includes(command) && !o['--tag-id']) throw Error(command + ' 需要 --tag-id');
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
  const memberId = o['--member-id'] === undefined ? '' : String(o['--member-id']);
  if (command !== 'groups' && !/^[0-9]{1,20}$/.test(memberId)) throw Error('--member-id 必须为数字字符串');
  const request = deps.request || apiRequest;
  if (command === 'groups') {
    const response = await request(session, 'get', '/tag/groupList', { shId: selector.shId, page: 1, size: 0 }, { timeout: 60000 });
    if (Number(response?.errno) !== 0) throw Error('标签组查询失败：' + (response?.errmsg || 'errno=' + response?.errno));
    const list = response.data?.list;
    if (!Array.isArray(list)) throw Error('标签组响应缺少 data.list');
    const report = { schemaVersion: 1, command: 'groups', status: 'complete', identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) }, data: list };
    const out = path.resolve(o['--out']);
    if (out.split(/[\\/]/).some(part => ['.git', '.private'].includes(part.toLowerCase()))) throw Error('输出不能写入凭证或 Git 目录');
    const fd = fs.openSync(out, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(redact(report, session), null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    console.log(JSON.stringify({ out, status: report.status, groups: list.length }));
    return;
  }
  if (command === 'member') {
    const response = await request(session, 'get', '/tag/batchGetSubjectTags', { shId: selector.shId, subjectType: 1, subjectIds: memberId }, { timeout: 60000 });
    if (Number(response?.errno) !== 0) throw Error('会员标签查询失败：' + (response?.errmsg || 'errno=' + response?.errno));
    if (!Array.isArray(response.data)) throw Error('会员标签响应必须为数组');
    const report = { schemaVersion: 1, command: 'member', status: 'complete', identity: { shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId) }, memberId, data: response.data };
    const out = path.resolve(o['--out']);
    if (out.split(/[\\/]/).some(part => ['.git', '.private'].includes(part.toLowerCase()))) throw Error('输出不能写入凭证或 Git 目录');
    const fd = fs.openSync(out, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(redact(report, session), null, 2) + '\n', 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    console.log(JSON.stringify({ out, status: report.status, memberId, tags: response.data }));
    return;
  }
  const tagIdStr = String(o['--tag-id']);
  if (!/^[1-9][0-9]{0,19}$/.test(tagIdStr)) throw Error('--tag-id 必须为正整数');
  const tagId = Number.isSafeInteger(Number(tagIdStr)) ? Number(tagIdStr) : tagIdStr;
  const before = await request(session, 'get', '/tag/batchGetSubjectTags', { shId: selector.shId, subjectType: 1, subjectIds: memberId }, { timeout: 60000 });
  if (Number(before?.errno) !== 0 || !Array.isArray(before.data)) throw Error('写入前会员标签查询失败');
  const preview = previewOrProceed({ submit: !!o.submit, preview: { command, memberId, tagId, beforeTags: before.data } });
  if (preview) { console.log(JSON.stringify(preview)); return; }
  const endpoint = command === 'add' ? '/tag/batchAddSubjectTags' : '/tag/batchDeleteSubjectTags';
  const response = await request(session, 'json', endpoint, { shId: selector.shId, subjectType: 1, subjectIds: [memberId], tagId }, { timeout: 60000 });
  if (Number(response?.errno) !== 0) throw Error('会员标签' + (command === 'add' ? '添加' : '移除') + '失败：' + (response?.errmsg || 'errno=' + response?.errno));
  console.log(JSON.stringify({ command, status: 'complete', memberId, tagId, errno: response.errno }));
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = { main, parse, HELP };
