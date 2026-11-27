#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `证书模板页面新增/改名/删除工具（普通协会会话，仅测试模板）
node cert-template-page-cli.cjs add --sh-id 225 --cert-id 模板ID --page-name 页面名称 [--branch-id 0] [--admin-id ID] --out 新文件.json
node cert-template-page-cli.cjs update --sh-id 225 --cert-id 模板ID --page-id 页面ID --page-name 新名称 [--branch-id 0] [--admin-id ID] --out 新文件.json
node cert-template-page-cli.cjs delete --sh-id 225 --cert-id 模板ID --page-id 页面ID --confirm-id 页面ID [--branch-id 0] [--admin-id ID] --out 新文件.json
GET /cert/certList 定位 formId；POST /form/addPage；GET /form/pageWithAnswer 按页面名称回查。update 用 /form/updatePage；delete 使用 FORM /form/deletePage。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(!['add','update','delete'].includes(command))throw Error('未知命令：'+command); const o={};
  const allowed=command==='add'?['--sh-id','--cert-id','--page-name','--branch-id','--admin-id','--out']:command==='update'?['--sh-id','--cert-id','--page-id','--page-name','--branch-id','--admin-id','--out']:['--sh-id','--cert-id','--page-id','--confirm-id','--branch-id','--admin-id','--out'];
  while(argv.length){const k=argv.shift();if(!allowed.includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--cert-id']||!o['--out'])throw Error('缺少必需参数');
  if(command==='add'&&!o['--page-name'])throw Error('缺少必需参数');
  if(command==='update'&&(!o['--page-id']||!o['--page-name']))throw Error('缺少必需参数');
  if(command==='delete'&&(!o['--page-id']||!o['--confirm-id']))throw Error('缺少必需参数');
  return {command,o};
}
async function templates(request,session,shId){
  const r=await request(session,'get','/cert/certList',{shId,page:1,limit:1000},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取证书模板失败'); const data=r.data?.list||r.data||[]; return Array.isArray(data)?data:[];
}
async function pages(request,session,shId,formId){
  const r=await request(session,'get','/form/pageWithAnswer',{shId,formId,recordId:''},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取模板页面失败'); return Array.isArray(r.data)?r.data:[];
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),certId=String(o['--cert-id']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(certId))throw Error('shId/cert-id 必须为数字字符串');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const list=await templates(request,session,shId); const tpl=list.find(t=>String(t.id)===certId); if(!tpl)throw Error('模板不存在：'+certId);
  const formId=String(tpl.formId??''); if(!/^[0-9]{1,20}$/.test(formId))throw Error('模板 formId 无效');
  let report;
  if(command==='add'){
    const pageName=String(o['--page-name']); if(!pageName.trim()||pageName.length>100)throw Error('--page-name 必须为 1–100 字符');
    const before=await pages(request,session,shId,formId); if(before.some(p=>String(p.pageName)===pageName))throw Error('页面名称已存在：'+pageName);
    const added=await request(session,'json','/form/addPage',{shId,formId,pageName,subjectType:7},{timeout:60000});
    if(Number(added?.errno)!==0)throw Error('新增页面失败：'+(added?.errmsg||'errno='+added?.errno));
    const after=await pages(request,session,shId,formId); const matches=after.filter(p=>String(p.pageName)===pageName);
    if(matches.length!==1)throw Error('新增后无法唯一定位页面：'+matches.length);
    report={schemaVersion:1,command:'add',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},certId,formId,pageId:String(matches[0].id),pageName};
  }else if(command==='update'){
    const pageId=String(o['--page-id']),pageName=String(o['--page-name']);
    if(!/^[0-9]{1,20}$/.test(pageId))throw Error('--page-id 必须为数字字符串');
    if(!pageName.trim()||pageName.length>100)throw Error('--page-name 必须为 1–100 字符');
    const before=await pages(request,session,shId,formId); const found=before.find(p=>String(p.id)===pageId); if(!found)throw Error('页面不存在：'+pageId);
    if(before.some(p=>String(p.id)!==pageId&&String(p.pageName)===pageName))throw Error('页面名称已存在：'+pageName);
    const payload={...found,pageName}; delete payload.pageFieldAnswers;
    const updated=await request(session,'json','/form/updatePage',payload,{timeout:60000});
    if(Number(updated?.errno)!==0)throw Error('改名页面失败：'+(updated?.errmsg||'errno='+updated?.errno));
    const after=await pages(request,session,shId,formId); const current=after.find(p=>String(p.id)===pageId);
    if(!current||String(current.pageName)!==pageName)throw Error('改名后页面名称不符');
    report={schemaVersion:1,command:'update',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},certId,formId,pageId,pageName,beforePageName:String(found.pageName??'')};
  }else{
    const pageId=String(o['--page-id']);
    if(!/^[0-9]{1,20}$/.test(pageId))throw Error('--page-id 必须为数字字符串');
    if(String(o['--confirm-id'])!==pageId)throw Error('--confirm-id 必须与 --page-id 相同');
    const before=await pages(request,session,shId,formId); const found=before.find(p=>String(p.id)===pageId); if(!found)throw Error('页面不存在：'+pageId);
    const deleted=await request(session,'form','/form/deletePage',{shId,pageId},{timeout:60000});
    if(Number(deleted?.errno)!==0)throw Error('删除页面失败：'+(deleted?.errmsg||'errno='+deleted?.errno));
    const after=await pages(request,session,shId,formId); if(after.some(p=>String(p.id)===pageId))throw Error('删除后页面仍存在：'+pageId);
    report={schemaVersion:1,command:'delete',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},certId,formId,pageId,pageName:String(found.pageName??''),deleted:true};
  }
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,certId,pageId:report.pageId}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
