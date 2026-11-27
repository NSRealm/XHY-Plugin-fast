'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const W=require('../scripts/workflow.cjs'),C=require('../scripts/core.cjs');
const {spawnSync}=require('node:child_process');
const session={shId:'42',branchId:'0',adminId:'81',chamberName:'Synthetic test',token:'not-real',zToken:'not-real'};
const ref=s=>({$ref:s});
test('explicit authorization recovery retains evidence and rejects any upload-started checkpoint',async()=>{
 for(const stage of ['authorizing','uploading','registering']){
  const f=fixture();try{
   fs.writeFileSync(path.join(f.root,'intro.txt'),'fixture');const sha=W.digest(Buffer.from('fixture'));
   f.plan.steps=[{key:'intro',action:'upload',typeName:'fullInput',file:'intro.txt',sha256:sha}];fs.writeFileSync(f.planFile,JSON.stringify(f.plan));let calls=0;
   const deps={verifyUpload:async()=>{},upload:async({out})=>{calls++;if(calls===1){fs.writeFileSync(out,JSON.stringify({stage,sha256:sha,shId:'42',typeName:'fullInput',...(stage!=='authorizing'?{key:'shy/42/x'}:{})}));throw Error('failed');}const r={stage:'complete',sha256:sha,url:'https://console.shanghuiyidisk.com/shy/42/fullInput/x'};fs.writeFileSync(out,JSON.stringify(r));return r;}};
   await assert.rejects(f.execute({deps}));await assert.rejects(f.execute({deps,mode:'resume'}),/不重传/);
   if(stage==='authorizing'){await f.execute({deps,mode:'resume',retryUploadAuthorization:true});const s=JSON.parse(fs.readFileSync(path.join(f.runDir,'state.json')));assert.equal(s.uploadRecoveries.length,1);assert.ok(fs.existsSync(s.uploadRecoveries[0].previousOut));assert.equal(calls,2);}
   else{await assert.rejects(f.execute({deps,mode:'resume',retryUploadAuthorization:true}),/不重传/);assert.equal(calls,1);}
  }finally{f.cleanup();}
 }
});
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'declare-flow-')),planFile=path.join(root,'plan.json'),runDir=path.join(root,'run');
 const plan={version:1,target:{shId:'42',branchId:'0',adminId:'81',chamberName:'Synthetic test'},steps:[
  {key:'project',action:'request',method:'json',path:'/declaration/create',effect:'create',params:{title:'Example',declarationSubject:3,publishTime:'2026-01-01 00:00:00',endTime:'2026-02-01 23:59:59',publishStatus:false,contentUrl:'https://console.shanghuiyidisk.com/shy/42/fullInput/fixture.txt'},verify:{method:'get',path:'/declaration/list',params:{page:1,size:100,title:'Example'},at:'list',match:{title:'Example'},expect:{shId:'42',publishStatus:false}}},
  {key:'page',action:'request',method:'form',path:'/declaration/form/pageWithAnswer',params:{declareId:ref('project.id'),formId:ref('project.formId'),recordId:''},match:{flag:6},pin:['id','formId']},
  {key:'name',action:'request',method:'json',path:'/form/save',effect:'create',target:ref('project.id'),params:{formId:ref('project.formId'),pageId:ref('page.id'),pageNum:ref('page.id'),fieldName:'Example field',paramType:'input',refId:'-1',required:false},verify:{method:'form',path:'/declaration/form/pageWithAnswer',params:{declareId:ref('project.id'),formId:ref('project.formId'),recordId:''},at:'*.pageFieldAnswers.*.fields.*',match:{fieldName:'Example field'},expect:{paramType:'input',required:false}}}
 ]};
 fs.writeFileSync(planFile,JSON.stringify(plan));
 const data={project:null,pageId:'300',fields:[],writes:[],failAfter:null,failBefore:null};
 const call=async(s,m,e,p)=>{
  if(e==='/declaration/list')return {errno:0,data:{list:data.project?[data.project]:[],total:data.project?1:0}};
  if(e==='/declaration/detail')return {errno:0,data:data.project};
  if(e==='/declaration/form/pageWithAnswer')return {errno:0,data:[{id:data.pageId,formId:'200',shId:42,flag:6,pageFieldAnswers:[{fields:data.fields}]}]};
  if(e==='/declaration/create'){data.writes.push(e);data.project={...p,id:'100',formId:'200',processTemplateId:9,shId:42};}
  else if(e==='/form/save'){data.writes.push(e);data.fields.push({...p,id:'400',shId:42});}
  else throw Error('Unexpected path '+e);
  if(data.failAfter===e)throw Error('Simulated response loss');
  return {errno:0};
 };
 const run=async options=>{if(data.failBefore===options.endpoint&&options.submit){data.failBefore=null;throw Error('Simulated local preflight rejection');}return C.run({...options,call});};
 const execute=options=>W.execute({planFile,runDir,session,deps:{run},submit:true,...options});
 return {root,planFile,runDir,plan,data,execute,run,cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('preview validates forward references without login, writes or run directory',async()=>{const f=fixture();try{const v=await f.execute({mode:'preview',session:undefined});assert.equal(v.preview,true);assert.equal(f.data.writes.length,0);assert.equal(fs.existsSync(f.runDir),false);f.plan.steps[0].params.contentUrl=ref('future.url');assert.throws(()=>W.validate(f.plan,f.root),/前面/);}finally{f.cleanup();}});
test('new run resolves dynamic IDs, verifies every write, then resume and verify write nothing',async()=>{const f=fixture();try{assert.equal((await f.execute()).status,'complete');assert.equal(f.data.fields[0].pageId,'300');assert.equal((await f.execute({mode:'resume'})).status,'complete');const v=await f.execute({mode:'verify'});assert.equal(v.passed,true);assert.equal(v.checks.length,3);assert.equal(f.data.writes.length,2);assert.equal(v.filledExportVerified,false);}finally{f.cleanup();}});
test('server applied create but response lost: resume reconciles and never creates twice',async()=>{const f=fixture();try{f.data.failAfter='/declaration/create';await assert.rejects(f.execute(),/response loss/);f.data.failAfter=null;await f.execute({mode:'resume'});assert.equal(f.data.writes.filter(e=>e==='/declaration/create').length,1);const s=JSON.parse(fs.readFileSync(path.join(f.runDir,'state.json')));assert.equal(s.steps.project.recoveredByRead,true);}finally{f.cleanup();}});
test('uncertain field write without matching readback is never replayed',async()=>{const f=fixture();try{f.data.failAfter='/form/save';await assert.rejects(f.execute());f.data.fields=[];f.data.failAfter=null;await assert.rejects(f.execute({mode:'resume'}),/未重放/);assert.equal(f.data.writes.filter(e=>e==='/form/save').length,1);}finally{f.cleanup();}});
test('local rejection before pending marker resumes only unsent work',async()=>{const f=fixture();try{f.data.failBefore='/form/save';await assert.rejects(f.execute(),/local preflight/);await f.execute({mode:'resume'});assert.equal(f.data.writes.length,2);}finally{f.cleanup();}});
test('fresh run cannot silently adopt an existing project',async()=>{const f=fixture();try{f.data.project={id:'999',title:'Example',shId:42,publishStatus:false};await assert.rejects(f.execute(),/禁止自动认领/);assert.equal(f.data.writes.length,0);}finally{f.cleanup();}});
test('plan mutation, identity mismatch and concurrent execution are rejected',async()=>{const f=fixture();try{await assert.rejects(f.execute({session:{...session,adminId:'82'}}),/目标不符/);await f.execute();f.plan.steps[0].params.title='Other';fs.writeFileSync(f.planFile,JSON.stringify(f.plan));await assert.rejects(f.execute({mode:'resume'}),/计划已改变/);fs.writeFileSync(path.join(f.runDir,'workflow.lock'),JSON.stringify({pid:process.pid,host:os.hostname()}));await assert.rejects(f.execute({mode:'resume',recoverLock:true}),/仍在运行/);}finally{f.cleanup();}});
test('read references stay pinned; completed mutation drift blocks resume',async()=>{const f=fixture();try{await f.execute();f.data.pageId='999';await assert.rejects(f.execute({mode:'resume'}),/查询引用已变化/);f.data.pageId='300';f.data.fields[0].paramType='textarea';await assert.rejects(f.execute({mode:'resume'}),/发生变化/);assert.equal(f.data.writes.length,2);}finally{f.cleanup();}});
test('verification detects replaced IDs and replaces an old passing report when a later read fails',async()=>{const f=fixture();try{await f.execute();assert.equal((await f.execute({mode:'verify'})).passed,true);f.data.fields[0].id='999';const changed=await f.execute({mode:'verify'});assert.equal(changed.passed,false);assert.equal(changed.checks.find(x=>x.key==='name').reason,'object-replaced');f.data.fields[0].id='400';assert.equal((await f.execute({mode:'verify'})).passed,true);f.data.pageId='999';await assert.rejects(f.execute({mode:'verify'}));const report=JSON.parse(fs.readFileSync(path.join(f.runDir,'verification.json')));assert.equal(report.passed,false);assert.equal(report.status,'error');assert.equal(f.data.writes.length,2);}finally{f.cleanup();}});
test('incomplete upload does not repeat COS; complete receipt can recover a lost local checkpoint',async()=>{
 const f=fixture();try{
  const file=path.join(f.root,'intro.txt');fs.writeFileSync(file,'fixture');const sha=W.digest(Buffer.from('fixture'));
  f.plan.steps=[{key:'intro',action:'upload',typeName:'fullInput',file:'intro.txt',sha256:sha}];fs.writeFileSync(f.planFile,JSON.stringify(f.plan));let puts=0;
  const upload=async({out})=>{puts++;fs.writeFileSync(out,JSON.stringify({stage:'registering',sha256:sha}));throw Error('lost');};
  const run=opts=>f.execute({deps:{upload,verifyUpload:async()=>{}},...opts});
  await assert.rejects(run());await assert.rejects(run({mode:'resume'}),/不重传/);assert.equal(puts,1);
  const state=JSON.parse(fs.readFileSync(path.join(f.runDir,'state.json')));fs.writeFileSync(state.steps.intro.out,JSON.stringify({stage:'complete',sha256:sha,url:'https://console.shanghuiyidisk.com/shy/42/fullInput/x'}));
  await run({mode:'resume'});assert.equal(puts,1);
 }finally{f.cleanup();}
});
test('source changes block even preview before any external work',async()=>{const f=fixture();try{fs.writeFileSync(path.join(f.root,'source.txt'),'new');f.plan.steps=[{key:'intro',action:'upload',typeName:'fullInput',file:'source.txt',sha256:W.digest(Buffer.from('old'))}];fs.writeFileSync(f.planFile,JSON.stringify(f.plan));await assert.rejects(f.execute({mode:'preview'}),/源文件哈希变化/);assert.equal(f.data.writes.length,0);}finally{f.cleanup();}});
test('business step keys containing secret survive checkpoint redaction',async()=>{const f=fixture();try{f.plan.steps[0].key='project-secret';fs.writeFileSync(f.planFile,JSON.stringify(f.plan).replaceAll('project.','project-secret.'));await f.execute();await f.execute({mode:'resume'});const state=JSON.parse(fs.readFileSync(path.join(f.runDir,'state.json')));assert.equal(state.results['project-secret'].id,'100');assert.equal(f.data.writes.length,2);}finally{f.cleanup();}});
test('upload local preflight failure without pending receipt can safely continue',async()=>{const f=fixture();try{fs.writeFileSync(path.join(f.root,'intro.txt'),'fixture');f.plan.steps=[{key:'intro',action:'upload',typeName:'fullInput',file:'intro.txt',sha256:W.digest(Buffer.from('fixture'))}];fs.writeFileSync(f.planFile,JSON.stringify(f.plan));let attempts=0,uploads=0;const upload=async({out})=>{attempts++;if(attempts===1)throw Error('Missing local SDK');uploads++;const r={stage:'complete',url:'https://console.shanghuiyidisk.com/shy/42/fullInput/x',sha256:f.plan.steps[0].sha256};fs.writeFileSync(out,JSON.stringify(r));return r;};const deps={upload,verifyUpload:async()=>{}};await assert.rejects(f.execute({deps}),/local SDK/);await f.execute({deps,mode:'resume'});assert.equal(uploads,1);}finally{f.cleanup();}});
test('unavailable Python is caught before the first business call',async()=>{const f=fixture();try{fs.writeFileSync(path.join(f.root,'source.docx'),'fixture');f.plan.steps.push({key:'doc',action:'template',file:'source.docx',sha256:W.digest(Buffer.from('fixture')),spec:{bindings:{},edits:[]}});fs.writeFileSync(f.planFile,JSON.stringify(f.plan));let calls=0;await assert.rejects(f.execute({deps:{spawn:()=>({status:1}),run:async()=>calls++}}),/Python环境不可用/);assert.equal(calls,0);assert.equal(fs.existsSync(f.runDir),false);}finally{f.cleanup();}});
test('template binding and upload consume this run IDs and recover without another upload',async()=>{
 const f=fixture();try{
  const python=process.env.DECLARE_TEST_PYTHON||'python',file=path.join(f.root,'source.docx');
  const made=spawnSync(python,['-c','import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w") as z:z.writestr("word/document.xml",\'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>\')',file],{encoding:'utf8',windowsHide:true});
  assert.equal(made.status,0,String(made.stderr||made.error));
  f.plan.steps.push({key:'doc',action:'template',file:'source.docx',sha256:W.digest(fs.readFileSync(file)),spec:{bindings:{fields:{name:ref('name')}},requiredFields:['name'],edits:[{part:'word/document.xml',paragraph:0,expectedText:'',text:'{{field:name}}'}]}});
  f.plan.steps.push({key:'doc-upload',action:'upload',file:ref('doc.file'),sha256:ref('doc.sha256'),typeName:'doc'});fs.writeFileSync(f.planFile,JSON.stringify(f.plan));
  let uploads=0;const upload=async({file,out})=>{uploads++;const r={stage:'complete',sha256:W.digest(fs.readFileSync(file)),url:'https://console.shanghuiyidisk.com/shy/42/doc/synthetic.docx'};fs.writeFileSync(out,JSON.stringify(r));return r;};
  const deps={run:f.run,upload,verifyUpload:async()=>{}};
  await f.execute({python,deps});await f.execute({mode:'resume',python,deps});assert.equal(uploads,1);
  const report=await f.execute({mode:'verify',python,deps});assert.equal(report.passed,true);assert.equal(report.checks.length,5);
  const state=JSON.parse(fs.readFileSync(path.join(f.runDir,'state.json')));assert.equal(state.results.doc.fieldMarkerCount,1);assert.deepEqual(state.results.doc.fieldKeys,['name']);
 }finally{f.cleanup();}
});
