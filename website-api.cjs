'use strict';
const {sign}=require('./sign.cjs');
const {protect,encodeParams}=require('./shy-api.cjs');
const {sharedStore}=require('./super-session.cjs');
function parseJson(text){
 return JSON.parse(String(text).replace(/^\uFEFF/,''),(_k,v,ctx)=>{
  if(typeof v==='number'&&ctx&&typeof ctx.source==='string'&&/^-?\d+$/.test(ctx.source)){
   const n=BigInt(ctx.source);
   if(n>BigInt(Number.MAX_SAFE_INTEGER)||n<BigInt(Number.MIN_SAFE_INTEGER))return ctx.source;
  }
  return v;
 });
}
function redactSuper(value,s){
  if(Array.isArray(value))return value.map(v=>redactSuper(v,s));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,redactSuper(v,s)]));
  if(typeof value==='string')for(const secret of [s?.token,s?.zToken])if(typeof secret==='string'&&secret.length>=8)value=value.split(secret).join('[REDACTED]');
  return value;
}
const ORIGIN='https://www.shanghuiyi.com';
const routes={
 list:{method:'GET',name:'list4SEO',keys:['page','limit','chamberName','domainName','sslTime','openHttps','passedBd']},
 https:{name:'updateOpenHttps',keys:['siteId','openHttps']},
 baidu:{name:'updatePassedBd',keys:['siteId','passedBd']},
 push:{name:'pushUrlToBd',keys:['siteId']},
 'get-baidu-code':{method:'GET',name:'queryBdCode',keys:['siteId']},
 'set-baidu-code':{name:'updateBdCode',keys:['siteId','bdCode']},
 'set-baidu-stat':{name:'updateBdStatCode',keys:['siteId','bdStatCode']},
 domain:{name:'updateDomain',keys:['siteId','name','domain','source']}
};
function domain(value){
 if(typeof value!=='string'||value.length>253||!value.includes('.')||!value.split('.').every(x=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(x)))throw Error('domain 必须是纯域名，不含协议、端口或路径');
 return value.toLowerCase();
}
function siteId(v){if(!/^[1-9]\d*$/.test(String(v)))throw Error('siteId 必须是正整数站点 ID（不是 shId）');return String(v);}
function parameters(action,input){
 const r=routes[action];if(!r)throw Error('不支持的官网操作');
 if(!input||Array.isArray(input)||typeof input!=='object')throw Error('参数必须是 JSON 对象');
 for(const k of Object.keys(input))if(!r.keys.includes(k))throw Error('不支持的参数：'+k);
 const p=action==='list'?{page:1,limit:10,chamberName:'',domainName:'',sslTime:'',openHttps:'',passedBd:'',...input}:{...input};
 for(const k of r.keys)if(p[k]===undefined||p[k]===null)throw Error('缺少参数：'+k);
 if(action!=='list')p.siteId=siteId(p.siteId);
 else {
  for(const k of ['page','limit'])if(!Number.isSafeInteger(Number(p[k]))||Number(p[k])<1)throw Error(k+' 必须为正整数');
  if(!['','1','3'].includes(String(p.sslTime)))throw Error('sslTime 必须为空、1 或 3');
 }
 for(const k of ['openHttps','passedBd'])if(k in p&&!['0','1',...(action==='list'?['']:[])].includes(String(p[k])))throw Error(k+' 必须为 0 或 1');
 if(action==='domain'){p.domain=domain(p.domain);if(!p.name||!p.source)throw Error('name/source 不能为空');}
 return p;
}
async function signedRequest(path,method,p,{fetcher=fetch,store=sharedStore(protect)}={}){
 const s=store.load(),url=new URL(path,ORIGIN);
 if(url.origin!==ORIGIN)throw Error('请求目标无效');
 const init={method,redirect:'error',signal:AbortSignal.timeout(30000),headers:{Accept:'application/json',Authorization:'Bearer '+s.token,'z-token':s.zToken,Referer:ORIGIN+'/super/',...sign(p)}};
 if(method==='GET')url.search=encodeParams(p);else{init.headers['Content-Type']='application/x-www-form-urlencoded';init.body=encodeParams(p);}
 let res,d;
 try{res=await fetcher(url,init);}catch{throw Error('官网请求连接失败或超时；未重试，请核对登录及实际操作结果');}
 if([401,556].includes(res.status)){store.expire(s);const e=Error('超管凭证过期，请重新导入');e.exitCode=3;throw e;}
 try{d=typeof res.text==='function'?parseJson(await res.text()):await res.json();}catch{throw Error('官网响应不是 JSON（HTTP '+res.status+'）；未重试，请核对实际操作结果');}
 if(!d||typeof d!=='object'||Array.isArray(d))throw Error('官网返回非对象 JSON（HTTP '+res.status+'）');
 if(d.errno===401||d.errno==='401'||d.errno===556||d.errno==='556'){store.expire(s);const e=Error('超管凭证过期，请重新导入');e.exitCode=3;throw e;}
 if(!res.ok||!Object.hasOwn(d,'errno')||(d.errno!==0&&d.errno!=='0'))throw Error('官网接口失败：HTTP '+res.status+'，errno='+String(d.errno));
 return redactSuper(d,s);
}
async function websiteRequest(action,input,{submit=false,...deps}={}){
 const p=parameters(action,input),r=routes[action],method=r.method||'POST';
 if(method!=='GET'&&!submit)return {preview:true,action,params:p};
 return signedRequest('/superAdmin/infoApp/webSetting/'+r.name,method,p,deps);
}
module.exports={websiteRequest,signedRequest,parameters,domain,siteId,parseJson};
