#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `官网功能模块新增/编辑/删除工具（普通协会会话，仅测试模块）
node site-module-create-cli.cjs create --sh-id 225 --site-id 869 --title 标题 --template-id 9978 [--branch-id 0] [--admin-id ID] --out 新文件.json
node site-module-create-cli.cjs update --sh-id 225 --site-id 869 --id 模块ID --title 新标题 [--branch-id 0] [--admin-id ID] --out 新文件.json
node site-module-create-cli.cjs delete --sh-id 225 --site-id 869 --id 模块ID --confirm-id 模块ID [--branch-id 0] [--admin-id ID] --out 新文件.json
克隆模板模块 settings，新模块 online=false、sortOrder 置后；POST addModule 后按唯一标题回查。update 改 settings.title；delete 使用 FORM deleteModule。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(!['create','update','delete'].includes(command))throw Error('未知命令：'+command); const o={};
  const allowed=command==='create'?['--sh-id','--site-id','--title','--template-id','--branch-id','--admin-id','--out']:command==='update'?['--sh-id','--site-id','--id','--title','--branch-id','--admin-id','--out']:['--sh-id','--site-id','--id','--confirm-id','--branch-id','--admin-id','--out'];
  while(argv.length){const k=argv.shift();if(!allowed.includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--site-id']||!o['--out'])throw Error('缺少必需参数');
  if(command==='create'&&(!o['--title']||!o['--template-id']))throw Error('缺少必需参数');
  if(command==='update'&&(!o['--id']||!o['--title']))throw Error('缺少必需参数');
  if(command==='delete'&&(!o['--id']||!o['--confirm-id']))throw Error('缺少必需参数');
  return {command,o};
}
async function modules(request,session,shId,siteId){
  const r=await request(session,'get','/infoApp/web/getModules',{shId,siteId},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取模块列表失败');
  return Array.isArray(r.data)?r.data:(r.data?.list||[]);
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
  let report;
  if(command==='create'){
    const title=String(o['--title']),templateId=String(o['--template-id']);
    if(!/^[0-9]{1,20}$/.test(templateId))throw Error('--template-id 必须为数字字符串');
    if(!title.trim()||title.length>100)throw Error('--title 必须为 1–100 字符');
    const before=await modules(request,session,shId,siteId); if(before.some(m=>String(m.settings?.title??'')===title))throw Error('模块标题已存在：'+title);
    const tpl=before.find(m=>String(m.id)===templateId); if(!tpl)throw Error('模板模块不存在：'+templateId);
    const payload=JSON.parse(JSON.stringify(tpl)); delete payload.id; delete payload.createTime; delete payload.updateTime;
    payload.shId=shId; payload.siteId=siteId; payload.online=false; payload.sortOrder=Math.max(0,...before.map(m=>Number(m.sortOrder)||0))+1;
    payload.settings={...(payload.settings||{}),title};
    const created=await request(session,'json','/infoApp/web/addModule',payload,{timeout:60000});
    if(Number(created?.errno)!==0)throw Error('新增模块失败：'+(created?.errmsg||'errno='+created?.errno));
    const after=await modules(request,session,shId,siteId); const matches=after.filter(m=>String(m.settings?.title??'')===title);
    if(matches.length!==1)throw Error('新增后无法唯一定位模块：'+matches.length);
    report={schemaVersion:1,command:'create',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},siteId,id:String(matches[0].id),title,online:Boolean(matches[0].online),templateModuleId:templateId};
  }else if(command==='update'){
    const moduleId=String(o['--id']),title=String(o['--title']);
    if(!/^[0-9]{1,20}$/.test(moduleId))throw Error('--id 必须为数字字符串');
    if(!title.trim()||title.length>100)throw Error('--title 必须为 1–100 字符');
    const before=await modules(request,session,shId,siteId); const found=before.find(m=>String(m.id)===moduleId); if(!found)throw Error('模块不存在：'+moduleId);
    if(before.some(m=>String(m.id)!==moduleId&&String(m.settings?.title??'')===title))throw Error('模块标题已存在：'+title);
    const payload=JSON.parse(JSON.stringify(found)); delete payload.createTime; delete payload.updateTime; payload.shId=shId; payload.siteId=siteId; payload.settings={...(payload.settings||{}),title};
    const updated=await request(session,'json','/infoApp/web/updateModule',payload,{timeout:60000});
    if(Number(updated?.errno)!==0)throw Error('编辑模块失败：'+(updated?.errmsg||'errno='+updated?.errno));
    const after=await modules(request,session,shId,siteId); const current=after.find(m=>String(m.id)===moduleId);
    if(!current||String(current.settings?.title??'')!==title)throw Error('编辑后模块标题不符');
    report={schemaVersion:1,command:'update',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},siteId,id:moduleId,beforeTitle:String(found.settings?.title??''),title};
  }else{
    const moduleId=String(o['--id']);
    if(!/^[0-9]{1,20}$/.test(moduleId))throw Error('--id 必须为数字字符串');
    if(String(o['--confirm-id'])!==moduleId)throw Error('--confirm-id 必须与 --id 相同');
    const before=await modules(request,session,shId,siteId); const found=before.find(m=>String(m.id)===moduleId); if(!found)throw Error('模块不存在：'+moduleId);
    const deleted=await request(session,'form','/infoApp/web/deleteModule',{id:moduleId,siteId},{timeout:60000});
    if(Number(deleted?.errno)!==0)throw Error('删除模块失败：'+(deleted?.errmsg||'errno='+deleted?.errno));
    const after=await modules(request,session,shId,siteId); if(after.some(m=>String(m.id)===moduleId))throw Error('删除后模块仍存在：'+moduleId);
    report={schemaVersion:1,command:'delete',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},siteId,id:moduleId,title:String(found.settings?.title??''),deleted:true};
  }
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,id:report.id}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
