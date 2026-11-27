#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `活动参会者列表只读工具（普通协会会话）
node activity-participants-cli.cjs list --sh-id 225 --activity-id 18774 [--page 1] [--size 20] [--keyword 文本] --out 新文件.json
POST /activity_user/list；只读，不修改报名/签到。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='list')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--branch-id','--admin-id','--activity-id','--page','--size','--keyword','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--activity-id']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),activityId=String(o['--activity-id']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(activityId))throw Error('shId/activityId 必须为数字字符串');
  const page=o['--page']===undefined?1:Number(o['--page']),size=o['--size']===undefined?20:Number(o['--size']);
  if(!Number.isSafeInteger(page)||page<1)throw Error('--page 必须为正整数');
  if(!Number.isSafeInteger(size)||size<1||size>100)throw Error('--size 必须为 1–100');
  const keyword=o['--keyword']??''; if(String(keyword).length>100)throw Error('--keyword 不能超过 100 字符');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const r=await request(session,'json','/activity_user/list',{shId,activityId,page,size,keyword:String(keyword),registrationStatus:1,searchCondition:[]},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('参会者列表查询失败：'+(r?.errmsg||'errno='+r?.errno));
  if(!r.data||!Array.isArray(r.data.list))throw Error('响应缺少 data.list');
  const total=Number(r.data.total); if(!Number.isSafeInteger(total)||total<0)throw Error('响应 data.total 无效');
  const rows=r.data.list.map(x=>({id:String(x.id??''),userId:String(x.userId??''),username:String(x.username??''),mobile:String(x.mobile??''),registrationStatus:x.registrationStatus??null,checkStatus:x.checkStatus??null,registrationTime:String(x.registrationTime??'')}));
  const report={schemaVersion:1,command:'list',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},activityId,page,size,keyword:String(keyword),total,rows};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,activityId,total,rows:rows.length}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
