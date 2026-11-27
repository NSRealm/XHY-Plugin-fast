'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {protectionBatch}=require('./credential-protect.cjs');
const LOCK_SLEEP=new Int32Array(new SharedArrayBuffer(4));
function isDeadLock(file){try{const raw=fs.readFileSync(file,'utf8').trim();if(!raw)return null;const o=JSON.parse(raw);if(!o||o.host!==os.hostname()||!Number.isSafeInteger(o.pid)||o.pid<1||!o.token)return null;try{process.kill(o.pid,0);return null;}catch(e){return e.code==='ESRCH'?o:null;}}catch{return null;}}
const ID_KEYS=['shId','userId','memberId','offerId','companyId','level'];
function id(value,key,{optional=false}={}) {
  if(optional&&(value===undefined||value===null||value===''))return '0';
  if(typeof value==='number'&&!Number.isSafeInteger(value))throw Error(`MMS ${key} 数字已丢失精度，必须使用字符串。`);
  const text=String(value);
  if(!/^\d+$/.test(text)||(!optional&&/^0+$/.test(text)))throw Error(`MMS ${key} 必须为有效数字ID。`);
  return text.replace(/^0+(?=\d)/,'');
}
function normalizeSelector(input={},requireAssociation=true) {
  const result={};
  for(const key of ID_KEYS)if(input[key]!==undefined)result[key]=id(input[key],key,{optional:!['shId','userId'].includes(key)});
  if(requireAssociation&&!result.shId)throw Error('MMS 会话操作需要显式指定 --sh-id。');
  return result;
}
function normalizeSession(s) {
  if(s?.schema!==1||s?.kind!=='mms'||typeof s.token!=='string'||!s.token||typeof s.zToken!=='string'||!s.zToken||!s.version)throw Error('MMS 会话不完整。');
  return {...s,...Object.fromEntries(ID_KEYS.map(k=>[k,id(s[k],k,{optional:!['shId','userId'].includes(k)})]))};
}
function sessionKey(s){s=normalizeSession(s);return ID_KEYS.map(k=>s[k]).join('_');}
function identity(s) {
  const value=normalizeSession(s);
  return {...Object.fromEntries(ID_KEYS.map(k=>[k,value[k]])),chamberName:s.chamberName,username:s.username,version:s.version,savedAt:s.savedAt,verifiedAt:s.verifiedAt,expired:!!s.expired,
    lastCheckStatus:s.lastCheckStatus,lastCheckedAt:s.lastCheckedAt,usageCount:s.usageCount,lastUsedAt:s.lastUsedAt};
}
function createMmsSessionStore({directory,protect}) {
  const lock=path.join(directory,'login.lock');
  function accessError(e){return Error(`MMS 缓存访问失败（${/^[A-Z0-9_]+$/.test(e?.code||'')?e.code:'UNKNOWN'}），不能据此判断没有会话。`);}
  let aclDone=false;
  function prepare(){
    try{fs.mkdirSync(directory,{recursive:true});}catch(e){throw accessError(e);}
    if(!aclDone){try{protect('acl','',directory);aclDone=true;}catch{throw Error('MMS 缓存目录保护或加密失败，原会话未更改。');}}
  }
  function openLock(file, busyMessage) {
    const owner={pid:process.pid,host:os.hostname(),token:randomUUID(),createdAt:new Date().toISOString()};
    for(let attempt=0;attempt<4;attempt++){
      try{const fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(owner));return fd;}
      catch(e){
        if(e.code==='EEXIST'){const dead=isDeadLock(file);if(dead){try{const again=isDeadLock(file);if(again&&again.token===dead.token)fs.unlinkSync(file);continue;}catch{}}}
        if((e.code==='EEXIST'||e.code==='EPERM')&&attempt<3){Atomics.wait(LOCK_SLEEP,0,0,20*(attempt+1));continue;}
        if(e.code==='EEXIST')throw Error(busyMessage);
        throw accessError(e);
      }
    }
  }
  function mutate(action) {
    prepare();const file=path.join(directory,'store.lock');
    const fd=openLock(file,'MMS 会话正在更新，请稍后重试。');
    try{return action();}finally{try{fs.closeSync(fd);}catch{}try{fs.unlinkSync(file);}catch{}}
  }
  function list(){
    let names;
    try{names=fs.readdirSync(directory);}catch(e){if(e.code==='ENOENT')return [];throw accessError(e);}
    names=names.filter(n=>/^\d+(?:_\d+){5}\.dpapi$/.test(n)).sort();
    const result=[];
    for(let i=0;i<names.length;i+=32){
      const group=names.slice(i,i+32);let ciphers,plain;
      try{ciphers=group.map(name=>fs.readFileSync(path.join(directory,name),'utf8'));}catch(e){throw accessError(e);}
      try{plain=protectionBatch(protect,ciphers.map(input=>({action:'unprotect',input})));}catch{throw Error('MMS 缓存 DPAPI 解密失败，请核对 Windows 用户及受限环境。');}
      result.push(...plain.map((value,j)=>{
        let s;try{s=normalizeSession(JSON.parse(Buffer.from(value,'base64').toString('utf8')));}catch{throw Error('MMS 缓存内容无效。');}
        if(group[j]!==sessionKey(s)+'.dpapi')throw Error('MMS 缓存文件与申请人身份不一致。');
        return s;
      }));
    }
    return result;
  }
  function load(selector){
    const query=normalizeSelector(selector),matches=list().filter(s=>Object.entries(query).every(([k,v])=>s[k]===v));
    if(matches.length>1)throw Error('匹配多个 MMS 申请人身份，请补充 --user-id、--member-id、--offer-id、--company-id 或 --level。');
    return matches[0]||null;
  }
  function save(input,{successfulUse=false}={}){
    let s=normalizeSession(input);
    if(successfulUse){
      if(!Number.isFinite(Date.parse(s.savedAt)))throw Error('MMS 成功登录时间无效。');
      const previous=load(Object.fromEntries(ID_KEYS.map(k=>[k,s[k]])));
      const count=Number.isSafeInteger(previous?.usageCount)&&previous.usageCount>=0?previous.usageCount:0;
      s={...s,usageCount:Math.min(Number.MAX_SAFE_INTEGER,count+1),lastUsedAt:s.savedAt};
    }
    let cipher;try{cipher=protect('protect',Buffer.from(JSON.stringify(s)).toString('base64'));}catch{throw Error('MMS 缓存加密失败，原会话未更改。');}
    prepare();const file=path.join(directory,sessionKey(s)+'.dpapi'),temp=file+'.'+randomUUID()+'.tmp';
    try{fs.writeFileSync(temp,cipher,{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
    finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
    return s;
  }
  function updateMatching(s,changes){
    const current=load(Object.fromEntries(ID_KEYS.map(k=>[k,s[k]])));
    if(!current||current.token!==s.token||current.zToken!==s.zToken)return false;
    save({...current,...changes});return true;
  }
  function expire(s){
    const changed=updateMatching(s,{expired:true,lastCheckedAt:new Date().toISOString(),lastCheckStatus:'expired'});
    s.expired=true;return changed;
  }
  function forget(selector){const s=load(selector);if(!s)return false;fs.unlinkSync(path.join(directory,sessionKey(s)+'.dpapi'));return true;}
  function markVerified(s,verifiedAt){
    const current=load(Object.fromEntries(ID_KEYS.map(k=>[k,s[k]])));
    if(!current||current.token!==s.token||current.zToken!==s.zToken)return false;
    if(!Number.isFinite(Date.parse(verifiedAt)))throw Error('MMS 核验时间无效。');
    save({...current,verifiedAt,expired:false,lastCheckedAt:verifiedAt,lastCheckStatus:'valid'});return true;
  }
  function markChecked(s,status,time=new Date().toISOString()){
    if(!['valid','unavailable','version-required'].includes(status)||!Number.isFinite(Date.parse(time)))throw Error('MMS 核验状态或时间无效。');
    return updateMatching(s,{lastCheckStatus:status,lastCheckedAt:time,...(status==='valid'?{verifiedAt:time,expired:false}:{})});
  }
  function acquireLoginLock(){
    prepare();const probe=Buffer.from('mms-dpapi-preflight').toString('base64');
    if(protect('unprotect',protect('protect',probe))!==probe)throw Error('MMS DPAPI 预检失败，尚未发送短信。');
    const fd=openLock(lock,'已有 MMS 登录任务；确认任务结束后再处理残留 login.lock，未发送短信。');
    let released=false;
    return ()=>{if(released)return;released=true;try{fs.closeSync(fd);}catch{}try{fs.unlinkSync(lock);}catch{}};
  }
  return {list,load,save:(...args)=>mutate(()=>save(...args)),expire:(...args)=>mutate(()=>expire(...args)),
    forget:(...args)=>mutate(()=>forget(...args)),markVerified:(...args)=>mutate(()=>markVerified(...args)),
    markChecked:(...args)=>mutate(()=>markChecked(...args)),acquireLoginLock};
}
module.exports={id,ID_KEYS,normalizeSelector,normalizeSession,sessionKey,identity,createMmsSessionStore};
