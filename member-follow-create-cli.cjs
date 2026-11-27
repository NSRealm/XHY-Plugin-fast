#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `会员跟进新建工具（普通协会会话，无字段类型）
node member-follow-create-cli.cjs create --sh-id ID [--branch-id 0] [--admin-id ID] --member-id ID --type-id ID --form-id ID --publish-time 'YYYY-MM-DD HH:mm:ss' --admin-name 名称 --out 新文件.json
POST /memberFollow/createByMember；answers 必须为对象（空数组会触发服务端异常）。
创建后按 typeId+publishTime 查列表定位新记录；不自动删除。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'create') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--member-id','--type-id','--form-id','--publish-time','--admin-name','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--member-id']||!o['--type-id']||!o['--form-id']||!o['--publish-time']||!o['--admin-name']||!o['--out'])throw Error('缺少必需参数');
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
  const memberId=String(o['--member-id']), typeId=String(o['--type-id']), formId=String(o['--form-id']), publishTime=String(o['--publish-time']);
  if(!/^[0-9]{1,20}$/.test(memberId)||!/^[0-9]{1,20}$/.test(typeId)||!/^[0-9]{1,20}$/.test(formId))throw Error('ID 必须为数字字符串');
  if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(publishTime))throw Error('--publish-time 格式无效');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await request(session,'get','/memberFollow/list',{shId:selector.shId,page:1,size:20},{timeout:60000});
  if(Number(before?.errno)!==0)throw Error('读取跟进列表失败');
  const beforeIds=new Set((before.data.list||[]).map(r=>String(r.id)));
  const payload={shId:selector.shId,memberIds:[memberId],publishTime,typeId,adminName:String(o['--admin-name']),adminId:String(session.adminId),formId,answers:{shId:selector.shId,subjectId:'0',subjectType:8,answers:[]}};
  const created=await request(session,'json','/memberFollow/createByMember',payload,{timeout:60000});
  if(Number(created?.errno)!==0)throw Error('新建跟进失败：'+(created?.errmsg||'errno='+created?.errno));
  const after=await request(session,'get','/memberFollow/list',{shId:selector.shId,page:1,size:20},{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('新建后列表查询失败');
  const candidates=(after.data.list||[]).filter(r=>String(r.typeId)===typeId&&String(r.publishTime)===publishTime&&!beforeIds.has(String(r.id)));
  if(!candidates.length)throw Error('新建后未定位到新跟进记录');
  candidates.sort((a,b)=>{const bi=BigInt(String(b.id)),ai=BigInt(String(a.id));return bi>ai?1:bi<ai?-1:0;});
  const row=candidates[0];
  const report={schemaVersion:1,command:'create',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},memberId,typeId,formId,publishTime,adminName:payload.adminName,followId:String(row.id),subjectId:String(row.subjectId??''),totalBefore:Number(before.data.total),totalAfter:Number(after.data.total)};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,followId:report.followId,totalBefore:report.totalBefore,totalAfter:report.totalAfter}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
