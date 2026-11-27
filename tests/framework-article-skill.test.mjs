import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const skill=fs.realpathSync(process.env.XHY_ARTICLE_SKILL),app=fs.realpathSync(process.env.XHY_ARTICLE_PACKAGE),framework=fs.realpathSync(process.env.XHY_ARTICLE_FRAMEWORK);
const load=p=>import(pathToFileURL(path.join(framework,p)).href);
const {ModuleStore}=await load('dist/packages/registry/store.js');
const {taskStatus,loadPlan,cancelTask}=await load('dist/packages/supervisor/tasks.js');
const {readJournal}=await load('dist/packages/persistence/journal.js');
const {processIdentity}=await load('dist/packages/windows-process/index.js');
const {checkPython}=await load('scripts/python-lock.mjs');
const python=checkPython().executable,sha=b=>createHash('sha256').update(b).digest('hex');
const json=(p,v)=>fs.writeFileSync(p,JSON.stringify(v,null,2)+'\n',{flag:'wx'});
const record=n=>({url:'https://mp.weixin.qq.com/s?__biz=synthetic-skill&mid='+n+'&idx=1',title:'离线合成文章 '+n,content:'<p>原始正文</p>\r\n',publishTime:'2026-11-01 08:09:10',thumbImg:'https://127.0.0.1:9/no-download'});
const ids=['--sh-id','90071992547409931230','--category-id','90071992547409931231','--branch-id','0','--admin-id','90071992547409931232'];
function launch(args,cwd,code=0){const r=spawnSync(process.execPath,[path.join(skill,'scripts/tool.cjs'),...args],{cwd,encoding:'utf8',windowsHide:true,timeout:45000,maxBuffer:1024*1024,env:{...process.env,NODE_PATH:'',NODE_OPTIONS:'',PYTHONPATH:''}});assert.equal(r.status,code,r.stdout+r.stderr+String(r.error||''));assert.equal(r.stderr,'');return JSON.parse(r.stdout);}
function cli(args,cwd,code=0){const result=launch(['xhy','article-convert',...args],cwd,code);assert.equal(result.effect,'none');assert.equal(result.aggregation.possiblySent,0);return result;}
async function wait(read,predicate,timeout=30000){const end=Date.now()+timeout;let value;do{value=await read();if(predicate(value))return value;await new Promise(r=>setTimeout(r,60));}while(Date.now()<end);assert.fail('Timed out: '+JSON.stringify(value));}
async function done(dir){const state=await wait(()=>taskStatus(dir),s=>!['running','acceptance-unknown'].includes(s.status));if(state.supervisorPid)await wait(()=>processIdentity(state.supervisorPid,state.supervisorTicks),s=>s.state==='exited');return taskStatus(dir);}
function fixture(t){const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-article-skill-')),tasks=[];t.after(async()=>{for(const dir of tasks){if(!fs.existsSync(path.join(dir,'plan.json')))continue;const s=taskStatus(dir);if(s.status==='running')await cancelTask(dir);await done(dir);}assert.equal(path.dirname(cwd),path.resolve(os.tmpdir()));assert.ok(path.basename(cwd).startsWith('xhy-article-skill-'));fs.rmSync(cwd,{recursive:true,force:true,maxRetries:20,retryDelay:100});});return{cwd,tasks};}
function prepare(f,n,{partial=false}={}){const key=randomUUID(),input=path.join(f.cwd,key+'.json'),request=path.join(f.cwd,key+'-request');json(input,[record(n)]);if(partial)json(path.join(f.cwd,key+'.errors.json'),[{error:'synthetic partial'}]);const args=['prepare','--input',input,...ids,'--out-dir',request];if(partial){cli(args,f.cwd,1);assert.equal(fs.existsSync(request),false);args.push('--accept-partial');}assert.equal(cli(args,f.cwd).data.executionStarted,false);return{input,request};}
function submit(f,store,request){const key=randomUUID(),directory=path.join(f.cwd,'task-'+key),args=['submit','--framework',framework,'--store',store,'--request',request,'--run-dir',directory,'--submission-id',key];f.tasks.push(directory);const result=cli(args,f.cwd);assert.equal(result.data.acceptance,'accepted');return{directory,args,taskId:result.data.taskId};}
const taskArgs=(command,task)=>[command,'--framework',framework,'--run-dir',task.directory];
function newStore(f,label,change){const module=path.join(f.cwd,label+'-module');fs.cpSync(path.join(app,'article-convert/module'),module,{recursive:true});if(change)change(module);const store=new ModuleStore(path.join(f.cwd,label+'-store'));store.initialize();return{store,module,installation:store.install(module,{executable:python})};}
function attempts(task){return readJournal(task.directory,loadPlan(task.directory)).events.filter(e=>e.type==='attempt.started').length;}
function good(task,state){assert.equal(state.status,'completed',JSON.stringify(state));assert.equal(state.cleanupStatus,'verified');assert.equal(state.unresolvedEffects,0);assert.equal(state.output.count,1);assert.equal(state.artifacts.length,2);assert.ok(state.progressCount>=3);assert.equal(attempts(task),1);}

test('article Skill resolves its own runtime and delivers explicitly accepted partial conversion',{timeout:90000},async t=>{
 const f=fixture(t),where=launch(['where'],f.cwd);assert.equal(where.root,app);assert.equal(where.mode,process.env.XHY_ARTICLE_SKILL_MODE);const source=prepare(f,'1',{partial:true}),store=path.join(f.cwd,'store');
 cli(['install','--framework',framework,'--store',store,'--python',python],f.cwd);const task=submit(f,store,source.request);good(task,await done(task.directory));
 const out=path.join(f.cwd,'export'),result=cli([...taskArgs('export',task),'--out-dir',out],f.cwd);assert.equal(result.data.acceptedPartialCrawl,true);assert.equal(result.data.onlineVerified,false);
 const articles=JSON.parse(fs.readFileSync(path.join(out,'articles.json')));assert.equal(articles.target.shId,ids[1]);assert.equal(articles.articles[0].provenance.acceptedPartialCrawl,true);assert.equal(fs.readFileSync(path.join(out,articles.articles[0].htmlFile),'utf8'),record('1').content);
 assert.equal(cli(taskArgs('status',task),f.cwd).runtimeStatus,'completed');assert.equal(cli(taskArgs('reconcile',task),f.cwd).data.recovery.sentRequests,0);assert.equal(attempts(task),1);
 t.diagnostic(JSON.stringify({mode:where.mode,taskId:task.taskId,frameworkDigest:loadPlan(task.directory).frameworkDigest,manifestSha256:sha(fs.readFileSync(path.join(out,'articles.json')))}));
});

test('article Skill keeps an original completed version pinned through disable and a synthetic upgrade',{timeout:90000},async t=>{
 const f=fixture(t),installed=newStore(f,'original'),source=prepare(f,'2'),task=submit(f,installed.store.root,source.request);good(task,await done(task.directory));const planFile=path.join(task.directory,'plan.json'),before=sha(fs.readFileSync(planFile)),pin={id:installed.installation.id,version:installed.installation.version,recordDigest:installed.installation.recordDigest};
 assert.equal(cli(task.args,f.cwd).data.taskId,task.taskId);installed.store.setEnabled(pin,false);assert.throws(()=>installed.store.remove(pin),e=>e.code==='moduleInUse');
 const changed=path.join(f.cwd,'synthetic-new-version');fs.cpSync(installed.module,changed,{recursive:true});const manifest=JSON.parse(fs.readFileSync(path.join(changed,'module.json')));manifest.version='1.0.1';fs.writeFileSync(path.join(changed,'module.json'),JSON.stringify(manifest));fs.writeFileSync(path.join(changed,'worker.py'),'def convert(value, config, context):\n    raise RuntimeError("synthetic new version must not replace an old task")\n');installed.store.install(changed,{executable:python});
 const newRun=path.join(f.cwd,'must-not-fallback');cli(['submit','--framework',framework,'--store',installed.store.root,'--request',source.request,'--run-dir',newRun,'--submission-id','disabled-version'],f.cwd,1);assert.equal(fs.existsSync(path.join(newRun,'plan.json')),false);
 assert.equal(cli(task.args,f.cwd,1).error.code,'dependencyUnavailable');assert.equal(cli(taskArgs('status',task),f.cwd).data.taskId,task.taskId);assert.equal(cli(taskArgs('reconcile',task),f.cwd).runtimeStatus,'completed');
 const out=path.join(f.cwd,'old-export');assert.equal(cli([...taskArgs('export',task),'--out-dir',out],f.cwd).data.count,1);assert.equal(sha(fs.readFileSync(planFile)),before);assert.equal(loadPlan(task.directory).version,'1.0.0');assert.equal(attempts(task),1);
 assert.equal(installed.store.resolveReference(task.taskId).reference.pins[0].recordDigest,pin.recordDigest);assert.throws(()=>installed.store.remove(pin),e=>e.code==='moduleInUse');
 t.diagnostic(JSON.stringify({taskId:task.taskId,planUnchanged:true,taskVersion:'1.0.0',syntheticOtherVersion:'1.0.1',originalVersionRemovalBlocked:true,attempts:1}));
});

test('article Skill reconciles a killed owned supervisor without restarting and peers finish normally',{timeout:120000},async t=>{
 const f=fixture(t),preparePause=(module,seconds,afterArtifact=false)=>{const p=path.join(module,'worker.py'),original=fs.readFileSync(p,'utf8'),needle=afterArtifact?'        files.append(':'    files = []';assert.ok(original.includes(needle));fs.writeFileSync(p,original.replace(needle,(afterArtifact?'        if index == 1:\n            ':'    ')+'__import__("time").sleep('+seconds+')\n'+needle));const m=JSON.parse(fs.readFileSync(path.join(module,'module.json')));m.limits.timeoutMs=120000;fs.writeFileSync(path.join(module,'module.json'),JSON.stringify(m));};
 const peers=newStore(f,'peers',m=>preparePause(m,10)),bad=newStore(f,'victim',m=>preparePause(m,120,true));
 const inputs=[prepare(f,'3'),prepare(f,'4'),prepare(f,'5')],b=submit(f,peers.store.root,inputs[0].request),c=submit(f,peers.store.root,inputs[1].request),a=submit(f,bad.store.root,inputs[2].request);
 await wait(()=>readJournal(a.directory,loadPlan(a.directory)).events,events=>events.filter(e=>e.type==='artifact.committed').length===1);
 const state=taskStatus(a.directory);assert.equal(state.status,'running');assert.equal(taskStatus(b.directory).status,'running');assert.equal(taskStatus(c.directory).status,'running');assert.equal(processIdentity(state.supervisorPid,state.supervisorTicks).state,'alive');
 const config=JSON.parse(fs.readFileSync(path.join(a.directory,'job-config.json')));assert.equal(config.ownerPid,state.supervisorPid);process.kill(state.supervisorPid);
 await wait(()=>processIdentity(state.supervisorPid,state.supervisorTicks),p=>p.state==='exited');await wait(()=>fs.existsSync(path.join(a.directory,'job-exit.json')),Boolean);
 const exit=JSON.parse(fs.readFileSync(path.join(a.directory,'job-exit.json')));assert.equal(exit.pid,state.process.pid);assert.equal(exit.guardianPid,state.process.guardianPid);assert.equal(exit.cleanupStatus,'verified');assert.equal(exit.activeProcesses,0);
 const reconciled=cli(taskArgs('reconcile',a),f.cwd,1);assert.equal(reconciled.runtimeStatus,'failed');assert.equal(reconciled.data.cleanupStatus,'verified');assert.equal(reconciled.data.recovery.sentRequests,0);assert.equal(reconciled.data.artifacts.length,1);assert.equal(attempts(a),1);
 const out=path.join(f.cwd,'forbidden-export');cli([...taskArgs('export',a),'--out-dir',out],f.cwd,1);assert.equal(fs.existsSync(out),false);assert.equal(cli(taskArgs('status',a),f.cwd).runtimeStatus,'failed');
 for(const peer of [b,c]){good(peer,await done(peer.directory));assert.equal(cli([...taskArgs('export',peer),'--out-dir',path.join(f.cwd,'peer-'+peer.taskId)],f.cwd).data.count,1);}
 assert.throws(()=>bad.store.remove({id:bad.installation.id,version:bad.installation.version,recordDigest:bad.installation.recordDigest}),e=>e.code==='moduleInUse');
 t.diagnostic(JSON.stringify({taskId:a.taskId,killedOwnedSupervisor:true,cleanup:exit.cleanupStatus,activeProcesses:exit.activeProcesses,attempts:1,peerOutputs:2,sentRequests:0}));
});
