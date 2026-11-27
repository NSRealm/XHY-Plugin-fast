#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput, previewOrProceed } = require('./packages/core/write-guard.cjs');
const HELP = `删除任职工具（普通协会会话）
node member-offer-delete-cli.cjs remove --sh-id ID [--branch-id 0] [--admin-id ID] --offer-id ID --out 新文件.json [--submit]
GET /memberOffer/offerDetail 核对归属；默认预览，--submit 才执行 POST /memberOffer/deleteOffer 并按 offerDetail 与列表回查确认目标消失。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'remove') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(key==='--submit'){if(o.submit)throw Error('重复参数：--submit');o.submit=true;continue;}
    if(!['--sh-id','--branch-id','--admin-id','--offer-id','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--offer-id']||!o['--out'])throw Error('缺少必需参数');
  return {command,o};
}
async function main(argv=process.argv.slice(2), deps={}) {
  const {command,o}=parse([...argv]);
  if(command==='help'){console.log(HELP);return;}
  const selector={shId:String(o['--sh-id'])};
  if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']);
  if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector);
  if(!session)throw Error('没有匹配会话，请先登录');
  const offerId=String(o['--offer-id']);
  if(!/^[0-9]{1,20}$/.test(offerId))throw Error('--offer-id 必须为数字字符串');
  const outSlot=reserveOutput(o['--out']);
  try{
    const request=deps.request||apiRequest;
    const before=await request(session,'get','/memberOffer/offerDetail',{shId:selector.shId,offerId},{timeout:60000});
    if(Number(before?.errno)!==0)throw Error('读取任职详情失败：'+(before?.errmsg||'errno='+before?.errno));
    const listBefore=await request(session,'json','/memberOffer/offerList',{shId:selector.shId,page:1,limit:20},{timeout:60000});
    if(Number(listBefore?.errno)!==0)throw Error('删除前任职列表失败');
    const totalBefore=Number(listBefore.data?.total);
    const preview=previewOrProceed({submit:!!o.submit,preview:{command:'remove',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},offerId,memberId:String(before.data.memberId??''),jobName:String(before.data.jobName??'')}});
    if(preview){outSlot.commit(redact(preview,session));console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,offerId}));return;}
    const removed=await request(session,'form','/memberOffer/deleteOffer',{shId:selector.shId,offerId},{timeout:60000});
    if(Number(removed?.errno)!==0)throw Error('删除任职失败：'+(removed?.errmsg||'errno='+removed?.errno));
    let afterErrno=0;
    try { const after=await request(session,'get','/memberOffer/offerDetail',{shId:selector.shId,offerId},{timeout:60000}); afterErrno=Number(after?.errno); } catch (error) { const m=/errno=(-?\d+)/.exec(String(error.message)); afterErrno=m?Number(m[1]):-1; }
    if(afterErrno===0)throw Error('删除后任职详情仍可读取：'+offerId);
    const listAfter=await request(session,'json','/memberOffer/offerList',{shId:selector.shId,page:1,limit:20},{timeout:60000});
    if(Number(listAfter?.errno)!==0)throw Error('删除后任职列表失败');
    const totalAfter=Number(listAfter.data?.total);
    if((listAfter.data?.list||[]).some(r=>String(r.offerId)===offerId))throw Error('删除后目标任职仍出现在列表中：'+offerId);
    const report={schemaVersion:1,command:'remove',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},offerId,memberId:String(before.data.memberId??''),jobName:String(before.data.jobName??''),deleted:true,afterErrno,totalBefore,totalAfter};
    outSlot.commit(redact(report,session));
    console.log(JSON.stringify({out:outSlot.path,status:report.status,offerId,deleted:true,afterErrno}));
  }catch(e){outSlot.abort();throw e;}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
