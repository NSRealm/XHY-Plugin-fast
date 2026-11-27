'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process'),xhy=require('../xhy.cjs'),adapter=require('../article-convert/cli.cjs'),cli=require('../packages/core/cli-result.cjs');
const Ajv=require('ajv/dist/2020').default,valid=new Ajv({strict:true}).compile(require('../contracts/cli-result.schema.json'));
const check=b=>assert.ok(valid(b),JSON.stringify(valid.errors));
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'article-cli-map-'));t.after(()=>{assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('article-cli-map-'));fs.rmSync(dir,{recursive:true,force:true});});return dir;}

test('article group forwards the same help and validates options without credentials or network',async()=>{
 assert.deepEqual(await xhy.main(['article-convert','help']),await adapter.main(['help']));
 assert.match((await xhy.main(['help'])).help,/xhy\.cjs article-convert help/);
 for(const args of [['help'],['prepare','--submit'],['status','--framework','missing'],['unknown']]){
  const r=spawnSync(process.execPath,['--require',path.join(__dirname,'helpers/offline-cli-guard.cjs'),path.join(__dirname,'../xhy.cjs'),'article-convert',...args],{encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(r.stderr,'');const body=JSON.parse(r.stdout);check(body);assert.equal(r.status,args[0]==='help'?0:1);
  assert.equal(body.effect,'none');assert.equal(body.writeOutcome,'not-applicable');if(r.status)assert.equal(body.error.requestSent,false);
 }
});

test('root preparation preserves exact request bytes, metadata, partial acceptance and no-overwrite behavior',async t=>{
 const dir=fixture(t),input=path.join(dir,'input.json'),args=['prepare','--input',input,'--sh-id','90071992547409931230','--category-id','90071992547409931231','--branch-id','0','--publication','published'];
 fs.writeFileSync(input,JSON.stringify([{url:'https://example.test/article',title:'合成文章',content:'<p>正文</p>'}]));
 fs.writeFileSync(path.join(dir,'input.errors.json'),'[{"message":"synthetic partial"}]');
 const blocked=await cli.execute(xhy.main,['article-convert',...args,'--out-dir',path.join(dir,'blocked')]);check(blocked.body);assert.equal(blocked.exitCode,1);assert.equal(fs.existsSync(path.join(dir,'blocked')),false);
 const direct=path.join(dir,'direct'),mapped=path.join(dir,'mapped');await adapter.main([...args,'--accept-partial','--out-dir',direct]);
 const result=await cli.execute(xhy.main,['article-convert',...args,'--accept-partial','--out-dir',mapped],{load:()=>assert.fail('No authentication')});
 check(result.body);assert.equal(result.exitCode,0);assert.equal(result.body.runtimeStatus,'prepared');assert.equal(result.body.data.executionStarted,false);
 assert.deepEqual(result.body.artifacts,[{kind:'report',path:path.join(mapped,'request.json')}]);
 for(const name of ['input.json','profile.json','request.json'])assert.deepEqual(fs.readFileSync(path.join(direct,name)),fs.readFileSync(path.join(mapped,name)));
 const before=fs.readFileSync(path.join(mapped,'input.json'));const again=await cli.execute(xhy.main,['article-convert',...args,'--accept-partial','--out-dir',mapped]);assert.equal(again.exitCode,1);assert.deepEqual(fs.readFileSync(path.join(mapped,'input.json')),before);
});

test('framework states keep acceptance uncertainty, review requirements and status-query exit semantics',async()=>{
 for(const [command,value,expected,code,runtime]of[
  ['submit',{acceptance:'accepted',state:{status:'running'}},'completed',0,'running'],
  ['submit',{acceptance:'unknown',state:{status:'acceptance-unknown'}},'unknown',4,'acceptance-unknown'],
  ['submit',{acceptance:'accepted',startup:'unknown',state:{status:'running'}},'unknown',4,'running'],
  ['status',{status:'acceptance-unknown'},'unknown',0,'acceptance-unknown'],
  ['status',{status:'needsReview'},'needs-attention',0,'needsReview'],
  ['status',{status:'failed'},'needs-attention',0,'failed'],
  ['reconcile',{status:'needsReview'},'needs-attention',1,'needsReview'],
  ['reconcile',{status:'completed',cleanupStatus:'unknown'},'needs-attention',1,'completed'],
  ['reconcile',{status:'completed',cleanupStatus:'verified',unresolvedEffects:1},'needs-attention',1,'completed'],
  ['reconcile',{status:'completed',cleanupStatus:'verified',unresolvedEffects:0},'completed',0,'completed'],
  ['cancel',{status:'cancelled',cleanupStatus:'verified'},'needs-attention',0,'cancelled'],
  ['cancel',{status:'cancelled',cleanupStatus:'unknown'},'needs-attention',1,'cancelled'],
  ['cancel',{taskId:'local-task',cancellation:'requested'},'completed',0,'cancellation-requested'],
  ['status',{status:'cancelled'},'needs-attention',0,'cancelled']
 ]){
  const r=await cli.execute(async()=>value,['article-convert',command]);check(r.body);assert.equal(r.body.status,expected);assert.equal(r.exitCode,code);assert.equal(r.body.runtimeStatus,runtime);assert.equal(r.body.data,value);
  assert.deepEqual(r.body.steps,[]);assert.equal(r.body.aggregation.possiblySent,0);assert.equal(r.body.writeOutcome,'not-applicable');
 }
});

test('root article errors stay redacted and keep version exit codes without inventing task receipts',async()=>{
 for(const [code,exit]of[['INPUT_INVALID',1],['VERSION_MISMATCH',5]]){
  const r=await cli.execute(async()=>{throw Object.assign(Error('synthetic-private-message'),{code});},['article-convert','export','--run-dir','untrusted']);
  check(r.body);assert.equal(r.exitCode,exit);assert.equal(r.body.error.requestSent,false);assert.equal(JSON.stringify(r.body).includes('synthetic-private-message'),false);assert.deepEqual(r.body.artifacts,[]);
 }
});

test('an incomplete article installation reports its version error even when the normalizer is missing',async()=>{
 const Module=require('node:module'),original=Module._load;
 Module._load=function(name,...args){if(name==='../../scripts/article-convert-entry.cjs')assert.fail('An integrity error must not load the missing normalizer');return original.call(this,name,...args);};
 try{const result=await cli.execute(async()=>{throw Object.assign(Error('synthetic missing file'),{code:'VERSION_MISMATCH'});},['article-convert','prepare']);check(result.body);assert.equal(result.exitCode,5);assert.equal(result.body.error.code,'VERSION_MISMATCH');assert.equal(result.body.status,'blocked');assert.equal(result.body.error.requestSent,false);}
 finally{Module._load=original;}
});
