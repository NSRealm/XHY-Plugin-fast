'use strict';
const {superRequest}=require('./super-api.cjs');
function parse(argv,automation){
 const args=[...argv],mode=args.shift(),o={mode,submit:false};
 if(!['read','create','delete','delete-created'].includes(mode))throw Error('模式必须为 read/create/delete');
 const keys={'--sh-id':'shId','--form-id':'formId','--pool':'pool','--field-id':'fieldId','--field-name':'fieldName'};
 while(args.length){const k=args.shift();if(k==='--submit'){if(o.submit)throw Error('重复参数');o.submit=true;continue;}if(!keys[k]||!args.length||args[0].startsWith('--')||o[keys[k]]!==undefined)throw Error('无效或重复参数：'+k);o[keys[k]]=args.shift();}
 for(const k of ['shId','formId'])if(!/^[1-9]\d*$/.test(o[k]||''))throw Error('必须显式提供有效 --sh-id 和 --form-id');
 if(automation){if(o.pool&&o.pool!=='userPool')throw Error('自动化字段仅支持 userPool');o.pool='userPool';if(o.fieldName&&o.fieldName!=='是否可以自动化')throw Error('该工具字段名固定为是否可以自动化');o.fieldName='是否可以自动化';}
 if(!['userPool','memberPool','companyPool'].includes(o.pool))throw Error('--pool 必须为 userPool/memberPool/companyPool');
 if(o.mode!=='read'&&!o.fieldName?.trim())throw Error('写入必须显式提供 --field-name');
 if(o.mode.startsWith('delete')&&!/^[1-9]\d*$/.test(o.fieldId||''))throw Error('删除必须显式提供 --field-id');
 return o;
}
function fields(value,out=[]){if(Array.isArray(value))for(const v of value)fields(v,out);else if(value&&typeof value==='object'){if(typeof value.fieldName==='string')out.push(value);for(const v of Object.values(value))if(v&&typeof v==='object')fields(v,out);}return out;}
async function validateTarget(o,request){
 const c=(await request('get','/chamberConfig/formConfig',{shId:o.shId})).data;
 if(!c||String(c.id)!==o.shId||(c.shId!==undefined&&String(c.shId)!==o.shId))throw Error('目标协会配置身份不匹配，停止');
 if(String(c[o.pool])!==o.formId)throw Error('表单不属于目标协会指定字段池，停止');
}
async function run(argv,{automation=false,request=superRequest,log=console.log}={}){
 const o=parse(argv,automation),query={shId:o.shId,formId:o.formId,recordId:''};
 await validateTarget(o,request);
 const read=async()=>{
  const rows=fields((await request('get','/form/pageWithAnswer',query)).data);
  if(!rows.length)throw Error('未解析出字段，停止；若刚执行删除，请人工核验，勿重试');
  for(const f of rows)if(f.formId===undefined||String(f.formId)!==o.formId||(f.shId!==undefined&&String(f.shId)!==o.shId))throw Error('字段返回的协会或表单归属不匹配，停止');
  const ids=rows.map(f=>String(f.id));if(ids.some(id=>!/^\d+$/.test(id))||new Set(ids).size!==ids.length)throw Error('字段标识缺失或重复，停止');
  return rows;
 };
 const rows=await read();
 if(o.mode==='read'){log(JSON.stringify({shId:o.shId,formId:o.formId,pool:o.pool,fields:rows},null,2));return;}
 let payload,method,p;
 if(o.mode.startsWith('delete')){
  const matches=rows.filter(f=>String(f.id)===o.fieldId);
  if(matches.length!==1||matches[0].fieldName!==o.fieldName)throw Error('删除字段 ID、名称或归属不匹配，停止');
  payload={shId:o.shId,id:o.fieldId};method='get';p='/form/delete';
 }else{
  if(rows.some(f=>f.fieldName===o.fieldName))throw Error('已存在同名字段，停止创建');
  const orders=rows.map(f=>Number(f.sortOrder));if(!orders.every(Number.isFinite))throw Error('字段排序无效');
  payload={pageNum:'0',fieldName:o.fieldName,option:automation?[{t:'是'},{t:'否'}]:[],paramType:automation?'radio':'input',required:!automation,canExport:true,onShow:1,shId:o.shId,subjectType:1,tipMsg:'',counterEnable:false,fullTips:'',regEx:'',sampleFileUrl:'',fieldProperty:'',bzType:'',defaultValue:'',refId:'',formId:o.formId,pageId:'0',formParamLimit:{},sortOrder:Math.max(...orders)+1};method='json';p='/form/save';
 }
 log(JSON.stringify({preview:true,shId:o.shId,pool:o.pool,formId:o.formId,method,path:p,payload}));
 if(!o.submit)return;
 await validateTarget(o,request);
 const fresh=await read();if(JSON.stringify(fresh)!==JSON.stringify(rows))throw Error('字段配置已发生变化，停止写入');
 await request(method,p,payload);
 const after=await read();
 if(o.mode.startsWith('delete')){
  if(after.some(f=>String(f.id)===o.fieldId))throw Error('删除后目标仍存在，请核验，勿重试');
  if(JSON.stringify(after.map(f=>String(f.id)).sort())!==JSON.stringify(rows.filter(f=>String(f.id)!==o.fieldId).map(f=>String(f.id)).sort()))throw Error('其他字段标识发生变化，请核验');
 }else{
  const found=after.filter(f=>f.fieldName===o.fieldName);
  if(found.length!==1||found[0].paramType!==payload.paramType||found[0].required!==payload.required)throw Error('创建后回查不符合预期，勿重试');
  if(automation&&JSON.stringify(found[0].option?.map(x=>x.t))!==JSON.stringify(['是','否']))throw Error('选项回查不符合预期');
 }
 log(JSON.stringify({verified:true,shId:o.shId,formId:o.formId,mode:o.mode}));
}
module.exports={parse,validateTarget,run};
