#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {loadSession,identity,redact,parseJson} = require('./shy-api.cjs');
const api = require('./album-api.cjs');
const HELP = `相册工具（普通协会会话）
node album-cli.cjs list --sh-id ID [--page 1 --limit 20 --keyword 标题] [--out 新文件]
node album-cli.cjs detail --sh-id ID --album-id ID [--out 新文件]
node album-cli.cjs create --sh-id ID --input 相册.json --out 新报告.json [--submit]
node album-cli.cjs add-images --sh-id ID --album-id ID --input 图片.json --out 新报告.json [--submit]
node album-cli.cjs publish --sh-id ID --album-id ID --out 新报告.json [--submit]
node album-cli.cjs unpublish --sh-id ID --album-id ID --out 新报告.json [--submit]
create 支持对象或数组：{title,publishTime,images:[图片URL]}；默认创建未发布相册。
add-images 输入 {images:[图片URL]}。只登记 URL，不上传本地文件。
publish/unpublish 上线/下线图片相册；写操作默认只读预览。
各命令支持 --branch-id / --admin-id。写操作默认只读预览，--submit 执行后回查。
不自动重试或续传，失败时按报告的 ID 使用 detail/list 回查，勿整批重跑。`;
function parse(argv) {
  argv = [...argv]; const command = argv.shift() || 'help', o = {};
  if (['help','--help'].includes(command)) return {command:'help',o};
  const specific = {list:['page','limit','keyword'],detail:['album-id'],create:['input','submit'],
    'add-images':['album-id','input','submit'],publish:['album-id','submit'],unpublish:['album-id','submit']};
  if (!specific[command]) throw Error('未知命令');
  while (argv.length) {
    const key = argv.shift();
    if (!key.startsWith('--') || !['sh-id','branch-id','admin-id','out',...specific[command]].includes(key.slice(2))) throw Error('无效参数：'+key);
    const k = key.slice(2);
    if (Object.hasOwn(o,k)) throw Error('重复参数：'+key);
    if (k === 'submit') o[k] = true;
    else { if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：'+key); o[k] = argv.shift(); }
  }
  if (!o['sh-id']) throw Error('必须显式指定 --sh-id');
  for (const k of ['sh-id','branch-id','admin-id','album-id']) if (o[k] !== undefined) o[k] = api.id(o[k]);
  if (['detail','add-images','publish','unpublish'].includes(command) && !o['album-id']) throw Error('需要 --album-id');
  if (['create','add-images'].includes(command) && !o.input) throw Error('需要 --input');
  if (['create','add-images','publish','unpublish'].includes(command) && !o.out) throw Error('写操作需要 --out 新报告文件');
  return {command,o};
}
async function main(argv = process.argv.slice(2), deps = {}) {
  const {command,o} = parse(argv);
  if (command === 'help') { console.log(HELP); return; }
  const selector = {shId:o['sh-id']};
  for (const [key,opt] of [['branchId','branch-id'],['adminId','admin-id']]) if (o[opt] !== undefined) selector[key] = o[opt];
  const session = (deps.load || loadSession)(selector);
  if (!session) throw Error('没有匹配会话，请先登录');
  for (const [k,v] of Object.entries(selector)) if (api.id(session[k] ?? (k === 'branchId' ? '0' : undefined)) !== v) throw Error('会话身份不符');
  const input = o.input ? parseJson(fs.readFileSync(o.input,'utf8').replace(/^\uFEFF/,'')) : undefined;
  if (input && !Array.isArray(input)) {
    if (input.shId !== undefined && api.id(input.shId) !== selector.shId) throw Error('输入 shId 与会话不符');
    if (input.albumId !== undefined && api.id(input.albumId) !== o['album-id']) throw Error('输入 albumId 与目标不符');
    if (input.branchId !== undefined && api.id(input.branchId) !== api.id(session.branchId ?? '0')) throw Error('输入 branchId 与会话不符');
  }
  let fd;
  if (o.out) {
    const output = path.resolve(o.out);
    if (output.split(/[\\/]/).some(p => ['.private','.git'].includes(p.toLowerCase()))) throw Error('输出不能写入凭证或 Git 目录');
    fd = fs.openSync(output,'wx',0o600);
  }
  const report = {command,identity:identity(session),preview:!o.submit,startedAt:new Date().toISOString(),status:'running'};
  const persist = () => {
    if (fd !== undefined) { fs.ftruncateSync(fd,0); fs.writeSync(fd,JSON.stringify(redact(report,session),null,2),0,'utf8'); fs.fsyncSync(fd); }
  };
  const options = {request:deps.request,checkpoint:persist};
  try {
    persist();
    if (command === 'list') report.data = await api.list(session,{page:Number(o.page || 1),limit:Number(o.limit || 20),keyword:o.keyword || ''},deps.request);
    else if (command === 'detail') report.data = await api.detail(session,o['album-id'],deps.request);
    else if (command === 'create') {
      report.records = await api.prepare(session,input,deps.request); persist();
      if (o.submit) await api.create(session,report.records,options);
    } else {
      report.record = {albumId:o['album-id'],stage:'planned'};
      if (command === 'add-images') Object.assign(report.record,{images:api.images(input?.images),photoIds:[]});
      const data = await api.detail(session,o['album-id'],deps.request);
      if (data.album.type !== 1) throw Error('仅支持图片相册');
      report.target = data.album; persist();
      if (o.submit) await (command === 'publish' ? api.publish : command === 'unpublish' ? api.unpublish : api.append)(session,report.record,options);
    }
    report.status = 'complete'; report.completedAt = new Date().toISOString(); persist();
    console.log(JSON.stringify(o.out ? {out:path.resolve(o.out),status:report.status,preview:report.preview} : report,null,2));
    return report;
  } catch (e) { report.status = 'failed'; report.error = e.message; persist(); throw e; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
if (require.main === module) main().catch(e => {console.error(e.message);process.exitCode=e.exitCode || 1;});
module.exports = {main,parse};
