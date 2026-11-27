'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const LOCK_SLEEP=new Int32Array(new SharedArrayBuffer(4));
function isDeadLock(file){try{const raw=fs.readFileSync(file,'utf8').trim();if(!raw)return null;const o=JSON.parse(raw);if(!o||o.host!==os.hostname()||!Number.isSafeInteger(o.pid)||o.pid<1||!o.token)return null;try{process.kill(o.pid,0);return null;}catch(e){return e.code==='ESRCH'?o:null;}}catch{return null;}}
function createSuperStore({directory,legacy,protect}){
 const file=path.join(directory,'super-session.dpapi'),lock=path.join(directory,'super-session.lock');
 let aclDone=false;
 function read(p){return JSON.parse(Buffer.from(protect('unprotect',fs.readFileSync(p,'utf8')),'base64').toString('utf8'));}
 function validate(s){if(s?.schema!==1||typeof s.token!=='string'||!s.token||typeof s.zToken!=='string'||!s.zToken)throw Error('超管凭证无效，请重新导入');return s;}
 function locked(fn){
  fs.mkdirSync(directory,{recursive:true});if(!aclDone){protect('acl','',directory);aclDone=true;}
  const owner={pid:process.pid,host:os.hostname(),token:randomUUID(),createdAt:new Date().toISOString()};
  let fd;
  for(let attempt=0;attempt<4;attempt++){
   try{fd=fs.openSync(lock,'wx',0o600);break;}
   catch(e){
    if(e.code==='EEXIST'){const dead=isDeadLock(lock);if(dead){try{const again=isDeadLock(lock);if(again&&again.token===dead.token)fs.unlinkSync(lock);continue;}catch{}}}
    if((e.code==='EEXIST'||e.code==='EPERM')&&attempt<3){Atomics.wait(LOCK_SLEEP,0,0,20*(attempt+1));continue;}
    if(e.code==='EEXIST')throw Error('超管凭证正在更新，请稍后重试；若进程异常退出，请确认无更新任务后清理锁文件');
    throw e;
   }
  }
  try{fs.writeFileSync(fd,JSON.stringify(owner));return fn();}finally{try{fs.closeSync(fd);}catch{}try{fs.unlinkSync(lock);}catch{}}
 }
 function write(s){const temp=file+'.'+randomUUID()+'.tmp';try{fs.writeFileSync(temp,protect('protect',Buffer.from(JSON.stringify(s)).toString('base64')),{flag:'wx',mode:0o600});fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}}
 function migrate(){if(!legacy||!fs.existsSync(legacy))return;locked(()=>{if(!fs.existsSync(legacy))return;if(!fs.existsSync(file))write(validate(read(legacy)));else validate(read(file));fs.unlinkSync(legacy);});}
 function load(){migrate();if(!fs.existsSync(file))throw Error('请先运行 import-super.ps1 导入共享超管凭证');const s=validate(read(file));if(s.expired)throw Error('超级管理员登录已过期，请重新导入有效凭证');return s;}
 function save(input){const token=typeof input?.token==='string'?input.token.replace(/^Bearer\s+/i,'').trim():'',zToken=typeof input?.zToken==='string'?input.zToken.trim():'';const s=validate({schema:1,token,zToken,savedAt:new Date().toISOString(),expired:false});locked(()=>{write(s);if(legacy&&fs.existsSync(legacy))fs.unlinkSync(legacy);});}
 function expire(s){locked(()=>{if(!fs.existsSync(file))return;const current=validate(read(file));if(current.token===s.token&&current.zToken===s.zToken)write({...current,expired:true});});}
 function forget(){locked(()=>{for(const p of [file,legacy])if(p&&fs.existsSync(p))fs.unlinkSync(p);});}
 return {load,save,expire,forget};
}
function sharedStore(protect){const base=process.env.LOCALAPPDATA||(os.homedir()?path.join(os.homedir(),'AppData','Local'):'');if(!base)throw Error('缺少 LOCALAPPDATA，无法定位共享凭证目录');return createSuperStore({directory:path.join(base,'XiehuiyiAdminTools'),legacy:path.join(__dirname,'.private','super-session.dpapi'),protect});}
module.exports={createSuperStore,sharedStore};
