#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const {parseJson}=require('./packages/core/values.cjs');
const engine=require('./packages/domain/member/fields.cjs');
const {errorResult,errorExitCode}=require('./xhy.cjs');
const HELP='node member-fields-cli.cjs inspect --input 输入.json --out 新报告.json\n'+
  'node member-fields-cli.cjs preview --input 输入.json --run-dir 新目录\n'+
  'node member-fields-cli.cjs apply|resume --run-dir 目录 [--submit]\n'+
  'node member-fields-cli.cjs status|verify|reconcile --run-dir 目录\n'+
  '动态解析 companyName/jobId 字段及实时等级；多候选需 pageId/recordId/id 消歧。';
async function main(args=process.argv.slice(2),deps={}){
  const [cmd,...rest]=args;if(!cmd||cmd==='help'||cmd==='--help')return {help:HELP};
  const allowed=cmd==='inspect'?['--input','--out']:cmd==='preview'?['--input','--run-dir']:
    ['apply','resume'].includes(cmd)?['--run-dir','--submit']:['status','verify','reconcile'].includes(cmd)?['--run-dir']:[];
  if(!allowed.length)throw Error(HELP);const options={};
  while(rest.length){const k=rest.shift();if(!allowed.includes(k)||Object.hasOwn(options,k))throw Error('参数无效或重复');
    if(k==='--submit')options[k]=true;else{if(!rest.length||rest[0].startsWith('--'))throw Error('缺少参数值');options[k]=rest.shift();}}
  for(const k of allowed.filter(k=>k!=='--submit'))if(!options[k])throw Error('缺少 '+k);
  if(cmd==='status')return engine.status(options['--run-dir']);
  if(['apply','resume'].includes(cmd)&&!options['--submit'])return {...engine.status(options['--run-dir']),submitRequired:true};
  if(cmd==='inspect'){
    const file=options['--out'];
    const {safeDirectory}=require('./packages/core/runs/storage.cjs');
    safeDirectory(require('node:path').dirname(require('node:path').resolve(file)));
    const fd=fs.openSync(file,'wx',0o600);
    try{const info=await engine.inspect(parseJson(fs.readFileSync(options['--input'],'utf8')),deps);
      fs.writeFileSync(fd,JSON.stringify(info,null,2));fs.fsyncSync(fd);return {status:'completed',out:file,fields:info.fields.length,supported:info.fields.filter(f=>f.supported).length};
    }catch(e){fs.writeFileSync(fd,JSON.stringify({status:'failed',...require('./packages/core/diagnostics.cjs').diagnostic(e)}));throw e;}finally{fs.closeSync(fd);}
  }
  if(cmd==='preview')return engine.preview(parseJson(fs.readFileSync(options['--input'],'utf8')),options['--run-dir'],deps);
  return engine.operate(options['--run-dir'],cmd,deps);
}
if(require.main===module)main().then(r=>{console.log(JSON.stringify(r,null,2));if(r.status==='unknown')process.exitCode=4;})
  .catch(e=>{console.error(JSON.stringify(errorResult(e)));process.exitCode=errorExitCode(e);});
module.exports={main};
