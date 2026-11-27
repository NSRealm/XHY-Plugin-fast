#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `持证记录颁发状态更新工具（普通协会会话）
node cert-record-status-cli.cjs update --sh-id ID [--branch-id 0] [--admin-id ID] --member-cert-id 记录ID --cert-id 模板ID --award-status 0|1 --out 新文件.json
GET /cert/certDetail 读取完整字段，POST /cert/updateMemberCert 保留 answers 更新 awardStatus，再 GET 回查。
noticeReceiver=false；只改颁发状态，不通知/不生成图片；不自动重试。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'update') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--member-cert-id','--cert-id','--award-status','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--member-cert-id']||!o['--cert-id']||o['--award-status']===undefined||!o['--out'])throw Error('缺少必需参数');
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
  const memberCertId=String(o['--member-cert-id']);
  const certId=String(o['--cert-id']);
  if(!/^[0-9]{1,20}$/.test(memberCertId)||!/^[0-9]{1,20}$/.test(certId))throw Error('ID 必须为数字字符串');
  const awardStatus=Number(o['--award-status']);
  if(![0,1].includes(awardStatus))throw Error('--award-status 必须为 0/1');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await request(session,'get','/cert/certDetail',{memberCertId},{timeout:60000});
  if(Number(before?.errno)!==0)throw Error('读取持证记录失败：'+(before?.errmsg||'errno='+before?.errno));
  const a=before.data;
  if(!a||typeof a!=='object')throw Error('持证记录详情必须为对象');
  if(String(a.certId)!==certId)throw Error('记录模板与 --cert-id 不符');
  if(!Array.isArray(a.formAnswers))throw Error('持证记录缺少 formAnswers');
  const payload={shId:selector.shId,certId,memberCertId,companyId:String(a.companyId??'0'),userId:String(a.userId??''),noticeReceiver:false,awardStatus,answers:a.formAnswers};
  const updated=await request(session,'json','/cert/updateMemberCert',payload,{timeout:60000});
  if(Number(updated?.errno)!==0)throw Error('更新颁发状态失败：'+(updated?.errmsg||'errno='+updated?.errno));
  const after=await request(session,'get','/cert/certDetail',{memberCertId},{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('回查持证记录失败：'+(after?.errmsg||'errno='+after?.errno));
  if(Number(after.data?.awardStatus)!==awardStatus)throw Error('回查 awardStatus 与目标不符：'+after.data?.awardStatus);
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},memberCertId,certId,before:{awardStatus:Number(a.awardStatus)},after:{awardStatus:Number(after.data.awardStatus)},noticeReceiver:false};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,memberCertId,before:report.before.awardStatus,after:report.after.awardStatus}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
