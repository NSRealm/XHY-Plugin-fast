#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `活动标题编辑工具（普通协会会话，仅测试活动）
node activity-update-cli.cjs edit --sh-id 225 --id 活动ID --title 新标题 --out 新文件.json
GET /activity/{id}/detailV3 后带完整 activity 提交 /activity/update；只改 title，去掉会重复创建的会议/直播/跳转配置。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='edit')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--branch-id','--admin-id','--id','--title','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--id']||!o['--title']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),activityId=String(o['--id']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(activityId))throw Error('shId/id 必须为数字字符串');
  const title=String(o['--title']); if(!title.trim()||title.length>100)throw Error('--title 必须为 1–100 字符');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await request(session,'get',`/activity/${activityId}/detailV3`,{shId},{timeout:60000});
  if(Number(before?.errno)!==0||!before.data?.activity)throw Error('读取活动失败');
  const payload={...before.data.activity,id:Number.isSafeInteger(Number(activityId))?Number(activityId):activityId,title};
  delete payload.tencentMeeting; delete payload.activityLive; delete payload.activityJump;
  const changed=await request(session,'json','/activity/update',payload,{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('编辑活动失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const after=await request(session,'get',`/activity/${activityId}/detailV3`,{shId},{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('编辑后读取活动失败');
  if(String(after.data?.activity?.title)!==title)throw Error('编辑后标题不符');
  const report={schemaVersion:1,command:'edit',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id:activityId,beforeTitle:String(before.data.activity.title??''),title};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,id:activityId,title}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
