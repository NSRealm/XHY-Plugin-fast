'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {main}=require('../xhy.cjs'),{execute}=require('../packages/core/cli-result.cjs');
const Ajv=require('ajv/dist/2020').default,validate=new Ajv({strict:true}).compile(require('../contracts/cli-result.schema.json'));
const {backend}=require('./helpers/album-backend.cjs');
const session={shId:'701',branchId:'0',adminId:'9',token:'synthetic',zToken:'synthetic',version:'test'};
function check(body){assert.ok(validate(body),JSON.stringify(validate.errors));}
test('public command JSON validates; evidence references capability; errors stay structured on stdout',async()=>{
 for(const argv of [['help'],['version'],['capability','list'],['catalog','validate'],['evidence','show','ev-person.list-source']]){
  const r=await execute(main,argv);check(r.body);assert.equal(r.exitCode,0);
  if(argv[0]==='evidence')assert.deepEqual(r.body.data.capabilityIds,['person.list']);
 }
 const r=spawnSync(process.execPath,[path.join(__dirname,'../xhy.cjs'),'evidence','show','missing'],{encoding:'utf8',windowsHide:true});
 assert.equal(r.status,1);assert.equal(r.stderr,'');check(JSON.parse(r.stdout));assert.equal(JSON.parse(r.stdout).error.code,'INVALID_INPUT');
});
test('authentication, contract and version errors use public exit codes without exposing raw messages',async()=>{
 for(const [code,expected] of [['AUTH_EXPIRED',3],['CONTRACT_DRIFT',5],['CONTRACT_UNRESOLVED',5],['VERSION_MISMATCH',5],['NETWORK_UNKNOWN',4],['BUSINESS_REJECTED',1]]){
  const r=await execute(async()=>{throw Object.assign(Error('token=synthetic-secret'),{code});},['operation','read','person.list']);
  check(r.body);assert.equal(r.exitCode,expected);assert.ok(!JSON.stringify(r.body).includes('synthetic-secret'));
 }
});
test('preview and unknown receipts have per-step outcomes; status query returns zero without changing unknown',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'public-cli-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const input=path.join(root,'input.json'),dir=path.join(root,'run');
 fs.writeFileSync(input,JSON.stringify({target:{shId:'701'},identity:{branchId:'0',adminId:'9'},args:{title:'synthetic-public',publishTime:'2026-10-21',images:['https://example.test/a.jpg']}}));
 const b=backend(),deps={referenceIndex:path.join(root,'references'),load:()=>session,fetcher:b.fetcher,resourceRoot:path.join(root,'locks')};
 const p=await execute(main,['operation','preview','album.create','--input',input,'--run-dir',dir],deps);
 check(p.body);assert.equal(p.body.writeOutcome,'not-sent');assert.equal(p.body.steps.length,2);assert.equal(b.state.writes.length,0);
 b.state.failPhoto=true;
 const u=await execute(main,['operation','apply','--run-dir',dir,'--submit'],deps);
 check(u.body);assert.equal(u.exitCode,4);assert.equal(u.body.status,'unknown');assert.equal(u.body.steps[0].writeOutcome,'unknown');
 const s=await execute(main,['run','status','--run-dir',dir],deps);check(s.body);assert.equal(s.exitCode,0);assert.equal(s.body.status,'unknown');
 const local=await execute(main,['run','resume','--run-dir',dir],deps);assert.equal(local.exitCode,0);assert.equal(b.state.writes.length,1);
 const v=await execute(main,['run','verify','--run-dir',dir],deps);assert.equal(v.exitCode,4);assert.equal(b.state.writes.length,1);
 const {openRun}=require('../packages/core/runs/storage.cjs'),run=openRun(dir);
 const ref=path.join(dir,'distribution.ref.json');
 fs.writeFileSync(ref,JSON.stringify({schemaVersion:1,contentHash:'a'.repeat(64),runId:run.plan.runId,planHash:run.plan.planHash}));
 const {checkRunVersion}=require('../packages/core/cli-result.cjs');
 checkRunVersion(dir,'a'.repeat(64));assert.throws(()=>checkRunVersion(dir,'b'.repeat(64)),{code:'VERSION_MISMATCH'});
 fs.writeFileSync(ref,JSON.stringify({schemaVersion:1,contentHash:'a'.repeat(64),runId:'wrong',planHash:run.plan.planHash}));
 assert.throws(()=>checkRunVersion(dir,'a'.repeat(64)),{code:'VERSION_MISMATCH'});
});
