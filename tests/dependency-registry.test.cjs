'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const registry=require('../scripts/dependency-registry.cjs');
const {spawnSync}=require('node:child_process');

test('saved source inventory matches the checked-out files',()=>{
  registry.verifySource();
});

test('Git checkout keeps snapshot hashes with core.autocrlf enabled, while real edits still fail',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'deps-checkout-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'source'),checkout=path.join(root,'checkout');
  fs.mkdirSync(path.join(source,'contracts'),{recursive:true});fs.mkdirSync(checkout);
  fs.copyFileSync(path.resolve(__dirname,'../.gitattributes'),path.join(source,'.gitattributes'));
  fs.copyFileSync(path.resolve(__dirname,'../contracts/dependency-domains.json'),path.join(source,'contracts/dependency-domains.json'));
  fs.writeFileSync(path.join(source,'tool.cjs'),"module.exports = '测试';\n");
  fs.writeFileSync(path.join(source,'package.json'),'{"value":1}\n');
  fs.writeFileSync(path.join(source,'notes.md'),'# Source\n\nSnapshot fixture.\n');
  for(const extension of ['mjs','js','ts','cs','mts','cts','ps1','py','yaml','yml'])fs.writeFileSync(path.join(source,'example.'+extension),'# LF fixture\n');
  fs.writeFileSync(path.join(source,'evidence.jsonl'),'{"event":1}\n');
  const snapshot=registry.inventory(source);
  fs.writeFileSync(path.join(source,registry.SNAPSHOT),JSON.stringify(snapshot,null,2)+'\n');
  const git=args=>{
    const result=spawnSync('git',['-c','safe.directory='+source,'-c','core.autocrlf=true','-c','core.eol=crlf','-c','core.safecrlf=false',...args],{cwd:source,encoding:'utf8',windowsHide:true});
    assert.equal(result.status,0,result.stderr||String(result.error));
  };
  git(['init','--quiet']);git(['add','--all']);
  git(['checkout-index','--all','--prefix='+checkout.split(path.sep).join('/')+'/']);
  assert.deepEqual(registry.verifySource(checkout),snapshot);
  assert.equal(fs.readFileSync(path.join(checkout,'evidence.jsonl'),'utf8'),'{"event":1}\n');
  assert.equal(fs.readFileSync(path.join(checkout,'tool.cjs'),'utf8'),"module.exports = '测试';\n");
  fs.appendFileSync(path.join(checkout,'tool.cjs'),'// actual source change\n');
  assert.throws(()=>registry.verifySource(checkout),{code:'DEPENDENCY_UNREGISTERED'});
});
test('all business domains and their transitive distribution consumers are registered',()=>{
  const snapshot=registry.inventory();assert.ok(snapshot.files['declare/scripts/declare.cjs']||Object.keys(snapshot.files).some(f=>f.startsWith('declare/')&&f.endsWith('.cjs')));
  for(const domain of ['legacy-cli','reusable-domain','declare','offer-import','cert-image-update','wechat-article'])assert.ok(Object.values(snapshot.files).some(f=>f.domain===domain));
  for(const file of ['wechat-article/requirements.txt','wechat-article/requirements-media.txt'])assert.equal(snapshot.files[file].domain,'wechat-article');
  const next=structuredClone(snapshot),file=Object.keys(next.files).find(f=>next.files[f].domain==='declare');next.files[file].sha256='0'.repeat(64);
  const report=registry.compare(snapshot,next);assert.ok(report.affectedConsumers.includes('declare'));assert.ok(report.affectedConsumers.includes('distribution'));assert.ok(report.affectedConsumers.includes('skills'));assert.ok(report.requiredTests.includes('npm --prefix declare test'));
  const removed=structuredClone(snapshot);delete removed.files[file];assert.ok(registry.compare(snapshot,removed).affectedConsumers.includes('declare'));
});

test('framework TypeScript belongs to its own domain and source package; generated code and legacy runtimes stay separate',()=>{
  const snapshot=registry.inventory(),source=require('../packaging/skill-files.json').files,mapping=require('../distribution/files.json');
  assert.equal(snapshot.files['framework/packages/protocol/session.ts'].domain,'framework');
  assert.equal(snapshot.files['framework/packages/windows-process/JobHost.cs'].domain,'framework');
  assert.ok(!Object.keys(snapshot.files).some(file=>file.startsWith('framework/dist/')));
  for(const [file,record]of Object.entries(snapshot.files))if(record.domain==='framework')assert.ok(source.includes(file),file);
  assert.ok(source.includes('framework/package.json'));
  assert.ok(!source.includes('framework/.node-version'));
  assert.deepEqual(Object.keys(mapping).filter(file=>file.startsWith('framework/')),['framework/README.md']);
  const after=structuredClone(snapshot);after.files['framework/packages/protocol/session.ts'].sha256='0'.repeat(64);
  const report=registry.compare(snapshot,after);assert.ok(report.affectedConsumers.includes('framework'));
  assert.ok(report.requiredTests.includes('npm --prefix framework test'));
});
test('a new unregistered source directory fails coverage instead of disappearing from impact',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'deps-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'contracts'));fs.copyFileSync(path.resolve(__dirname,'../contracts/dependency-domains.json'),path.join(root,'contracts/dependency-domains.json'));
  fs.mkdirSync(path.join(root,'new-business'));fs.writeFileSync(path.join(root,'new-business/tool.ts'),'export const value = 1');
  assert.throws(()=>registry.inventory(root),{code:'DEPENDENCY_UNREGISTERED'});
});
test('missing historical global snapshot is conservative and does not invent earlier registration',()=>{
  const current=registry.inventory(),report=registry.compare(null,current);assert.equal(report.affectedConsumers.length,current.registration.domains.length);assert.equal(report.baselineCoverage,'legacy-snapshot-missing-conservative-all');
});

test('business and distribution changes include root CLI consumers through reciprocal domain dependencies',()=>{
  const before=registry.inventory();
  for(const file of ['packages/domain/article/run.cjs','packages/core/runs/version-index.cjs','scripts/distribution.cjs']){
    const after=structuredClone(before);after.files[file].sha256='0'.repeat(64);
    const report=registry.compare(before,after);
    for(const domain of ['legacy-cli','core','reusable-domain','distribution','skills','verification'])assert.ok(report.affectedConsumers.includes(domain),file+': '+domain);
    assert.ok(report.affectedWorkflows.includes('reusable-domain:article.migrate'));
  }
});

test('reciprocal domain dependencies are accepted but dangling dependencies fail',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'deps-cycle-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'contracts'));
  const file=path.join(root,'contracts/dependency-domains.json'),registration=structuredClone(require('../contracts/dependency-domains.json'));
  fs.writeFileSync(file,JSON.stringify(registration));assert.doesNotThrow(()=>registry.inventory(root));
  registration.domains[0].dependsOn.push('missing-domain');fs.writeFileSync(file,JSON.stringify(registration));
  assert.throws(()=>registry.inventory(root),{code:'DEPENDENCY_UNREGISTERED'});
});
