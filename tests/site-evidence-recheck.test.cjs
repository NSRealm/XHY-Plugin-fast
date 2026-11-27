'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {hash}=require('../packages/domain/site/common.cjs'),{sha256}=require('../packages/domain/site/files.cjs'),{digest}=require('../packages/domain/site/snapshot.cjs');
async function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'site-evidence-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s={schemaVersion:'site-inspect/v1',status:'verified',complete:true,checkedAt:new Date().toISOString(),target:{shId:'10',siteId:'20'},identity:{shId:'10',branchId:'0',adminId:'11'},site:{id:'20',shId:'10'},publicSettings:{global:null,head:null,foot:null,navigation:[]},modules:[{id:'30',parentId:'0',showType:19,online:true,settings:{customerContent:'before'}}],categories:[],slides:{rows:[],complete:true},content:[],coverage:{modules:true,categories:true,slides:true,content:'not-requested'}};
 const snap=()=>{s.snapshotDigest=digest(s);return structuredClone(s);},runner=require('../packages/domain/site/run.cjs'),iterations=require('../packages/domain/site/iterations.cjs'),dir=path.join(root,'run'),chainDir=path.join(root,'chain'),scope={target:s.target,identity:{branchId:'0',adminId:'11'}};
 const before=snap();runner.preview({schemaVersion:'site-plan/v1',...scope,baseSnapshotDigest:before.snapshotDigest,modules:[{key:'hero',id:'30',operation:'update',settings:{customerContent:'after'}}]},before,dir);
 await runner.operate(dir,'apply',{resourceRoot:path.join(root,'locks'),load:()=>({...s.identity,token:'synthetic',zToken:'synthetic'}),inspect:async()=>snap(),send:async req=>{s.modules[0].settings=JSON.parse(req.init.body).settings;return {errno:0};}});
 iterations.init(scope,chainDir);const chain=iterations.add(chainDir,dir);const put=(name,value)=>{fs.writeFileSync(path.join(root,name),typeof value==='string'?value:JSON.stringify(value));return {path:name,sha256:sha256(fs.readFileSync(path.join(root,name)))};};
 const image=put('frame.png','Synthetic image bytes'),auditBody={schemaVersion:'site-page-audit/v1',status:'observed',sourceSha256:'1'.repeat(64),checkedAt:new Date(Date.now()+1000).toISOString(),finishedAt:new Date(Date.now()+2000).toISOString(),target:s.target,identity:scope.identity,snapshotDigest:snap().snapshotDigest,pages:[{status:'observed',findings:[],screenshot:{file:image.path,sha256:image.sha256}}]},audit={...auditBody,reportHash:hash(auditBody)};
 const report=require('../packages/domain/site/report.cjs').report(dir,snap(),{iterations:{directory:'chain',headHash:chain.headHash},audits:[put('audit.json',audit)]},{baseDir:root});report.iterationHistory.entries[0].runDir='D:\\former\\run';report.iterationHistory.chainDir='D:\\former\\chain';
 const resign=()=>{const {reportHash,...body}=report;report.reportHash=hash(body);return put('report.json',report);};const input={schemaVersion:'site-evidence-recheck-input/v1',report:resign(),runMappings:[{originalRunDir:'D:\\former\\run',runDir:'run'}]};
 return {root,dir,report,input,put,resign};
}
test('archived report recheck uses explicit relocation and validates original evidence without modifying sources',async t=>{
 const c=await fixture(t),before=fs.readFileSync(path.join(c.dir,'events.jsonl')),recheck=require('../scripts/site-evidence-recheck.cjs').recheck;
 const r=recheck(c.input,{root:c.root});assert.equal(r.status,'evidence-verified');assert.equal(r.runs[0].journalMatch,'exact-bytes');assert.equal(r.screenshotsVerified,1);assert.equal(r.originalStatus,'partial');assert.equal(r.scope.originalChainRunnable,false);assert.equal(r.scope.liveSiteVerified,false);assert.deepEqual(fs.readFileSync(path.join(c.dir,'events.jsonl')),before);
});
test('only exact CRLF to LF reconstruction is accepted and recorded, other journal changes fail closed',async t=>{
 const c=await fixture(t),file=path.join(c.dir,'events.jsonl'),original=fs.readFileSync(file,'utf8'),recheck=require('../scripts/site-evidence-recheck.cjs').recheck;fs.writeFileSync(file,original.replaceAll('\n','\r\n'));const migrated=fs.readFileSync(file);const r=recheck(c.input,{root:c.root});assert.equal(r.runs[0].journalMatch,'crlf-to-lf-reconstructed');assert.notEqual(r.runs[0].observedJournalSha256,r.runs[0].expectedJournalSha256);assert.deepEqual(fs.readFileSync(file),migrated);
 fs.writeFileSync(file,original.replace('after','changed'));assert.throws(()=>recheck(c.input,{root:c.root}));
});
test('entry effect, identity and final run assertions must match independently verified sources',async t=>{
 const c=await fixture(t),recheck=require('../scripts/site-evidence-recheck.cjs').recheck,original=structuredClone(c.report);
 for(const mutate of [r=>r.iterationHistory.entries[0].effectHash='0'.repeat(64),r=>r.iterationHistory.entries[0].runId='foreign',r=>r.identity.adminId='999',r=>r.final.runId='foreign']){Object.assign(c.report,structuredClone(original));mutate(c.report);c.input.report=c.resign();assert.throws(()=>recheck(c.input,{root:c.root}));}
});
test('explicit mappings reject traversal, duplicate, missing, extra and linked source directories',async t=>{
 const c=await fixture(t),recheck=require('../scripts/site-evidence-recheck.cjs').recheck;
 for(const runMappings of [[],[...c.input.runMappings,...c.input.runMappings],[{...c.input.runMappings[0],runDir:'../run'}],[{...c.input.runMappings[0],runDir:path.resolve(c.dir)}],[...c.input.runMappings,{originalRunDir:'unexpected',runDir:'run'}]])assert.throws(()=>recheck({...c.input,runMappings},{root:c.root}));
 fs.symlinkSync(c.dir,path.join(c.root,'linked'),'junction');assert.throws(()=>recheck({...c.input,runMappings:[{...c.input.runMappings[0],runDir:'linked'}]},{root:c.root}));
});
test('report, page and screenshot bytes cannot be silently normalized or replaced',async t=>{
 const c=await fixture(t),recheck=require('../scripts/site-evidence-recheck.cjs').recheck;
 assert.throws(()=>recheck({...c.input,report:{...c.input.report,sha256:'0'.repeat(64)}},{root:c.root}));fs.appendFileSync(path.join(c.root,'frame.png'),'changed');assert.throws(()=>recheck(c.input,{root:c.root}));
});
test('CLI reserves new output, has no submit option and does not overwrite existing evidence',async t=>{
 const c=await fixture(t),{main}=require('../scripts/site-evidence-recheck.cjs'),input=path.join(c.root,'input.json'),out=path.join(c.root,'recheck.json');fs.writeFileSync(input,JSON.stringify(c.input));const args=['--root',c.root,'--input',input,'--out',out];assert.equal(main(args).status,'evidence-verified');assert.throws(()=>main(args));assert.throws(()=>main([...args,'--submit']));
});
