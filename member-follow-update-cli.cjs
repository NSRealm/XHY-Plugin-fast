#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `会员跟进更新工具（普通协会会话，无字段类型）
node member-follow-update-cli.cjs update --sh-id ID [--branch-id 0] [--admin-id ID] --follow-id ID --type-id ID --form-id ID --publish-time 'YYYY-MM-DD HH:mm:ss' --admin-name 名称 --out 新文件.json
先确认记录在第一页；POST /memberFollow/update（answers 必须为对象）；再按列表回查发布时间。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'update') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--follow-id','--type-id','--form-id','--publish-time','--admin-name','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--follow-id']||!o['--type-id']||!o['--form-id']||!o['--publish-time']||!o['--admin-name']||!o['--out'])throw Error('缺少必需参数');
  return {command,o};
}
async function main(argv=process.argv.slice(2), deps={}) {
  const {command,o}=parse([...argv]);
  if(command==='help'){console.log(HELP);return;}
  const selector={shId:String(o['--sh-id'])};
  if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']);
  if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector);
  if(!session)throw Error('没有匹配会话，请先登录');
  const followId=String(o['--follow-id']),typeId=String(o['--type-id']),formId=String(o['--form-id']),publishTime=String(o['--publish-time']);
  if(!/^[0-9]{1,20}$/.test(followId)||!/^[0-9]{1,20}$/.test(typeId)||!/^[0-9]{1,20}$/.test(formId))throw Error('ID 必须为数字字符串');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await request(session,'get','/memberFollow/list',{shId:selector.shId,page:1,size:20},{timeout:60000});
  if(Number(before?.errno)!==0)throw Error('读取跟进列表失败');
  const row=(before.data.list||[]).find(r=>String(r.id)===followId);
  if(!row)throw Error('目标跟进不在第一页，拒绝更新');
  const payload={id:followId,shId:selector.shId,publishTime,typeId,adminName:String(o['--admin-name']),adminId:String(session.adminId),formId,answers:{shId:selector.shId,subjectId:'0',subjectType:8,answers:[]}};
  const updated=await request(session,'json','/memberFollow/update',payload,{timeout:60000});
  if(Number(updated?.errno)!==0)throw Error('更新跟进失败：'+(updated?.errmsg||'errno='+updated?.errno));
  const after=await request(session,'get','/memberFollow/list',{shId:selector.shId,page:1,size:20},{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('更新后列表查询失败');
  const afterRow=(after.data.list||[]).find(r=>String(r.id)===followId);
  if(!afterRow)throw Error('更新后记录不在第一页');
  if(String(afterRow.publishTime)!==publishTime)throw Error('回查发布时间不符');
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},followId,typeId,formId,before:{publishTime:String(row.publishTime??'')},after:{publishTime:String(afterRow.publishTime??'')}};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,followId,before:report.before.publishTime,after:report.after.publishTime}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
