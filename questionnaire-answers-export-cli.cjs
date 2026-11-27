#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `问卷答卷导出请求工具（普通协会会话）
node questionnaire-answers-export-cli.cjs export --sh-id 225 --id 10501 [--branch-id 0] [--admin-id ID] --out 新文件.json
GET questionnaireDetail 后 POST /questionnaire/exportCommitRecordWithSearch；平台异步生成导出文件。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='export')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--branch-id','--admin-id','--id','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--id']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),id=String(o['--id']); if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(id))throw Error('shId/id 必须为数字字符串');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const detail=await request(session,'get','/questionnaire/questionnaireDetail',{shId,id},{timeout:60000});
  if(Number(detail?.errno)!==0)throw Error('读取问卷失败');
  const title=String(detail.data?.title??''),formId=String(detail.data?.formId??'');
  if(!/^[0-9]{1,20}$/.test(formId))throw Error('问卷 formId 无效');
  const exported=await request(session,'json','/questionnaire/exportCommitRecordWithSearch',{shId,questionnaireId:id},{timeout:60000});
  if(Number(exported?.errno)!==0)throw Error('导出请求失败：'+(exported?.errmsg||'errno='+exported?.errno));
  const report={schemaVersion:1,command:'export',status:'accepted',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,title,formId,responseData:exported.data??null};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,id,title}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
