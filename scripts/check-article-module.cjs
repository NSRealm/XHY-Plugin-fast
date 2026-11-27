'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto'),{spawn,spawnSync}=require('child_process');
const {verifyBaseline,stats}=require('./framework-acceptance.cjs');
const root=path.resolve(__dirname,'..'),sha=b=>crypto.createHash('sha256').update(b).digest('hex'),relative=p=>path.relative(root,p).replaceAll('\\','/');
const frameworkVersion=require('../framework/package.json').version;
const json=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
function sourceFiles(){const files={};function add(file){const stat=fs.lstatSync(file);if(stat.isSymbolicLink())throw Error('Package links not allowed');if(stat.isDirectory())for(const name of fs.readdirSync(file).sort())add(path.join(file,name));else{if(!stat.isFile()||stat.nlink!==1)throw Error('Package files must be independent regular files');files[relative(file)]=sha(fs.readFileSync(file))}}add(path.join(root,'article-convert-cli.cjs'));add(path.join(root,'article-convert'));return files}
async function main(args){
 const o={};while(args.length){const key=args.shift(),value=args.shift();if(!['--baseline','--out'].includes(key)||!value||value.startsWith('--')||o[key])throw Error('Usage: check-article-module.cjs --baseline <verified release> --out <new outputs directory>');o[key]=value}
 if(!o['--baseline']||!o['--out'])throw Error('Baseline and output required');
 const out=path.resolve(o['--out']),parent=path.join(root,'outputs'),rel=path.relative(parent,out);if(!rel||path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep)||fs.existsSync(out))throw Error('Use a fresh directory under outputs');
 for(let p=path.dirname(out);p!==path.dirname(parent);p=path.dirname(p))if(fs.existsSync(p)&&fs.lstatSync(p).isSymbolicLink())throw Error('Evidence links not allowed');
 const baseline=verifyBaseline(root,o['--baseline'],frameworkVersion),files=sourceFiles(),foreign=fs.mkdtempSync(path.join(os.tmpdir(),'xhy-article-package-'));
 const framework=path.join(foreign,'framework'),app=path.join(foreign,'app');fs.mkdirSync(framework);fs.mkdirSync(app);fs.mkdirSync(out,{recursive:true});
 for(const [name,expected]of Object.entries(baseline.bundle.files)){const bytes=fs.readFileSync(path.join(baseline.bundleDirectory,name));if(sha(bytes)!==expected)throw Error('Baseline changed');const target=path.join(framework,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes,{flag:'wx'})}
 for(const [name,expected]of Object.entries(files)){const bytes=fs.readFileSync(path.join(root,name));if(sha(bytes)!==expected)throw Error('Module changed before copy');const target=path.join(app,name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes,{flag:'wx'})}
 const npm=path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js'),install=spawnSync(process.execPath,[npm,'ci','--offline','--ignore-scripts','--no-audit','--no-fund'],{cwd:framework,encoding:'utf8',windowsHide:true,timeout:120000,env:{...process.env,NODE_OPTIONS:'',NODE_PATH:'',PYTHONPATH:''}});
 fs.writeFileSync(path.join(out,'install.log'),(install.stdout||'')+'\n'+(install.stderr||''),{flag:'wx'});if(install.status!==0||install.error)throw Error('Offline framework installation failed');
 const scriptFiles=Object.fromEntries(['scripts/check-article-module.cjs','tests/framework-article-module.test.mjs'].map(p=>[p,sha(fs.readFileSync(path.join(root,p)))]));
 async function run(name,application,executor){const log=path.join(out,name+'.log'),fd=fs.openSync(log,'wx'),record={name,started:new Date().toISOString(),log:relative(log)};
  const child=spawn(process.execPath,['--test','--test-concurrency=1',path.join(root,'tests/framework-article-module.test.mjs')],{cwd:foreign,windowsHide:true,stdio:['ignore',fd,fd],env:{...process.env,NODE_OPTIONS:'',NODE_PATH:'',PYTHONPATH:'',XHY_ARTICLE_PACKAGE:application,XHY_ARTICLE_FRAMEWORK:executor,XHY_ARTICLE_LEGACY:path.join(root,'wechat-article/scripts/export_article_input.py')}});
  child.on('error',e=>record.error=e.code||e.message);const timer=setTimeout(()=>{record.timeout=true;child.kill()},600000);record.exitCode=await new Promise(resolve=>child.once('close',resolve));clearTimeout(timer);fs.closeSync(fd);record.finished=new Date().toISOString();const bytes=fs.readFileSync(log);record.sha256=sha(bytes);if(record.exitCode===0&&!record.error)Object.assign(record,stats(bytes.toString()).counts);json(path.join(out,name+'.json'),record);return record;
 }
 const runs=await Promise.all([run('source',root,path.join(root,'framework')),run('package',app,framework)]);
 for(const [name,expected]of Object.entries(files))if(sha(fs.readFileSync(path.join(root,name)))!==expected||sha(fs.readFileSync(path.join(app,name)))!==expected)throw Error('Module changed during verification');
 for(const [name,expected]of Object.entries(baseline.bundle.files))if(sha(fs.readFileSync(path.join(root,'framework',name)))!==expected||sha(fs.readFileSync(path.join(framework,name)))!==expected)throw Error('Framework changed during verification');
 for(const [p,expected]of Object.entries(scriptFiles))if(sha(fs.readFileSync(path.join(root,p)))!==expected)throw Error('Harness changed during verification');
 const status=runs.every(r=>r.exitCode===0&&!r.error&&!r.timeout)?'verified':'failed';
 const manifest={schemaVersion:1,kind:'xhy-local-module-pilot',module:'article.wechat-input',version:'1.0.0',requiredFramework:frameworkVersion,files};json(path.join(app,'module-package.json'),manifest);
 const archive=path.join(out,'article-input-1.0.0-pilot.zip');
 const zipCode='import pathlib,sys,zipfile; root=pathlib.Path(sys.argv[1]); z=zipfile.ZipFile(sys.argv[2],"x",compression=zipfile.ZIP_DEFLATED); [(z.write(p,p.relative_to(root).as_posix())) for p in sorted(root.rglob("*")) if p.is_file()]; z.close()';
 const zipped=spawnSync('python',['-I','-S','-B','-c',zipCode,app,archive],{cwd:foreign,encoding:'utf8',windowsHide:true,timeout:30000});if(zipped.status!==0)throw Error('Module archive failed: '+zipped.stderr);
 const report={schemaVersion:1,status,module:'article.wechat-input',moduleVersion:'1.0.0',releaseStatus:'local-pilot',frameworkVersion,frameworkContentHash:baseline.bundle.contentHash,
  baseline:relative(baseline.evidenceFile.full),baselineSha256:sha(baseline.evidenceFile.bytes),files,scriptFiles,runs,foreignDirectory:foreign,archive:relative(archive),archiveSha256:sha(fs.readFileSync(archive)),productionRequests:0,fullStageGatePassed:false};
 json(path.join(out,'module-evidence.json'),report);console.log(JSON.stringify({status,runs,archive:report.archive}));if(status!=='verified')process.exitCode=1;
}
module.exports={main,sourceFiles};
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1});
