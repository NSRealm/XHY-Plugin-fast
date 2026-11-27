#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `官网页头显示开关工具（普通协会会话）
node site-head-display-cli.cjs update --sh-id 225 --site-id 869 --weather 0|1 --member-count 0|1 [--branch-id 0] [--admin-id ID] --out 新文件.json
GET /infoApp/web/headSetting；POST updateHeadSetting，只改 showWeather/showMemberCount 并回查。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='update')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--site-id','--weather','--member-count','--branch-id','--admin-id','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--site-id']||o['--weather']===undefined||o['--member-count']===undefined||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),siteId=String(o['--site-id']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(siteId))throw Error('shId/siteId 必须为数字字符串');
  const weather=Number(o['--weather']),memberCount=Number(o['--member-count']); if(![0,1].includes(weather)||![0,1].includes(memberCount))throw Error('weather/member-count 必须为 0/1');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const r=await request(session,'get','/infoApp/web/headSetting',{shId,siteId},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取页头配置失败');
  if(String(r.data?.siteId)!==siteId)throw Error('页头配置 siteId 不符');
  const payload={...r.data,shId,siteId,showWeather:Boolean(weather),showMemberCount:Boolean(memberCount)};
  const changed=await request(session,'json','/infoApp/web/updateHeadSetting',payload,{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('更新页头失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const after=await request(session,'get','/infoApp/web/headSetting',{shId,siteId},{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('更新后读取页头失败');
  if(Boolean(after.data?.showWeather)!==Boolean(weather)||Boolean(after.data?.showMemberCount)!==Boolean(memberCount))throw Error('显示开关回查不符');
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},siteId,before:{showWeather:Boolean(r.data?.showWeather),showMemberCount:Boolean(r.data?.showMemberCount)},after:{showWeather:Boolean(weather),showMemberCount:Boolean(memberCount)}};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,siteId}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
