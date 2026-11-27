'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const P=require('../scripts/project.cjs'),W=require('../scripts/workflow.cjs'),C=require('../scripts/core.cjs');
const python=process.env.DECLARE_TEST_PYTHON||'python',session={shId:'42',branchId:'0',adminId:'81',chamberName:'合成协会',token:'synthetic',zToken:'synthetic'};
test('offline preflight checks real slots and dependency availability before loading a session',async()=>{const f=makeFixture();try{
 const deps={...f.deps,resolveSDK:()=>true};const r=await f.execute({mode:'preflight',session:undefined,deps});assert.equal(r.ready,true);assert.equal(r.templateSlotsVerified,true);assert.equal(f.data.writes.length,0);assert.equal(f.data.uploads.length,0);
 const unavailable=await f.execute({mode:'preflight',session:undefined,deps:{...deps,resolveSDK:()=>{throw Error('missing');}}});assert.equal(unavailable.ready,false);
 f.plan.templates[0].slots[0].expectedText='incorrect';f.savePlan();await assert.rejects(f.execute({mode:'preflight',deps}),/槽位预检失败/);assert.equal(f.data.writes.length,0);
}finally{f.cleanup();}});
function makeFixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'declare-project-')),planFile=path.join(root,'business.json'),runDir=path.join(root,'run');
 fs.writeFileSync(path.join(root,'intro.txt'),'合成填报说明');
 const source=file=>({file,sha256:W.digest(fs.readFileSync(path.join(root,file)))});
 const writeDoc=(file,count)=>{const s=spawnSync(python,['-c','import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w") as z:z.writestr("word/document.xml",\'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>\'+"<w:p/>"*int(sys.argv[2])+\'</w:body></w:document>\')',path.join(root,file),String(count)],{encoding:'utf8',windowsHide:true});assert.equal(s.status,0,String(s.stderr||s.error));};
 const slots=tokens=>tokens.map((text,paragraph)=>({part:'word/document.xml',paragraph,expectedText:'',text}));
 writeDoc('main.docx',9);writeDoc('person.docx',2);writeDoc('company.docx',1);
 const plan={version:1,target:{shId:'42',branchId:'0',adminId:'81',chamberName:'合成协会'},project:{title:'合成科技申报',subject:3,publishTime:'2026-10-04 00:00:00',endTime:'2026-11-04 23:59:59',introduction:source('intro.txt')},unusedDefaults:'hide',pages:[
  {key:'basic',name:'基本信息',role:'project',fields:[{key:'project-name',name:'项目名称',type:'input',required:true,reuse:{property:'projectName'}},{key:'summary',name:'成果简介',type:'fullInput',reuse:{name:'项目介绍'}}]},
  {key:'catalogues',name:'证明目录',role:'general',fields:[{key:'applications',name:'应用单位',type:'subForm',repeat:10,columns:[{key:'app-name',name:'应用单位名称',type:'input'},{key:'app-date',name:'应用日期',type:'date'}]},{key:'patents',name:'知识产权',type:'subForm',repeat:5,columns:[{key:'patent-name',name:'知识产权名称',type:'input'}]}]},
  {key:'people',name:'主要完成人',role:'person',repeat:2,fields:[{key:'person-name',name:'姓名',type:'input',reuse:{property:'username'}},{key:'person-role',name:'贡献',type:'textarea',limits:{maxLimitLength:300}}]},
  {key:'companies',name:'完成单位',role:'company',repeat:3,fields:[{key:'company-name',name:'单位名称',type:'input',reuse:{property:'companyName'}}]}
 ],category:{name:'综合奖'},templates:[
  {key:'main',kind:'main',name:'合成申报书',...source('main.docx'),slots:slots(['{{field:project-name}}','{{rich:summary}}','{{field:applications}}','{{column:app-name}}','{{column:app-date}}','{{field:patents}}','{{column:patent-name}}','{{page:people}}','{{page:companies}}'])},
  {key:'person',kind:'page',page:'people',...source('person.docx'),slots:slots(['{{field:person-name}}','{{field:person-role}}'])},
  {key:'company',kind:'page',page:'companies',...source('company.docx'),slots:slots(['{{field:company-name}}'])}
 ],signoff:{fieldName:'盖章申报书'}};
 const savePlan=()=>fs.writeFileSync(planFile,JSON.stringify(plan));savePlan();
 let counter=90071992547410000n;const id=()=>String(counter++),data={project:null,pages:[],subs:new Map(),types:[],templates:[],nodes:[],writes:[],uploads:[],resources:new Map(),fault:null};
 function field(page,name,property){return {id:id(),shId:42,formId:page.formId,pageId:page.id,fieldName:name,fieldProperty:property,paramType:'input',refId:'-1',refForm:'0',option:[],formParamLimit:{},required:true,fixed:true,onShow:1,canExport:true,editable:true,sortOrder:1};}
 function page(flag,names,formId=data.project.formId){const pg={id:id(),shId:42,formId,flag,pageName:'默认'+flag,sortOrder:data.pages.length+1,multiAble:false,multiLimit:0,required:false,pageFieldAnswers:[{fields:[]}]};pg.pageFieldAnswers[0].fields=names.map(([n,p],i)=>({...field(pg,n,p),sortOrder:i+1}));return pg;}
 const cloned=x=>JSON.parse(JSON.stringify(x));
 async function call(s,m,e,p){
  let result;
  if(e==='/declaration/list')return {errno:0,data:{total:data.project?1:0,list:data.project?[cloned(data.project)]:[]}};
  if(e==='/declaration/detail')return {errno:0,data:cloned(data.project)};
  if(e==='/declaration/form/pageWithAnswer')return {errno:0,data:cloned(data.pages)};
  if(e==='/form/pageWithAnswer')return {errno:0,data:cloned(data.subs.get(p.formId)||[])};
  if(e==='/declaration/projectType/projectTypes')return {errno:0,data:cloned(data.types)};
  if(e==='/declaration/docTemplate/list')return {errno:0,data:cloned(data.templates)};
  if(e==='/declaration/process/getNodesByTemplateId')return {errno:0,data:cloned(data.nodes)};
  if(data.rejectBefore?.(e,p))throw Error('接口失败：HTTP 200，errno=534，合成字段提示保存错误');
  data.writes.push({e,p:cloned(p)});
  if(e==='/declaration/create'){
   data.project={...p,id:id(),formId:id(),shId:42,processTemplateId:9};
   const mainFlag=p.declarationSubject===1?30:p.declarationSubject===2?29:6;
   data.pages.push(page(mainFlag,[['项目名称','projectName'],['项目介绍','']]));data.pages.push(page(4,[['单位名称','companyName'],['默认职务','companyJob']]));data.pages.push(page(5,[['申报人姓名','username'],['身份证号','idCard']]));
   if(data.onlyMainPage)data.pages=data.pages.filter(x=>x.flag===mainFlag);
   data.types=[{id:id(),name:'默认类型',publishStatus:true}];data.nodes=[{id:id(),type:'start',name:'开始',sortOrder:1,templateId:9,sendMessage:false,operatorId:['0'],approvers:[{id:'0',type:'applyUser'}]},{id:id(),type:'end',name:'结束',sortOrder:5,templateId:9,sendMessage:false}];data.nodes[0].passId=data.nodes[1].id;
  }else if(e==='/declaration/form/addPage'){data.pages.push({...page(-1,[]),...p,id:id()});}
  else if(e==='/declaration/form/updatePage'){Object.assign(data.pages.find(x=>x.id===p.id),p);}
  else if(e==='/form/save'){
   const pg=[...data.pages,...[...data.subs.values()].flat()].find(x=>x.id===p.pageId&&x.formId===p.formId);assert.ok(pg,'mock page exists');
   const arr=pg.pageFieldAnswers[0].fields;let f=p.id?arr.find(x=>x.id===p.id):null;const created=!f;const appendedOrder=arr.reduce((m,x)=>Math.max(m,x.sortOrder||0),0)+1;if(!f){f={id:id(),shId:42,refForm:'0'};arr.push(f);}Object.assign(f,p);if(created&&data.appendSort)f.sortOrder=appendedOrder;
   if(p.paramType==='subForm'&&f.refForm==='0'){f.refForm=id();data.subs.set(f.refForm,[{id:'0',formId:f.refForm,shId:42,pageFieldAnswers:[{fields:[]}]}]);}
  }else if(e==='/form/movePage'){const i=data.pages.findIndex(x=>x.id===p.pageId),pg=data.pages.splice(i,1)[0];data.pages.splice(p.sortOrder-1,0,pg);data.pages.forEach((x,i)=>x.sortOrder=i+1);}
  else if(e==='/declaration/projectType/update'){Object.assign(data.types.find(x=>x.id===p.id),p);}
  else if(e==='/declaration/docTemplate/add'){data.templates.push({...p,id:id()});}
  else if(e==='/declaration/process/addProcessNode'){data.nodes.push({...p,id:id()});}
  else if(e==='/declaration/process/updateProcessNode'){Object.assign(data.nodes.find(x=>x.id===p.id),p);}
  else throw Error('Unexpected mock write '+e);
  if(data.fault?.(e,p))throw Error('SIMULATED_RESPONSE_LOSS');return {errno:0,data:result};
 }
 const deps={run:opts=>C.run({...opts,call}),upload:async({file,typeName,out})=>{const bytes=fs.readFileSync(file),url='https://console.shanghuiyidisk.com/shy/42/'+typeName+'/'+id()+'.bin',r={stage:'complete',sha256:W.digest(bytes),url,key:new URL(url).pathname.slice(1),fileName:path.basename(file)};data.resources.set(url,bytes);data.uploads.push(r);fs.writeFileSync(out+'.pending','{}');fs.writeFileSync(out,JSON.stringify(r));return r;},verifyUpload:async r=>assert.equal(W.digest(data.resources.get(r.url)),r.sha256)};
 const execute=options=>P.execute({planFile,runDir,session,python,deps,submit:true,...options});
 return {root,planFile,runDir,plan,data,deps,execute,savePlan,cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('missing person and company default pages are created with mapped name fields and resumable IDs',async()=>{const f=makeFixture();try{
 f.data.onlyMainPage=true;const r=await f.execute();assert.equal(r.verified,true);
 for(const [flag,property] of [[5,'username'],[4,'companyName']]){const rows=f.data.pages.filter(x=>x.flag===flag);assert.equal(rows.length,1);assert.ok(rows[0].pageFieldAnswers[0].fields.some(x=>x.fieldProperty===property));}
 const writes=f.data.writes.length;await f.execute({mode:'resume'});assert.equal(f.data.writes.length,writes);assert.equal((await f.execute({mode:'verify'})).passed,true);
 }finally{f.cleanup();}});
test('explicit project settings drift must fail verification even with all field checks passing',async()=>{const f=makeFixture();try{
 f.plan.project.settings={isCheckRepeat:false,openWaterMark:true};f.savePlan();await f.execute();f.data.project.isCheckRepeat=true;f.data.project.openWaterMark=false;
 const r=await f.execute({mode:'verify'});assert.equal(r.passed,false);assert.ok(r.checks.some(x=>x.label==='项目设置 isCheckRepeat'&&!x.passed));
 }finally{f.cleanup();}});
for(const [subject,role,flag] of [[1,'team',30],[2,'talent',29]])test('subject '+subject+' reuses its own default page and creates absent role pages',async()=>{const f=makeFixture();try{
 f.plan.project.subject=subject;f.plan.pages[0].role=role;f.data.onlyMainPage=true;f.savePlan();const r=await f.execute();assert.equal(r.verified,true);assert.equal(f.data.project.declarationSubject,subject);assert.equal(f.data.pages[0].flag,flag);
 const writes=f.data.writes.length;await f.execute({mode:'resume'});assert.equal(f.data.writes.length,writes);
}finally{f.cleanup();}});
test('business plan configures reusable defaults, two zero-page subforms, all templates and signoff; apply again writes nothing',async()=>{const f=makeFixture();try{
 const result=await f.execute();assert.equal(result.verified,true);assert.equal(f.data.project.publishStatus,false);assert.equal(f.data.pages.length,4);assert.deepEqual(f.data.pages.map(x=>x.pageName),f.plan.pages.map(x=>x.name));
 const people=f.data.pages.find(x=>x.flag===5),companies=f.data.pages.find(x=>x.flag===4);assert.equal(people.multiLimit,2);assert.equal(companies.multiLimit,3);assert.ok(people.docTemplate&&companies.docTemplate);
 const name=people.pageFieldAnswers[0].fields.find(x=>x.fieldProperty==='username');assert.equal(name.fieldName,'姓名');assert.equal(name.fixed,true);assert.equal(people.pageFieldAnswers[0].fields.find(x=>x.fieldProperty==='idCard').onShow,0);
 assert.equal(f.data.subs.size,2);for(const rows of f.data.subs.values())assert.equal(rows[0].id,'0');assert.equal([...f.data.subs.values()].flatMap(p=>p[0].pageFieldAnswers[0].fields).length,3);
 assert.equal(f.data.templates.length,1);assert.equal(f.data.types[0].name,'综合奖');assert.equal(f.data.nodes.length,3);const node=f.data.nodes.find(x=>x.type==='uploadDeclareApplyDoc');assert.equal(node.declareTemplateBo.templateId,f.data.templates[0].id);assert.equal(node.declareTemplateBo.formParamLimit.alloweUploadFileType,'pdf');assert.equal(f.data.nodes.find(x=>x.type==='start').passId,node.id);
 assert.ok(/^\d{17}$/.test(result.id));const writes=f.data.writes.length,uploads=f.data.uploads.length;await f.execute();assert.equal(f.data.writes.length,writes);assert.equal(f.data.uploads.length,uploads);assert.equal((await f.execute({mode:'verify'})).passed,true);
 // A backend field that was not in the plan must fail independent acceptance.
 f.data.pages[0].pageFieldAnswers[0].fields.push({id:'unexpected',onShow:1});assert.equal((await f.execute({mode:'verify'})).passed,false);f.data.pages[0].pageFieldAnswers[0].fields.pop();
 const parent=f.data.pages.find(x=>x.flag===-1).pageFieldAnswers[0].fields.find(x=>x.fieldName==='应用单位');parent.refForm='detached';const detached=await f.execute({mode:'verify'});assert.equal(detached.passed,false);assert.equal(detached.checks.find(x=>x.label==='字段归属与子表引用 applications').passed,false);
 }finally{f.cleanup();}});
test('saved field response loss resumes by recorded ID even after the reused field was renamed',async()=>{const f=makeFixture();try{
 f.data.fault=(e,p)=>e==='/form/save'&&p.fieldName==='姓名';await assert.rejects(f.execute(),/SIMULATED/);f.data.fault=null;const result=await f.execute({mode:'resume'});assert.equal(result.verified,true);assert.equal(f.data.writes.filter(x=>x.e==='/form/save'&&x.p.fieldName==='姓名').length,1);
 const state=JSON.parse(fs.readFileSync(path.join(f.runDir,'stages','field-person-name','state.json')));assert.equal(state.steps.saved.recoveredByRead,true);
 }finally{f.cleanup();}});
test('unknown write whose object is absent is not replayed',async()=>{const f=makeFixture();try{
 f.data.fault=(e,p)=>e==='/form/save'&&p.fieldName==='贡献';await assert.rejects(f.execute(),/SIMULATED/);f.data.fault=null;const arr=f.data.pages.find(x=>x.flag===5).pageFieldAnswers[0].fields;arr.splice(arr.findIndex(x=>x.fieldName==='贡献'),1);await assert.rejects(f.execute({mode:'resume'}),/未重放/);assert.equal(f.data.writes.filter(x=>x.p.fieldName==='贡献').length,1);
 }finally{f.cleanup();}});
test('server append order is corrected by ID without replaying creation, including response loss',async()=>{const f=makeFixture();try{
 f.data.appendSort=true;f.data.fault=(e,p)=>e==='/form/save'&&p.fieldName==='贡献';await assert.rejects(f.execute(),/SIMULATED/);
 f.data.fault=null;const result=await f.execute({mode:'resume'});assert.equal(result.verified,true);
 const arr=f.data.pages.find(x=>x.flag===5).pageFieldAnswers[0].fields;assert.equal(arr.find(x=>x.fieldName==='贡献').sortOrder,2);
 assert.equal(f.data.writes.filter(x=>x.e==='/form/save'&&!x.p.id&&x.p.fieldName==='贡献').length,1);
 assert.equal(f.data.writes.filter(x=>x.e==='/form/save'&&x.p.id&&x.p.fieldName==='贡献').length,1);
 const writes=f.data.writes.length;await f.execute();assert.equal(f.data.writes.length,writes);
 }finally{f.cleanup();}});
test('sort correction cannot adopt a same-name field without this run write evidence',async()=>{const f=makeFixture();try{
 f.data.fault=(e,p)=>e==='/form/save'&&p.fieldName==='姓名';await assert.rejects(f.execute(),/SIMULATED/);f.data.fault=null;
 const page=f.data.pages.find(x=>x.flag===5),def=f.plan.pages.find(x=>x.key==='people').fields[1];
 page.pageFieldAnswers[0].fields.push({...P.fieldBody(def,page,2),id:'90071992547419999',shId:42,sortOrder:88});
 await assert.rejects(f.execute({mode:'resume'}),/禁止自动认领/);
 assert.equal(f.data.writes.filter(x=>x.e==='/form/save'&&x.p.fieldName==='贡献').length,0);
 }finally{f.cleanup();}});
test('bad template slots and duplicate project fail before any upload or write',async()=>{const f=makeFixture();try{
 f.plan.templates[0].slots[0].expectedText='wrong';f.savePlan();await assert.rejects(f.execute(),/预检失败/);assert.equal(f.data.writes.length,0);assert.equal(f.data.uploads.length,0);
 f.plan.templates[0].slots[0].expectedText='';f.savePlan();f.data.project={id:'999',shId:42,title:f.plan.project.title};await assert.rejects(f.execute(),/同名/);assert.equal(f.data.uploads.length,0);
 }finally{f.cleanup();}});
test('preview has no business effects and rejects stale IDs, duplicate keys and invalid dates',async()=>{const f=makeFixture();try{
 const report=await f.execute({mode:'preview',session:undefined});assert.equal(report.preview,true);assert.equal(report.columns,3);assert.equal(fs.existsSync(f.runDir),false);
 f.plan.pages[0].fields[0].id='90071992547419991';assert.throws(()=>P.normalize(f.plan,f.root),/不支持属性/);delete f.plan.pages[0].fields[0].id;
 f.plan.project.endTime='2026-02-30 23:59:59';assert.throws(()=>P.normalize(f.plan,f.root),/无效/);assert.equal(f.data.writes.length,0);
 }finally{f.cleanup();}});
test('source mutation blocks resume before new external work',async()=>{const f=makeFixture();try{f.data.fault=(e,p)=>e==='/form/save'&&p.fieldName==='姓名';await assert.rejects(f.execute());const count=f.data.writes.length;fs.appendFileSync(path.join(f.root,'main.docx'),'changed');await assert.rejects(f.execute({mode:'resume'}),/哈希变化/);assert.equal(f.data.writes.length,count);}finally{f.cleanup();}});
test('CLI verify reports a failing exit status for both business and advanced entrypoints',async()=>{const main=require('../scripts/declare.cjs').main,oldCode=process.exitCode,log=console.log;console.log=()=>{};try{for(const [name,mod] of [['project',P],['workflow',W]]){const original=mod.execute;mod.execute=async()=>({passed:false});try{process.exitCode=undefined;await main([name,'verify','--plan','unused.json','--run-dir','unused']);assert.equal(process.exitCode,1);}finally{mod.execute=original;}}}finally{process.exitCode=oldCode;console.log=log;}});
test('failed field tips can be revised with absent readback while preserving the original request and plan',async()=>{
 const f=makeFixture();try{
  f.plan.pages[0].fields.push({key:'long-tip',name:'长说明',type:'textarea',template:false,tip:'需要完整保留的长说明'});f.savePlan();
  f.data.rejectBefore=(e,p)=>e==='/form/save'&&p.fieldName==='长说明';
  await assert.rejects(f.execute(),/errno=534/);
  const old=fs.readFileSync(path.join(f.runDir,'stages/field-long-tip/plan.json'));
  const original=fs.readFileSync(f.planFile),repairFile=path.join(f.root,'repair.json');
  fs.writeFileSync(repairFile,JSON.stringify({key:'long-tip',tip:'见完整说明',fullTips:'需要完整保留的长说明'}));
  const writes=f.data.writes.length;
  assert.equal((await f.execute({mode:'repair-tips',repairFile})).registered,true);
  assert.equal(f.data.writes.length,writes);assert.deepEqual(fs.readFileSync(f.planFile),original);
  f.data.rejectBefore=null;
  try{assert.equal((await f.execute({mode:'resume'})).verified,true);}catch(e){e.message+=JSON.stringify(JSON.parse(fs.readFileSync(path.join(f.runDir,'project-verification.json'))).checks.filter(c=>!c.passed));throw e;}
  assert.deepEqual(fs.readFileSync(path.join(f.runDir,'stages/field-long-tip/plan.json')),old);
  assert.equal((await f.execute({mode:'verify'})).passed,true);
  assert.equal(f.data.writes.filter(x=>x.e==='/form/save'&&x.p.fieldName==='长说明').length,1);
 }finally{f.cleanup();}
});
test('field tip repair refuses unknown outcomes and existing fields',async()=>{
 for(const existing of [false,true]){const f=makeFixture();try{
  f.plan.pages[0].fields.push({key:'long-tip',name:'长说明',type:'textarea',template:false,tip:'原文'});f.savePlan();
  f.data.rejectBefore=(e,p)=>e==='/form/save'&&p.fieldName==='长说明';
  await assert.rejects(f.execute(),/errno=534/);
  if(existing)f.data.pages[0].pageFieldAnswers[0].fields.push({id:'999',fieldName:'长说明'});
  else{const state=JSON.parse(fs.readFileSync(path.join(f.runDir,'stages/field-long-tip/state.json')));fs.writeFileSync(state.steps.saved.out,JSON.stringify({phase:'error-or-unknown',message:'network timeout'}));}
  const repairFile=path.join(f.root,'repair.json');fs.writeFileSync(repairFile,JSON.stringify({key:'long-tip',tip:'见说明',fullTips:'原文'}));
  const writes=f.data.writes.length;
  await assert.rejects(f.execute({mode:'repair-tips',repairFile}),existing?/字段已存在/:/未知结果/);
  assert.equal(f.data.writes.length,writes);
  assert.ok(!JSON.parse(fs.readFileSync(path.join(f.runDir,'project-state.json'))).fieldTipRepairs);
 }finally{f.cleanup();}}
});
