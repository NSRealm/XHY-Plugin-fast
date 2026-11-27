#!/usr/bin/env node
'use strict';
// Reproducible offline exercise. Candidate directories are explicitly synthetic, never promoted.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const release=require('./distribution.cjs'),impact=require('./analyze-impact.cjs');
const retained=require('./retained-runtime.cjs');
const runner=require('../packages/domain/album/run.cjs');
const {openRun,writeNew}=require('../packages/core/runs/storage.cjs');
const {backend}=require('../tests/helpers/album-backend.cjs');
function canonical(v){return Array.isArray(v)?'['+v.map(canonical).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);}
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
function candidate(base, directory, mutate) {
  fs.cpSync(base,directory,{recursive:true,errorOnExist:true,force:false});
  mutate(directory);
  const file=path.join(directory,'distribution.manifest.json');
  const {contentHash:parentDigest,...manifest}=JSON.parse(fs.readFileSync(file));
  manifest.files=retained.inventory(directory);delete manifest.files['distribution.manifest.json'];
  const sources={};
  for(const [dest,src] of Object.entries(manifest.source.mapping)) sources[src]=manifest.files[dest];
  manifest.source={gitCommit:null,dirty:true,fixtureOnly:true,parentContentHash:parentDigest,
    files:sources,mapping:manifest.source.mapping,
    sourceTreeSha256:sha(canonical({files:sources,mapping:manifest.source.mapping})),
    note:'Synthetic sealed analysis input, not a tested or releasable distribution'};
  const contentHash=sha(canonical(manifest));
  fs.writeFileSync(file,JSON.stringify({...manifest,contentHash},null,2)+'\n');
  release.verify(directory,contentHash);
  return contentHash;
}
async function exercise(base, baseDigest, out) {
  release.verify(base,baseDigest);fs.mkdirSync(out);
  const candidateDir=path.join(out,'candidate-fixture');
  const candidateDigest=candidate(base,candidateDir,dir=>{
    const file=path.join(dir,'contracts/catalog.json'),catalog=JSON.parse(fs.readFileSync(file));
    const old=JSON.parse(fs.readFileSync(path.join(dir,'contracts/endpoints/admin.album.detail.v1.json')));
    const ref='endpoints/admin.album.detail.v2.json';
    fs.writeFileSync(path.join(dir,'contracts',ref),JSON.stringify({...old,contractId:'admin.album.detail.v2'},null,2));
    catalog.contractFiles.push(ref);
    catalog.bindings['admin.album.detail.v2']={adapterId:'album-create-v1',adapterVersion:'0.3.0'};
    const cap=catalog.capabilities.find(c=>c.capabilityId==='album.create');
    cap.contractIds=cap.contractIds.map(id=>id===old.contractId?'admin.album.detail.v2':id);cap.lifecycle='candidate';
    fs.writeFileSync(file,JSON.stringify(catalog,null,2));
    const manifestFile=path.join(dir,'distribution.manifest.json'),m=JSON.parse(fs.readFileSync(manifestFile));
    m.source.mapping['contracts/'+ref]='contracts/'+ref;
    fs.writeFileSync(manifestFile,JSON.stringify(m));
  });
  const invalidDir=path.join(out,'immutable-mutation-fixture');
  const invalidDigest=candidate(base,invalidDir,dir=>{
    const file=path.join(dir,'contracts/schemas/album-detail.input.json'),schema=JSON.parse(fs.readFileSync(file));
    schema.description='Synthetic schema mutation of an existing revision; must be blocked.';
    fs.writeFileSync(file,JSON.stringify(schema,null,2));
  });
  const make=async(name,shId)=>{
    const server=backend(),directory=path.join(out,name),session={shId,branchId:'0',adminId:'9',token:'synthetic',zToken:'synthetic',version:'test'};
    const deps={load:()=>session,fetcher:server.fetcher,resourceRoot:path.join(out,'locks')};
    await runner.preview({target:{shId},args:{title:name,publishTime:'2026-10-21',images:['https://example.test/a.jpg','https://example.test/b.jpg']}},directory,deps);
    const run=openRun(directory);writeNew(path.join(directory,'distribution.ref.json'),{schemaVersion:1,contentHash:baseDigest,runId:run.plan.runId,planHash:run.plan.planHash});
    return {directory,server,deps};
  };
  const paused=await make('paused-run','701');
  await assert.rejects(runner.operate(paused.directory,'apply',{...paused.deps,afterStep:()=>{throw Error('synthetic interruption');}}));
  const unknown=await make('unknown-run','702');unknown.server.state.failPhoto=true;
  await assert.rejects(runner.operate(unknown.directory,'apply',unknown.deps));
  const runs=[paused,unknown], before=runs.map(r=>({journal:sha(fs.readFileSync(path.join(r.directory,'events.jsonl'))),writes:r.server.state.writes.length,reads:r.server.state.reads.length}));
  const reports={};
  for(const [name,dir,digest] of [['unchanged',base,baseDigest],['candidate',candidateDir,candidateDigest],['immutable-mutation',invalidDir,invalidDigest]]){
    reports[name]=impact.analyze({base,baseDigest,candidate:dir,candidateDigest:digest,runDirs:runs.map(r=>r.directory)});
    writeNew(path.join(out,name+'-report.json'),reports[name]);
  }
  assert.equal(reports.unchanged.incompatibleOpenRuns.length,0);
  assert.equal(reports.candidate.incompatibleOpenRuns.length,2);
  assert.equal(reports.candidate.releaseDecision,'blocked');
  assert.equal(reports.candidate.blockers.some(b=>b.code==='IMMUTABLE_CONTRACT_CHANGED'),false);
  assert.equal(reports['immutable-mutation'].blockers.some(b=>b.code==='IMMUTABLE_CONTRACT_CHANGED'),true);
  for(const [i,r] of runs.entries()){
    assert.equal(sha(fs.readFileSync(path.join(r.directory,'events.jsonl'))),before[i].journal);
    assert.equal(r.server.state.writes.length,before[i].writes);assert.equal(r.server.state.reads.length,before[i].reads);
  }
  assert.equal((await runner.operate(paused.directory,'resume',paused.deps)).status,'completed');
  assert.equal(paused.server.state.writes.length,3);
  await runner.operate(paused.directory,'resume',paused.deps);assert.equal(paused.server.state.writes.length,3);
  assert.equal((await runner.operate(unknown.directory,'resume',unknown.deps)).status,'unknown');
  assert.equal(unknown.server.state.writes.length,1);
  release.verify(base,baseDigest);
  const summary={status:'passed',mode:'offline-synthetic',baseDigest,candidateDigest,invalidDigest,
    candidatePromotion:false,analysisNetworkCalls:0,analysisTaskMutations:0,resumedWrites:3,unknownWrites:1,
    checks:['verified-bundles','candidate-revision-retains-old-contract','immutable-schema-mutation-blocked','exact-distribution-pin','analysis-preserves-journal','original-resume-only-unsent','unknown-no-replay']};
  writeNew(path.join(out,'summary.json'),summary);return summary;
}
if(require.main===module)exercise(...process.argv.slice(2)).then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={exercise};
