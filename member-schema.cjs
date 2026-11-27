'use strict';
const TYPES={person:1,company:2},FLAGS={24:'member',25:'company',26:'user',27:'contact'};
const SIMPLE=new Set(['input','textarea','date','inputNum']);
const CHOICE=new Set(['radio','select','selectMore','selectMoreTile']);
const RESERVED=new Set(['__proto__','constructor','prototype','formAnswers','memberType','showType','isLunarCalendar']);
const clone=x=>JSON.parse(JSON.stringify(x));
function id(v,label,zero=false){
 if(typeof v==='number'){if(!Number.isSafeInteger(v))throw Error(label+' 精度不安全，必须使用字符串');v=String(v);}
 if(typeof v!=='string'||!(zero?/^(0|[1-9]\d*)$/:/^[1-9]\d*$/).test(v))throw Error(label+' 必须是有效 ID');return v;
}
function object(v,label){if(!v||Array.isArray(v)||typeof v!=='object')throw Error(label+' 必须为对象');}
function normalizeInput(value){
 object(value,'输入');const p=clone(value);
 for(const k of Object.keys(p))if(!['type','shId','branchId','username','mobile','companyName','jobId','jobName','fields'].includes(k))throw Error('不支持的输入参数：'+k);
 if(!Object.hasOwn(TYPES,p.type))throw Error('type 必须为 person 或 company');
 for(const k of ['shId','jobId']){if(typeof p[k]!=='string')throw Error(k+' 必须为字符串');id(p[k],k);}
 p.branchId=p.branchId??'0';if(typeof p.branchId!=='string')throw Error('branchId 必须为字符串');id(p.branchId,'branchId',true);
 for(const k of ['username','mobile',...(p.type==='company'?['companyName']:[])]){p[k]=p[k]??'';if(typeof p[k]!=='string')throw Error(k+' 必须为字符串');}
 for(const k of ['companyName','jobName'])if(p[k]!==undefined&&typeof p[k]!=='string')throw Error(k+' 必须为字符串');
 p.fields=p.fields??{};object(p.fields,'fields');
 for(const [section,values] of Object.entries(p.fields)){
  if(!['user','member',...(p.type==='company'?['company']:[])].includes(section))throw Error('未知 fields 分区：'+section);object(values,'fields.'+section);
 }
 return p;
}
function flagBool(v){return v===true||v===1||v==='1'||v==='true';}
function normalizePages(pages,shId,formId){
 if(!Array.isArray(pages)||!pages.length)throw Error('表单页面为空或格式不符');
 const seen=new Set();return pages.map(p=>{
  const pageId=id(p.id,'page.id',true);
  if(p.shId!==undefined&&id(p.shId,'page.shId')!==shId)throw Error('页面协会不匹配');
  if(p.formId!==undefined&&id(p.formId,'page.formId')!==formId)throw Error('页面表单不匹配');
  const section=Object.hasOwn(FLAGS,p.flag)?FLAGS[p.flag]:null;if(!section)throw Error('未知页面 flag：'+p.flag+'，不能猜测分区');
  if(!Array.isArray(p.pageFieldAnswers)||p.pageFieldAnswers.length!==1)throw Error('页面字段分组数量不符，不支持带既有答卷/多记录的配置');
  const fields=p.pageFieldAnswers[0].fields;if(!Array.isArray(fields))throw Error('字段列表格式错误');
  return {id:pageId,section,pageName:p.pageName,required:flagBool(p.required),multiAble:flagBool(p.multiAble),fields:fields.map(f=>{
   const fieldId=id(f.id,'field.id');if(seen.has(fieldId))throw Error('字段 ID 重复');seen.add(fieldId);
   if(id(f.formId,'field.formId')!==formId||(f.shId!==undefined&&id(f.shId,'field.shId')!==shId))throw Error('字段协会或表单归属不匹配');
   if(f.pageId!==undefined&&id(f.pageId,'field.pageId',true)!==pageId)throw Error('字段页面归属不匹配');
   const property=f.fieldProperty||'';if(typeof property!=='string'||RESERVED.has(property))throw Error('非法 fieldProperty');
   if(!Array.isArray(f.option??[]))throw Error('option 格式不符');
   if(typeof f.refId==='number'&&!Number.isSafeInteger(f.refId))throw Error('refId 精度不安全');
   for(const o of f.option||[])for(const k of ['id','bizValue'])if(typeof o[k]==='number'&&!Number.isSafeInteger(o[k]))throw Error('选项 ID 精度不安全');
   const constraints={};for(const k of ['minLimitLength','maxLimitLength','selectLimitMin','selectLimitMax','dateStartTime','dateEndTime','counterEnable'])if(f[k]!==undefined)constraints[k]=f[k];
   return {id:fieldId,refId:f.refId===undefined?'-1':String(f.refId),formId,pageId,fieldName:f.fieldName,fieldProperty:property,paramType:f.paramType,option:clone(f.option||[]),required:flagBool(f.required),regEx:f.regEx||'',formParamLimit:f.formParamLimit??null,...constraints};
  })};
 });
}
async function readSchema(input,session,request){
 const c=(await request(session,'get','/chamberConfig/formConfig',{shId:input.shId})).data;
 if(!c||id(c.id,'config.id')!==input.shId||(c.shId!==undefined&&id(c.shId,'config.shId')!==input.shId))throw Error('协会表单配置归属不匹配');
 // 新增组件使用组合会员表单，不是 memberForm/companyForm 字段池相关表单。
 const formId=id(c[input.type==='person'?'personalMemberForm':'companyMemberForm'],'formId');
 const r=await request(session,'get','/form/pageWithAnswer',{shId:input.shId,formId,recordId:''});
 const pages=normalizePages(r.data,input.shId,formId);
 const j=(await request(session,'get','/job/listV2',{shId:input.shId,branchId:input.branchId})).data;
 if(!j||!Array.isArray(j.list))throw Error('等级响应必须为 data.list');
 const jobs=j.list.map(x=>{
  if(x.shId!==undefined&&id(x.shId,'job.shId')!==input.shId)throw Error('等级协会归属不匹配');
  if(x.branchId!==undefined&&id(x.branchId,'job.branchId',true)!==input.branchId)throw Error('等级分会归属不匹配');
  const jobId=id(x.id??x.jobId,'job.id');if(x.id!==undefined&&x.jobId!==undefined&&String(x.id)!==String(x.jobId))throw Error('等级 ID 不一致');
  if(typeof x.jobName!=='string'||!x.jobName)throw Error('等级缺少 jobName');return {jobId,jobName:x.jobName};
 });
 const branchName=input.branchId==='0'?session.chamberName:session.currentIdentity?.branchName;
 if(typeof branchName!=='string'||!branchName.trim())throw Error('当前会话缺少协会/分会名称，请重新核对登录身份');
 return {shId:input.shId,branchId:input.branchId,branchName,formId,pages,jobs};
}
function buildCreateMember(value,schema){
 const input=normalizeInput(value);
 if(!schema||schema.shId!==input.shId||schema.branchId!==input.branchId)throw Error('必须提供与目标协会、分会对应的动态 schema');
 const jobs=schema.jobs.filter(x=>x.jobId===input.jobId);
 if(jobs.length!==1||(input.jobName!==undefined&&input.jobName!==jobs[0].jobName))throw Error('会员等级不存在、不唯一或名称不匹配');
 const job=jobs[0],issues=[],warnings=[],catalog=[];
 const payload={shId:input.shId,user:{formAnswers:[],isLunarCalendar:0},member:{formAnswers:[],memberType:TYPES[input.type],showType:TYPES[input.type]},contactUserList:[]};
 if(input.type==='company')payload.company={formAnswers:[]};
 const add=(section,f,message)=>issues.push({section,fieldId:f?.id,fieldName:f?.fieldName,message});
 const warn=(section,f,message)=>warnings.push({section,fieldId:f?.id,fieldName:f?.fieldName,message});
 if(!/^1\d{10}$/.test(input.mobile))warn('user',null,'手机号不符合网页格式；由服务端判断是否接受');
 const used=new Set(),properties=new Set();
 const auto={user:{username:input.username,mobile:input.mobile,...(input.companyName?{companyName:input.companyName}:{})},member:{jobId:input.jobId,branchId:input.branchId},company:{companyName:input.companyName}};
 for(const page of schema.pages){
  const section=page.section;
  if(section==='contact'){
   if(page.required||page.fields.some(f=>f.required))warn(section,null,'网页标记联络人为必填，本次未提供联络人，由服务端判断');continue;
  }
  if(!payload[section])throw Error('目标会员类型不应包含 '+section+' 页面');
  if(page.multiAble)add(section,null,'暂不支持可重复页面：'+page.pageName);
  for(const f of page.fields){
   catalog.push({section,id:f.id,fieldName:f.fieldName,fieldProperty:f.fieldProperty,paramType:f.paramType,required:f.required,option:f.option,regEx:f.regEx,formParamLimit:f.formParamLimit});
   const property=f.fieldProperty;
   if(property){const key=section+'.'+property;if(properties.has(key))throw Error('业务属性重复，无法映射：'+key);properties.add(key);}
   const extra=input.fields[section]||{},has=Object.hasOwn(extra,f.id);let v=has?extra[f.id]:undefined;
   if(has)used.add(section+'.'+f.id);
   const automatic=property&&Object.hasOwn(auto[section],property)&&auto[section][property]!==undefined;
   if(automatic&&has)throw Error('fields 与基础输入重复：'+section+'.'+property);
   const answer={};for(const k of ['id','refId','formId','paramType','pageId','fieldName','fieldProperty','option'])answer[k]=clone(f[k]??'');answer.answerItems=[];
   if(automatic)v=auto[section][property];
   const empty=v===undefined||v===null||v===''||(Array.isArray(v)&&!v.length);
   if(empty){
    if(f.required)warn(section,f,'网页标记为必填，本次为空：'+f.fieldName+'（'+section+'.'+f.id+'）');
    if(f.paramType==='subForm'){delete answer.answerItems;answer.subFieldAnswers=[];}
   }else if(section==='member'&&['jobId','branchId'].includes(property)){
    const isJob=property==='jobId',label=isJob?job.jobName:schema.branchName;
    if(f.paramType!==(isJob?'selectMore':'select'))add(section,f,'等级或分会字段类型与已验证契约不符');
    answer.answerItems=[{answer:label,bizValue:v,otherOption:'',...(isJob?{selectNum:1}:{})}];payload[section][property]=isJob?[v]:v;
   }else if(CHOICE.has(f.paramType)){
    const multi=['selectMore','selectMoreTile'].includes(f.paramType),ids=multi?v:[v];
    if(!Array.isArray(ids)||!ids.every(x=>typeof x==='string')||new Set(ids).size!==ids.length)add(section,f,'选择值必须为选项 ID 字符串；多选使用不重复数组：'+f.fieldName);
    else{
     const selected=ids.map(optionId=>{const found=f.option.filter(o=>String(o.id)===optionId);return found.length===1?found[0]:null;});
     if(selected.some(o=>!o))add(section,f,'选项不存在或不唯一：'+f.fieldName);
     else{
      if(selected.some(o=>flagBool(o.i)||o.j?.length))warn(section,f,'选项有补充文本或条件跳转配置，本次按指定选项发送：'+f.fieldName);
      if(flagBool(f.counterEnable))warn(section,f,'字段有动态名额配置，由服务端判断：'+f.fieldName);
      answer.answerItems=selected.map(o=>({answer:o.t,bizValue:String(o.bizValue??o.id),otherOption:'',...(multi?{selectNum:1}:{})}));
      if(property){const codes=answer.answerItems.map(a=>a.bizValue),labels=answer.answerItems.map(a=>a.answer);
       payload[section][property]=['classificationIdList','industryIds','committees'].includes(property)?codes:['gender','declarePass','companyId','registrationType','applyJob'].includes(property)?codes.join(','):multi?labels:labels[0];
      }
      const min=Number(f.selectLimitMin||f.formParamLimit?.selectLimitMin||0),max=Number(f.selectLimitMax||f.formParamLimit?.selectLimitMax||0);
      if(ids.length<min||(max>0&&ids.length>max))warn(section,f,'选择数量不符合网页限制：'+f.fieldName);
     }
    }
   }else if(SIMPLE.has(f.paramType)&&typeof v==='string'){
    if(!v.trim())warn(section,f,'字段为空白：'+f.fieldName);
    if(f.paramType==='date'&&(!/^\d{4}-\d{2}-\d{2}$/.test(v)||Number.isNaN(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v))warn(section,f,'日期不符合网页 YYYY-MM-DD 格式：'+f.fieldName);
    if(f.paramType==='date'&&((f.dateStartTime&&Date.parse(v)<Date.parse(f.dateStartTime))||(f.dateEndTime&&Date.parse(v)>Date.parse(f.dateEndTime))))warn(section,f,'日期超出网页范围：'+f.fieldName);
    if(f.paramType==='inputNum'&&!/^-?\d+(?:\.\d+)?$/.test(v))warn(section,f,'数字字段格式不符合网页规则：'+f.fieldName);
    if((Number(f.minLimitLength)>0&&v.length<Number(f.minLimitLength))||(Number(f.maxLimitLength)>0&&v.length>Number(f.maxLimitLength)))warn(section,f,'输入长度不符合网页限制：'+f.fieldName);
    answer.answerItems=[{answer:v}];if(property)payload[section][property]=v;
   }else add(section,f,'暂不支持此字段的自动答案编码：'+f.fieldName+'（'+f.paramType+'），需扩展契约后提交');
   const limits=f.formParamLimit;
   if(!empty&&limits!=null&&limits!==''&&(typeof limits!=='object'||Array.isArray(limits)||Object.keys(limits).some(k=>!['selectMoreShowType','selectLimitMin','selectLimitMax','selectWithNum'].includes(k))||flagBool(limits.selectWithNum)))warn(section,f,'存在额外网页 formParamLimit，由服务端判断：'+f.fieldName);
   if(!empty&&f.regEx){try{if(typeof v!=='string'||!new RegExp(f.regEx).test(v))warn(section,f,'字段不符合网页正则：'+f.fieldName);}catch{warn(section,f,'网页正则无法解析：'+f.fieldName);}}
   payload[section].formAnswers.push(answer);
  }
 }
 for(const [section,values]of Object.entries(input.fields))for(const fieldId of Object.keys(values))if(!used.has(section+'.'+fieldId))throw Error('未找到当前表单字段：'+section+'.'+fieldId);
 for(const key of ['user.username','user.mobile','member.jobId','member.branchId',...(input.type==='company'?['company.companyName']:[])])if(!properties.has(key))add(key.split('.')[0],null,'缺少唯一业务属性：'+key);
 if(input.companyName&&input.type==='person'&&!properties.has('user.companyName'))add('user',null,'输入了 companyName，但个人表单不存在对应业务属性');
 return {ready:issues.length===0,issues,warnings,fields:catalog,payload};
}
module.exports={normalizeInput,normalizePages,readSchema,buildCreateMember};
