#!/usr/bin/env node
'use strict';
const recovery=require('../packages/domain/album/recovery.cjs');
const references=require('../packages/core/runs/version-index.cjs');
async function main(argv,deps){
  const command=argv.shift();
  if(!command||command==='help')return {help:'prepare/bind/verify --from 原分发 --from-digest 原摘要 --to 新分发 --to-digest 新摘要 --run-dir 任务；prepare 需 --out 新映射，可选 --adapter（默认 album-readback-identity-v1；album-readback-query-v2 仅合成测试）；bind 需 --mapping 映射 [--submit]（不加仅验证预览）；verify 只读回查。bind/verify 可选 --index 本地引用索引。映射不授权续写。'};
  const allowed={prepare:['from','from-digest','to','to-digest','run-dir','out','adapter'],bind:['from','from-digest','to','to-digest','run-dir','mapping','submit','index'],verify:['from','from-digest','to','to-digest','run-dir','index']}[command];
  if(!allowed)throw Error('未知命令');const options={};
  while(argv.length){const raw=argv.shift(),key=raw.slice(2);if(!raw.startsWith('--')||!allowed.includes(key)||Object.hasOwn(options,key))throw Error('参数无效');if(key==='submit')options[key]=true;else{if(!argv[0]||argv[0].startsWith('--'))throw Error('参数缺值');options[key]=argv.shift();}}
  if(allowed.filter(k=>!['submit','index','adapter'].includes(k)).some(k=>!options[k]))throw Error('缺少参数');
  const opts={from:options.from,fromDigest:options['from-digest'],to:options.to,toDigest:options['to-digest'],runDir:options['run-dir'],mappingFile:options.mapping,out:options.out,adapterId:options.adapter};
  if(command==='prepare')return recovery.prepare(opts);
  if(command==='bind'){
    if(!options.submit){const {before,after}=recovery.snapshots(opts.from,opts.fromDigest,opts.to,opts.toDigest);recovery.validate(require('../packages/core/runs/storage.cjs').read(opts.mappingFile),require('../packages/core/runs/storage.cjs').openRun(opts.runDir),before,after);return {status:'preview',submitRequired:true,effect:'local-binding-only'};}
    const result=recovery.bind(opts);const entry=references.record(opts.runDir,options.index);return {...result,versionReferences:entry.digests};
  }
  if(!deps){
    const shy=require('../shy-api.cjs');
    const {createSessionStore}=require('../session-store.cjs'),{protect}=require('../credential-protect.cjs');
    const store=createSessionStore({directory:require('../chamber-session-path.cjs').chamberSessionDirectory(),protect,flat:true});
    deps={load:shy.loadSession,expire:s=>store.expire(s)};
  }
  try{const result=await recovery.verify(opts,deps);const entry=references.record(opts.runDir,options.index);return {...result,versionReferences:entry.digests};}
  catch(e){try{references.record(opts.runDir,options.index);}catch(indexError){e.referenceIndexError=indexError.code||'INDEX_FAILED';}throw e;}
}
if(require.main===module)main(process.argv.slice(2)).then(r=>{console.log(JSON.stringify(r,null,2));if(r.status==='unknown')process.exitCode=4;}).catch(e=>{console.error(JSON.stringify({code:e.code||'RECOVERY_FAILED',message:'恢复未完成；保留原任务，核对映射、版本、身份或回查记录。'}));process.exitCode=e.code==='AUTH_EXPIRED'?3:5;});
module.exports={main};
