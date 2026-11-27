'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const impact = require('../scripts/analyze-impact.cjs');
const {loadRegistry} = require('../packages/core/registry.cjs');
const {hash} = require('../packages/core/values.cjs');
const runner = require('../packages/domain/album/run.cjs');
const {backend} = require('./helpers/album-backend.cjs');
function snapshot() {
  const r = loadRegistry();
  return {contentHash:'a'.repeat(64), files:{'contracts/catalog.json':'old'}, nodeMajor:process.versions.node.split('.')[0],
    contractHashes:r.contractHashes, contracts:r.contracts, capabilities:r.capabilities,
    catalog:r.catalog, implementationHashes:runner.binding(r).implementationHashes};
}
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'impact-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true})); return dir;
}
test('schema hash mutation and removal block release, rather than trusting an unchanged endpoint', () => {
  const base=snapshot(), next=structuredClone(base);
  next.contractHashes['admin.person.list.v1']='changed-schema';
  delete next.contractHashes['admin.album.detail.v1'];
  const report=impact.compare(base,next);
  assert.equal(report.releaseDecision,'blocked');
  assert.deepEqual(report.changedContracts.map(c=>c.change).sort(),['modified-in-place','removed']);
  assert.deepEqual(report.affectedCapabilities,['album.create','album.detail','person.list']);
});
test('new candidate revision retains old contract and is not silently activated', () => {
  const base=snapshot(), next=structuredClone(base), id='admin.album.detail.v2';
  next.contentHash='b'.repeat(64); next.files['contracts/catalog.json']='new';
  next.contractHashes[id]='new-schema'; next.catalog.bindings[id]={adapterId:'album-create-v1',adapterVersion:'0.3.0'};
  next.capabilities['album.create'].contractIds=next.capabilities['album.create'].contractIds.map(c=>c==='admin.album.detail.v1'?id:c);
  next.capabilities['album.create'].lifecycle='candidate';
  const report=impact.compare(base,next);
  assert.deepEqual(report.changedContracts,[{contractId:id,change:'added'}]);
  assert.equal(report.releaseDecision,'blocked');
  assert.equal(report.blockers.some(b=>b.code==='IMMUTABLE_CONTRACT_CHANGED'),false);
  assert.equal(report.automaticPromotion,false);
  assert.deepEqual(report.affectedWorkflows,['album.create']);
  assert.ok(report.requiredTests.includes('tests/album-run.test.cjs'));
});
test('reverse dependency traversal includes transitive and removed edges', () => {
  const base=snapshot();
  base.capabilities.dependent={capabilityId:'dependent',dependencies:['person.list'],contractIds:[],testRefs:['dependent.test.cjs'],mode:'write',lifecycle:'ready'};
  base.capabilities.indirect={capabilityId:'indirect',dependencies:['dependent'],contractIds:[],testRefs:[],mode:'read',lifecycle:'ready'};
  const next=structuredClone(base); next.capabilities.dependent.dependencies=[];
  next.catalog.bindings['admin.person.list.v1'].adapterVersion='0.2.0';
  const report=impact.compare(base,next);
  assert.deepEqual(report.affectedCapabilities,['dependent','indirect','person.list']);
  assert.ok(report.requiredTests.includes('dependent.test.cjs'));
});
test('shared source and dependency changes conservatively affect all registered consumers', () => {
  for(const file of ['packages/core/registry.cjs','node_modules/ajv/package.json','package-lock.json']) {
    const base=snapshot(), next=structuredClone(base); next.files[file]='changed';
    const report=impact.compare(base,next);
    assert.deepEqual(report.affectedCapabilities,Object.keys(base.capabilities).sort());
    assert.equal(report.changedAdapters.length,Object.keys(base.catalog.bindings).length);
    assert.equal(report.releaseDecision,'review-required');
    assert.ok(report.untrackedConsumers.includes('shy-api-generic-request'));
  }
});
test('assessment changes affect consumers without rewriting contract hashes; evidence alone is not a protocol change', () => {
  const base=snapshot(), next=structuredClone(base);
  next.catalog.assessments.push({assessmentId:'fixture'});
  assert.deepEqual(impact.compare(base,next).affectedCapabilities,Object.keys(base.capabilities).sort());
  assert.deepEqual(impact.compare(base,next).changedContracts,[]);
  const evidence=structuredClone(base); evidence.catalog.evidence.push({evidenceId:'fixture'}); evidence.files['contracts/catalog.json']='new';
  assert.deepEqual(impact.compare(base,evidence).affectedCapabilities,[]);
  assert.equal(impact.compare(base,evidence).releaseDecision,'review-required');
});
test('unknown runs remain on the original version and analysis never sends or changes their journal', async t => {
  const dir=temp(t), runDir=path.join(dir,'run'), server=backend();
  const session={shId:'701',branchId:'0',adminId:'9',token:'synthetic',zToken:'synthetic',version:'test'};
  const deps={load:()=>session,fetcher:server.fetcher,resourceRoot:path.join(dir,'locks')};
  await runner.preview({target:{shId:'701'},args:{title:'synthetic impact',publishTime:'2026-10-21',images:['https://example.test/a.jpg']}},runDir,deps);
  server.state.failPhoto=true;
  await assert.rejects(runner.operate(runDir,'apply',deps));
  const base=snapshot(), next=structuredClone(base);next.contentHash='b'.repeat(64);
  next.catalog.bindings['admin.album.detail.v1'].adapterVersion='0.3.0';
  const journal=fs.readFileSync(path.join(runDir,'events.jsonl'));
  const reads=server.state.reads.length, writes=server.state.writes.length;
  const result=impact.inspectRun(runDir,base,next);
  assert.equal(result.baseBindingMatches,true); assert.equal(result.candidateBindingMatches,false);
  assert.equal(result.decision,'reconcile-with-original-version'); assert.equal(result.executionAuthorized,false);
  assert.ok(result.differences.includes('adapter:admin.album.detail.v1'));
  assert.equal(server.state.reads.length,reads);assert.equal(server.state.writes.length,writes);
  assert.deepEqual(fs.readFileSync(path.join(runDir,'events.jsonl')),journal);
  assert.equal(JSON.stringify(result).includes('synthetic impact'),false);
  // The original implementation still refuses to replay the ambiguous photo write.
  assert.equal((await runner.operate(runDir,'resume',deps)).status,'unknown');
  assert.equal(server.state.writes.length,1);
});
test('bad journals and foreign distribution pins are never reported as compatible', async t => {
  const root=temp(t), base=snapshot();
  assert.equal(impact.inspectRun(root,base,base).decision,'manual-review');
  const server=backend(), dir=path.join(root,'run');
  await runner.preview({target:{shId:'701'},args:{title:'fixture',publishTime:'2026-10-21',images:['https://example.test/a.jpg']}},dir,
    {load:()=>({shId:'701',branchId:'0',adminId:'9'}),fetcher:server.fetcher});
  const plan=JSON.parse(fs.readFileSync(path.join(dir,'plan.json')));
  fs.writeFileSync(path.join(dir,'distribution.ref.json'),JSON.stringify({schemaVersion:1,runId:plan.runId,planHash:plan.planHash,contentHash:'b'.repeat(64)}));
  const result=impact.inspectRun(dir,base,base);
  assert.equal(result.baseBindingMatches,false);assert.ok(result.differences.includes('distribution-pin'));
  fs.appendFileSync(path.join(dir,'events.jsonl'),'broken');
  assert.equal(impact.inspectRun(dir,base,base).errorCode,'RUN_CORRUPT');
});
test('CLI fails closed for bad digests, existing reports and output inside an inspected directory', t => {
  const dir=temp(t), out=path.join(dir,'report.json');
  fs.writeFileSync(out,'keep');
  assert.throws(()=>impact.main(['--base',dir,'--base-digest','a'.repeat(64),'--candidate',dir,'--candidate-digest','b'.repeat(64),'--out',out]),/不能覆盖/);
  assert.equal(fs.readFileSync(out,'utf8'),'keep');
  assert.throws(()=>impact.main(['--base',dir,'--base-digest','a'.repeat(64),'--candidate',dir,'--candidate-digest','b'.repeat(64),'--out',path.join(dir,'new.json')]),/目录外/);
  assert.throws(()=>impact.inspect(dir,'latest'),{code:'VERSION_MISMATCH'});
});
