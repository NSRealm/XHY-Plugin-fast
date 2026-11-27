#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {loadSession, identity, parseJson} = require('./shy-api.cjs');
const api = require('./person-api.cjs');
const HELP = `个人列表、详情与免冠寸照（普通协会会话）
node person-cli.cjs list --sh-id ID [--keyword 手机号] [--page 1] [--size 100] [--all] [--out 文件]
node person-cli.cjs detail --sh-id ID --user-id ID [--out 文件]
node person-cli.cjs photos --sh-id ID --dir 照片目录 --out 新报告.json [--submit]
node person-cli.cjs verify --sh-id ID --report 执行报告.json --out 新核验报告.json
各命令支持 --branch-id 和 --admin-id。photos 默认仅联网预检，--submit 才上传。
照片名必须为手机号.jpg/jpeg/png；精确匹配唯一个人。报告不保存原照片值。
失败停止且不自动重放；verify 仅回查已记录的新照片地址。`;
function parse(argv) {
  argv = [...argv];
  const command = argv.shift() || 'help', options = {};
  const common = ['sh-id', 'branch-id', 'admin-id', 'out'];
  const specific = {list: ['keyword', 'page', 'size', 'all'], detail: ['user-id'], photos: ['dir', 'submit'], verify: ['report']};
  if (command === 'help') return {command, options};
  if (!specific[command]) throw Error('未知命令：' + command);
  while (argv.length) {
    const key = argv.shift();
    if (!key.startsWith('--') || ![...common, ...specific[command]].includes(key.slice(2))) throw Error('无效参数：' + key);
    const name = key.slice(2);
    if (Object.hasOwn(options, name)) throw Error('重复参数：' + key);
    if (['submit', 'all'].includes(name)) options[name] = true;
    else { if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key); options[name] = argv.shift(); }
  }
  if (!options['sh-id']) throw Error('必须显式指定 --sh-id');
  for (const key of ['sh-id', 'branch-id', 'admin-id', 'user-id']) if (options[key] !== undefined) options[key] = api.id(options[key], key);
  if (command === 'detail' && !options['user-id']) throw Error('需要 --user-id');
  if (command === 'photos' && (!options.dir || !options.out)) throw Error('需要 --dir 和 --out');
  if (command === 'verify' && (!options.report || !options.out)) throw Error('需要 --report 和 --out');
  return {command, options};
}
function reserveOutput(file) {
  const output = path.resolve(file);
  if (output.split(/[\\/]/).some(part => ['.private', '.git'].includes(part.toLowerCase()))) throw Error('输出不能写入凭证或 Git 目录');
  return fs.openSync(output, 'wx', 0o600);
}
async function main(argv = process.argv.slice(2), deps = {}) {
  const {command, options: o} = parse(argv);
  if (command === 'help') { console.log(HELP); return; }
  const selector = {shId: o['sh-id']};
  if (o['branch-id'] !== undefined) selector.branchId = o['branch-id'];
  if (o['admin-id'] !== undefined) selector.adminId = o['admin-id'];
  const session = (deps.load || loadSession)(selector);
  if (!session) throw Error('没有匹配会话，请先登录');
  for (const [key, value] of Object.entries(selector)) if (api.id(session[key] ?? (key === 'branchId' ? '0' : undefined)) !== value) throw Error('会话身份不符');
  console.error('使用身份：' + JSON.stringify(identity(session)));
  const fd = o.out ? reserveOutput(o.out) : undefined;
  let report = {shId: selector.shId, branchId: String(session.branchId ?? '0'), adminId: String(session.adminId),
    chamberName: session.chamberName, command, startedAt: new Date().toISOString(), status: 'running'};
  const persist = () => { if (fd !== undefined) { fs.ftruncateSync(fd, 0); fs.writeSync(fd, JSON.stringify(report, null, 2), 0, 'utf8'); fs.fsyncSync(fd); } };
  try {
    persist();
    if (command === 'list') {
      const args = {page: Number(o.page || 1), size: Number(o.size || 100), keyword: o.keyword || ''};
      if (o.all && o.page) throw Error('--all 不与 --page 同用');
      report.data = await (o.all ? api.allPersons : api.listPersons)(session, args, deps.request);
    } else if (command === 'detail') report.data = await api.getPerson(session, o['user-id'], deps.request);
    else if (command === 'photos') {
      report.preview = !o.submit;
      report.plan = await api.preparePhotos(session, o.dir, deps.request); persist();
      if (!report.plan.ready) throw Error('预检有未匹配、重名或格式问题；见报告，未上传');
      if (o.submit) await api.executePhotos(session, report.plan, {request: deps.request, upload: deps.upload, checkpoint: persist});
    } else {
      const saved = parseJson(fs.readFileSync(o.report, 'utf8').replace(/^\uFEFF/, ''));
      if (saved.command !== 'photos' || saved.preview || !saved.plan || api.id(saved.shId) !== selector.shId ||
        String(saved.branchId) !== String(session.branchId ?? '0') || String(saved.adminId) !== String(session.adminId)) throw Error('报告类型或身份不符');
      report.results = [];
      for (const record of saved.plan.records) {
        if (!record.url) { report.results.push({phone: record.phone, status: '未记录上传地址'}); continue; }
        await api.verifyPhoto(session, record, deps.request);
        report.results.push({phone: record.phone, userId: record.userId, status: 'verified'}); persist();
      }
    }
    report.status = 'complete'; report.completedAt = new Date().toISOString(); persist();
    if (fd === undefined) console.log(JSON.stringify(report, null, 2));
    else console.log(JSON.stringify({out: path.resolve(o.out), status: report.status, ready: report.plan?.ready,
      photos: report.plan?.records.length, verified: report.plan?.records.filter(r => r.stage === 'verified').length}));
    return report;
  } catch (error) {
    report.status = 'failed'; report.error = error.message; persist(); throw error;
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = {parse, reserveOutput, main};
