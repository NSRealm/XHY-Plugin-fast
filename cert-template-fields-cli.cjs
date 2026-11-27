#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `证书模板字段只读工具（普通协会会话）
node cert-template-fields-cli.cjs inspect --sh-id 225 --form-id 14232182284828672 [--branch-id 0] [--admin-id ID] --out 新文件.json
GET /form/pageWithAnswer；只读，不新增/编辑/删除字段。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='inspect')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--branch-id','--admin-id','--form-id','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--form-id']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),formId=String(o['--form-id']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(formId))throw Error('shId/formId 必须为数字字符串');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const r=await request(session,'get','/form/pageWithAnswer',{shId,formId,recordId:''},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('模板字段查询失败：'+(r?.errmsg||'errno='+r?.errno));
  if(!Array.isArray(r.data))throw Error('响应缺少页面数组');
  const pages=r.data.map(p=>({id:String(p.id??''),pageName:String(p.pageName??''),fields:(p.pageFieldAnswers??[]).flatMap(g=>g.fields??[]).map(f=>({id:String(f.id??''),fieldName:String(f.fieldName??''),questionTitle:String(f.questionTitle??''),paramType:String(f.paramType??''),required:Boolean(f.required),fixed:Boolean(f.fixed),fieldProperty:String(f.fieldProperty??''),refId:String(f.refId??''),sortOrder:Number(f.sortOrder??0)}))}));
  const report={schemaVersion:1,command:'inspect',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},formId,pageCount:pages.length,fieldCount:pages.reduce((n,p)=>n+p.fields.length,0),pages};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,formId,pages:report.pageCount,fields:report.fieldCount}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
