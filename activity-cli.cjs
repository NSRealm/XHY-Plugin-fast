#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `活动详情只读工具（普通协会会话）
node activity-cli.cjs detail --sh-id 225 --id 18774 [--branch-id 0] [--admin-id ID] --out 新文件.json
GET /activity/{id}/detailV3；只读，不修改活动。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='detail')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--id','--branch-id','--admin-id','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--id']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),id=String(o['--id']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(id))throw Error('shId/id 必须为数字字符串');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const r=await request(session,'get',`/activity/${id}/detailV3`,{shId},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('活动详情查询失败：'+(r?.errmsg||'errno='+r?.errno));
  if(!r.data?.activity)throw Error('响应缺少 data.activity');
  const report={schemaVersion:1,command:'detail',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,activity:r.data.activity,signUpInfo:r.data.signUpInfo??null};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,id,title:r.data.activity.title,signUpInfoId:String(r.data.signUpInfo?.id??'')}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
