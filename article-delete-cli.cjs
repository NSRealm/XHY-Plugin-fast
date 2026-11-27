#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput, previewOrProceed } = require('./packages/core/write-guard.cjs');
const HELP = `文章批量删除写工具（普通协会会话）
node article-delete-cli.cjs delete --sh-id ID [--branch-id 0] [--admin-id ID] --article-ids ID1,ID2 --out 新文件.json [--submit]
写前核对目标文章归属，默认只读预览，--submit 才执行 POST /infoApp/article/batchDelete。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'delete') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (key === '--submit') { if (o.submit) throw Error('重复参数：--submit'); o.submit = true; continue; }
    if (!['--sh-id','--branch-id','--admin-id','--article-ids','--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o,key)) throw Error('重复参数：' + key);
    o[key]=argv.shift();
  }
  if (!o['--sh-id'] || !o['--article-ids'] || !o['--out']) throw Error('必须指定 --sh-id/--article-ids/--out');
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
  const articleIds=String(o['--article-ids']).split(',').map(s=>s.trim()).filter(Boolean);
  if(!articleIds.length||articleIds.length>50)throw Error('--article-ids 必须为 1–50 个');
  for(const id of articleIds)if(!/^[0-9]{1,20}$/.test(id))throw Error('无效文章 ID：'+id);
  const outSlot=reserveOutput(o['--out']);
  try{
    const request=deps.request||apiRequest;
    const verifiedTargets=[];
    for(const id of articleIds){
      const detail=await request(session,'get','/infoApp/article/detail',{shId:selector.shId,id},{timeout:60000});
      if(Number(detail?.errno)!==0||!detail.data)throw Error('删除前核对文章失败或不属于目标协会：'+id);
      verifiedTargets.push({id,title:String(detail.data.title??'')});
    }
    const preview=previewOrProceed({submit:!!o.submit,preview:{command:'delete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},articleIds,targets:verifiedTargets}});
    if(preview){outSlot.commit(redact(preview,session));console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,count:articleIds.length}));return;}
    const response=await request(session,'json','/infoApp/article/batchDelete',{shId:selector.shId,articleIds},{timeout:60000});
    if(Number(response?.errno)!==0)throw Error('文章删除失败：'+(response?.errmsg||'errno='+response?.errno));
    const report={schemaVersion:1,command:'delete',status:'accepted',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},articleIds,targets:verifiedTargets,response:{errno:Number(response.errno),errmsg:String(response.errmsg??'')}};
    outSlot.commit(redact(report,session));
    console.log(JSON.stringify({out:outSlot.path,status:report.status,errno:report.response.errno,count:articleIds.length}));
  }catch(e){outSlot.abort();throw e;}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
