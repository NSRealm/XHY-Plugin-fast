#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `官网功能模块状态工具（普通协会会话）
node site-module-online-cli.cjs update --sh-id 225 --site-id 869 --module-id 9978 --online 0|1 [--branch-id 0] [--admin-id ID] --out 新文件.json
GET getModules 读取当前状态；POST updateModuleStatus（FORM，仅 id/siteId，接口为切换语义）后回查。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='update')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--site-id','--module-id','--online','--branch-id','--admin-id','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--site-id']||!o['--module-id']||o['--online']===undefined||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function modules(request,session,shId,siteId){
  const r=await request(session,'get','/infoApp/web/getModules',{shId,siteId},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取模块列表失败');
  return Array.isArray(r.data)?r.data:[];
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),siteId=String(o['--site-id']),moduleId=String(o['--module-id']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(siteId)||!/^[0-9]{1,20}$/.test(moduleId))throw Error('shId/siteId/moduleId 必须为数字字符串');
  const online=Number(o['--online']); if(![0,1].includes(online))throw Error('--online 必须为 0/1');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await modules(request,session,shId,siteId);
  const found=before.find(x=>String(x.id)===moduleId); if(!found)throw Error('模块不存在：'+moduleId);
  const beforeOnline=Boolean(found.online); let toggled=false;
  if(beforeOnline!==Boolean(online)){
    const changed=await request(session,'form','/infoApp/web/updateModuleStatus',{id:moduleId,siteId},{timeout:60000});
    if(Number(changed?.errno)!==0)throw Error('切换模块状态失败：'+(changed?.errmsg||'errno='+changed?.errno));
    toggled=true;
  }
  const after=await modules(request,session,shId,siteId);
  const current=after.find(x=>String(x.id)===moduleId);
  if(!current||Boolean(current.online)!==Boolean(online))throw Error('模块状态回查不符');
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},siteId,moduleId,beforeOnline,online:Boolean(online),toggled};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,moduleId,beforeOnline,online:report.online,toggled}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
