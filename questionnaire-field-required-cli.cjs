#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `问卷题目必填设置（普通协会会话）
node questionnaire-field-required-cli.cjs update --sh-id 225 --form-id 表单ID --field-id 字段实例ID --required 0|1 --out 新文件.json
POST /form/isRequired；改前改后读取 pageWithAnswer 核对 required。可再次调用恢复。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='update')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--branch-id','--admin-id','--form-id','--field-id','--required','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--form-id']||!o['--field-id']||o['--required']===undefined||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function fieldState(request,session,shId,formId,fieldId){
  const r=await request(session,'get','/form/pageWithAnswer',{shId,formId,recordId:''},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取模板字段失败');
  const fields=(r.data||[]).flatMap(p=>(p.pageFieldAnswers||[]).flatMap(g=>g.fields||[]));
  const f=fields.find(x=>String(x.id)===fieldId);
  if(!f)throw Error('模板中找不到字段：'+fieldId);
  return f;
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const selector={shId:String(o['--sh-id'])}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  if(!/^[0-9]{1,20}$/.test(selector.shId))throw Error('shId 必须为数字字符串');
  const formId=String(o['--form-id']),fieldId=String(o['--field-id']);
  if(!/^[0-9]{1,20}$/.test(formId)||!/^[0-9]{1,20}$/.test(fieldId))throw Error('form-id/field-id 必须为数字字符串');
  const required=Number(o['--required']); if(![0,1].includes(required))throw Error('--required 必须为 0 或 1');
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await fieldState(request,session,selector.shId,formId,fieldId);
  const changed=await request(session,'form','/form/isRequired',{shId:selector.shId,id:fieldId,required:String(required)},{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('设置必填失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const after=await fieldState(request,session,selector.shId,formId,fieldId);
  if(Boolean(after.required)!==Boolean(required))throw Error('回查 required 不符：'+after.required);
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},formId,fieldId,fieldName:String(before.fieldName??''),beforeRequired:Boolean(before.required),afterRequired:Boolean(after.required)};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,fieldId,fieldName:report.fieldName,before:report.beforeRequired,after:report.afterRequired}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};

