#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput, previewOrProceed } = require('./packages/core/write-guard.cjs');
const HELP = `批量分配会员管理员（普通协会会话）
node member-batch-allocate-admin-cli.cjs allocate --sh-id ID [--branch-id 0] [--admin-id ID] --target-admin-id ID --member-ids 1,2 --verify-keywords 词1,词2 --expected-admin-name 名称 --out 新文件.json [--submit]
写前核对目标会员归属；默认预览，--submit 才执行 POST /user/allocateAdmin 并回查 adminName。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'allocate') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(key==='--submit'){if(o.submit)throw Error('重复参数：--submit');o.submit=true;continue;}
    if(!['--sh-id','--branch-id','--admin-id','--target-admin-id','--member-ids','--verify-keywords','--expected-admin-name','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--target-admin-id']||!o['--member-ids']||!o['--verify-keywords']||!o['--expected-admin-name']||!o['--out'])throw Error('缺少必需参数');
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
  const adminId=String(o['--target-admin-id']);
  const memberIds=String(o['--member-ids']).split(',').map(x=>x.trim()).filter(Boolean);
  const keywords=String(o['--verify-keywords']).split(',').map(x=>x.trim()).filter(Boolean);
  if(!/^[0-9]{1,20}$/.test(adminId))throw Error('--target-admin-id 必须为数字字符串');
  if(!memberIds.length||memberIds.length>20)throw Error('--member-ids 必须为 1–20 个');
  if(keywords.length!==memberIds.length)throw Error('--verify-keywords 数量必须一致');
  for(const id of memberIds)if(!/^[0-9]{1,20}$/.test(id))throw Error('无效 memberId：'+id);
  const expected=String(o['--expected-admin-name']);
  const outSlot=reserveOutput(o['--out']);
  try{
    const request=deps.request||apiRequest;
    const beforeTargets=[];
    for(let i=0;i<memberIds.length;i++){
      const list=await request(session,'json','/user/memberList',{shId:selector.shId,page:1,size:20,keyword:keywords[i],searchCondition:[]},{timeout:60000});
      if(Number(list?.errno)!==0)throw Error('分配前会员列表核对失败');
      const row=(list.data?.list||[]).find(r=>String(r.id)===memberIds[i]);
      if(!row)throw Error('分配前找不到目标会员：'+memberIds[i]);
      beforeTargets.push({memberId:memberIds[i],currentAdminName:String(row.adminName??'')});
    }
    const preview=previewOrProceed({submit:!!o.submit,preview:{command:'allocate',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},targetAdminId:adminId,expectedAdminName:expected,targets:beforeTargets}});
    if(preview){outSlot.commit(redact(preview,session));console.log(JSON.stringify({out:outSlot.path,preview:true,executed:false,count:memberIds.length}));return;}
    const changed=await request(session,'form','/user/allocateAdmin',{adminId,memberIds:memberIds.join(',')},{timeout:60000});
    if(Number(changed?.errno)!==0)throw Error('分配管理员失败：'+(changed?.errmsg||'errno='+changed?.errno));
    const results=[];
    for(let i=0;i<memberIds.length;i++){
      const list=await request(session,'json','/user/memberList',{shId:selector.shId,page:1,size:20,keyword:keywords[i],searchCondition:[]},{timeout:60000});
      if(Number(list?.errno)!==0)throw Error('会员列表回查失败');
      const row=(list.data.list||[]).find(r=>String(r.id)===memberIds[i]);
      if(!row)throw Error('回查找不到会员：'+memberIds[i]);
      if(String(row.adminName??'')!==expected)throw Error('回查 adminName 不符：'+row.adminName);
      results.push({memberId:memberIds[i],adminName:String(row.adminName)});
    }
    const report={schemaVersion:1,command:'allocate',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},adminId,memberIds,expectedAdminName:expected,results};
    outSlot.commit(redact(report,session));
    console.log(JSON.stringify({out:outSlot.path,status:report.status,count:memberIds.length,results}));
  }catch(e){outSlot.abort();throw e;}
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
