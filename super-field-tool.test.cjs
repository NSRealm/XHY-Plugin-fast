const test=require('node:test'),assert=require('node:assert/strict');
const {run,parse}=require('./super-field-tool.cjs');
const args=['create','--sh-id','724','--form-id','123','--pool','userPool','--field-name','测试'];
function mock({config={id:724,userPool:'123'},foreign=false,changed=false}={}){
 let writes=0,checks=0,rows=[{id:'1',formId:foreign?'999':'123',fieldName:'原字段',sortOrder:1}];
 const request=async(m,p,b)=>{
  if(p==='/chamberConfig/formConfig'){checks++;return {data:changed&&checks>1?{id:724,userPool:'999'}:config};}
  if(p==='/form/pageWithAnswer')return {data:structuredClone(rows)};
  writes++;if(p==='/form/save')rows.push({...b,id:'2'});else rows=rows.filter(f=>f.id!==b.id);
  return {errno:0};
 };return {request,log:()=>{},writes:()=>writes};
}
test('requires explicit target and validates pool and deletion identity arguments',()=>{
 assert.throws(()=>parse(['create'],false),/显式/);
 assert.throws(()=>parse([...args,'--sh-id','2'],false),/重复/);
 assert.throws(()=>parse(['delete',...args.slice(1)],false),/field-id/);
 assert.throws(()=>parse(['create','--sh-id','724','--form-id','123','--pool','companyPool'],true),/userPool/);
});
test('foreign association, pool, field and changed config cause zero writes',async()=>{
 for(const opt of [{config:{id:999,userPool:'123'}},{config:{id:724,userPool:'999'}},{foreign:true},{changed:true}]){
  const m=mock(opt);await assert.rejects(run([...args,'--submit'],m));assert.equal(m.writes(),0);
 }
});
test('preview never writes, explicit submit creates and verifies',async()=>{
 const m=mock();await run(args,m);assert.equal(m.writes(),0);await run([...args,'--submit'],m);assert.equal(m.writes(),1);
});
test('delete checks exact name before mutation',async()=>{
 const m=mock();await assert.rejects(run(['delete','--sh-id','724','--form-id','123','--pool','userPool','--field-id','1','--field-name','错误','--submit'],m));assert.equal(m.writes(),0);
});
test('automation wrapper creates radio with supplied target',async()=>{
 const m=mock();await run(['create','--sh-id','724','--form-id','123','--submit'],{...m,automation:true});assert.equal(m.writes(),1);
});
