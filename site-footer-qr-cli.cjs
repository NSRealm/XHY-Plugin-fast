#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `官网页尾二维码标题工具（普通协会会话）
node site-footer-qr-cli.cjs update --sh-id 225 --site-id 869 --qr-title 公众号 --mina-title 小程序 --video-title 视频号 --tiktok-title 抖音 [--branch-id 0] [--admin-id ID] --out 新文件.json
GET /infoApp/web/footSetting；POST updateFootSetting，只改四个二维码标题并回查。空标题可省略参数值。`;
const KEYS=['qrCodeTitle','minaCodeTitle','videoQrCodeTitle','tikTokQrCodeTitle'];
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(command!=='update')throw Error('未知命令：'+command); const o={};
  const map={'--qr-title':'qrCodeTitle','--mina-title':'minaCodeTitle','--video-title':'videoQrCodeTitle','--tiktok-title':'tikTokQrCodeTitle'};
  while(argv.length){const k=argv.shift();if(k==='--sh-id'||k==='--site-id'||k==='--branch-id'||k==='--admin-id'||k==='--out'||map[k]){if(!argv.length||argv[0].startsWith('--')){if(map[k]){o[k]='';continue;}throw Error('缺少参数值：'+k);}o[k]=argv.shift();}else throw Error('无效参数：'+k);}
  if(!o['--sh-id']||!o['--site-id']||!o['--out'])throw Error('缺少必需参数');
  for(const k of Object.keys(map))if(o[k]===undefined)o[k]='';
  return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']),siteId=String(o['--site-id']); if(!/^[0-9]{1,20}$/.test(shId)||!/^[0-9]{1,20}$/.test(siteId))throw Error('shId/siteId 必须为数字字符串');
  const titles={qrCodeTitle:String(o['--qr-title']),minaCodeTitle:String(o['--mina-title']),videoQrCodeTitle:String(o['--video-title']),tikTokQrCodeTitle:String(o['--tiktok-title'])};
  for(const [k,v] of Object.entries(titles))if(v.length>50)throw Error(k+' 超长');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const r=await request(session,'get','/infoApp/web/footSetting',{shId,siteId},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取页尾配置失败'); if(String(r.data?.siteId)!==siteId)throw Error('页尾配置 siteId 不符');
  const payload={...r.data,shId,siteId,...titles};
  const changed=await request(session,'json','/infoApp/web/updateFootSetting',payload,{timeout:60000});
  if(Number(changed?.errno)!==0)throw Error('更新页尾失败：'+(changed?.errmsg||'errno='+changed?.errno));
  const after=await request(session,'get','/infoApp/web/footSetting',{shId,siteId},{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('更新后读取页尾失败');
  for(const k of KEYS)if(String(after.data?.[k]??'')!==titles[k])throw Error(k+' 回查不符');
  const before={}; for(const k of KEYS)before[k]=String(r.data?.[k]??'');
  const report={schemaVersion:1,command:'update',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},siteId,before,after:titles};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,siteId}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
