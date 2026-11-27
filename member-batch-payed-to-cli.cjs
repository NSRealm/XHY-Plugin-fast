#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `批量设置会员已缴费至（普通协会会话）
node member-batch-payed-to-cli.cjs update --sh-id ID [--branch-id 0] [--admin-id ID] --member-ids 1,2 --payed-to yyyy-MM-dd --out 新文件.json
先 GET /user/memberDetail 读取 payedTo，POST /user/batchUpdatePayedTo，再 GET 回查。
只改已缴费至；不自动重试。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'update') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--member-ids','--payed-to','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--member-ids']||!o['--payed-to']||!o['--out'])throw Error('缺少必需参数');
  return {command,o};
}
function findPayedTo(data){
  let found=null;
  const walk=v=>{if(found!==null||!v||typeof v!=='object')return;if(v.fieldProperty==='payedTo'){found=String(v.answer??'');return;}for(const x of Object.values(v))if(typeof x==='object')walk(x);};
  walk(data);
  if(found===null&&typeof data?.payedTo==='string')found=data.payedTo;
  return found;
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
  const payedTo=String(o['--payed-to']);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(payedTo))throw Error('--payed-to 必须为 yyyy-MM-dd');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=[];
  for(const id of memberIds){const d=await request(session,'get','/user/memberDetail',{shId:selector.shId,memberId:id},{timeout:60000});if(Number(d?.errno)!==0)throw Error('读取会员失败：'+id);before.push({memberId:id,payedTo:findPayedTo(d.data)});}
  const changed=await request(session,'form','/user/batchUpdatePayedTo',{shId:selector.shId,memberIds:memberIds.join(','),payedTo},{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('更新已缴费至失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const after=[];
  for(const id of memberIds){const d=await request(session,'get','/user/memberDetail',{shId:selector.shId,memberId:id},{timeout:60000});if(Number(d?.errno)!==0)throw Error('回查会员失败：'+id);const value=findPayedTo(d.data);if(!String(value??'').startsWith(payedTo))throw Error('回查 payedTo 不符：'+id+'='+value);after.push({memberId:id,payedTo:value});}
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},memberIds,payedTo,before,after};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,memberIds,payedTo}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
