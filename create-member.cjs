'use strict';
const fs=require('node:fs');
const api=require('./shy-api.cjs');
const {normalizeInput,buildCreateMember,readSchema}=require('./member-schema.cjs');
async function prepareMember(value,{adminId,request=api.apiRequest,load=api.loadSession}={}){
 const input=normalizeInput(value),q={shId:input.shId,branchId:input.branchId,...(adminId?{adminId}: {})};
 const session=load(q);
 if(!session)throw Error('请先登录目标协会和分会：'+input.shId+'/'+input.branchId);
 if(String(session.shId)!==input.shId||String(session.branchId??0)!==input.branchId||(adminId&&String(session.adminId)!==adminId))throw Error('缓存会话与目标身份不匹配');
 const schema=await readSchema(input,session,request);
 return {session,schema,...buildCreateMember(input,schema)};
}
async function createMember(input,options={}){
 const request=options.request||api.apiRequest,p=await prepareMember(input,options);
 if(!p.ready)throw Error('尚不能提交：'+p.issues.map(x=>x.message).join('；'));
 const latest=await readSchema(normalizeInput(input),p.session,request);
 if(JSON.stringify(latest)!==JSON.stringify(p.schema))throw Error('表单或等级配置已变化，请重新预览；未提交');
 return request(p.session,'json','/user/createMember',p.payload,{timeout:60000});
}
async function main(args){
 const o={};
 while(args.length){const k=args.shift();if(k==='--submit'&&!o.submit){o.submit=true;continue;}
  if(!['--input','--admin-id'].includes(k)||!args.length||o[k])throw Error('用法：node create-member.cjs --input 输入.json [--admin-id 管理员ID] [--submit]');o[k]=args.shift();}
 if(!o['--input'])throw Error('缺少 --input');
 const input=api.parseJson(fs.readFileSync(o['--input'],'utf8').replace(/^\uFEFF/,'')),deps={adminId:o['--admin-id']};
 if(o.submit){console.log(JSON.stringify(await createMember(input,deps),null,2));console.error('请求已返回；请按手机号、姓名/单位回查会员列表核验，不自动重放。');}
 else{const {session,schema,...preview}=await prepareMember(input,deps);console.log(JSON.stringify(preview,null,2));console.error('已只读查询配置；未新增会员。ready=false 时补齐 issues 后重新预览。');if(!preview.ready)process.exitCode=2;}
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=e.exitCode||1;});
module.exports={buildCreateMember,createMember,prepareMember,main};
