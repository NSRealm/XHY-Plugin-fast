#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `快速添加任职工具（普通协会会话）
node member-offer-quick-add-cli.cjs create --sh-id ID [--branch-id 0] [--admin-id ID] --member-id ID --job-id ID --out 新文件.json
GET /user/memberDetail 确认个人会员，GET /job/listV2 确认职务，POST /memberOffer/quickAddOffer，再 GET /memberOffer/offerDetail 回查。
只支持个人会员；不自动删除。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'create') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--member-id','--job-id','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--member-id']||!o['--job-id']||!o['--out'])throw Error('缺少必需参数');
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
  const memberId=String(o['--member-id']),jobId=String(o['--job-id']);
  if(!/^[0-9]{1,20}$/.test(memberId)||!/^[0-9]{1,20}$/.test(jobId))throw Error('ID 必须为数字字符串');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const member=await request(session,'get','/user/memberDetail',{shId:selector.shId,memberId},{timeout:60000});
  if(Number(member?.errno)!==0)throw Error('读取会员失败：'+(member?.errmsg||'errno='+member?.errno));
  if(Number(member.data?.memberType)!==1)throw Error('仅个人会员可快捷添加任职');
  const jobs=await request(session,'get','/job/listV2',{shId:selector.shId,branchId:String(session.branchId??'0'),type:2},{timeout:60000});
  if(Number(jobs?.errno)!==0)throw Error('读取职务失败');
  if(!(jobs.data.list||[]).some(j=>String(j.id)===jobId))throw Error('jobId 不在职务列表');
  const created=await request(session,'form','/memberOffer/quickAddOffer',{shId:selector.shId,memberId,branchId:String(session.branchId??'0'),jobId},{timeout:60000});
  if(Number(created?.errno)!==0)throw Error('快速添加任职失败：'+(created?.errmsg||'errno='+created?.errno));
  const offerId=String(created.data??'');
  if(!/^[0-9]{1,20}$/.test(offerId))throw Error('快速添加未返回 offerId');
  const detail=await request(session,'get','/memberOffer/offerDetail',{shId:selector.shId,offerId},{timeout:60000});
  if(Number(detail?.errno)!==0)throw Error('回查任职失败');
  if(String(detail.data?.memberId)!==memberId)throw Error('回查任职会员不符');
  const report={schemaVersion:1,command:'create',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},offerId,memberId,jobId,offerSource:String(detail.data?.offerSource??'')};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,offerId,memberId}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
