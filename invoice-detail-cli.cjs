#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `发票详情只读工具（普通协会会话）
node invoice-detail-cli.cjs detail --sh-id 225 --invoice-id 14231848098942976 --notify-id 552651 [--branch-id 0] [--admin-id ID] --out 新文件.json
GET /pay_notify/invoice/detail；只读，不开发票、不通知。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='detail')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--branch-id','--admin-id','--invoice-id','--notify-id','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--invoice-id']||!o['--notify-id']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),invoiceId=String(o['--invoice-id']),notifyId=String(o['--notify-id']);
  for(const [k,v] of [['shId',shId],['invoiceId',invoiceId],['notifyId',notifyId]])if(!/^[0-9]{1,20}$/.test(v))throw Error(k+' 必须为数字字符串');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const r=await request(session,'get','/pay_notify/invoice/detail',{shId,invoiceId,notifyId},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('发票详情查询失败：'+(r?.errmsg||'errno='+r?.errno));
  if(String(r.data?.id)!==invoiceId)throw Error('发票详情 id 不符');
  const report={schemaVersion:1,command:'detail',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},invoiceId,notifyId,detail:r.data};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,invoiceId,header:String(r.data.invoiceHeader??''),statusCode:r.data.status,invoiceValue:r.data.invoiceValue}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
