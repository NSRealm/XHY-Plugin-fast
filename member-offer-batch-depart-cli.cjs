#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput, previewOrProceed } = require('./packages/core/write-guard.cjs');
const HELP = `批量任职离任工具（普通协会会话）
node member-offer-batch-depart-cli.cjs depart --sh-id ID [--branch-id 0] [--admin-id ID] --offer-ids 1,2 --depart-time yyyy-MM-dd [--note 文本] --out 新文件.json [--submit]
写前核对目标任职归属；默认预览，--submit 才执行 POST /memberOffer/batchOfferDepart 并回查 offerStatus=0。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'depart') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(key==='--submit'){if(o.submit)throw Error('重复参数：--submit');o.submit=true;continue;}
    if(!['--sh-id','--branch-id','--admin-id','--offer-ids','--depart-time','--note','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--offer-ids']||!o['--depart-time']||!o['--out'])throw Error('缺少必需参数');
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
  const offerIds=String(o['--offer-ids']).split(',').map(x=>x.trim()).filter(Boolean);
  if(!offerIds.length||offerIds.length>20)throw Error('--offer-ids 必须为 1–20 个');
  for(const id of offerIds)if(!/^[0-9]{1,20}$/.test(id))throw Error('无效 offerId：'+id);
  const departTime=String(o['--depart-time']);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(departTime))throw Error('--depart-time 必须为 yyyy-MM-dd');
  const note=o['--note']??'';
  if(String(note).length>500)throw Error('--note 不能超过 500 字符');
  const outSlot=reserveOutput(o['--out']);
  try{
    const request=deps.request||apiRequest;
    const beforeTargets=[];
    for(const id of offerIds){
      const d=await request(session,'get','/memberOffer/offerDetail',{shId:selector.shId,offerId:id},{timeout:60000});
      if(Number(d?.errno)!==0||!d.data)throw Error('离任前核对任职失败或不属于目标协会：'+id);
      beforeTargets.push({offerId:id,memberId:String(d.data.memberId??''),jobName:String(d.data.jobName??'')});
    }
    const preview=previewOrProceed({submit:!!o.submit,preview:{command:'depart',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},offerIds,departTime,note:String(note),targets:beforeTargets}});
    if(preview){outSlot.commit(redact(preview,session));console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,count:offerIds.length}));return;}
    const changed=await request(session,'json','/memberOffer/batchOfferDepart',{shId:selector.shId,offerIds,departTime,note:String(note),attachment:''},{timeout:60000});
    if(Number(changed?.errno)!==0)throw Error('批量离任失败：'+(changed?.errmsg||'errno='+changed?.errno));
    const list=await request(session,'json','/memberOffer/offerList',{shId:selector.shId,page:1,limit:100},{timeout:60000});
    if(Number(list?.errno)!==0)throw Error('回查任职列表失败');
    const rows=list.data.list||[];
    const missing=offerIds.filter(id=>{const r=rows.find(x=>String(x.offerId)===id);return !r||Number(r.offerStatus)!==0;});
    if(missing.length)throw Error('以下任职未离任或不在回查页：'+missing.join(','));
    const report={schemaVersion:1,command:'depart',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},offerIds,count:offerIds.length,departTime,note:String(note)};
    outSlot.commit(redact(report,session));
    console.log(JSON.stringify({out:outSlot.path,status:report.status,count:report.count,offerIds}));
  }catch(e){outSlot.abort();throw e;}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
