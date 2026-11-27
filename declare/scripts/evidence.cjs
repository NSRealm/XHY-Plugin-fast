'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
function execute({runDir,out,archive=false}){
 if(!runDir||!out)throw Error('report/archive需要run-dir和新out');
 const root=fs.realpathSync(runDir),destination=path.resolve(out),relative=path.relative(root,destination);
 if(!relative||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)))throw Error('摘要或归档输出必须在原执行目录之外');
 if(fs.existsSync(destination))throw Error('输出已存在');
 if(!['project-state.json','test-state.json','export-state.json'].some(f=>fs.existsSync(path.join(root,f))))throw Error('需要单个项目/答卷/导出的执行目录');
 const files=[],reports=[],blobs=new Map();
 function walk(dir){for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
  if(ent.isSymbolicLink())throw Error('证据目录包含链接，停止归档');
  if(['.private','.git','node_modules'].includes(ent.name))throw Error('证据目录包含非执行数据目录');
  const f=path.join(dir,ent.name);if(ent.isDirectory()){walk(f);continue;}
  if(ent.name.endsWith('.lock'))throw Error('任务存在运行锁，稍后生成一致的证据索引');
  const bytes=fs.readFileSync(f),sha256=createHash('sha256').update(bytes).digest('hex'),name=path.relative(root,f).replaceAll('\\','/');
  files.push({path:name,sha256,bytes:bytes.length});if(!blobs.has(sha256))blobs.set(sha256,{file:f,bytes:bytes.length});
  if(/(?:project-|export-|main-)?verification(?:-\d+)?\.json$/.test(ent.name)){
   const r=JSON.parse(bytes.toString('utf8'));reports.push({path:name,at:r.at||null,recordId:r.recordId||null,configurationVerified:ent.name==='project-verification.json'?r.passed:null,answersVerified:r.answersVerified??null,submissionStateVerified:r.submissionStateVerified??null,wordTextVerified:r.wordTextVerified??r.textExportVerified??null,pdfVerified:r.pdfVerified??null,layoutVerified:r.layoutVerified??r.visualLayoutVerified??null});
  }
 }}walk(root);
 const totalBytes=files.reduce((a,f)=>a+f.bytes,0),uniqueBytes=[...blobs.values()].reduce((a,b)=>a+b.bytes,0);
 const result={version:1,source:root,at:new Date().toISOString(),fileCount:files.length,totalBytes,uniqueBytes,duplicateBytes:totalBytes-uniqueBytes,reports,files,scope:'索引记录各报告原有层级；不执行在线回查，不提升旧报告的验证结论。原证据未删除。'};
 fs.mkdirSync(path.dirname(destination),{recursive:true});
 if(archive){fs.mkdirSync(destination);fs.mkdirSync(path.join(destination,'blobs'));for(const [sha,b] of blobs)fs.copyFileSync(b.file,path.join(destination,'blobs',sha),fs.constants.COPYFILE_EXCL);fs.writeFileSync(path.join(destination,'manifest.json'),JSON.stringify(result,null,2),{flag:'wx'});}
 else fs.writeFileSync(destination,JSON.stringify(result,null,2),{flag:'wx'});
 return {out:destination,fileCount:files.length,totalBytes,uniqueBytes,duplicateBytes:totalBytes-uniqueBytes,archive,originalsPreserved:true};
}
module.exports={execute};
