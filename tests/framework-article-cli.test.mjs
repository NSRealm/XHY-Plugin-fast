import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const app=fs.realpathSync(process.env.XHY_ARTICLE_PACKAGE),framework=fs.realpathSync(process.env.XHY_ARTICLE_FRAMEWORK);
const load=p=>import(pathToFileURL(path.join(framework,p)).href);
const {ModuleStore}=await load('dist/packages/registry/store.js');
const {taskStatus,loadPlan,cancelTask}=await load('dist/packages/supervisor/tasks.js');
const {readJournal}=await load('dist/packages/persistence/journal.js');
const {processIdentity}=await load('dist/packages/windows-process/index.js');
const {checkPython}=await load('scripts/python-lock.mjs');
const python=checkPython().executable,legacy=path.resolve(process.env.XHY_ARTICLE_LEGACY);
const sha=b=>createHash('sha256').update(b).digest('hex');
const json=(p,v)=>fs.writeFileSync(p,JSON.stringify(v,null,2)+'\n',{flag:'wx'});
const record=(n='1')=>({url:'https://mp.weixin.qq.com/s?__biz=synthetic&mid='+n+'&idx=1',title:'合成标题 '+n,content:'<p>原始正文</p>\r\n',publishTime:'2026-11-01 08:09:10',oldHtmlId:'90071992547409930000',thumbImg:'https://127.0.0.1:9/not-fetched'});
const ids=['--sh-id','90071992547409931230','--category-id','90071992547409931231','--branch-id','0','--admin-id','90071992547409931232'];
function command(args,cwd,{direct=false,code=0}={}){
 const r=spawnSync(process.execPath,[path.join(app,direct?'article-convert-cli.cjs':'xhy.cjs'),...(!direct?['article-convert']:[]),...args],{cwd,encoding:'utf8',windowsHide:true,timeout:45000,maxBuffer:1024*1024,env:{...process.env,NODE_PATH:'',NODE_OPTIONS:'',PYTHONPATH:''}});
 assert.ok((Array.isArray(code)?code:[code]).includes(r.status),r.stdout+r.stderr+String(r.error||''));assert.equal(r.stderr,'');const body=JSON.parse(r.stdout);
 if(!direct){assert.equal(body.schemaVersion,1);assert.equal(body.effect,'none');assert.equal(body.writeOutcome,'not-applicable');assert.equal(body.aggregation.possiblySent,0);assert.deepEqual(body.steps,[]);}return body;
}
async function wait(read,predicate,timeout=40000){const deadline=Date.now()+timeout;let value;do{value=await read();if(predicate(value))return value;await new Promise(r=>setTimeout(r,50));}while(Date.now()<deadline);assert.fail('Timed out: '+JSON.stringify(value));}
async function done(dir){const state=await wait(()=>taskStatus(dir),s=>!['running','acceptance-unknown'].includes(s.status));if(state.supervisorPid)await wait(()=>processIdentity(state.supervisorPid,state.supervisorTicks),s=>s.state==='exited');return taskStatus(dir);}
function tree(dir){const result={};function walk(p){for(const d of fs.readdirSync(p,{withFileTypes:true})){const file=path.join(p,d.name);if(d.isDirectory())walk(file);else result[path.relative(dir,file).replaceAll('\\','/')]=sha(fs.readFileSync(file));}}walk(dir);return result;}
function fixture(t){const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-article-root-')),tasks=[];
 t.after(async()=>{for(const dir of tasks){if(!fs.existsSync(path.join(dir,'plan.json')))continue;const state=taskStatus(dir);if(state.status==='running')await cancelTask(dir);await done(dir);}assert.equal(path.dirname(cwd),path.resolve(os.tmpdir()));assert.ok(path.basename(cwd).startsWith('xhy-article-root-'));fs.rmSync(cwd,{recursive:true,force:true,maxRetries:20,retryDelay:100});});return{cwd,tasks};}
function prepare(f,records,{direct=false,label=randomUUID()}={}){const input=path.join(f.cwd,label+'.json'),request=path.join(f.cwd,label+'-request');json(input,records);const result=command(['prepare','--input',input,...ids,'--out-dir',request],f.cwd,{direct});assert.equal((direct?result:result.data).executionStarted,false);return{input,request};}
function submit(f,store,request,{direct=false,label=randomUUID(),failure=false}={}){const dir=path.join(f.cwd,'task-'+label),args=['submit','--framework',framework,'--store',store,'--request',request,'--run-dir',dir,'--submission-id',label];f.tasks.push(dir);const result=command(args,f.cwd,{direct,code:failure?[0,1]:0});const data=direct?result:result.data;assert.equal(data.acceptance,'accepted');return{dir,args,data};}
function taskArgs(action,dir){return[action,'--framework',framework,'--run-dir',dir];}

test('root CLI lifecycle and direct entry share original plans and exact legacy output',{timeout:150000},async t=>{
 const f=fixture(t),store=path.join(f.cwd,'store');const installed=command(['install','--framework',framework,'--store',store,'--python',python],f.cwd);assert.equal(installed.data.status,'installed');
 const prepared=prepare(f,[record(),record('2')]),task=submit(f,store,prepared.request);const final=await done(task.dir);assert.equal(final.status,'completed');assert.equal(final.cleanupStatus,'verified');
 assert.equal(command(task.args,f.cwd,{direct:true}).taskId,task.data.taskId);const planBefore=sha(fs.readFileSync(path.join(task.dir,'plan.json')));
 const status=command(taskArgs('status',task.dir),f.cwd);assert.equal(status.runtimeStatus,'completed');assert.equal(status.data.output.count,2);
 const reconciled=command(taskArgs('reconcile',task.dir),f.cwd);assert.equal(reconciled.data.recovery.sentRequests,0);assert.equal(sha(fs.readFileSync(path.join(task.dir,'plan.json'))),planBefore);
 const out=path.join(f.cwd,'export');const exported=command([...taskArgs('export',task.dir),'--out-dir',out],f.cwd);assert.equal(exported.runtimeStatus,'exported');assert.equal(exported.data.onlineVerified,false);
 const old=path.join(f.cwd,'legacy');const r=spawnSync(python,['-I','-S','-B',legacy,'--input',prepared.input,...ids,'--out-dir',old],{cwd:f.cwd,encoding:'utf8',windowsHide:true,timeout:30000});assert.equal(r.status,0,r.stderr);assert.deepEqual(tree(out),tree(old));
 const oldPrepared=prepare(f,[record('3')],{direct:true}),oldTask=submit(f,store,oldPrepared.request,{direct:true});await done(oldTask.dir);
 assert.equal(command(taskArgs('status',oldTask.dir),f.cwd).data.taskId,oldTask.data.taskId);assert.equal(command([...taskArgs('export',oldTask.dir),'--out-dir',path.join(f.cwd,'old-task-export')],f.cwd).data.count,1);
 for(const current of [task,oldTask])assert.equal(readJournal(current.dir,loadPlan(current.dir)).events.filter(e=>e.type==='attempt.started').length,1);
 t.diagnostic(JSON.stringify({taskId:task.data.taskId,files:tree(out),frameworkDigest:loadPlan(task.dir).frameworkDigest,directTaskObserved:true}));
});

test('root cancellation keeps the committed partial artifact and never exports or restarts',{timeout:90000},async t=>{
 const f=fixture(t),module=path.join(f.cwd,'paused-module');fs.cpSync(path.join(app,'article-convert/module'),module,{recursive:true});const worker=path.join(module,'worker.py');
 fs.writeFileSync(worker,fs.readFileSync(worker,'utf8').replace('        files.append(', '        if index == 1:\n            __import__("time").sleep(120)\n        files.append('));
 const store=new ModuleStore(path.join(f.cwd,'store'));store.initialize();store.install(module,{executable:python});
 const task=submit(f,store.root,prepare(f,[record()]).request);await wait(()=>readJournal(task.dir,loadPlan(task.dir)).events,e=>e.filter(x=>x.type==='artifact.committed').length===1);
 const result=command(taskArgs('cancel',task.dir),f.cwd);assert.ok(['cancellation-requested','cancelled'].includes(result.runtimeStatus));const final=await done(task.dir);assert.equal(final.status,'cancelled');assert.equal(final.artifacts.length,1);
 const observed=command(taskArgs('status',task.dir),f.cwd);assert.equal(observed.status,'needs-attention');assert.equal(observed.runtimeStatus,'cancelled');
 const out=path.join(f.cwd,'forbidden-export');command([...taskArgs('export',task.dir),'--out-dir',out],f.cwd,{code:1});assert.equal(fs.existsSync(out),false);
 command(taskArgs('cancel',task.dir),f.cwd);const recovery=command(taskArgs('reconcile',task.dir),f.cwd,{code:1});assert.equal(recovery.data.recovery.sentRequests,0);assert.equal(readJournal(task.dir,loadPlan(task.dir)).events.filter(e=>e.type==='attempt.started').length,1);
});

test('root failures and corrupt artifacts retain review state with no business writes',{timeout:120000},async t=>{
 const f=fixture(t),store=path.join(f.cwd,'store');command(['install','--framework',framework,'--store',store,'--python',python],f.cwd);
 const bad=submit(f,store,prepare(f,[record(),record()]).request,{failure:true});assert.equal((await done(bad.dir)).status,'failed');const failed=command(taskArgs('status',bad.dir),f.cwd);assert.equal(failed.status,'needs-attention');assert.equal(failed.runtimeStatus,'failed');assert.equal(failed.data.artifacts.length,0);
 const good=submit(f,store,prepare(f,[record('2')]).request);const final=await done(good.dir);assert.equal(final.status,'completed');const artifact=path.join(good.dir,'artifacts',final.artifacts[0].artifactId),original=fs.readFileSync(artifact),journal=sha(fs.readFileSync(path.join(good.dir,'journal/events.jsonl')));
 fs.writeFileSync(artifact,Buffer.alloc(original.length,120));const observed=command(taskArgs('status',good.dir),f.cwd);assert.equal(observed.status,'needs-attention');assert.equal(observed.runtimeStatus,'needsReview');
 const out=path.join(f.cwd,'corrupt-export');command([...taskArgs('export',good.dir),'--out-dir',out],f.cwd,{code:1});assert.equal(fs.existsSync(out),false);assert.equal(sha(fs.readFileSync(path.join(good.dir,'journal/events.jsonl'))),journal);
 fs.writeFileSync(artifact,original);assert.equal(command([...taskArgs('export',good.dir),'--out-dir',path.join(f.cwd,'restored')],f.cwd).data.status,'exported');
});

test('root refuses a different framework before opening an original task or claiming output',{timeout:30000},async t=>{
 const f=fixture(t),other=path.join(f.cwd,'other-framework');fs.mkdirSync(other);json(path.join(other,'package.json'),{name:'@xhy/framework',version:'0.0.0'});
 const output=path.join(f.cwd,'output'),run=path.join(f.cwd,'not-a-task');const result=command(['export','--framework',other,'--run-dir',run,'--out-dir',output],f.cwd,{code:1});assert.equal(result.error.code,'INPUT_INVALID');assert.equal(fs.existsSync(output),false);assert.equal(fs.existsSync(run),false);
});
