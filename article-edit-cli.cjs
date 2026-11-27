#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `文章标题/摘要编辑写工具（普通协会会话）
node article-edit-cli.cjs edit --sh-id ID [--branch-id 0] [--admin-id ID] --article-id ID --expected-title 旧标题 --new-title 标题 [--foreword 摘要] [--publish-time 'YYYY-MM-DD HH:mm:ss'] [--publish-status 0|1] --out 新文件.json
先 GET 详情核对旧标题，再 POST /infoApp/article/update，最后 GET 详情回查。
可同时设置未来发布时间并改状态为 1，实现定时发布；不改正文；不自动重试。`;
function parse(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command:'help',o:{}};
  if (command !== 'edit') throw Error('未知命令：' + command);
  const o={};
  while(argv.length){
    const key=argv.shift();
    if(!['--sh-id','--branch-id','--admin-id','--article-id','--expected-title','--new-title','--foreword','--category-ids','--publish-time','--publish-status','--out'].includes(key))throw Error('无效参数：'+key);
    if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+key);
    if(Object.hasOwn(o,key))throw Error('重复参数：'+key);
    o[key]=argv.shift();
  }
  if(!o['--sh-id']||!o['--article-id']||!o['--expected-title']||!o['--new-title']||!o['--out'])throw Error('必须指定 --sh-id/--article-id/--expected-title/--new-title/--out');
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
  const newTitle=String(o['--new-title']);
  if(!newTitle.trim()||newTitle.length>150)throw Error('--new-title 必须为 1–150 字符');
  const foreword=o['--foreword'];
  if(foreword!==undefined&&String(foreword).length>1000)throw Error('--foreword 不能超过 1000 字符');
  let categoryIds;
  if(o['--category-ids']!==undefined){
    categoryIds=String(o['--category-ids']).split(',').map(s=>s.trim()).filter(Boolean);
    if(!categoryIds.length||categoryIds.length>5)throw Error('--category-ids 必须为 1–5 个');
    for(const id of categoryIds)if(!/^[0-9]{1,20}$/.test(id))throw Error('无效栏目 ID：'+id);
  }
  let publishStatus;
  if(o['--publish-status']!==undefined){publishStatus=Number(o['--publish-status']);if(![0,1].includes(publishStatus))throw Error('--publish-status 必须为 0/1');}
  let publishTime;
  if(o['--publish-time']!==undefined){publishTime=String(o['--publish-time']);if(!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(publishTime))throw Error('--publish-time 必须为 YYYY-MM-DD HH:mm:ss');}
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
  const payload={id:a.id,shId:selector.shId,title:newTitle,categoryIds:categoryIds??(Array.isArray(a.categoryIds)?a.categoryIds:[]),publishStatus:publishStatus??a.publishStatus,contentUrl:a.contentUrl??'',publishTime:publishTime??(a.publishTime??''),source:a.source??'',foreword:foreword!==undefined?String(foreword):(a.foreword??''),visible:a.visible??3,showViews:!!a.showViews,openOuterLink:!!a.openOuterLink,minaShowH5:!!a.minaShowH5,thumbImg:a.thumbImg??'',isTop:a.isTop??0,branchId:String(session.branchId??'0')};
  const updated=await request(session,'json','/infoApp/article/update',payload,{timeout:60000});
  if(Number(updated?.errno)!==0)throw Error('文章编辑失败：'+(updated?.errmsg||'errno='+updated?.errno));
  const after=await request(session,'get','/infoApp/article/'+articleId+'/detail',detailParams,{timeout:60000});
  if(Number(after?.errno)!==0)throw Error('回查文章详情失败：'+(after?.errmsg||'errno='+after?.errno));
  if(String(after.data?.title)!==newTitle)throw Error('回查标题与 new-title 不符');
  if(publishTime!==undefined&&String(after.data?.publishTime)!==publishTime)throw Error('回查发布时间与 publish-time 不符');
  if(publishStatus!==undefined&&Number(after.data?.publishStatus)!==publishStatus)throw Error('回查发布状态与 publish-status 不符');
  if(categoryIds){
    const actual=(Array.isArray(after.data?.categoryIds)?after.data.categoryIds:[]).map(String).sort();
    const expected=[...categoryIds].sort();
    if(JSON.stringify(actual)!==JSON.stringify(expected))throw Error('回查栏目与 category-ids 不符');
  }
  const report={schemaVersion:1,command:'edit',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},articleId,before:{title:a.title,foreword:a.foreword,publishStatus:a.publishStatus,publishTime:a.publishTime??null,categoryIds:Array.isArray(a.categoryIds)?a.categoryIds:[]},after:{title:after.data.title,foreword:after.data.foreword,publishStatus:after.data.publishStatus,publishTime:after.data.publishTime??null,categoryIds:Array.isArray(after.data.categoryIds)?after.data.categoryIds:[]}};
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,articleId,before:report.before.title,after:report.after.title}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};

