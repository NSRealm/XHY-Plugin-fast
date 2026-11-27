'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const runtime = require('../scripts/retained-runtime.cjs');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'retained-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'runtime');fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({engines:{node:'>=22.13'},dependencies:{synthetic:'1.0.0'}}));
  fs.writeFileSync(path.join(dir,'package-lock.json'),JSON.stringify({lockfileVersion:3,packages:{'':{dependencies:{synthetic:'1.0.0'}},'node_modules/synthetic':{version:'1.0.0'}}}));
  fs.mkdirSync(path.join(dir,'node_modules/synthetic'),{recursive:true});
  fs.writeFileSync(path.join(dir,'node_modules/synthetic/package.json'),'{"version":"1.0.0"}');
  fs.writeFileSync(path.join(dir,'main.cjs'),'module.exports=1;');
  return {root,dir};
}
test('manual exact-digest registration verifies files and dependencies; missing versions never use latest',t=>{
  const {root,dir}=fixture(t), result=runtime.seal(dir), index=path.join(root,'index');
  runtime.register(dir,result.contentHash,index);
  assert.equal(runtime.resolve(index,result.contentHash).directory,fs.realpathSync(dir));
  assert.throws(()=>runtime.resolve(index,'0'.repeat(64)),{code:'VERSION_MISMATCH'});
  assert.throws(()=>runtime.resolve(index,'latest'),{code:'VERSION_MISMATCH'});
  assert.throws(()=>runtime.register(dir,result.contentHash,index),{code:'EEXIST'});
  assert.throws(()=>runtime.seal(dir),{code:'EEXIST'});
});
test('modified source, extra files, missing dependency and manifest tampering reject before execution',t=>{
  for(const mode of ['source','extra','missing','manifest']){
    const {dir}=fixture(t), {contentHash}=runtime.seal(dir);
    if(mode==='source')fs.appendFileSync(path.join(dir,'main.cjs'),'//changed');
    if(mode==='extra')fs.writeFileSync(path.join(dir,'unexpected.json'),'{}');
    if(mode==='missing')fs.unlinkSync(path.join(dir,'node_modules/synthetic/package.json'));
    if(mode==='manifest'){
      const f=path.join(dir,'runtime.manifest.json'),m=JSON.parse(fs.readFileSync(f));m.nodeMajor='0';fs.writeFileSync(f,JSON.stringify(m));
    }
    assert.throws(()=>runtime.verify(dir,contentHash),{code:'VERSION_MISMATCH'});
  }
});
test('dependency version drift cannot be sealed as a complete runtime',t=>{
  const {dir}=fixture(t);fs.writeFileSync(path.join(dir,'node_modules/synthetic/package.json'),'{"version":"1.0.1"}');
  assert.throws(()=>runtime.seal(dir),{code:'VERSION_MISMATCH'});
  assert.equal(fs.existsSync(path.join(dir,'runtime.manifest.json')),false);
});
