'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const {verifyBaseline,stats}=require('./framework-acceptance.cjs'),release=require('./distribution.cjs');
const root=path.resolve(__dirname,'..'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const frameworkVersion=require('../framework/package.json').version;
const relative=p=>path.relative(root,p).replaceAll('\\','/');
const save=(p,v)=>fs.writeFileSync(p,JSON.stringify(v,null,2)+'\n',{flag:'wx'});

async function main(args){
 const opts={};while(args.length){const k=args.shift(),v=args.shift();if(!['--baseline','--module-evidence','--out'].includes(k)||!v||v.startsWith('--')||opts[k])throw Error('Use --baseline <framework evidence> --module-evidence <unchanged module evidence> --out <new outputs directory>');opts[k]=v;}
 for(const k of ['--baseline','--module-evidence','--out'])if(!opts[k])throw Error('Missing '+k);
 const out=path.resolve(opts['--out']),outputs=path.join(root,'outputs'),rel=path.relative(outputs,out);
 if(!rel||path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep)||fs.existsSync(out))throw Error('Evidence output must be a fresh directory under outputs');
 for(let p=path.dirname(out);p!==path.dirname(outputs);p=path.dirname(p))if(fs.existsSync(p)&&fs.lstatSync(p).isSymbolicLink())throw Error('Evidence links are forbidden');
 const baseline=verifyBaseline(root,opts['--baseline'],frameworkVersion),moduleFile=path.resolve(opts['--module-evidence']),moduleBytes=fs.readFileSync(moduleFile),moduleEvidence=JSON.parse(moduleBytes);
 assert.equal(moduleEvidence.status,'verified');assert.equal(moduleEvidence.frameworkContentHash,baseline.bundle.contentHash);
 assert.equal(moduleEvidence.baselineSha256,sha(baseline.evidenceFile.bytes));assert.equal(moduleEvidence.module,'article.wechat-input');assert.equal(moduleEvidence.moduleVersion,'1.0.0');
 const moduleFiles=require('./check-article-module.cjs').sourceFiles();assert.deepEqual(moduleFiles,moduleEvidence.files);
 for(const [p,digest]of Object.entries(moduleEvidence.scriptFiles))assert.equal(sha(fs.readFileSync(path.join(root,p))),digest,p);
 assert.equal(sha(fs.readFileSync(path.join(root,moduleEvidence.archive))),moduleEvidence.archiveSha256);
 assert.deepEqual(moduleEvidence.runs.map(r=>r.name),['source','package']);for(const run of moduleEvidence.runs){const bytes=fs.readFileSync(path.join(root,run.log));assert.equal(run.exitCode,0);assert.equal(sha(bytes),run.sha256);assert.equal(stats(bytes.toString()).counts.pass,10);}
 const scriptFiles=Object.fromEntries(['scripts/check-article-cli.cjs','tests/framework-article-cli.test.mjs'].map(p=>[p,sha(fs.readFileSync(path.join(root,p)))]));
 fs.mkdirSync(out,{recursive:true});const foreign=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-article-root-package-')),stage=path.join(foreign,'release'),framework=path.join(foreign,'framework');
 console.log('Building the root distribution from the explicit file list and offline dependency cache.');
 let built;
 try{built=release.build(stage,{offline:true});}
 catch(error){const log=path.join(out,'distribution-build-failure.log'),bytes=Buffer.from(error.stack||error.message);fs.writeFileSync(log,bytes,{flag:'wx'});save(path.join(out,'failure.json'),{status:'failed',phase:'distribution-build',foreignDirectory:foreign,log:relative(log),sha256:sha(bytes)});throw error;}
 const buildLog=path.join(out,'distribution-tests.log');fs.writeFileSync(buildLog,built.testOutput,{flag:'wx'});
 const buildCounts=stats(built.testOutput).counts;save(path.join(out,'distribution-tests.json'),{log:relative(buildLog),sha256:sha(Buffer.from(built.testOutput)),...buildCounts});
 const installed=release.install(stage,built.contentHash,path.join(foreign,'versions'));assert.equal(release.install(stage,built.contentHash,path.join(foreign,'versions')).alreadyInstalled,true);
 fs.copyFileSync(path.join(installed.directory,'distribution.manifest.json'),path.join(out,'distribution.manifest.json'),fs.constants.COPYFILE_EXCL);
 fs.mkdirSync(framework);
 for(const [name,digest]of Object.entries(baseline.bundle.files)){const bytes=fs.readFileSync(path.join(baseline.bundleDirectory,name));assert.equal(sha(bytes),digest);const target=path.join(framework,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes,{flag:'wx'});}
 const npm=path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
 const deps=spawnSync(process.execPath,[npm,'ci','--offline','--ignore-scripts','--no-audit','--no-fund'],{cwd:framework,windowsHide:true,encoding:'utf8',timeout:120000,env:{...process.env,NODE_OPTIONS:'',NODE_PATH:'',PYTHONPATH:''}});
 fs.writeFileSync(path.join(out,'framework-install.log'),(deps.stdout||'')+'\n'+(deps.stderr||''),{flag:'wx'});assert.equal(deps.status,0,deps.stderr);
 console.log('Running root CLI tasks in the source tree and the installed package.');
 async function run(name,app,executor){
  const log=path.join(out,name+'.log'),fd=fs.openSync(log,'wx'),record={name,started:new Date().toISOString(),log:relative(log)};
  const child=spawn(process.execPath,['--test','--test-concurrency=1',path.join(root,'tests/framework-article-cli.test.mjs')],{cwd:foreign,windowsHide:true,stdio:['ignore',fd,fd],env:{...process.env,NODE_PATH:'',NODE_OPTIONS:'',PYTHONPATH:'',XHY_ARTICLE_PACKAGE:app,XHY_ARTICLE_FRAMEWORK:executor,XHY_ARTICLE_LEGACY:path.join(root,'wechat-article/scripts/export_article_input.py')}});
  child.on('error',e=>record.error=e.code||e.message);const timer=setTimeout(()=>{record.timeout=true;child.kill();},600000);record.exitCode=await new Promise(r=>child.once('close',r));clearTimeout(timer);fs.closeSync(fd);record.finished=new Date().toISOString();const bytes=fs.readFileSync(log);record.sha256=sha(bytes);if(record.exitCode===0&&!record.error)Object.assign(record,stats(bytes.toString()).counts);save(path.join(out,name+'.json'),record);return record;
 }
 const runs=await Promise.all([run('source',root,path.join(root,'framework')),run('installed',installed.directory,framework)]);
 release.verify(installed.directory,built.contentHash);
 const manifest=JSON.parse(fs.readFileSync(path.join(installed.directory,'distribution.manifest.json')));
 for(const [p,digest]of Object.entries(manifest.source.files))assert.equal(sha(fs.readFileSync(path.join(root,p))),digest,p);
 for(const [p,digest]of Object.entries({...scriptFiles,...moduleEvidence.files,...moduleEvidence.scriptFiles}))assert.equal(sha(fs.readFileSync(path.join(root,p))),digest,p);
 for(const [p,digest]of Object.entries(baseline.bundle.files)){assert.equal(sha(fs.readFileSync(path.join(root,'framework',p))),digest,p);assert.equal(sha(fs.readFileSync(path.join(framework,p))),digest,p);}
 // Change only this owned, disposable installation, then restore its exact bytes.
 assert.ok(release.containsPath(foreign,installed.directory));const entry=path.join(installed.directory,'scripts/article-convert-entry.cjs'),original=fs.readFileSync(entry);
 let rejection;try{fs.appendFileSync(entry,'\n// synthetic integrity fault\n');const result=spawnSync(process.execPath,[path.join(installed.directory,'xhy.cjs'),'article-convert','prepare','--input','missing'],{cwd:foreign,encoding:'utf8',windowsHide:true,timeout:30000});const body=JSON.parse(result.stdout);assert.equal(result.status,5);assert.equal(body.error.code,'VERSION_MISMATCH');rejection={exitCode:result.status,code:body.error.code,requestSent:body.error.requestSent};}finally{fs.writeFileSync(entry,original);}
 release.verify(installed.directory,built.contentHash);
 let missingRejection;try{fs.unlinkSync(entry);const result=spawnSync(process.execPath,[path.join(installed.directory,'xhy.cjs'),'article-convert','help'],{cwd:foreign,encoding:'utf8',windowsHide:true,timeout:30000});const body=JSON.parse(result.stdout);assert.equal(result.status,5);assert.equal(result.stderr,'');assert.equal(body.error.code,'VERSION_MISMATCH');missingRejection={exitCode:result.status,code:body.error.code,requestSent:body.error.requestSent};}finally{fs.writeFileSync(entry,original,{flag:'wx'});}
 release.verify(installed.directory,built.contentHash);
 const status=runs.every(r=>r.exitCode===0&&!r.error&&!r.timeout&&r.tests===4&&r.pass===4)?'verified':'failed';
 const archive=path.join(out,'xhy-article-root-pilot.zip');const zipCode='import pathlib,sys,zipfile; root=pathlib.Path(sys.argv[1]); z=zipfile.ZipFile(sys.argv[2],"x",compression=zipfile.ZIP_DEFLATED); [(z.write(p,p.relative_to(root).as_posix())) for p in sorted(root.rglob("*")) if p.is_file()]; z.close()';
 const zip=spawnSync('python',['-I','-S','-B','-c',zipCode,installed.directory,archive],{cwd:foreign,encoding:'utf8',windowsHide:true,timeout:120000});assert.equal(zip.status,0,zip.stderr);
 const report={schemaVersion:1,status,releaseStatus:'local-pilot',group:'article-convert',frameworkVersion,frameworkContentHash:baseline.bundle.contentHash,
  baseline:{path:relative(baseline.evidenceFile.full),sha256:sha(baseline.evidenceFile.bytes)},moduleEvidence:{path:relative(moduleFile),sha256:sha(moduleBytes),action:'reverified unchanged module files, harness, logs and archive; not rerun'},
  scriptFiles,runs,distribution:{contentHash:built.contentHash,directory:installed.directory,sourceFiles:manifest.source.files,manifest:relative(path.join(out,'distribution.manifest.json')),manifestSha256:sha(fs.readFileSync(path.join(out,'distribution.manifest.json'))),tests:buildCounts,installIdempotent:true,integrityRejection:rejection,missingFileRejection:missingRejection},
  foreignDirectory:foreign,archive:relative(archive),archiveSha256:sha(fs.readFileSync(archive)),productionRequests:0,fullStageGatePassed:false};
 save(path.join(out,'cli-evidence.json'),report);console.log(JSON.stringify({status,runs,distributionTests:buildCounts,archive:report.archive}));if(status!=='verified')process.exitCode=1;
}
module.exports={main};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.stack||e.message);process.exitCode=1;});
