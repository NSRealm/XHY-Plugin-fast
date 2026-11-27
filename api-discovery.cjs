#!/usr/bin/env node
'use strict';
// Offline evidence extraction only. No session loading, HTTP requests or replay.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {parseJson} = require('./packages/core/values.cjs');
const {parse: parseLossless, isLosslessNumber} = require('lossless-json');
const MAX_BYTES = 32 * 1024 * 1024, MAX_ITEMS = 2000;
function digest(text) { return crypto.createHash('sha256').update(text).digest('hex'); }
function endpoint(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const u = new URL(value, 'https://www.shanghuiyi.com');
    if (u.origin !== 'https://www.shanghuiyi.com' || !u.pathname.startsWith('/') || u.pathname === '/') return null;
    return u.pathname.split('/').map(p => {
      // Template probable IDs and opaque values; source paths still require manual review.
      if (/^\d+$/.test(p) || p.length > 40 || /[%@]/.test(p) || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(p)) return '{value}';
      return /^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(p) || p === '' ? p : '{value}';
    }).join('/');
  } catch { return null; }
}
function shape(value, depth = 0) {
  if (depth > 7) return {type:'truncated'};
  if (value === null) return {type:'null'};
  if (isLosslessNumber(value)) return {type:'number'};
  if (Array.isArray(value)) {
    const variants = [...new Set(value.slice(0,20).map(v=>JSON.stringify(shape(v,depth+1))))].map(JSON.parse);
    return {type:'array', sampled:value.length > 20, variants};
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value), properties = Object.create(null);
    for (const k of keys.slice(0,100)) properties[k] = /token|cookie|secret|password|authorization|mobile|phone|email/i.test(k)
      ? {type:'redacted'} : shape(value[k],depth+1);
    return {type:'object', truncated:keys.length>100, properties};
  }
  return {type:typeof value};
}
function bodyShape(content) {
  if (!content || typeof content.text !== 'string') return {type:'unavailable'};
  if (content.encoding) return {type:'unavailable', reason:'encoded-body'};
  try { return shape(parseLossless(content.text)); }
  catch { return {type:'unparsed'}; } // Never preserve error snippets or raw bodies.
}
function names(items) {
  if (!Array.isArray(items)) return [];
  return [...new Set(items.slice(0,200).map(v=>v?.name).filter(v=>typeof v==='string' && /^[A-Za-z_][A-Za-z0-9_.\[\]-]{0,99}$/.test(v)))];
}
function extract(text, format) {
  const candidates = [], warnings = [];
  if (format === 'source') {
    // Only string literals; dynamic concatenations and method/encoding remain unresolved.
    const re = /["'`]((?:https:\/\/www\.shanghuiyi\.com)?\/[a-zA-Z_][a-zA-Z0-9_./?=&%{}:$@-]*)["'`]/g;
    let m;
    while ((m = re.exec(text)) && candidates.length < MAX_ITEMS) {
      const route = endpoint(m[1]);
      if (route) candidates.push({path:route, method:null, encoding:null, effect:'unknown',
        evidence:'static-candidate', line:text.slice(0,m.index).split('\n').length});
    }
    warnings.push('仅字符串候选，可能是资源或不完整动态路径；方法、编码及副作用须人工核对调用点。');
  } else if (format === 'har') {
    const har = parseJson(text);
    if (!Array.isArray(har?.log?.entries)) throw Error('HAR 缺少 log.entries');
    for (const entry of har.log.entries.slice(0,MAX_ITEMS)) {
      const route = endpoint(entry.request?.url);
      if (!route) continue;
      const method = entry.request?.method;
      const mime = entry.request?.postData?.mimeType;
      candidates.push({path:route, method:['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS'].includes(method)?method:null,
        effect:'unknown', evidence:'captured-request',
        encoding:typeof mime==='string' && mime.startsWith('application/json')?'json':mime==='application/x-www-form-urlencoded'?'form':null,
        queryKeys:names(entry.request?.queryString), formKeys:names(entry.request?.postData?.params),
        requestShape:bodyShape(entry.request?.postData), responseShape:bodyShape(entry.response?.content),
        httpStatus:Number.isInteger(entry.response?.status)?entry.response.status:null});
    }
    warnings.push('网络记录只证明曾观察到请求；HTTP 200 不证明业务成功或无副作用。仅保留目标站点，未重放请求。');
    if(har.log.entries.length>MAX_ITEMS) warnings.push('仅处理前2000条记录。');
  } else throw Error('format 必须为 source 或 har');
  if(candidates.length===MAX_ITEMS) warnings.push('达到候选上限，可能不完整。');
  return {schemaVersion:1, mode:'offline', format, sourceSha256:digest(text), candidates, warnings};
}
function main(argv) {
  if (argv.length === 0 || argv[0] === 'help') return {help:'node api-discovery.cjs extract --format source|har --input 本地文件 --out outputs/新报告.json（只分析本地文件，不联网）'};
  if(argv.shift()!=='extract') throw Error('仅支持 extract');
  const opts={};
  while(argv.length){const k=argv.shift();if(!['--format','--input','--out'].includes(k)||opts[k]||!argv.length||argv[0].startsWith('--'))throw Error('参数无效');opts[k]=argv.shift();}
  if(!opts['--input']||!opts['--out']||!opts['--format'])throw Error('需要 format/input/out');
  const input=path.resolve(opts['--input']);
  if(fs.statSync(input).size>MAX_BYTES)throw Error('输入超过32MiB，请先按模块拆分');
  const out=path.resolve(opts['--out']), parent=fs.realpathSync(path.dirname(out));
  if([out,parent].some(p=>p.split(/[\\/]/).some(s=>['.git','.private'].includes(s.toLowerCase()))))throw Error('禁止输出到Git或凭证目录');
  const result=extract(fs.readFileSync(input,'utf8'),opts['--format']);
  const fd=fs.openSync(out,'wx',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(result,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  return {status:'extracted',mode:'offline',out,candidateCount:result.candidates.length,requestsSent:0};
}
if(require.main===module){try{console.log(JSON.stringify(main(process.argv.slice(2)),null,2));}catch{console.error(JSON.stringify({status:'failed',code:'DISCOVERY_INPUT_OR_OUTPUT_ERROR',message:'检查输入格式、大小、参数与新输出路径；未发送请求。'}));process.exitCode=1;}}
module.exports={extract,shape,endpoint,main};
