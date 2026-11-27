'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
function protect(action,input,directory){
 if(process.platform!=='win32')throw Error('DPAPI会话需要同一Windows用户；离线文档处理不受此限制');
 const args=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'protect.ps1'),'-Action',action];if(directory)args.push('-Directory',directory);
 const r=spawnSync('powershell.exe',args,{input:input||'',encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024});
 if(r.error||r.status!==0)throw Error('DPAPI或目录权限失败；不能视为未登录，不降级到明文');return r.stdout.trim();
}
function id(value,name){if(typeof value==='number'&&!Number.isSafeInteger(value))throw Error(name+'长ID必须使用字符串');const s=String(value??'');if(!/^\d+$/.test(s))throw Error(name+'需要数字ID');return s;}
function validate(s){if(!s||s.schema!==1||!s.token||!s.zToken||!s.version)throw Error('会话结构不完整');for(const k of ['shId','adminId'])id(s[k],k);id(s.branchId??0,'branchId');if(s.currentIdentity?.branchId!=null&&String(s.currentIdentity.branchId)!==String(s.branchId??0))throw Error('分会身份不一致');return s;}
function list(directory,decode=protect){
 directory=directory||process.env.DECLARE_SESSION_DIR||require('./mms/chamber-session-path.cjs').chamberSessionDirectory();
 const {createSessionStore}=require('./mms/admin-session-store.cjs');
 // Read-only includes legacy records without moving/deleting them; both shared layouts are accepted.
 return createSessionStore({directory,protect:decode,flat:true}).list({readOnly:true}).map(row=>row.session);
}
function load(directory,selector,decode){const sh=id(selector.shId,'shId');const matches=list(directory,decode).filter(s=>String(s.shId)===sh&&['branchId','adminId'].every(k=>selector[k]===undefined||String(s[k]??0)===id(selector[k],k)));if(matches.length!==1)throw Error(matches.length?'多个身份，请补branch-id/admin-id':'未找到目标会话；检查缓存，不自动换身份');return matches[0];}
function identity(s){return {shId:String(s.shId),branchId:String(s.branchId??0),adminId:String(s.adminId),chamberName:s.chamberName,expired:Boolean(s.expired),savedAt:s.savedAt};}
function importSession(directory,s,encode=protect){validate(s);fs.mkdirSync(directory,{recursive:true});encode('acl','',directory);const records=path.resolve(directory)===path.resolve(require('./mms/chamber-session-path.cjs').chamberSessionDirectory())?directory:path.join(directory,'sessions');fs.mkdirSync(records,{recursive:true});encode('acl','',records);const file=path.join(records,[s.shId,s.branchId??0,s.adminId].join('_')+'.dpapi');fs.writeFileSync(file,encode('protect',Buffer.from(JSON.stringify(s)).toString('base64')),{flag:'wx',mode:0o600});return identity(s);}
module.exports={id,list,load,identity,importSession};
