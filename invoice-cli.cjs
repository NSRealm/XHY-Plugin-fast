#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `服务订单/开票状态只读工具（普通协会会话）
node invoice-cli.cjs list --sh-id 225 [--page 1] [--size 10] [--out-trade-no 订单号] [--keyword 单位/姓名/手机] --out 新文件.json
POST /pay_notify/orderList；只读，不开发票、不发送通知。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='list')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--branch-id','--admin-id','--page','--size','--out-trade-no','--keyword','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']); if(!/^[0-9]{1,20}$/.test(shId))throw Error('shId 必须为数字字符串');
  const page=o['--page']===undefined?1:Number(o['--page']),size=o['--size']===undefined?10:Number(o['--size']);
  if(!Number.isSafeInteger(page)||page<1)throw Error('--page 必须为正整数');
  if(!Number.isSafeInteger(size)||size<1||size>100)throw Error('--size 必须为 1–100');
  const outTradeNo=o['--out-trade-no']??'',keyword=o['--keyword']??'';
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const payload={shId,page,size,orderType:null,payStatus:null,invoiceStatus:'',subjectId:null,keyword:keyword||null,adminId:null,orderStatus:'',feeId:null,payType:'',outTradeNo,checkStatus:'',invoiceTo:null,invoiceKeyword:null,startTime:'',endTime:''};
  const r=await request(session,'json','/pay_notify/orderList',payload,{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('订单列表查询失败：'+(r?.errmsg||'errno='+r?.errno));
  if(!Array.isArray(r.data?.list))throw Error('响应缺少 data.list');
  const total=Number(r.data.total); if(!Number.isSafeInteger(total)||total<0)throw Error('响应 data.total 无效');
  const rows=r.data.list.map(x=>({id:String(x.id??''),outTradeNo:String(x.outTradeNo??''),invoiceId:String(x.invoiceId??''),invoiceStatus:x.invoiceStatus??null,payStatus:x.payStatus??null,totalFee:x.totalFee??null,refundFee:x.refundFee??null,invoiceHeader:String(x.invoiceHeader??'')}));
  const report={schemaVersion:1,command:'list',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},page,size,outTradeNo,keyword,total,payCount:Number(r.data.payCount),totalFee:r.data.totalFee,refundFee:r.data.refundFee,rows};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,total,payCount:report.payCount,rows:rows.length}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
