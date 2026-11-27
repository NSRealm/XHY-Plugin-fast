#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `官网导航栏工具（普通协会会话）
node site-nav-cli.cjs update --sh-id 225 --site-id 869 --nav-bars-file 导航数组.json [--branch-id 0] [--admin-id ID] --out 新文件.json
GET /infoApp/web/headSetting 读取当前 navBars；POST saveNavBars 使用 FORM 编码写入，随后回读核对。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='update')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--site-id','--nav-bars-file','--branch-id','--admin-id','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--site-id']||!o['--nav-bars-file']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),siteId=String(o['--site-id']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(siteId))throw Error('shId/siteId 必须为数字字符串');
  const file=path.resolve(o['--nav-bars-file']); const raw=fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''); let navBars;
  try{const parsed=JSON.parse(raw); navBars=Array.isArray(parsed)?parsed:(Array.isArray(parsed.navBars)?parsed.navBars:null);}catch{throw Error('导航文件不是有效 JSON');}
  if(!Array.isArray(navBars))throw Error('导航文件必须是数组或含 navBars 数组');
  if(navBars.length>200)throw Error('导航项超过 200');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await request(session,'get','/infoApp/web/headSetting',{shId,siteId},{timeout:60000});
  if(Number(before?.errno)!==0)throw Error('读取页头配置失败');
  const changed=await request(session,'form','/infoApp/web/saveNavBars',{shId,siteId,navBars:JSON.stringify(navBars)},{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('更新导航失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const after=await request(session,'get','/infoApp/web/headSetting',{shId,siteId},{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('更新后读取页头失败');
  let actual; try{actual=JSON.parse(after.data?.navBars||'null');}catch{actual=null;}
  const canon=v=>JSON.stringify(v,(k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k2=>[k2,x[k2]])):x);
  if(canon(actual)!==canon(navBars))throw Error('导航回查不符');
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},siteId,navBarCount:navBars.length,navBars};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,siteId,navBarCount:report.navBarCount}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
