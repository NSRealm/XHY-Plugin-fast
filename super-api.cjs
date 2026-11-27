'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {apiRequest,protect}=require('./shy-api.cjs');
const {sharedStore}=require('./super-session.cjs');
const DEFAULT_CONSOLE_VERSION='5.10.0.1110.1820';
const versionCache=new Map();
function resolveConsoleVersion(shId){
 if(process.env.XHY_SUPER_CONSOLE_VERSION)return process.env.XHY_SUPER_CONSOLE_VERSION;
 const key=String(shId);
 if(versionCache.has(key))return versionCache.get(key);
 let resolved=DEFAULT_CONSOLE_VERSION;
 try{
  const dir=require('./chamber-session-path.cjs').chamberSessionDirectory();
  const candidates=[];
  for(const folder of [dir,path.join(dir,'sessions')]){
   if(!fs.existsSync(folder))continue;
   for(const f of fs.readdirSync(folder)){
    if(f.startsWith(key+'_')&&f.endsWith('.dpapi'))candidates.push(path.join(folder,f));
   }
  }
  // Prefer branch 0 files first so we decrypt minimal files.
  candidates.sort((a,b)=>{
   const a0=path.basename(a).startsWith(key+'_0_')?0:1;
   const b0=path.basename(b).startsWith(key+'_0_')?0:1;
   return a0-b0||a.localeCompare(b);
  });
  let bestSaved='';
  for(const file of candidates){
   try{
    const parsed=JSON.parse(Buffer.from(protect('unprotect',fs.readFileSync(file,'utf8')),'base64').toString('utf8'));
    if(!parsed?.version||parsed.expired||parsed.lastCheckStatus==='version-required')continue;
    const saved=String(parsed.savedAt||'');
    if(!bestSaved||saved>bestSaved){bestSaved=saved;resolved=parsed.version;}
    if(path.basename(file).startsWith(key+'_0_'))break;
   }catch{}
  }
 }catch{}
 versionCache.set(key,resolved);
 return resolved;
}
async function superRequest(method,p,params,{request=apiRequest,store=sharedStore(protect),version}={}){
 if(!params||!/^\d+$/.test(String(params.shId??'')))throw Error('超管字段请求必须显式指定目标 shId');
 if(!['/chamberConfig/formConfig','/form/pageWithAnswer','/form/save','/form/delete'].includes(p))throw Error('未支持的超管字段接口');
 const credentials=store.load();
 const s={...credentials,shId:String(params.shId),version:version||resolveConsoleVersion(params.shId)};
 try{return await request(s,method,p,params,{expire:()=>store.expire(credentials)});}catch(e){if(e.exitCode===3){const err=Error('超级管理员登录已过期，请重新导入共享超管凭证');err.exitCode=3;throw err;}throw e;}
}
module.exports={superRequest,resolveConsoleVersion};
