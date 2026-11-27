#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {hash}=require('../packages/core/values.cjs');
const ROOT=path.resolve(__dirname,'..'),SNAPSHOT='contracts/dependency-inventory.json';
function fail(message){throw Object.assign(Error(message),{code:'DEPENDENCY_UNREGISTERED'});}
function inventory(root=ROOT){
  const registration=JSON.parse(fs.readFileSync(path.join(root,'contracts/dependency-domains.json')));
  if(registration.schemaVersion!==1||!Array.isArray(registration.domains))fail('依赖登记结构无效');
  const domains=Object.fromEntries(registration.domains.map(d=>[d.id,d]));
  if(Object.keys(domains).length!==registration.domains.length)fail('重复域');
  const visited=new Set(), visiting=new Set();
  function visit(id){if(!Object.hasOwn(domains,id))fail('悬空依赖');if(visited.has(id))return;if(visiting.has(id))return;visiting.add(id);for(const dep of domains[id].dependsOn)visit(dep);visiting.delete(id);visited.add(id);}
  Object.keys(domains).forEach(id=>visit(id));
  const files={},unregistered=[];
  function walk(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    if(registration.exclusions.includes(entry.name)||entry.name.startsWith('.'))continue;
    const full=path.join(dir,entry.name),file=path.relative(root,full).split(path.sep).join('/');
    if((registration.pathExclusions||[]).includes(file))continue;
    if(entry.isSymbolicLink())fail('源码范围存在链接：'+file);
    if(entry.isDirectory()){walk(full);continue;}
    if(file===SNAPSHOT||!(/\.(cjs|mjs|js|ts|cs|mts|cts|ps1|py|md|yaml|yml)$/.test(file)||/(^|\/)requirements[^/]*\.txt$/.test(file)||file.endsWith('.config.example')||/(^|\/)(package(-lock)?|files|skill-files|catalog|.*schema|dependency-domains)\.json$/.test(file)||file.includes('/')&&file.endsWith('.json')))continue;
    const owners=registration.domains.filter(d=>d.prefixes.some(p=>p==='@root'?!file.includes('/'):file.startsWith(p)));
    if(owners.length!==1){unregistered.push(file);continue;}
    const bytes=fs.readFileSync(full);files[file]={sha256:crypto.createHash('sha256').update(bytes).digest('hex'),domain:owners[0].id};
  }}
  walk(root);
  if(unregistered.length)fail('源码未唯一登记：'+unregistered.join(', '));
  return {schemaVersion:1,registration,files,coverage:'all-registered-repository-domains',externalConsumers:'not-observable'};
}
function validate(snapshot){
  if(!snapshot||snapshot.schemaVersion!==1||!snapshot.registration?.domains||!snapshot.files)fail('缺少全域登记快照');
  const domains=new Set(snapshot.registration.domains.map(d=>d.id));
  for(const [file,v]of Object.entries(snapshot.files))if(!domains.has(v.domain)||!/^([a-f0-9]{64})$/.test(v.sha256)||file.includes('..')||path.isAbsolute(file))fail('登记文件无效');
  return snapshot;
}
function compare(before,after){
  validate(after);if(before)validate(before);
  const changed=Object.keys({...before?.files,...after.files}).filter(f=>before?.files[f]?.sha256!==after.files[f]?.sha256);
  const affected=new Set();
  for(const file of changed)for(const snapshot of [before,after])if(snapshot?.files[file])affected.add(snapshot.files[file].domain);
  if(!before||hash(before.registration)!==hash(after.registration))after.registration.domains.forEach(d=>affected.add(d.id));
  let again=true;while(again){again=false;for(const d of [...(before?.registration.domains||[]),...after.registration.domains])if(!affected.has(d.id)&&d.dependsOn.some(id=>affected.has(id))){affected.add(d.id);again=true;}}
  const domains=[...(before?.registration.domains||[]),...after.registration.domains].filter(d=>affected.has(d.id));
  return {coverage:after.coverage,baselineCoverage:before?'registered':'legacy-snapshot-missing-conservative-all',changedFiles:changed.sort(),affectedConsumers:[...affected].sort(),affectedWorkflows:[...new Set(domains.flatMap(d=>d.workflows.map(w=>d.id+':'+w)))].sort(),requiredTests:[...new Set(domains.flatMap(d=>d.tests))].sort(),externalConsumers:['other-users-or-installations','runtime-generic-request-parameters']};
}
function verifySource(root=ROOT){const value=inventory(root),saved=validate(JSON.parse(fs.readFileSync(path.join(root,SNAPSHOT))));if(hash(saved)!==hash(value))fail('登记快照过期，运行 write 后复核');return value;}
function main(argv){const command=argv.shift()||'check';if(!['check','write','report'].includes(command)||argv.length)fail('用法：dependency-registry.cjs check|write|report');
  if(fs.existsSync(path.join(ROOT,'distribution.manifest.json'))){
    if(command==='write')fail('不可变分发不能重写来源快照');
    const manifest=JSON.parse(fs.readFileSync(path.join(ROOT,'distribution.manifest.json')));require('./distribution.cjs').verify(ROOT,manifest.contentHash);
    const saved=validate(JSON.parse(fs.readFileSync(path.join(ROOT,SNAPSHOT))));
    for(const [file,sha256]of Object.entries(manifest.source.files||{}))if(saved.files[file]&&saved.files[file].sha256!==sha256)fail('分发来源与全域登记失配');
    return command==='report'?saved:{status:'verified',coverage:'source-snapshot-and-shipped-files',files:Object.keys(saved.files).length,domains:saved.registration.domains.length};
  }
  const value=inventory();
  if(command==='write'){fs.writeFileSync(path.join(ROOT,SNAPSHOT),JSON.stringify(value,null,2)+'\n');return {status:'registered',files:Object.keys(value.files).length,domains:value.registration.domains.length};}
  if(command==='report')return value;
  const saved=validate(JSON.parse(fs.readFileSync(path.join(ROOT,SNAPSHOT))));if(hash(saved)!==hash(value))fail('登记快照过期，运行 write 后复核');return {status:'verified',files:Object.keys(value.files).length,domains:value.registration.domains.length};
}
if(require.main===module)try{console.log(JSON.stringify(main(process.argv.slice(2)),null,2));}catch(e){console.error(JSON.stringify({code:e.code||'DEPENDENCY_INVALID',message:e.message}));process.exitCode=5;}
module.exports={inventory,validate,compare,verifySource,main,SNAPSHOT};
