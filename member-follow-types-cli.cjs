#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `会员跟进类型只读工具（普通协会会话）
node member-follow-types-cli.cjs list --sh-id ID [--branch-id 0] [--admin-id ID] --out 新文件.json
GET /memberFollow/type/list（page=1,size=1000,isOpen=true），返回 total 与类型列表。
只读；不新增/修改跟进。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'list') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--out'])throw Error('必须指定 --sh-id 与 --out');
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
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const response=await request(session,'get','/memberFollow/type/list',{shId:selector.shId,page:1,size:1000,isOpen:true},{timeout:60000});
  if(Number(response?.errno)!==0)throw Error('读取跟进类型失败：'+(response?.errmsg||'errno='+response?.errno));
  const data=response.data;
  if(!data||!Array.isArray(data.list))throw Error('跟进类型响应缺少 data.list');
  const total=Number(data.total);
  if(!Number.isSafeInteger(total)||total<0)throw Error('跟进类型 total 无效');
  const list=data.list.map(row=>({id:String(row.id),typeName:String(row.typeName??''),typeCode:row.typeCode===undefined?null:String(row.typeCode),formId:String(row.formId??''),isOpen:!!row.isOpen}));
  const report={schemaVersion:1,command:'list',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},total,types:list};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,total,typeCount:list.length}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
