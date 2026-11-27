import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { createHash,randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const app=fs.realpathSync(process.env.XHY_ARTICLE_PACKAGE),framework=fs.realpathSync(process.env.XHY_ARTICLE_FRAMEWORK);
const load=p=>import(pathToFileURL(path.join(framework,p)).href);
const {ModuleStore}=await load('dist/packages/registry/store.js');
const {submitTask,taskStatus,loadPlan,cancelTask}=await load('dist/packages/supervisor/tasks.js');
const {reconcileTask}=await load('dist/packages/supervisor/reconcile.js');
const {prepareWorkflow,launchWorkflow,workflowStatus}=await load('dist/packages/workflow/index.js');
const {readJournal}=await load('dist/packages/persistence/journal.js');
const {processIdentity}=await load('dist/packages/windows-process/index.js');
const {checkPython}=await load('scripts/python-lock.mjs');
const python=checkPython().executable,adapter=createRequire(import.meta.url)(path.join(app,'article-convert/cli.cjs'));
const legacy=path.resolve(process.env.XHY_ARTICLE_LEGACY);
const ID='article.wechat-input',sha=b=>createHash('sha256').update(b).digest('hex');
const json=(f,v)=>fs.writeFileSync(f,JSON.stringify(v,null,2)+'\n',{flag:'wx'});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const record=(mid='1')=>({url:'https://mp.weixin.qq.com/s?__biz=synthetic&mid='+mid+'&idx=1&sn=ignored#part',title:' 标题 中文 ',content:'<p>正文 &amp; 内容</p>\r\n',publishTime:'2026-11-01',oldHtmlId:'old',thumbImg:'https://127.0.0.1:9/no-download'});
const value=(records=[record()])=>({records,shId:'90071992547409931230',categoryIds:['90071992547409931231'],identity:{branchId:'90071992547409931232',adminId:'90071992547409931233'},publication:'draft',partial:false,acceptPartial:false});
function cli(args,cwd){const r=spawnSync(process.execPath,[path.join(app,'article-convert-cli.cjs'),...args],{cwd,encoding:'utf8',windowsHide:true,timeout:30000,env:{...process.env,NODE_PATH:'',NODE_OPTIONS:'',PYTHONPATH:''}});assert.equal(r.status,0,r.stderr||String(r.error));return JSON.parse(r.stdout)}
async function wait(fn,predicate,timeout=30000){let last;const until=Date.now()+timeout;do{last=await fn();if(predicate(last))return last;await delay(40)}while(Date.now()<until);assert.fail('Timed out: '+JSON.stringify(last))}
async function done(task){let state=await wait(()=>taskStatus(task.directory),s=>!['running','acceptance-unknown'].includes(s.status));if(state.supervisorPid)await wait(()=>processIdentity(state.supervisorPid,state.supervisorTicks),p=>p.state==='exited');return taskStatus(task.directory)}
function tree(dir){const files={};function walk(at){for(const d of fs.readdirSync(at,{withFileTypes:true})){const f=path.join(at,d.name);if(d.isDirectory())walk(f);else files[path.relative(dir,f).replaceAll('\\','/')]=sha(fs.readFileSync(f))}}walk(dir);return files}
async function fixture(t,change){
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-article-module-')),tasks=[],flows=[];
 const module=path.join(cwd,'module');fs.cpSync(path.join(app,'article-convert/module'),module,{recursive:true});if(change)change(module);
 const store=new ModuleStore(path.join(cwd,'store'));store.initialize();const installation=store.install(module,{executable:python});
 const profile=path.join(cwd,'profile.json');json(profile,{schemaVersion:1,id:'article-test',modules:[{id:ID,version:'1.0.0',config:{}}],bindings:{}});
 t.after(async()=>{
  for(const task of tasks){try{const state=taskStatus(task.directory);if(state.status==='running')await cancelTask(task.directory);await done(task)}catch{}}
  for(const flow of flows){try{const state=workflowStatus(flow);if(state.supervisorPid)await wait(()=>processIdentity(state.supervisorPid,state.supervisorTicks),p=>p.state==='exited')}catch{}}
  assert.equal(path.dirname(path.resolve(cwd)),path.resolve(os.tmpdir()));assert.ok(path.basename(cwd).startsWith('xhy-article-module-'));fs.rmSync(cwd,{recursive:true,force:true,maxRetries:20,retryDelay:100});
 });
 const start=async(input=value(),extra={})=>{const id=randomUUID(),file=path.join(cwd,id+'.json');json(file,input);const directory=path.join(cwd,'task-'+id),options={store:store.root,profile,input:file,module:ID,operation:'convert',runDir:directory,submissionId:id,...extra};const task={directory:options.runDir,options};const accepted=await submitTask(options);assert.equal(accepted.acceptance,'accepted');tasks.push(task);return task};
 return{cwd,module,store,profile,installation,tasks,flows,start};
}
function good(task,state){assert.equal(state.status,'completed',JSON.stringify(state));assert.equal(state.cleanupStatus,'verified');assert.equal(state.unresolvedEffects,0);assert.equal(state.effects.length,0);assert.equal(state.output.count+1,state.artifacts.length);assert.ok(state.progressCount>=3);assert.equal(readJournal(task.directory,loadPlan(task.directory)).events.filter(e=>e.type==='attempt.started').length,1)}

test('article module real CLI delivers exactly the legacy JSON and HTML while keeping long IDs and original timestamps',{timeout:60000},async t=>{
 const f=await fixture(t),input=path.join(f.cwd,'articles.json');json(input,[record('1'),{...record('2'),publishTime:'2026-11-01 09:12:34'}]);
 const request=path.join(f.cwd,'request'),store=path.join(f.cwd,'cli-store');
 const prepared=cli(['prepare','--input',input,'--sh-id',value().shId,'--category-id',value().categoryIds[0],'--branch-id',value().identity.branchId,'--admin-id',value().identity.adminId,'--out-dir',request],f.cwd);assert.equal(prepared.executionStarted,false);
 cli(['install','--framework',framework,'--store',store,'--python',python],f.cwd);
 const directory=path.join(f.cwd,'cli-task'),args=['submit','--framework',framework,'--store',store,'--request',request,'--run-dir',directory,'--submission-id','cli-one'];
 const accepted=cli(args,f.cwd),task={directory};f.tasks.push(task);const state=await done(task);good(task,state);
 assert.equal(cli(args,f.cwd).taskId,accepted.taskId);
 const out=path.join(f.cwd,'export');cli(['export','--framework',framework,'--run-dir',directory,'--out-dir',out],f.cwd);
 const old=path.join(f.cwd,'old'),r=spawnSync(python,['-I','-S','-B',legacy,'--input',input,'--out-dir',old,'--sh-id',value().shId,'--category-id',value().categoryIds[0],'--branch-id',value().identity.branchId,'--admin-id',value().identity.adminId],{cwd:f.cwd,encoding:'utf8',windowsHide:true,timeout:30000});assert.equal(r.status,0,r.stderr);assert.deepEqual(tree(out),tree(old));
 assert.equal(cli(['status','--framework',framework,'--run-dir',directory],f.cwd).status,'completed');assert.equal(cli(['reconcile','--framework',framework,'--run-dir',directory],f.cwd).recovery.sentRequests,0);
 t.diagnostic(JSON.stringify({taskId:accepted.taskId,files:tree(out),inputIdentity:state.output.count,networkServiceGrants:loadPlan(directory).services||[]}));
});

test('article module independent invocation and a Python-to-Node workflow produce the same committed conversion',{timeout:60000},async t=>{
 const f=await fixture(t),direct=await f.start(),expected=await done(direct);good(direct,expected);
 const observer=path.join(f.cwd,'summary');fs.mkdirSync(observer);json(path.join(observer,'module.json'),{manifestVersion:1,id:'synthetic.article-summary',version:'1.0.0',hostApi:'^1.0.0',kind:'business',runtime:{kind:'node',entry:'worker.mjs'},provides:[],requires:[],operations:[{id:'summarize',inputSchema:'value.json',outputSchema:'value.json',effect:'none',identityType:'none',resourceScopes:[],retryPolicy:'never'}],contributes:[],limits:{timeoutMs:20000,memoryMiB:512,maxProcesses:4,maxParallel:1},tests:{entry:'worker.mjs'}});
 const output=JSON.parse(fs.readFileSync(path.join(f.module,'output.json'))),countSchema={type:'object',additionalProperties:false,required:['count'],properties:{count:output.properties.count}};
 json(path.join(observer,'value.json'),countSchema);fs.writeFileSync(path.join(observer,'worker.mjs'),'export async function summarize(value,config,context){await context.progress(1,1);return value;}');f.store.install(observer);
 const profile=path.join(f.cwd,'workflow-profile.json');json(profile,{schemaVersion:1,id:'article-workflow',modules:[{id:ID,version:'1.0.0',config:{}},{id:'synthetic.article-summary',version:'1.0.0',config:{}}],bindings:{}});
 const inputSchema=JSON.parse(fs.readFileSync(path.join(f.module,'input.json'))),workflow=path.join(f.cwd,'workflow.json'),input=path.join(f.cwd,'workflow-input.json'),directory=path.join(f.cwd,'workflow');json(input,value());
 json(workflow,{schemaVersion:1,id:'article-pilot',maxParallel:2,failurePolicy:'continueIndependent',inputSchema,outputSchema:output,nodes:[
  {id:'convert',select:{module:ID,operation:'convert'},needs:[],inputs:Object.fromEntries(inputSchema.required.map(k=>[k,{input:'/'+k}]))},
  {id:'summary',select:{module:'synthetic.article-summary',operation:'summarize'},needs:['convert'],inputs:{count:{node:'convert',path:'/count'}}}
 ],outputs:Object.fromEntries(output.required.map(k=>[k,{node:'convert',path:'/'+k}]))});
 await prepareWorkflow({store:f.store.root,profile,workflow,input,runDir:directory});f.flows.push(directory);await launchWorkflow(directory,'start');
 const state=await wait(()=>workflowStatus(directory),s=>s.status!=='running');assert.equal(state.status,'completed',JSON.stringify(state));assert.deepEqual(JSON.parse(JSON.stringify(state.output)),expected.output);
 const child={directory:path.join(directory,'nodes/n-convert')};f.tasks.push(child);good(child,await done(child));assert.equal(state.nodes.find(n=>n.id==='summary').status,'completed');
 const out=path.join(f.cwd,'flow-export');assert.equal((await adapter.main(['export','--framework',framework,'--run-dir',child.directory,'--out-dir',out])).count,1);
});

test('article module rejects duplicate sources and invalid dates before committing any artifact',{timeout:60000},async t=>{
 const f=await fixture(t);for(const records of [[record(),{...record(),url:record().url.replace('sn=ignored','sn=other')}],[{...record(),publishTime:'2026-02-30'}],[{...record(),title:'   '}]]){
  const task=await f.start(value(records)),state=await done(task);assert.equal(state.status,'failed');assert.equal(state.artifacts.length,0);assert.equal(state.output,null);
  await assert.rejects(adapter.main(['export','--framework',framework,'--run-dir',task.directory,'--out-dir',path.join(f.cwd,randomUUID())]),/完成任务/);
 }
});

test('article module enforces partial acceptance inside the worker and preserves accepted provenance',{timeout:60000},async t=>{
 const f=await fixture(t),bad=await f.start({...value(),partial:true}),failed=await done(bad);assert.equal(failed.status,'failed');assert.equal(failed.artifacts.length,0);
 const task=await f.start({...value(),partial:true,acceptPartial:true}),state=await done(task);good(task,state);const out=path.join(f.cwd,'partial');
 const exported=await adapter.main(['export','--framework',framework,'--run-dir',task.directory,'--out-dir',out]);assert.equal(exported.acceptedPartialCrawl,true);
 assert.equal(JSON.parse(fs.readFileSync(path.join(out,'articles.json'))).articles[0].provenance.acceptedPartialCrawl,true);
});

test('article module schema rejects over-budget counts and numeric identifiers without accepting a task',{timeout:30000},async t=>{
 const f=await fixture(t);for(const v of [{...value(),records:Array(16).fill(record())},{...value(),shId:123},{...value(),records:[{...record(),oldHtmlId:123}]}]){
  const runDir=path.join(f.cwd,randomUUID());await assert.rejects(f.start(v,{runDir}),e=>e.code==='inputInvalid');assert.equal(fs.existsSync(path.join(runDir,'plan.json')),false);
 }
});

test('article module frozen request and installed code survive source edits without rerunning a completed task',{timeout:45000},async t=>{
 const f=await fixture(t),task=await f.start(),state=await done(task);good(task,state);
 fs.writeFileSync(path.join(f.module,'worker.py'),'raise RuntimeError("changed source")');
 assert.equal((await submitTask(task.options)).taskId,state.taskId);const after=await reconcileTask(task.directory);assert.equal(after.recovery.sentRequests,0);assert.equal(after.status,'completed');
 assert.deepEqual(after.artifacts,state.artifacts);assert.equal(readJournal(task.directory,loadPlan(task.directory)).events.filter(e=>e.type==='attempt.started').length,1);
});

test('article module missing prepacked Python dependency fails alone while two intact calls retain their artifacts',{timeout:60000},async t=>{
 const f=await fixture(t),broken=path.join(f.cwd,'broken');fs.cpSync(f.module,broken,{recursive:true});fs.unlinkSync(path.join(broken,'conversion.py'));
 const mf=JSON.parse(fs.readFileSync(path.join(broken,'module.json')));mf.id='article.missing';fs.writeFileSync(path.join(broken,'module.json'),JSON.stringify(mf));f.store.install(broken,{executable:python});
 const profile=path.join(f.cwd,'broken-profile.json');json(profile,{schemaVersion:1,id:'broken',modules:[{id:mf.id,version:'1.0.0',config:{}}],bindings:{}});
 const tasks=await Promise.all([f.start(),f.start(value([record('2')])),f.start(value(),{module:mf.id,profile})]);const states=await Promise.all(tasks.map(done));
 good(tasks[0],states[0]);good(tasks[1],states[1]);assert.equal(states[2].status,'failed');assert.equal(states[2].artifacts.length,0);
});

test('article module cancellation after one real artifact never publishes a partial export or restarts the worker',{timeout:60000},async t=>{
 const f=await fixture(t,module=>{const file=path.join(module,'worker.py');fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('        files.append(', '        if index == 1:\n            __import__("time").sleep(120)\n        files.append('))});
 const task=await f.start();await wait(()=>readJournal(task.directory,loadPlan(task.directory)).events,events=>events.filter(e=>e.type==='artifact.committed').length===1);assert.equal(taskStatus(task.directory).status,'running');
 await cancelTask(task.directory);const state=await done(task);assert.equal(state.status,'cancelled');assert.equal(state.artifacts.length,1);assert.equal(state.output,null);
 const out=path.join(f.cwd,'must-not-publish');await assert.rejects(adapter.main(['export','--framework',framework,'--run-dir',task.directory,'--out-dir',out]),/完成任务/);assert.equal(fs.existsSync(out),false);
 const recovered=await reconcileTask(task.directory);assert.equal(recovered.status,'cancelled');assert.equal(recovered.recovery.sentRequests,0);assert.equal(readJournal(task.directory,loadPlan(task.directory)).events.filter(e=>e.type==='attempt.started').length,1);
});

test('article module artifact corruption is detected again at export and retains the original completed journal',{timeout:45000},async t=>{
 const f=await fixture(t),task=await f.start(),state=await done(task);good(task,state);const file=path.join(task.directory,'artifacts',state.artifacts[0].artifactId),original=fs.readFileSync(file),events=readJournal(task.directory,loadPlan(task.directory)).events.length;
 fs.writeFileSync(file,Buffer.alloc(original.length,120));const out=path.join(f.cwd,'corrupt-export');await assert.rejects(adapter.main(['export','--framework',framework,'--run-dir',task.directory,'--out-dir',out]));assert.equal(fs.existsSync(out),false);assert.equal(taskStatus(task.directory).status,'needsReview');assert.equal(readJournal(task.directory,loadPlan(task.directory)).events.length,events);
 fs.writeFileSync(file,original);assert.equal((await adapter.main(['export','--framework',framework,'--run-dir',task.directory,'--out-dir',path.join(f.cwd,'restored-export')])).status,'exported');
});

test('article module copied converter has the declared origin bytes and runs its self-test with no site packages',()=>{
 const source=JSON.parse(fs.readFileSync(path.join(app,'article-convert/module/source.json'))),copy=fs.readFileSync(path.join(app,'article-convert/module/conversion.py'));
 assert.equal(sha(copy),source.sha256);assert.equal(sha(fs.readFileSync(legacy)),source.sha256);
 const r=spawnSync(python,['-I','-S','-B',path.join(app,'article-convert/module/selftest.py')],{cwd:os.tmpdir(),encoding:'utf8',windowsHide:true,timeout:10000});assert.equal(r.status,0,r.stderr);
});
