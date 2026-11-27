#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const HELP = `证书模板详情只读工具（普通协会会话）
node cert-template-detail-cli.cjs detail --sh-id ID [--branch-id 0] [--admin-id ID] --cert-id 模板ID --out 新文件.json
GET /cert/templateDetail；只读，不生成/修改/删除模板或证书。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'detail') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!['--sh-id','--branch-id','--admin-id','--cert-id','--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o,key)) throw Error('重复参数：' + key);
    o[key]=argv.shift();
  }
  if (!o['--sh-id'] || !o['--cert-id'] || !o['--out']) throw Error('必须指定 --sh-id/--cert-id/--out');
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
  const certId=String(o['--cert-id']);
  if(!/^[0-9]{1,20}$/.test(certId))throw Error('--cert-id 必须为数字字符串');
  const response=await (deps.request||apiRequest)(session,'get','/cert/templateDetail',{id:certId},{timeout:60000});
  if(Number(response?.errno)!==0)throw Error('证书模板详情查询失败：'+(response?.errmsg||'errno='+response?.errno));
  const data=response.data;
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('证书模板详情必须为对象');
  const report={schemaVersion:1,command:'detail',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},certId,data};
  const out=path.resolve(o['--out']);
  if(out.split(/[\\/]/).some(p=>['.git','.private'].includes(p.toLowerCase())))throw Error('输出不能写入凭证或 Git 目录');
  const fd=fs.openSync(out,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(redact(report,session),null,2)+'\n','utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  console.log(JSON.stringify({out,status:report.status,certId,certName:data.certName??null,pages:Array.isArray(data.pages)?data.pages.length:null}));
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
