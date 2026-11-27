#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput, previewOrProceed } = require('./packages/core/write-guard.cjs');
const HELP = `批量会员退会工具（普通协会会话）
node member-batch-depart-cli.cjs depart --sh-id ID [--branch-id 0] [--admin-id ID] --member-ids 1,2 --verify-keywords 关键词1,关键词2 --out 新文件.json [--submit]
写前逐个核对目标会员归属；默认预览，--submit 才执行 POST /user/batchDepart 并逐项回查确认消失。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'depart') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(key==='--submit'){if(o.submit)throw Error('重复参数：--submit');o.submit=true;continue;}
    if(!['--sh-id','--branch-id','--admin-id','--member-ids','--verify-keywords','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--member-ids']||!o['--verify-keywords']||!o['--out'])throw Error('缺少必需参数');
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
  const memberIds=String(o['--member-ids']).split(',').map(x=>x.trim()).filter(Boolean);
  const keywords=String(o['--verify-keywords']).split(',').map(x=>x.trim()).filter(Boolean);
  if(!memberIds.length||memberIds.length>20)throw Error('--member-ids 必须为 1–20 个');
  if(keywords.length!==memberIds.length)throw Error('--verify-keywords 数量必须与 member-ids 一致');
  for(const id of memberIds)if(!/^[0-9]{1,20}$/.test(id))throw Error('无效 memberId：'+id);
  const outSlot=reserveOutput(o['--out']);
  try{
    const request=deps.request||apiRequest;
    const beforeTargets=[];
    for(let i=0;i<memberIds.length;i++){
      const list=await request(session,'json','/user/memberList',{shId:selector.shId,page:1,size:100,keyword:keywords[i],branchId:'0',memberType:'',jobId:'',status:''},{timeout:60000});
      if(Number(list?.errno)!==0)throw Error('退会前会员核对失败：'+keywords[i]);
      const hit=(list.data?.list||[]).find(r=>String(r.id)===memberIds[i]);
      if(!hit)throw Error('退会前找不到目标会员（拒绝写入）：'+memberIds[i]);
      beforeTargets.push({memberId:memberIds[i],verifyKeyword:keywords[i],username:String(hit.username??hit.companyName??'')});
    }
    const preview=previewOrProceed({submit:!!o.submit,preview:{command:'depart',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},memberIds,targets:beforeTargets}});
    if(preview){outSlot.commit(redact(preview,session));console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,count:memberIds.length}));return;}
    const payload=memberIds.map(memberId=>({memberId,shId:selector.shId}));
    const changed=await request(session,'json','/user/batchDepart',payload,{timeout:60000});
    if(Number(changed?.errno)!==0)throw Error('批量退会失败：'+(changed?.errmsg||'errno='+changed?.errno));
    const results=[];
    for(let i=0;i<memberIds.length;i++){
      const list=await request(session,'json','/user/memberList',{shId:selector.shId,page:1,size:100,keyword:keywords[i],branchId:'0',memberType:'',jobId:'',status:''},{timeout:60000});
      if(Number(list?.errno)!==0)throw Error('会员列表回查失败：'+keywords[i]);
      const found=(list.data.list||[]).some(r=>String(r.id)===memberIds[i]);
      if(found)throw Error('退会后会员仍出现在列表：'+memberIds[i]);
      results.push({memberId:memberIds[i],verifyKeyword:keywords[i],found:false,count:Number(list.data.total||0)});
    }
    const report={schemaVersion:1,command:'depart',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},memberIds,count:memberIds.length,results};
    outSlot.commit(redact(report,session));
    console.log(JSON.stringify({out:outSlot.path,status:report.status,count:report.count,memberIds}));
  }catch(e){outSlot.abort();throw e;}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
