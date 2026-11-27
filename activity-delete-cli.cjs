#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput, previewOrProceed } = require('./packages/core/write-guard.cjs');
const HELP = `活动删除工具（普通协会会话）
node activity-delete-cli.cjs delete --sh-id ID --id 活动ID --confirm-id 活动ID --out 新文件.json [--submit]
写前按 detailV3 核对目标存在；默认预览，--submit 执行 FORM /activity/{id}/delete 并按 detailV3 回查确认消失。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='delete')throw Error('未知命令：'+command); const o={};
  while(argv.length){
    const k=argv.shift();
    if(k==='--submit'){if(o.submit)throw Error('重复参数：--submit');o.submit=true;continue;}
    if(!['--sh-id','--branch-id','--admin-id','--id','--confirm-id','--out'].includes(k))throw Error('无效参数：'+k);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);
    o[k]=argv.shift();
  }
  if(!o['--sh-id']||!o['--id']||!o['--confirm-id']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function readDetail(request,session,shId,activityId){
  try{
    const r=await request(session,'get',`/activity/${activityId}/detailV3`,{shId},{timeout:60000});
    return r?.errno===0||r?.errno==='0'?r.data?.activity||null:null;
  }catch{return null;}
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),activityId=String(o['--id']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(activityId))throw Error('shId/id 必须为数字字符串');
  if(String(o['--confirm-id'])!==activityId)throw Error('--confirm-id 必须与 --id 相同');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const outSlot=reserveOutput(o['--out']);
  try{
    const request=deps.request||apiRequest;
    const found=await readDetail(request,session,shId,activityId);
    if(!found)throw Error('删除前无法通过 detailV3 确认活动存在：'+activityId);
    const title=String(found.title??'');
    const preview=previewOrProceed({submit:!!o.submit,preview:{command:'delete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id:activityId,title}});
    if(preview){outSlot.commit(redact(preview,session));console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,id:activityId,title}));return;}
    const deleted=await request(session,'form',`/activity/${activityId}/delete`,{shId},{timeout:60000});
    if(Number(deleted?.errno)!==0)throw Error('删除活动失败：'+(deleted?.errmsg||'errno='+deleted?.errno));
    const afterDetail=await readDetail(request,session,shId,activityId);
    if(afterDetail)throw Error('删除后活动 detailV3 仍可读取：'+activityId);
    const report={schemaVersion:1,command:'delete',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id:activityId,title};
    outSlot.commit(redact(report,session));
    console.log(JSON.stringify({out:outSlot.path,status:report.status,id:activityId}));
  }catch(e){outSlot.abort();throw e;}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
