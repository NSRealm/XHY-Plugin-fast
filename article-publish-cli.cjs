#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput, previewOrProceed } = require('./packages/core/write-guard.cjs');
const HELP = `文章上线/下线写工具（普通协会会话）
node article-publish-cli.cjs publish --sh-id ID [--branch-id 0] [--admin-id ID] --article-ids ID1,ID2 --online 1|0 --out 新文件.json [--submit]
写前核对目标文章归属，默认只读预览，--submit 才执行 POST /infoApp/article/batchOnline。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'publish') throw Error('未知命令：' + command);
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (key === '--submit') { if (o.submit) throw Error('重复参数：--submit'); o.submit = true; continue; }
    if (!['--sh-id','--branch-id','--admin-id','--article-ids','--online','--out'].includes(key)) throw Error('无效参数：' + key);
    if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
    if (Object.hasOwn(o,key)) throw Error('重复参数：' + key);
    o[key]=argv.shift();
  }
  if (!o['--sh-id'] || !o['--article-ids'] || o['--online']===undefined || !o['--out']) throw Error('必须指定 --sh-id/--article-ids/--online/--out');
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
  const online=Number(o['--online']);
  if(![0,1].includes(online))throw Error('--online 必须为 0/1');
  const outSlot=reserveOutput(o['--out']);
  try{
    const request=deps.request||apiRequest;
    const verifiedTargets=[];
    for(const id of articleIds){
      const detail=await request(session,'get','/infoApp/article/detail',{shId:selector.shId,id},{timeout:60000});
      if(Number(detail?.errno)!==0||!detail.data)throw Error('变更前核对文章失败或不属于目标协会：'+id);
      verifiedTargets.push({id,title:String(detail.data.title??''),publishStatus:detail.data.publishStatus});
    }
    const preview=previewOrProceed({submit:!!o.submit,preview:{command:'publish',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},articleIds,online,targets:verifiedTargets}});
    if(preview){outSlot.commit(redact(preview,session));console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,online,count:articleIds.length}));return;}
    const response=await request(session,'json','/infoApp/article/batchOnline',{shId:selector.shId,articleIds,online},{timeout:60000});
    if(Number(response?.errno)!==0)throw Error('文章上线/下线失败：'+(response?.errmsg||'errno='+response?.errno));
    const report={schemaVersion:1,command:'publish',status:'accepted',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},articleIds,online,targets:verifiedTargets,response:{errno:Number(response.errno),errmsg:String(response.errmsg??'')}};
    outSlot.commit(redact(report,session));
    console.log(JSON.stringify({out:outSlot.path,status:report.status,errno:report.response.errno,online,count:articleIds.length}));
  }catch(e){outSlot.abort();throw e;}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
