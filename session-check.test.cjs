const {test}=require('node:test'),assert=require('node:assert/strict');
const {cachedStatus,checkSession,checkSessions}=require('./session-check.cjs');
const now='2026-10-20T00:05:00.000Z';
test('TTL distinguishes cached verification, unavailable, version-required, future and stale timestamps',()=>{
 const base={lastCheckedAt:'2026-10-20T00:01:00.000Z'};
 for(const status of ['valid','unavailable','version-required'])assert.equal(cachedStatus({...base,lastCheckStatus:status},Date.parse(now)),status);
 assert.equal(cachedStatus({...base,lastCheckStatus:'valid'},Date.parse(now)+60000),null);
 assert.equal(cachedStatus({...base,lastCheckStatus:'version-required'},Date.parse(now)+60000),'version-required');
 assert.equal(cachedStatus({...base,lastCheckStatus:'valid'},Date.parse(base.lastCheckedAt)-1),null);
 assert.equal(cachedStatus({...base,expired:true},Date.parse(now)),'expired');
 assert.equal(cachedStatus({savedAt:now},Date.parse(now)),null,'saving alone never proves verification');
});
test('force verifies once, cache never claims a new online check, stale write returns pending',async()=>{
 let calls=0;const s={lastCheckStatus:'valid',lastCheckedAt:now};
 const options={now:()=>now,store:{markVerified:()=>false},verify:async()=>calls++};
 assert.equal((await checkSession(s,options)).cached,true);assert.equal(calls,0);
 assert.deepEqual(await checkSession(s,{...options,force:true}),{status:'pending',cached:false,onlineValidated:false,checkedAt:now});assert.equal(calls,1);
 await assert.rejects(checkSession(s,{...options,force:true,throwOnError:true}),/更新或删除/);
});
test('version and network failures do not expire credentials; explicit expiration does, without retry',async()=>{
 for(const [error,status] of [[{code:'CONSOLE_VERSION_REQUIRED'},'version-required'],[{},'unavailable'],[{exitCode:3},'expired']]){
  let calls=0,expired=0,marked;
  const store={expire:()=>{expired++;return true;},markChecked:(s,v)=>{marked=v;return true;}};
  const result=await checkSession({}, {store,now:()=>now,verify:async()=>{calls++;throw Object.assign(Error('private'),error);}});
  assert.equal(result.status,status);assert.equal(calls,1);assert.equal(expired,status==='expired'?1:0);
  assert.equal(marked,status==='expired'?undefined:status);assert.ok(!JSON.stringify(result).includes('private'));
 }
});
test('list validation is bounded to two concurrent read-only requests and preserves order',async()=>{
 let active=0,peak=0;const verified=[];
 const sessions=Array.from({length:7},(_,id)=>({id}));
 const results=await checkSessions(sessions,{now:()=>now,store:{markVerified:s=>{verified.push(s.id);return true;}},
  verify:async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,5));active--;}});
 assert.equal(peak,2);assert.equal(verified.length,7);assert.equal(results.length,7);assert.ok(results.every(r=>r.onlineValidated));
});
test('CLI verification flags cannot accidentally start login or silently ignore force',()=>{
 const admin=require('./shy-api.cjs').parseArgs,mms=require('./mms-cli.cjs').parseArgs;
 for(const parse of [admin,mms]){
  assert.equal(parse(['sessions','--verify','--force']).o.force,true);
  assert.throws(()=>parse(['sessions','--force']),/verify/);
  assert.throws(()=>parse(['login','--verify']),/sessions/);
 }
});
