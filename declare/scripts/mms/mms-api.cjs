'use strict';
const {sign}=require('./sign.cjs');
const {encodeParams,redact}=require('./shy-api.cjs');
const {normalizeSession}=require('./mms-session.cjs');
function parseLosslessJson(text){
 return JSON.parse(String(text).replace(/^\uFEFF/,''),(_k,v,ctx)=>{
  if(typeof v==='number'&&ctx&&typeof ctx.source==='string'&&/^-?\d+$/.test(ctx.source)){
   const n=BigInt(ctx.source);
   if(n>BigInt(Number.MAX_SAFE_INTEGER)||n<BigInt(Number.MIN_SAFE_INTEGER))return ctx.source;
  }
  return v;
 });
}
const ENDPOINTS={
 '/resource/cos/authV2':'form',
 '/mms/my/userInfo':'get',
 '/mms/declaration/detail':'get',
 '/mms/declaration/recordDetail':'get',
 '/mms/declaration/projectType/projectTypes':'get',
 '/mms/declaration/form/pageWithAnswer':'form',
 '/mms/form/pageWithAnswer':'get',
 '/mms/form/subFormAnswers':'get',
 '/mms/declaration/docTemplate/list':'form',
 '/mms/declaration/getUploadApplyProcess':'get',
 '/mms/declaration/commitDraft':'json',
 '/mms/declaration/commit':'json',
 '/mms/CosInfo/insertCosInfo':'json',
 '/mms/process/audit':'json',
 '/mms/process/getNodesByTemplateId':'get'
};
function buildRequest(input,method,route,params){
 const s=normalizeSession(input);
 if(ENDPOINTS[route]!==method)throw Error('MMS 接口路径或编码未经当前工具核对。');
 if(!params||Array.isArray(params)||typeof params!=='object')throw Error('MMS 参数必须为对象。');
 const body={...params};
 if(body.shId!==undefined&&String(body.shId)!==s.shId)throw Error('MMS 请求协会不一致。');
 if(body.userId!==undefined&&String(body.userId)!==s.userId)throw Error('MMS 请求申请人不一致。');
 body.shId=s.shId;
 const headers={Accept:'application/json',Authorization:'Bearer '+s.token,'Z-TOKEN':s.zToken,Origin:'https://mms.xiehuiyi.com',Referer:'https://mms.xiehuiyi.com/',...sign(body)};
 if(s.userAgent)headers['User-Agent']=s.userAgent;
 const url=new URL('https://www.shanghuiyi.com'+route);let encoded;
 if(method==='get')url.search=encodeParams(body);
 else if(method==='form'){headers['Content-Type']='application/x-www-form-urlencoded';encoded=encodeParams(body);}
 else{headers['Content-Type']='application/json';encoded=JSON.stringify(body);}
 return {url:url.href,init:{method:method==='get'?'GET':'POST',headers,body:encoded,redirect:'error'}};
}
function mmsExpiredError(){const e=Error('MMS 会话已过期，未重试。');e.exitCode=3;return e;}
async function request(s,method,route,params,{fetcher=fetch,timeout=60000,expire=()=>{},allowExpired=false}={}) {
 if(s.expired&&!allowExpired){const e=Error('MMS 缓存标记为过期，未发请求。');e.exitCode=3;throw e;}
 const req=buildRequest(s,method,route,params);let res,data;
 try{res=await fetcher(req.url,{...req.init,signal:AbortSignal.timeout(timeout)});}catch{throw Error('MMS 网络结果未知，未自动重试；写请求需先回查。');}
 if([401,556].includes(res.status)){expire(s);throw mmsExpiredError();}
 try{data=typeof res.text==='function'?parseLosslessJson(await res.text()):await res.json();}catch{throw Error('MMS 响应不是 JSON，结果未知，未自动重试。');}
 if(!data||typeof data!=='object'||Array.isArray(data))throw Error('MMS 响应不是 JSON 对象，结果未知，未自动重试。');
 if(data.errno===401||data.errno==='401'||data.errno===556||data.errno==='556'){expire(s);throw mmsExpiredError();}
 if(data.errno===496||data.errno==='496')throw Object.assign(Error('MMS 服务端要求更新版本，请重新登录后核对；未重试。'),{code:'CONSOLE_VERSION_REQUIRED'});
 if(!res.ok||!Object.hasOwn(data,'errno')||(data.errno!==0&&data.errno!=='0'))throw Error('MMS 接口失败：HTTP '+res.status+'，errno='+data?.errno+'，'+redact(String(data?.errmsg||''),s));
 return redact(data,s);
}
module.exports={ENDPOINTS,buildRequest,request};
