#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const sessions=require('./session.cjs'),{apiRequest}=require('./transport.cjs'),runner=require('./runner.cjs');
const HELP=`协会易按证书编号更新图片（Node 18+；提取XLSX/CSV需Python 3标准库）
extract --file 图片.xlsx --sheet 工作表 --header-row 2 --out 提取.json [--python python]
sessions [--session-dir 目录]
preview --input 计划.json --run-dir 新目录 [--session-dir 目录]
apply / resume --run-dir 原目录 [--submit] [--session-dir 目录]
reconcile / verify --run-dir 原目录 [--session-dir 目录]
status --run-dir 原目录
report --run-dir 原目录 --out 新结果.csv
mode: cert-image 证书图片 / cert-photo 证书个人证件照 / person-photo 个人资料免冠寸照。
apply/resume默认只显示本地预览状态；--submit才实际写入。无上传、生成证书或通知功能。`;
function parse(argv){
 const command=argv.shift()||'help',o={},allowed={help:[],extract:['file','sheet','header-row','out','python'],sessions:['session-dir'],preview:['input','run-dir','session-dir'],apply:['run-dir','submit','session-dir'],resume:['run-dir','submit','session-dir'],reconcile:['run-dir','session-dir'],verify:['run-dir','session-dir'],status:['run-dir'],report:['run-dir','out']};
 if(!allowed[command])throw Error('未知命令');while(argv.length){const raw=argv.shift(),key=raw.slice(2);if(!raw.startsWith('--')||!allowed[command].includes(key)||Object.hasOwn(o,key))throw Error('未知或重复参数');if(key==='submit')o[key]=true;else{if(!argv.length||argv[0].startsWith('--'))throw Error('参数缺值');o[key]=argv.shift();}}return {command,o};
}
async function main(argv=process.argv.slice(2)){
 const {command,o}=parse(argv);if(command==='help'){console.log(HELP);return;}
 if(command==='extract'){
  if(!o.file||!o.out)throw Error('需要--file和--out');const args=[path.join(__dirname,'read_roster.py'),'--file',path.resolve(o.file),'--out',path.resolve(o.out)];for(const k of ['sheet','header-row'])if(o[k])args.push('--'+k,o[k]);
  const r=spawnSync(o.python||'python',args,{encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024});if(r.status!==0||r.error)throw Error(r.stderr||'Python执行失败');console.log(r.stdout.trim());return;
 }
 if(command==='sessions'){console.log(JSON.stringify({directory:sessions.directory(o['session-dir']),sessions:sessions.list(o['session-dir']).map(sessions.identity)},null,2));return;}
 if(!o['run-dir'])throw Error('需要--run-dir');const runDir=path.resolve(o['run-dir']),file=path.join(runDir,'report.json');
 if(command==='report'){if(!o.out)throw Error('需要--out');const r=runner.read(file);runner.reportCsv(r,path.resolve(o.out));console.log(JSON.stringify({out:path.resolve(o.out),...runner.summary(r)},null,2));return;}
 if(command==='status'||(['apply','resume'].includes(command)&&!o.submit)){console.log(JSON.stringify({...runner.summary(runner.read(file)),preview:true},null,2));return;}
 const loaded=command==='preview'?runner.loadInput(path.resolve(o.input||'')):null;
 const config=loaded?.config||runner.read(file).plan.config,s=sessions.load(o['session-dir'],config.target);
 const request=async(method,route,params)=>{try{return await apiRequest(s,method,route,params);}catch(e){e.remote=true;throw e;}};
 await request('get','/chamber_admin/getAdminByUserId',{userId:s.adminId});
 const result=command==='preview'?await runner.preview(config,loaded.source,s,request,runDir):await runner.execute(runDir,s,request,{resume:command==='resume',readOnly:['verify','reconcile'].includes(command),onProgress:r=>console.error(JSON.stringify(r.stages))});
 console.log(JSON.stringify(runner.summary(result),null,2));if(result.plan&&!result.plan.ready)process.exitCode=2;else if(['verify','reconcile'].includes(command)&&result.status!=='complete')process.exitCode=result.status==='uncertain'?4:1;
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse};
