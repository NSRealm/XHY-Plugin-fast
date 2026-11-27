'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const engine=require('../packages/domain/member/fields.cjs'),{main}=require('../member-fields-cli.cjs');
const {openRun}=require('../packages/core/runs/storage.cjs');
function fixture(t,variant=0){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'member-fields-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const shId=String(700+variant),formId=String(900+variant),pageId=String(1000+variant),memberId='9223372036854775801';
 const session={shId,branchId:'0',adminId:'9',token:'synthetic-token',zToken:'synthetic-z',version:'test'};
 const item=(answer,bizValue='')=>({answer,bizValue,otherOption:''});
 const field=(id,property,type,answerItems)=>({id:String(id),pageId,formId,shId,answerId:'400',refId:'500',fieldName:property+' '+variant,fieldProperty:property,paramType:type,option:[],answerItems});
 const data={memberId,memberType:2,shId,branchId:'0',formPages:[{id:pageId,formId,shId,pageFieldAnswers:[{recordId:memberId,fields:[
  field(200+variant,'companyName','input',[item('original')]),field(300+variant,'jobId','selectMore',[item('old grade','1')]),field(600+variant,'note','input',[item('preserve')])]}]}]};
 const fields=data.formPages[0].pageFieldAnswers[0].fields;
 const state={writes:0,lost:false,apply:true,mutateOther:false,jobs:[{id:'1',jobName:'old grade'},{id:'2',jobName:'new grade'}]};
 const fetcher=async(url,init)=>{
  const pathname=new URL(url).pathname;let result;
  if(pathname.endsWith('/memberDetail'))result=data;
  else if(pathname.endsWith('/formConfig'))result={id:shId,companyMemberForm:formId};
  else if(pathname.endsWith('/listV2'))result={list:state.jobs};
  else if(pathname.endsWith('/updateBizFieldAnswer')){
   state.writes++;const p=JSON.parse(init.body);assert.equal(p.shId,shId);
   const f=fields.find(f=>f.id===p.fieldId);assert.ok(f);assert.equal(p.answerId,'400');assert.equal(p.recordId,memberId);
   if(state.apply)f.answerItems=p.answers;
   if(state.mutateOther)fields[2].answerItems=[item('external mutation')];
   if(state.lost)throw Error('lost response');result={};
  }else throw Error('unexpected endpoint');
  const text=JSON.stringify({errno:0,data:result});return {status:200,ok:true,text:async()=>text};
 };
 const input={target:{shId,branchId:'0'},records:[{memberId,changes:[{field:{property:'companyName'},value:'renamed'},{field:{property:'jobId'},value:['new grade']}]}]};
 const deps={load:()=>session,fetcher,resourceRoot:path.join(root,'locks')};
 return {root,dir:path.join(root,'run'),deps,input,state,fields,data};
}
test('two different association schemas resolve dynamic field IDs and job IDs; verify non-target answers',async t=>{
 for(const v of [0,19]){
  const f=fixture(t,v);assert.equal((await engine.preview(f.input,f.dir,f.deps)).total,2);assert.equal(f.state.writes,0);
  assert.equal((await engine.operate(f.dir,'apply',f.deps)).status,'completed');assert.equal(f.state.writes,2);
  assert.equal((await engine.operate(f.dir,'resume',f.deps)).status,'completed');assert.equal(f.state.writes,2);
  assert.equal(f.fields[2].answerItems[0].answer,'preserve');
 }
});
test('field mapping, old value and job drift stop before any write',async t=>{
 for(const mutate of [f=>f.fields[0].answerId='other',f=>f.fields[0].answerItems[0].answer='changed',f=>f.state.jobs[1].jobName='changed']){
  const f=fixture(t);await engine.preview(f.input,f.dir,f.deps);mutate(f);
  await assert.rejects(engine.operate(f.dir,'apply',f.deps));
  assert.equal(f.state.writes,0);
 }
});
test('lost response is reconciled only by exact values and does not replay',async t=>{
 const f=fixture(t);await engine.preview(f.input,f.dir,f.deps);f.state.lost=true;
 await assert.rejects(engine.operate(f.dir,'apply',f.deps),{code:'NETWORK_UNKNOWN'});assert.equal(engine.status(f.dir).status,'unknown');
 f.state.lost=false;
 assert.equal((await engine.operate(f.dir,'reconcile',f.deps)).verified,1);assert.equal(f.state.writes,1);
 assert.equal((await engine.operate(f.dir,'resume',f.deps)).status,'completed');assert.equal(f.state.writes,2);
});
test('unknown with unchanged value stays blocked; another task cannot bypass it',async t=>{
 const f=fixture(t);await engine.preview(f.input,f.dir,f.deps);f.state.lost=true;f.state.apply=false;
 await assert.rejects(engine.operate(f.dir,'apply',f.deps));
 await assert.rejects(engine.operate(f.dir,'resume',f.deps),{code:'READBACK_MISMATCH'});assert.equal(f.state.writes,1);
 const other=path.join(f.root,'other');await engine.preview(f.input,other,f.deps);
 await assert.rejects(engine.operate(other,'apply',f.deps),{code:'RESOURCE_UNRESOLVED'});assert.equal(f.state.writes,1);
});
test('partial pause resumes only remaining fields and verify sends no writes',async t=>{
 const f=fixture(t);await engine.preview(f.input,f.dir,f.deps);
 await assert.rejects(engine.operate(f.dir,'apply',{...f.deps,afterStep:()=>{throw Error('pause');}}));
 assert.equal(f.state.writes,1);assert.equal((await engine.operate(f.dir,'verify',f.deps)).status,'paused');assert.equal(f.state.writes,1);
 assert.equal((await engine.operate(f.dir,'resume',f.deps)).status,'completed');assert.equal(f.state.writes,2);
});
test('non-target changes invalidate writeback and keep pending state',async t=>{
 const f=fixture(t);await engine.preview(f.input,f.dir,f.deps);f.state.mutateOther=true;
 await assert.rejects(engine.operate(f.dir,'apply',f.deps),{code:'READBACK_MISMATCH'});
 assert.equal(f.state.writes,1);assert.equal(openRun(f.dir,'member.fields.update').state.steps[0].status,'accepted');
});
test('ambiguous fields, unsupported fields and wrong ownership stop preview',async t=>{
 for(const mutate of [f=>f.fields.push({...f.fields[0],id:'999'}),f=>f.input.records[0].changes[0].field={property:'note'},f=>f.data.branchId='99']){
  const f=fixture(t);mutate(f);await assert.rejects(engine.preview(f.input,f.dir,f.deps));assert.equal(f.state.writes,0);
 }
});
test('CLI preview is read-only; apply requires submit; unchanged fields are verified without writes',async t=>{
 const f=fixture(t);f.input.records[0].changes=[{field:{property:'companyName'},value:'original'}];
 const inputFile=path.join(f.root,'input.json');fs.writeFileSync(inputFile,JSON.stringify(f.input));
 await main(['preview','--input',inputFile,'--run-dir',f.dir],f.deps);
 assert.equal((await main(['apply','--run-dir',f.dir],f.deps)).submitRequired,true);
 const r=await main(['apply','--run-dir',f.dir,'--submit'],f.deps);assert.equal(r.status,'completed');assert.equal(r.steps[0].unchanged,true);assert.equal(f.state.writes,0);
});

test('empty optional pages without record/answer IDs remain in snapshots without blocking other fields',async t=>{
 const f=fixture(t);const page=f.data.formPages[0];
 page.pageFieldAnswers.push({fields:[{...f.fields[2],id:'990',answerId:undefined,answerItems:[]}]});
 await engine.preview(f.input,f.dir,f.deps);
 assert.equal((await engine.operate(f.dir,'apply',f.deps)).status,'completed');assert.equal(f.state.writes,2);
});
