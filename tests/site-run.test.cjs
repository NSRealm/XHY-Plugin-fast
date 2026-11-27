'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const runner=require('../packages/domain/site/run.cjs'),store=require('../packages/domain/site/run-storage.cjs');
const {digest}=require('../packages/domain/site/snapshot.cjs'),{hash}=require('../packages/core/values.cjs');
const {main}=require('../site-cli.cjs'),{resource}=require('../packages/core/runs/locks.cjs');
function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-run-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,checkedAt:'2026-10-25T00:00:00Z',target:{shId:'10',siteId:'20'},identity:{shId:'10',branchId:'0',adminId:'11'},site:{id:'20',shId:'10'},publicSettings:{global:null,head:null,foot:null,navigation:[]},modules:[{id:'30',parentId:'0',showType:19,online:true,settings:{customerContent:'old'}}],categories:[],slides:{scope:'association',rows:[],count:0,complete:true},content:[],coverage:{modules:true,categories:true,slides:true,content:'not-requested'}};
  s.snapshotDigest=digest(s);const base=structuredClone(s),calls=[];
  const input={schemaVersion:'site-plan/v1',target:s.target,identity:{branchId:'0',adminId:'11'},baseSnapshotDigest:s.snapshotDigest,modules:[{key:'hero',operation:'create',showType:19,settings:{customerContent:'<p>hi</p>'},online:false}]};
  const deps={resourceRoot:path.join(root,'locks'),load:()=>({...s.identity,token:'secret-token',zToken:'secret-z',version:'test'}),inspect:async()=>{s.snapshotDigest=digest(s);return structuredClone(s);},send:async req=>{
    calls.push(req.url);const p=req.init.headers['Content-Type']==='application/json'?JSON.parse(req.init.body):Object.fromEntries(new URLSearchParams(req.init.body));
    if(req.url.endsWith('/addModule'))s.modules.push({id:String(100+calls.length),parentId:String(p.parentId),showType:p.showType,settings:p.settings,online:true});
    else if(req.url.endsWith('/updateModule'))s.modules.find(m=>m.id===p.id).settings=p.settings;
    else if(req.url.endsWith('/updateModuleStatus')){const m=s.modules.find(m=>m.id===p.id);m.online=!m.online;}
    else if(req.url.endsWith('/deleteModule'))s.modules=s.modules.filter(m=>m.id!==p.id);
    else if(/\/update(Global|Head|Foot)Setting$/.test(req.url)){
      const section=req.url.endsWith('updateGlobalSetting')?'global':req.url.endsWith('updateHeadSetting')?'head':'foot';const {shId,siteId,...values}=p;
      s.publicSettings[section]={...s.publicSettings[section],...values,updateTime:'synthetic-after'};
    }
    else throw Error('unexpected write');
    return {errno:0};
  }};
  const directory=path.join(root,'run');const prepare=()=>runner.preview(input,base,directory,{baseDir:root});
  return {root,s,base,input,deps,calls,directory,prepare};
}

function assetSetup(t){
  const c=setup(t),bytes=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="#123456"/></svg>');
  fs.writeFileSync(path.join(c.root,'asset.svg'),bytes);
  c.input.assets=[{key:'hero',file:{path:'asset.svg',sha256:require('../packages/domain/site/files.cjs').sha256(bytes)}}];
  c.input.modules[0].settings.customerContent='<style>.hero{background:url("{{asset:hero}}")}</style><img src="{{asset:hero}}">';
  c.uploadCalls=[];let object;
  c.deps.call=async(_session,action,p)=>{assert.equal(action,'authorize');assert.equal(p.typeName,'ueditor');c.uploadCalls.push('authorize');return {key:'shy/10/ueditor/test.svg',credentials:{tmpSecretId:'temporary-id',tmpSecretKey:'temporary-secret',sessionToken:'temporary-token'}};};
  c.deps.put=async(_session,_auth,asset)=>{c.uploadCalls.push('put');object=fs.readFileSync(asset.file);};
  c.deps.objectFetcher=async()=>object?new Response(object):new Response('',{status:404});
  c.setObject=value=>{object=value;};c.bytes=bytes;return c;
}
function reuseSetup(t){
  const c=assetSetup(t);c.input.assets[0].reuseReceipt={key:'shy/10/ueditor/test.svg',url:'https://console.shanghuiyidisk.com/shy/10/ueditor/test.svg',configVersion:1,sha256:c.input.assets[0].file.sha256,bytes:c.bytes.length,mime:'image/svg+xml'};
  c.setObject(c.bytes);return c;
}
test('explicit receipt reuse is offline at prepare, verified by default apply and never uploads',async t=>{
  const c=reuseSetup(t);let reads=0;const fetcher=c.deps.objectFetcher;c.deps.objectFetcher=async(...a)=>{reads++;assert.equal(a[1].redirect,'error');assert.equal(a[1].headers.Cookie,undefined);return fetcher(...a);};
  c.prepare();assert.equal(reads,0);const frozen=store.openRun(c.directory).plan;assert.equal(frozen.compiled.scope.assetUploadsRequested,false);assert.equal(frozen.compiled.scope.assetReuseRequested,true);
  const dry=await main(['apply','--run-dir',c.directory],c.deps);assert.equal(dry.requests,0);assert.equal(dry.uploadRequests,0);assert.equal(dry.assets[0].reused,true);assert.equal(reads,1);assert.equal(c.calls.length,0);assert.equal(resource('10',c.deps.resourceRoot,'site-collection','20').pending(),null);
  const result=await runner.operate(c.directory,'apply',c.deps);assert.equal(result.status,'completed');assert.equal(result.requests,2);assert.equal(result.uploadRequests,0);assert.equal(c.uploadCalls.length,0);assert.ok(c.s.modules[1].settings.customerContent.includes(c.input.assets[0].reuseReceipt.url));
  await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,2);assert.equal(c.uploadCalls.length,0);
});
test('reuse validates receipt scope, URL, size, hash, type and version before creating a run',t=>{
  for(const change of [{key:'shy/99/ueditor/test.svg'},{url:'https://example.invalid/x'},{bytes:1},{sha256:'0'.repeat(64)},{mime:'image/png'},{configVersion:2},{credentials:'do-not-persist'}]){
    const c=reuseSetup(t);Object.assign(c.input.assets[0].reuseReceipt,change);assert.throws(c.prepare);assert.equal(fs.existsSync(c.directory),false);assert.equal(c.uploadCalls.length,0);
  }
});
test('unavailable or altered reused object blocks dependent writes without acquiring a write pending',async t=>{
  for(const response of [()=>new Response('',{status:404}),()=>new Response(Buffer.alloc(2)),()=>new Response(Buffer.alloc(2000))]){
    const c=reuseSetup(t);c.prepare();c.deps.objectFetcher=async()=>response();await assert.rejects(runner.operate(c.directory,'apply',c.deps));assert.equal(c.calls.length,0);assert.equal(c.uploadCalls.length,0);assert.equal(resource('10',c.deps.resourceRoot,'site-collection','20').pending(),null);
  }
});
test('reused resource is checked again after default verification and cannot bypass external changes',async t=>{
  const c=reuseSetup(t);c.prepare();await runner.operate(c.directory,'verify',c.deps);c.setObject(Buffer.alloc(c.bytes.length));await assert.rejects(runner.operate(c.directory,'apply',c.deps),{code:'READBACK_MISMATCH'});assert.equal(c.calls.length,0);
  c.setObject(c.bytes);c.s.modules[0].settings.customerContent='external';await assert.rejects(runner.operate(c.directory,'apply',c.deps),{code:'PRECONDITION_CHANGED'});assert.equal(c.uploadCalls.length,0);assert.equal(c.calls.length,0);
});
test('public image patch may reuse a verified receipt without authorization or PUT',async t=>{
  const c=reuseSetup(t);for(const s of [c.s,c.base]){s.publicSettings.head=JSON.parse(fs.readFileSync(path.join(__dirname,'../test-fixtures/site/public-settings.json'))).head;s.snapshotDigest=digest(s);}
  c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.modules=[];c.input.publicSettings={head:{bgImg:'{{asset:hero}}'}};c.prepare();
  assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'completed');assert.equal(c.s.publicSettings.head.bgImg,c.input.assets[0].reuseReceipt.url);assert.equal(c.calls.length,1);assert.equal(c.uploadCalls.length,0);
});
test('real COS SDK does not replay streaming PUT on 503 or connection reset',async t=>{
  const http=require('node:http'),COS=require('cos-nodejs-sdk-v5');
  for(const failure of ['503','reset'])await t.test(failure,async t=>{
    const c=assetSetup(t);let calls=0;
    const server=http.createServer((req,res)=>{calls++;req.resume();req.on('end',()=>{
      if(failure==='reset')req.socket.destroy();
      else {res.writeHead(503,{'Content-Type':'application/xml'});res.end('<Error><Code>InternalError</Code><Message>test only</Message></Error>');}
    });});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
    const port=server.address().port;
    class LocalCOS extends COS{constructor(options){super({...options,Domain:'127.0.0.1:'+port,Protocol:'http:',KeepAlive:false});}}
    await assert.rejects(require('../packages/domain/site/upload.cjs').put({shId:'10'},
      {key:'shy/10/ueditor/test.svg',credentials:{tmpSecretId:'synthetic',tmpSecretKey:'synthetic',sessionToken:'synthetic'}},
      {file:path.join(c.root,'asset.svg'),bytes:c.bytes.length,mime:'image/svg+xml'},{COSClass:LocalCOS}),{code:'UPLOAD_UNKNOWN'});
    assert.equal(calls,1);
  });
});
test('asset upload persists only safe receipt, rewrites CSS/HTML after byte verification and never repeats writes',async t=>{
  const c=assetSetup(t);c.prepare();assert.equal((await runner.operate(c.directory,'verify',c.deps)).status,'paused');assert.equal(c.uploadCalls.length,0);
  const r=await runner.operate(c.directory,'apply',c.deps);assert.equal(r.status,'completed');assert.equal(r.uploadRequests,2);assert.deepEqual(c.uploadCalls,['authorize','put']);
  assert.equal(r.assets[0].receipt.sha256,c.input.assets[0].file.sha256);assert.ok(!c.s.modules[1].settings.customerContent.includes('{{asset:'));assert.match(c.s.modules[1].settings.customerContent,/background:url\("https:\/\/console.shanghuiyidisk.com\/shy\/10\/ueditor\/test.svg"\)/);
  await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,2);assert.equal(c.uploadCalls.length,2);
  const log=fs.readFileSync(path.join(c.directory,'events.jsonl'),'utf8');for(const secret of ['temporary-id','temporary-secret','temporary-token','secret-token'])assert.ok(!log.includes(secret));
});
test('lost PUT response reconciles exact stored key then resumes without another authorization or upload',async t=>{
  const c=assetSetup(t);c.prepare();const put=c.deps.put;c.deps.put=async(...a)=>{await put(...a);throw Error('lost');};
  assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'unknown');assert.equal(c.calls.length,0);
  assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'paused');assert.equal(c.calls.length,0);
  assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'completed');assert.equal(c.uploadCalls.length,2);
});
test('lost authorization cannot be replayed and blocks competing site runs',async t=>{
  const c=assetSetup(t);c.prepare();c.deps.call=async()=>{c.uploadCalls.push('authorize');throw Error('lost');};
  assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'unknown');assert.equal((await runner.operate(c.directory,'resume',c.deps)).error,'UPLOAD_RECEIPT_MISSING');assert.deepEqual(c.uploadCalls,['authorize']);
  const other=path.join(c.root,'other');runner.preview(c.input,c.base,other,{baseDir:c.root});await assert.rejects(runner.operate(other,'apply',c.deps),{code:'RESOURCE_UNRESOLVED'});
  assert.ok(resource('10',c.deps.resourceRoot,'site-assets').pending());
  const otherSite=structuredClone(c.base);otherSite.target.siteId='21';otherSite.site.id='21';otherSite.snapshotDigest=digest(otherSite);
  const otherInput=structuredClone(c.input);otherInput.target.siteId='21';otherInput.baseSnapshotDigest=otherSite.snapshotDigest;
  const crossSite=path.join(c.root,'other-site-upload');runner.preview(otherInput,otherSite,crossSite,{baseDir:c.root});await assert.rejects(runner.operate(crossSite,'apply',c.deps),{code:'RESOURCE_UNRESOLVED'});assert.deepEqual(c.uploadCalls,['authorize']);
});
test('crash after durable authorization cannot reuse credentials or repeat PUT while object is absent',async t=>{
  const c=assetSetup(t);c.prepare();c.deps.afterUploadAuthorization=()=>{throw Error('crash');};
  assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'unknown');assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'unknown');assert.deepEqual(c.uploadCalls,['authorize']);assert.equal(c.calls.length,0);
  const state=store.openRun(c.directory).state;assert.equal(state.steps[0].phase,'authorized');assert.equal(state.steps[0].receipt.key,'shy/10/ueditor/test.svg');
});
test('hash mismatch prevents all dependent writes and preserves pending',async t=>{
  const c=assetSetup(t);c.prepare();c.deps.objectFetcher=async()=>new Response(Buffer.alloc(c.bytes.length));
  const r=await runner.operate(c.directory,'apply',c.deps);assert.equal(r.status,'conflict');assert.equal(r.error,'READBACK_MISMATCH');assert.equal(c.calls.length,0);assert.ok(resource('10',c.deps.resourceRoot,'site-collection','20').pending());
});
test('uploaded objects are reverified after interruption before module writes',async t=>{
  const c=assetSetup(t);c.prepare();c.deps.afterStep=()=>{throw Error('pause');};await assert.rejects(runner.operate(c.directory,'apply',c.deps));assert.equal(c.calls.length,0);
  c.setObject(Buffer.alloc(c.bytes.length));delete c.deps.afterStep;await assert.rejects(runner.operate(c.directory,'resume',c.deps),{code:'READBACK_MISMATCH'});assert.equal(c.calls.length,0);assert.equal(c.uploadCalls.length,2);
});
test('authorization rejection or foreign object key stops before PUT',async t=>{
  const c=assetSetup(t);c.prepare();c.deps.call=async()=>{throw Object.assign(Error('denied'),{code:'PERMISSION_DENIED'});};assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'rejected');assert.equal(c.uploadCalls.length,0);
  const d=assetSetup(t);d.prepare();const call=d.deps.call;d.deps.call=async(...args)=>({...await call(...args),key:'shy/999/ueditor/a.svg'});assert.equal((await runner.operate(d.directory,'apply',d.deps)).status,'unknown');assert.deepEqual(d.uploadCalls,['authorize']);assert.equal(d.calls.length,0);
});
test('public image patch depends on uploaded object and exact URL readback',async t=>{
  const c=assetSetup(t);for(const s of [c.s,c.base]){s.publicSettings.head=JSON.parse(fs.readFileSync(path.join(__dirname,'../test-fixtures/site/public-settings.json'))).head;s.snapshotDigest=digest(s);}
  c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.modules=[];c.input.publicSettings={head:{bgImg:'{{asset:hero}}'}};
  c.prepare();assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'completed');assert.equal(c.s.publicSettings.head.bgImg,'https://console.shanghuiyidisk.com/shy/10/ueditor/test.svg');assert.equal(c.calls.length,1);
});
test('v2 freezes a plan offline, creates marked rich text, reads back and toggles once',async t=>{
  const c=setup(t);c.prepare();assert.equal(c.calls.length,0);const r=await runner.operate(c.directory,'apply',c.deps);
  assert.equal(r.status,'completed');assert.equal(c.calls.length,2);assert.equal(c.s.modules[1].online,false);
  assert.match(c.s.modules[1].settings.customerContent,/<!--xhy-site:/);
  await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,2);
  const text=fs.readFileSync(path.join(c.directory,'events.jsonl'),'utf8');assert.ok(!text.includes('secret-token'));assert.ok(!text.includes('secret-z'));
  assert.equal(require('../packages/core/runs/capabilities.cjs').open(c.directory).plan.schemaVersion,2);
});
test('default apply and reconcile only read; status has no login',async t=>{
  const c=setup(t);c.prepare();assert.equal((await main(['apply','--run-dir',c.directory],c.deps)).status,'paused');
  assert.equal((await main(['reconcile','--run-dir',c.directory],c.deps)).status,'paused');assert.equal(c.calls.length,0);
  assert.equal((await main(['status','--run-dir',c.directory],{load:()=>{throw Error('no');}})).status,'paused');
});
test('lost create response reconciles by unique nonce and resumes without duplicate create',async t=>{
  const c=setup(t);c.prepare();let once=true;const deps={...c.deps,afterResponse:()=>{if(once){once=false;throw Error('lost');}}};
  assert.equal((await runner.operate(c.directory,'apply',deps)).status,'unknown');assert.equal(c.calls.length,1);
  assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'paused');assert.equal(c.calls.length,1);
  assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'completed');assert.equal(c.calls.length,2);
});
test('dispatching crash with unchanged server stays unknown and blocks a second run',async t=>{
  const c=setup(t);c.prepare();assert.equal((await runner.operate(c.directory,'apply',{...c.deps,beforeSend:()=>{throw Error('crash');}})).status,'unknown');
  const other=path.join(c.root,'other');runner.preview(c.input,c.base,other,{baseDir:c.root});
  await assert.rejects(runner.operate(other,'apply',c.deps),{code:'RESOURCE_UNRESOLVED'});
  assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'unknown');assert.equal(c.calls.length,0);
});
test('pending written before dispatch journal can be safely recovered before first send',async t=>{
  const c=setup(t);c.prepare();await assert.rejects(runner.operate(c.directory,'apply',{...c.deps,afterPending:()=>{throw Error('crash');}}));
  assert.equal(c.calls.length,0);assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'completed');assert.equal(c.calls.length,2);
});
test('ambiguous identical creates never select newest or delete candidates',async t=>{
  const c=setup(t);c.prepare();await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{c.s.modules.push({...structuredClone(c.s.modules[1]),id:'999'});throw Error('lost');}});
  const r=await runner.operate(c.directory,'reconcile',c.deps);assert.equal(r.status,'unknown');assert.equal(r.error,'AMBIGUOUS_CREATE');assert.equal(c.calls.length,1);assert.equal(c.s.modules.length,3);
});
test('lost status response reads desired state without toggling back',async t=>{
  const c=setup(t);c.input.modules=[{key:'old',operation:'status',id:'30',online:false}];c.prepare();
  await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{throw Error('lost');}});
  assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'completed');assert.equal(c.calls.length,1);assert.equal(c.s.modules[0].online,false);
});
test('container deletion runs child first and confirms actual parent',async t=>{
  const c=setup(t);for(const s of [c.s,c.base]){s.modules[0].parentId='40';s.modules.push({id:'40',parentId:'0',showType:0,settings:{},online:true});s.snapshotDigest=digest(s);}
  c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.modules=[{key:'parent',operation:'delete',id:'40'},{key:'child',operation:'delete',id:'30'}];c.prepare();
  const r=await runner.operate(c.directory,'apply',c.deps);assert.equal(r.status,'completed');assert.deepEqual(r.steps.map(s=>s.resultId),['30','40']);assert.equal(c.s.modules.length,0);
});
test('external edits before or after write stop dependent requests and preserve pending',async t=>{
  const c=setup(t);c.prepare();c.s.modules[0].settings.customerContent='external';
  await assert.rejects(runner.operate(c.directory,'apply',c.deps),{code:'PRECONDITION_CHANGED'});assert.equal(c.calls.length,0);
  const d=setup(t);d.prepare();const r=await runner.operate(d.directory,'apply',{...d.deps,afterResponse:()=>{d.s.modules[0].settings.customerContent='external';}});
  assert.equal(r.status,'conflict');assert.equal(d.calls.length,1);assert.ok(resource('10',d.deps.resourceRoot,'site-collection','20').pending());
});
test('permission rejection stops batch and cannot be resumed or upgraded',async t=>{
  const c=setup(t);c.prepare();let sends=0;const deps={...c.deps,send:async()=>{sends++;throw Object.assign(Error('denied'),{code:'PERMISSION_DENIED',definitiveRejection:true});}};
  assert.equal((await runner.operate(c.directory,'apply',deps)).status,'rejected');assert.equal((await runner.operate(c.directory,'resume',deps)).status,'rejected');assert.equal(sends,1);
});
test('wrong identity, modified source, version mismatch and damaged journal never send',async t=>{
  const c=setup(t);c.prepare();await assert.rejects(runner.operate(c.directory,'apply',{...c.deps,load:()=>({...c.deps.load(),adminId:'12'})}),{code:'SCOPE_MISMATCH'});
  const f=path.join(c.directory,'plan.json'),p=JSON.parse(fs.readFileSync(f));p.binding.nodeMajor='0';delete p.planHash;p.planHash=hash(p);fs.writeFileSync(f,JSON.stringify(p));
  // The journal remains bound to the original plan, so tampering fails even before version validation.
  assert.throws(()=>runner.status(c.directory),{code:'RUN_CORRUPT'});assert.equal(c.calls.length,0);
  const d=setup(t);d.prepare();fs.appendFileSync(path.join(d.directory,'events.jsonl'),'{');assert.throws(()=>store.openRun(d.directory),{code:'RUN_CORRUPT'});
  const e=setup(t);e.prepare();const {planHash,...body}=store.openRun(e.directory).plan;body.binding.nodeMajor='0';
  const changed=path.join(e.root,'wrong-version');store.createRun(changed,body);
  await assert.rejects(runner.operate(changed,'resume',e.deps),{code:'VERSION_MISMATCH'});assert.equal(e.calls.length,0);
});
test('frozen files detect tampering and original source changes do not change the prepared run',async t=>{
  const c=setup(t),bytes=Buffer.from('<p>file</p>');fs.writeFileSync(path.join(c.root,'hero.html'),bytes);
  c.input.modules[0].contentFile={path:'hero.html',sha256:require('../packages/domain/site/files.cjs').sha256(bytes)};delete c.input.modules[0].settings;c.prepare();
  fs.writeFileSync(path.join(c.root,'hero.html'),'different');assert.equal((await runner.operate(c.directory,'verify',c.deps)).status,'paused');
  fs.writeFileSync(path.join(c.directory,'sources','hero.html'),'tampered');await assert.rejects(runner.operate(c.directory,'apply',c.deps),{code:'SOURCE_CHANGED'});assert.equal(c.calls.length,0);
});
test('readback failure preserves accepted intent and pending until read-only reconciliation',async t=>{
  const c=setup(t);c.prepare();let reads=0;
  await assert.rejects(runner.operate(c.directory,'apply',{...c.deps,inspect:async()=>{if(++reads===3)throw Object.assign(Error('offline'),{code:'NETWORK_UNKNOWN'});return c.deps.inspect();}}));
  assert.equal(runner.status(c.directory).status,'unknown');assert.equal(store.openRun(c.directory).state.steps[0].status,'accepted');
  const run=store.openRun(c.directory);fs.writeFileSync(path.join(c.directory,'distribution.ref.json'),JSON.stringify({schemaVersion:1,runId:run.plan.runId,planHash:run.plan.planHash,contentHash:'a'.repeat(64)}));
  assert.equal(require('../packages/core/runs/version-index.cjs').inspectRun(c.directory).unresolved,true);
  assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'paused');assert.equal(c.calls.length,1);
});
test('unadapted creates, unresolved updates and unknown asset formats cannot create executable runs',t=>{
  const c=setup(t);c.input.modules=[{key:'box',operation:'create',showType:6}];assert.throws(c.prepare,{code:'PLAN_BLOCKED'});
  for(const s of [c.s,c.base]){s.modules[0].showType=6;s.snapshotDigest=digest(s);}c.input.baseSnapshotDigest=c.base.snapshotDigest;
  c.input.modules=[{key:'old',operation:'update',id:'30',settings:{title:'changed'}}];assert.throws(c.prepare,{code:'PLAN_BLOCKED'});assert.equal(fs.existsSync(c.directory),false);
  fs.writeFileSync(path.join(c.root,'asset.bin'),'asset');c.input.modules=[];c.input.assets=[{key:'photo',file:{path:'asset.bin',sha256:require('../packages/domain/site/files.cjs').sha256(Buffer.from('asset'))}}];
  assert.throws(c.prepare,{code:'UNSUPPORTED_ASSET'});assert.equal(fs.existsSync(c.directory),false);
});
test('write transport distinguishes explicit rejection from unparseable or lost responses',async()=>{
  const {send}=require('../packages/domain/site/write.cjs'),req={url:'https://example.invalid',init:{}};
  await assert.rejects(send(req,{}, {fetcher:async()=>({ok:true,status:200,text:async()=>'{"errno":403,"errmsg":"secret"}'})}),{code:'PERMISSION_DENIED',definitiveRejection:true});
  await assert.rejects(send(req,{}, {fetcher:async()=>({ok:false,status:502,text:async()=>'<html>bad</html>'})}),{code:'WRITE_UNKNOWN'});
  assert.equal((await send(req,{}, {fetcher:async()=>({ok:true,status:200,text:async()=>'{"errno":0}'})})).errno,0);
});
test('rich text update preserves every unmodified setting and status follows updated readback',async t=>{
  const c=setup(t);for(const s of [c.s,c.base]){s.modules[0].settings={customerContent:'old',moduleWidth:100,moduleHeight:0,linkUrl:'',other:{keep:true}};s.snapshotDigest=digest(s);}c.input.baseSnapshotDigest=c.base.snapshotDigest;
  c.input.modules=[{key:'rich',operation:'update',id:'30',settings:{customerContent:'new'},online:false}];c.prepare();
  const r=await runner.operate(c.directory,'apply',c.deps);assert.equal(r.status,'completed');assert.equal(c.calls.length,2);
  assert.deepEqual(c.s.modules[0].settings,{...c.base.modules[0].settings,customerContent:'new'});assert.equal(c.s.modules[0].online,false);
  const intent=store.openRun(c.directory).state.steps[0].intent;assert.equal(intent.params.parentId,'0');assert.equal(intent.params.showType,19);
  await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,2);
});
test('lost update response resolves by exact state without repeating the update',async t=>{
  const c=setup(t);c.input.modules=[{key:'rich',operation:'update',id:'30',settings:{customerContent:'new'}}];c.prepare();
  assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{throw Error('lost');}})).status,'unknown');
  assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'completed');assert.equal(c.calls.length,1);
});
test('unknown update with unchanged state stays blocked; normalized or lost fields conflict',async t=>{
  const c=setup(t);c.input.modules=[{key:'rich',operation:'update',id:'30',settings:{customerContent:'new'}}];c.prepare();
  await runner.operate(c.directory,'apply',{...c.deps,beforeSend:()=>{throw Error('crash');}});
  assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'unknown');assert.equal(c.calls.length,0);
  const d=setup(t);for(const s of [d.s,d.base]){s.modules[0].settings.moduleWidth=100;s.snapshotDigest=digest(s);}d.input.baseSnapshotDigest=d.base.snapshotDigest;
  d.input.modules=[{key:'rich',operation:'update',id:'30',settings:{customerContent:'new'}}];d.prepare();
  const r=await runner.operate(d.directory,'apply',{...d.deps,afterResponse:()=>{delete d.s.modules[0].settings.moduleWidth;}});
  assert.equal(r.status,'conflict');assert.ok(resource('10',d.deps.resourceRoot,'site-collection','20').pending());
  await runner.operate(d.directory,'resume',d.deps);assert.equal(d.calls.length,1);
});
test('unchanged rich text produces no writes and external settings drift blocks overwrite',async t=>{
  const c=setup(t);c.input.modules=[{key:'rich',operation:'update',id:'30',settings:{customerContent:'old'}}];c.prepare();
  assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'completed');assert.equal(c.calls.length,0);
  const d=setup(t);d.input.modules=[{key:'rich',operation:'update',id:'30',settings:{customerContent:'new'}}];d.prepare();d.s.modules[0].settings.moduleWidth=50;
  await assert.rejects(runner.operate(d.directory,'apply',d.deps),{code:'PRECONDITION_CHANGED'});assert.equal(d.calls.length,0);
});
function publicSetup(t){
  const c=setup(t),fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../test-fixtures/site/public-settings.json'),'utf8'));
  for(const s of [c.s,c.base]){Object.assign(s.publicSettings,structuredClone(fixture));s.snapshotDigest=digest(s);}
  c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.modules=[];return c;
}
function customFootSetup(t){
  const c=publicSetup(t),bytes=Buffer.from('<footer><style>.foot-test{color:#123456}</style><p class="foot-test">测试页尾</p></footer>');
  fs.writeFileSync(path.join(c.root,'footer.html'),bytes);c.input.assets=[{key:'footer',kind:'html',file:{path:'footer.html',sha256:require('../packages/domain/site/files.cjs').sha256(bytes)}}];
  c.input.publicSettings={foot:{botType:5,customerContent:'{{asset:footer}}'}};c.uploadCalls=[];c.bytes=bytes;let object;
  c.deps.call=async(_s,action,p)=>{assert.equal(action,'authorize');assert.equal(p.typeName,'fullInput');assert.match(p.fileName,/\.txt$/);c.uploadCalls.push('authorize');return {key:'shy/10/fullInput/test.txt',credentials:{tmpSecretId:'synthetic',tmpSecretKey:'synthetic',sessionToken:'synthetic'}};};
  c.deps.put=async(_s,_auth,asset)=>{assert.equal(asset.mime,'text/html; charset=utf-8');c.uploadCalls.push('put');object=fs.readFileSync(asset.file);};
  c.deps.objectFetcher=async()=>object?new Response(object):new Response('',{status:404});return c;
}
test('custom footer uploads UTF-8 fullInput before save, then restores ordinary footer without another upload',async t=>{
  const c=customFootSetup(t);c.prepare();assert.equal((await runner.operate(c.directory,'verify',c.deps)).requests,0);
  const r=await runner.operate(c.directory,'apply',c.deps);assert.equal(r.status,'completed');assert.equal(r.uploadRequests,2);assert.equal(c.calls.length,1);assert.equal(c.s.publicSettings.foot.botType,5);assert.equal(c.s.publicSettings.foot.customerContent,'https://console.shanghuiyidisk.com/shy/10/fullInput/test.txt');assert.deepEqual(c.s.modules,c.base.modules);
  await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);assert.equal(c.uploadCalls.length,2);
  c.s.snapshotDigest=digest(c.s);const dir=path.join(c.root,'restore'),p={...c.input,assets:[],baseSnapshotDigest:c.s.snapshotDigest,publicSettings:{foot:{botType:c.base.publicSettings.foot.botType,customerContent:''}}};runner.preview(p,c.s,dir,{baseDir:c.root});assert.equal((await runner.operate(dir,'apply',c.deps)).status,'completed');assert.equal(c.calls.length,2);assert.equal(c.s.publicSettings.foot.customerContent,'');assert.equal(c.uploadCalls.length,2);
});
test('custom footer lost save response reconciles without repeating HTML upload or footer save',async t=>{
  const c=customFootSetup(t);c.prepare();let count=0;const result=await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{if(++count===2)throw Error('lost');}});assert.equal(result.status,'unknown');assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'completed');assert.equal(c.calls.length,1);assert.equal(c.uploadCalls.length,2);
});
test('custom footer never saves when HTML upload is unknown or content hash mismatches',async t=>{
  for(const lost of [true,false]){
    const c=customFootSetup(t);c.prepare();if(lost)c.deps.put=async()=>{throw Error('offline');};else c.deps.objectFetcher=async()=>new Response('bad');
    const r=await runner.operate(c.directory,'apply',c.deps);assert.equal(r.status,lost?'unknown':'conflict');assert.equal(c.calls.length,0);assert.deepEqual(c.s.publicSettings.foot,c.base.publicSettings.foot);
  }
});
test('custom footer refuses raw HTML, arbitrary URLs and image bindings before creating a run',t=>{
  for(const value of ['<p>inline</p>','https://example.invalid/footer.txt','https://console.shanghuiyidisk.com/shy/10/fullInput/test.txt']){
    const c=customFootSetup(t);c.input.assets=[];c.input.publicSettings.foot.customerContent=value;assert.throws(c.prepare,{code:'PLAN_BLOCKED'});
  }
  const c=assetSetup(t);for(const s of [c.s,c.base]){Object.assign(s.publicSettings,JSON.parse(fs.readFileSync(path.join(__dirname,'../test-fixtures/site/public-settings.json'))));s.snapshotDigest=digest(s);}c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.modules=[];c.input.publicSettings={foot:{botType:5,customerContent:'{{asset:hero}}'}};assert.throws(c.prepare,{code:'PLAN_BLOCKED'});
});
test('HTML requires bounded UTF-8 bytes and resolved embedded resource URLs',t=>{
  for(const bytes of [Buffer.from([0xff]),Buffer.from('<img src="{{asset:photo}}">'),Buffer.alloc(0),Buffer.alloc(2*1024*1024+1,32)]){
    const c=customFootSetup(t);fs.writeFileSync(path.join(c.root,'footer.html'),bytes);c.input.assets[0].file.sha256=require('../packages/domain/site/files.cjs').sha256(bytes);assert.throws(c.prepare,{code:'INVALID_ASSET'});
  }
});
test('global and head save complete known fields, keep metadata and preserve other configuration',async t=>{
  const c=publicSetup(t);c.input.publicSettings={global:{flipSpeed:6},head:{navFontSize:18}};c.prepare();
  const r=await runner.operate(c.directory,'apply',c.deps);assert.equal(r.status,'completed');assert.equal(c.calls.length,2);
  const steps=store.openRun(c.directory).state.steps;assert.equal(steps[0].intent.params.moduleStyle,'{"verticalSpacing":24}');assert.equal(steps[1].intent.params.logo,'https://example.invalid/logo.png');
  for(const s of steps)for(const key of ['id','webType','updateTime','createTime','navBars'])assert.equal(Object.hasOwn(s.intent.params,key),false);
  assert.equal(c.s.publicSettings.global.allowCopy,true);assert.equal(c.s.publicSettings.head.navBars,'[]');assert.deepEqual(c.s.modules,c.base.modules);
  await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,2);
});
test('lost global save response reconciles exactly and never resends',async t=>{
  const c=publicSetup(t);c.input.publicSettings={global:{flipSpeed:6}};c.prepare();
  assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{throw Error('lost');}})).status,'unknown');
  assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'completed');assert.equal(c.calls.length,1);
});
test('unknown public save with old values stays pending and blocks another run',async t=>{
  const c=publicSetup(t);c.input.publicSettings={head:{headHeight:121}};c.prepare();
  await runner.operate(c.directory,'apply',{...c.deps,beforeSend:()=>{throw Error('crash');}});
  assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'unknown');assert.equal(c.calls.length,0);
  const next=path.join(c.root,'other');runner.preview(c.input,c.base,next);await assert.rejects(runner.operate(next,'apply',c.deps),{code:'RESOURCE_UNRESOLVED'});
});
test('unwritten public fields or unrelated metadata changes are conflicts, only updateTime is ignored',async t=>{
  for(const mutate of [s=>{s.publicSettings.global.allowCopy=false;},s=>{s.publicSettings.global.id=999;},s=>{s.publicSettings.head.navBars='changed';}]){
    const c=publicSetup(t);c.input.publicSettings={global:{flipSpeed:6}};c.prepare();
    const r=await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>mutate(c.s)});assert.equal(r.status,'conflict');assert.ok(resource('10',c.deps.resourceRoot,'site-collection','20').pending());assert.equal(c.calls.length,1);
  }
});
test('public metadata timestamp changes do not cause false conflicts but real edits stop before send',async t=>{
  const c=publicSetup(t);c.input.publicSettings={global:{flipSpeed:6}};c.prepare();c.s.publicSettings.global.updateTime='another-clock';
  assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'completed');
  const d=publicSetup(t);d.input.publicSettings={head:{headHeight:121}};d.prepare();d.s.publicSettings.head.logo='different';await assert.rejects(runner.operate(d.directory,'apply',d.deps),{code:'PRECONDITION_CHANGED'});assert.equal(d.calls.length,0);
});
test('saving original public values uses a new checked plan and restores business config',async t=>{
  const c=publicSetup(t);c.input.publicSettings={global:{flipSpeed:6},head:{navFontSize:18}};c.prepare();await runner.operate(c.directory,'apply',c.deps);
  c.s.snapshotDigest=digest(c.s);const restore={...c.input,baseSnapshotDigest:c.s.snapshotDigest,publicSettings:{global:{flipSpeed:5},head:{navFontSize:16}}},dir=path.join(c.root,'restore');runner.preview(restore,c.s,dir);
  assert.equal((await runner.operate(dir,'apply',c.deps)).status,'completed');assert.deepEqual(runner.world(c.s),runner.world(c.base));assert.notEqual(c.s.publicSettings.global.updateTime,c.base.publicSettings.global.updateTime);
});

test('footer saves complete known JSON fields, previews without writes and restores using a fresh plan',async t=>{
  const c=publicSetup(t);c.input.publicSettings={foot:{bgColor:'#234567'}};c.prepare();
  assert.equal((await runner.operate(c.directory,'verify',c.deps)).requests,0);assert.equal(c.calls.length,0);
  assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'completed');
  const intent=store.openRun(c.directory).state.steps[0].intent;
  assert.equal(intent.params.recordNo,'test-record');assert.equal(intent.params.showTechnicalSupport,'1');assert.equal(intent.params.showSuggest,false);
  assert.equal(intent.params.qrCode,'https://example.invalid/qr.png');assert.equal(intent.params.customerContent,'');
  for(const k of ['id','webType','createTime','updateTime'])assert.equal(Object.hasOwn(intent.params,k),false);
  assert.deepEqual(c.s.modules,c.base.modules);assert.deepEqual(c.s.publicSettings.head,c.base.publicSettings.head);
  await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);
  c.s.snapshotDigest=digest(c.s);const restore={...c.input,baseSnapshotDigest:c.s.snapshotDigest,publicSettings:{foot:{bgColor:c.base.publicSettings.foot.bgColor}}},dir=path.join(c.root,'restore');runner.preview(restore,c.s,dir);
  assert.equal((await runner.operate(dir,'apply',c.deps)).status,'completed');assert.deepEqual(runner.world(c.s),runner.world(c.base));assert.equal(c.calls.length,2);
});

test('footer lost response reconciles without replay, but unchanged server remains unknown',async t=>{
  const c=publicSetup(t);c.input.publicSettings={foot:{bgColor:'#234567'}};c.prepare();
  assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{throw Error('lost');}})).status,'unknown');
  assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'completed');await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);
  const d=publicSetup(t);d.input.publicSettings=c.input.publicSettings;d.prepare();
  await runner.operate(d.directory,'apply',{...d.deps,beforeSend:()=>{throw Error('crash');}});
  assert.equal((await runner.operate(d.directory,'resume',d.deps)).status,'unknown');assert.equal(d.calls.length,0);assert.ok(resource('10',d.deps.resourceRoot,'site-collection','20').pending());
});

test('footer non-target fields, identity metadata and other site changes remain conflicts',async t=>{
  for(const mutate of [s=>{s.publicSettings.foot.recordNo='changed';},s=>{s.publicSettings.foot.id=999;},s=>{s.publicSettings.foot.createTime='different';},s=>{s.publicSettings.head.logo='different';},s=>{delete s.publicSettings.foot.qrCode;}]){
    const c=publicSetup(t);c.input.publicSettings={foot:{bgColor:'#234567'}};c.prepare();
    assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>mutate(c.s)})).status,'conflict');assert.ok(resource('10',c.deps.resourceRoot,'site-collection','20').pending());
    await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);
  }
});

test('footer prewrite drift stops writes; timestamp-only drift is retained but does not block',async t=>{
  const c=publicSetup(t);c.input.publicSettings={foot:{bgColor:'#234567'}};c.prepare();c.s.publicSettings.foot.mobile='changed';
  await assert.rejects(runner.operate(c.directory,'apply',c.deps),{code:'PRECONDITION_CHANGED'});assert.equal(c.calls.length,0);
  const d=publicSetup(t);d.input.publicSettings=c.input.publicSettings;d.prepare();d.s.publicSettings.foot.updateTime='different-clock';
  assert.equal((await runner.operate(d.directory,'apply',d.deps)).status,'completed');assert.equal(store.openRun(d.directory).plan.snapshot.publicSettings.foot.updateTime,'synthetic-before');
});

function nativeSetup(t,type){
  const c=setup(t);
  for(const s of [c.s,c.base]){
    Object.assign(s.modules[0],{showType:type,parentId:'40',settings:{title:'old',categorySn:'9007199254740993',moduleHeight:300,moduleWidth:'50%',slidesPerView:'3',listNum:'3',optional:null,extra:{keep:true}}});
    s.modules.push({id:'40',parentId:'0',showType:0,settings:{title:'container'},online:true});s.categories=[{id:'60',shId:'10',categorySn:'9007199254740993'}];s.snapshotDigest=digest(s);
  }
  c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.modules=[{key:'native',operation:'update',id:'30',settings:{title:'new'}}];return c;
}

test('three native list types update full settings under their actual parent, then restore by fresh plan',async t=>{
  for(const type of [3,4,5]){
    const c=nativeSetup(t,type);c.input.modules[0].online=false;c.prepare();assert.equal((await runner.operate(c.directory,'verify',c.deps)).requests,0);
    assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'completed');assert.equal(c.calls.length,2);const p=store.openRun(c.directory).state.steps[0].intent.params;
    assert.equal(p.showType,type);assert.equal(p.parentId,'40');assert.deepEqual(p.settings,{...c.base.modules[0].settings,title:'new'});assert.equal(c.s.modules[0].online,false);
    await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,2);
    c.s.snapshotDigest=digest(c.s);const restore={...c.input,baseSnapshotDigest:c.s.snapshotDigest,modules:[{key:'native',operation:'update',id:'30',settings:{title:'old'},online:true}]},dir=path.join(c.root,'restore');runner.preview(restore,c.s,dir);
    assert.equal((await runner.operate(dir,'apply',c.deps)).status,'completed');assert.deepEqual(runner.world(c.s),runner.world(c.base));assert.equal(c.calls.length,4);
  }
});

test('native lost responses reconcile once; unchanged server remains unknown for each type',async t=>{
  for(const type of [3,4,5]){
    const c=nativeSetup(t,type);c.prepare();assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{throw Error('lost');}})).status,'unknown');
    assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'completed');await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);
    const d=nativeSetup(t,type);d.prepare();await runner.operate(d.directory,'apply',{...d.deps,beforeSend:()=>{throw Error('crash');}});assert.equal((await runner.operate(d.directory,'resume',d.deps)).status,'unknown');assert.equal(d.calls.length,0);assert.ok(resource('10',d.deps.resourceRoot,'site-collection','20').pending());
  }
});

test('native settings normalization, loss and unrelated module edits conflict without resend',async t=>{
  for(const [type,mutate]of [[3,s=>{s.modules[0].settings.moduleWidth=50;}],[4,s=>{delete s.modules[0].settings.optional;}],[5,s=>{s.modules[1].settings.title='external';}]]){
    const c=nativeSetup(t,type);c.prepare();assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>mutate(c.s)})).status,'conflict');
    await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);assert.ok(resource('10',c.deps.resourceRoot,'site-collection','20').pending());
  }
});

test('native stale type, parent and category changes stop before send; container needs explicit title',async t=>{
  for(const mutate of [s=>{s.modules[0].showType=4;},s=>{s.modules[0].parentId='0';},s=>{s.modules[0].settings.categorySn='100';}]){
    const c=nativeSetup(t,3);c.prepare();mutate(c.s);await assert.rejects(runner.operate(c.directory,'apply',c.deps),{code:'PRECONDITION_CHANGED'});assert.equal(c.calls.length,0);
  }
  const c=nativeSetup(t,3);c.input.modules=[{key:'new',operation:'create',showType:0,settings:{moduleWidth:'100%'}}];assert.throws(()=>c.prepare(),{code:'INVALID_INPUT'});assert.equal(c.calls.length,0);
});

function nativeCreateSetup(t,type){
  const c=nativeSetup(t,type);c.input.modules=[{key:'box',operation:'retain',id:'40'},{key:'fresh',operation:'create',parentKey:'box',showType:type,settings:structuredClone(c.base.modules[0].settings),online:false}];return c;
}
test('native create correlates under existing parent, preserves server defaults, finalizes title and cleans up',async t=>{
  for(const type of [3,4,5]){
    const c=nativeCreateSetup(t,type);c.prepare();await runner.operate(c.directory,'verify',c.deps);assert.equal(c.calls.length,0);
    const deps={...c.deps,afterResponse:()=>{if(c.calls.at(-1).endsWith('/addModule'))c.s.modules.at(-1).settings.serverDefault={extra:null};}};
    const result=await runner.operate(c.directory,'apply',deps);assert.equal(result.status,'completed');assert.equal(c.calls.length,3);
    const created=c.s.modules.find(m=>m.id===result.steps[0].resultId);assert.equal(created.showType,type);assert.equal(created.parentId,'40');assert.equal(created.settings.title,'old');assert.equal(created.online,false);assert.deepEqual(created.settings.serverDefault,{extra:null});
    const state=store.openRun(c.directory).state;assert.match(state.steps[0].intent.params.settings.title,/\[xhy-site:/);assert.equal(state.steps[1].intent.params.settings.title,'old');
    assert.deepEqual(c.s.modules.filter(m=>m.id!==created.id),c.base.modules);await runner.operate(c.directory,'resume',deps);assert.equal(c.calls.length,3);
    c.s.snapshotDigest=digest(c.s);const cleanup={...c.input,baseSnapshotDigest:c.s.snapshotDigest,modules:[{key:'remove',operation:'delete',id:created.id}]},dir=path.join(c.root,'cleanup');runner.preview(cleanup,c.s,dir);assert.equal((await runner.operate(dir,'apply',c.deps)).status,'completed');assert.deepEqual(runner.world(c.s),runner.world(c.base));
  }
});
test('native create lost response binds unique marker once and resumes finalization without duplicate create',async t=>{
  for(const type of [3,4,5]){
    const c=nativeCreateSetup(t,type);c.prepare();assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{throw Error('lost create');}})).status,'unknown');
    assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'paused');assert.equal(c.calls.length,1);
    assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'completed');assert.equal(c.calls.filter(x=>x.endsWith('/addModule')).length,1);assert.equal(c.s.modules.at(-1).settings.title,'old');assert.equal(c.calls.length,3);
  }
});
test('lost native title finalization reconciles as update and never repeats create or finalization',async t=>{
  const c=nativeCreateSetup(t,4);c.prepare();const deps={...c.deps,afterResponse:()=>{if(c.calls.length===2)throw Error('lost finalize');}};
  assert.equal((await runner.operate(c.directory,'apply',deps)).status,'unknown');assert.equal(c.s.modules.at(-1).settings.title,'old');
  assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'paused');assert.equal(c.calls.length,2);
  assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'completed');assert.equal(c.calls.length,3);
});
test('stripped or duplicate native markers stay unresolved even when one unmarked object looks identical',async t=>{
  for(const mutate of [s=>{s.modules.at(-1).settings.title='old';},s=>{s.modules.push({...structuredClone(s.modules.at(-1)),id:'999'});}]){
    const c=nativeCreateSetup(t,3);c.prepare();assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>mutate(c.s)})).status,'unknown');
    await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);assert.ok(resource('10',c.deps.resourceRoot,'site-collection','20').pending());
    const other=path.join(c.root,'another');runner.preview(c.input,c.base,other);await assert.rejects(runner.operate(other,'apply',c.deps),{code:'RESOURCE_UNRESOLVED'});
  }
  const c=nativeCreateSetup(t,5);c.prepare();await runner.operate(c.directory,'apply',{...c.deps,beforeSend:()=>{throw Error('crash');}});assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'unknown');assert.equal(c.calls.length,0);
});
test('native create wrong type, parent, settings or unrelated world changes stop before finalizing',async t=>{
  for(const mutate of [s=>{s.modules.at(-1).showType=4;},s=>{s.modules.at(-1).parentId='0';},s=>{s.modules.at(-1).settings.moduleWidth=50;},s=>{s.modules[0].settings.title='external';}]){
    const c=nativeCreateSetup(t,3);c.prepare();assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>mutate(c.s)})).status,'conflict');
    await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);assert.ok(resource('10',c.deps.resourceRoot,'site-collection','20').pending());
  }
});
test('interruption after native identification preserves marker and stale edits block finalization',async t=>{
  for(const external of [false,true]){
    const c=nativeCreateSetup(t,5);c.prepare();await assert.rejects(runner.operate(c.directory,'apply',{...c.deps,afterStep:()=>{throw Error('interrupt');}}));
    assert.match(c.s.modules.at(-1).settings.title,/\[xhy-site:/);assert.equal(c.calls.length,1);
    if(external){c.s.modules.at(-1).settings.title='someone edited';await assert.rejects(runner.operate(c.directory,'resume',c.deps),{code:'PRECONDITION_CHANGED'});assert.equal(c.calls.length,1);}
    else {assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'completed');assert.equal(c.calls.length,3);}
  }
});

function rankedDeleteSetup(t){
  const c=setup(t);
  for(const s of [c.s,c.base]){
    s.modules[0].sortOrder=1;s.modules.push({id:'31',parentId:'0',showType:0,sortOrder:2,settings:{title:'box'},online:true},{id:'32',parentId:'0',showType:19,sortOrder:3,settings:{customerContent:'other'},online:true},{id:'33',parentId:'31',showType:19,sortOrder:1,settings:{customerContent:'child'},online:true});s.snapshotDigest=digest(s);
  }
  c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.modules=[{key:'delete',operation:'delete',id:'30'}];
  const send=c.deps.send;c.deps.send=async req=>{const r=await send(req);c.s.modules.filter(m=>m.parentId==='0').sort((a,b)=>a.sortOrder-b.sortOrder).forEach((m,i)=>{m.sortOrder=i+1;});return r;};return c;
}
test('root deletion accepts only exact contiguous rank compaction and records the changed ranks',async t=>{
  const c=rankedDeleteSetup(t);c.prepare();assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'completed');
  const row=store.openRun(c.directory).state.steps[0];assert.deepEqual(row.normalization,{kind:'root-delete-contiguous-rank-compaction',changes:[{id:'31',before:2,after:1},{id:'32',before:3,after:2}]});assert.equal(c.s.modules.find(m=>m.id==='33').sortOrder,1);
  assert.equal(resource('10',c.deps.resourceRoot,'site-collection','20').pending(),null);await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);
});
test('lost deletion response reconciles verified rank compaction without repeating deletion',async t=>{
  const c=rankedDeleteSetup(t);c.prepare();assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{throw Error('lost');}})).status,'unknown');
  assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'completed');await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);assert.equal(store.openRun(c.directory).state.steps[0].normalization.changes.length,2);
});
test('rank compaction does not excuse non-target edits, missing objects, arbitrary reorder or unverified rank encoding',t=>{
  const c=rankedDeleteSetup(t),before=runner.world(c.base),params={...c.base.target,id:'30'};
  const good=structuredClone(before);good.modules=good.modules.filter(m=>m.id!=='30');good.modules.filter(m=>m.parentId==='0').forEach(m=>{m.sortOrder--;});
  for(const mutate of [s=>{s.modules.find(m=>m.id==='31').settings.title='external';},s=>{s.modules.find(m=>m.id==='33').sortOrder=0;},s=>{s.modules=s.modules.filter(m=>m.id!=='32');},s=>{s.modules.find(m=>m.id==='31').sortOrder=2;s.modules.find(m=>m.id==='32').sortOrder=1;},s=>{s.publicSettings.navigation=[{categorySn:'99'}];}]){
    const current=structuredClone(good);mutate(current);assert.equal(runner.reconcileIntent({operation:'delete',before,params},current).status,'conflict');
  }
  for(const ranks of [[1,3,4],['1','2','3'],[0,2,3],[1,2,2],[1,null,3]]){
    const original=structuredClone(before);original.modules.filter(m=>m.parentId==='0').forEach((m,i)=>{m.sortOrder=ranks[i];});assert.equal(runner.reconcileIntent({operation:'delete',before:original,params},good).status,'conflict');
  }
  const childBefore=structuredClone(before);childBefore.modules.find(m=>m.id==='30').parentId='31';childBefore.modules.find(m=>m.id==='33').sortOrder=2;const childCurrent=structuredClone(childBefore);childCurrent.modules=childCurrent.modules.filter(m=>m.id!=='30');childCurrent.modules.find(m=>m.id==='33').sortOrder=1;
  assert.equal(runner.reconcileIntent({operation:'delete',before:childBefore,params},childCurrent).status,'conflict');
});

function containerSetup(t){
  const c=setup(t);for(const s of [c.s,c.base]){s.categories=[{id:'60',shId:'10',categorySn:'100'}];s.snapshotDigest=digest(s);}c.input.baseSnapshotDigest=c.base.snapshotDigest;
  c.input.modules=[{key:'child',operation:'create',showType:3,parentKey:'box',settings:{title:'child',categorySn:'100'},online:false},{key:'box',operation:'create',showType:0,settings:{title:'box',widthType:2,moduleWidth:'100%',moduleBgColor:'#123456'},online:false}];return c;
}
test('container create finalizes and hides parent before child, updates without losing child then deletes child first',async t=>{
  const c=containerSetup(t);c.prepare();const send=c.deps.send,observed=[];c.deps.send=async req=>{if(req.url.endsWith('/addModule')){const p=JSON.parse(req.init.body);if(p.parentId!=='0'){const parent=c.s.modules.find(m=>m.id===p.parentId);observed.push({type:parent.showType,title:parent.settings.title,online:parent.online});}}return send(req);};
  assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'completed');assert.deepEqual(observed,[{type:0,title:'box',online:false}]);assert.equal(c.calls.length,6);
  const state=store.openRun(c.directory).state,parentId=state.steps.find(s=>s.stepId==='module:box').resultId,childId=state.steps.find(s=>s.stepId==='module:child').resultId;
  assert.equal(c.s.modules.find(m=>m.id===childId).parentId,parentId);await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,6);
  c.s.snapshotDigest=digest(c.s);const update={...c.input,baseSnapshotDigest:c.s.snapshotDigest,modules:[{key:'box',operation:'update',id:parentId,settings:{moduleBgColor:'#234567'}}]},updateDir=path.join(c.root,'update');runner.preview(update,c.s,updateDir);assert.equal((await runner.operate(updateDir,'apply',c.deps)).status,'completed');assert.equal(c.s.modules.find(m=>m.id===parentId).settings.moduleWidth,'100%');assert.equal(c.s.modules.find(m=>m.id===childId).settings.title,'child');
  c.s.snapshotDigest=digest(c.s);const cleanup={...c.input,baseSnapshotDigest:c.s.snapshotDigest,modules:[{key:'box',operation:'delete',id:parentId},{key:'child',operation:'delete',id:childId}]},dir=path.join(c.root,'cleanup');runner.preview(cleanup,c.s,dir);assert.deepEqual(store.openRun(dir).plan.steps.map(s=>s.request.params.id),[childId,parentId]);assert.equal((await runner.operate(dir,'apply',c.deps)).status,'completed');assert.deepEqual(runner.world(c.s),runner.world(c.base));
});
test('container create, finalization or status lost responses never start child before parent recovery',async t=>{
  for(const lostAt of [1,2,3]){
    const c=containerSetup(t);c.prepare();assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{if(c.calls.length===lostAt)throw Error('lost');}})).status,'unknown');assert.equal(c.s.modules.length,2);
    assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,'paused');assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'completed');assert.equal(c.s.modules.length,3);assert.equal(c.calls.length,6);
  }
});
test('ambiguous or externally modified new container blocks child creation',async t=>{
  const c=containerSetup(t);c.prepare();assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{c.s.modules.push({...structuredClone(c.s.modules.at(-1)),id:'999'});}})).status,'unknown');await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);assert.equal(c.s.modules.filter(m=>m.showType===3).length,0);
  const d=containerSetup(t);d.prepare();await assert.rejects(runner.operate(d.directory,'apply',{...d.deps,afterStep:spec=>{if(spec.operation==='finalize-create')throw Error('interrupt');}}));d.s.modules.at(-1).settings.title='external';await assert.rejects(runner.operate(d.directory,'resume',d.deps),{code:'PRECONDITION_CHANGED'});assert.equal(d.calls.length,2);assert.equal(d.s.modules.filter(m=>m.showType===3).length,0);
});
test('container update loss reconciles exactly while child edits remain conflict',async t=>{
  for(const editChild of [false,true]){
    const c=setup(t);for(const s of [c.s,c.base]){s.modules[0].showType=0;s.modules[0].settings={title:'box',widthType:2,moduleWidth:'100%',moduleBgColor:'#123456'};s.modules.push({id:'31',parentId:'30',showType:19,online:false,settings:{customerContent:'child'}});s.snapshotDigest=digest(s);}c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.modules=[{key:'box',operation:'update',id:'30',settings:{moduleBgColor:'#234567'}}];c.prepare();
    assert.equal((await runner.operate(c.directory,'apply',{...c.deps,afterResponse:()=>{if(editChild)c.s.modules[1].settings.customerContent='external';throw Error('lost');}})).status,'unknown');assert.equal((await runner.operate(c.directory,'reconcile',c.deps)).status,editChild?'conflict':'completed');await runner.operate(c.directory,'resume',c.deps);assert.equal(c.calls.length,1);
  }
});

function initializationSetup(t){
  const c=setup(t);c.input.modules=[];c.input.initializePublicSettings=['global','head','foot'];const send=c.deps.send;
  c.deps.send=async req=>{const result=await send(req);for(const [index,section] of ['global','head','foot'].entries()){const row=c.s.publicSettings[section];if(row&&!row.id){Object.assign(row,{id:1000+index,shId:10,siteId:20,webType:0,createTime:'2026-10-28 12:00:00'});if(section==='head'&&row.navSingleWidth==='')delete row.navSingleWidth;}}return result;};return c;
}
test('explicit initialization stays read-only by default, verifies server metadata and does not repeat writes',async t=>{
  const c=initializationSetup(t);c.prepare();const preview=await main(['apply','--run-dir',c.directory],c.deps);assert.equal(preview.requests,0);assert.equal(c.calls.length,0);
  assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'completed');assert.equal(c.calls.length,3);assert.equal(c.s.publicSettings.global.flipSpeed,2);assert.equal(Object.hasOwn(c.s.publicSettings.head,'navSingleWidth'),false);
  assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'completed');assert.equal(c.calls.length,3);
  c.s.snapshotDigest=digest(c.s);const restoration=require('../packages/domain/site/restore.cjs').preview(c.directory,c.s);assert.equal(restoration.ready,false);assert.ok(restoration.blockers.some(b=>b.code==='RESTORE_PUBLIC_STRUCTURE_UNSUPPORTED'));
});
test('initialization lost response reconciles without another create and rejects drift in unrelated data',async t=>{
  const c=initializationSetup(t);c.prepare();let once=false;const lost={...c.deps,afterResponse:()=>{if(!once){once=true;throw Error('lost');}}};assert.equal((await runner.operate(c.directory,'apply',lost)).status,'unknown');
  await runner.operate(c.directory,'reconcile',c.deps);assert.equal((await runner.operate(c.directory,'resume',c.deps)).status,'completed');assert.equal(c.calls.length,3);
  for(const mutate of [s=>{s.publicSettings.global.themeWidth=999;},s=>{s.publicSettings.global.extra='unexpected';},s=>{s.publicSettings.global.shId=99;},s=>{s.site.title='outside change';}]){
    const d=initializationSetup(t),send=d.deps.send;d.deps.send=async req=>{const r=await send(req);mutate(d.s);return r;};d.prepare();assert.equal((await runner.operate(d.directory,'apply',d.deps)).status,'conflict');assert.equal(d.calls.length,1);
  }
});
test('initialization cannot overwrite a configuration created after preview',async t=>{
  const c=initializationSetup(t);c.prepare();c.s.publicSettings.head={id:555};await assert.rejects(runner.operate(c.directory,'apply',c.deps),{code:'PRECONDITION_CHANGED'});assert.equal(c.calls.length,0);
});
test('missing head width uses empty encoding; clearing a persisted width cannot claim restoration',async t=>{
  for(const missing of [true,false]){
    const c=publicSetup(t);if(missing)for(const s of [c.s,c.base]){delete s.publicSettings.head.navSingleWidth;s.snapshotDigest=digest(s);}c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.publicSettings={head:missing?{headHeight:201}:{navSingleWidth:''}};
    if(!missing){assert.throws(c.prepare,{code:'PLAN_BLOCKED'});assert.equal(c.calls.length,0);continue;}
    const send=c.deps.send;c.deps.send=async req=>{const r=await send(req);if(c.s.publicSettings.head.navSingleWidth==='')delete c.s.publicSettings.head.navSingleWidth;return r;};c.prepare();assert.equal((await runner.operate(c.directory,'apply',c.deps)).status,'completed');assert.equal(Object.hasOwn(c.s.publicSettings.head,'navSingleWidth'),false);
  }
});
