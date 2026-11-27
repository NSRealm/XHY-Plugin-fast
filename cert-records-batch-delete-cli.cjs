#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `持证记录批量删除工具（普通协会会话）
node cert-records-batch-delete-cli.cjs delete --sh-id ID [--branch-id 0] [--admin-id ID] --ids 1,2 --cert-id 模板ID --cert-type 1|2 --out 新文件.json
先按模板查记录，POST /cert/deleteMemberCerts，再回查目标 ID 消失。
删除不可逆；不自动重试。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'delete') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--ids','--cert-id','--cert-type','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--ids']||!o['--cert-id']||!o['--cert-type']||!o['--out'])throw Error('缺少必需参数');
  return {command,o};
}
async function listRecords(request,session,shId,certId,certType){
  const r=await request(session,'json','/cert/searchMemberCerts',{shId,certId,certType,page:1,size:20},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('查询持证记录失败');
  return {rows:r.data.list||[],total:Number(r.data.total||0)};
}
async function main(argv=process.argv.slice(2), deps={}) {
  const {command,o}=parse([...argv]);
  if(command==='help'){console.log(HELP);return;}
  const selector={shId:String(o['--sh-id'])};
  if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']);
  if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector);
  if(!session)throw Error('没有匹配会话，请先登录');
  const ids=String(o['--ids']).split(',').map(x=>x.trim()).filter(Boolean);
  if(!ids.length||ids.length>20)throw Error('--ids 必须为 1–20 个');
  for(const id of ids)if(!/^[0-9]{1,20}$/.test(id))throw Error('无效 id：'+id);
  const certId=String(o['--cert-id']),certType=Number(o['--cert-type']);
  if(!/^[0-9]{1,20}$/.test(certId))throw Error('--cert-id 无效');
  if(![1,2].includes(certType))throw Error('--cert-type 必须为 1 或 2');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await listRecords(request,session,selector.shId,certId,certType);
  const missingBefore=ids.filter(id=>!before.rows.some(r=>String(r.id)===id));
  if(missingBefore.length)throw Error('删除前列表缺少记录：'+missingBefore.join(','));
  const changed=await request(session,'form','/cert/deleteMemberCerts',{shId:selector.shId,ids:ids.join(',')},{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('批量删除失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const after=await listRecords(request,session,selector.shId,certId,certType);
  const remaining=ids.filter(id=>after.rows.some(r=>String(r.id)===id));
  if(remaining.length)throw Error('删除后记录仍存在：'+remaining.join(','));
  const report={schemaVersion:1,command:'delete',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},ids,count:ids.length,certId,certType,beforeTotal:before.total,afterTotal:after.total};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,count:report.count,beforeTotal:before.total,afterTotal:after.total}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
