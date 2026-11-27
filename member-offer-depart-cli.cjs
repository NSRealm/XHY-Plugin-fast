#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `任职离任工具（普通协会会话）
node member-offer-depart-cli.cjs depart --sh-id ID [--branch-id 0] [--admin-id ID] --offer-id ID --depart-time yyyy-MM-dd [--note 文本] [--out 新文件.json]
GET /memberOffer/offerDetail 核对 offerStatus=1，POST /memberOffer/offerDepart，再 GET 回查 offerStatus=0。
离任不删除记录；不自动重试。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'depart') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--offer-id','--depart-time','--keyword','--note','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--offer-id']||!o['--depart-time']||!o['--keyword']||!o['--out'])throw Error('缺少必需参数');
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
  const departTime=String(o['--depart-time']);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(departTime))throw Error('--depart-time 必须为 yyyy-MM-dd');
  const note=o['--note']??'框架离任验证';
  if(String(note).length>500)throw Error('--note 不能超过 500 字符');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await request(session,'get','/memberOffer/offerDetail',{shId:selector.shId,offerId},{timeout:60000});
  if(Number(before?.errno)!==0)throw Error('读取任职详情失败：'+(before?.errmsg||'errno='+before?.errno));
    const changed=await request(session,'form','/memberOffer/offerDepart',{shId:selector.shId,offerId,departTime,note:String(note),attachment:''},{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('离任失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const list=await request(session,'json','/memberOffer/offerList',{shId:selector.shId,page:1,limit:20,keyword:String(o['--keyword'])},{timeout:60000});
  if(Number(list?.errno)!==0)throw Error('回查任职列表失败');
  const row=(list.data.list||[]).find(r=>String(r.offerId)===offerId);
  if(!row||Number(row.offerStatus)!==0)throw Error('回查 offerStatus 不是 0');
  const report={schemaVersion:1,command:'depart',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},offerId,memberId:String(before.data.memberId??''),jobName:String(before.data.jobName??''),departTime,note:String(note),before:{offerStatus:1},after:{offerStatus:0}};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,offerId,memberId:report.memberId,jobName:report.jobName}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};

