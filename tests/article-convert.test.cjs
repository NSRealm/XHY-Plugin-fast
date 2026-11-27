const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {prepare,request,parse,exportTask}=require('../article-convert/cli.cjs');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-convert-unit-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));fs.rmSync(root,{recursive:true,force:true})});return root}
const record={url:'https://mp.weixin.qq.com/s/test',title:'测试',content:'<p>中文</p>',publishTime:'2026-11-01'};
function options(root){const input=path.join(root,'articles.json');fs.writeFileSync(input,JSON.stringify([record]));return{input,'sh-id':'90071992547409931230','category-id':['90071992547409931231'],'out-dir':path.join(root,'request')}}
test('article conversion freezes IDs and rejects unaccepted partial input before creating output',t=>{
 const root=fixture(t),o=options(root);fs.writeFileSync(path.join(root,'articles.errors.json'),'[{"error":"synthetic"}]');
 assert.throws(()=>prepare(o),/accept-partial/);assert.equal(fs.existsSync(o['out-dir']),false);
 const result=prepare({...o,'accept-partial':true});assert.equal(result.executionStarted,false);
 const input=JSON.parse(fs.readFileSync(path.join(result.request,'input.json')));assert.equal(input.shId,o['sh-id']);assert.equal(input.partial,true);assert.equal(input.acceptPartial,true);
 assert.equal(request(result.request).input,path.join(result.request,'input.json'));
 fs.appendFileSync(path.join(result.request,'input.json'),' ');assert.throws(()=>request(result.request),/改变/);
 assert.throws(()=>prepare({...o,'accept-partial':true}),{code:'EEXIST'});
});
test('article conversion refuses invalid UTF-8, budgets, numeric IDs and unknown options before writes',t=>{
 const root=fixture(t),o=options(root);for(const args of [['submit'],['prepare','--input','x','--submit'],['install','--framework','x','--framework','y']])assert.throws(()=>parse(args));
 assert.throws(()=>prepare({...o,'sh-id':9007199254740992}),/字符串/);
 fs.writeFileSync(o.input,JSON.stringify(Array(16).fill(record)));assert.throws(()=>prepare(o),/15/);
 fs.writeFileSync(o.input,Buffer.concat([Buffer.from('["'),Buffer.from([0xff]),Buffer.from('"]')]));assert.throws(()=>prepare(o));assert.equal(fs.existsSync(o['out-dir']),false);
 fs.writeFileSync(o.input,JSON.stringify([{...record,content:'中'.repeat(190000)}]));assert.throws(()=>prepare(o),/预算|512/);assert.equal(fs.existsSync(o['out-dir']),false);
});
function completed(root){
 const task=path.join(root,'task');fs.mkdirSync(path.join(task,'artifacts'),{recursive:true});
 const html='html/'+'a'.repeat(64)+'.html',files=[{path:html,content:Buffer.from('<p>中文</p>')},{path:'articles.json',content:Buffer.from(JSON.stringify({schemaVersion:1,publication:'draft',articles:[{htmlFile:html,provenance:{acceptedPartialCrawl:false}}]})+'\n')}];
 const refs=files.map((f,i)=>{const ref={artifactId:'artifact-'+(i+1),sha256:hash(f.content),bytes:f.content.length,mediaType:i?'application/json':'text/html'};fs.writeFileSync(path.join(task,'artifacts',ref.artifactId),f.content);return ref});
 const state={status:'completed',cleanupStatus:'verified',unresolvedEffects:0,artifacts:refs,output:{schemaVersion:1,count:1,files:files.map((f,i)=>({path:f.path,artifact:refs[i]}))}};
 const api={loadPlan:()=>({module:'article.wechat-input',version:'1.0.0',operation:'convert',taskId:'unit-task',frameworkDigest:'original-framework'}),frameworkDigest:()=>'original-framework',taskStatus:()=>state};return{api,state,task,files};
}
test('article export refuses failed tasks, altered bytes and path substitution before claiming destination',t=>{
 const root=fixture(t),f=completed(root),out=path.join(root,'out');
 f.state.status='failed';assert.throws(()=>exportTask(f.api,f.task,out),/完成任务/);f.state.status='completed';
 f.state.output.files[0].path='../outside';assert.throws(()=>exportTask(f.api,f.task,out),/越界/);f.state.output.files[0].path=f.files[0].path;
 fs.appendFileSync(path.join(f.task,'artifacts','artifact-1'),'changed');assert.throws(()=>exportTask(f.api,f.task,out),/摘要/);assert.equal(fs.existsSync(out),false);
});
test('interrupted article export never publishes articles.json and cannot overwrite the partial directory',t=>{
 const root=fixture(t),f=completed(root),out=path.join(root,'out'),open=fs.openSync,sync=fs.fsyncSync;let manifestFd;
 fs.openSync=function(file,...args){const fd=open.call(fs,file,...args);if(path.dirname(path.resolve(file))===out&&path.basename(file).startsWith('.articles-'))manifestFd=fd;return fd};
 fs.fsyncSync=function(fd){if(fd===manifestFd)throw Object.assign(Error('injected disk error'),{code:'EIO'});return sync.call(fs,fd)};
 try{assert.throws(()=>exportTask(f.api,f.task,out),{code:'EIO'})}finally{fs.openSync=open;fs.fsyncSync=sync}
 assert.equal(fs.existsSync(path.join(out,'articles.json')),false);assert.equal(fs.readdirSync(path.join(out,'html')).length,1);
 assert.throws(()=>exportTask(f.api,f.task,out),{code:'EEXIST'});
 const again=path.join(root,'fresh');assert.equal(exportTask(f.api,f.task,again).status,'exported');assert.equal(fs.readFileSync(path.join(again,'articles.json'),'utf8'),f.files[1].content.toString());
});
test('article manifest publication cannot replace a file created after destination reservation',t=>{
 const root=fixture(t),f=completed(root),out=path.join(root,'out'),link=fs.linkSync;
 fs.linkSync=function(source,target){fs.writeFileSync(target,'concurrent-file',{flag:'wx'});return link.call(fs,source,target)};
 try{assert.throws(()=>exportTask(f.api,f.task,out),{code:'EEXIST'})}finally{fs.linkSync=link}
 assert.equal(fs.readFileSync(path.join(out,'articles.json'),'utf8'),'concurrent-file');
});
test('article export rejects a different executor before reading result artifacts or creating output',t=>{
 const root=fixture(t),f=completed(root),out=path.join(root,'out');f.api.frameworkDigest=()=>'different-framework';
 f.api.taskStatus=()=>assert.fail('Cannot inspect with the wrong executor');assert.throws(()=>exportTask(f.api,f.task,out),/原精确执行器/);assert.equal(fs.existsSync(out),false);
});
