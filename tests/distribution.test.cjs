'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const release=require('../scripts/distribution.cjs');
const fixture=require('./helpers/distribution-fixture.cjs');
test('installer never resolves latest, a missing version or an invalid digest',()=>{
 assert.throws(()=>release.resolve('latest'),{code:'VERSION_MISMATCH'});
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dist-missing-'));
 try{assert.throws(()=>release.resolve('0'.repeat(64),root),{code:'VERSION_MISMATCH'});}finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('build refuses an existing destination and cannot silently replace a release',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dist-existing-'));fs.writeFileSync(path.join(root,'keep'),'existing');
 try{assert.throws(()=>release.build(root),{code:'EEXIST'});assert.equal(fs.readFileSync(path.join(root,'keep'),'utf8'),'existing');}finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('homepage Skill exports its own runtime with exact source manifest',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dist-homepage-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const source=path.join(root,'source');fs.mkdirSync(path.join(source,'skills/association-homepage'),{recursive:true});
 fs.writeFileSync(path.join(source,'package.json'),JSON.stringify({version:'0.1.0',dependencies:{}}));fs.writeFileSync(path.join(source,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{'':{dependencies:{}}}}));
 fs.writeFileSync(path.join(source,'skills/association-homepage/SKILL.md'),'Synthetic homepage fixture');const digest=fixture.seal(source),out=path.join(root,'association-homepage');
 assert.equal(release.skillPack(source,digest,'association-homepage',out).selfContained,true);assert.equal(release.verify(path.join(out,'runtime'),digest).contentHash,digest);
});

test('path containment handles different Windows volumes, UNC shares and dot-prefixed children',()=>{
 const paths=path.win32;
 for(const [parent,child,inside]of [
  ['D:/release','C:/versions',false],
  ['D:/release','D:/release',true],
  ['D:/release/','d:/RELEASE/skills',true],
  ['D:/release','D:/release/..cache',true],
  ['D:/release','D:/release-archive',false],
  ['D:/release','D:/versions',false],
  ['D:/release','D:/',false],
  ['//host/share/release','//other/share/skills',false],
  ['//host/share/release','//host/share/release/skills',true]
 ])assert.equal(release.containsPath(parent,child,paths),inside,parent+' -> '+child);
});

function minimalRelease(directory){
 fs.mkdirSync(path.join(directory,'skills/association-person'),{recursive:true});
 fs.writeFileSync(path.join(directory,'package.json'),JSON.stringify({version:'0.1.0',dependencies:{}}));
 fs.writeFileSync(path.join(directory,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{'':{dependencies:{}}}}));
 fs.writeFileSync(path.join(directory,'skills/association-person/SKILL.md'),'---\nname: association-person\ndescription: Offline fixture.\n---\n');
 return fixture.seal(directory);
}

test('Skill export refuses an existing output and preserves its files',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'skill-existing-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const source=path.join(root,'source'),digest=minimalRelease(source),out=path.join(root,'export');
 fs.mkdirSync(out);fs.writeFileSync(path.join(out,'keep.txt'),'keep');
 assert.throws(()=>release.skillPack(source,digest,'association-person',out),{code:'EEXIST'});
 assert.deepEqual(fs.readdirSync(out),['keep.txt']);assert.equal(fs.readFileSync(path.join(out,'keep.txt'),'utf8'),'keep');
});

test('install and Skill export preserve verification and reject equal or nested destinations',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dist-paths-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const source=path.join(root,'xhy-tools'),digest=minimalRelease(source);
 for(const store of [root,source,path.join(source,'..cache')])assert.throws(()=>release.install(source,digest,store),{code:'VERSION_MISMATCH'});
 for(const out of [source,path.join(source,'nested'),path.join(source,'..cache')])assert.throws(()=>release.skillPack(source,digest,'association-person',out),{code:'VERSION_MISMATCH'});
 const store=path.join(root,'versions'),installed=release.install(source,digest,store);
 assert.equal(release.verify(installed.directory,digest).contentHash,digest);
 assert.equal(release.install(source,digest,store).alreadyInstalled,true);
 const out=path.join(root,'association-person');release.skillPack(source,digest,'association-person',out);
 assert.equal(release.verify(path.join(out,'runtime'),digest).contentHash,digest);
 assert.deepEqual(fs.readFileSync(path.join(out,'SKILL.md')),fs.readFileSync(path.join(source,'skills/association-person/SKILL.md')));
 // Sealed packages still use exact bytes, including line endings.
 const file=path.join(installed.directory,'skills/association-person/SKILL.md');
 fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace(/\n/g,'\r\n'));
 assert.throws(()=>release.verify(installed.directory,digest),{code:'VERSION_MISMATCH'});
});

const workspace=path.resolve(__dirname,'..');
test('Windows cross-volume install and Skill export copy a verified bundle',{
 skip:process.platform!=='win32'||path.parse(workspace).root.toLowerCase()===path.parse(os.tmpdir()).root.toLowerCase()
},t=>{
 const outputs=path.join(workspace,'outputs');fs.mkdirSync(outputs,{recursive:true});
 const source=fs.mkdtempSync(path.join(outputs,'dist-cross-volume-'));
 const target=fs.mkdtempSync(path.join(os.tmpdir(),'dist-cross-volume-'));
 t.after(()=>{fs.rmSync(source,{recursive:true,force:true});fs.rmSync(target,{recursive:true,force:true});});
 const digest=minimalRelease(source),store=path.join(target,'versions');
 const installed=release.install(source,digest,store);
 assert.equal(release.resolve(digest,store).contentHash,digest);
 assert.equal(release.verify(installed.directory,digest).contentHash,digest);
 const out=path.join(target,'association-person');release.skillPack(source,digest,'association-person',out);
 assert.equal(release.verify(path.join(out,'runtime'),digest).contentHash,digest);
 assert.ok(fs.existsSync(path.join(out,'SKILL.md')));
});
