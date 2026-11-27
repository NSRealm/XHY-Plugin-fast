#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `证书模板创建/编辑/删除工具（普通协会会话，仅测试模板）
node cert-template-manage-cli.cjs create --sh-id 225 --name 模板名称 --out 新文件.json
node cert-template-manage-cli.cjs update --sh-id 225 --id 模板ID --name 新名称 --out 新文件.json
node cert-template-manage-cli.cjs delete --sh-id 225 --id 模板ID --confirm-id 模板ID --out 新文件.json
create 使用 JSON /cert/createCert；update 使用 JSON /cert/updateCert；delete 使用 FORM /cert/deleteCert（certId）。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(!['create','update','delete'].includes(command))throw Error('未知命令：'+command); const o={};
  const allowed=command==='create'?['--sh-id','--branch-id','--admin-id','--name','--out']:command==='update'?['--sh-id','--branch-id','--admin-id','--id','--name','--out']:['--sh-id','--branch-id','--admin-id','--id','--confirm-id','--out'];
  while(argv.length){const k=argv.shift();if(!allowed.includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--out']||(command==='create'&&!o['--name'])||(command==='update'&&(!o['--id']||!o['--name']))||(command==='delete'&&(!o['--id']||!o['--confirm-id'])))throw Error('缺少必需参数'); return {command,o};
}
async function templates(request,session,shId){
  const r=await request(session,'get','/cert/certList',{shId,page:1,limit:1000},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取证书模板失败');
  const data=r.data?.list||r.data||[];
  return Array.isArray(data)?data:[];
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']); if(!/^[0-9]{1,20}$/.test(shId))throw Error('shId 必须为数字字符串');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  let report;
  if(command==='create'){
    const certName=String(o['--name']); if(!certName.trim()||certName.length>100)throw Error('--name 必须为 1–100 字符');
    const before=await templates(request,session,shId);
    if(before.some(t=>String(t.certName)===certName))throw Error('模板名称已存在：'+certName);
    const payload={shId,certName,certFee:0,type:1,isOnlyOne:false,directoryShow:true,expiredNotice:false,noticeRuleDay:0,applyEnable:false,multiTemplate:false,defaultPageId:0,temporaryValid:false};
    const created=await request(session,'json','/cert/createCert',payload,{timeout:60000});
    if(Number(created?.errno)!==0)throw Error('新增模板失败：'+(created?.errmsg||'errno='+created?.errno));
    const after=await templates(request,session,shId);
    const matches=after.filter(t=>String(t.certName)===certName);
    if(matches.length!==1)throw Error('新增后无法唯一定位模板：'+matches.length);
    report={schemaVersion:1,command:'create',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id:String(matches[0].id),certName,formId:String(matches[0].formId??'')};
  }else if(command==='update'){
    const certId=String(o['--id']); if(!/^[0-9]{1,20}$/.test(certId))throw Error('--id 必须为数字字符串');
    const certName=String(o['--name']); if(!certName.trim()||certName.length>100)throw Error('--name 必须为 1–100 字符');
    const before=await templates(request,session,shId); const found=before.find(t=>String(t.id)===certId); if(!found)throw Error('模板不存在：'+certId);
    const payload={...found,certName};
    const updated=await request(session,'json','/cert/updateCert',payload,{timeout:60000});
    if(Number(updated?.errno)!==0)throw Error('编辑模板失败：'+(updated?.errmsg||'errno='+updated?.errno));
    const after=await templates(request,session,shId); const current=after.find(t=>String(t.id)===certId);
    if(!current||String(current.certName)!==certName)throw Error('编辑后模板名称不符');
    report={schemaVersion:1,command:'update',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id:certId,beforeCertName:String(found.certName??''),certName};
  }else{
    const certId=String(o['--id']); if(!/^[0-9]{1,20}$/.test(certId))throw Error('--id 必须为数字字符串');
    if(String(o['--confirm-id'])!==certId)throw Error('--confirm-id 必须与 --id 相同');
    const before=await templates(request,session,shId); const found=before.find(t=>String(t.id)===certId); if(!found)throw Error('模板不存在：'+certId);
    const deleted=await request(session,'form','/cert/deleteCert',{shId,certId},{timeout:60000});
    if(Number(deleted?.errno)!==0)throw Error('删除模板失败：'+(deleted?.errmsg||'errno='+deleted?.errno));
    const after=await templates(request,session,shId); if(after.some(t=>String(t.id)===certId))throw Error('删除后模板仍存在：'+certId);
    report={schemaVersion:1,command:'delete',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id:certId,certName:String(found.certName??'')};
  }
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,id:report.id}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
