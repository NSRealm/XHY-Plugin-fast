#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {keys,hash,error,parseJson}=require('../packages/domain/site/common.cjs'),{readBoundFile,sha256}=require('../packages/domain/site/files.cjs');
function ensure(ok,message){if(!ok)throw error('EVIDENCE_INVALID',message);}
function directory(root,name){
 ensure(typeof name==='string'&&!path.isAbsolute(name)&&!name.includes('\\')&&!name.includes(':')&&!name.split('/').some(v=>!v||['.','..','.git','.private','.codex','.agents'].includes(v)),'映射必须使用证据根内相对路径');
 let current=root;for(const part of name.split('/')){current=path.join(current,part);ensure(!fs.lstatSync(current).isSymbolicLink(),'映射路径不能包含链接');}ensure(fs.statSync(current).isDirectory(),'源任务必须是目录');return current;
}
function recheck(input,{root=process.cwd()}={}){
 keys(input,['schemaVersion','report','runMappings'],'evidence input');ensure(input.schemaVersion==='site-evidence-recheck-input/v1','未知输入格式');root=fs.realpathSync(root);
 const read=ref=>readBoundFile(root,{path:ref.path,sha256:ref.sha256});
 const file=read(input.report),report=parseJson(file.buffer.toString('utf8')),{reportHash,...body}=report;
 const evidenceRoot=path.join(root,path.dirname(file.path)),readEvidence=ref=>readBoundFile(evidenceRoot,{path:ref.path,sha256:ref.sha256});
 ensure(['site-final-report/v2','site-final-report/v3'].includes(report.schemaVersion)&&hash(body)===reportHash,'原报告格式或摘要不符');
 const entries=report.iterationHistory?.entries;ensure(Array.isArray(entries)&&entries.length>0&&entries.length<=50,'需要显式迭代历史');
 ensure(Array.isArray(input.runMappings)&&input.runMappings.length===entries.length,'必须明确映射全部且仅有链内任务');
 const mappings=new Map(),local=new Set();for(const m of input.runMappings){keys(m,['originalRunDir','runDir'],'run mapping');ensure(typeof m.originalRunDir==='string'&&!mappings.has(m.originalRunDir),'重复或缺失旧路径');const dir=directory(root,m.runDir);ensure(!local.has(dir),'不能将多个旧任务映射到同一目录');local.add(dir);mappings.set(m.originalRunDir,{dir,name:m.runDir});}
 const runs=[],sources=new Map(),releases=[];let previous;
 try{
 for(const entry of entries){
   const mapped=mappings.get(entry.runDir);ensure(mapped,'未显式映射原任务路径');releases.push(require('../packages/core/runs/locks.cjs').acquire(path.join(mapped.dir,'run.lock')));
   const source=require('../packages/domain/site/restore.cjs').sourceEvidence(mapped.dir),run=source.run;
   const raw=fs.readFileSync(path.join(mapped.dir,'events.jsonl')),observed=sha256(raw),normalized=Buffer.from(raw.toString('utf8').replaceAll('\r\n','\n'));
   const effect=require('../packages/domain/site/effect.cjs').evidence(run);
   ensure(observed===entry.journalSha256||sha256(normalized)===entry.journalSha256||(run.plan.evidenceVersion===2&&effect.journalSha256===entry.journalSha256),'日志内容变化，不能按换行迁移接受');
   const events=effect.events,last=effect.last;
   for(const [key,value]of Object.entries({runId:run.plan.runId,planHash:run.plan.planHash,lastEventHash:last.eventHash,lastEventAt:last.time,bindingHash:hash(run.plan.binding),beforeWorldHash:hash(source.before),afterWorldHash:hash(source.written),effectHash:hash({before:source.before,after:source.written,steps:run.state.steps})}))ensure(entry[key]===value,'源任务与登记不符：'+key);
   ensure(hash(entry.metrics)===hash(require('../packages/domain/site/run-metrics.cjs').metrics(run,events)),'登记统计不符');
   ensure(hash(run.plan.target)===hash(report.target)&&hash(run.plan.identity)===hash(report.identity),'来源目标或身份不符');
   if(previous&&previous!==entry.beforeWorldHash){const b=entry.externalChange;ensure(b&&b.fromWorldHash===previous&&b.toWorldHash===entry.beforeWorldHash&&hash(b.before)===previous&&hash(b.after)===entry.beforeWorldHash&&typeof b.source==='string'&&b.source.trim()&&typeof b.reason==='string'&&b.reason.trim(),'历史配置不连续且缺少外部变化证据');}previous=entry.afterWorldHash;
   for(const f of run.plan.compiled.files)readBoundFile(path.join(mapped.dir,'sources'),f);
   ensure(!sources.has(run.plan.runId),'重复任务');sources.set(run.plan.runId,source);
   runs.push({originalRunDir:entry.runDir,runDir:mapped.name,runId:entry.runId,planHash:entry.planHash,expectedJournalSha256:entry.journalSha256,observedJournalSha256:observed,journalMatch:observed===entry.journalSha256?'exact-bytes':sha256(normalized)===entry.journalSha256?'crlf-to-lf-reconstructed':'unchanged-effect-prefix',runtimeBinding:run.plan.binding});
 }
 const last=entries.at(-1);ensure(report.final.runId===last.runId&&report.iterationHistory.finalRunId===last.runId&&report.final.planHash===last.planHash&&report.final.journalSha256===last.journalSha256,'最终任务不匹配');
 let screenshots=0;const audits=[];
 for(const item of report.pageEvidence){
   const bytes=readEvidence(item),audit=parseJson(bytes.buffer.toString('utf8')),{reportHash:ah,...ab}=audit;
   ensure(hash(ab)===ah&&ah===item.reportHash&&audit.snapshotDigest===report.final.snapshotDigest&&hash(audit.target)===hash(report.target),'页面报告摘要或范围不符');
   const auditDir=path.join(evidenceRoot,path.dirname(item.path));
   function visit(x){if(!x||typeof x!=='object')return;if(x.screenshot&&typeof x.screenshot==='object'){readBoundFile(auditDir,{path:x.screenshot.file,sha256:x.screenshot.sha256});screenshots++;}for(const [k,v]of Object.entries(x))if(k!=='screenshot'){if(Array.isArray(v))v.forEach(visit);else visit(v);}}visit(audit);audits.push({path:item.path,sha256:item.sha256,reportHash:ah});
 }
 if(report.visualReview){const v=parseJson(readEvidence(report.visualReview).buffer.toString('utf8'));if(v.authorization)readEvidence(v.authorization);for(const d of v.dispositions||[])readEvidence(d.evidence);}
 if(report.semanticReview){const s=report.semanticReview;readEvidence(s.binding);for(const c of s.claims)readEvidence(c.evidence);for(const c of s.conflicts)if(c.evidence)readEvidence(c.evidence);}
 ensure(hash(report.aggregateMetrics)===hash(require('../packages/domain/site/run-metrics.cjs').aggregate(entries)),'跨任务统计不符');
 const result={schemaVersion:'site-evidence-recheck/v1',checkedAt:new Date().toISOString(),status:'evidence-verified',originalStatus:report.status,report:{path:file.path,sha256:file.sha256,reportHash},target:report.target,runs,audits,screenshotsVerified:screenshots,scope:{originalChainRunnable:false,liveSiteVerified:false,sourceFilesModified:false,oldRuntimeRebound:false,semanticTruthVerified:false,scope:'historical report, run and evidence consistency only; original absolute paths remain unchanged'}};
 return {...result,recheckHash:hash(result)};
 }finally{for(const release of releases.reverse())release();}
}
function main(argv=process.argv.slice(2)){
 const opts={};for(let i=0;i<argv.length;i+=2){const key=argv[i];ensure(['--root','--input','--out'].includes(key)&&!Object.hasOwn(opts,key)&&argv[i+1]&&!argv[i+1].startsWith('--'),'需要root、input和新out；没有submit');opts[key]=argv[i+1];}ensure(opts['--root']&&opts['--input']&&opts['--out'],'缺少root/input/out');
 const fd=fs.openSync(opts['--out'],'wx',0o600);try{const result=recheck(parseJson(fs.readFileSync(opts['--input'],'utf8')),{root:opts['--root']});fs.writeFileSync(fd,JSON.stringify(result,null,2)+'\n');fs.fsyncSync(fd);return result;}finally{fs.closeSync(fd);}
}
if(require.main===module)try{const r=main();console.log(JSON.stringify({status:r.status,report:r.report,runs:r.runs.length,screenshotsVerified:r.screenshotsVerified}));}catch(e){console.error(JSON.stringify({status:'failed',code:e.code||'EVIDENCE_INVALID',message:e.message}));process.exitCode=1;}
module.exports={main,recheck};
