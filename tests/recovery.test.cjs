'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const recovery=require('../packages/domain/album/recovery.cjs');
const {hash}=require('../packages/core/values.cjs');
const {openRun}=require('../packages/core/runs/storage.cjs');
const {backend}=require('./helpers/album-backend.cjs');
const fixture=require('./helpers/distribution-fixture.cjs');
let root,from,to,fromDigest,toDigest,oldRunner;
test.before(()=>{
  root=fs.mkdtempSync(path.join(os.tmpdir(),'recovery-mapping-'));to=path.join(root,'to');toDigest=fixture.make(to);
  from=path.join(root,'from');fs.cpSync(to,from,{recursive:true});
  fs.appendFileSync(path.join(from,'packages/domain/album/run.cjs'),'\n// synthetic original build\n');fromDigest=fixture.seal(from);
  oldRunner=require(path.join(from,'packages/domain/album/run.cjs'));
});
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
let counter=0;
async function setup(mode='complete'){
  const tag='run-'+(++counter),runDir=path.join(root,tag),mappingFile=path.join(root,tag+'.mapping.json');
  const server=backend(),session={shId:String(700+counter),branchId:'0',adminId:'9',token:'synthetic',zToken:'synthetic',version:'test'};
  const deps={load:()=>session,fetcher:server.fetcher,resourceRoot:path.join(root,'locks')};
  await oldRunner.preview({target:{shId:session.shId},args:{title:tag,publishTime:'2026-10-21',images:['https://example.test/a.jpg','https://example.test/b.jpg']}},runDir,deps);
  let r=openRun(runDir);fs.writeFileSync(path.join(runDir,'distribution.ref.json'),JSON.stringify({schemaVersion:1,contentHash:fromDigest,runId:r.plan.runId,planHash:r.plan.planHash}));
  if(mode==='photo-unknown'){server.state.failPhoto=true;await assert.rejects(oldRunner.operate(runDir,'apply',deps));}
  else if(mode==='album-unknown'){server.state.failCreate=true;await assert.rejects(oldRunner.operate(runDir,'apply',deps));}
  else if(mode==='pause')await assert.rejects(oldRunner.operate(runDir,'apply',{...deps,afterStep:()=>{throw Error('pause');}}));
  else await oldRunner.operate(runDir,'apply',deps);
  const opts={from,fromDigest,to,toDigest,runDir,mappingFile,out:mappingFile};
  const plan=fs.readFileSync(path.join(runDir,'plan.json')),journal=fs.readFileSync(path.join(runDir,'events.jsonl'));
  const prepared=recovery.prepare(opts);recovery.bind(opts);
  return {opts,deps,server,plan,journal,prepared,session};
}
test('mapped readback crosses builds without altering original plan or sending any writes',async()=>{
  const {opts,deps,server,plan,journal}=await setup();const before=server.state.writes.length;
  const result=await recovery.verify(opts,deps);
  assert.equal(result.status,'completed');assert.equal(result.recovery.writeRequests,0);assert.equal(result.recovery.requests,1);
  assert.equal(server.state.writes.length,before);assert.deepEqual(fs.readFileSync(path.join(opts.runDir,'plan.json')),plan);
  assert.deepEqual(fs.readFileSync(path.join(opts.runDir,'events.jsonl')).subarray(0,journal.length),journal);
  assert.equal(recovery.bind(opts).status,'already-bound');
});
test('lost final response is reconciled only from exact photo IDs, without create replay',async()=>{
  const {opts,deps,server}=await setup('album-unknown');assert.equal(server.state.writes.length,3);
  const result=await recovery.verify(opts,deps);assert.equal(result.status,'completed');
  assert.equal(server.state.writes.length,3);assert.equal(result.recovery.requests,2);
});
test('unknown photo stays unknown, and mapped paused tasks can only continue on original engine',async()=>{
  const unknown=await setup('photo-unknown');
  assert.equal((await recovery.verify(unknown.opts,unknown.deps)).status,'unknown');assert.equal(unknown.server.state.writes.length,1);
  const paused=await setup('pause');assert.equal((await recovery.verify(paused.opts,paused.deps)).status,'paused');
  const current=require('../packages/domain/album/run.cjs');
  await assert.rejects(current.operate(paused.opts.runDir,'resume',paused.deps),{code:'VERSION_MISMATCH'});
  assert.equal(paused.server.state.writes.length,1);
  assert.equal((await oldRunner.operate(paused.opts.runDir,'resume',paused.deps)).status,'completed');assert.equal(paused.server.state.writes.length,3);
});
test('scope edits, omitted mapping fields and write-capable mapping definitions are rejected',async()=>{
  const {opts,deps,server}=await setup();const file=path.join(opts.runDir,'recovery.'+openRun(opts.runDir).state.activeRecovery+'.json');
  const original=JSON.parse(fs.readFileSync(file)),calls=server.state.reads.length;
  for(const mutate of [m=>{m.scope.shId='999';},m=>{m.mode='write';},m=>{delete m.executorHashes;},m=>{m.readMappings[0].toContractId='admin.album.create.v1';}]){
    const m=structuredClone(original);mutate(m);const {mappingHash,mappingId,...body}=m;m.mappingHash=hash(body);m.mappingId='album-readback-'+m.mappingHash.slice(0,16);fs.writeFileSync(file,JSON.stringify(m));
    await assert.rejects(recovery.verify(opts,deps),{code:'RECOVERY_MAPPING_INVALID'});
  }
  fs.writeFileSync(file,JSON.stringify(original));assert.equal(server.state.reads.length,calls);
});
test('authentication and readback mismatch preserve sending receipts and never escalate or replay',async()=>{
  const {opts,deps,server}=await setup();const writes=server.state.writes.length;
  await assert.rejects(recovery.verify(opts,{...deps,load:()=>({...deps.load(),shId:'999'})}),{code:'SCOPE_MISMATCH'});
  let expirations=0;
  await assert.rejects(recovery.verify(opts,{...deps,fetcher:async()=>({status:401}),expire:()=>expirations++}),{code:'AUTH_EXPIRED'});
  assert.equal(expirations,1);server.state.mismatch=true;await assert.rejects(recovery.verify(opts,deps),{code:'READBACK_MISMATCH'});
  assert.equal(openRun(opts.runDir).state.lastRecovery.status,'failed');assert.equal(server.state.writes.length,writes);
});
test('missing original version and changed executor fail before any network call',async()=>{
  const {opts,deps,server}=await setup();const reads=server.state.reads.length;
  await assert.rejects(recovery.verify({...opts,fromDigest:'0'.repeat(64)},deps),{code:'VERSION_MISMATCH'});
  const file=path.join(to,'packages/domain/album/api.cjs'),original=fs.readFileSync(file);fs.appendFileSync(file,'\n// tampered');
  try{await assert.rejects(recovery.verify(opts,deps),{code:'VERSION_MISMATCH'});}finally{fs.writeFileSync(file,original);}
  assert.equal(server.state.reads.length,reads);
});
test('version reference inventory retains original and recovery builds even for completed tasks',async()=>{
  const references=require('../packages/core/runs/version-index.cjs'),release=require('../scripts/distribution.cjs');
  const {opts}=await setup(),index=path.join(root,'index-completed'),store=path.join(root,'store');
  release.install(from,fromDigest,store);release.install(to,toDigest,store);
  const entry=references.record(opts.runDir,index);assert.deepEqual(entry.digests,[fromDigest,toDigest].sort());
  const report=references.plan(index,store,path.join(root,'no-pending'));
  assert.equal(report.status,'inventoried');assert.equal(report.deleteAllowed,false);assert.ok(report.versions.every(v=>v.retain));
});
test('retention re-reads authoritative tasks and blocks missing tasks or unregistered pending markers',async()=>{
  const references=require('../packages/core/runs/version-index.cjs');
  const {opts,deps}=await setup('pause'),index=path.join(root,'index-paused');references.record(opts.runDir,index);
  await oldRunner.operate(opts.runDir,'resume',deps);
  const refreshed=references.plan(index,path.join(root,'store'),path.join(root,'no-pending'));assert.equal(refreshed.runs[0].indexStale,true);assert.equal(refreshed.runs[0].status,'completed');
  const pending=path.join(root,'unregistered-pending');fs.mkdirSync(pending);fs.writeFileSync(path.join(pending,'fixture.pending.json'),JSON.stringify({runDir:'unregistered'}));
  assert.equal(references.plan(index,path.join(root,'store'),pending).blockers[0].code,'PENDING_REFERENCE_UNRESOLVED');
  const file=path.join(opts.runDir,'events.jsonl'),bytes=fs.readFileSync(file);fs.writeFileSync(file,'broken');
  try{assert.equal(references.plan(index,path.join(root,'store'),pending).status,'blocked');}finally{fs.writeFileSync(file,bytes);}
});

test('changed query and response protocols recover a lost receipt without old endpoint access or replay',async()=>{
  const {opts,deps,server,plan,journal}=await setup('album-unknown'),v2=path.join(root,'protocol-v2');
  fs.cpSync(to,v2,{recursive:true});
  const catalogFile=path.join(v2,'contracts/catalog.json'),catalog=JSON.parse(fs.readFileSync(catalogFile));
  for(const [kind,endpoint,properties,required]of [
    ['list','/album/query',{pageNumber:{type:'integer'},pageSize:{type:'integer'},search:{type:'string'}},['pageNumber','pageSize','search']],
    ['detail','/album/detail',{id:{type:'string',pattern:'^[0-9]+$'}},['id']]]){
    const contractId=`admin.album.${kind}.v2`,file=`endpoints/${contractId}.json`;
    const c={schemaVersion:1,contractId,service:'admin',method:'GET',path:endpoint,encoding:'query',authKind:'admin',effect:'read',scope:{association:'shId'},requestSchemaRef:`../schemas/album-${kind}-v2.input.json`,responseEnvelope:'errno-data'};
    fs.writeFileSync(path.join(v2,'contracts',file),JSON.stringify(c));
    fs.writeFileSync(path.join(v2,'contracts/schemas',`album-${kind}-v2.input.json`),JSON.stringify({type:'object',properties,required,additionalProperties:false}));
    catalog.contractFiles.push(file);catalog.bindings[contractId]={adapterId:'album-readback-query-v2',adapterVersion:'1.0.0'};
  }
  fs.writeFileSync(catalogFile,JSON.stringify(catalog));const v2Digest=fixture.seal(v2);
  const unchanged=await setup('album-unknown'),defaultMapping=path.join(root,'v2-default.mapping.json');
  const unchangedOpts={...unchanged.opts,to:v2,toDigest:v2Digest,out:defaultMapping,mappingFile:defaultMapping};
  recovery.prepare(unchangedOpts);
  assert.equal(JSON.parse(fs.readFileSync(defaultMapping)).adapterId,'album-readback-identity-v1');
  recovery.bind(unchangedOpts);
  assert.equal((await recovery.verify(unchangedOpts,unchanged.deps)).status,'completed');
  const next={...opts,adapterId:'album-readback-query-v2',to:v2,toDigest:v2Digest,out:path.join(root,'v2.mapping.json'),mappingFile:path.join(root,'v2.mapping.json')};
  await require('../scripts/recovery.cjs').main(['prepare','--from',from,'--from-digest',fromDigest,'--to',v2,'--to-digest',v2Digest,'--run-dir',opts.runDir,'--out',next.out,'--adapter',next.adapterId]);
  recovery.bind(next);
  let calls=0;
  const fetcher=async(url,init)=>{
    calls++;const u=new URL(url);assert.equal(init.method,'GET');
    const isList=u.pathname==='/admin/album/query';assert.ok(isList||u.pathname==='/admin/album/detail');
    if(isList){u.pathname='/admin/album/list';u.searchParams.set('page',u.searchParams.get('pageNumber'));u.searchParams.set('limit',u.searchParams.get('pageSize'));u.searchParams.set('keyword',u.searchParams.get('search'));}
    else u.pathname='/admin/album/'+u.searchParams.get('id')+'/detail';
    const raw=await server.fetcher(u.href,init),r=JSON.parse(await raw.text());
    r.data=isList?{total:r.data.count,items:r.data.list}:{record:r.data.album,images:r.data.photoList};
    return {...raw,text:async()=>JSON.stringify(r)};
  };
  await assert.rejects(recovery.verify(next,{...deps,fetcher}),{code:'CONTRACT_UNRESOLVED'});assert.equal(calls,0);
  const result=await recovery.verify(next,{...deps,fetcher,allowSyntheticProtocol:true});
  assert.equal(result.status,'completed');assert.equal(calls,2);assert.equal(server.state.writes.length,3);
  assert.deepEqual(fs.readFileSync(path.join(opts.runDir,'plan.json')),plan);
  assert.deepEqual(fs.readFileSync(path.join(opts.runDir,'events.jsonl')).subarray(0,journal.length),journal);
  const mapping=recovery.activeMapping(openRun(opts.runDir));assert.equal(mapping.adapterId,'album-readback-query-v2');
  assert.notEqual(mapping.readMappings[0].contractHash,mapping.readMappings[0].targetContractHash);
  await assert.rejects(recovery.verify(next,{...deps,allowSyntheticProtocol:true,fetcher:async()=>({status:200,ok:true,text:async()=>JSON.stringify({errno:0,data:{items:[],total:'bad'}})})}),{code:'CONTRACT_DRIFT'});
});

test('managed cleanup removes only unused installs, revalidates stale plans and preserves every task recovery version',async()=>{
  const gc=require('../packages/core/runs/version-cleanup.cjs'),{acquire}=require('../packages/core/runs/locks.cjs');
  const work=path.join(root,'gc'),tasks=path.join(work,'tasks'),locks=path.join(work,'locks'),store=path.join(work,'store');fs.mkdirSync(tasks,{recursive:true});fs.mkdirSync(locks);
  gc.init(store,{runRoots:[tasks],resourceRoots:[locks],keepLatest:1,minAgeHours:0});
  gc.install(from,fromDigest,store);gc.install(to,toDigest,store);
  // Equal timestamps do not affect this test: whichever is unreferenced becomes the candidate.
  const first=gc.plan(store);assert.equal(first.candidates.length,1);assert.equal(first.deleteAllowed,true);
  const candidate=first.candidates[0];gc.pin(store,'manual',candidate);
  assert.throws(()=>gc.cleanup(store,first,{submit:true}),{code:'CLEANUP_BLOCKED'});
  assert.equal(gc.plan(store).candidates.length,0);gc.pin(store,'manual',null,true);
  const pendingFile=path.join(locks,'fixture.pending.json');fs.writeFileSync(pendingFile,JSON.stringify({runDir:'missing'}));
  assert.equal(gc.cleanup(store,null,{submit:true}).status,'blocked');fs.unlinkSync(pendingFile);
  const releaseLock=acquire(path.join(store,'.managed/store.lock'));try{assert.throws(()=>gc.cleanup(store,null,{submit:true}));}finally{releaseLock();}
  const preview=gc.cleanup(store,null);assert.equal(preview.status,'preview');assert.ok(fs.existsSync(path.join(store,'xhy-tools',candidate)));
  const cleaned=gc.cleanup(store,preview,{submit:true});assert.deepEqual(cleaned.deleted,[candidate]);assert.equal(fs.existsSync(path.join(store,'xhy-tools',candidate)),false);
  assert.equal(gc.cleanup(store,null,{submit:true}).deleted.length,0);
  gc.install(from,fromDigest,store);gc.install(to,toDigest,store);
  const {createRun}=require('../packages/core/runs/storage.cjs');
  const outer=path.join(tasks,'outer'),inner=path.join(outer,'inner');
  for(const [dir,digest]of [[outer,toDigest],[inner,fromDigest]]){
    const run=createRun(dir,{schemaVersion:1,capabilityId:'album.create',runId:path.basename(dir),records:[{}],steps:[{stepId:'s'}]},
      {status:'paused',steps:[{stepId:'s',status:'planned'}]});
    fs.writeFileSync(path.join(dir,'distribution.ref.json'),JSON.stringify({schemaVersion:1,contentHash:digest,runId:run.plan.runId,planHash:run.plan.planHash}));
  }
  const nested=gc.plan(store);assert.equal(nested.status,'planned');assert.deepEqual(nested.candidates,[]);
  assert.equal(nested.references.filter(r=>r.kind==='run').length,2);
  const outerRef=path.join(outer,'distribution.ref.json'),outerBytes=fs.readFileSync(outerRef);fs.unlinkSync(outerRef);
  const unbound=gc.plan(store);assert.equal(unbound.status,'blocked');
  assert.ok(unbound.references.some(r=>r.runRef===fs.realpathSync(inner)));
  fs.writeFileSync(outerRef,outerBytes);
  const run=await setup();fs.cpSync(run.opts.runDir,path.join(tasks,'completed'),{recursive:true});
  const held=gc.plan(store);assert.equal(held.status,'planned');assert.equal(held.candidates.length,0);
  assert.ok(held.references.some(r=>r.kind==='run'&&r.digests.length===2));
  const executed=gc.execute(store,toDigest,'xhy.cjs',['version']);assert.equal(executed.exitCode,0);
  assert.ok(gc.plan(store).references.some(r=>r.kind==='pin'&&r.key===executed.pin&&r.contentHash===toDigest));
  fs.mkdirSync(path.join(tasks,'unbound'));fs.writeFileSync(path.join(tasks,'unbound/plan.json'),'{}');assert.equal(gc.plan(store).status,'blocked');
  assert.throws(()=>gc.init(store,{runRoots:[tasks],resourceRoots:[locks]}),{code:'CLEANUP_BLOCKED'});
});

test('registering a partial next protocol leaves the existing recovery route usable',()=>{
  const {select,OLD,NEXT}=require('../packages/domain/album/recovery-protocol.cjs');
  const before={contracts:Object.fromEntries(OLD.map(id=>[id,{effect:'read',authKind:'admin'}])),contractHashes:Object.fromEntries(OLD.map(id=>[id,'unchanged']))};
  const after=structuredClone(before);after.contracts[NEXT[0]]={effect:'read',authKind:'admin'};
  assert.equal(select(before,after).adapterId,'album-readback-identity-v1');
  assert.throws(()=>select(before,after,'unknown'),{code:'RECOVERY_MAPPING_INVALID'});
  assert.throws(()=>select(before,after,'album-readback-query-v2'),{code:'RECOVERY_MAPPING_INVALID'});
});

test('installed article importer accepts a capture directory while task operations still require version references',()=>{
  const {spawnSync}=require('node:child_process');
  const capture=path.join(root,'capture');fs.mkdirSync(capture);
  const input=path.join(root,'capture-manifest.json'),out=path.join(root,'imported.json');
  fs.writeFileSync(input,JSON.stringify({schemaVersion:'1.0',stage:'content',status:'success',categories:[{status:'success',categoryIds:['8'],outerLinkOutput:'links.json',outerLinkCount:1}]}));
  fs.writeFileSync(path.join(capture,'links.json'),JSON.stringify([{id:'source1',title:'fixture',publishTime:'2026-10-22 00:00:00',url:'https://example.test/article'}]));
  const call=args=>spawnSync(process.execPath,[path.join(to,'article-cli.cjs'),...args],{encoding:'utf8',windowsHide:true});
  const imported=call(['import-manifest','--input',input,'--run-dir',capture,'--sh-id','701','--out',out]);
  assert.equal(imported.status,0,imported.stdout+imported.stderr);assert.equal(JSON.parse(imported.stdout).data.count,1);
  assert.equal(JSON.parse(fs.readFileSync(out)).articles.length,1);
  assert.deepEqual(fs.readdirSync(capture),['links.json']);
  for(const command of ['apply','resume','verify','reconcile','report']){
    const result=call([command,'--run-dir',capture,...(command==='apply'||command==='resume'?['--submit']:[]),...(command==='report'?['--out',path.join(root,'report.json')]:[])]);
    assert.equal(result.status,5,result.stdout+result.stderr);assert.equal(JSON.parse(result.stdout).error.code,'VERSION_MISMATCH');
  }
});
