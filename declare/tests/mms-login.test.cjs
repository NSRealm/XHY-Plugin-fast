'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {createMmsSessionStore,identity,sessionKey,normalizeSession}=require('../scripts/mms/mms-session.cjs');
const {resolveSource,sourceSummary,loginWithSms,capturePage,verifySession,collectSession,login}=require('../scripts/mms/mms-login.cjs');
const {parseArgs}=require('../scripts/mms/mms-cli.cjs');
const mobile='17000000001';
const fixture=(overrides={})=>({schema:1,kind:'mms',token:'mms-token',zToken:'mms-z',version:'5.8.0.0909.1105',shId:'225',userId:'6730324780572664537',memberId:'0',offerId:'0',companyId:'0',level:'1',...overrides});
const source={shId:'225',mobile,mobileSource:'admin-session',sourceAdminId:'admin',sourceBranchId:'0'};
function storeFixture(t){
  const root=path.resolve(__dirname,'outputs','mms-offline-tests');fs.mkdirSync(root,{recursive:true});
  const directory=fs.mkdtempSync(path.join(root,'case-'));
  t.after(()=>{if(!path.resolve(directory).startsWith(root+path.sep))throw Error('test cleanup target escaped');fs.rmSync(directory,{recursive:true,force:true});});
  const codec=(action,value)=>action==='acl'?'':action==='protect'?Buffer.from(value).toString('base64'):Buffer.from(value,'base64').toString();
  return {directory,store:createMmsSessionStore({directory,protect:codec}),codec};
}
test('phone comes from selected backend session, never administrator ID or another identity',()=>{
  let loaded;
  const value=resolveSource({selector:{shId:'225',branchId:'0',adminId:'long-id'},adminStore:{load:s=>{loaded=s;return {adminId:'long-id',loginMobile:mobile};}},mobileStore:{load:()=>{throw Error('not used');}}});
  assert.deepEqual(loaded,{shId:'225',branchId:'0',adminId:'long-id'});assert.equal(value.mobile,mobile);assert.equal(value.mobileSource,'admin-session');
  assert.equal(sourceSummary(value).mobile,'170****0001');assert.ok(!JSON.stringify(sourceSummary(value)).includes(mobile));
});
test('legacy backend session uses saved backend phone and reports fallback; no silent fallback for corruption',()=>{
  const deps={selector:{shId:'225'},adminStore:{load:()=>({adminId:'123'})},mobileStore:{load:()=>mobile}};
  assert.equal(resolveSource(deps).mobileSource,'shared-backend-mobile');
  assert.throws(()=>resolveSource({...deps,adminStore:{load:()=>null}}),/未找到/);
  assert.throws(()=>resolveSource({...deps,adminStore:{load:()=>({loginMobile:'bad'})}}),/有效默认号码/);
  assert.throws(()=>resolveSource({...deps,mobileStore:{load:()=>{throw Error('DPAPI failure');}}}),/DPAPI/);
  assert.throws(()=>resolveSource({...deps,adminStore:{load:()=>{throw Error('multiple admins');}}}),/multiple admins/);
});
test('separate applicant cache preserves long IDs, multiple membership identities and refuses ambiguity',t=>{
  const {store,directory}=storeFixture(t);store.save(fixture());store.save(fixture({memberId:'99'}));
  assert.throws(()=>store.load({shId:'225'}),/多个/);assert.equal(store.load({shId:'225',memberId:'0'}).userId,'6730324780572664537');
  assert.equal(store.list().length,2);assert.throws(()=>store.load({}),/sh-id/);
  assert.throws(()=>normalizeSession(fixture({userId:6730324780572664537})),/精度/);
  assert.throws(()=>normalizeSession(fixture({kind:'admin'})),/不完整/);
  const status=JSON.stringify(identity(fixture({loginMobile:mobile})));assert.ok(!/mms-token|mms-z|17000000001/.test(status));
  assert.ok(!fs.readFileSync(path.join(directory,sessionKey(fixture())+'.dpapi'),'utf8').includes('mms-token'));
  assert.equal(store.forget({shId:'225',memberId:'99'}),true);assert.equal(store.list().length,1);
});
test('old verification and expiration cannot overwrite a refreshed cache or resurrect forgotten cache',t=>{
  const {store}=storeFixture(t),old=fixture();store.save(old);store.save(fixture({token:'new-token'}));
  store.expire(old);assert.equal(store.load({shId:'225'}).token,'new-token');assert.equal(store.load({shId:'225'}).expired,undefined);
  assert.equal(store.markVerified(old,'old-time'),false);store.forget({shId:'225'});assert.equal(store.markVerified(old,'old-time'),false);store.expire(old);assert.equal(store.list().length,0);
});
test('DPAPI errors are distinct from missing MMS cache; failed encrypt leaves old cache intact',t=>{
  const {store,directory,codec}=storeFixture(t);assert.deepEqual(store.list(),[]);store.save(fixture());
  const broken=createMmsSessionStore({directory,protect:()=>{throw Error('private detail');}});
  assert.throws(()=>broken.list(),/解密失败/);assert.throws(()=>broken.save(fixture({token:'new'})),/加密失败/);assert.equal(store.load({shId:'225'}).token,'mms-token');
  fs.writeFileSync(path.join(directory,sessionKey(fixture())+'.dpapi'),codec('protect',Buffer.from('{"schema":2}').toString('base64')));assert.throws(()=>store.list(),/内容无效/);
});
test('exclusive login lock and credential preflight happen before launch/SMS',async t=>{
  const {store}=storeFixture(t),release=store.acquireLoginLock();assert.throws(()=>store.acquireLoginLock(),/已有/);release();store.acquireLoginLock()();
  let launched=false,released=false;
  await assert.rejects(login({source,selector:{shId:'225'},mmsStore:{acquireLoginLock:()=>{throw Error('DPAPI');}},launch:async()=>{launched=true;}}),/DPAPI/);assert.equal(launched,false);
  await assert.rejects(login({source,selector:{shId:'225'},mmsStore:{acquireLoginLock:()=>()=>{released=true;}},launch:async()=>{throw Error('browser launch');}}),/browser launch/);assert.equal(released,true);
});
test('MMS store locks serialize metadata updates; successful use and stale results preserve identity',t=>{
 const {store,directory}=storeFixture(t),s=fixture({savedAt:'2026-10-20T00:00:00Z'});
 assert.equal(store.save(s,{successfulUse:true}).usageCount,1);
 assert.equal(store.save({...s,token:'renewed'},{successfulUse:true}).usageCount,2);
 assert.equal(store.markChecked(s,'unavailable'),false);
 const current=store.load({shId:'225'});
 assert.equal(store.markVerified(current,'2026-10-20T00:01:00Z'),true);
 assert.equal(store.load({shId:'225'}).lastCheckStatus,'valid');
 const lock=path.join(directory,'store.lock');fs.writeFileSync(lock,'');
 assert.throws(()=>store.forget({shId:'225'}),/正在更新/);
 assert.throws(()=>store.save(s),/正在更新/);fs.unlinkSync(lock);
 assert.equal(store.load({shId:'225'}).token,'renewed');
 const release=store.acquireLoginLock();release();release();store.acquireLoginLock()();
});
test('MMS batch decrypt is bounded to 32 and preserves long applicant IDs',t=>{
 const {store,directory,codec}=storeFixture(t);
 for(let n=1;n<=33;n++)store.save(fixture({memberId:String(n)}));
 const counts=[],decode=(a,v)=>codec(a,v);
 decode.batch=ops=>{counts.push(ops.length);return ops.map(o=>codec(o.action,o.input));};
 const rows=createMmsSessionStore({directory,protect:decode}).list();
 assert.deepEqual(counts,[32,1]);assert.equal(rows.length,33);
 assert.ok(rows.every(s=>s.userId==='6730324780572664537'));
});
test('keeping an MMS browser open does not retain the login lock after successful save',async t=>{
 const {EventEmitter}=require('node:events'),{store}=storeFixture(t);
 const browser=new EventEmitter();let connected=true,closed=0;
 Object.assign(browser,{isConnected:()=>connected,close:async()=>{closed++;connected=false;},
  newContext:async()=>({newPage:async()=>({goto:async()=>{}})})});
 let kept;const ready=new Promise(r=>kept=r);
 const pending=login({source,selector:{shId:'225'},mmsStore:store,keepOpen:true,launch:async()=>browser,
  smsLogin:async()=>{},collect:async()=>fixture(),log:message=>{if(message.includes('保持开启'))kept();}});
 await ready;
 assert.equal(closed,0);store.acquireLoginLock()();
 connected=false;browser.emit('disconnected');
 assert.equal((await pending).userId,fixture().userId);assert.equal(closed,1);
});
function smsPage(t,{sent=true,loginErrno=0,target='225',config=2}={}){
  const events=[];let submitted;
  const vm={xhId:target,mmsLoginConfig:config,mobileCountDown:0,clickGetVerifyCode(){events.push('send');this.mobileCountDown=sent?60:0;},async clickLoginByVerifyCode(){events.push('submit');submitted=this.mobileCode;}};
  const prior=global.document;global.document={querySelectorAll:()=>[{__vue__:vm}]};t.after(()=>{global.document=prior;});
  const page={url:()=> 'https://mms.xiehuiyi.com/#/login?xhId=225',waitForFunction:async(fn,arg)=>{
    if(arg?.mobile){events.push('watch');await new Promise(r=>setImmediate(r));if(!fn(arg))throw Error('timeout');}else assert.equal(fn(),true);
  },evaluate:async(fn,arg,options,isolated)=>{assert.equal(isolated,false);return fn(arg);},waitForResponse:async fn=>{
    const res={url:()=> 'https://qr.shanghuiyi.com/qr/loginByCode',request:()=>({method:()=> 'POST'}),ok:()=>true,status:()=>200,json:async()=>({errno:loginErrno,data:{token:'should-not-log'}})};assert.equal(fn(res),true);return res;
  }};
  return {page,events,vm,submitted:()=>submitted};
}
test('official MMS sends, confirms success, queries super once, submits and clears code without logging secrets',async t=>{
  const {page,events,vm,submitted}=smsPage(t);const logs=[];
  await loginWithSms(page,{shId:'225',mobile,superSession:{token:'super-token',zToken:'super-z'},log:s=>logs.push(s),fetcher:async(url,init)=>{
    events.push('query');assert.equal(vm.mobileCountDown,60);assert.equal(init.body,'mobile='+mobile);assert.equal(init.headers.Authorization,'Bearer super-token');return {ok:true,status:200,json:async()=>({errno:0,data:'0123'})};
  }});
  assert.deepEqual(events,['watch','send','query','submit']);assert.equal(submitted(),'0123');assert.equal(vm.mobileCode,'');assert.ok(!/0123|super-token|super-z/.test(logs.join('')));
});
test('unsent SMS never reads stale code or submits login',async t=>{
  const {page,events}=smsPage(t,{sent:false});await assert.rejects(loginWithSms(page,{shId:'225',mobile,log:()=>{},fetcher:()=>{throw Error('must not query');}}),/未确认/);assert.deepEqual(events,['watch','send']);
});
test('wrong association or disabled SMS fails before send',async t=>{
  const {page,events,vm}=smsPage(t,{target:'999'});
  await assert.rejects(loginWithSms(page,{shId:'225',mobile,log:()=>{}}),/不匹配/);assert.deepEqual(events,[]);
  vm.xhId='225';vm.mmsLoginConfig=4;await assert.rejects(loginWithSms(page,{shId:'225',mobile,log:()=>{}}),/未启用/);assert.deepEqual(events,[]);
});
test('component mount does not race asynchronous MMS login configuration loading',async t=>{
  const {page,vm,events}=smsPage(t,{config:0});const original=page.waitForFunction;let configReady=false;
  page.waitForFunction=async(fn,arg,options)=>{
    if(!arg?.mobile&&options?.timeout===30000){
      if(configReady){assert.equal(fn(),false);vm.mmsLoginConfig=2;}
      else configReady=true;
    }
    return original(fn,arg,options);
  };
  await loginWithSms(page,{shId:'225',mobile,log:()=>{},superSession:{token:'x',zToken:'y'},fetcher:async()=>({ok:true,status:200,json:async()=>({errno:0,data:'0123'})})});
  assert.deepEqual(events,['watch','send','submit']);
});
test('MMS rejected OTP stops immediately without resending, retrying or leaking server response',async t=>{
  const {page,events,vm}=smsPage(t,{loginErrno:123});let queries=0;
  await assert.rejects(loginWithSms(page,{shId:'225',mobile,log:()=>{},superSession:{token:'x',zToken:'y'},fetcher:async()=>{queries++;return {ok:true,status:200,json:async()=>({errno:0,data:'0123'})};}}),/登录提交未完成/);
  assert.equal(queries,1);assert.equal(vm.mobileCode,'');assert.equal(events.filter(x=>x==='send').length,1);
});
test('slider attempt is once and never substitutes for SMS-send confirmation',async t=>{
  const {page}=smsPage(t,{sent:false});let attempts=0;
  await assert.rejects(loginWithSms(page,{shId:'225',mobile,log:()=>{},autoSlider:true,sliderAttempt:async()=>{attempts++;return {status:'sms-sent'};},fetcher:()=>{throw Error('must not query');}}),/未确认/);assert.equal(attempts,1);
});
test('MMS read-only verification uses applicant token and fixed endpoint; mismatch/expiration have no retries',async()=>{
  let calls=0;const fetcher=async(url,init)=>{
    calls++;assert.equal(new URL(url).pathname,'/mms/my/userInfo');assert.equal(new URL(url).searchParams.get('userId'),'6730324780572664537');assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.equal(init.headers.Authorization,'Bearer mms-token');
    return {ok:true,status:200,json:async()=>({errno:0,data:{memberUser:{id:'6730324780572664537',shId:'225',username:'test'}}})};
  };
  assert.equal((await verifySession(fixture(),{fetcher})).verified,true);assert.equal(calls,1);
  await assert.rejects(verifySession(fixture(),{fetcher:async()=>({ok:true,status:200,json:async()=>({errno:0,data:{userId:'99'}})})}),/不一致/);
  let expired=0;await assert.rejects(verifySession(fixture(),{expire:()=>expired++,fetcher:async()=>({status:401})}),e=>e.exitCode===3);assert.equal(expired,1);
  await assert.rejects(verifySession(fixture(),{fetcher:async()=>({ok:true,status:200,json:async()=>({errno:0,data:{}})})}),/核验失败/);
  await assert.rejects(verifySession(fixture(),{fetcher:async()=>{throw Error('mms-token');}}),e=>!e.message.includes('mms-token'));
});
test('capture uses current MMS identity and minimal credential keys, excludes general storage',async t=>{
  const before={document:global.document,window:global.window,navigator:global.navigator};
  const current={shId:'225',userId:'6730324780572664537',memberId:'0',memberUser:'ignored',chamberInfo:{name:'test'},userInfo:{memberUser:{username:'test',mobile}}};
  global.document={querySelector:()=>({__vue__:{$store:{getters:{'identity/currentIdentity':current}}}}),scripts:[{src:'https://static.xiehuiyi.com/mms-vue/5.8.0.0909.1105/js/app.js'}]};
  global.window={Vue:{ls:{get:k=>({'authorization':'mms-token',z_token:'mms-z',password:'must-not-capture'})[k]}}};
  Object.defineProperty(global,'navigator',{value:{userAgent:'offline-test'},configurable:true});
  t.after(()=>{global.document=before.document;global.window=before.window;Object.defineProperty(global,'navigator',{value:before.navigator,configurable:true});});
  const page={url:()=> 'https://mms.xiehuiyi.com/#/dashboard/home',evaluate:async fn=>fn()};
  const captured=await capturePage(page);assert.equal(captured.userId,current.userId);assert.equal(captured.loginMobile,undefined);assert.equal(captured.password,undefined);assert.ok(!JSON.stringify(captured).includes(mobile));
  assert.equal(await capturePage({...page,url:()=> 'https://mms.xiehuiyi.com/#/login?xhId=225'}),null);
  assert.equal(await capturePage({...page,url:()=> 'https://www.shanghuiyi.com/console/'}),null);
});
test('save follows stable capture, target check, successful verification and post-verification capture',async()=>{
  const events=[];let saved;const args={browser:{isConnected:()=>true},page:{isClosed:()=>false},store:{save:s=>{events.push('save');saved=s;}},source,selector:{shId:'225'},sleep:async()=>{},log:()=>{},capture:async()=>fixture(),verify:async()=>{events.push('verify');return {verifiedAt:'checked'};}};
  await collectSession(args);assert.deepEqual(events,['verify','save']);assert.equal(saved.loginMobile,mobile);assert.equal(saved.verifiedAt,'checked');
  assert.equal(saved.userId,'6730324780572664537');assert.equal(saved.code,undefined);
  events.length=0;await assert.rejects(collectSession({...args,selector:{shId:'999'}}),/不匹配/);assert.deepEqual(events,[]);
  await assert.rejects(collectSession({...args,verify:async()=>{throw Error('verification failed');}}),/verification failed/);assert.deepEqual(events,[]);
  let captures=0;await assert.rejects(collectSession({...args,capture:async()=>fixture({memberId:++captures>3?'99':'0'})}),/发生变化/);assert.deepEqual(events,['verify']);
});
test('CLI separates admin selectors from applicant selectors and rejects typos before side effects',()=>{
  assert.equal(parseArgs(['login','--sh-id','225','--auto-slider','--keep-open']).o['keep-open'],true);
  assert.throws(()=>parseArgs(['verify','--admin-id','123']),/后台来源参数/);
  assert.throws(()=>parseArgs(['login','--sh-id','225','--sh-id','999']),/重复/);
  assert.throws(()=>parseArgs(['status','--auto-slider']),/仅用于/);
  assert.throws(()=>parseArgs(['login','--mobile','17000000001']),/无效/);
});
