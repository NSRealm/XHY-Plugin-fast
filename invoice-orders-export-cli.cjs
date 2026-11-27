#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `会费/发票订单导出工具（普通协会会话，只读）
node invoice-orders-export-cli.cjs export --sh-id 225 [--branch-id 0] [--admin-id ID] --out 新文件.json
POST /pay_notify/exportOrderList；返回 COS Excel 下载地址，不下载文件。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='export')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--branch-id','--admin-id','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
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
  const exported=await request(session,'json','/pay_notify/exportOrderList',{shId},{timeout:60000});
  if(Number(exported?.errno)!==0)throw Error('导出失败：'+(exported?.errmsg||'errno='+exported?.errno));
  const url=String(exported.data??''); if(!/^https:\/\//.test(url))throw Error('导出地址无效');
  const report={schemaVersion:1,command:'export',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},exportUrl:url};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,exportUrl:url}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
