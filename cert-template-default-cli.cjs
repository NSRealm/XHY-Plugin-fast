#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `个人会员默认证书模板工具（普通协会会话，仅测试模板）
node cert-template-default-cli.cjs set --sh-id 225 --cert-id 模板ID --cert-name 名称 [--branch-id 0] [--admin-id ID] --out 新文件.json
GET /cert/getDefaultCert 后只改 defaultPersonalCert/defaultPersonalCertName，POST /cert/updateDefaultCert 并回查。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='set')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--cert-id','--cert-name','--branch-id','--admin-id','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--cert-id']||!o['--cert-name']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function defaults(request,session,shId){
  const r=await request(session,'get','/cert/getDefaultCert',{shId},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取默认证书配置失败'); return r.data??{};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),certId=String(o['--cert-id']),certName=String(o['--cert-name']);
  if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(certId))throw Error('shId/cert-id 必须为数字字符串');
  if(!certName.trim()||certName.length>100)throw Error('--cert-name 必须为 1–100 字符');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await defaults(request,session,shId);
  const payload={...before,shId,defaultPersonalCert:Number.isSafeInteger(Number(certId))?Number(certId):certId,defaultPersonalCertName:certName};
  const changed=await request(session,'json','/cert/updateDefaultCert',payload,{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('设置默认模板失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const after=await defaults(request,session,shId);
  if(String(after.defaultPersonalCert)!==certId||String(after.defaultPersonalCertName)!==certName)throw Error('默认模板回查不符');
  const report={schemaVersion:1,command:'set',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},before:{certId:String(before.defaultPersonalCert),certName:String(before.defaultPersonalCertName??'')},after:{certId,certName}};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,certId,certName}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
