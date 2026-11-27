#!/usr/bin/env node
'use strict';
// Explicit offline acceptance against an already sealed, operator-selected snapshot.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process'),{createRequire}=require('node:module');
const runtime=require('./retained-runtime.cjs');
async function exercise(directory, expected) {
  const selected=runtime.verify(directory,expected), root=selected.directory;
  const req=createRequire(path.join(root,'package.json'));
  for(const name of ['ajv','lossless-json','parse5','patchright','cos-nodejs-sdk-v5']) {
    assert.ok(req.resolve(name).startsWith(root+path.sep),'dependency escaped snapshot'); req(name);
  }
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-recovery-'));
  try {
    const index=path.join(temporary,'index');runtime.register(root,expected,index);
    assert.equal(runtime.resolve(index,expected).directory,root);
    const candidate=path.join(temporary,'candidate');fs.cpSync(root,candidate,{recursive:true});
    fs.appendFileSync(path.join(candidate,'packages/domain/album/run.cjs'),'\n// synthetic next revision\n');
    assert.throws(()=>runtime.verify(candidate,expected),{code:'VERSION_MISMATCH'});
    const runner=req('./packages/domain/album/run.cjs'),next=require(path.join(candidate,'packages/domain/album/run.cjs'));
    const {backend}=req('./tests/helpers/album-backend.cjs');
    const session={shId:'701',branchId:'0',adminId:'9',token:'synthetic',zToken:'synthetic',version:'test'};
    const input={target:{shId:'701'},identity:{branchId:'0',adminId:'9'},args:{title:'synthetic-retention',publishTime:'2026-10-21',images:['https://example.test/a.jpg','https://example.test/b.jpg']}};
    const b=backend(),dir=path.join(temporary,'run'),deps={load:()=>session,fetcher:b.fetcher,resourceRoot:path.join(temporary,'locks')};
    await runner.preview(input,dir,deps);
    runtime.bindRun(index,expected,dir);
    await assert.rejects(runner.operate(dir,'apply',{...deps,afterStep:()=>{throw Error('synthetic stop');}}),/synthetic stop/);
    assert.equal(b.state.writes.length,1);
    const networkBefore=b.state.reads.length;
    await assert.rejects(next.operate(dir,'resume',deps),{code:'VERSION_MISMATCH'});
    assert.equal(b.state.writes.length,1);assert.equal(b.state.reads.length,networkBefore);
    // Resolve exact retained version, then use its original implementation. No mapping to new code.
    const restored=runtime.resolveRun(index,dir);
    const original=require(path.join(restored.directory,'packages/domain/album/run.cjs'));
    assert.equal((await original.operate(dir,'resume',deps)).status,'completed');
    assert.equal(b.state.writes.length,3);
    await original.operate(dir,'verify',deps);await original.operate(dir,'resume',deps);assert.equal(b.state.writes.length,3);
    // Different installation path/process, same association, different administrator: same lock namespace.
    const contender=path.join(temporary,'contender');
    await next.preview({...input,identity:{branchId:'0',adminId:'10'},args:{...input.args,title:'other-identity'}},contender,{...deps,load:()=>({...session,adminId:'10'})});
    const gate=req('./packages/core/runs/locks.cjs').resource('701',deps.resourceRoot),release=gate.acquire();
    try {
      const child=spawnSync(process.execPath,['-e',`const runner=require(${JSON.stringify(path.join(candidate,'packages/domain/album/run.cjs'))});runner.operate(process.argv[1],'apply',{resourceRoot:process.argv[2],load:()=>{throw Error('unexpected identity access')},fetcher:()=>{throw Error('unexpected network')}}).then(()=>process.exit(2)).catch(e=>process.exit(e.code==='RUN_LOCKED'?0:3));`,contender,deps.resourceRoot],
        {cwd:temporary,env:{...process.env,NODE_PATH:'',NODE_OPTIONS:''},windowsHide:true,encoding:'utf8'});
      assert.equal(child.status,0,child.stderr);
    } finally { release(); }
    const lost=backend(),unknown=path.join(temporary,'unknown');lost.state.failPhoto=true;
    const lostDeps={...deps,fetcher:lost.fetcher};
    await original.preview(input,unknown,lostDeps);
    await assert.rejects(original.operate(unknown,'apply',lostDeps));
    assert.equal((await original.operate(unknown,'reconcile',lostDeps)).status,'unknown');
    assert.equal((await original.operate(unknown,'resume',lostDeps)).status,'unknown');
    assert.equal(lost.state.writes.length,1);
    const other=path.join(temporary,'other'),otherDeps={...lostDeps,load:()=>({...session,adminId:'10'})};
    await original.preview({...input,identity:{branchId:'0',adminId:'10'}},other,otherDeps);
    await assert.rejects(original.operate(other,'apply',otherDeps),{code:'RESOURCE_UNRESOLVED'});
    assert.equal(lost.state.writes.length,1);
    runtime.verify(root,expected);
    const refFile=path.join(dir,'runtime.ref.json'),ref=JSON.parse(fs.readFileSync(refFile));
    fs.writeFileSync(refFile,JSON.stringify({...ref,runId:'another-task'}));
    assert.throws(()=>runtime.resolveRun(index,dir),{code:'VERSION_MISMATCH'});
    return {status:'passed',mode:'offline-synthetic',...selected,restoredWrites:3,unknownWrites:1,
      checks:['own-dependencies','exact-version','changed-version-zero-network','resume-only-unsent','verify-no-replay','cross-install-process-lock','unknown-blocks-other-identity']};
  } finally {
    // temporary is created by mkdtemp above and never taken from external input.
    fs.rmSync(temporary,{recursive:true,force:true});
  }
}
if(require.main===module)exercise(process.argv[2],process.argv[3]).then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={exercise};
