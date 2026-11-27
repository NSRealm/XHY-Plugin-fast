#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `持证记录单字段更新工具（普通协会会话）
node cert-record-field-cli.cjs update --sh-id ID [--branch-id 0] [--admin-id ID] --member-cert-id 记录ID --cert-id 模板ID --field-property certNo|awardTime|expireTime|username --new-value 新值 [--expected-old 旧值] --out 新文件.json
GET /cert/certDetail 读取完整 formAnswers，只替换指定 input/date 字段，POST /cert/updateMemberCert，再 GET 回查。
保留颁发状态；noticeReceiver=false；不自动重试。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'update') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--member-cert-id','--cert-id','--field-property','--new-value','--expected-old','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--member-cert-id']||!o['--cert-id']||!o['--field-property']||o['--new-value']===undefined||!o['--out'])throw Error('缺少必需参数');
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
  const property=String(o['--field-property']);
  if(!['certNo','awardTime','expireTime','username'].includes(property))throw Error('--field-property 只支持 certNo/awardTime/expireTime/username');
  const newValue=String(o['--new-value']);
  if(!newValue.trim())throw Error('--new-value 不能为空');
  const expectedOld=o['--expected-old']===undefined?undefined:String(o['--expected-old']);
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await request(session,'get','/cert/certDetail',{memberCertId},{timeout:60000});
  if(Number(before?.errno)!==0)throw Error('读取持证记录失败：'+(before?.errmsg||'errno='+before?.errno));
  const a=before.data;
  if(!a||String(a.certId)!==certId)throw Error('记录模板与 --cert-id 不符');
  if(!Array.isArray(a.formAnswers))throw Error('持证记录缺少 formAnswers');
  const field=a.formAnswers.find(f=>f.fieldProperty===property);
  if(!field)throw Error('记录缺少字段：'+property);
  if(!['input','date'].includes(field.paramType))throw Error('暂不支持字段类型：'+field.paramType);
  const oldValue=String(field.answerItems?.[0]?.answer??'');
  if(expectedOld!==undefined&&oldValue!==expectedOld)throw Error('旧值与 expected-old 不符');
  const answers=JSON.parse(JSON.stringify(a.formAnswers));
  const target=answers.find(f=>f.fieldProperty===property);
  target.answer=newValue;
  target.answerItems=[{answer:newValue}];
  const payload={shId:selector.shId,certId,memberCertId,companyId:String(a.companyId??'0'),userId:String(a.userId??''),noticeReceiver:false,awardStatus:Number(a.awardStatus),answers};
  const updated=await request(session,'json','/cert/updateMemberCert',payload,{timeout:60000});
  if(Number(updated?.errno)!==0)throw Error('更新字段失败：'+(updated?.errmsg||'errno='+updated?.errno));
  const after=await request(session,'get','/cert/certDetail',{memberCertId},{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('回查持证记录失败：'+(after?.errmsg||'errno='+after?.errno));
  const afterField=(after.data?.formAnswers||[]).find(f=>f.fieldProperty===property);
  if(String(afterField?.answerItems?.[0]?.answer??'')!==newValue)throw Error('回查字段值与目标不符');
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},memberCertId,certId,fieldProperty:property,before:{value:oldValue},after:{value:newValue},awardStatus:Number(after.data.awardStatus),noticeReceiver:false};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,memberCertId,fieldProperty:property,before:oldValue,after:newValue}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
