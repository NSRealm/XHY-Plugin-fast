#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { apiRequest, loadSession, redact } = require('./shy-api.cjs');
const { reserveOutput } = require('./packages/core/write-guard.cjs');
const HELP = `问卷管理工具（普通协会会话）
node questionnaire-cli.cjs list --sh-id ID [--branch-id 0] [--admin-id ID] [--page 1] [--limit 20] [--title 文本] --out 新文件.json
node questionnaire-cli.cjs detail --sh-id ID [--branch-id 0] [--admin-id ID] --id 问卷ID --out 新文件.json
node questionnaire-cli.cjs questions --sh-id ID [--branch-id 0] [--admin-id ID] --form-id 表单ID --out 新文件.json
node questionnaire-cli.cjs delete --sh-id ID [--branch-id 0] [--admin-id ID] --id 问卷ID --out 新文件.json
node questionnaire-cli.cjs create --sh-id ID [--branch-id 0] [--admin-id ID] --title 标题 --out 新文件.json
node questionnaire-cli.cjs publish --sh-id ID [--branch-id 0] [--admin-id ID] --id 问卷ID --publish-status 0|1|2 --out 新文件.json
node questionnaire-cli.cjs copy --sh-id ID [--branch-id 0] [--admin-id ID] --id 源问卷ID --new-name 新名称 --out 新文件.json
node questionnaire-cli.cjs edit --sh-id ID [--branch-id 0] [--admin-id ID] --id 问卷ID --title 新标题 --out 新文件.json
node questionnaire-cli.cjs answers|stats --input 问卷输入.json --out 新报告.json
node questionnaire-cli.cjs save-field --input 题目输入.json --out 新报告.json [--submit]
node questionnaire-cli.cjs verify-field --report 原题目写入报告.json
GET 列表/详情/题目；create 新建草稿，publish 改状态，copy 复制，edit 改标题，delete 删除问卷。`;
function parse(argv){
  const command=argv.shift()||'help'; if(command==='help'||command==='--help')return {command,o:{}};
  if(!['list','detail','questions','delete','create','publish','copy','edit'].includes(command))throw Error('未知命令：'+command); const o={};
  const allowed=command==='list'?['--sh-id','--branch-id','--admin-id','--page','--limit','--title','--out']:command==='questions'?['--sh-id','--branch-id','--admin-id','--form-id','--out']:command==='create'?['--sh-id','--branch-id','--admin-id','--title','--out']:command==='publish'?['--sh-id','--branch-id','--admin-id','--id','--publish-status','--out']:command==='copy'?['--sh-id','--branch-id','--admin-id','--id','--new-name','--out']:command==='edit'?['--sh-id','--branch-id','--admin-id','--id','--title','--out']:['--sh-id','--branch-id','--admin-id','--id','--out'];
  while(argv.length){const k=argv.shift();if(!allowed.includes(k))throw Error('无效参数：'+k);if(!argv.length||argv[0].startsWith('--'))throw Error('缺少参数值：'+k);o[k]=argv.shift();}
  if(!o['--sh-id']||!o['--out']||((command==='detail'||command==='delete'||command==='publish'||command==='copy'||command==='edit')&&!o['--id'])||(command==='questions'&&!o['--form-id'])||((command==='create'||command==='edit')&&!o['--title'])||(command==='publish'&&o['--publish-status']===undefined)||(command==='copy'&&!o['--new-name']))throw Error('缺少必需参数'); return {command,o};
}
async function main(argv=process.argv.slice(2),deps={}){
  if (['answers', 'stats', 'save-field', 'verify-field'].includes(argv[0])) {
    const result = await require('./packages/domain/questionnaire/operations.cjs').main(argv, deps);
    console.log(JSON.stringify(result));
    return result;
  }
  const {command,o}=parse([...argv]); if(command==='help'){console.log(HELP);return;}
  const shId=String(o['--sh-id']); if(!/^[0-9]{1,20}$/.test(shId))throw Error('shId 必须为数字字符串');
  const selector={shId}; if(o['--branch-id']!==undefined)selector.branchId=String(o['--branch-id']); if(o['--admin-id']!==undefined)selector.adminId=String(o['--admin-id']);
  const session=(deps.load||loadSession)(selector); if(!session)throw Error('没有匹配会话，请先登录');
  const _outSlot = o['--out'] ? reserveOutput(o['--out']) : null;
  const out = _outSlot ? _outSlot.path : undefined;
  try {
  const request=deps.request||apiRequest;
  let report;
  if(command==='create'){
    const title=String(o['--title']); if(!title.trim()||title.length>100)throw Error('--title 必须为 1–100 字符');
    const payload={shId,title,publishTime:'',endTime:'',note:'',introduction:'',conclusion:'',announcement:'',publishStatus:'0',pointRuleId:'',cover:'false',thumbImg:'',partakeRole:'0',commitLimit:'-1',type:'0',backgroundImg:'',pageShowStyle:'1',allowModify:'false'};
    const created=await request(session,'form','/questionnaire/addQuestionnaire',payload,{timeout:60000});
    if(Number(created?.errno)!==0)throw Error('新增问卷失败：'+(created?.errmsg||'errno='+created?.errno));
    const id=String(created.data??''); if(!/^[0-9]{1,20}$/.test(id))throw Error('新增问卷未返回 id');
    const detail=await request(session,'get','/questionnaire/questionnaireDetail',{shId,id},{timeout:60000});
    if(Number(detail?.errno)!==0)throw Error('新增后读取详情失败');
    if(String(detail.data?.id)!==id||String(detail.data?.title)!==title||String(detail.data?.publishStatus)!=='0')throw Error('新增问卷回查不符');
    report={schemaVersion:1,command:'create',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,title,publishStatus:'0'};
  }else if(command==='edit'){
    const id=String(o['--id']); if(!/^[0-9]{1,20}$/.test(id))throw Error('--id 必须为数字字符串');
    const title=String(o['--title']); if(!title.trim()||title.length>100)throw Error('--title 必须为 1–100 字符');
    const current=await request(session,'get','/questionnaire/questionnaireDetail',{shId,id},{timeout:60000});
    if(Number(current?.errno)!==0)throw Error('读取问卷失败');
    const d=current.data;
    const payload={shId,id,title,publishTime:String(d.publishTime??''),endTime:String(d.endTime??''),note:String(d.note??''),introduction:String(d.introduction??''),conclusion:String(d.conclusion??''),announcement:String(d.announcement??''),publishStatus:String(d.publishStatus??0),pointRuleId:String(d.pointRuleId??''),cover:String(Boolean(d.cover)),thumbImg:String(d.thumbImg??''),partakeRole:String(d.partakeRole??0),commitLimit:String(d.commitLimit??-1),type:String(d.type??0),backgroundImg:String(d.backgroundImg??''),pageShowStyle:String(d.pageShowStyle??1),allowModify:String(Boolean(d.allowModify))};
    const changed=await request(session,'form','/questionnaire/updateQuestionnaire',payload,{timeout:60000});
    if(Number(changed?.errno)!==0)throw Error('编辑问卷失败：'+(changed?.errmsg||'errno='+changed?.errno));
    const after=await request(session,'get','/questionnaire/questionnaireDetail',{shId,id},{timeout:60000});
    if(Number(after?.errno)!==0)throw Error('编辑后读取问卷失败');
    if(String(after.data?.title)!==title)throw Error('编辑后 title 不符');
    report={schemaVersion:1,command:'edit',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,beforeTitle:String(d.title??''),title,afterTitle:String(after.data?.title??'')};
  }else if(command==='publish'){
    const id=String(o['--id']); if(!/^[0-9]{1,20}$/.test(id))throw Error('--id 必须为数字字符串');
    const status=Number(o['--publish-status']); if(![0,1,2].includes(status))throw Error('--publish-status 必须为 0/1/2');
    const changed=await request(session,'form','/questionnaire/publish',{shId,id,publishStatus:String(status),publishTime:''},{timeout:60000});
    if(Number(changed?.errno)!==0)throw Error('问卷状态更新失败：'+(changed?.errmsg||'errno='+changed?.errno));
    const detail=await request(session,'get','/questionnaire/questionnaireDetail',{shId,id},{timeout:60000});
    if(Number(detail?.errno)!==0)throw Error('回查问卷失败');
    if(Number(detail.data?.publishStatus)!==status)throw Error('回查 publishStatus 不符：'+detail.data?.publishStatus);
    report={schemaVersion:1,command:'publish',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,publishStatus:String(status),title:String(detail.data?.title??'')};
  }else if(command==='copy'){
    const id=String(o['--id']); if(!/^[0-9]{1,20}$/.test(id))throw Error('--id 必须为数字字符串');
    const newName=String(o['--new-name']); if(!newName.trim()||newName.length>100)throw Error('--new-name 必须为 1–100 字符');
    const copied=await request(session,'form','/questionnaire/copyQuestionnaire',{shId,questionnaireId:id,newQuestionnaireName:newName,type:'0'},{timeout:60000});
    if(Number(copied?.errno)!==0)throw Error('复制问卷失败：'+(copied?.errmsg||'errno='+copied?.errno));
    let copyId=String(copied.data?.id ?? copied.data ?? '');
    if(!/^[0-9]{1,20}$/.test(copyId)){
      const found=await request(session,'get','/questionnaire/questionnaireList',{shId,page:1,limit:100,title:newName,type:0},{timeout:60000});
      if(Number(found?.errno)!==0)throw Error('复制后列表查询失败');
      const rows=(found.data.list||[]).filter(x=>String(x.title)===newName);
      if(rows.length!==1)throw Error('复制后无法唯一定位新问卷：'+rows.length);
      copyId=String(rows[0].id);
    }
    const detail=await request(session,'get','/questionnaire/questionnaireDetail',{shId,id:copyId},{timeout:60000});
    if(Number(detail?.errno)!==0)throw Error('复制后读取详情失败');
    if(String(detail.data?.title)!==newName)throw Error('复制问卷 title 不符');
    report={schemaVersion:1,command:'copy',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},sourceId:id,copyId,title:newName};
  }else if(command==='delete'){
    const id=String(o['--id']); if(!/^[0-9]{1,20}$/.test(id))throw Error('--id 必须为数字字符串');
    const before=await request(session,'get','/questionnaire/questionnaireDetail',{shId,id},{timeout:60000});
    if(Number(before?.errno)!==0)throw Error('删除前读取问卷失败：'+(before?.errmsg||'errno='+before?.errno));
    const title=String(before.data?.title??'');
    const del=await request(session,'form',`/questionnaire/${id}/questionnaireDelete`,{shId},{timeout:60000});
    if(Number(del?.errno)!==0)throw Error('删除问卷失败：'+(del?.errmsg||'errno='+del?.errno));
    const list=await request(session,'get','/questionnaire/questionnaireList',{shId,page:1,limit:100,title,type:0},{timeout:60000});
    if(Number(list?.errno)!==0)throw Error('删除后列表查询失败');
    const still=(list.data.list||[]).some(x=>String(x.id)===id);
    if(still)throw Error('删除后问卷仍在列表：'+id);
    report={schemaVersion:1,command:'delete',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,title,deleted:true};
  }else if(command==='questions'){
    const formId=String(o['--form-id']); if(!/^[0-9]{1,20}$/.test(formId))throw Error('--form-id 必须为数字字符串');
    const r=await request(session,'get','/form/pageWithAnswer',{shId,formId,recordId:''},{timeout:60000});
    if(Number(r?.errno)!==0)throw Error('问卷题目查询失败：'+(r?.errmsg||'errno='+r?.errno));
    if(!Array.isArray(r.data))throw Error('响应缺少页面数组');
    const pages=r.data.map(p=>({id:String(p.id??''),pageName:String(p.pageName??''),fields:(p.pageFieldAnswers??[]).flatMap(g=>g.fields??[]).map(f=>({id:String(f.id??''),questionTitle:String(f.questionTitle??f.fieldName??''),paramType:String(f.paramType??''),required:Boolean(f.required)}))}));
    report={schemaVersion:1,command:'questions',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},formId,pageCount:pages.length,fieldCount:pages.reduce((n,p)=>n+p.fields.length,0),pages};
  }else if(command==='list'){
    const page=o['--page']===undefined?1:Number(o['--page']),limit=o['--limit']===undefined?20:Number(o['--limit']);
    if(!Number.isSafeInteger(page)||page<1)throw Error('--page 必须为正整数');
    if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('--limit 必须为 1–100');
    const title=o['--title']??''; if(String(title).length>100)throw Error('--title 不能超过 100 字符');
    const r=await request(session,'get','/questionnaire/questionnaireList',{shId,page,limit,title:String(title),type:0},{timeout:60000});
    if(Number(r?.errno)!==0)throw Error('问卷列表查询失败：'+(r?.errmsg||'errno='+r?.errno));
    if(!r.data||!Array.isArray(r.data.list))throw Error('响应缺少 data.list');
    const count=Number(r.data.count); if(!Number.isSafeInteger(count)||count<0)throw Error('响应 data.count 无效');
    const rows=r.data.list.map(x=>({id:String(x.id??''),title:String(x.title??''),publishStatus:x.publishStatus??null,formId:String(x.formId??''),updateTime:String(x.updateTime??'')}));
    report={schemaVersion:1,command:'list',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},page,limit,title:String(title),count,rows};
  }else{
    const id=String(o['--id']); if(!/^[0-9]{1,20}$/.test(id))throw Error('--id 必须为数字字符串');
    const r=await request(session,'get','/questionnaire/questionnaireDetail',{shId,id},{timeout:60000});
    if(Number(r?.errno)!==0)throw Error('问卷详情查询失败：'+(r?.errmsg||'errno='+r?.errno));
    if(String(r.data?.id)!==id)throw Error('问卷详情 id 不符');
    report={schemaVersion:1,command:'detail',status:'complete',identity:{shId,branchId:String(session.branchId??'0'),adminId:String(session.adminId)},id,detail:r.data};
  }
  _outSlot.commit(redact(report, session));
  const summary=report.command==='list'?{count:report.count}:report.command==='detail'?{id:report.id,title:report.detail.title}:report.command==='delete'?{id:report.id,title:report.title,deleted:true}:report.command==='create'?{id:report.id,title:report.title,publishStatus:report.publishStatus}:report.command==='publish'?{id:report.id,title:report.title,publishStatus:report.publishStatus}:report.command==='copy'?{sourceId:report.sourceId,copyId:report.copyId,title:report.title}:report.command==='edit'?{id:report.id,beforeTitle:report.beforeTitle,title:report.title}:{formId:report.formId,pageCount:report.pageCount,fieldCount:report.fieldCount};
  console.log(JSON.stringify({out,status:report.status,command:report.command,...summary}));
  } catch (_e) { _outSlot?.abort(); throw _e; }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse,HELP};
