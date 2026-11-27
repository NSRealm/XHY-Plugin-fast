'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const runner=require('../packages/domain/site/run.cjs'),restore=require('../packages/domain/site/restore.cjs'),store=require('../packages/domain/site/run-storage.cjs'),chain=require('../packages/domain/site/iterations.cjs'),semantic=require('../packages/domain/site/semantic-review.cjs'),{report}=require('../packages/domain/site/report.cjs');
const {digest}=require('../packages/domain/site/snapshot.cjs'),{hash}=require('../packages/domain/site/common.cjs'),{sha256}=require('../packages/domain/site/files.cjs'),{main,parse}=require('../site-cli.cjs');
function setup(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-iterations-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,checkedAt:new Date().toISOString(),target:{shId:'10',siteId:'20'},identity:{shId:'10',branchId:'0',adminId:'11'},site:{id:'20',shId:'10'},publicSettings:{global:null,head:null,foot:null,navigation:[]},modules:[{id:'30',parentId:'0',showType:19,online:true,settings:{customerContent:'before'}}],categories:[],slides:{rows:[],complete:true},content:[],coverage:{modules:true,categories:true,slides:true,content:'not-requested'}};
 const snap=()=>{s.snapshotDigest=digest(s);return structuredClone(s);},dir=path.join(root,'chain'),scope={target:s.target,identity:{branchId:'0',adminId:'11'}},calls=[];
 const deps={resourceRoot:path.join(root,'locks'),load:()=>({...s.identity,token:'synthetic',zToken:'synthetic'}),inspect:async()=>snap(),send:async req=>{calls.push(req.url);const p=JSON.parse(req.init.body);assert.ok(req.url.endsWith('/updateModule'));s.modules[0].settings=p.settings;return {errno:0};}};
 let serial=0;async function run(content){const dest=path.join(root,'run-'+(++serial)),snapshot=snap();runner.preview({schemaVersion:'site-plan/v1',...scope,baseSnapshotDigest:snapshot.snapshotDigest,modules:[{key:'hero',id:'30',operation:'update',settings:{customerContent:content}}]},snapshot,dest);assert.equal((await runner.operate(dest,'apply',deps)).status,'completed');return dest;}
 function put(name,data){const file=path.join(root,name);fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data));return {path:name,sha256:sha256(fs.readFileSync(file))};}
 function reviewInput(status,attribute='role',values=['photo','official-logo']){const evidence=put('review-notes.txt','Synthetic reviewer evidence, not production authentication');return {schemaVersion:'site-semantic-review/v1',chainHead:status.headHash,reviewedAt:new Date(Date.now()+1000).toISOString(),claims:status.entries.map((e,i)=>{const source=restore.sourceEvidence(e.runDir);return {id:'claim'+i,key:'hero',runId:e.runId,subject:{moduleId:'30',field:'customerContent'},fieldHash:hash({present:true,value:source.written.modules[0].settings.customerContent}),attribute,value:values[i]||values.at(-1),evidence,note:'Synthetic declaration'};}),resolutions:[]};}
 return {root,s,snap,dir,scope,calls,deps,run,put,reviewInput};
}
test('iteration CLI is local, requires explicit scope and refuses submit or directory reuse',async t=>{
 const c=setup(t);c.put('scope.json',c.scope);const r=await main(['iteration-init','--input',path.join(c.root,'scope.json'),'--chain-dir',c.dir],{load:()=>{throw Error('must not load auth');}});assert.equal(r.entries.length,0);assert.equal(r.metrics.runs,0);
 for(const args of [['iteration-init'],['iteration-add','--chain-dir','x'],['iteration-status','--chain-dir','x','--submit']])assert.throws(()=>parse(args));
 assert.throws(()=>chain.init(c.scope,c.dir));assert.equal(c.calls.length,0);
});
test('ordered runs aggregate once and report requires latest chain head and latest run even after net-zero changes',async t=>{
 const c=setup(t);chain.init(c.scope,c.dir);const a=await c.run('one'),first=chain.add(c.dir,a,'first');assert.equal(chain.add(c.dir,a).headHash,first.headHash);const b=await c.run('before'),latest=chain.add(c.dir,b,'second');
 assert.equal(latest.metrics.configurationWriteIntents,2);assert.equal(latest.metrics.runs,2);assert.equal(latest.metrics.uploadRequests,0);assert.equal(latest.metrics.unknown,0);assert.equal(latest.metrics.transportRetries,null);
 assert.throws(()=>report(b,c.snap(),{iterations:{directory:'chain',headHash:first.headHash}},{baseDir:c.root}),{code:'ITERATION_HEAD_CHANGED'});
 assert.throws(()=>report(a,c.snap(),{iterations:{directory:'chain',headHash:latest.headHash}},{baseDir:c.root}),{code:'ITERATION_FINAL_MISMATCH'});
 const r=report(b,c.snap(),{iterations:{directory:'chain',headHash:latest.headHash}},{baseDir:c.root});assert.equal(r.schemaVersion,'site-final-report/v2');assert.equal(r.configuration.status,'verified');assert.equal(r.aggregateMetrics.configurationWriteIntents,2);assert.ok(!r.reasons.includes('SEMANTIC_REVIEW_MISSING'));assert.equal(r.scope.undeclaredRunsDiscovered,false);
});
test('missing middle changes, wrong identity and unfinished sources cannot be registered',async t=>{
 const c=setup(t);chain.init(c.scope,c.dir);const a=await c.run('one');chain.add(c.dir,a);await c.run('two');const third=await c.run('three');assert.throws(()=>chain.add(c.dir,third),{code:'ITERATION_GAP'});assert.equal(chain.status(c.dir).entries.length,1);
 const wrong=path.join(c.root,'wrong');chain.init({...c.scope,identity:{branchId:'0',adminId:'12'}},wrong);assert.throws(()=>chain.add(wrong,a),{code:'SCOPE_MISMATCH'});
 const pending=path.join(c.root,'pending'),s=c.snap();runner.preview({schemaVersion:'site-plan/v1',...c.scope,baseSnapshotDigest:s.snapshotDigest,modules:[{key:'hero',id:'30',operation:'update',settings:{customerContent:'four'}}]},s,pending);assert.throws(()=>chain.add(c.dir,pending),{code:'RESTORE_SOURCE_UNRESOLVED'});
});
test('changed final journal invalidates registration and may refresh only with unchanged business effects',async t=>{
 const c=setup(t);chain.init(c.scope,c.dir);const a=await c.run('one'),first=chain.add(c.dir,a);const source=store.openRun(a);source.save(source.state,'verification-note');
 assert.throws(()=>chain.status(c.dir),{code:'ITERATION_SOURCE_CHANGED'});const fresh=chain.add(c.dir,a);assert.notEqual(fresh.headHash,first.headHash);assert.equal(fresh.metrics.runs,1);assert.equal(fresh.metrics.configurationWriteIntents,1);assert.equal(chain.status(c.dir).headHash,fresh.headHash);
 const b=await c.run('two');chain.add(c.dir,b);const older=store.openRun(a);older.save(older.state,'later-note');assert.throws(()=>chain.status(c.dir),{code:'ITERATION_SOURCE_CHANGED'});assert.throws(()=>chain.add(c.dir,a),{code:'ITERATION_DUPLICATE'});assert.throws(()=>chain.add(c.dir,b),{code:'ITERATION_SOURCE_CHANGED'});const third=await c.run('three');assert.throws(()=>chain.add(c.dir,third),{code:'ITERATION_SOURCE_CHANGED'});
});
test('truncated or modified chain journal and corrupted source are rejected; locks are released',async t=>{
 const c=setup(t);chain.init(c.scope,c.dir);const a=await c.run('one');chain.add(c.dir,a);const file=path.join(c.dir,'iterations.jsonl'),original=fs.readFileSync(file);fs.appendFileSync(file,'partial');assert.throws(()=>chain.status(c.dir),{code:'ITERATION_CORRUPT'});fs.writeFileSync(file,original);
 const event=JSON.parse(original.toString().trim());event.entry.label='tampered';fs.writeFileSync(file,JSON.stringify(event)+'\n');assert.throws(()=>chain.status(c.dir),{code:'ITERATION_CORRUPT'});fs.writeFileSync(file,original);
 fs.appendFileSync(path.join(a,'events.jsonl'),'partial');assert.throws(()=>chain.status(c.dir),{code:'RUN_CORRUPT'});assert.equal(fs.existsSync(path.join(c.dir,'chain.lock')),false);assert.equal(fs.existsSync(path.join(a,'run.lock')),false);
});
test('report rejects escaped chain directories and semantic input without an iteration chain',async t=>{
 const c=setup(t),a=await c.run('one');for(const directory of ['../chain','C:/chain','a\\b','.git/chain'])assert.throws(()=>report(a,c.snap(),{iterations:{directory,headHash:'0'.repeat(64)}},{baseDir:c.root}),{code:'INVALID_INPUT'});assert.throws(()=>report(a,c.snap(),{semanticReview:{path:'x',sha256:'0'.repeat(64)}}),{code:'INVALID_INPUT'});
});
test('role, format and motion contradictions require evidence-bound explanations, never authenticate semantic truth',async t=>{
 const c=setup(t);chain.init(c.scope,c.dir);const a=await c.run('one');chain.add(c.dir,a);const b=await c.run('two'),status=chain.add(c.dir,b);
 for(const [attribute,values]of [['role',['photo','official-logo']],['format',['raster','svg']],['motion',['carousel','css-animation']]]){
 const input=c.reviewInput(status,attribute,values);const evaluate=()=>chain.withVerified(c.dir,status.headHash,(s,sources)=>semantic.review(input,s,sources,c.root));assert.equal(evaluate().status,'needs-review');input.resolutions=[{from:'claim0',to:'claim1',reason:'Explicit synthetic change with retained evidence',evidence:input.claims[0].evidence}];assert.equal(evaluate().status,'consistent');assert.equal(evaluate().conflicts[0].status,'reviewer-resolved');
 const r=report(b,c.snap(),{iterations:{directory:'chain',headHash:status.headHash},semanticReview:c.put('semantic.json',input)},{baseDir:c.root});assert.equal(r.semanticReview.status,'consistent');assert.equal(r.scope.semanticAssetRolesVerified,false);assert.equal(r.status,'partial');
 }
});
test('semantic declarations require exact fields, registered runs, current chain head and intact evidence',async t=>{
 const c=setup(t);chain.init(c.scope,c.dir);const a=await c.run('one'),status=chain.add(c.dir,a),original=c.reviewInput(status);const evaluate=input=>chain.withVerified(c.dir,status.headHash,(s,sources)=>semantic.review(input,s,sources,c.root));
 for(const [mutate,code]of [[v=>v.claims[0].fieldHash='0'.repeat(64),'SEMANTIC_FIELD_MISMATCH'],[v=>v.claims[0].runId='unknown','SEMANTIC_SCOPE_MISMATCH'],[v=>v.chainHead='0'.repeat(64),'SEMANTIC_REVIEW_STALE'],[v=>v.claims[0].value='absent','SEMANTIC_FIELD_MISMATCH'],[v=>v.claims.push(v.claims[0]),'INVALID_INPUT'],[v=>v.resolutions.push({from:'none',to:'claim0',reason:'unused',evidence:v.claims[0].evidence}),'INVALID_INPUT']]){const v=structuredClone(original);mutate(v);assert.throws(()=>evaluate(v),{code});}
 fs.appendFileSync(path.join(c.root,'review-notes.txt'),'tampered');assert.throws(()=>evaluate(original));assert.equal(fs.existsSync(path.join(c.dir,'chain.lock')),false);
});
test('missing intermediate or final semantic assertions prevent consistency, including unchanged role with changed bytes',async t=>{
 const c=setup(t);chain.init(c.scope,c.dir);for(const value of ['one','two','three'])chain.add(c.dir,await c.run(value));const status=chain.status(c.dir),input=c.reviewInput(status,'format',['html']);const evaluate=v=>chain.withVerified(c.dir,status.headHash,(s,sources)=>semantic.review(v,s,sources,c.root));
 assert.equal(evaluate(input).conflicts.length,2);input.claims.splice(1,1);assert.ok(evaluate(input).reasons.some(r=>r.code==='SEMANTIC_ITERATION_CLAIM_MISSING'));input.claims.pop();assert.ok(evaluate(input).reasons.some(r=>r.code==='SEMANTIC_FINAL_CLAIM_MISSING'));
});
