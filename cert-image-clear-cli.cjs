#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `持证记录证书图片清除工具（普通协会会话）
node cert-image-clear-cli.cjs clear --sh-id ID [--branch-id 0] [--admin-id ID] --member-cert-id 记录ID --cert-id 模板ID --out 新文件.json
POST /cert/batchDeleteMemberCertImg（form ids,certId），随后 GET /cert/certDetail 确认 certImg 为空。
不恢复/不删除记录；不自动重试。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'clear') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--member-cert-id','--cert-id','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--member-cert-id']||!o['--cert-id']||!o['--out'])throw Error('缺少必需参数');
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
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await request(session,'get','/cert/certDetail',{memberCertId},{timeout:60000});
  if(Number(before?.errno)!==0)throw Error('读取持证记录失败：'+(before?.errmsg||'errno='+before?.errno));
  if(String(before.data?.certId)!==certId)throw Error('记录模板与 --cert-id 不符');
  const img=(before.data.formAnswers||[]).find(f=>f.fieldProperty==='certImg');
  const beforeImage=String(img?.answer??'');
  const response=await request(session,'form','/cert/batchDeleteMemberCertImg',{ids:memberCertId,certId},{timeout:60000});
  if(Number(response?.errno)!==0)throw Error('清除证书图片失败：'+(response?.errmsg||'errno='+response?.errno));
  const after=await request(session,'get','/cert/certDetail',{memberCertId},{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('回查持证记录失败：'+(after?.errmsg||'errno='+after?.errno));
  const afterImg=(after.data.formAnswers||[]).find(f=>f.fieldProperty==='certImg');
  if(String(afterImg?.answer??'')!=='')throw Error('回查 certImg 未清空');
  const report={schemaVersion:1,command:'clear',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},memberCertId,certId,before:{certImg:beforeImage},after:{certImg:''},awardStatus:Number(after.data.awardStatus)};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,memberCertId,beforeImage,afterImage:''}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
