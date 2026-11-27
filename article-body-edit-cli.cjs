#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `文章正文替换写工具（普通协会会话）
node article-body-edit-cli.cjs edit --sh-id ID [--branch-id 0] [--admin-id ID] --article-id ID --expected-title 标题 --content-url https://... --expected-snippet 文本 --out 新文件.json
先 GET 详情核对标题，再用新 contentUrl POST /infoApp/article/update，最后 GET 详情确认正文包含 expected-snippet。
不自动上传/不自动恢复；contentUrl 必须已托管。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'edit') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--article-id','--expected-title','--content-url','--expected-snippet','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--article-id']||!o['--expected-title']||!o['--content-url']||!o['--expected-snippet']||!o['--out'])throw Error('缺少必需参数');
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
  const articleId=String(o['--article-id']);
  if(!/^[0-9]{1,20}$/.test(articleId))throw Error('--article-id 必须为数字字符串');
  const expectedTitle=String(o['--expected-title']);
  const contentUrl=String(o['--content-url']);
  if(!/^https:\/\//.test(contentUrl))throw Error('--content-url 必须为 https URL');
  const expectedSnippet=String(o['--expected-snippet']);
  if(!expectedSnippet.trim())throw Error('--expected-snippet 不能为空');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  const detailParams={shId:selector.shId,branchId:String(session.branchId??'0'),id:articleId};
  const before=await request(session,'get','/infoApp/article/'+articleId+'/detail',detailParams,{timeout:60000});
  if(Number(before?.errno)!==0)throw Error('读取文章详情失败：'+(before?.errmsg||'errno='+before?.errno));
  const a=before.data;
  if(!a||String(a.id)!==articleId)throw Error('文章详情 ID 不符');
  if(String(a.title)!==expectedTitle)throw Error('标题与 expected-title 不符，停止编辑');
  const oldContentUrl=a.contentUrl??'';
  const payload={id:a.id,shId:selector.shId,title:a.title,categoryIds:Array.isArray(a.categoryIds)?a.categoryIds:[],publishStatus:a.publishStatus,contentUrl,publishTime:a.publishTime??'',source:a.source??'',foreword:a.foreword??'',visible:a.visible??3,showViews:!!a.showViews,openOuterLink:!!a.openOuterLink,minaShowH5:!!a.minaShowH5,thumbImg:a.thumbImg??'',isTop:a.isTop??0,branchId:String(session.branchId??'0')};
  const updated=await request(session,'json','/infoApp/article/update',payload,{timeout:60000});
  if(Number(updated?.errno)!==0)throw Error('正文替换失败：'+(updated?.errmsg||'errno='+updated?.errno));
  const after=await request(session,'get','/infoApp/article/'+articleId+'/detail',detailParams,{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('回查文章详情失败：'+(after?.errmsg||'errno='+after?.errno));
  if(!String(after.data?.article??'').includes(expectedSnippet))throw Error('回查正文未包含 expected-snippet');
  const report={schemaVersion:1,command:'edit',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},articleId,before:{contentUrl:oldContentUrl,title:a.title},after:{contentUrl:after.data.contentUrl,title:after.data.title,snippetFound:true}};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,articleId,snippetFound:true}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
