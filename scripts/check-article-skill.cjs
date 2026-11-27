'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const {audit,stats}=require('./framework-acceptance.cjs'),release=require('./distribution.cjs');
const root=path.resolve(__dirname,'..'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const frameworkVersion=require('../framework/package.json').version;
const relative=p=>path.relative(root,p).replaceAll('\\','/'),save=(p,v)=>fs.writeFileSync(p,JSON.stringify(v,null,2)+'\n',{flag:'wx'});
function skillFiles(){const result={};function walk(p){for(const item of fs.readdirSync(p,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const file=path.join(p,item.name),stat=fs.lstatSync(file);if(stat.isSymbolicLink())throw Error('Skill links forbidden');if(stat.isDirectory())walk(file);else{assert.ok(stat.isFile()&&stat.nlink===1);result[path.relative(path.join(root,'skills/association-article'),file).replaceAll('\\','/')]=sha(fs.readFileSync(file));}}}walk(path.join(root,'skills/association-article'));return result;}
async function main(args){
 const o={};let strict=false;while(args.length){const k=args.shift();if(k==='--require-complete'){if(strict)throw Error('Duplicate flag');strict=true;continue;}const v=args.shift();if(!['--baseline','--module-evidence','--supplement','--volume','--host','--out'].includes(k)||!v||v.startsWith('--')||o[k])throw Error('Use --baseline, --module-evidence, --supplement, --volume and a new --out; optional --host and --require-complete');o[k]=v;}
 for(const k of ['--baseline','--module-evidence','--supplement','--volume','--out'])if(!o[k])throw Error('Missing '+k);
 const out=path.resolve(o['--out']),parent=path.join(root,'outputs'),rel=path.relative(parent,out);if(!rel||path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep)||fs.existsSync(out))throw Error('Output must be a fresh directory under outputs');
 for(let p=path.dirname(out);p!==path.dirname(parent);p=path.dirname(p))if(fs.existsSync(p)&&fs.lstatSync(p).isSymbolicLink())throw Error('Output links forbidden');
 const acceptanceOptions={matrix:'contracts/framework-acceptance.json',evidence:o['--baseline'],supplement:o['--supplement'],volume:o['--volume'],host:o['--host']},acceptance=audit(acceptanceOptions);
 const outerFiles=skillFiles(),scriptFiles=Object.fromEntries(['scripts/check-article-skill.cjs','tests/framework-article-skill.test.mjs'].map(p=>[p,sha(fs.readFileSync(path.join(root,p)))]));fs.mkdirSync(out,{recursive:true});save(path.join(out,'acceptance-report.json'),acceptance);save(path.join(out,'started.json'),{started:new Date().toISOString(),outerFiles,scriptFiles});
 try{
  const cliOut=path.join(out,'cli');await require('./check-article-cli.cjs').main(['--baseline',o['--baseline'],'--module-evidence',o['--module-evidence'],'--out',cliOut]);
  const cliFile=path.join(cliOut,'cli-evidence.json'),cliBytes=fs.readFileSync(cliFile),cli=JSON.parse(cliBytes);assert.equal(cli.status,'verified');
  const foreign=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-article-skill-package-')),exported=path.join(foreign,'article-skill-renamed');
  const packaged=release.skillPack(cli.distribution.directory,cli.distribution.contentHash,'association-article',exported),framework=path.join(cli.foreignDirectory,'framework');assert.equal(packaged.selfContained,true);
  console.log('Running article Skill tasks and original-version recovery in source and exported installations.');
  async function run(name,skill,app,executor,mode){const log=path.join(out,name+'.log'),fd=fs.openSync(log,'wx'),record={name,started:new Date().toISOString(),log:relative(log)};
   const child=spawn(process.execPath,['--test','--test-concurrency=1',path.join(root,'tests/framework-article-skill.test.mjs')],{cwd:foreign,windowsHide:true,stdio:['ignore',fd,fd],env:{...process.env,NODE_PATH:'',NODE_OPTIONS:'',PYTHONPATH:'',XHY_ARTICLE_SKILL:skill,XHY_ARTICLE_PACKAGE:app,XHY_ARTICLE_FRAMEWORK:executor,XHY_ARTICLE_SKILL_MODE:mode}});
   child.on('error',e=>record.error=e.code||e.message);const timer=setTimeout(()=>{record.timeout=true;child.kill();},600000);record.exitCode=await new Promise(r=>child.once('close',r));clearTimeout(timer);fs.closeSync(fd);record.finished=new Date().toISOString();const bytes=fs.readFileSync(log);record.sha256=sha(bytes);if(record.exitCode===0&&!record.error)Object.assign(record,stats(bytes.toString()).counts);save(path.join(out,name+'.json'),record);return record;
  }
  const runs=await Promise.all([run('source-skill',path.join(root,'skills/association-article'),root,path.join(root,'framework'),'repository'),run('exported-skill',exported,path.join(exported,'runtime'),framework,'standalone')]);
  assert.deepEqual(skillFiles(),outerFiles);for(const [p,digest]of Object.entries(outerFiles))assert.equal(sha(fs.readFileSync(path.join(exported,p))),digest,p);
  for(const [p,digest]of Object.entries({...scriptFiles,...cli.scriptFiles,...cli.distribution.sourceFiles}))assert.equal(sha(fs.readFileSync(path.join(root,p))),digest,p);
  release.verify(path.join(exported,'runtime'),cli.distribution.contentHash);release.verify(cli.distribution.directory,cli.distribution.contentHash);
  const current=audit(acceptanceOptions);for(const k of ['matrix','baseline','supplement','volume','host','counts','remaining'])assert.deepEqual(current[k],acceptance[k]);
  // Only this newly exported runtime is mutated for the integrity check.
  assert.ok(release.containsPath(foreign,exported));const victim=path.join(exported,'runtime/article-convert/module/source.json'),original=fs.readFileSync(victim);let integrity;
  try{fs.appendFileSync(victim,'\n ');const r=spawnSync(process.execPath,[path.join(exported,'scripts/tool.cjs'),'xhy','article-convert','help'],{cwd:foreign,windowsHide:true,encoding:'utf8',timeout:30000,env:{...process.env,NODE_PATH:'',NODE_OPTIONS:''}});assert.equal(r.status,5);assert.equal(r.stdout,'');const error=JSON.parse(r.stderr);assert.equal(error.code,'VERSION_MISMATCH');integrity={exitCode:r.status,code:error.code};}finally{fs.writeFileSync(victim,original);}
  release.verify(path.join(exported,'runtime'),cli.distribution.contentHash);
  const localDeliveryPassed=runs.every(r=>r.exitCode===0&&!r.error&&!r.timeout&&r.tests===3&&r.pass===3);
  const archive=path.join(out,'association-article-local-pilot.zip'),zipCode='import pathlib,sys,zipfile; root=pathlib.Path(sys.argv[1]); z=zipfile.ZipFile(sys.argv[2],"x",compression=zipfile.ZIP_DEFLATED); [(z.write(p,p.relative_to(root).as_posix())) for p in sorted(root.rglob("*")) if p.is_file()]; z.close()';
  const zipped=spawnSync('python',['-I','-S','-B','-c',zipCode,exported,archive],{cwd:foreign,encoding:'utf8',windowsHide:true,timeout:120000});assert.equal(zipped.status,0,zipped.stderr);
  const report={schemaVersion:1,status:localDeliveryPassed?'verified':'failed',releaseStatus:localDeliveryPassed&&acceptance.fullGatePassed?'local-module-accepted':'local-pilot',frameworkVersion,module:'article.wechat-input',moduleVersion:'1.0.0',
   cliEvidence:{path:relative(cliFile),sha256:sha(cliBytes)},acceptance:{path:relative(path.join(out,'acceptance-report.json')),sha256:sha(fs.readFileSync(path.join(out,'acceptance-report.json'))),counts:acceptance.counts,fullGatePassed:acceptance.fullGatePassed,remaining:acceptance.remaining},
   scriptFiles,outerFiles,runs,distributionDigest:cli.distribution.contentHash,exportedDirectory:exported,integrity,archive:relative(archive),archiveSha256:sha(fs.readFileSync(archive)),
   localDeliveryPassed,formalF5Complete:localDeliveryPassed&&acceptance.fullGatePassed,productionRequests:0,
   scope:'source and exported article Skill, real local conversion, original module retention, owned supervisor interruption; not a host power-loss test',
   deliveryCriteria:[{id:'local-module-and-workflow',evidence:cli.moduleEvidence},{id:'root-cli-and-independent-installation',evidence:relative(cliFile)},{id:'skill-entry-and-export',tests:runs.map(r=>r.log)},{id:'original-version-and-interrupted-task',tests:runs.map(r=>r.log)}]};
  save(path.join(out,'skill-evidence.json'),report);console.log(JSON.stringify({status:report.status,runs,localDeliveryPassed,formalF5Complete:report.formalF5Complete,archive:report.archive}));
  if(!localDeliveryPassed)process.exitCode=1;else if(strict&&!report.formalF5Complete)process.exitCode=2;return report;
 }catch(error){const log=path.join(out,'failure.log'),bytes=Buffer.from(error.stack||error.message);fs.writeFileSync(log,bytes,{flag:'wx'});save(path.join(out,'failure.json'),{status:'failed',log:relative(log),sha256:sha(bytes)});throw error;}
}
module.exports={main,skillFiles};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
