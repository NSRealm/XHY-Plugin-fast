#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `文章栏目写入工具（普通协会会话）
node article-category-create-cli.cjs create --sh-id 225 --name 栏目名称 [--parent-sn 0] --out 新文件.json
node article-category-create-cli.cjs update --sh-id 225 --id 栏目ID --name 新名称 --out 新文件.json
node article-category-create-cli.cjs delete --sh-id 225 --id 栏目ID --out 新文件.json
node article-category-create-cli.cjs state --sh-id 225 --id 栏目ID --online 0|1 --out 新文件.json
node article-category-create-cli.cjs sort --sh-id 225 --id 栏目ID --sort-order 序号 --out 新文件.json
node article-category-create-cli.cjs settings --sh-id 225 --id 栏目ID --list-style 1|2|3 --show-time 0|1 --out 新文件.json
create 使用 POST /infoApp/category/add；update 使用 JSON 改名称；settings 改列表样式/显示时间；state 使用 FORM online/downLine；sort 使用 FORM category/move；delete 使用 FORM /infoApp/category/delete。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(!['create','update','state','sort','settings','delete'].includes(command))throw Error('未知命令：'+command); const o={};
  const allowed=command==='create'?['--sh-id','--branch-id','--admin-id','--name','--parent-sn','--out']:command==='update'?['--sh-id','--branch-id','--admin-id','--id','--name','--out']:command==='state'?['--sh-id','--branch-id','--admin-id','--id','--online','--out']:command==='sort'?['--sh-id','--branch-id','--admin-id','--id','--sort-order','--out']:command==='settings'?['--sh-id','--branch-id','--admin-id','--id','--list-style','--show-time','--out']:['--sh-id','--branch-id','--admin-id','--id','--out'];
  while(argv.length){const k=argv.shift();if(!allowed.includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--out']||(command==='create'&&!o['--name'])||(command==='update'&&(!o['--id']||!o['--name']))||(command==='state'&&(!o['--id']||o['--online']===undefined))||(command==='sort'&&(!o['--id']||o['--sort-order']===undefined))||(command==='settings'&&(!o['--id']||o['--list-style']===undefined||o['--show-time']===undefined))||(command==='delete'&&!o['--id']))throw Error('缺少必需参数'); return {command,o};
}
async function categories(request,session,shId){
  const r=await request(session,'get','/infoApp/category/articleCategories',{shId},{timeout:60000});
  if(Number(r?.errno)!==0)throw Error('读取栏目失败');
  return Array.isArray(r.data)?r.data:(r.data?.list||[]);
}
function walk(rows){return rows.flatMap(x=>[x,...walk(x.list||x.children||x.childList||[])]);}
async function main(argv=process.argv.slice(2),deps={}){
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const selector={shId:String(o['--sh-id'])}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  if(!/^[0-9]{1,20}$/.test(selector.shId))throw Error('shId 必须为数字字符串');
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  let report;
  if(command==='create'){
    const name=String(o['--name']); if(!name.trim()||name.length>100)throw Error('--name 必须为 1–100 字符');
    const parentSn=o['--parent-sn']===undefined?0:Number(o['--parent-sn']); if(!Number.isSafeInteger(parentSn)||parentSn<0)throw Error('--parent-sn 必须为非负整数');
    const before=walk(await categories(request,session,selector.shId));
    if(before.some(x=>String(x.categoryName)===name))throw Error('栏目名称已存在：'+name);
    const payload={shId:selector.shId,categoryName:name,originName:'',parentSn,isList:2,listStyle:1,sortType:1,showTime:true,titleStyle:1,publishTerm:3,branchShow:false,branchUsable:[],online:1,type:1};
    const created=await request(session,'json','/infoApp/category/add',payload,{timeout:60000});
    if(Number(created?.errno)!==0)throw Error('新增栏目失败：'+(created?.errmsg||'errno='+created?.errno));
    const id=String(created.data?.id??''); if(!/^[0-9]{1,20}$/.test(id))throw Error('新增栏目未返回 id');
    const after=walk(await categories(request,session,selector.shId));
    const found=after.find(x=>String(x.id)===id);
    if(!found||String(found.categoryName)!==name)throw Error('新增后栏目回查不符');
    report={schemaVersion:1,command:'create',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,categoryName:name,parentSn,categorySn:found.categorySn??null,online:found.online??null};
  }else if(command==='state'){
    const id=String(o['--id']); if(!/^[0-9]{1,20}$/.test(id))throw Error('--id 必须为数字字符串');
    const online=Number(o['--online']); if(![0,1].includes(online))throw Error('--online 必须为 0 或 1');
    const before=walk(await categories(request,session,selector.shId));
    const found=before.find(x=>String(x.id)===id); if(!found)throw Error('栏目不存在：'+id);
    const path=online?'/infoApp/category/online':'/infoApp/category/downLine';
    const changed=await request(session,'form',path,{shId:selector.shId,id},{timeout:60000});
    if(Number(changed?.errno)!==0)throw Error('栏目状态失败：'+(changed?.errmsg||'errno='+changed?.errno));
    const after=walk(await categories(request,session,selector.shId));
    const current=after.find(x=>String(x.id)===id);
    if(!current||Number(current.online)!==online)throw Error('栏目状态回查不符');
    report={schemaVersion:1,command:'state',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,categoryName:String(found.categoryName??''),beforeOnline:Number(found.online),online};
  }else if(command==='sort'){
    const id=String(o['--id']); if(!/^[0-9]{1,20}$/.test(id))throw Error('--id 必须为数字字符串');
    const sortOrder=Number(o['--sort-order']); if(!Number.isSafeInteger(sortOrder)||sortOrder<0)throw Error('--sort-order 必须为非负整数');
    const before=walk(await categories(request,session,selector.shId));
    const found=before.find(x=>String(x.id)===id); if(!found)throw Error('栏目不存在：'+id);
    const changed=await request(session,'form','/infoApp/category/move',{shId:selector.shId,id,sortOrder},{timeout:60000});
    if(Number(changed?.errno)!==0)throw Error('栏目排序失败：'+(changed?.errmsg||'errno='+changed?.errno));
    const after=walk(await categories(request,session,selector.shId));
    const current=after.find(x=>String(x.id)===id);
    if(!current||Number(current.sortOrder)!==sortOrder)throw Error('排序后回查不符');
    report={schemaVersion:1,command:'sort',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,categoryName:String(found.categoryName??''),beforeSortOrder:Number(found.sortOrder),sortOrder};
  }else if(command==='settings'){
    const id=String(o['--id']); if(!/^[0-9]{1,20}$/.test(id))throw Error('--id 必须为数字字符串');
    const listStyle=Number(o['--list-style']); if(![1,2,3].includes(listStyle))throw Error('--list-style 必须为 1/2/3');
    const showTime=Number(o['--show-time']); if(![0,1].includes(showTime))throw Error('--show-time 必须为 0/1');
    const before=walk(await categories(request,session,selector.shId));
    const found=before.find(x=>String(x.id)===id); if(!found)throw Error('栏目不存在：'+id);
    const payload={...found,shId:selector.shId,listStyle,showTime:Boolean(showTime),online:1,type:1}; delete payload.list;
    const changed=await request(session,'json','/infoApp/category/update',payload,{timeout:60000});
    if(Number(changed?.errno)!==0)throw Error('栏目设置失败：'+(changed?.errmsg||'errno='+changed?.errno));
    const after=walk(await categories(request,session,selector.shId));
    const current=after.find(x=>String(x.id)===id);
    if(!current||Number(current.listStyle)!==listStyle||Boolean(current.showTime)!==Boolean(showTime))throw Error('栏目设置回查不符');
    report={schemaVersion:1,command:'settings',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,categoryName:String(found.categoryName??''),beforeListStyle:Number(found.listStyle),listStyle,beforeShowTime:Boolean(found.showTime),showTime:Boolean(showTime)};
  }else if(command==='update'){
    const id=String(o['--id']); if(!/^[0-9]{1,20}$/.test(id))throw Error('--id 必须为数字字符串');
    const name=String(o['--name']); if(!name.trim()||name.length>100)throw Error('--name 必须为 1–100 字符');
    const before=walk(await categories(request,session,selector.shId));
    const found=before.find(x=>String(x.id)===id); if(!found)throw Error('栏目不存在：'+id);
    if(before.some(x=>String(x.id)!==id&&String(x.categoryName)===name))throw Error('栏目名称已存在：'+name);
    const payload={...found,shId:selector.shId,categoryName:name,online:1,type:1}; delete payload.list;
    const updated=await request(session,'json','/infoApp/category/update',payload,{timeout:60000});
    if(Number(updated?.errno)!==0)throw Error('编辑栏目失败：'+(updated?.errmsg||'errno='+updated?.errno));
    const after=walk(await categories(request,session,selector.shId));
    const current=after.find(x=>String(x.id)===id);
    if(!current||String(current.categoryName)!==name)throw Error('编辑后栏目名称不符');
    report={schemaVersion:1,command:'update',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,beforeCategoryName:String(found.categoryName??''),categoryName:name,afterCategoryName:String(current.categoryName)};
  }else{
    const id=String(o['--id']); if(!/^[0-9]{1,20}$/.test(id))throw Error('--id 必须为数字字符串');
    const before=walk(await categories(request,session,selector.shId));
    const found=before.find(x=>String(x.id)===id); if(!found)throw Error('栏目不存在：'+id);
    const deleted=await request(session,'form','/infoApp/category/delete',{shId:selector.shId,id},{timeout:60000});
    if(Number(deleted?.errno)!==0)throw Error('删除栏目失败：'+(deleted?.errmsg||'errno='+deleted?.errno));
    const after=walk(await categories(request,session,selector.shId));
    if(after.some(x=>String(x.id)===id))throw Error('删除后栏目仍存在：'+id);
    report={schemaVersion:1,command:'delete',status:'complete',identity:{shId:selector.shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,categoryName:String(found.categoryName??'')};
  }
  _outSlot.commit(redact(report, session));
  console.log(JSON.stringify({out,status:report.status,id:report.id}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
