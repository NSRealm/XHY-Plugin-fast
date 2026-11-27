#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const release=require('./distribution.cjs');
function verifyInstallation(bundle,expected,store){
  const first=release.install(bundle,expected,store),root=first.directory;
  assert.equal(release.install(bundle,expected,store).alreadyInstalled,true);
  const env={...process.env,NODE_PATH:'',NODE_OPTIONS:''};
  const cli=spawnSync(process.execPath,[path.join(root,'xhy.cjs'),'catalog','validate'],{cwd:os.tmpdir(),env,encoding:'utf8',windowsHide:true});
  assert.equal(cli.status,0,cli.stderr);assert.equal(JSON.parse(cli.stdout).data.contracts,5);
  const tests=spawnSync(process.execPath,['--test','tests/skills.test.cjs','tests/cli-public.test.cjs'],{cwd:root,env,encoding:'utf8',windowsHide:true,maxBuffer:4*1024*1024});
  assert.equal(tests.status,0,tests.stdout+tests.stderr);
  const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'dist-integrity-'));
  try{
    const damaged=path.join(temporary,'damaged');fs.cpSync(root,damaged,{recursive:true});
    const source=path.join(damaged,'xhy.cjs'),bytes=fs.readFileSync(source);fs.appendFileSync(source,'\n// altered\n');
    assert.throws(()=>release.verify(damaged,expected),{code:'VERSION_MISMATCH'});
    const bad=spawnSync(process.execPath,[path.join(damaged,'skills/association-person/scripts/tool.cjs'),'where'],{env,encoding:'utf8',windowsHide:true});assert.equal(bad.status,5);
    fs.writeFileSync(source,bytes);
    fs.writeFileSync(path.join(damaged,'runtime.manifest.json'),'{}');assert.throws(()=>release.verify(damaged,expected),{code:'VERSION_MISMATCH'});
    fs.unlinkSync(path.join(damaged,'runtime.manifest.json'));fs.unlinkSync(path.join(damaged,'node_modules/lossless-json/package.json'));
    assert.throws(()=>release.install(damaged,expected,store),{code:'VERSION_MISMATCH'});
    assert.throws(()=>release.resolve('0'.repeat(64),store),{code:'VERSION_MISMATCH'});
  }finally{fs.rmSync(temporary,{recursive:true,force:true});}
  release.verify(root,expected);
  return {status:'passed',mode:'offline',directory:root,contentHash:expected,checks:['fresh-install','idempotent-install','own-dependencies','three-skill-entrypoints','task-version-pin','tamper-rejection','missing-dependency-rejection','missing-version-no-fallback'],testOutput:tests.stdout};
}
if(require.main===module){try{console.log(JSON.stringify(verifyInstallation(...process.argv.slice(2)),null,2));}catch(e){console.error(e);process.exitCode=1;}}
module.exports={verifyInstallation};
