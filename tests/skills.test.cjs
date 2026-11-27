'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
test('console index is shipped and works through repository and sealed standalone Skill launchers',t=>{
 const os=require('node:os'),fixture=require('./helpers/distribution-fixture.cjs');
 const mapping=require('../distribution/files.json'),sourceFiles=require('../packaging/skill-files.json').files;
 const retainedFiles=require('../test-fixtures/runtime-files.json');
 const indexFiles=['console-api-index.cjs','skills/interface-maintenance/references/console-admin-api.json','skills/interface-maintenance/references/console-api.md'];
 for(const file of indexFiles){assert.equal(mapping[file],file);assert.ok(sourceFiles.includes(file));assert.ok(retainedFiles.includes(file));}
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'console-skill-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const skill=path.join(dir,'renamed-interface-maintenance'),runtime=path.join(skill,'runtime');
 for(const file of ['scripts/tool.cjs','runtime.json']){
  const dest=path.join(skill,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(root,'skills/interface-maintenance',file),dest);
 }
 for(const file of [...indexFiles,'scripts/skill-entry.cjs','scripts/distribution.cjs','scripts/retained-runtime.cjs']){
  const dest=path.join(runtime,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(path.join(root,file),dest);
 }
 fs.writeFileSync(path.join(runtime,'package.json'),JSON.stringify({version:'0.1.0',dependencies:{}}));
 fs.writeFileSync(path.join(runtime,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{'':{dependencies:{}}}}));
 fixture.seal(runtime);
 for(const entry of [path.join(root,'skills/interface-maintenance/scripts/tool.cjs'),path.join(skill,'scripts/tool.cjs')]){
  const result=spawnSync(process.execPath,[entry,'console-api','lookup','--name','getAlbumList'],{cwd:dir,encoding:'utf8',windowsHide:true,env:{...process.env,NODE_PATH:'',NODE_OPTIONS:''}});
  assert.equal(result.status,0,result.stderr);const body=JSON.parse(result.stdout);
  assert.equal(body.evidence,'static-source');assert.equal(body.effect,'unknown');assert.equal(body.matched,1);assert.equal(body.operations[0].path,'/album/list');
 }
 fs.appendFileSync(path.join(runtime,'console-api-index.cjs'),'\n// changed\n');
 const changed=spawnSync(process.execPath,[path.join(skill,'scripts/tool.cjs'),'console-api','help'],{cwd:dir,encoding:'utf8',windowsHide:true});
 assert.equal(changed.status,5);assert.match(changed.stderr,/VERSION_MISMATCH/);
});
test('homepage workflow reference graph is available without historical business outputs',()=>{
 const dir=path.join(root,'skills/association-homepage'),pending=['SKILL.md'],seen=new Set();
 while(pending.length){const file=pending.pop();if(seen.has(file))continue;seen.add(file);const text=fs.readFileSync(path.join(dir,file),'utf8');for(const [,ref]of text.matchAll(/\]\(([^)]+)\)/g)){
   if(/^[a-z]+:/i.test(ref))continue;const target=path.resolve(path.dirname(path.join(dir,file)),ref.split('#')[0]);assert.ok(target.startsWith(dir+path.sep));assert.ok(fs.statSync(target).isFile(),ref);if(target.endsWith('.md'))pending.push(path.relative(dir,target));
 }}
 assert.ok(seen.size>=4);assert.ok(fs.existsSync(path.join(root,'site-cli.cjs')));
});
test('all five Skill launchers resolve the same core and execute their offline entry from another cwd',()=>{
 for(const name of ['association-session','association-person','interface-maintenance','association-article','association-homepage']){
  const dir=path.join(root,'skills',name),entry=path.join(dir,'scripts/tool.cjs');
  const r=spawnSync(process.execPath,[entry,'where'],{cwd:require('node:os').tmpdir(),encoding:'utf8',windowsHide:true});
  assert.equal(r.status,0,r.stderr);const info=JSON.parse(r.stdout);assert.equal(info.root,root);assert.equal(info.coreVersion,require('../package.json').version);
  const cmd=name==='association-session'?['session','help']:name==='association-person'?['xhy','capability','show','person.list']:name==='association-article'?['article','help']:name==='association-homepage'?['site','help']:['discover','help'];
  const help=spawnSync(process.execPath,[entry,...cmd],{cwd:require('node:os').tmpdir(),encoding:'utf8',windowsHide:true});assert.equal(help.status,0,help.stderr);
  if(name==='association-person')assert.equal(JSON.parse(help.stdout).data.capabilityId,'person.list');
  const invalid=spawnSync(process.execPath,[entry,'unknown'],{encoding:'utf8',windowsHide:true});assert.equal(invalid.status,5);
 }
});
test('Skill relative references and version pins are available in repository and standalone',()=>{
 for(const name of ['association-session','association-person','interface-maintenance','association-article','association-homepage']){
  const dir=path.join(root,'skills',name),text=fs.readFileSync(path.join(dir,'SKILL.md'),'utf8');
  for(const [,ref] of text.matchAll(/\]\(([^)]+)\)/g))assert.ok(fs.existsSync(path.resolve(dir,ref)),ref);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'runtime.json'))).cliVersion,1);
 }
});

test('source ZIP installation without git is accepted only with complete matching source manifest',t=>{
 const crypto=require('node:crypto'),os=require('node:os'),{verifySourcePackage}=require('../scripts/skill-entry.cjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'skill-source-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const files=['package.json','package-lock.json','xhy.cjs','distribution/files.json','packaging/skill-files.json'];
 for(const f of files){fs.mkdirSync(path.dirname(path.join(dir,f)),{recursive:true});fs.writeFileSync(path.join(dir,f),f==='package.json'?JSON.stringify({version:'0.1.0'}):f==='packaging/skill-files.json'?JSON.stringify({files}):'{}');}
 const manifest={schemaVersion:1,name:'xiehuiyi-automatic',version:'0.1.0',files:files.map(f=>{const bytes=fs.readFileSync(path.join(dir,f));return {path:f,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};})};
 const file=path.join(dir,'package-manifest.json');fs.writeFileSync(file,JSON.stringify(manifest));assert.equal(verifySourcePackage(dir).mode,'source-package');
 fs.appendFileSync(path.join(dir,'xhy.cjs'),'changed');assert.throws(()=>verifySourcePackage(dir),/清单不符/);fs.writeFileSync(path.join(dir,'xhy.cjs'),'{}');
 const original=structuredClone(manifest);manifest.files.pop();fs.writeFileSync(file,JSON.stringify(manifest));assert.throws(()=>verifySourcePackage(dir),/不完整/);
 original.files[0].path='../outside';fs.writeFileSync(file,JSON.stringify(original));assert.throws(()=>verifySourcePackage(dir),/路径无效/);
});

test('renaming an exported homepage directory does not change the allowed Skill entry',t=>{
 const os=require('node:os'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'renamed-homepage-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const skill=path.join(dir,'association-homepage-0.5.24'),runtime=path.join(skill,'runtime');
 for(const sub of ['scripts','runtime/scripts','runtime/.git','runtime/distribution'])fs.mkdirSync(path.join(skill,sub),{recursive:true});
 fs.copyFileSync(path.join(root,'skills/association-homepage/scripts/tool.cjs'),path.join(skill,'scripts/tool.cjs'));
 fs.copyFileSync(path.join(root,'skills/association-homepage/runtime.json'),path.join(skill,'runtime.json'));
 fs.copyFileSync(path.join(root,'scripts/skill-entry.cjs'),path.join(runtime,'scripts/skill-entry.cjs'));
 fs.writeFileSync(path.join(runtime,'package.json'),JSON.stringify({version:'0.1.0'}));fs.writeFileSync(path.join(runtime,'distribution/files.json'),'{}');
 fs.writeFileSync(path.join(runtime,'scripts/distribution.cjs'),'module.exports={withVerification:work=>work()};');
 fs.writeFileSync(path.join(runtime,'site-cli.cjs'),'module.exports={runCli:async args=>console.log(JSON.stringify({entry:"site",args}))};');
 const result=spawnSync(process.execPath,[path.join(skill,'scripts/tool.cjs'),'site','help'],{cwd:dir,encoding:'utf8',windowsHide:true});
 assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),{entry:'site',args:['help']});
});
