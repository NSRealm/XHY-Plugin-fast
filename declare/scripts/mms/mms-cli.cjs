#!/usr/bin/env node
'use strict';
const path=require('node:path');
const {protect}=require('./shy-api.cjs');
const {createSessionStore}=require('./session-store.cjs');
const {sharedMobileStore}=require('./mobile-store.cjs');
const {sharedStore}=require('./super-session.cjs');
const {createMmsSessionStore,normalizeSelector,identity}=require('./mms-session.cjs');
const {resolveSource,sourceSummary,login,verifySession}=require('./mms-login.cjs');
const HELP=`独立 MMS 申请人登录模块（Windows / Edge / Node 22.13+）
  node mms-cli.cjs preflight --sh-id ID  本地核对后台身份、手机号来源及超管缓存，不发短信
  node mms-cli.cjs login --sh-id ID      发送短信 → 超管取码 → MMS 登录 → 只读核验 → DPAPI 保存
  login 可选 --auto-slider --keep-open
  node mms-cli.cjs sessions             列出 MMS 缓存身份（不表示在线有效）
  sessions --verify [--force]          只读核验列表，默认复用5分钟校验
  node mms-cli.cjs status --sh-id ID     查看一个本地身份
  node mms-cli.cjs verify --sh-id ID     只读在线核验，过期不重试
  node mms-cli.cjs forget --sh-id ID     只删除指定 MMS 本地缓存
后台来源选择：--branch-id ID --admin-id ID
MMS 身份选择：--user-id ID --member-id ID --offer-id ID --company-id ID --level ID
后台默认目录：%LOCALAPPDATA%\\XiehuiyiAdminTools\\chamber-sessions\\
目录：--admin-session-dir 可指定旧后台.private目录；--mms-session-dir 独立MMS缓存目录
旧后台会话无loginMobile时，复用import-mobile.ps1保存的后台默认手机号。
登录会真实发送短信并由网站绑定申请人身份，不保存或提交项目申报数据。`;
function parseArgs(argv){
  const args=[...argv],command=args.shift()||'help',o={};
  const allowed=['sh-id','branch-id','admin-id','user-id','member-id','offer-id','company-id','level','admin-session-dir','mms-session-dir'];
  while(args.length){const key=args.shift();if(!key.startsWith('--'))throw Error('无效 MMS 参数。');const name=key.slice(2);if(Object.hasOwn(o,name))throw Error('MMS 参数重复：'+key);
    if(['auto-slider','keep-open'].includes(name)){if(command!=='login')throw Error(key+' 仅用于 login。');o[name]=true;continue;}
    if(['verify','force'].includes(name)){if(command!=='sessions')throw Error(key+' 仅用于 sessions。');o[name]=true;continue;}
    if(!allowed.includes(name)||!args.length||args[0].startsWith('--'))throw Error('无效 MMS 参数：'+key);o[name]=args.shift();
  }
  if(!['help','--help','preflight','login','sessions','status','verify','forget'].includes(command))throw Error('未知 MMS 命令。');
  if(!['preflight','login','help','--help'].includes(command)&&['branch-id','admin-id','admin-session-dir'].some(k=>Object.hasOwn(o,k)))throw Error('后台来源参数只用于 preflight/login。');
  if(o.force&&!o.verify)throw Error('--force 需要 sessions --verify。');
  return {command,o};
}
async function main(argv=process.argv.slice(2)){
  const {command,o}=parseArgs(argv);if(['help','--help'].includes(command)){console.log(HELP);return;}
  const selector=normalizeSelector({shId:o['sh-id'],userId:o['user-id'],memberId:o['member-id'],offerId:o['offer-id'],companyId:o['company-id'],level:o.level},command!=='sessions');
  const mmsStore=createMmsSessionStore({directory:path.resolve(o['mms-session-dir']||path.join(__dirname,'.private','mms-sessions')),protect});
  if(command==='sessions'){
    const sessions=mmsStore.list().filter(s=>Object.entries(selector).every(([k,v])=>s[k]===v));
    const checks=o.verify?await require('./session-check.cjs').checkSessions(sessions,{store:mmsStore,verify:verifySession,force:!!o.force}):[];
    console.log(JSON.stringify(sessions.map((s,i)=>({...identity(s),...checks[i]})),null,2));return;
  }
  if(['preflight','login'].includes(command)){
    const adminStore=createSessionStore({directory:path.resolve(o['admin-session-dir']||require('./chamber-session-path.cjs').chamberSessionDirectory()),protect,flat:!o['admin-session-dir']||path.resolve(o['admin-session-dir'])===path.resolve(require('./chamber-session-path.cjs').chamberSessionDirectory())});
    const source=resolveSource({selector:{shId:selector.shId,branchId:o['branch-id'],adminId:o['admin-id']},adminStore,mobileStore:sharedMobileStore(protect)});
    const superStore=sharedStore(protect),superSession=superStore.load();
    if(command==='preflight'){console.log(JSON.stringify({...sourceSummary(source),superCredentialLoaded:true,onlineValidated:false,smsSent:false},null,2));return;}
    console.error('使用后台手机号来源：'+JSON.stringify(sourceSummary(source)));
    const s=await login({source,selector,superSession,superStore,mmsStore,autoSlider:!!o['auto-slider'],keepOpen:!!o['keep-open']});
    console.log(JSON.stringify(identity(s),null,2));return;
  }
  if(command==='forget'){console.log(mmsStore.forget(selector)?'指定 MMS 本地缓存已删除。':'没有匹配的 MMS 缓存。');return;}
  const s=mmsStore.load(selector);if(!s)throw Error('没有匹配的 MMS 缓存，请显式运行 login。');
  if(command==='status'){console.log(JSON.stringify({...identity(s),onlineValidated:false},null,2));return;}
  const result=await require('./session-check.cjs').checkSession(s,{store:mmsStore,verify:verifySession,force:true,throwOnError:true});
  console.log(JSON.stringify({...identity(s),...result,verified:result.onlineValidated,verifiedAt:result.checkedAt,endpoint:'/mms/my/userInfo'},null,2));
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={main,parseArgs};
