#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const {websiteRequest,parseJson}=require('./website-api.cjs');
const {deploySsl,validate,verify}=require('./ssl-deploy.cjs');
function safeErr(e){return String(e?.message||'').replace(/(Bearer\s+|token["':=\s]+|password["':=\s]+)[^\s"',}]+/gi,'$1[REDACTED]').slice(0,400);}
async function main(args){
 const action=args.shift();
 if(!action||action==='help'){console.log('node website-cli.cjs <list|get-baidu-code|https|baidu|push|set-baidu-code|set-baidu-stat|domain|ssl|verify-ssl> --params 文件.json [--submit]\n配置和 SSL 操作默认只预览；--submit 才执行。SSL 口令从 XHY_DEPLOY_PASSWORD 读取。');return;}
 let file,submit=false;
 while(args.length){const k=args.shift();if(k==='--params'&&!file&&args.length)file=args.shift();else if(k==='--submit'&&!submit)submit=true;else throw Error('未知或重复参数');}
 if(!file)throw Error('需要 --params 参数文件');
 const p=parseJson(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
 let result;
 if(action==='ssl')result=await deploySsl(p,{submit});
 else if(action==='verify-ssl'){const v=validate(p);result=await verify(v.domain,v.fingerprint);if(!result.verified)process.exitCode=2;}
 else result=await websiteRequest(action,p,{submit});
 console.log(JSON.stringify(result,null,2));
 if(action==='ssl'&&submit&&!result.success)process.exitCode=2;
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{const d=safeErr(e);console.error('操作未完成。'+(d?'原因：'+d+'。':'')+'请检查参数、证书匹配、站点对应关系和有效凭证。写请求未自动重试；如已上传或提交，请先核验线上状态。');process.exitCode=e?.exitCode||1;});
module.exports={main};
