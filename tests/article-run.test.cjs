'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {preview}=require('../packages/domain/article/plan.cjs'),runner=require('../packages/domain/article/run.cjs');
const {normalize}=require('../packages/domain/article/input.cjs'),{discover,rewrite,srcset}=require('../packages/domain/article/resources.cjs');
const {buildServiceRequest}=require('../packages/core/transport/service-request.cjs');
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5XkAAAAASUVORK5CYII=','base64');
const session={shId:'225',branchId:'0',adminId:'9007199254740993999',token:'test-only-token',zToken:'test-only-z',version:'test'};
test('legacy Word attachment header is recognized and downloaded without changing bytes',async t=>{
 const {download,mimeOf}=require('../packages/domain/article/download.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-word-attachment-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const word=Buffer.alloc(512);Buffer.from('d0cf11e0a1b11ae1','hex').copy(word);
 const asset=await download({url:'https://example.test/template.doc',name:'申请表.doc',kind:'attachment'},{directory:root,fetcher:async()=>new Response(word,{headers:{'content-type':'application/octet-stream'}})});
 assert.equal(asset.mime,'application/msword');assert.equal(asset.name,'申请表.doc');assert.deepEqual(fs.readFileSync(asset.file),word);
 assert.throws(()=>mimeOf(Buffer.from('<html>download unavailable</html>'),'application/msword','attachment','申请表.doc'),{code:'RESOURCE_TYPE_MISMATCH'});
});
function fixture(t,{external=false,missing=false,publication='draft'}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-article-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.writeFileSync(path.join(root,'cover.png'),PNG);fs.writeFileSync(path.join(root,'a.pdf'),'%PDF-1.4\nsynthetic attachment');
 const img=missing?'http://example.test/missing.png':'data:image/png;base64,'+PNG.toString('base64');
 fs.writeFileSync(path.join(root,'a.html'),'<div class="keep" style="color:red">正文 &amp; 中文<img src="'+img+'"><img data-src=\''+img+'\'></div>');
 const article={source:{namespace:'test',id:'9007199254740993998'},kind:external?'external':'body',categoryIds:['8'],title:'合成文章',publishTime:'2026-10-22 09:00:00',cover:{file:'cover.png'}};
 if(external)article.remoteUrl='https://example.test/destination';else{article.htmlFile='a.html';article.attachments=[{file:'a.pdf',name:'附件'}];}
 const input={schemaVersion:1,target:{shId:'225'},identity:{branchId:'0'},publication,articles:[article]};
 const state={calls:[],puts:[],records:new Map(),objects:new Map(),seq:100,failCreate:false,failPut:false};
 const deps={baseDir:root,mappingRoot:path.join(root,'mappings'),load:()=>session,sourceFetcher:async()=>new Response('missing',{status:404}),
  call:async(_s,action,p)=>{
   state.calls.push({action,p});
   if(action==='categories')return [{id:'8',shId:'225',branchId:0,categorySn:'18',categoryName:'测试'}];
   if(action==='authorize')return {key:'shy/225/test/'+state.calls.length+'/'+p.fileName,credentials:{tmpSecretId:'synthetic-id',tmpSecretKey:'synthetic-secret',sessionToken:'synthetic-security'}};
   if(action==='create'){const id=String(++state.seq);state.records.set(id,{...p,id});if(state.failCreate)throw Error('response lost');return id;}
   if(action==='detail')return state.records.get(p.id);
   if(action==='list')return {list:[...state.records.values()],count:state.records.size};
   throw Error(action);
  },
  put:async(_s,auth,asset)=>{state.puts.push(auth.key);state.objects.set(auth.key,asset.sha256);if(state.failPut)throw Error('PUT response lost');},
  verifyObject:async(_s,receipt,asset)=>{assert.equal(state.objects.get(receipt.key),asset.sha256);return true;}
 };
 return {root,dir:path.join(root,'run'),input,deps,state};
}
test('input rejects wrong kind, lossy IDs, dates and duplicate sources',()=>{
 const v={schemaVersion:1,target:{shId:'225'},articles:[{source:{namespace:'x',id:'s'},kind:'external',categoryIds:['9007199254740993999'],title:'x',publishTime:'2026-10-22 00:00:00',remoteUrl:'https://example.test/'}]};
 assert.equal(normalize(v).articles[0].categoryIds[0],'9007199254740993999');
 for(const edit of [x=>x.articles[0].htmlFile='x',x=>x.target.shId=9007199254740994,x=>x.articles[0].publishTime='2026-02-31 00:00:00',x=>x.articles.push(structuredClone(x.articles[0]))]){const x=structuredClone(v);edit(x);assert.throws(()=>normalize(x));}
});
test('HTML patch preserves non-target bytes, srcset candidates and text',()=>{
 const html="<p class='keep'>字&amp;符</p><img src='a.png' data-original=\"b.png\" srcset='a.png 1x, b.png 2x'>";
 const a=discover(html),out=rewrite(html,a.refs,v=>'https://cdn.test/'+v.url);
 assert.equal(discover(out).text,a.text);assert.ok(out.startsWith("<p class='keep'>字&amp;符</p>"));assert.equal(discover(out).refs.length,3);
 assert.equal(srcset('data:image/png;base64,aaaa 1x, b.png 2x').length,2);
});
test('resource transport signs final scope and selects cookies for resource path',()=>{
 const s={...session,cookies:[{name:'a',value:'1',domain:'www.shanghuiyi.com',path:'/admin',expires:-1},{name:'r',value:'2',domain:'www.shanghuiyi.com',path:'/resource',expires:-1}]};
 const r=buildServiceRequest(s,'resource','form','/cos/authV2',{typeName:'ueditor',fileName:'x.png'});
 assert.equal(new URL(r.url).pathname,'/resource/cos/authV2');assert.equal(r.init.headers.Cookie,'r=2');assert.ok(r.init.body.includes('shId=225'));
 assert.throws(()=>buildServiceRequest(s,'arbitrary','get','/test',{}));
});
test('preview is zero-write, deduplicates inline/cover assets; apply verifies and repeated resume creates nothing',async t=>{
 const f=fixture(t);await preview(f.input,f.dir,f.deps);assert.deepEqual(f.state.calls.map(c=>c.action),['categories']);assert.equal(Object.keys(runner.open(f.dir).plan.assets).length,2);
 const done=await runner.operate(f.dir,'apply',f.deps);assert.equal(done.status,'completed',JSON.stringify(done.error));assert.equal(done.counts.recordVerified,1);assert.equal(f.state.puts.length,3);
 const writes=f.state.calls.filter(c=>['create','authorize'].includes(c.action)).length;
 await runner.operate(f.dir,'resume',f.deps);await runner.operate(f.dir,'verify',f.deps);assert.equal(f.state.calls.filter(c=>['create','authorize'].includes(c.action)).length,writes);
 assert.equal(f.state.records.get('101').publishStatus,0);
 const journal=fs.readFileSync(path.join(f.dir,'events.jsonl'),'utf8');assert.ok(!journal.includes('synthetic-secret'));assert.ok(!journal.includes('synthetic-security'));
 const second=path.join(f.root,'second');await preview(f.input,second,f.deps);assert.equal((await runner.operate(second,'apply',f.deps)).records[0].reused,true);assert.equal(f.state.records.size,1);
});
test('published external article uses resourceType/remoteUrl and does not upload a body',async t=>{
 const f=fixture(t,{external:true,publication:'published'});await preview(f.input,f.dir,f.deps);const done=await runner.operate(f.dir,'apply',f.deps);
 assert.equal(done.status,'completed');assert.equal(f.state.puts.length,1);assert.equal(f.state.records.get('101').resourceType,0);assert.equal(f.state.records.get('101').publishStatus,1);
});
test('missing media blocks default creation; explicitly preserved failures remain partial',async t=>{
 for(const preserve of [false,true]){
  const f=fixture(t,{missing:true});if(preserve)f.input.resourcePolicy={onMissing:'preserve'};
  await preview(f.input,f.dir,f.deps);const result=await runner.operate(f.dir,'apply',f.deps);assert.equal(result.status,'partial');assert.equal(f.state.records.size,preserve?1:0);
 }
});
test('create response loss is unknown; resume never replays, reconcile binds exact body URL',async t=>{
 const f=fixture(t);await preview(f.input,f.dir,f.deps);f.state.failCreate=true;
 assert.equal((await runner.operate(f.dir,'apply',f.deps)).status,'unknown');assert.equal(f.state.records.size,1);
 await runner.operate(f.dir,'resume',f.deps);assert.equal(f.state.records.size,1);
 const done=await runner.operate(f.dir,'reconcile',f.deps);assert.equal(done.status,'completed');assert.equal(f.state.records.size,1);
});
test('PUT response loss reconciles existing key without reupload then safely resumes',async t=>{
 const f=fixture(t);await preview(f.input,f.dir,f.deps);f.state.failPut=true;
 assert.equal((await runner.operate(f.dir,'apply',f.deps)).status,'unknown');assert.equal(f.state.puts.length,1);
 f.state.failPut=false;await runner.operate(f.dir,'reconcile',f.deps);const done=await runner.operate(f.dir,'resume',f.deps);
 assert.equal(done.status,'completed');assert.equal(f.state.puts.length,3);
});
test('frozen input tampering and wrong category are rejected before writes',async t=>{
 const f=fixture(t);f.input.articles[0].categoryIds=['9'];await assert.rejects(()=>preview(f.input,f.dir,f.deps),{code:'SCOPE_MISMATCH'});
 f.input.articles[0].categoryIds=['8'];await preview(f.input,f.dir,f.deps);fs.appendFileSync(path.join(f.dir,'input/0.html'),'changed');await assert.rejects(()=>runner.operate(f.dir,'apply',f.deps),{code:'SOURCE_CHANGED'});assert.equal(f.state.puts.length,0);
});
test('authorizing crash is never replayed automatically',async t=>{
 const f=fixture(t);await preview(f.input,f.dir,f.deps);const orig=f.deps.call;f.deps.call=async(s,a,p)=>{if(a==='authorize')throw Error('lost auth');return orig(s,a,p);};
 assert.equal((await runner.operate(f.dir,'apply',f.deps)).status,'unknown');f.deps.call=orig;await runner.operate(f.dir,'resume',f.deps);assert.equal(f.state.puts.length,0);assert.equal(f.state.calls.filter(c=>c.action==='create').length,0);
});
test('offline plan cannot be applied',async t=>{const f=fixture(t);await preview(f.input,f.dir,{...f.deps,offline:true});await assert.rejects(()=>runner.operate(f.dir,'apply',f.deps),{code:'CONTRACT_UNRESOLVED'});});
test('publication changes for an already mapped source cannot silently reuse a draft',async t=>{
 const f=fixture(t);await preview(f.input,f.dir,f.deps);await runner.operate(f.dir,'apply',f.deps);
 f.input.publication='published';const second=path.join(f.root,'second');await preview(f.input,second,f.deps);const r=await runner.operate(second,'apply',f.deps);
 assert.equal(r.records[0].error.code,'SOURCE_CHANGED');assert.equal(f.state.records.size,1);
});
test('a paused run reuses its verified media without duplicate PUT',async t=>{
 const f=fixture(t);await preview(f.input,f.dir,f.deps);assert.equal((await runner.operate(f.dir,'apply',{...f.deps,pauseAfterObjects:1})).status,'paused');
 assert.equal(f.state.puts.length,1);assert.equal((await runner.operate(f.dir,'resume',f.deps)).status,'completed');assert.equal(f.state.puts.length,3);
});
test('external unknown is never auto-bound by title, explicit exact binding is allowed',async t=>{
 const f=fixture(t,{external:true});await preview(f.input,f.dir,f.deps);f.state.failCreate=true;await runner.operate(f.dir,'apply',f.deps);
 assert.equal((await runner.operate(f.dir,'reconcile',f.deps)).status,'unknown');
 const key=runner.open(f.dir).plan.records[0].sourceKey;const r=await runner.operate(f.dir,'reconcile',{...f.deps,sourceKey:key,articleId:'101'});assert.equal(r.status,'completed');assert.equal(f.state.records.size,1);
});
test('authorization retry is explicit and never resets an already dispatched PUT',async t=>{
 const f=fixture(t);await preview(f.input,f.dir,f.deps);const call=f.deps.call;f.deps.call=async(s,a,p)=>{if(a==='authorize')throw Error('lost');return call(s,a,p);};
 await runner.operate(f.dir,'apply',f.deps);f.deps.call=call;assert.equal((await runner.operate(f.dir,'resume',{...f.deps,retryUploadAuthorization:true})).status,'completed');
 assert.equal(f.state.records.size,1);
});
test('snapshot journal corruption stops operations before remote writes',async t=>{
 const f=fixture(t);await preview(f.input,f.dir,f.deps);fs.appendFileSync(path.join(f.dir,'events.jsonl'),'broken');await assert.rejects(()=>runner.operate(f.dir,'apply',f.deps),{code:'RUN_CORRUPT'});assert.equal(f.state.puts.length,0);
});
test('manifest importer preserves source identity, relative HTML and accepted partial provenance',async t=>{
 const f=fixture(t),{importManifest}=require('../packages/domain/article/import-manifest.cjs');
 fs.writeFileSync(path.join(f.root,'content.json'),JSON.stringify([{id:'9007199254740993999',url:'https://example.test/article?q=1',title:'imported',publish_date:'2026-10-22',content:'<p>中文</p>'}]));
 fs.writeFileSync(path.join(f.root,'manifest.json'),JSON.stringify({schemaVersion:'2.0',stage:'content',status:'partial',categories:[{status:'partial',categoryIds:'8',contentPath:'content.json'}]}));
 assert.throws(()=>importManifest(path.join(f.root,'manifest.json'),path.join(f.root,'bad.json'),{target:{shId:'225'}}),{code:'MANIFEST_UNSUPPORTED'});
 const out=path.join(f.root,'normalized.json');importManifest(path.join(f.root,'manifest.json'),out,{target:{shId:'225'},acceptPartial:true});const v=JSON.parse(fs.readFileSync(out));assert.equal(v.articles[0].source.id,'9007199254740993999');assert.ok(fs.existsSync(path.resolve(f.root,v.articles[0].htmlFile)));
 const r=await preview(v,path.join(f.root,'import-run'),f.deps);assert.equal(r.records[0].issues[0].code,'UPSTREAM_PARTIAL');
});
test('CLI inputs use the same executor and CLI v1 envelope across both entry points',async t=>{
 const f=fixture(t),{execute}=require('../packages/core/cli-result.cjs'),{main}=require('../xhy.cjs');
 const inputFile=path.join(f.root,'input.json');fs.writeFileSync(inputFile,JSON.stringify(f.input));
 const p=await execute(main,['operation','preview','article.migrate','--input',inputFile,'--run-dir',f.dir],f.deps);assert.equal(p.body.status,'preview');assert.equal(p.body.steps.every(s=>s.sent===false),true);
 const d=await execute(main,['operation','apply','--run-dir',f.dir,'--submit'],f.deps);assert.equal(d.body.status,'completed');assert.equal(d.body.data.counts.recordVerified,1);
 const help=await require('../article-cli.cjs').main(['help']);assert.ok(help.help.includes('preview'));
});
test('remote HTML pretending to be an image is rejected and existing same-association COS is reused',async t=>{
 const f=fixture(t),{download}=require('../packages/domain/article/download.cjs');
 await assert.rejects(()=>download({url:'https://example.test/image.png',kind:'image'},{directory:path.join(f.root,'bad-download'),fetcher:async()=>new Response('<html>login</html>',{headers:{'content-type':'image/png'}})}),{code:'RESOURCE_TYPE_MISMATCH'});
 const url='https://console.shanghuiyidisk.com/shy/225/ueditor/existing.png';f.input.articles[0].cover={url};f.deps.sourceFetcher=async()=>new Response(PNG,{headers:{'content-type':'image/png'}});
 await preview(f.input,f.dir,f.deps);const plan=runner.open(f.dir).plan;assert.ok(Object.values(plan.assets).some(a=>a.reuse?.url===url));
 f.state.objects.set('shy/225/ueditor/existing.png',require('../packages/domain/article/common.cjs').sha(PNG));assert.equal((await runner.operate(f.dir,'apply',f.deps)).status,'completed');assert.equal(f.state.puts.length,2);
});
test('different sources reuse verified asset bytes across runs, while each body gets its own object',async t=>{
 const f=fixture(t);await preview(f.input,f.dir,f.deps);await runner.operate(f.dir,'apply',f.deps);
 f.input.articles[0].source.id='another-source';const dir=path.join(f.root,'other-run');await preview(f.input,dir,f.deps);assert.equal((await runner.operate(dir,'apply',f.deps)).status,'completed');assert.equal(f.state.puts.length,4);assert.equal(f.state.records.size,2);
 assert.equal(runner.open(dir).state.steps.filter(s=>s.reused).length,4);
});
test('successful readback clears obsolete errors without replaying a create',async t=>{
 const f=fixture(t);await preview(f.input,f.dir,f.deps);await runner.operate(f.dir,'apply',f.deps);const record=f.state.records.get('101'),title=record.title;record.title='changed';
 assert.equal((await runner.operate(f.dir,'verify',f.deps)).records[0].error.code,'READBACK_MISMATCH');record.title=title;
 const result=await runner.operate(f.dir,'verify',f.deps);assert.equal(result.status,'completed');assert.equal(result.error,null);assert.equal(result.records[0].error,undefined);assert.equal(f.state.records.size,1);
});

// Sanitized structures from finished-v4 content manifests and dynamic download audits.
function manifestFixture(f,{stage='content',fields={},records}={}){
 const article=records||[{id:'stable-42',url:'https://source.test/news/42',title:'历史正文',publishTime:'2018-07-02 08:33:00',publish_date:'2018-07-02',content:'<p>原文</p>'}];
 fs.writeFileSync(path.join(f.root,'records.json'),JSON.stringify(article));
 const manifest={schemaVersion:'2.0',stage,status:'success',categories:[{status:'success',categoryIds:'8',contentCount:article.length,outerLinkCount:0,...(stage==='content'?{contentOutput:'records.json'}:{contentPath:'records.json'}),...fields}]};
 const file=path.join(f.root,'manifest.json');fs.writeFileSync(file,JSON.stringify(manifest));return file;
}
test('real content-stage field aliases and full timestamps survive import; repeat imports reuse source',async t=>{
 const f=fixture(t),{importManifest}=require('../packages/domain/article/import-manifest.cjs');const file=manifestFixture(f);
 for(const name of ['first','second']){
  const out=path.join(f.root,name+'.json');importManifest(file,out,{target:{shId:'225'},identity:{branchId:'0'}});
  const v=JSON.parse(fs.readFileSync(out));assert.equal(v.articles[0].publishTime,'2018-07-02 08:33:00');assert.equal(v.articles[0].provenance.timeDefaulted,false);
  const dir=path.join(f.root,name);await preview(v,dir,f.deps);assert.equal((await runner.operate(dir,'apply',f.deps)).status,'completed');
 }
 assert.equal(f.state.calls.filter(c=>c.action==='create').length,1);
});
test('manifest rejects absent identity, inconsistent counts and conflicting paths before writing content',t=>{
 const f=fixture(t),{importManifest}=require('../packages/domain/article/import-manifest.cjs');
 const noId=[{title:'local',publishTime:'2026-10-22',content:'<p>x</p>'}];
 const file=manifestFixture(f,{records:noId}),out=path.join(f.root,'normalized.json');
 for(let i=0;i<2;i++)assert.throws(()=>importManifest(file,out,{target:{shId:'225'}}),{code:'SOURCE_IDENTITY_REQUIRED'});
 assert.equal(fs.existsSync(path.join(f.root,'normalized-content')),false);
 for(const fields of [{contentCount:2},{contentOutput:null,contentCount:1},{contentPath:'different.json'}]){
  manifestFixture(f,{fields});assert.throws(()=>importManifest(file,out,{target:{shId:'225'}}),{code:'MANIFEST_UNSUPPORTED'});
 }
});
test('manifest accepts both legacy aliases, cos paths, video bundle and external records',t=>{
 const f=fixture(t),{importManifest}=require('../packages/domain/article/import-manifest.cjs');
 fs.writeFileSync(path.join(f.root,'outer.json'),JSON.stringify([{id:'external',url:'https://source.test/page',remoteUrl:'https://target.test/',title:'link',publish_date:'2026-10-22'}]));
 for(const [index,stage]of ['content','cos','video'].entries()){
  const file=manifestFixture(f,{stage,fields:stage==='content'?{outerLinkOutput:'outer.json',outerLinkCount:1}:{outerLinkPath:'outer.json',outerLinkCount:1}});
  let input=file,selectManifest;
  if(stage==='video'){input=path.join(f.root,'bundle.json');fs.writeFileSync(input,JSON.stringify({publishableManifests:['manifest.json']}));selectManifest='manifest.json';}
  const out=path.join(f.root,'stage-'+index+'.json');const r=importManifest(input,out,{target:{shId:'225'},selectManifest});assert.equal(r.count,2);assert.equal(r.timeDefaulted,1);
  const v=JSON.parse(fs.readFileSync(out));assert.equal(v.articles[1].remoteUrl,'https://target.test/');assert.equal(v.articles[1].source.url,'https://source.test/page');
 }
});
test('audited dynamic attachments are downloaded, patched in place and fully verified',async t=>{
 const f=fixture(t),{importManifest}=require('../packages/domain/article/import-manifest.cjs');
 const urls=[1,2,3,4].map(n=>'https://source.test/downloadfile.asp?pkid='+n);
 const resources=urls.map(url=>({kind:'attachment',attribute:'href',url}));
 const file=manifestFixture(f,{records:[{id:'dynamic',url:'https://source.test/news',title:'four files',publishTime:'2026-10-22 09:01:00',content:urls.map((url,i)=>'<a href="'+url+'">附件'+i+'</a>').join('')+'<a href="/about">普通链接</a>',_resourceAudit:{status:'success',currentResources:resources,sourceResources:resources}}]});
 const out=path.join(f.root,'normalized.json');importManifest(file,out,{target:{shId:'225'},identity:{branchId:'0'}});
 const requested=[];f.deps.sourceFetcher=async url=>{requested.push(url);return new Response('%PDF-1.4\nfile '+url,{headers:{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="attachment.pdf"'}});};
 await preview(JSON.parse(fs.readFileSync(out)),f.dir,f.deps);assert.deepEqual(requested,urls);const plan=runner.open(f.dir).plan;assert.equal(Object.keys(plan.assets).length,4);assert.deepEqual(plan.records[0].issues,[]);
 const done=await runner.operate(f.dir,'apply',f.deps);assert.equal(done.status,'completed',JSON.stringify(done.error));assert.equal(done.records[0].verification.resourcesVerified,true);assert.equal(done.records[0].verification.resourceCoverage.verifiedOccurrences,4);
 const html=fs.readFileSync(path.join(f.dir,'rendered/0.txt'),'utf8');for(const url of urls)assert.equal(html.includes(url),false);assert.ok(html.includes('href="/about"'));
 assert.equal(f.state.puts.length,5);
 const created=structuredClone(done.records[0].created);created.assets.pop();await assert.rejects(()=>require('../packages/domain/article/verify.cjs').verifyRecord(plan,plan.records[0],created,session,f.deps),{code:'READBACK_MISMATCH'});
});
test('missing audit occurrences block, and preserved missing resources never report complete',async t=>{
 const {importAudit}=require('../packages/domain/article/resources.cjs');
 for(const preserve of [false,true]){
  const f=fixture(t);f.input.articles[0].provenance={resourceAudit:importAudit({sourceResources:[{kind:'attachment',attribute:'href',url:'https://source.test/download?id=1'}]})};
  if(preserve)f.input.resourcePolicy={onMissing:'preserve'};
  await preview(f.input,f.dir,f.deps);const r=await runner.operate(f.dir,'apply',f.deps);assert.equal(r.status,'partial');assert.ok(r.records[0].issues.some(i=>i.code==='RESOURCE_COVERAGE_MISSING'));
  if(preserve)assert.equal(r.records[0].verification.resourcesVerified,false);else assert.equal(f.state.records.size,0);
 }
});
test('failed dynamic attachment downloads cannot silently pass and stale image URLs remain supported',async t=>{
 const {importAudit}=require('../packages/domain/article/resources.cjs'),f=fixture(t);
 fs.writeFileSync(path.join(f.root,'a.html'),'<p><a href="/download?id=1">文件</a></p>');f.input.articles[0].source.url='https://source.test/news';f.input.articles[0].provenance={resourceAudit:importAudit({currentResources:[{kind:'attachment',attribute:'href',url:'https://source.test/download?id=1'}]})};
 const p=await preview(f.input,f.dir,f.deps);assert.equal(p.records[0].status,'blocked');assert.ok(p.records[0].issues.some(i=>i.code==='RESOURCE_MISSING'));
 const a=discover('<img src="https://cdn.test/replaced.png">',{audit:importAudit({sourceResources:[{kind:'image',attribute:'src',url:'https://old.test/a.png'}]})});assert.deepEqual(a.issues,[]);
});
test('exact pending-before-dispatch state resumes once; mismatched evidence remains blocked',async t=>{
 const {mapping}=require('../packages/domain/article/mapping.cjs');
 for(const mismatch of [false,true]){
  const f=fixture(t,{external:true});await preview(f.input,f.dir,f.deps);const plan=runner.open(f.dir).plan;
  mapping(plan,plan.records[0],f.deps).write({status:'pending',runDir:path.resolve(f.dir),runId:plan.runId,planHash:mismatch?'wrong':plan.planHash});
  await runner.operate(f.dir,'reconcile',f.deps);const r=await runner.operate(f.dir,'resume',f.deps);
  assert.equal(r.status,mismatch?'partial':'completed');assert.equal(f.state.records.size,mismatch?0:1);
  if(!mismatch){assert.equal(r.records[0].pendingRecovered,true);await runner.operate(f.dir,'resume',f.deps);assert.equal(f.state.records.size,1);}
 }
});
test('resume repairs mapping after verified journal saved but final mapping update was interrupted',async t=>{
 const f=fixture(t);await preview(f.input,f.dir,f.deps);const done=await runner.operate(f.dir,'apply',f.deps),plan=runner.open(f.dir).plan;
 require('../packages/domain/article/mapping.cjs').mapping(plan,plan.records[0],f.deps).write({status:'created',runDir:f.dir,created:done.records[0].created});
 await runner.operate(f.dir,'resume',f.deps);const dir=path.join(f.root,'another-run');await preview(f.input,dir,f.deps);assert.equal((await runner.operate(dir,'apply',f.deps)).status,'completed');assert.equal(f.state.records.size,1);
});
test('403 stops the batch, is reported as rejected and cannot be replayed by resume/reconcile',async t=>{
 for(const at of ['create','authorize']){
  const f=fixture(t,{external:true});f.input.articles.push({...f.input.articles[0],source:{namespace:'test',id:'second'}});const original=f.deps.call;let denied=0;
  f.deps.call=async(s,a,p)=>a===at?(denied++,require('../packages/domain/article/api.cjs').call(s,a,p,{fetcher:async()=>new Response(JSON.stringify({errno:403,errmsg:'permission denied'}),{status:403})})):original(s,a,p);
  await preview(f.input,f.dir,f.deps);const r=await runner.operate(f.dir,'apply',f.deps);assert.equal(r.status,'partial');assert.equal(r.records[0].error.code,'PERMISSION_DENIED');assert.equal(r.records[1].status,'prepared');assert.equal(denied,1);
  const envelope=require('../packages/core/cli-result.cjs').result(['operation','apply'],r);assert.ok(['partial','rejected'].includes(envelope.writeOutcome));assert.ok(envelope.steps.some(s=>s.writeOutcome==='rejected'&&s.sent===true));
  const validate=new(require('ajv/dist/2020').default)({strict:false}).compile(require('../contracts/cli-result.schema.json'));assert.equal(validate(envelope),true,JSON.stringify(validate.errors));
  for(const command of ['resume','reconcile','verify'])await runner.operate(f.dir,command,f.deps);assert.equal(denied,1);assert.equal(f.state.records.size,0);
 }
});
test('HTML permission errors are definite while server errors remain unknown',async()=>{
 const api=require('../packages/domain/article/api.cjs');
 await assert.rejects(()=>api.call(session,'list',{}, {fetcher:async()=>new Response('<html>Forbidden</html>',{status:403})}),e=>e.code==='PERMISSION_DENIED'&&e.definiteRejection);
 await assert.rejects(()=>api.call(session,'list',{}, {fetcher:async()=>new Response('<html>error</html>',{status:500})}),{code:'NETWORK_UNKNOWN'});
});
