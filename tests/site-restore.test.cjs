'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const runner=require('../packages/domain/site/run.cjs'),restore=require('../packages/domain/site/restore.cjs'),store=require('../packages/domain/site/run-storage.cjs'),{report}=require('../packages/domain/site/report.cjs');
const {digest}=require('../packages/domain/site/snapshot.cjs'),{hash}=require('../packages/core/values.cjs'),{sha256}=require('../packages/domain/site/files.cjs'),{main,parse}=require('../site-cli.cjs');
function setup(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-restore-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,checkedAt:new Date().toISOString(),target:{shId:'10',siteId:'20'},identity:{shId:'10',branchId:'0',adminId:'11'},site:{id:'20',shId:'10'},publicSettings:{global:null,head:null,foot:null,navigation:[]},modules:[{id:'30',parentId:'0',showType:19,online:true,settings:{customerContent:'before',unmanaged:'keep'}}],categories:[],slides:{rows:[],complete:true},content:[],coverage:{modules:true,categories:true,slides:true,content:'not-requested'}};
 const snap=()=>{s.snapshotDigest=digest(s);return structuredClone(s);},base=snap(),calls=[],source=path.join(root,'source'),dest=path.join(root,'restore');
 const input={schemaVersion:'site-plan/v1',target:s.target,identity:{branchId:'0',adminId:'11'},baseSnapshotDigest:base.snapshotDigest,modules:[{key:'hero',id:'30',operation:'update',settings:{customerContent:'written'},online:false}]};
 const deps={resourceRoot:path.join(root,'locks'),load:()=>({...s.identity,token:'synthetic',zToken:'synthetic'}),inspect:async()=>snap(),send:async req=>{calls.push(req.url);const p=req.init.headers['Content-Type']==='application/json'?JSON.parse(req.init.body):Object.fromEntries(new URLSearchParams(req.init.body));if(req.url.endsWith('/updateModule'))s.modules.find(m=>m.id===p.id).settings=p.settings;else if(req.url.endsWith('/updateModuleStatus')){const m=s.modules.find(m=>m.id===p.id);m.online=!m.online;}else if(req.url.endsWith('/addModule'))s.modules.push({id:'31',parentId:String(p.parentId),showType:p.showType,settings:p.settings,online:true});else if(req.url.endsWith('/deleteModule'))s.modules=s.modules.filter(m=>m.id!==p.id);else if(req.url.endsWith('/updateHeadSetting')){const {shId,siteId,...v}=p;s.publicSettings.head={...s.publicSettings.head,...v};}else throw Error('unexpected');return {errno:0};}};
 const apply=async()=>{runner.preview(input,base,source);assert.equal((await runner.operate(source,'apply',deps)).status,'completed');};return {root,s,snap,base,calls,source,dest,input,deps,apply};
}
test('restore three-way merge preserves unrelated external fields, freezes a new run and is repeatable without writes',async t=>{
 const c=setup(t);await c.apply();const journal=fs.readFileSync(path.join(c.source,'events.jsonl'));c.s.modules[0].settings.unmanaged='external';
 const p=restore.preview(c.source,c.snap());assert.equal(p.ready,true);assert.deepEqual(p.restorePlan.modules[0].settings,{customerContent:'before'});assert.equal(p.restorePlan.modules[0].online,true);assert.equal(c.calls.length,2);
 restore.prepare(c.source,c.snap(),c.dest);assert.equal((await main(['apply','--run-dir',c.dest],c.deps)).requests,0);assert.equal(c.calls.length,2);
 assert.equal((await runner.operate(c.dest,'apply',c.deps)).status,'completed');assert.equal(c.s.modules[0].settings.customerContent,'before');assert.equal(c.s.modules[0].settings.unmanaged,'external');assert.equal(c.s.modules[0].online,true);const count=c.calls.length;
 await runner.operate(c.dest,'resume',c.deps);assert.equal(c.calls.length,count);assert.deepEqual(fs.readFileSync(path.join(c.source,'events.jsonl')),journal);
 const repeated=restore.preview(c.source,c.snap());assert.equal(repeated.compiled.steps.length,0);assert.ok(repeated.decisions.every(d=>d.decision==='skip'));
});
test('restore conflicts never overwrite externally edited managed fields',async t=>{const c=setup(t);await c.apply();c.s.modules[0].settings.customerContent='external';const p=restore.preview(c.source,c.snap());assert.equal(p.ready,false);assert.ok(p.blockers.some(b=>b.code==='RESTORE_FIELD_CONFLICT'));assert.throws(()=>restore.prepare(c.source,c.snap(),c.dest),{code:'RESTORE_BLOCKED'});assert.equal(fs.existsSync(c.dest),false);assert.equal(c.calls.length,2);});
test('new external changes after restore prepare block every write',async t=>{const c=setup(t);await c.apply();restore.prepare(c.source,c.snap(),c.dest);c.s.modules[0].settings.unmanaged='later';await assert.rejects(runner.operate(c.dest,'apply',c.deps),{code:'PRECONDITION_CHANGED'});assert.equal(c.calls.length,2);});
test('lost restore response reconciles without sending the update twice or reversing status twice',async t=>{const c=setup(t);await c.apply();restore.prepare(c.source,c.snap(),c.dest);c.deps.afterResponse=()=>{throw Error('lost response');};assert.equal((await runner.operate(c.dest,'apply',c.deps)).status,'unknown');delete c.deps.afterResponse;assert.equal((await runner.operate(c.dest,'reconcile',c.deps)).status,'paused');assert.equal((await runner.operate(c.dest,'resume',c.deps)).status,'completed');assert.equal(c.calls.length,4);await runner.operate(c.dest,'resume',c.deps);assert.equal(c.calls.length,4);assert.equal(c.s.modules[0].online,true);});
test('unknown, corrupt and wrong-scope sources cannot create a restore task',async t=>{
 const c=setup(t);runner.preview(c.input,c.base,c.source);c.deps.beforeSend=()=>{throw Error('unknown');};await runner.operate(c.source,'apply',c.deps);assert.throws(()=>restore.preview(c.source,c.snap()),{code:'RESTORE_SOURCE_UNRESOLVED'});
 const d=setup(t);await d.apply();const wrong=d.snap();wrong.identity.adminId='12';wrong.snapshotDigest=digest(wrong);assert.throws(()=>restore.preview(d.source,wrong),{code:'SCOPE_MISMATCH'});fs.appendFileSync(path.join(d.source,'events.jsonl'),'partial');assert.throws(()=>restore.preview(d.source,d.snap()),{code:'RUN_CORRUPT'});
});
test('missing objects, added-field deletion and source creates/deletes have explicit unsupported results',async t=>{
 for(const mode of ['missing','new-field','create','delete']){const c=setup(t);if(mode==='new-field')c.input.modules[0].settings.extra='new';if(mode==='create')c.input.modules=[{key:'new',operation:'create',showType:19,settings:{customerContent:'new'}}];if(mode==='delete')c.input.modules=[{key:'remove',operation:'delete',id:'30'}];await c.apply();if(mode==='missing')c.s.modules=[];const p=restore.preview(c.source,c.snap());assert.equal(p.ready,false,mode);assert.ok(p.blockers.length);assert.equal(p.coverage.resourceDeletion,false);}
});
test('public field recovery preserves unrelated current fields',async t=>{
 const c=setup(t),head=JSON.parse(fs.readFileSync(path.join(__dirname,'../test-fixtures/site/public-settings.json'))).head;for(const s of [c.s,c.base]){s.publicSettings.head=structuredClone(head);s.snapshotDigest=digest(s);}c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.modules=[];c.input.publicSettings={head:{bgColor:'#abcdef'}};await c.apply();c.s.publicSettings.head.logo='https://example.test/external.png';const p=restore.preview(c.source,c.snap());assert.equal(p.ready,true);assert.deepEqual(p.restorePlan.publicSettings.head,{bgColor:head.bgColor});restore.prepare(c.source,c.snap(),c.dest);await runner.operate(c.dest,'apply',c.deps);assert.equal(c.s.publicSettings.head.bgColor,head.bgColor);assert.equal(c.s.publicSettings.head.logo,'https://example.test/external.png');
});
test('final report without page and visual evidence cannot claim final acceptance',async t=>{const c=setup(t);await c.apply();const r=report(c.source,c.snap());assert.equal(r.status,'partial');assert.equal(r.configuration.status,'verified');assert.equal(r.metrics.configurationWriteIntents,2);assert.ok(r.reasons.includes('PAGE_EVIDENCE_MISSING'));assert.equal(r.scope.historicalIterationsAutomaticallyCompared,false);c.s.modules[0].settings.customerContent='drift';assert.equal(report(c.source,c.snap()).configuration.status,'not-verified');});
test('navigation restoration uses tree comparison, keeps metadata and refuses external reorder',async t=>{
 const c=setup(t),nav=require('../packages/domain/site/navigation.cjs'),nodes=[{categorySn:'1',categoryName:'One',children:[]},{categorySn:'2',categoryName:'Two',children:[]},{categorySn:'3',categoryName:'Three',children:[]}];
 for(const s of [c.s,c.base]){s.publicSettings.navigation=structuredClone(nodes);s.publicSettings.head={...JSON.parse(fs.readFileSync(path.join(__dirname,'../test-fixtures/site/public-settings.json'))).head,navBars:JSON.stringify(nav.tree(nodes))};s.snapshotDigest=digest(s);}
 c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.modules=[];c.input.publicSettings={navigation:nav.tree([...nodes].reverse())};const original=c.deps.send;c.deps.send=async req=>{if(!req.url.endsWith('/saveNavBars'))return original(req);c.calls.push(req.url);const p=Object.fromEntries(new URLSearchParams(req.init.body)),tree=nav.tree(JSON.parse(p.navBars));c.s.publicSettings.navigation=tree.map(n=>({...nodes.find(v=>v.categorySn===n.categorySn),children:n.children}));c.s.publicSettings.head.navBars=JSON.stringify(tree);return {errno:0};};
 await c.apply();assert.equal(restore.preview(c.source,c.snap()).ready,true);restore.prepare(c.source,c.snap(),c.dest);await runner.operate(c.dest,'apply',c.deps);assert.deepEqual(c.s.publicSettings.navigation,nodes);assert.equal(c.calls.length,2);
 c.s.publicSettings.navigation=[nodes[1],nodes[0],nodes[2]];c.s.publicSettings.head.navBars=JSON.stringify(nav.tree(c.s.publicSettings.navigation));assert.ok(restore.preview(c.source,c.snap()).blockers.some(b=>b.code==='RESTORE_FIELD_CONFLICT'));
});
test('final report binds current iteration, screenshot bytes and explicit visual review; rejects stale and contradictory evidence',async t=>{
 const c=setup(t);await c.apply();const s=c.snap(),image=Buffer.from('synthetic screenshot bytes');fs.writeFileSync(path.join(c.root,'frame.png'),image);
 const body={sourceSha256:sha256(Buffer.from('synthetic source')),schemaVersion:'site-page-audit/v2',status:'observed',checkedAt:new Date(Date.now()+1000).toISOString(),finishedAt:new Date(Date.now()+2000).toISOString(),target:s.target,identity:{branchId:'0',adminId:'11'},snapshotDigest:s.snapshotDigest,pages:[{status:'observed',findings:[],screenshot:{file:'frame.png',sha256:sha256(image)}}]},audit={...body,reportHash:hash(body)};
 const put=(name,v)=>{fs.writeFileSync(path.join(c.root,name),JSON.stringify(v));return {path:name,sha256:sha256(fs.readFileSync(path.join(c.root,name)))};};
 const review={schemaVersion:'site-visual-review/v1',decision:'pass',auditReportHashes:[audit.reportHash],reviewedAt:new Date(Date.now()+3000).toISOString(),notes:'Synthetic test review'};
 let input={audits:[put('audit.json',audit)],visualReview:put('visual.json',review)};const r=report(c.source,s,input,{baseDir:c.root});assert.equal(r.status,'completed');assert.equal(r.pageEvidence[0].screenshotsVerified,1);
 const stale={...body,checkedAt:'2000-01-01T00:00:00Z'};assert.throws(()=>report(c.source,s,{audits:[put('stale.json',{...stale,reportHash:hash(stale)})]},{baseDir:c.root}),{code:'EVIDENCE_STALE'});
 const wrong={...body,snapshotDigest:'0'.repeat(64)};assert.throws(()=>report(c.source,s,{audits:[put('wrong.json',{...wrong,reportHash:hash(wrong)})]},{baseDir:c.root}),{code:'EVIDENCE_SCOPE_MISMATCH'});
 const finding={...body,pages:[{...body.pages[0],findings:[{code:'NARROW_LAYOUT_SCALED'}]}]},f={...finding,reportHash:hash(finding)};input={audits:[put('findings.json',f)],visualReview:put('visual2.json',{...review,auditReportHashes:[f.reportHash]})};assert.equal(report(c.source,s,input,{baseDir:c.root}).status,'partial');
 fs.writeFileSync(path.join(c.root,'frame.png'),'changed');assert.throws(()=>report(c.source,s,input,{baseDir:c.root}));
});
test('restore/report CLI validates required paths, refuses submit and keeps existing outputs',async t=>{
 for(const args of [['restore-plan'],['restore-prepare','--run-dir','x','--snapshot','y'],['report','--run-dir','x'],['restore-plan','--run-dir','x','--snapshot','y','--out','z','--submit']])assert.throws(()=>parse(args));
 const c=setup(t);await c.apply();const snap=path.join(c.root,'snapshot.json'),out=path.join(c.root,'preview.json');fs.writeFileSync(snap,JSON.stringify(c.snap()));const result=await main(['restore-plan','--run-dir',c.source,'--snapshot',snap,'--out',out],{load:()=>{throw Error('no auth');}});assert.equal(result.ready,true);await assert.rejects(main(['restore-plan','--run-dir',c.source,'--snapshot',snap,'--out',out]));assert.equal(c.calls.length,2);
});

function mixedSetup(t){
 const c=setup(t),nav=require('../packages/domain/site/navigation.cjs');
 const publicSettings=JSON.parse(fs.readFileSync(path.join(__dirname,'../test-fixtures/site/public-settings.json')));
 const nodes=[{categorySn:'1',categoryName:'One',children:[]},{categorySn:'2',categoryName:'Two',children:[]}];
 for(const s of [c.s,c.base]){s.publicSettings={...structuredClone(publicSettings),navigation:structuredClone(nodes)};s.publicSettings.head.navBars=JSON.stringify(nav.tree(nodes));s.snapshotDigest=digest(s);}
 const bytes=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');fs.writeFileSync(path.join(c.root,'image.svg'),bytes);
 c.input.baseSnapshotDigest=c.base.snapshotDigest;c.input.assets=[{key:'image',file:{path:'image.svg',sha256:sha256(bytes)}}];
 c.input.modules[0].settings.customerContent='<img src="{{asset:image}}">';
 c.input.publicSettings={global:{globalBgImg:'{{asset:image}}'},head:{bgImg:'{{asset:image}}'},foot:{qrCode:'{{asset:image}}'},navigation:nav.tree([...nodes].reverse())};
 c.uploads=[];let object;const send=c.deps.send;
 c.deps.call=async(_session,action)=>{assert.equal(action,'authorize');c.uploads.push('authorize');return {key:'shy/10/ueditor/mixed.svg',credentials:{tmpSecretId:'synthetic',tmpSecretKey:'synthetic',sessionToken:'synthetic'}};};
 c.deps.put=async()=>{c.uploads.push('put');object=bytes;};c.deps.objectFetcher=async()=>object?new Response(object):new Response('',{status:404});
 c.deps.send=async req=>{
  const p=req.init.headers['Content-Type']==='application/json'?JSON.parse(req.init.body):Object.fromEntries(new URLSearchParams(req.init.body));
  if(req.url.endsWith('/saveNavBars')){c.calls.push(req.url);const tree=nav.tree(JSON.parse(p.navBars));c.s.publicSettings.navigation=tree.map(n=>({...nodes.find(x=>x.categorySn===n.categorySn),children:n.children}));c.s.publicSettings.head.navBars=JSON.stringify(tree);return {errno:0};}
  if(/\/update(Global|Head|Foot)Setting$/.test(req.url)){c.calls.push(req.url);const section=req.url.includes('Global')?'global':req.url.includes('Head')?'head':'foot';const {shId,siteId,...v}=p;c.s.publicSettings[section]={...c.s.publicSettings[section],...v};return {errno:0};}
  return send(req);
 };
 c.prepare=()=>runner.preview(c.input,c.base,c.source,{baseDir:c.root});return c;
}

test('mixed image/public/navigation/module recovery survives every lost write response and preserves unrelated fields',async t=>{
 for(const lostAt of [1,2,3,4,5,6])await t.test('restore response '+lostAt,async t=>{
  const c=mixedSetup(t);c.prepare();assert.equal((await runner.operate(c.source,'apply',c.deps)).status,'completed');assert.equal(c.calls.length,6);assert.deepEqual(c.uploads,['authorize','put']);
  c.s.publicSettings.head.logo='https://example.invalid/external.png';c.s.modules[0].settings.unmanaged='external';
  const original=fs.readFileSync(path.join(c.source,'events.jsonl'));const p=restore.preview(c.source,c.snap());assert.equal(p.ready,true);assert.equal(p.retainedResources.length,1);assert.equal(p.compiled.steps.length,6);
  restore.prepare(c.source,c.snap(),c.dest);let seen=0;c.deps.afterResponse=()=>{if(++seen===lostAt)throw Error('synthetic lost response');};
  assert.equal((await runner.operate(c.dest,'apply',c.deps)).status,'unknown');assert.throws(()=>restore.preview(c.dest,c.snap()),{code:'RESTORE_SOURCE_UNRESOLVED'});
  delete c.deps.afterResponse;await runner.operate(c.dest,'reconcile',c.deps);assert.equal((await runner.operate(c.dest,'resume',c.deps)).status,'completed');
  await runner.operate(c.dest,'resume',c.deps);assert.equal(c.calls.length,12);assert.deepEqual(c.uploads,['authorize','put']);
  const expected=runner.world(c.base);expected.publicSettings.head.logo='https://example.invalid/external.png';expected.modules[0].settings.unmanaged='external';assert.deepEqual(runner.world(c.snap()),expected);
  assert.deepEqual(fs.readFileSync(path.join(c.source,'events.jsonl')),original);assert.equal(restore.preview(c.source,c.snap()).compiled.steps.length,0);
  assert.equal(require('../packages/core/runs/locks.cjs').resource('10',c.deps.resourceRoot,'site-collection').pending(),null);
 });
});

test('mixed upload response loss and partial configuration pause resume without another upload; chain retains resource provenance',async t=>{
 const c=mixedSetup(t),iterations=require('../packages/domain/site/iterations.cjs');c.prepare();const put=c.deps.put;c.deps.put=async()=>{await put();throw Error('lost PUT');};
 assert.equal((await runner.operate(c.source,'apply',c.deps)).status,'unknown');assert.equal(c.calls.length,0);await runner.operate(c.source,'reconcile',c.deps);
 c.deps.afterStep=()=>{if(c.calls.length===3)throw Error('pause mid configuration');};await assert.rejects(runner.operate(c.source,'resume',c.deps));assert.equal(c.calls.length,3);
 delete c.deps.afterStep;assert.equal((await runner.operate(c.source,'resume',c.deps)).status,'completed');assert.equal(c.calls.length,6);assert.deepEqual(c.uploads,['authorize','put']);
 const dir=path.join(c.root,'chain');iterations.init({target:c.base.target,identity:c.input.identity},dir);iterations.add(dir,c.source);
 restore.prepare(c.source,c.snap(),c.dest);await runner.operate(c.dest,'apply',c.deps);const chain=iterations.add(dir,c.dest);
 const result=report(c.dest,c.snap(),{iterations:{directory:'chain',headHash:chain.headHash}},{baseDir:c.root});assert.equal(result.configuration.status,'verified');assert.equal(result.aggregateMetrics.configurationWriteIntents,12);assert.equal(result.aggregateMetrics.uploadRequests,2);assert.equal(result.assets.length,0);assert.equal(result.aggregateAssets.length,1);assert.equal(result.aggregateAssets[0].retained,true);assert.equal(result.aggregateAssets[0].receipt.url,'https://console.shanghuiyidisk.com/shy/10/ueditor/mixed.svg');
});

test('one mixed public conflict blocks all recovery writes, and custom footer remains explicitly unsupported',async t=>{
 const c=mixedSetup(t);c.prepare();await runner.operate(c.source,'apply',c.deps);c.s.publicSettings.head.bgImg='https://example.invalid/third.png';const p=restore.preview(c.source,c.snap());assert.equal(p.ready,false);assert.ok(p.blockers.some(b=>b.code==='RESTORE_FIELD_CONFLICT'));assert.throws(()=>restore.prepare(c.source,c.snap(),c.dest),{code:'RESTORE_BLOCKED'});assert.equal(c.calls.length,6);
 const d=mixedSetup(t);for(const s of [d.s,d.base]){s.publicSettings.foot.botType=5;s.publicSettings.foot.customerContent='https://console.shanghuiyidisk.com/shy/10/fullInput/original.txt';s.snapshotDigest=digest(s);}d.input.baseSnapshotDigest=d.base.snapshotDigest;d.input.assets=[];d.input.modules=[];d.input.publicSettings={foot:{botType:3,customerContent:''}};d.prepare();await runner.operate(d.source,'apply',d.deps);const blocked=restore.preview(d.source,d.snap());assert.equal(blocked.ready,false);assert.ok(blocked.blockers.some(b=>b.code==='PUBLIC_SAVE_SEMANTICS_UNRESOLVED'));assert.equal(d.calls.length,1);
});

test('explicit visual exclusions bind exact findings, preserve raw evidence and never waive other failures',async t=>{
 const c=setup(t);await c.apply();const s=c.snap(),image=Buffer.from('synthetic screenshot');fs.writeFileSync(path.join(c.root,'frame.png'),image);
 const put=(name,v)=>{fs.writeFileSync(path.join(c.root,name),JSON.stringify(v));return {path:name,sha256:sha256(fs.readFileSync(path.join(c.root,name)))};};
 const body={sourceSha256:sha256(Buffer.from('synthetic')),schemaVersion:'site-page-audit/v2',status:'observed',checkedAt:new Date(Date.now()+1000).toISOString(),finishedAt:new Date(Date.now()+2000).toISOString(),target:s.target,identity:c.input.identity,snapshotDigest:s.snapshotDigest,pages:[{status:'observed',findings:[{code:'HORIZONTAL_OVERFLOW'},{code:'NARROW_LAYOUT_SCALED'}],screenshot:{file:'frame.png',sha256:sha256(image)}}]};
 const make=(b=body)=>{const a={...b,reportHash:hash(b)},review={schemaVersion:'site-visual-review/v2',decision:'pass-with-exclusions',auditReportHashes:[a.reportHash],reviewedAt:new Date(Date.now()+3000).toISOString(),notes:'Synthetic scoped review',authorization:put('authorization.json',{source:'user',instruction:'Synthetic test: exclude these three layout issues only',recordedAt:new Date().toISOString()}),exclusions:b.pages[0].findings.filter(f=>['HORIZONTAL_OVERFLOW','NARROW_LAYOUT_SCALED'].includes(f.code)).map(f=>({auditReportHash:a.reportHash,pageIndex:0,findingHash:hash(f),reason:'Explicit synthetic instruction'})),manualExclusions:[{code:'INNER_NAV_WRAPPED',reason:'Explicit synthetic instruction'}]};return {a,review};};
 const evaluate=({a,review})=>report(c.source,s,{audits:[put('audit.json',a)],visualReview:put('visual.json',review)},{baseDir:c.root});
 const data=make(),result=evaluate(data);assert.equal(result.status,'completed-with-exclusions');assert.equal(result.schemaVersion,'site-final-report/v3');assert.equal(result.acceptance.fullVisualPass,false);assert.equal(result.acceptance.excluded.length,2);assert.equal(result.pageEvidence[0].findings.length,2);
 for(const change of [v=>v.review.exclusions[0].pageIndex=1,v=>v.review.exclusions[0].findingHash='0'.repeat(64),v=>v.review.exclusions.push(v.review.exclusions[0]),v=>v.review.manualExclusions[0].code='BROKEN_IMAGE']){const v=structuredClone(data);change(v);assert.throws(()=>evaluate(v),{code:'EVIDENCE_INVALID'});}
 const missing=structuredClone(data);missing.review.exclusions.pop();assert.equal(evaluate(missing).status,'partial');
 for(const mutate of [b=>b.pages[0].findings.push({code:'IMAGE_NOT_LOADED'}),b=>b.pages[0].failedCount=1,b=>b.status='partial',b=>delete b.pages[0].screenshot]){const b=structuredClone(body);mutate(b);assert.equal(evaluate(make(b)).status,'partial');}
 const denied=structuredClone(body);denied.pages[0].findings.push({code:'IMAGE_NOT_LOADED'});const attempt=make(denied);attempt.review.exclusions.push({auditReportHash:attempt.a.reportHash,pageIndex:0,findingHash:hash({code:'IMAGE_NOT_LOADED'}),reason:'Must not waive'});assert.throws(()=>evaluate(attempt),{code:'EVIDENCE_INVALID'});
 c.s.modules[0].settings.customerContent='external';const changed=c.snap();const a={...body,snapshotDigest:changed.snapshotDigest};const v=make(a);const mismatch=report(c.source,changed,{audits:[put('drift.json',v.a)],visualReview:put('drift-review.json',v.review)},{baseDir:c.root});assert.equal(mismatch.status,'partial');assert.ok(mismatch.reasons.includes('FINAL_CONFIGURATION_NOT_VERIFIED'));
 fs.writeFileSync(path.join(c.root,'frame.png'),'tampered');assert.throws(()=>evaluate(data));
});
