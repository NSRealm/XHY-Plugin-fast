#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const HELP = `会员任职列表只读工具（普通协会会话）
node member-offers-cli.cjs list --sh-id ID [--branch-id 0] [--admin-id ID] [--page 1] [--limit 20] [--keyword 文本] [--out 新文件.json]
POST /memberOffer/offerList；只读，不添加/离任/删除任职。total 为 data.total。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'list') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!['--sh-id','--branch-id','--admin-id','--page','--limit','--keyword','--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o,key)) throw Error('重复参数：' + key);
    o[key]=argv.shift();
  }
  if (!o['--sh-id'] || !o['--out']) throw Error('必须指定 --sh-id/--out');
  return {command,o};
}
async function main(argv=process.argv.slice(2), deps={}) {
  const {command,o}=parse([...argv]);
  if (command==='help'){console.log(HELP);return;}
  const selector={shId:String(o['--sh-id'])};
  if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']);
  if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector);
  if(!session)throw Error('没有匹配会话，请先登录');
  const page=o['--page']===undefined?1:Number(o['--page']);
  const limit=o['--limit']===undefined?20:Number(o['--limit']);
  if(!Number.isSafeInteger(page)||page<1)throw Error('--page 必须为正整数');
  if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw Error('--limit 必须为 1–50 的整数');
  const keyword=o['--keyword']??'';
  if(typeof keyword!=='string'||keyword.length>100)throw Error('--keyword 必须为不超过 100 字符');
  const response=await (deps.request||apiRequest)(session,'json','/memberOffer/offerList',{shId:selector.shId,page,limit,keyword,branchId:'0',offerStatus:'',offerSource:'',jobId:'',memberType:1},{timeout:60000});
  if(Number(response?.errno)!==0)throw Error('任职列表查询失败：'+(response?.errmsg||'errno='+response?.errno));
  const data=response.data;
  if(!data||!Array.isArray(data.list))throw Error('任职列表缺少 data.list');
  const total=Number(data.total);
  if(!Number.isSafeInteger(total)||total<0)throw Error('任职列表 total 无效');
  const report={schemaVersion:1,command:'list',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},data:{page,limit,keyword,total,list:data.list}};
  const out=path.resolve(o['--out']);
  if(out.split(/[\\/]/).some(p=>['.git','.private'].includes(p.toLowerCase())))throw Error('输出不能写入凭证或 Git 目录');
  const fd=fs.openSync(out,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(redact(report,session),null,2)+'\n','utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  console.log(JSON.stringify({out,status:report.status,total,listCount:data.list.length}));
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
