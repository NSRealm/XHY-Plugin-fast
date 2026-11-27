#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `批量设置会员会籍到期时间（普通协会会话）
node member-batch-expire-cli.cjs update --sh-id ID [--branch-id 0] [--admin-id ID] --member-ids 1,2 --expire-time yyyy-MM-dd --out 新文件.json
先 GET /user/memberDetail 提取 expireTime，POST /user/updateExpireTime，再 GET 回查。
只改到期时间；不自动重试。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'update') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--member-ids','--expire-time','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--member-ids']||!o['--expire-time']||!o['--out'])throw Error('缺少必需参数');
  return {command,o};
}
function findExpire(data){
  let found=null;
  const walk=v=>{if(found!==null||!v||typeof v!=='object')return;if(v.fieldProperty==='expireTime'){found=String(v.answer??'');return;}for(const x of Object.values(v))if(typeof x==='object')walk(x);};
  walk(data);return found;
}
async function main(argv=process.argv.slice(2), deps={}) {
  const {command,o}=parse([...argv]);
  if(command==='help'){console.log(HELP);return;}
  const selector={shId:String(o['--sh-id'])};
  if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']);
  if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector);
  if(!session)throw Error('没有匹配会话，请先登录');
  const memberIds=String(o['--member-ids']).split(',').map(x=>x.trim()).filter(Boolean);
  if(!memberIds.length||memberIds.length>20)throw Error('--member-ids 必须为 1–20 个');
  for(const id of memberIds)if(!/^[0-9]{1,20}$/.test(id))throw Error('无效 memberId：'+id);
  const expireTime=String(o['--expire-time']);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(expireTime))throw Error('--expire-time 必须为 yyyy-MM-dd');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=[];
  for(const id of memberIds){const d=await request(session,'get','/user/memberDetail',{shId:selector.shId,memberId:id},{timeout:60000});if(Number(d?.errno)!==0)throw Error('读取会员失败：'+id);before.push({memberId:id,expireTime:findExpire(d.data)});}
  const changed=await request(session,'form','/user/updateExpireTime',{shId:selector.shId,memberIds:memberIds.join(','),expireTime},{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('更新到期时间失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const after=[];
  for(const id of memberIds){const d=await request(session,'get','/user/memberDetail',{shId:selector.shId,memberId:id},{timeout:60000});if(Number(d?.errno)!==0)throw Error('回查会员失败：'+id);const value=findExpire(d.data);if(value!==expireTime)throw Error('回查 expireTime 不符：'+id+'='+value);after.push({memberId:id,expireTime:value});}
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},memberIds,expireTime,before,after};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,memberIds,expireTime}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
