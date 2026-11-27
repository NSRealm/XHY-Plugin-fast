'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const e=require('../scripts/engine.cjs'),r=require('../scripts/runner.cjs'),{apiRequest}=require('../scripts/transport.cjs'),{parse,main}=require('../scripts/cert-images.cjs');
const clone=x=>JSON.parse(JSON.stringify(x)),image='https://images.example/new.png';
const session={shId:'10',branchId:'0',adminId:'9000000000000000001',chamberName:'模拟协会'};
function fixture(mode='cert-image',{count=1,sameUser=false}={}){
 const certs={},people={},fields={},writes=[];let lost=false,storeOnLost=true;
 for(let n=1;n<=count;n++){
  const key=String(9000000000000000100n+BigInt(n)),userId=sameUser?'300':String(300+n);
  const f=(name,prop,type,answerItems,i)=>({id:String(500+n*10+i),shId:'10',recordId:key,formId:'700',refId:'-1',refForm:'0',pageId:'0',fieldName:name,fieldProperty:prop,paramType:type,answerItems,subFormAnswers:[]});
  certs[key]={certId:'20',certName:'模拟模板',userId,companyId:'0',awardStatus:1,auditStatus:1,multiTemplate:false,formAnswers:[f('证书编号','certNo','input',[{answer:'NO'+n}],1),f('性别','gender','radio',[{answer:'女',bizValue:'2',otherOption:''}],2),f('个人证件照','idPhoto','imgUpload',[{answer:'https://images.example/old-photo.png'}],3),f('证书图片','certImg','multiUpload',[{answer:'https://images.example/old-cert.png'}],4)]};
  people[userId]={id:userId,shId:'10',mobile:'13000000000',username:'测试人员',idPhoto:'https://images.example/old-person.png'};
  fields[userId]={pageFieldAnswers:[{fields:[{id:'880',shId:'10',recordId:userId,answerId:'990',fieldProperty:'idPhoto',paramType:'imgUpload',answerItems:[{answer:people[userId].idPhoto}]},{id:'881',recordId:userId,shId:'10',fieldProperty:'username',paramType:'input',answerItems:[{answer:'测试人员'}]}]}]};
 }
 const ids=Object.keys(certs),list=()=>ids.map(key=>{const d=certs[key],fields=Object.fromEntries(d.formAnswers.map(f=>[f.id,clone(f.answerItems)]));return {id:key,certId:'20',shId:'10',certNo:d.formAnswers[0].answerItems[0].answer,userId:d.userId,awardStatus:d.awardStatus,auditStatus:d.auditStatus,certImg:d.formAnswers.find(f=>f.fieldProperty==='certImg').answerItems.map(x=>x.answer).join(','),fieldAnswers:fields};});
 const request=async(method,p,a)=>{
  if(p==='/cert/templateDetail')return {data:{id:'20',shId:'10',type:2,multiTemplate:false}};
  if(p==='/cert/searchMemberCerts'){const all=list();return {data:{total:all.length,list:all.slice((a.page-1)*a.size,a.page*a.size)}};}
  if(p==='/cert/certDetail')return {data:clone(certs[a.memberCertId])};
  if(p==='/user/manage/getUserInfo')return {data:clone(people[a.userId])};
  if(p==='/user/manage/userFields')return {data:clone(fields[a.userId])};
  writes.push({method,p,a:clone(a)});
  if(!lost||storeOnLost){
   if(p==='/cert/updateMemberCertImg')certs[a.memberCertId].formAnswers.find(f=>f.fieldProperty==='certImg').answerItems=clone(a.answer);
   else if(p==='/cert/updateMemberCert'){const d=certs[a.memberCertId];for(const f of d.formAnswers)f.answerItems=clone(a.answers.find(x=>x.id===f.id).answerItems);d.userId=a.userId;d.companyId=a.companyId;d.awardStatus=a.awardStatus;}
   else if(p==='/form/updateSingleFieldAns'){people[a.recordId].idPhoto=a.answers[0].answer;fields[a.recordId].pageFieldAnswers[0].fields[0].answerItems=clone(a.answers);}
   else throw Error('unexpected write '+p);
  }
  if(lost){lost=false;throw Error('模拟响应丢失');}return {errno:0,data:true};
 };
 const config=e.normalize({mode,target:{shId:'10',certId:'20'},rows:ids.map((key,i)=>({certNo:'NO'+(i+1),imageUrl:image,row:i+2}))});
 return {config,request,writes,certs,people,fields,loseResponse(save=true){lost=true;storeOnLost=save;}};
}
async function run(t,f){const base=path.resolve(process.env.CERT_IMAGE_TEST_TMP||os.tmpdir());const temp=fs.mkdtempSync(path.join(base,'cert-skill-'));t.after(()=>{const resolved=fs.realpathSync(temp);assert(resolved.toLowerCase().startsWith((fs.realpathSync(base)+path.sep+'cert-skill-').toLowerCase()),'测试清理路径超界');fs.rmSync(resolved,{recursive:true,force:true});});const dir=path.join(temp,'run');await r.preview(f.config,undefined,session,f.request,dir,{checkImage:async url=>({url,type:'png'})});return dir;}
for(const mode of ['cert-image','cert-photo','person-photo'])test(mode+' 只修改所选图片并完成回查',async t=>{
 const f=fixture(mode),dir=await run(t,f);const result=await r.execute(dir,session,f.request);assert.equal(result.status,'complete');assert.equal(f.writes.length,1);assert.equal(result.execution[0].stage,'verified');assert(result.audit.passed);
 if(mode==='cert-photo'){const p=f.writes[0].a;assert.equal(p.noticeReceiver,false);assert.equal(p.awardStatus,1);assert.equal(p.answers.length,4);assert.deepEqual(p.answers.find(x=>x.fieldProperty==='gender').answerItems,[{answer:'女',bizValue:'2',otherOption:''}]);assert.equal(p.userId,'301');}
 if(mode==='person-photo'){assert.equal(f.writes[0].p,'/form/updateSingleFieldAns');assert.equal(f.writes[0].a.answerId,'990');}
 await assert.rejects(r.execute(dir,session,f.request),/先reconcile/);assert.equal(f.writes.length,1);assert.equal(r.read(path.join(dir,'report.json')).status,'complete');
});
test('响应丢失但已落库：只读接管，resume不重放',async t=>{const f=fixture(),dir=await run(t,f);f.loseResponse();await assert.rejects(r.execute(dir,session,f.request),/丢失/);const out=await r.execute(dir,session,f.request,{readOnly:true});assert.equal(out.status,'complete');assert.equal(f.writes.length,1);await r.execute(dir,session,f.request,{resume:true});assert.equal(f.writes.length,1);});
test('未知请求仍是旧值：阻止resume，不重发',async t=>{const f=fixture(),dir=await run(t,f);f.loseResponse(false);await assert.rejects(r.execute(dir,session,f.request));await assert.rejects(r.execute(dir,session,f.request,{resume:true}),/未知结果/);assert.equal(f.writes.length,1);assert.equal(r.read(path.join(dir,'report.json')).execution[0].stage,'uncertain');});
test('断点后只续执行未发送的其他记录',async t=>{const f=fixture('cert-image',{count:2}),dir=await run(t,f);f.loseResponse();await assert.rejects(r.execute(dir,session,f.request));const out=await r.execute(dir,session,f.request,{resume:true});assert.equal(out.status,'complete');assert.equal(f.writes.length,2);assert.equal(new Set(f.writes.map(w=>w.a.memberCertId)).size,2);});
test('同一个人多证书同值只写一次',async t=>{const f=fixture('person-photo',{count:2,sameUser:true}),dir=await run(t,f);const out=await r.execute(dir,session,f.request);assert.equal(out.status,'complete');assert.equal(f.writes.length,1);assert.equal(out.execution[1].stage,'shared_target');});
test('同一个人冲突图片全部阻止',async()=>{const f=fixture('person-photo',{count:2,sameUser:true});f.config.rows[1].imageUrls=['https://images.example/different.png'];const p=await e.prepare(f.config,f.request,async()=>({}));assert(!p.ready);assert(p.rows.every(x=>x.stage==='blocked'));assert.equal(f.writes.length,0);});
test('未关联个人不推测userId',async()=>{const f=fixture('person-photo');Object.values(f.certs)[0].userId='0';const p=await e.prepare(f.config,f.request,async()=>({}));assert(!p.ready);assert.match(p.rows[0].reason,/没有关联真实个人/);});
test('重复编号、未匹配及用户明确跳过分别处理',async()=>{const f=fixture();f.config.rows.push({...f.config.rows[0],row:5});let p=await e.prepare(f.config,f.request,async()=>({}));assert(!p.ready);assert(p.rows.every(x=>x.reason==='输入证书编号重复'));f.config.rows=[{row:2,certNo:'MISSING',imageUrls:[image]}];p=await e.prepare(f.config,f.request,async()=>({}));assert(!p.ready);f.config.onUnmatched='skip';p=await e.prepare(f.config,f.request,async()=>({}));assert(p.ready);assert.equal(p.rows[0].stage,'skipped');});
test('完整更新拒绝未编码子表，不能丢字段继续',async()=>{const f=fixture('cert-photo');Object.values(f.certs)[0].formAnswers[1].paramType='subForm';const p=await e.prepare(f.config,f.request,async()=>({}));assert(!p.ready);assert.match(p.rows[0].reason,/尚未编码/);});
test('写前检测漂移及计划篡改，均不发送',async t=>{const f=fixture(),dir=await run(t,f);Object.values(f.certs)[0].awardStatus=0;await assert.rejects(r.execute(dir,session,f.request),/发生变化/);assert.equal(f.writes.length,0);const report=r.read(path.join(dir,'report.json'));report.plan.rows[0].expectedImages=['https://images.example/tamper.png'];r.write(path.join(dir,'report.json'),report);await assert.rejects(r.execute(dir,session,f.request,{resume:true}),/计划被修改/);assert.equal(f.writes.length,0);});
test('非目标字段写后变化不能记成功',async t=>{const f=fixture(),base=f.request;f.request=async(m,p,a)=>{const result=await base(m,p,a);if(p==='/cert/updateMemberCertImg')Object.values(f.certs)[0].awardStatus=0;return result;};const dir=await run(t,f);await assert.rejects(r.execute(dir,session,f.request),/非目标/);assert.equal(r.read(path.join(dir,'report.json')).status,'uncertain');});
test('证书多图replace/append请求集正确',async()=>{const f=fixture();f.config.imageMode='append';const p=await e.prepare(f.config,f.request,async()=>({}));assert.deepEqual(e.writeSpec(p.config,p.rows[0],p.rows[0].before).params.answer,[{answer:'https://images.example/old-cert.png'},{answer:image}]);});
test('图片检查不发送后台鉴权，使用已知CDN请求头',async()=>{let options;const bytes=Buffer.from('89504e470d0a1a0a00000000000000000000000000000000','hex');const out=await e.imageCheck('https://pcweb.shanghuiyidisk.com/shy/10/image.png',async(url,o)=>{options=o;return new Response(bytes,{headers:{'content-type':'image/png'}});});assert.equal(out.type,'png');assert.equal(options.headers.Referer,'https://www.shanghuiyi.com/console/');assert(!options.headers.Authorization);assert.equal(options.redirect,'error');await assert.rejects(e.imageCheck(image,async()=>new Response('bad',{status:567})),/567/);});
test('过期无重试且输出脱敏',async()=>{let calls=0;const s={...session,token:'secret-token',zToken:'secret-z',version:'v'};await assert.rejects(apiRequest(s,'json','/cert/updateMemberCertImg',{memberCertId:'1',answer:[]},{fetcher:async()=>{calls++;return new Response('{"errno":556}');}}),/过期/);assert.equal(calls,1);assert(s.expired);});
test('数字编号、错误mode、未知CLI参数拒绝',()=>{assert.throws(()=>e.normalize({mode:'cert-image',target:{shId:'10',certId:'20'},rows:[{certNo:123,imageUrl:image}]}));assert.throws(()=>e.normalize({mode:'photo',target:{shId:'10',certId:'20'},rows:[]}));assert.throws(()=>parse(['apply','--force']));});
test('apply无submit仅本地状态，不能读会话或写入',async t=>{const f=fixture(),dir=await run(t,f);await main(['apply','--run-dir',dir,'--session-dir','does-not-exist']);assert.equal(f.writes.length,0);});
test('CSV防公式注入并拒绝覆盖报告',async t=>{const f=fixture(),dir=await run(t,f),report=r.read(path.join(dir,'report.json'));report.plan.rows[0].certNo='=1+1';const file=path.join(dir,'report.csv');r.reportCsv(report,file);assert(fs.readFileSync(file,'utf8').includes("'=1+1"));assert.throws(()=>r.reportCsv(report,file),/EEXIST/);});
