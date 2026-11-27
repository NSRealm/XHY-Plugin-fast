'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),tls=require('node:tls');
const {Readable}=require('node:stream');
const {domain,siteId,signedRequest,websiteRequest}=require('./website-api.cjs');
function validate(input){
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('SSL 参数必须为对象');
 for(const k of Object.keys(input))if(!['domain','siteId','yunType','certFile','keyFile','confirmSite'].includes(k))throw Error('未知 SSL 参数：'+k);
 if(input.confirmSite!==undefined&&typeof input.confirmSite!=='boolean')throw Error('confirmSite 必须是布尔值');
 const p={...input,domain:domain(input.domain),siteId:siteId(input.siteId)};
 if(typeof p.yunType!=='string'||!p.yunType.trim())throw Error('必须指定 yunType（域名来源）');
 if(!p.certFile||!p.keyFile)throw Error('必须指定 certFile 和 keyFile');
 const certBytes=fs.readFileSync(p.certFile),keyBytes=fs.readFileSync(p.keyFile);
 const cert=new crypto.X509Certificate(certBytes),key=crypto.createPrivateKey(keyBytes);
 if(!cert.checkHost(p.domain)||!cert.checkPrivateKey(key))throw Error('证书域名或私钥不匹配');
 if(Date.parse(cert.validFrom)>Date.now()||Date.parse(cert.validTo)<=Date.now())throw Error('证书未生效或已过期');
 return {...p,certBytes,keyBytes,fingerprint:cert.fingerprint256,validTo:cert.validTo};
}
async function verify(domainName,fingerprint){
 return new Promise(resolve=>{
  const socket=tls.connect({host:domainName,port:443,servername:domainName,rejectUnauthorized:true},()=>{
   const peer=socket.getPeerCertificate();resolve({verified:socket.authorized&&peer.fingerprint256===fingerprint,authorized:socket.authorized,fingerprint:peer.fingerprint256,validTo:peer.valid_to});socket.end();
  });
  socket.setTimeout(20000,()=>{resolve({verified:false,error:'TLS_TIMEOUT'});socket.destroy();});
  socket.on('error',()=>resolve({verified:false,error:'TLS_CHECK_FAILED'}));
 });
}
async function upload(p,kind,deps){
 const isCert=kind==='cert',bytes=isCert?p.certBytes:p.keyBytes;
 const auth=await signedRequest('/resource/cos/authV2','POST',{shId:0,typeName:'',fileName:path.basename(isCert?p.certFile:p.keyFile),bucketType:'cert',domainName:p.domain,type:isCert?'bundle':'',fixCrt:isCert},deps);
 const d=auth.data,c=d?.credentials;
 if(!c?.tmpSecretId||!c.tmpSecretKey||!c.sessionToken||!d.key)throw Error('上传授权不完整');
 const COS=deps.COS||require('cos-nodejs-sdk-v5');
 const cos=new COS({SecretId:c.tmpSecretId,SecretKey:c.tmpSecretKey,SecurityToken:c.sessionToken,FileParallelLimit:1,ChunkRetryTimes:0,Timeout:30000,AutoSwitchHost:false});
 // SDK 不会重放 stream body；使用已校验的内存内容，避免校验后文件被替换。
 await new Promise((resolve,reject)=>cos.putObject({Bucket:'shy-prod-1-1256800999',Region:'ap-shanghai',Key:d.key,Body:Readable.from([bytes]),ContentLength:bytes.length},(err,result)=>{
  if(err||result?.statusCode!==200)reject(Error('COS 上传失败；未提交部署'));else resolve();
 }));
 return 'https://file.xiehuiyi.com/'+String(d.key).split('/').map(encodeURIComponent).join('/');
}
async function checkSite(p,deps){
 const r=await websiteRequest('list',{domainName:p.domain,page:1,limit:100},deps);
 const rows=r.data?.list;if(!Array.isArray(rows))throw Error('官网列表格式不符，不能核对站点');
 const row=rows.find(x=>String(x.id)===p.siteId);
 if(!row){if(p.confirmSite===true)return;throw Error('当前列表未找到站点；人工核对后在参数文件中设 confirmSite:true');}
 let actual;try{actual=domain(String(row.domain).replace(/^https?:\/\//,'').replace(/\/$/,''));}catch{throw Error('站点域名无法核对');}
 if(actual!==p.domain||row.domainSource!==p.yunType)throw Error('站点 ID 对应的域名或来源不匹配');
}
async function deploySsl(input,{submit=false,password=process.env.XHY_DEPLOY_PASSWORD,fetcher=fetch,verifyTls=verify,uploadFile=upload,check=checkSite,...rest}={}){
 const p=validate(input),summary={siteId:p.siteId,domain:p.domain,yunType:p.yunType,fingerprint:p.fingerprint,validTo:p.validTo};
 if(!submit)return {preview:true,...summary};
 if(typeof password!=='string'||!password)throw Error('请通过环境变量 XHY_DEPLOY_PASSWORD 提供部署口令');
 const deps={...rest,fetcher};await check(p,deps);
 const keyUrl=await uploadFile(p,'key',deps),crtUrl=await uploadFile(p,'cert',deps);
 const params={password,domain:p.domain,siteId:p.siteId,crtUrl,keyUrl,yunType:p.yunType};
 let response={known:false};
 try{
  const r=await fetcher('https://wd.xiehuiyi.com/webDeploy/addHttps?'+new URLSearchParams(params),{redirect:'error',signal:AbortSignal.timeout(60000)});
  const d=await r.json();response={known:true,http:r.status,errno:typeof d.errno==='number'?d.errno:undefined};
 }catch{/* 写请求不重放；用线上证书判断实际结果。 */}
 const tlsResult=await verifyTls(p.domain,p.fingerprint);
 return {...summary,response,tls:tlsResult,success:tlsResult.verified===true};
}
module.exports={deploySsl,validate,verify,upload,checkSite};
