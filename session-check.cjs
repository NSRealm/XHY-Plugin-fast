'use strict';
const CHECK_TTL_MS=5*60*1000,VERSION_TTL_MS=30*60*1000;
function cachedStatus(s,now=Date.now()) {
  if(s.expired)return 'expired';
  const status=s.lastCheckStatus||((s.lastVerifiedAt||s.verifiedAt)?'valid':null);
  if(!['valid','unavailable','version-required'].includes(status))return null;
  const age=now-Date.parse(s.lastCheckedAt||s.lastVerifiedAt||s.verifiedAt);
  return Number.isFinite(age)&&age>=0&&age<(status==='version-required'?VERSION_TTL_MS:CHECK_TTL_MS)?status:null;
}
async function checkSession(s,{store,verify,force=false,now=()=>new Date().toISOString(),throwOnError=false}) {
  const cached=force?null:cachedStatus(s,Date.parse(now()));
  if(cached)return {status:cached,cached:true,onlineValidated:false,checkedAt:s.lastCheckedAt||s.lastVerifiedAt||s.verifiedAt};
  let expiredRecorded=false;
  try {
    await verify(s,{expire:()=>{expiredRecorded=store.expire(s);}});
  } catch(error) {
    const at=now();
    const status=error.exitCode===3?'expired':error.code==='CONSOLE_VERSION_REQUIRED'?'version-required':'unavailable';
    if(status==='expired'&&!expiredRecorded)expiredRecorded=store.expire(s);
    const recorded=status==='expired'?expiredRecorded:store.markChecked(s,status,at);
    if(throwOnError)throw error;
    return {status:recorded?status:'pending',cached:false,onlineValidated:false,checkedAt:at};
  }
  const at=now(),recorded=store.markVerified(s,at);
  if(!recorded&&throwOnError)throw Error('核验期间缓存已更新或删除，未覆盖新缓存。');
  return {status:recorded?'valid':'pending',cached:false,onlineValidated:!!recorded,checkedAt:at};
}
async function checkSessions(sessions,options) {
  const results=new Array(sessions.length);let next=0;
  async function worker(){while(next<sessions.length){const i=next++;results[i]=await checkSession(sessions[i],options);}}
  await Promise.all([worker(),worker()]);return results;
}
module.exports={cachedStatus,checkSession,checkSessions,CHECK_TTL_MS,VERSION_TTL_MS};
