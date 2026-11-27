#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `官网全局配置工具（普通协会会话）
node site-global-cli.cjs inspect --sh-id 225 --site-id 869 [--branch-id 0] [--admin-id ID] --out 新文件.json
node site-global-cli.cjs update --sh-id 225 --site-id 869 --theme-color #0099ff [--branch-id 0] [--admin-id ID] --out 新文件.json
GET 读取 /infoApp/web/globalSetting；update 先读完整配置，再 POST updateGlobalSetting，只改 themeColor 并回查。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(!['inspect','update'].includes(command))throw Error('未知命令：'+command); const o={};
  const allowed=command==='inspect'?['--sh-id','--site-id','--branch-id','--admin-id','--out']:['--sh-id','--site-id','--theme-color','--branch-id','--admin-id','--out'];
  while(argv.length){const k=argv.shift();if(!allowed.includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--site-id']||!o['--out']||(command==='update'&&!o['--theme-color']))throw Error('缺少必需参数'); return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),siteId=String(o['--site-id']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(siteId))throw Error('shId/siteId 必须为数字字符串');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const r=await request(session,'get','/infoApp/web/globalSetting',{shId,siteId},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取全局配置失败：'+(r?.errmsg||'errno='+r?.errno));
  if(String(r.data?.siteId)!==siteId)throw Error('全局配置 siteId 不符');
  let report;
  if(command==='update'){
    const themeColor=String(o['--theme-color']); if(!/^#[0-9a-fA-F]{6}$/.test(themeColor))throw Error('--theme-color 必须为 #RRGGBB');
    const payload={...r.data,shId,siteId,themeColor};
    const changed=await request(session,'json','/infoApp/web/updateGlobalSetting',payload,{timeout:60000});
    if(Number(changed?.errno)!==0)throw Error('更新全局配置失败：'+(changed?.errmsg||'errno='+changed?.errno));
    const after=await request(session,'get','/infoApp/web/globalSetting',{shId,siteId},{timeout:60000});
    if(Number(after?.errno)!==0)throw Error('更新后读取全局配置失败');
    if(String(after.data?.themeColor)!==themeColor)throw Error('themeColor 回查不符');
    report={schemaVersion:1,command:'update',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},siteId,beforeThemeColor:String(r.data?.themeColor??''),themeColor};
  }else{
    report={schemaVersion:1,command:'inspect',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},siteId,global:r.data};
  }
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,siteId,themeColor:r.data.themeColor}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
