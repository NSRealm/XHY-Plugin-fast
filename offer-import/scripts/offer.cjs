#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const sessionStore=require('./session.cjs'),{apiRequest}=require('./transport.cjs'),engine=require('./engine.cjs'),runner=require('./runner.cjs');
const HELP=`协会易任职名单（Node 18+，XLSX读取需Python 3标准库）
extract --file 名单.xlsx --sheet 工作表 --header-row 2 --out 名单.json [--python python]
sessions [--session-dir 目录]
check --input 业务计划.json --out 新查询报告.json [--session-dir 目录]
preview --input 业务计划.json --run-dir 新目录 [--session-dir 目录]
apply --run-dir 原目录 --submit [--session-dir 目录]
resume --run-dir 原目录 --submit [--session-dir 目录]
reconcile / verify --run-dir 原目录 [--session-dir 目录]
status --run-dir 原目录
report --run-dir 原目录 --out 新结果.csv
report同时生成 新结果.new-persons.csv，列出回查通过的新增个人。
apply/resume不加--submit仅返回计划状态，不发送写请求。
输入定义见references/workflow.md；不提供自动登录、会员创建或字段创建。`;
function parse(argv){const command=argv.shift()||'help',options={};const allowed={help:[],extract:['file','sheet','header-row','out','python'],sessions:['session-dir'],check:['input','out','session-dir'],preview:['input','run-dir','session-dir'],apply:['run-dir','submit','session-dir'],resume:['run-dir','submit','session-dir'],reconcile:['run-dir','session-dir'],verify:['run-dir','session-dir'],status:['run-dir'],report:['run-dir','out']};if(!allowed[command])throw Error('未知命令');while(argv.length){const raw=argv.shift();if(!raw.startsWith('--'))throw Error('参数需要--前缀');const k=raw.slice(2);if(!allowed[command].includes(k)||Object.hasOwn(options,k))throw Error('未知或重复参数：'+k);if(k==='submit')options[k]=true;else{if(!argv.length||argv[0].startsWith('--'))throw Error('缺少值：'+k);options[k]=argv.shift();}}return {command,options};}
async function main(argv=process.argv.slice(2)){
 const {command,options:o}=parse(argv);
 if(command==='help'){console.log(HELP);return;}
 if(command==='extract'){if(!o.file||!o.out)throw Error('需要--file和--out');const args=[path.join(__dirname,'read_roster.py'),'--file',path.resolve(o.file),'--out',path.resolve(o.out)];for(const k of ['sheet','header-row'])if(o[k])args.push('--'+k,o[k]);const r=spawnSync(o.python||'python',args,{encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024});if(r.status!==0||r.error)throw Error(r.stderr||'Python执行失败');console.log(r.stdout.trim());return;}
 if(command==='sessions'){console.log(JSON.stringify({directory:sessionStore.directory(o['session-dir']),sessions:sessionStore.list(o['session-dir']).map(sessionStore.identity)},null,2));return;}
 const runDir=o['run-dir']?path.resolve(o['run-dir']):null;
 if(command==='report'){
  if(!runDir||!o.out)throw Error('需要--run-dir和--out');
  const r=runner.read(path.join(runDir,'report.json')),created=runner.newPersons(r);
  const out=path.resolve(o.out),parsed=path.parse(out),newPersonsOut=path.join(parsed.dir,parsed.name+'.new-persons.csv');
  if(out===newPersonsOut||[out,newPersonsOut].some(f=>fs.existsSync(f)))throw Error('报告输出已存在，请使用新文件名');
  const personStatus=x=>x.personAction==='create'?(created.some(p=>p.userId===x.person?.userId)?'新增已核验':x.person?'发现个人，任职待核验':'计划新增，结果未确认'):x.personAction==='reuse-created'?'复用本批新增':x.personAction==='missing'?'未找到，跳过':'复用已有';
  const rows=[['源行号','姓名','手机号码','任职机构','职务','会籍','操作','执行阶段','个人处理','userId','offerId','核验问题'],...r.plan.rows.map(x=>[x.row,x.name,x.mobile,x.branchName,x.jobName,x.selectedMemberId?'关联个人会籍':'未选择会籍',x.operation||'',x.stage,personStatus(x),x.person?.userId||'',x.offerId||'',x.verifyError||''])];
  const newRows=[['源工作表','源行号','姓名','手机号码','userId','offerId','任职机构','职务'],...created.map(x=>[x.sheet,x.row,x.name,x.mobile,x.userId,x.offerId,x.branchName,x.jobName])];
  const quote=v=>'"'+String(v??'').replace(/^[=+@\-\t\r]/,m=>"'"+m).replaceAll('"','""')+'"';
  const handles=[];
  try{for(const f of [out,newPersonsOut])handles.push(fs.openSync(f,'wx',0o600));for(const [i,data] of [rows,newRows].entries())fs.writeFileSync(handles[i],'\uFEFF'+data.map(row=>row.map(quote).join(',')).join('\r\n'));}
  finally{for(const fd of handles)fs.closeSync(fd);}
  console.log(JSON.stringify({out,newPersonsOut,...runner.summary(r)},null,2));return;
 }
 if(command==='status'||(['apply','resume'].includes(command)&&!o.submit)){if(!runDir)throw Error('需要--run-dir');console.log(JSON.stringify({...runner.summary(runner.read(path.join(runDir,'report.json'))),preview:true},null,2));return;}
 const loaded=['check','preview'].includes(command)?runner.loadInput(path.resolve(o.input||'')):null;
 const config=loaded?.config||runner.read(path.join(runDir||'','report.json')).config;
 const s=sessionStore.load(o['session-dir'],config.target);
 const request=async(method,route,params)=>{try{return await apiRequest(s,method,route,params);}catch(e){e.remote=true;throw e;}};
 await request('get','/chamber_admin/getAdminByUserId',{userId:s.adminId});
 let result;
 if(command==='check'){if(!o.out)throw Error('需要--out');if(fs.existsSync(o.out))throw Error('输出已存在');const rows=await engine.lookup(config,request);result={identity:sessionStore.identity(s),checkedAt:new Date().toISOString(),rows,summary:{people:rows.length,exactPersons:rows.filter(r=>r.personCount===1).length,missingPersons:new Set(rows.filter(r=>r.personCount===0).map(r=>r.mobile)).size,withPersonalMembership:rows.filter(r=>r.members.some(m=>m.memberType===1)).length,issues:rows.filter(r=>r.issues.length).length}};fs.writeFileSync(o.out,JSON.stringify(result,null,2),{flag:'wx',mode:0o600});console.log(JSON.stringify(result.summary));return;}
 if(!runDir)throw Error('需要--run-dir');
 if(command==='preview')result=await runner.preview(config,loaded.source,s,request,runDir);
 else result=await runner.execute(runDir,s,request,{resume:command==='resume',readOnly:['reconcile','verify'].includes(command),onProgress:r=>console.error(JSON.stringify(r.stages))});
 console.log(JSON.stringify(runner.summary(result),null,2));if(result.plan&&!result.plan.ready)process.exitCode=2;else if(['verify','reconcile'].includes(command)&&result.status!=='complete')process.exitCode=result.status==='uncertain'?4:1;
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse};
