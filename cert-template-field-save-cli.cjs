#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput, previewOrProceed } = require('./packages/core/write-guard.cjs');
const HELP = `证书模板字段写入工具（普通协会会话）
node cert-template-field-save-cli.cjs create --sh-id ID --form-id 表单ID --page-id 页面ID --field-name 名称 --out 新文件.json [--submit]
node cert-template-field-save-cli.cjs update --sh-id ID --form-id 表单ID --field-id 字段ID --field-name 新名称 --out 新文件.json [--submit]
node cert-template-field-save-cli.cjs delete --sh-id ID --form-id 表单ID --field-id 字段ID --out 新文件.json [--submit]
写前核对模板字段归属；默认预览，--submit 才执行写入或删除并回查。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(!['create','update','delete'].includes(command))throw Error('未知命令：'+command); const o={};
  const allowed=command==='create'?['--sh-id','--branch-id','--admin-id','--form-id','--page-id','--field-name','--out']:command==='update'?['--sh-id','--branch-id','--admin-id','--form-id','--field-id','--field-name','--out']:['--sh-id','--branch-id','--admin-id','--form-id','--field-id','--out'];
  while(argv.length){const k=argv.shift();if(k==='--submit'){if(o.submit)throw Error('重复参数：--submit');o.submit=true;continue;}if(!allowed.includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--form-id']||!o['--out']||(command==='create'&&(!o['--page-id']||!o['--field-name']))||(command==='update'&&(!o['--field-id']||!o['--field-name']))||(command==='delete'&&!o['--field-id']))throw Error('缺少必需参数'); return {command,o};
}
async function pages(request,session,shId,formId){
  const r=await request(session,'get','/form/pageWithAnswer',{shId,formId,recordId:''},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取模板字段失败');
  return r.data||[];
}
function allFields(ps){return ps.flatMap(p=>(p.pageFieldAnswers||[]).flatMap(g=>g.fields||[]));}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const selector={shId:String(o['--sh-id'])}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  if(!/^[0-9]{1,20}$/.test(selector.shId))throw Error('shId 必须为数字字符串');
  const formId=String(o['--form-id']); if(!/^[0-9]{1,20}$/.test(formId))throw Error('form-id 必须为数字字符串');
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const outSlot=reserveOutput(o['--out']);
  try{
    const request=deps.request||apiRequest;
    let report;
    if(command==='create'){
      const pageId=String(o['--page-id']); if(!/^[0-9]{1,20}$/.test(pageId))throw Error('page-id 必须为数字字符串');
      const fieldName=String(o['--field-name']); if(!fieldName.trim()||fieldName.length>100)throw Error('field-name 必须为 1–100 字符');
      const before=allFields(await pages(request,session,selector.shId,formId));
      if(before.some(f=>String(f.fieldName)===fieldName||String(f.questionTitle)===fieldName))throw Error('字段名称已存在：'+fieldName);
      const sortOrder=before.reduce((m,f)=>Math.max(m,Number(f.sortOrder)||0),0)+1;
      const payload={shId:selector.shId,formId,pageId,subjectType:7,paramType:'input',refId:'-1',required:false,canExport:true,onShow:1,editable:true,sortOrder,formParamLimit:{},option:[],fieldName};
      const preview=previewOrProceed({submit:!!o.submit,preview:{command:'create',formId,pageId,fieldName,payload}});
      if(preview){outSlot.commit(redact(preview,session));console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,command:'create',fieldName}));return;}
      const saved=await request(session,'json','/form/save',payload,{timeout:60000});
      if(Number(saved?.errno)!==0)throw Error('新增字段失败：'+(saved?.errmsg||'errno='+saved?.errno));
      const after=allFields(await pages(request,session,selector.shId,formId));
      const matches=after.filter(f=>String(f.fieldName)===fieldName||String(f.questionTitle)===fieldName);
      if(matches.length!==1)throw Error('新增后无法唯一定位字段：'+matches.length);
      report={schemaVersion:1,command:'create',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},formId,pageId,fieldId:String(matches[0].id),fieldName,responseData:saved.data??null};
    }else if(command==='update'){
      const fieldId=String(o['--field-id']); if(!/^[0-9]{1,20}$/.test(fieldId))throw Error('field-id 必须为数字字符串');
      const fieldName=String(o['--field-name']); if(!fieldName.trim()||fieldName.length>100)throw Error('field-name 必须为 1–100 字符');
      const beforePages=await pages(request,session,selector.shId,formId);
      const before=allFields(beforePages);
      const field=before.find(f=>String(f.id)===fieldId); if(!field)throw Error('模板中找不到字段：'+fieldId);
      const page=beforePages.find(p=>(p.pageFieldAnswers||[]).some(g=>(g.fields||[]).some(f=>String(f.id)===fieldId)));
      if(!page)throw Error('无法确定字段页面');
      if(before.some(f=>String(f.id)!==fieldId&&(String(f.fieldName)===fieldName||String(f.questionTitle)===fieldName)))throw Error('字段名称已存在：'+fieldName);
      const base={...field}; delete base.questionTitle; delete base.answer; delete base.answerValue;
      const payload={...base,shId:selector.shId,formId,pageId:String(page.id),id:fieldId,fieldName};
      const preview=previewOrProceed({submit:!!o.submit,preview:{command:'update',formId,fieldId,beforeFieldName:String(field.fieldName??''),fieldName}});
      if(preview){outSlot.commit(redact(preview,session));console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,command:'update',fieldId}));return;}
      const saved=await request(session,'json','/form/save',payload,{timeout:60000});
      if(Number(saved?.errno)!==0)throw Error('编辑字段失败：'+(saved?.errmsg||'errno='+saved?.errno));
      const after=allFields(await pages(request,session,selector.shId,formId));
      const updated=after.find(f=>String(f.id)===fieldId);
      if(!updated||String(updated.fieldName)!==fieldName)throw Error('编辑后字段名称不符');
      report={schemaVersion:1,command:'update',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},formId,pageId:String(page.id),fieldId,beforeFieldName:String(field.fieldName??''),fieldName,afterFieldName:String(updated.fieldName)};
    }else{
      const fieldId=String(o['--field-id']); if(!/^[0-9]{1,20}$/.test(fieldId))throw Error('field-id 必须为数字字符串');
      const before=allFields(await pages(request,session,selector.shId,formId));
      const field=before.find(f=>String(f.id)===fieldId); if(!field)throw Error('模板中找不到字段：'+fieldId);
      const preview=previewOrProceed({submit:!!o.submit,preview:{command:'delete',formId,fieldId,fieldName:String(field.fieldName??'')}});
      if(preview){outSlot.commit(redact(preview,session));console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,command:'delete',fieldId}));return;}
      const deleted=await request(session,'get','/form/delete',{shId:selector.shId,id:fieldId},{timeout:60000});
      if(Number(deleted?.errno)!==0)throw Error('删除字段失败：'+(deleted?.errmsg||'errno='+deleted?.errno));
      const after=allFields(await pages(request,session,selector.shId,formId));
      if(after.some(f=>String(f.id)===fieldId))throw Error('删除后字段仍存在：'+fieldId);
      report={schemaVersion:1,command:'delete',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},formId,fieldId,fieldName:String(field.fieldName??'')};
    }
    outSlot.commit(redact(report,session));
    console.log(JSON.stringify({out:outSlot.path,status:report.status,command:report.command,...(report.fieldId?{fieldId:report.fieldId}:{})}));
  }catch(e){outSlot.abort();throw e;}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
