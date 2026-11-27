#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),S=require('./session.cjs'),C=require('./core.cjs');
const HELP=`项目申报工具（Node18+；在线DPAPI会话需Windows）
node scripts/declare.cjs sessions --session-dir <.private或sessions目录>
node scripts/declare.cjs check --session-dir <目录> --sh-id <ID> [--branch-id <ID> --admin-id <ID>]
node scripts/declare.cjs request --sh-id <ID> --method get|form|json --path <接口> --params <JSON> --out <新文件> [--declaration-id <项目ID>] [--submit] [--session-dir <目录>]
node scripts/declare.cjs upload --sh-id <ID> --file <文件> --type-name doc|form|fullInput --out <新文件> [--submit] [--session-dir <目录>]
node scripts/declare.cjs import-session --session-dir <新的.private目录>  （从标准输入读取完整会话JSON，不在参数中传凭证）
node scripts/declare.cjs catalog|capabilities
node scripts/declare.cjs export --sh-id <ID> --declaration-id <ID> --record-id <ID> --template-id <ID> --spec <文字样例JSON> --run-dir <目录> [--resume] [--python <路径>] [--session-dir <目录>]
node scripts/declare.cjs report|archive --run-dir <执行目录> --out <新输出路径>
node scripts/declare.cjs mms preflight|login|sessions|status|verify --sh-id <ID> [--admin-session-dir <目录>] [--mms-session-dir <目录>]
node scripts/declare.cjs mms test inspect|scaffold|preview|apply|resume|verify|reconcile|status --input <测试JSON> [--out <新文件>] [--run-dir <执行目录>] [--mms-session-dir <目录>] [--submit]
node scripts/declare.cjs mms credentials super-import|mobile-import （JSON从标准输入导入，不在参数中传凭证）
node scripts/declare.cjs project preview|preflight|apply|resume|verify|status|repair-tips --plan <业务计划JSON> --run-dir <执行目录> [--submit] [--session-dir <目录>] [--python <路径>] [--recover-lock] [--retry-upload-authorization]
node scripts/declare.cjs workflow preview|run|resume|verify|status --plan <计划JSON> --run-dir <本次执行目录> [--submit] [--session-dir <目录>] [--python <Python路径>] [--recover-lock] [--retry-upload-authorization]
写请求和上传默认离线预览；读取接口立即执行。执行日志不是回查成功证明。
后台会话默认读取%LOCALAPPDATA%\\XiehuiyiAdminTools\\chamber-sessions；--session-dir优先于DECLARE_SESSION_DIR；本工具不自动切换身份、不迁移或覆盖旧缓存。`;
function parse(argv){const command=argv[0]||'help',o={};let start=1;if(['workflow','project'].includes(command)){o.mode=argv[1];start=2;}const options=new Set(['session-dir','sh-id','branch-id','admin-id','method','path','params','out','declaration-id','file','type-name','plan','run-dir','python','record-id','template-id','spec']);for(let i=start;i<argv.length;i++){const key=argv[i].replace(/^--/,'');if(argv[i]!==('--'+key)||Object.hasOwn(o,key))throw Error('参数格式或重复参数');if(['submit','resume','recover-lock','retry-upload-authorization'].includes(key)){o[key]=true;continue;}if(!options.has(key)||!argv[i+1]||argv[i+1].startsWith('--'))throw Error('参数缺失或不支持');o[key]=argv[++i];}return {command,o};}
function progress(){const started=Date.now();return event=>process.stderr.write('['+((Date.now()-started)/1000).toFixed(1)+'s] '+event.stage+' '+(event.phase||'')+'\n');}
async function main(argv){if(argv[0]==='mms'){const mode=argv[1];if(mode==='test')return require('./mms/test-record.cjs').main(argv.slice(2));if(mode==='credentials')return require('./mms/credentials.cjs').main(argv.slice(2));const args=argv.slice(1);if(mode&&!['help','--help'].includes(mode)&&!args.includes('--mms-session-dir'))args.push('--mms-session-dir',process.env.DECLARE_MMS_SESSION_DIR||path.join(__dirname,'..','.private','mms-sessions'));return require('./mms/mms-cli.cjs').main(args);}const {command,o}=parse(argv);if(command==='help'||command==='--help'){console.log(HELP);return;}if(command==='capabilities'){console.log(JSON.stringify(require('./capabilities.cjs').matrix(),null,2));return;}if(command==='catalog'){console.log(JSON.stringify(C.catalog,null,2));return;}
 const directory=o['session-dir']||process.env.DECLARE_SESSION_DIR||require('./mms/chamber-session-path.cjs').chamberSessionDirectory();
 if(['report','archive'].includes(command)){for(const k of Object.keys(o))if(!['run-dir','out'].includes(k))throw Error('report/archive参数不支持：'+k);console.log(JSON.stringify(require('./evidence.cjs').execute({runDir:o['run-dir'],out:o.out,archive:command==='archive'})));return;}
 if(command==='export'){for(const k of Object.keys(o))if(!['sh-id','declaration-id','record-id','template-id','run-dir','spec','session-dir','branch-id','admin-id','python','resume','recover-lock'].includes(k))throw Error('export参数不支持：'+k);const result=await require('./export.cjs').execute({shId:o['sh-id'],declarationId:o['declaration-id'],recordId:o['record-id'],templateId:o['template-id'],runDir:o['run-dir'],specFile:o.spec,sessionDir:directory,branchId:o['branch-id'],adminId:o['admin-id'],python:o.python||'python',resume:!!o.resume,recoverLock:!!o['recover-lock']},{progress:progress()});console.log(JSON.stringify(result));return;}

 if(command==='project'){if(!o.plan||!o.mode)throw Error('需要project模式和--plan');for(const key of Object.keys(o))if(!['mode','plan','run-dir','submit','session-dir','python','recover-lock','retry-upload-authorization','params'].includes(key))throw Error('项目身份及业务参数必须写在业务计划中');const result=await require('./project.cjs').execute({planFile:o.plan,runDir:o['run-dir'],mode:o.mode,repairFile:o.params,submit:!!o.submit,sessionDir:directory,python:o.python||'python',recoverLock:!!o['recover-lock'],retryUploadAuthorization:!!o['retry-upload-authorization'],deps:{progress:progress()}});console.log(JSON.stringify(result));if((o.mode==='verify'&&!result.passed)||(o.mode==='preflight'&&!result.ready))process.exitCode=1;return;}
 if(command==='workflow'){if(!o.plan||!o.mode)throw Error('需要workflow模式和--plan');for(const key of Object.keys(o))if(!['mode','plan','run-dir','submit','session-dir','python','recover-lock','retry-upload-authorization'].includes(key))throw Error('工作流不接收--'+key+'；身份与业务参数来自计划');const W=require('./workflow.cjs');const result=await W.execute({planFile:o.plan,runDir:o['run-dir'],mode:o.mode,submit:Boolean(o.submit),sessionDir:directory,python:o.python||'python',recoverLock:Boolean(o['recover-lock']),retryUploadAuthorization:Boolean(o['retry-upload-authorization'])});console.log(JSON.stringify(result));if((o.mode==='verify'&&!result.passed)||(o.mode==='preflight'&&!result.ready))process.exitCode=1;return;}
 if(command==='sessions'){console.log(JSON.stringify(S.list(directory).map(S.identity),null,2));return;}
 if(command==='import-session'){if(!directory)throw Error('需要session-dir');let input='';for await(const chunk of process.stdin)input+=chunk;const session=JSON.parse(input);console.log(JSON.stringify(S.importSession(directory,session)));return;}
 if(!['check','request','upload'].includes(command))throw Error('未知命令');
 const sh=S.id(o['sh-id'],'sh-id'),selector={shId:sh,branchId:o['branch-id'],adminId:o['admin-id']};
 let params,op;if(command==='request'){params=JSON.parse(fs.readFileSync(o.params,'utf8').replace(/^\uFEFF/,''));op=C.prepare(o.path,o.method,params,sh);}
 const preview=!o.submit&&(command==='upload'||op?.mode==='write');const session=preview?{shId:sh}:S.load(directory,selector);
 if(command==='check'){const {apiRequest}=require('./transport.cjs');await apiRequest(session,'get','/declaration/list',{page:1,size:1});console.log(JSON.stringify({...S.identity(session),onlineValid:true}));return;}
 if(command==='upload'){const {upload}=require('./upload.cjs');console.log(JSON.stringify(await upload({session,file:o.file,typeName:o['type-name'],out:o.out,submit:Boolean(o.submit)})));return;}
 const result=await C.run({session,endpoint:o.path,method:o.method,params,target:o['declaration-id'],submit:Boolean(o.submit),out:o.out});console.log(JSON.stringify(result));
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parse};
