#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `会员跟进删除工具（普通协会会话）
node member-follow-delete-cli.cjs remove --sh-id ID [--branch-id 0] [--admin-id ID] --follow-id ID --out 新文件.json
POST /memberFollow/delete（form id），再按第一页列表确认记录消失。
不可逆；不自动重试。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'remove') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--follow-id','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--follow-id']||!o['--out'])throw Error('缺少必需参数');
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
  const followId=String(o['--follow-id']);
  if(!/^[0-9]{1,20}$/.test(followId))throw Error('--follow-id 必须为数字字符串');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await request(session,'get','/memberFollow/list',{shId:selector.shId,page:1,size:20},{timeout:60000});
  if(Number(before?.errno)!==0)throw Error('读取跟进列表失败');
  if(!(before.data.list||[]).some(r=>String(r.id)===followId))throw Error('目标跟进不在第一页，拒绝删除');
  const removed=await request(session,'form','/memberFollow/delete',{id:followId},{timeout:60000});
  if(Number(removed?.errno)!==0)throw Error('删除跟进失败：'+(removed?.errmsg||'errno='+removed?.errno));
  const after=await request(session,'get','/memberFollow/list',{shId:selector.shId,page:1,size:20},{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('删除后列表查询失败');
  if((after.data.list||[]).some(r=>String(r.id)===followId))throw Error('删除后记录仍在第一页');
  const report={schemaVersion:1,command:'remove',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},followId,totalBefore:Number(before.data.total),totalAfter:Number(after.data.total),deleted:true};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,followId,totalBefore:report.totalBefore,totalAfter:report.totalAfter}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
