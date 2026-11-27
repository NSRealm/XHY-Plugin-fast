#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `复制文章工具（普通协会会话）
node article-copy-cli.cjs copy --sh-id ID [--branch-id 0] [--admin-id ID] --source-id 源文章ID --title 源标题 --category-ids 栏目ID --out 新文件.json
POST /infoApp/article/copyNews（form articleId,categoryIds,publishStatus=0），再按标题查列表定位新文章 ID。
只创建 draft 副本；不删除、不发布；不自动重试。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'copy') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--source-id','--title','--category-ids','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--source-id']||!o['--title']||!o['--category-ids']||!o['--out'])throw Error('缺少必需参数');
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
  const sourceId=String(o['--source-id']);
  if(!/^[0-9]{1,20}$/.test(sourceId))throw Error('--source-id 必须为数字字符串');
  const title=String(o['--title']);
  const categoryIds=String(o['--category-ids']);
  if(!categoryIds||!/^[0-9]+(,[0-9]+)*$/.test(categoryIds))throw Error('--category-ids 必须为逗号数字串');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const copied=await request(session,'form','/infoApp/article/copyNews',{shId:selector.shId,articleId:sourceId,categoryIds,publishStatus:'0'},{timeout:60000});
  if(Number(copied?.errno)!==0)throw Error('复制文章失败：'+(copied?.errmsg||'errno='+copied?.errno));
  const list=await request(session,'json','/infoApp/article/list',{shId:selector.shId,page:1,size:20,keyword:title,branchId:'0'},{timeout:60000});
  if(Number(list?.errno)!==0)throw Error('复制后列表查询失败：'+(list?.errmsg||'errno='+list?.errno));
  const rows=Array.isArray(list.data?.list)?list.data.list:[];
  const candidates=rows.filter(r=>String(r.id)!==sourceId&&String(r.title)===title);
  if(!candidates.length)throw Error('复制后未找到新文章');
  candidates.sort((a,b)=>{const t=String(b.createTime??'').localeCompare(String(a.createTime??''));if(t)return t;const bi=BigInt(String(b.id)),ai=BigInt(String(a.id));return bi>ai?1:bi<ai?-1:0;});
  const created=candidates[0];
  const report={schemaVersion:1,command:'copy',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},sourceId,sourceTitle:title,newArticleId:String(created.id),newTitle:String(created.title),publishStatus:Number(created.publishStatus??0),categoryIds,count:Number(list.data?.count??0)};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,sourceId,newArticleId:report.newArticleId,count:report.count}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
