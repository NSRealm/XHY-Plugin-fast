#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `任职机构/职务修改工具（普通协会会话）
node member-offer-transfer-cli.cjs transfer --sh-id ID [--branch-id 0] [--admin-id ID] --offer-ids 1,2 --target-branch-id 0 --job-ids 95,96 --out 新文件.json
POST /user/batchTransferMember（form offerIds 逗号串、branchId、jobIds、transferType=2），再按 offerList 回查 jobId。
不删除记录；不自动重试。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'transfer') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--offer-ids','--target-branch-id','--job-ids','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--offer-ids']||o['--target-branch-id']===undefined||!o['--job-ids']||!o['--out'])throw Error('缺少必需参数');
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
  const jobIds=String(o['--job-ids']).split(',').map(x=>x.trim()).filter(Boolean);
  if(!offerIds.length||offerIds.length>20)throw Error('--offer-ids 必须为 1–20 个');
  if(!jobIds.length||jobIds.length>5)throw Error('--job-ids 必须为 1–5 个');
  for(const id of [...offerIds,...jobIds])if(!/^[0-9]{1,20}$/.test(id))throw Error('ID 无效：'+id);
  const branchId=String(o['--target-branch-id']);
  if(!/^[0-9]{1,20}$/.test(branchId))throw Error('--target-branch-id 无效');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const listBefore=await request(session,'json','/memberOffer/offerList',{shId:selector.shId,page:1,limit:100},{timeout:60000});
  if(Number(listBefore?.errno)!==0)throw Error('读取任职列表失败');
  const rowsBefore=listBefore.data.list||[];
  const jobs=await request(session,'get','/job/listV2',{shId:selector.shId,branchId:String(session.branchId??'0'),type:2},{timeout:60000});
  if(Number(jobs?.errno)!==0)throw Error('读取职务列表失败');
  const targetJobs=jobs.data.list||[];
  const targetNames=jobIds.map(id=>String((targetJobs.find(j=>String(j.id)===id)||{}).jobName||''));
  if(targetNames.some(n=>!n))throw Error('目标 jobId 不在职务列表');
  const changed=await request(session,'form','/user/batchTransferMember',{shId:selector.shId,offerIds:offerIds.join(','),branchId,jobIds:jobIds.join(','),transferType:2},{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('修改任职失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const listAfter=await request(session,'json','/memberOffer/offerList',{shId:selector.shId,page:1,limit:100},{timeout:60000});
  if(Number(listAfter?.errno)!==0)throw Error('回查任职列表失败');
  const rowsAfter=listAfter.data.list||[];
  const transitions=[];
  for(const id of offerIds){
    const after=rowsAfter.find(r=>String(r.offerId)===id);
    if(!after||!targetNames.includes(String(after.jobName)))throw Error('任职回查职务不符：'+id);
    const before=rowsBefore.find(r=>String(r.offerId)===id);
    transitions.push({offerId:id,beforeJobName:String(before?.jobName??''),beforeJobId:String(before?.jobId??''),afterJobName:String(after.jobName??''),afterJobId:String(after.jobId??'')});
  }
  const report={schemaVersion:1,command:'transfer',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},offerIds,branchId,jobIds,transitions};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,count:transitions.length,transitions}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
