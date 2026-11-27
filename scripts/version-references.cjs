#!/usr/bin/env node
'use strict';
const index=require('../packages/core/runs/version-index.cjs');
const {writeNew}=require('../packages/core/runs/storage.cjs');
const fs=require('node:fs'),path=require('node:path');
function main(argv){
  const cmd=argv.shift();if(!cmd||cmd==='help')return {help:'record --run-dir 任务 [--index 索引]；plan --index 索引 --store 版本仓库 --out 新报告 [--resource-root 资源锁目录]。仅本地登记/分析，绝不删除版本。'};
  const allowed={record:['run-dir','index'],plan:['index','store','out','resource-root']}[cmd];if(!allowed)throw Error('未知命令');const o={};
  while(argv.length){const raw=argv.shift(),k=raw.replace(/^--/,''),v=argv.shift();if(!raw.startsWith('--')||!allowed.includes(k)||o[k]||!v||v.startsWith('--'))throw Error('参数无效');o[k]=v;}
  if(cmd==='record'){if(!o['run-dir'])throw Error('缺少run-dir');return index.record(o['run-dir'],o.index);}
  if(!o.index||!o.store||!o.out)throw Error('缺少必需参数');
  const value=index.plan(o.index,o.store,o['resource-root']);
  const out=path.join(fs.realpathSync(path.dirname(path.resolve(o.out))),path.basename(o.out));
  for(const directory of [o.index,o.store,...value.runs.map(r=>r.runRef)]){if(!fs.existsSync(directory))continue;const relative=path.relative(fs.realpathSync(directory),out);if(!relative||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative))throw Error('报告需位于索引、版本仓库与任务目录外');}
  writeNew(out,value);return {status:value.status,out,deleteAllowed:false,requiredDigests:value.requiredDigests};
}
if(require.main===module){try{const r=main(process.argv.slice(2));console.log(JSON.stringify(r,null,2));if(r.status==='blocked')process.exitCode=5;}catch(e){console.error(JSON.stringify({code:e.code||'INDEX_FAILED',message:'版本引用分析未完成；保留所有版本并核对索引。'}));process.exitCode=5;}}
module.exports={main};
