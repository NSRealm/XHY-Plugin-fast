#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `持证记录批量上线/下线工具（普通协会会话）
node cert-online-cli.cjs update --sh-id 225 --ids 1,2 --online 0|1 --cert-id 模板ID --cert-type 1|2 --out 新文件.json
先按模板查记录，POST /cert/batchOnlineMemberCert，再回查 online。
可再次调用恢复；不自动重试。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='update')throw Error('未知命令：'+command); const o={};
  while(argv.length){const k=argv.shift();if(!['--sh-id','--branch-id','--admin-id','--ids','--online','--cert-id','--cert-type','--out'].includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--ids']||o['--online']===undefined||!o['--cert-id']||!o['--cert-type']||!o['--out'])throw Error('缺少必需参数'); return {command,o};
}
async function listRecords(request,session,shId,certId,certType){
  const r=await request(session,'json','/cert/searchMemberCerts',{shId,certId,certType,page:1,size:100},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('查询持证记录失败');
  return r.data.list||[];
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const selector={shId:String(o['--sh-id'])}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  if(!/^[0-9]{1,20}$/.test(selector.shId))throw Error('shId 必须为数字字符串');
  const ids=String(o['--ids']).split(',').map(x=>x.trim()).filter(Boolean); if(!ids.length||ids.length>20)throw Error('--ids 必须为 1–20 个');
  for(const id of ids)if(!/^[0-9]{1,20}$/.test(id))throw Error('无效 id：'+id);
  const online=Number(o['--online']); if(![0,1].includes(online))throw Error('--online 必须为 0 或 1');
  const certId=String(o['--cert-id']),certType=Number(o['--cert-type']);
  if(!/^[0-9]{1,20}$/.test(certId)||![1,2].includes(certType))throw Error('cert-id/cert-type 无效');
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const before=await listRecords(request,session,selector.shId,certId,certType);
  for(const id of ids)if(!before.some(r=>String(r.id)===id))throw Error('更新前列表缺少记录：'+id);
  const changed=await request(session,'form','/cert/batchOnlineMemberCert',{shId:selector.shId,ids:ids.join(','),online:String(online)},{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('批量上线/下线失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const after=await listRecords(request,session,selector.shId,certId,certType);
  const transitions=ids.map(id=>{const row=after.find(r=>String(r.id)===id);if(!row)throw Error('更新后列表缺少记录：'+id);const value=Boolean(row.online);if(value!==Boolean(online))throw Error('回查 online 不符：'+id);return {id,online:value};});
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},ids,online,certId,certType,transitions};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,count:ids.length,online:Boolean(online),ids}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
