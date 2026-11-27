'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const runner=require('../packages/domain/site/run.cjs'),storage=require('../packages/domain/site/run-storage.cjs'),chain=require('../packages/domain/site/iterations.cjs'),restore=require('../packages/domain/site/restore.cjs');
const {digest}=require('../packages/domain/site/snapshot.cjs'),{hash}=require('../packages/domain/site/common.cjs'),{sha256}=require('../packages/domain/site/files.cjs'),{report}=require('../packages/domain/site/report.cjs');
const review=require('../packages/domain/site/review-prepare.cjs'),{resource}=require('../packages/core/runs/locks.cjs');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-flow-fix-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,checkedAt:new Date().toISOString(),target:{shId:'10',siteId:'20'},identity:{shId:'10',branchId:'0',adminId:'11'},site:{id:'20',shId:'10'},publicSettings:{global:null,head:null,foot:null,navigation:[]},modules:[{id:'30',parentId:'0',showType:19,online:true,settings:{customerContent:'before'}},{id:'31',parentId:'0',showType:19,online:true,settings:{customerContent:'unrelated'}}],categories:[],slides:{rows:[],complete:true},content:[],coverage:{modules:true,categories:true,slides:true,content:'not-requested'}};
 const snap=()=>{s.snapshotDigest=digest(s);return structuredClone(s);},scope={target:s.target,identity:{branchId:'0',adminId:'11'}},calls=[];let serial=0;
 const deps={resourceRoot:path.join(root,'locks'),load:()=>({...s.identity,token:'synthetic',zToken:'synthetic'}),inspect:async()=>snap(),send:async req=>{calls.push(req.url);const p=JSON.parse(req.init.body);s.modules.find(m=>m.id===p.id).settings=p.settings;return {errno:0};}};
 function prepare(value='after',extra={}){const dir=path.join(root,'run-'+(++serial)),snapshot=snap();runner.preview({schemaVersion:'site-plan/v1',...scope,baseSnapshotDigest:snapshot.snapshotDigest,modules:[{key:'hero',id:'30',operation:'update',settings:{customerContent:value}}],...extra},snapshot,dir);return dir;}
 async function run(value='after',extra={}){const dir=prepare(value,extra);assert.equal((await runner.operate(dir,'apply',deps)).status,'completed');return dir;}
 function put(name,data){fs.writeFileSync(path.join(root,name),typeof data==='string'?data:JSON.stringify(data));return {path:name,sha256:sha256(fs.readFileSync(path.join(root,name)))};}
 function audit(snapshot,rows=[{kind:'home',width:1440}],name='audit.json'){
  const shot=put('synthetic.png','synthetic bytes, evidence constraint test only');
  const body={schemaVersion:'site-page-audit/v2',status:'observed',target:s.target,identity:scope.identity,snapshotDigest:snapshot.snapshotDigest,checkedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),sourceSha256:'a'.repeat(64),scope:{screenshot:'initial-viewport'},pages:rows.map(p=>({status:'observed',screenshot:{file:shot.path,sha256:shot.sha256},findings:[],...p}))};return put(name,{...body,reportHash:hash(body)});
 }
 function visual(a,extra={}){const data=JSON.parse(fs.readFileSync(path.join(root,a.path)));return put('visual.json',{schemaVersion:'site-visual-review/v1',decision:'pass',notes:'Synthetic evidence review, not a visual production test',reviewedAt:new Date().toISOString(),auditReportHashes:[data.reportHash],...extra});}
 return {root,s,snap,scope,deps,calls,prepare,run,put,audit,visual};
}
test('R3 declared page and viewport matrix blocks completion until all cells have screenshots',async t=>{
 const c=fixture(t),dir=await c.run('after',{verification:{pages:['home','category','article'],widths:[390,1440]}}),s=c.snap();
 let a=c.audit(s),r=report(dir,s,{audits:[a],visualReview:c.visual(a)},{baseDir:c.root});assert.equal(r.status,'partial');assert.equal(r.coverage.missing.length,5);
 a=c.audit(s,['home','category','article'].flatMap(kind=>[390,1440].map(width=>({kind,width}))));r=report(dir,s,{audits:[a],visualReview:c.visual(a)},{baseDir:c.root});assert.equal(r.status,'completed');assert.equal(r.coverage.required.length,6);
});
test('R3 motion coverage binds kind, key, selector, state, width and requested frame times',()=>{
 const {coverage}=require('../packages/domain/site/coverage.cjs'),requirements={widths:[1440],pages:[],motion:[{moduleKey:'hero',kind:'svg-native',selector:'#hero',states:['default'],timesMs:[0,500]}]},probe={status:'observed',key:'hero',selector:'#hero',mode:'smil',state:'default',frames:[{requestedMs:0,screenshot:{}},{requestedMs:500,screenshot:{}}]},row={status:'observed',width:1440,svg:probe};
 assert.equal(coverage(requirements,[{pages:[row]}]).status,'covered');for(const patch of [{mode:'inline-static'},{key:'other'},{selector:'#other'},{state:'reduced-motion'},{frames:[{requestedMs:0,screenshot:{}}]}])assert.equal(coverage(requirements,[{pages:[{...row,svg:{...probe,...patch}}]}]).status,'incomplete');
});
test('C4/R1 repeated successful verification retains effect, chain and screenshots while appending observation journal',async t=>{
 const c=fixture(t),dir=await c.run(),s=c.snap(),a=c.audit(s),input={audits:[a],visualReview:c.visual(a)},before=report(dir,s,input,{baseDir:c.root});
 const cd=path.join(c.root,'chain');chain.init(c.scope,cd);const first=chain.add(cd,dir);const size=fs.statSync(path.join(dir,'events.jsonl')).size;
 const result=await runner.operate(dir,'verify',c.deps);assert.equal(result.status,'completed');assert.ok(result.snapshot.path);assert.equal(sha256(fs.readFileSync(result.snapshot.path)),result.snapshot.sha256);
 assert.ok(fs.statSync(path.join(dir,'events.jsonl')).size>size);assert.equal(chain.status(cd).headHash,first.headHash);assert.equal(chain.add(cd,dir).headHash,first.headHash);
 const after=report(dir,s,input,{baseDir:c.root});assert.equal(after.status,'completed');assert.equal(after.final.effectRevision,before.final.effectRevision);assert.equal(after.final.journalSha256,before.final.journalSha256);assert.notEqual(after.final.observationJournalSha256,before.final.observationJournalSha256);assert.equal(c.calls.length,1);
});
test('C1 scoped updates tolerate unrelated partial data and concurrent text edits; restore touches only managed fields',async t=>{
 const c=fixture(t);c.s.coverage.categories=false;c.s.coverage.slides=false;c.s.complete=false;c.s.status='partial';const dir=c.prepare();
 assert.equal(storage.openRun(dir).plan.compiled.consistency.mode,'scoped');c.s.modules[1].settings.customerContent='external before';
 const result=await runner.operate(dir,'apply',{...c.deps,afterResponse:()=>{c.s.modules[1].settings.customerContent='external after';c.s.modules.push({id:'32',parentId:'0',showType:19,online:true,settings:{customerContent:'new unrelated'}});}});
 assert.equal(result.status,'completed');const r=restore.preview(dir,c.snap());assert.equal(r.ready,true);assert.deepEqual(r.restorePlan.modules.map(m=>m.id),['30']);
});
test('C1 target settings, ancestor/global styles and explicit whole-site requirements remain conflicts',async t=>{
 for(const mutation of [s=>s.modules[0].settings.other='external',s=>s.publicSettings.global={siteWidth:1200},s=>s.modules.push({id:'32',parentId:'0',showType:19,online:true,settings:{customerContent:'<style>body{color:red}</style>'}})]){
  const c=fixture(t),dir=c.prepare();mutation(c.s);await assert.rejects(runner.operate(dir,'apply',c.deps),{code:'PRECONDITION_CHANGED'});assert.equal(c.calls.length,0);
 }
 const c=fixture(t),dir=c.prepare('after',{consistency:{mode:'site'}});c.s.modules[1].settings.customerContent='external';await assert.rejects(runner.operate(dir,'apply',c.deps),{code:'PRECONDITION_CHANGED'});
});
test('C2 pending is site-specific; legacy association pending and shared asset markers are retained',async t=>{
 const c=fixture(t),first=c.prepare();assert.equal((await runner.operate(first,'apply',{...c.deps,beforeSend:()=>{throw Error('unknown');}})).status,'unknown');
 assert.ok(resource('10',c.deps.resourceRoot,'site-collection','20').pending());assert.equal(resource('10',c.deps.resourceRoot,'site-collection','21').pending(),null);
 c.s.target.siteId='21';c.s.site.id='21';const other=c.prepare();assert.equal((await runner.operate(other,'apply',c.deps)).status,'completed');
 c.s.target.siteId='20';c.s.site.id='20';const same=c.prepare('third');await assert.rejects(runner.operate(same,'apply',c.deps),{code:'RESOURCE_UNRESOLVED'});
 c.s.target.siteId='22';c.s.site.id='22';const legacy=resource('10',c.deps.resourceRoot,'site-collection');legacy.mark({runDir:'old',runId:'old',planHash:'old'});await assert.rejects(runner.operate(c.prepare('fourth'),'apply',c.deps),{code:'RESOURCE_UNRESOLVED'});assert.ok(legacy.pending());
});
test('C3 read-only source observation ignores writer binding and preserves unknown/pending',async t=>{
 const c=fixture(t),dir=c.prepare();await runner.operate(dir,'apply',{...c.deps,beforeSend:()=>{throw Error('unknown');}});const journal=fs.readFileSync(path.join(dir,'events.jsonl'));
 const result=await require('../packages/domain/site/run-observe.cjs').observe(dir,c.deps);assert.equal(result.runStatus,'unknown');assert.equal(result.scope.runModified,false);assert.deepEqual(fs.readFileSync(path.join(dir,'events.jsonl')),journal);assert.ok(resource('10',c.deps.resourceRoot,'site-collection','20').pending());assert.equal(c.calls.length,0);
 const files=Object.keys(runner.binding().files);for(const f of ['report.cjs','page-audit.cjs','semantic-review.cjs','review-prepare.cjs'])assert.ok(!files.includes('packages/domain/site/'+f));for(const f of ['run.cjs','write.cjs','consistency.cjs','inspect.cjs'])assert.ok(files.includes('packages/domain/site/'+f));
});
test('C5 explicit external change bridges immutable snapshots without counting an extra tool write',async t=>{
 const c=fixture(t),cd=path.join(c.root,'chain');chain.init(c.scope,cd);const first=chain.add(cd,await c.run('one'));c.s.modules[1].settings.customerContent='external';const dir=await c.run('two'),before=hash(restore.sourceEvidence(dir).before);
 assert.throws(()=>chain.add(cd,dir),{code:'ITERATION_GAP'});assert.throws(()=>chain.add(cd,dir,'',{fromWorldHash:first.entries[0].afterWorldHash,toWorldHash:'0'.repeat(64),source:'manual',reason:'outside tool'}),{code:'EVIDENCE_INVALID'});
 const result=chain.add(cd,dir,'',{fromWorldHash:first.entries[0].afterWorldHash,toWorldHash:before,source:'operator change ticket 123',reason:'unrelated text edited outside tool'});assert.equal(result.metrics.configurationWriteIntents,2);assert.equal(result.entries[1].externalChange.assertion,'explicit external change; not a tool write');assert.equal(chain.status(cd).entries.length,2);
});
test('C6 sparse semantic review carries only explicit declarations and does not confuse HTML edits with format changes',async t=>{
 const c=fixture(t),cd=path.join(c.root,'chain');chain.init(c.scope,cd);for(const text of ['one','two','three'])chain.add(cd,await c.run(text));const s=chain.status(cd),e=s.entries[0],source=restore.sourceEvidence(e.runDir),evidence=c.put('notes.txt','Explicit format remains HTML across these text-only changes');
 const claim={id:'format',key:'hero',runId:e.runId,subject:{moduleId:'30',field:'customerContent'},fieldHash:hash({present:true,value:source.written.modules[0].settings.customerContent}),attribute:'format',value:'html',carryForward:true,evidence,note:'format unchanged'};
 const input={schemaVersion:'site-semantic-review/v2',chainHead:s.headHash,reviewedAt:new Date().toISOString(),claims:[claim],resolutions:[]};const evaluate=()=>chain.withVerified(cd,s.headHash,(s,sources)=>require('../packages/domain/site/semantic-review.cjs').review(input,s,sources,c.root));
 assert.equal(evaluate().status,'consistent');assert.equal(evaluate().claims.length,3);input.claims[0].carryForward=false;assert.equal(evaluate().status,'needs-review');
 const optional=report(s.entries.at(-1).runDir,c.snap(),{iterations:{directory:'chain',headHash:s.headHash}},{baseDir:c.root});assert.ok(!optional.reasons.includes('SEMANTIC_REVIEW_MISSING'));
 const required=await c.run('four',{verification:{semantic:true}});assert.ok(report(required,c.snap(),{}).reasons.includes('SEMANTIC_REVIEW_MISSING'));
});
test('C7 exact candidate disposition accepts reviewed sharing but cannot waive missing images',async t=>{
 const c=fixture(t),dir=await c.run(),s=c.snap(),notes=c.put('notes.txt','Explicit shared names inspected');
 for(const code of ['STYLE_NAME_OVERLAP_CANDIDATES','VIEWPORT_IMAGE_NOT_DECODED']){
  const a=c.audit(s,[{kind:'home',width:1440,findings:[{code,detail:1}]}]),data=JSON.parse(fs.readFileSync(path.join(c.root,a.path))),disposition={auditReportHash:data.reportHash,pageIndex:0,findingHash:hash(data.pages[0].findings[0]),decision:'intentional-sharing',reason:'Explicit review',evidence:notes},v=c.visual(a,{dispositions:[disposition]});
  if(code.startsWith('STYLE_')){const r=report(dir,s,{audits:[a],visualReview:v},{baseDir:c.root});assert.equal(r.status,'completed');assert.equal(r.acceptance.reviewedFindings[0].severity,'candidate');}
  else assert.throws(()=>report(dir,s,{audits:[a],visualReview:v},{baseDir:c.root}),{code:'EVIDENCE_INVALID'});
 }
});
test('R2 helpers generate matrix, hashes, chain and snapshot; never infer a pass',async t=>{
 const c=fixture(t),dir=await c.run('after',{verification:{pages:['home'],widths:[1440]}}),s=c.snap(),a=c.audit(s);
 const template=review.auditTemplate(dir);assert.equal(template.status,'draft');assert.deepEqual(template.matrix.options.widths,[1440]);assert.equal(template.matrix.pages[0].url,'');
 const job={runs:[{directory:dir}],audits:[a.path]},draft=review.prepare(job,path.join(c.root,'draft'),{baseDir:c.root});assert.equal(draft.status,'partial');assert.ok(draft.reasons.includes('VISUAL_ACCEPTANCE_NOT_PASSED'));
 assert.throws(()=>review.prepare({...job,visualReview:{decision:'pass'}},path.join(c.root,'missing-notes'),{baseDir:c.root}),{code:'INVALID_INPUT'});
 job.visualReview={decision:'pass',notes:'Explicit synthetic review, not production acceptance'};const result=review.prepare(job,path.join(c.root,'prepared'),{baseDir:c.root});assert.equal(result.status,'completed');assert.equal(c.calls.length,1);
 fs.appendFileSync(storage.openRun(dir).state.observation.path,'tamper');assert.throws(()=>review.prepare(job,path.join(c.root,'bad'),{baseDir:c.root}),{code:'EVIDENCE_INVALID'});
});
test('R4 verification is shared only within one trusted invocation and rescans on the next',async t=>{
 const c=fixture(t),dir=path.join(c.root,'sealed');fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({version:'0.1.0',dependencies:{}}));fs.writeFileSync(path.join(dir,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{'':{dependencies:{}}}}));const digest=require('./helpers/distribution-fixture.cjs').seal(dir),distribution=require('../scripts/distribution.cjs');
 await distribution.withVerification(async()=>{const a=distribution.verify(dir,digest);await Promise.resolve();assert.equal(distribution.verify(dir,digest),a);});
 fs.writeFileSync(path.join(dir,'changed'),'changed');assert.throws(()=>distribution.verify(dir,digest),{code:'VERSION_MISMATCH'});await assert.rejects(distribution.withVerification(async()=>distribution.verify(dir,digest)),{code:'VERSION_MISMATCH'});
});
test('C3 exact retained runtime resolves locally without executing or rewriting the run',async t=>{
 const c=fixture(t),dir=c.prepare(),run=storage.openRun(dir),sealed=path.join(c.root,'package');fs.mkdirSync(sealed);fs.writeFileSync(path.join(sealed,'package.json'),JSON.stringify({version:'0.1.0',dependencies:{}}));fs.writeFileSync(path.join(sealed,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{'':{dependencies:{}}}}));const digest=require('./helpers/distribution-fixture.cjs').seal(sealed),store=path.join(c.root,'versions');require('../scripts/distribution.cjs').install(sealed,digest,store);
 fs.writeFileSync(path.join(dir,'distribution.ref.json'),JSON.stringify({schemaVersion:1,contentHash:digest,runId:run.plan.runId,planHash:run.plan.planHash}));const before=fs.readFileSync(path.join(dir,'events.jsonl')),result=require('../packages/domain/site/run-observe.cjs').resolve(dir,store);
 assert.equal(result.executed,false);assert.equal(result.runtime.contentHash,digest);assert.equal(result.command.at(-1),dir);assert.deepEqual(fs.readFileSync(path.join(dir,'events.jsonl')),before);assert.equal(c.calls.length,0);
 let calls=0;await require('../scripts/site-entry.cjs').execute(sealed,'status',{'run-dir':dir},()=>{calls++;return runner.status(dir);});assert.equal(calls,1);
 fs.writeFileSync(path.join(dir,'distribution.ref.json'),JSON.stringify({schemaVersion:1,contentHash:'f'.repeat(64),runId:run.plan.runId,planHash:run.plan.planHash}));await require('../scripts/site-entry.cjs').execute(sealed,'status',{'run-dir':dir},()=>{calls++;return runner.status(dir);});assert.equal(calls,2);
 await assert.rejects(require('../scripts/site-entry.cjs').execute(sealed,'apply',{'run-dir':dir,submit:true},()=>{throw Error('must not execute');}),{code:'VERSION_MISMATCH'});
});
test('C9 public resource policy is exact image GET only and rejects protected URLs',()=>{
 const p=require('../packages/domain/site/public-resource-policy.cjs'),rows=p.configure([{url:'https://cdn.example/image.png',resourceType:'image',reason:'Known public image'}]),req={method:()=> 'GET',resourceType:()=> 'image',isNavigationRequest:()=>false};
 assert.ok(p.allowed(rows,rows[0].url,req));for(const r of [{...req,method:()=> 'POST'},{...req,resourceType:()=> 'fetch'},{...req,isNavigationRequest:()=>true}])assert.equal(p.allowed(rows,rows[0].url,r),false);assert.equal(p.allowed(rows,rows[0].url+'?write=1',req),false);
 for(const url of ['https://cdn.example/admin/delete','https://cdn.example/%61dmin/delete','https://u:p@cdn.example/image.png'])assert.throws(()=>p.configure([{url,resourceType:'image',reason:'x'}]),{code:'INVALID_INPUT'});
});
