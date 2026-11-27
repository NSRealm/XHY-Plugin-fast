'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {prepare,guard,run}=require('../scripts/core.cjs'),{apiRequest,buildRequest}=require('../scripts/transport.cjs'),S=require('../scripts/session.cjs');
const {upload}=require('../scripts/upload.cjs'),{createHash}=require('node:crypto');
const session={schema:1,shId:'42',branchId:0,adminId:'90071992547409931',token:'synthetic-token',zToken:'synthetic-z',version:'test'};
const create={title:'Synthetic declaration',declarationSubject:3,publishTime:'2026-01-01 00:00:00',endTime:'2026-02-01 00:00:00',contentUrl:'https://console.shanghuiyidisk.com/shy/42/fullInput/test.txt'};
const temporary=()=>fs.mkdtempSync(path.join(os.tmpdir(),'declare-test-'));
function mock(){return async(s,m,e,p)=>{
 if(e==='/declaration/detail')return {data:{id:'100',shId:42,formId:'200',processTemplateId:9,docTemplates:[]}};
 if(e==='/declaration/form/pageWithAnswer')return {data:[{id:'300',shId:42,formId:'200',pageFieldAnswers:[{fields:[{id:'400',paramType:'subForm',refForm:'500',refId:'-1'}]}]}]};
 if(e==='/form/pageWithAnswer')return {data:[{id:'600',shId:42,formId:'500',pageFieldAnswers:[{fields:[{id:'700',paramType:'input',refId:'-1'}]}]}]};
 if(e==='/declaration/docTemplate/list')return {data:[{id:'800',templateTypeBoList:[{id:'801'}]}]};
 if(e==='/declaration/projectType/projectTypes')return {data:[{id:'900'}]};
 if(e==='/declaration/process/getNodesByTemplateId')return {data:[{id:'1000'},{id:'1001'}]};
 if(e==='/declaration/list')return {data:{total:0,list:[]}};
 throw Error('Unexpected request '+e);
};}
test('write preview is offline and defaults to unpublished',async()=>{let called=0;const r=await run({session:{shId:'42'},endpoint:'/declaration/create',method:'json',params:create,call:async()=>called++});assert.equal(called,0);assert.equal(r.params.publishStatus,false);assert.equal(r.preview,true);});
test('POST definition read classified as read; filled record and unknown GET blocked',()=>{assert.equal(prepare('/declaration/form/pageWithAnswer','form',{recordId:''},'42').mode,'read');assert.throws(()=>prepare('/form/pageWithAnswer','get',{recordId:'7'},'42'));assert.throws(()=>prepare('/form/delete','get',{id:'7'},'42'));});
test('record export checks association, project and template before file generation',async()=>{
 const dir=temporary();let exports=0,wrongRecord=false,wrongTemplate=false;
 const call=async(s,m,e,p)=>{
  if(e==='/declaration/recordDetail')return {data:{id:'710',shId:42,declarationId:wrongRecord?'999':'100'}};
  if(e==='/declaration/docTemplate/list')return {data:[{id:wrongTemplate?'999':'800'}]};
  if(e==='/declaration/getApplyDocByDeclarationRecordId'){exports++;return {errno:0,data:'https://pcweb.shanghuiyidisk.com/shy/42/word/test.docx'};}
  return mock()(s,m,e,p);
 };
 const options={session,endpoint:'/declaration/getApplyDocByDeclarationRecordId',method:'get',params:{recordId:'710',templateId:'800'},target:'100',call};
 try{
  assert.throws(()=>prepare(options.endpoint,'get',{recordId:'710'},'42'));
  assert.throws(()=>prepare(options.endpoint,'get',{...options.params,docTemplate:'https://example.invalid/template.docx'},'42'));
  await assert.rejects(run({...options,target:undefined,out:path.join(dir,'no-target.json')}));
  wrongRecord=true;await assert.rejects(run({...options,out:path.join(dir,'wrong-record.json')}),/答卷不属于/);wrongRecord=false;
  wrongTemplate=true;await assert.rejects(run({...options,out:path.join(dir,'wrong-template.json')}),/模板不属于/);wrongTemplate=false;
  assert.equal(exports,0);await run({...options,out:path.join(dir,'ok.json')});assert.equal(exports,1);
  await assert.rejects(run({...options,out:path.join(dir,'ok.json')}));assert.equal(exports,1);
 }finally{fs.rmSync(dir,{recursive:true});}
});
test('nested association mismatch and imprecise IDs rejected',()=>{assert.throws(()=>prepare('/declaration/docTemplate/add','json',{templateTypeBoList:[{shId:'99'}]},'42'));assert.throws(()=>prepare('/form/save','json',{id:90071992547409930},'42'));assert.equal(prepare('/form/save','json',{id:'90071992547409931'},'42').params.id,'90071992547409931');});
test('subform field belongs to the selected project',async()=>{await guard(session,prepare('/form/save','json',{id:'700',formId:'500',pageId:'600',refId:'-1'},'42'),'100',mock());await assert.rejects(guard(session,prepare('/form/save','json',{id:'700',formId:'200',pageId:'300'},'42'),'100',mock()));});
test('cross project page and workflow jump rejected',async()=>{await assert.rejects(guard(session,prepare('/declaration/form/updatePage','json',{id:'999',formId:'200',declareId:'100'},'42'),'100',mock()));await assert.rejects(guard(session,prepare('/declaration/process/updateProcessNode','json',{type:'start',id:'1000',templateId:9,declareId:'100',passId:'999'},'42'),'100',mock()));});
test('template type row ownership and resource association checked',async()=>{await assert.rejects(guard(session,prepare('/declaration/docTemplate/update','json',{id:'800',declarationId:'100',templateTypeBoList:[{id:'999',templateId:'800',declarationId:'100',projectTypeId:'0'}]},'42'),'100',mock()));await assert.rejects(guard(session,prepare('/declaration/create','json',{...create,contentUrl:'https://console.shanghuiyidisk.com/shy/99/doc/x'},'42'),null,mock()));});
test('duplicate creation guarded before write',async()=>{await assert.rejects(guard(session,prepare('/declaration/create','json',create,'42'),null,async()=>({data:{total:1,list:[{title:create.title}]}})));});
test('pageNum cannot redirect an otherwise valid field request',async()=>{await assert.rejects(guard(session,prepare('/form/save','json',{id:'700',formId:'500',pageId:'600',pageNum:'999'},'42'),'100',mock()));});
test('read definition ownership mismatch is not saved as a successful response',async()=>{const dir=temporary(),out=path.join(dir,'read.json');try{await assert.rejects(run({session,endpoint:'/form/pageWithAnswer',method:'get',params:{formId:'200',recordId:''},out,call:async()=>({errno:0,data:[{shId:99,formId:'200'}]})}));const report=JSON.parse(fs.readFileSync(out));assert.equal(report.phase,'error-or-unknown');assert.equal(report.data,undefined);}finally{fs.rmSync(dir,{recursive:true});}});
test('network uncertainty leaves marker and forbids replay',async()=>{const dir=temporary(),out=path.join(dir,'execution.json');let writes=0;const call=async(s,m,e,p)=>{if(e==='/declaration/create'){writes++;throw Error('Unknown result');}return mock()(s,m,e,p);};const options={session,endpoint:'/declaration/create',method:'json',params:create,submit:true,out,call};try{await assert.rejects(run(options));assert.equal(JSON.parse(fs.readFileSync(out)).phase,'error-or-unknown');assert.ok(fs.existsSync(out+'.pending'));await assert.rejects(run(options));assert.equal(writes,1);}finally{fs.rmSync(dir,{recursive:true});}});
test('expired HTTP response is not retried and secret text is redacted',async()=>{let count=0;const s={...session};await assert.rejects(apiRequest(s,'get','/declaration/list',{}, {fetcher:async()=>{count++;return {status:401};}}));assert.equal(count,1);assert.equal(s.expired,true);await assert.rejects(apiRequest({...session},'get','/declaration/list',{}, {fetcher:async()=>({ok:false,status:403,json:async()=>({errno:403,errmsg:session.token})})}),e=>!e.message.includes(session.token));});
test('signing scopes request and blocks URL escape',()=>{const req=buildRequest(session,'form','/declaration/list',{page:1,filter:['a','b']});assert.match(req.init.body,/shId=42/);assert.match(req.init.body,/filter%5B0%5D=a/);assert.throws(()=>buildRequest(session,'get','//evil.example',{}));});
test('ambiguous sessions and legacy read do not rewrite caches',()=>{const dir=temporary(),records=path.join(dir,'sessions');fs.mkdirSync(records);const decode=(action,x)=>x;try{for(const branch of [0,1]){const s={...session,branchId:branch};fs.writeFileSync(path.join(records,`42_${branch}_${session.adminId}.dpapi`),Buffer.from(JSON.stringify(s)).toString('base64'));}assert.throws(()=>S.load(dir,{shId:'42'},decode));assert.equal(S.load(dir,{shId:'42',branchId:1},decode).branchId,1);assert.equal(fs.readdirSync(records).length,2);}finally{fs.rmSync(dir,{recursive:true});}});
test('copied package works outside source repository without credentials/dependencies',()=>{const dir=temporary();try{fs.cpSync(path.join(__dirname,'../scripts'),path.join(dir,'scripts'),{recursive:true});const r=spawnSync(process.execPath,[path.join(dir,'scripts/declare.cjs'),'catalog'],{cwd:dir,encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout)['/form/save'].mode,'write');const input=path.join(dir,'create.json');fs.writeFileSync(input,JSON.stringify(create));const preview=spawnSync(process.execPath,[path.join(dir,'scripts/declare.cjs'),'request','--sh-id','42','--method','json','--path','/declaration/create','--params',input],{cwd:dir,encoding:'utf8'});assert.equal(preview.status,0,preview.stderr);assert.equal(JSON.parse(preview.stdout).preview,true);}finally{fs.rmSync(dir,{recursive:true});}});
test('HTML introduction uses supported txt upload name without changing source bytes',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'declare-html-')),file=path.join(dir,'intro.html');
 try{fs.writeFileSync(file,'<p>text</p>');const r=await upload({session,file,typeName:'fullInput'});assert.equal(r.fileName,'intro.txt');assert.equal(r.sha256,createHash('sha256').update('<p>text</p>').digest('hex'));assert.equal(fs.readFileSync(file,'utf8'),'<p>text</p>');}finally{fs.rmSync(dir,{recursive:true});}
});
test('upload hashes bytes, uses temporary credentials, registers once, and prevents replay',async()=>{
 const dir=temporary(),file=path.join(dir,'sample.docx'),out=path.join(dir,'report.json'),bytes=Buffer.from('synthetic fixture');fs.writeFileSync(file,bytes);let network=0,puts=0,registers=0;
 class COS{constructor(o){assert.equal(o.SecretId,'temporary-id');assert.notEqual(o.SecretKey,session.token);}putObject(args,done){puts++;assert.equal(args.Key,'shy/42/doc/test.docx');done(null,{statusCode:200,ETag:createHash('md5').update(bytes).digest('hex')});}}
 const fetcher=async(url,init)=>{network++;if(url.includes('/resource/'))return {ok:true,status:200,json:async()=>({errno:0,data:{key:'shy/42/doc/test.docx',credentials:{tmpSecretId:'temporary-id',tmpSecretKey:'temporary-key',sessionToken:'temporary-token'}}})};assert.equal(init.headers.Referer,'https://www.shanghuiyi.com/console/');return {ok:true,arrayBuffer:async()=>bytes};};
 const options={session,file,out,typeName:'doc',submit:true,COSClass:COS,fetcher,call:async()=>{registers++;return {errno:0};}};
 try{const preview=await upload({...options,submit:false,out:undefined});assert.equal(preview.preview,true);assert.equal(network,0);const r=await upload(options);assert.equal(r.stage,'complete');assert.equal(puts,1);assert.equal(registers,1);assert.ok(!fs.readFileSync(out,'utf8').includes('temporary-key'));await assert.rejects(upload(options));assert.equal(puts,1);}finally{fs.rmSync(dir,{recursive:true});}
});
test('upload registration uncertainty retains uploaded object evidence without replay',async()=>{
 const dir=temporary(),file=path.join(dir,'sample.docx'),out=path.join(dir,'report.json'),bytes=Buffer.from('fixture');fs.writeFileSync(file,bytes);let puts=0;
 class COS{putObject(args,done){puts++;done(null,{statusCode:200,ETag:createHash('md5').update(bytes).digest('hex')});}}
 const fetcher=async url=>url.includes('/resource/')?{ok:true,status:200,json:async()=>({errno:0,data:{key:'shy/42/form/test.docx',credentials:{tmpSecretId:'id',tmpSecretKey:'key',sessionToken:'session'}}})}:{ok:true,arrayBuffer:async()=>bytes};
 try{await assert.rejects(upload({session,file,out,typeName:'form',submit:true,COSClass:COS,fetcher,call:async()=>{throw Error('uncertain');}}));const report=JSON.parse(fs.readFileSync(out));assert.equal(report.stage,'registering');assert.ok(report.url);assert.equal(puts,1);}finally{fs.rmSync(dir,{recursive:true});}
});
test('same zero page ID in separate child forms uses both form and page ownership',async()=>{
 const call=async(s,m,e,p)=>{
  if(e==='/declaration/form/pageWithAnswer')return {data:[{id:'300',shId:42,formId:'200',pageFieldAnswers:[{fields:[{paramType:'subForm',refForm:'500'},{paramType:'subForm',refForm:'501'}]}]}]};
  if(e==='/form/pageWithAnswer')return {data:[{id:'0',shId:42,formId:p.formId,pageFieldAnswers:[{fields:[]}]}]};
  return mock()(s,m,e,p);
 };
 await guard(session,prepare('/form/save','json',{formId:'501',pageId:'0',pageNum:'0',refId:'-1'},'42'),'100',call);
 await assert.rejects(guard(session,prepare('/form/save','json',{formId:'999',pageId:'0'},'42'),'100',call));
});


test('default shared directory and explicit directory override use synthetic caches',()=>{
 const root=temporary(),old=process.env.LOCALAPPDATA,oldOverride=process.env.DECLARE_SESSION_DIR;
 try {
  process.env.LOCALAPPDATA=root;delete process.env.DECLARE_SESSION_DIR;
  const shared=require('../scripts/mms/chamber-session-path.cjs').chamberSessionDirectory();
  fs.mkdirSync(shared,{recursive:true});
  const key=[session.shId,session.branchId,session.adminId].join('_')+'.dpapi';
  S.importSession(shared,session,(action,value)=>value||'OK');
  assert.equal(fs.existsSync(path.join(shared,key)),true);
  assert.equal(fs.existsSync(path.join(shared,'sessions')),false);
  const decode=(action,value)=>value;
  assert.equal(S.load(undefined,{shId:'42'},decode).adminId,session.adminId);
  const explicit=path.join(root,'explicit');fs.mkdirSync(explicit);
  assert.deepEqual(S.list(explicit,decode),[]);
  process.env.DECLARE_SESSION_DIR=explicit;assert.deepEqual(S.list(undefined,decode),[]);
  assert.equal(S.list(shared,decode).length,1);
 }finally{if(old===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=old;if(oldOverride===undefined)delete process.env.DECLARE_SESSION_DIR;else process.env.DECLARE_SESSION_DIR=oldOverride;fs.rmSync(root,{recursive:true,force:true});}
});
