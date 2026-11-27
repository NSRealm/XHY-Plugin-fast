#!/usr/bin/env node
'use strict';
const cleanup=require('../packages/core/runs/version-cleanup.cjs');
const {read,writeNew}=require('../packages/core/runs/storage.cjs');
function main(argv){
  const cmd=argv.shift();if(!cmd||cmd==='help')return {help:'init --store 新空仓库 --config 策略.json；install --store 仓库 --directory 分发 --digest 摘要；plan --store 仓库 --out 新报告；clean --store 仓库 [--plan 报告] [--submit]；pin/unpin --store 仓库 --key 引用名 [--digest 摘要]；exec --store 仓库 --digest 摘要 --entry 入口.cjs -- 入口参数。默认清理仅预览；submit 自动重新扫描全部登记根目录。'};
  const allowed={init:['store','config'],install:['store','directory','digest'],plan:['store','out'],clean:['store','plan','submit'],pin:['store','key','digest'],unpin:['store','key'],exec:['store','digest','entry']}[cmd];if(!allowed)throw Error('未知命令');
  const o={};let args=[];while(argv.length){const raw=argv.shift();if(cmd==='exec'&&raw==='--'){args=argv;break;}const key=raw.slice(2);if(!raw.startsWith('--')||!allowed.includes(key)||Object.hasOwn(o,key))throw Error('无效参数');if(key==='submit')o[key]=true;else {if(!argv[0]||argv[0].startsWith('--'))throw Error('缺少参数');o[key]=argv.shift();}}
  if(allowed.filter(k=>!['submit','plan'].includes(k)).some(k=>!o[k]))throw Error('缺少必需参数');
  if(cmd==='init')return cleanup.init(o.store,read(o.config));
  if(cmd==='install')return cleanup.install(o.directory,o.digest,o.store);
  if(cmd==='pin'||cmd==='unpin')return cleanup.pin(o.store,o.key,o.digest,cmd==='unpin');
  if(cmd==='exec')return cleanup.execute(o.store,o.digest,o.entry,args);
  if(cmd==='clean')return cleanup.cleanup(o.store,o.plan?read(o.plan):null,{submit:!!o.submit});
  const report=cleanup.plan(o.store);if(cleanup.inside(o.store,o.out))throw Error('报告必须位于仓库外');writeNew(o.out,report);return report;
}
if(require.main===module)try{const r=main(process.argv.slice(2));console.log(JSON.stringify(r,null,2));process.exitCode=r.exitCode??(r.status==='blocked'?5:0);}catch(e){console.error(JSON.stringify({code:e.code||'CLEANUP_FAILED',message:e.message}));process.exitCode=5;}
module.exports={main};
