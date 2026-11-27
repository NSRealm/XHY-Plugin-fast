#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const ALLOWED = new Set(['title', 'moduleWidth', 'showColumnsNum', 'articleIds', 'categorySn', 'selectType']);
const HELP = `官网功能模块设置编辑工具（普通协会会话，仅测试模块）
node site-module-settings-cli.cjs update --sh-id 225 --site-id 869 --module-id 13877 --settings-json '{"moduleWidth":"90%"}' [--branch-id 0] [--admin-id ID] --out 新文件.json
允许字段：title/moduleWidth/showColumnsNum/articleIds/categorySn/selectType；不传其他字段。merge 到 settings 后 POST updateModule 并回查。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='update')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--site-id','--module-id','--settings-json','--settings-file','--branch-id','--admin-id','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--site-id']||!o['--module-id']||!o['--out']||(!o['--settings-json']&&!o['--settings-file']))throw Error('缺少必需参数'); return {command,o};
}
async function modules(request,session,shId,siteId){
  const r=await request(session,'get','/infoApp/web/getModules',{shId,siteId},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取模块列表失败'); return Array.isArray(r.data)?r.data:(r.data?.list||[]);
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),siteId=String(o['--site-id']),moduleId=String(o['--module-id']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(siteId)||!/^[0-9]{1,20}$/.test(moduleId))throw Error('shId/siteId/moduleId 必须为数字字符串');
  let settings; try{settings=JSON.parse(o['--settings-file']?fs.readFileSync(path.resolve(o['--settings-file']),'utf8').replace(/^\uFEFF/,''):String(o['--settings-json']));}catch{throw Error('settings JSON 无效');}
  if(!settings||typeof settings!=='object'||Array.isArray(settings)||!Object.keys(settings).length)throw Error('settings 必须为非空对象');
  for(const k of Object.keys(settings))if(!ALLOWED.has(k))throw Error('不允许的 settings 字段：'+k);
  if(Object.hasOwn(settings,'moduleWidth')&&!/^[0-9]{1,3}%$/.test(String(settings.moduleWidth)))throw Error('moduleWidth 必须形如 90%');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await modules(request,session,shId,siteId); const found=before.find(m=>String(m.id)===moduleId); if(!found)throw Error('模块不存在：'+moduleId);
  const payload=JSON.parse(JSON.stringify(found)); delete payload.createTime; delete payload.updateTime; payload.shId=shId; payload.siteId=siteId; payload.settings={...(payload.settings||{}),...settings};
  const updated=await request(session,'json','/infoApp/web/updateModule',payload,{timeout:60000});
  if(Number(updated?.errno)!==0)throw Error('编辑模块设置失败：'+(updated?.errmsg||'errno='+updated?.errno));
  const after=await modules(request,session,shId,siteId); const current=after.find(m=>String(m.id)===moduleId); if(!current)throw Error('编辑后模块不存在');
  for(const [k,v] of Object.entries(settings))if(String(current.settings?.[k])!==String(v))throw Error('设置回查不符：'+k);
  const beforeSettings={}; for(const k of Object.keys(settings))beforeSettings[k]=found.settings?.[k];
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},siteId,id:moduleId,before:beforeSettings,after:settings};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,id:moduleId}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
