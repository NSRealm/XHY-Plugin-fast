const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { audit, stats, checkMatrix, ids } = require('../scripts/framework-acceptance.cjs');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const log = name => `✔ ${name} (1.2ms)\nℹ tests 1\nℹ suites 0\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\n`;
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-acceptance-unit-'));
  t.after(() => { assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir())); assert.ok(path.basename(root).startsWith('xhy-acceptance-unit-')); fs.rmSync(root, { recursive: true, force: true }); });
  const write = (name, value) => { const full = path.join(root, name), bytes = typeof value === 'string' ? value : JSON.stringify(value); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, bytes); return sha(bytes); };
  const files = { 'package.json': write('framework/package.json', { version: '0.10.0' }) };
  write('evidence/package/bundle/package.json', { version: '0.10.0' }); const contentHash = sha(JSON.stringify(files));
  write('evidence/package/bundle/bundle.manifest.json', { schemaVersion: 1, contentHash, files });
  const archiveSha256 = write('evidence/package/package.tgz', 'unit test archive marker; not a runtime artifact');
  const tests = ['framework source', 'standalone package'].map((name, i) => ({ name, log: `evidence/base-${i}.log`, sha256: write(`evidence/base-${i}.log`, log('baseline case')), tests: 1, pass: 1, fail: 0, skipped: 0, todo: 0, cancelled: 0 }));
  const evidence = { status: 'verified', frameworkVersion: '0.10.0', frameworkPackageMatchesSource: true, productionRequests: 0,
    standalonePackage: { status: 'verified', archive: 'evidence/package/package.tgz', archiveSha256, contentHash, files: 1 }, tests };
  const baselineSha256 = write('evidence/summary.json', evidence);
  const scriptFiles = Object.fromEntries(['scripts/framework-acceptance.cjs', 'scripts/check-framework-cross-stage.cjs', 'tests/framework-cross-stage.test.mjs'].map(name => [name, write(name, 'synthetic unit fixture')]));
  const supplement = { schemaVersion: 1, frameworkVersion: '0.10.0', frameworkContentHash: contentHash, baselineSha256, productionRequests: 0, scriptFiles,
    runs: ['source', 'package'].map(name => ({ name, log: `evidence/${name}.log`, sha256: write(`evidence/${name}.log`, log('supplement case')), exitCode: 0, error: null })) };
  write('evidence/supplement.json', supplement);
  const matrix = { schemaVersion: 1, frameworkVersion: '0.10.0', scope: 'unit fixtures only', criteria: ids.map(id => ({ id, requirement: 'reviewed requirement', coveredScope: 'synthetic unit evidence',
    coverage: id === 'I20' ? 'partial' : 'covered', gaps: id === 'I20' ? ['whole-system fault not tested'] : [], tests: [{ suite: id === 'I19' ? 'supplement' : 'baseline', name: id === 'I19' ? 'supplement case' : 'baseline case' }] })) };
  write('matrix.json', matrix);
  return { root, write, evidence, supplement, matrix, check: (extra = {}) => audit({ root, matrix: 'matrix.json', evidence: 'evidence/summary.json', supplement: 'evidence/supplement.json', ...extra }) };
}
test('acceptance binds named cases in two verified runtimes without hiding partial criteria', t => {
  const f = fixture(t), result = f.check(); assert.equal(result.status, 'evidence-verified'); assert.equal(result.fullGatePassed, false);
  assert.deepEqual(result.counts, { covered: 32, partial: 1, unverified: 0 }); assert.deepEqual(result.remaining, [{ id: 'I20', gaps: ['whole-system fault not tested'] }]);
  assert.equal(result.criteria.find(c => c.id === 'I19').tests[0].verifiedIn.length, 2);
});
test('acceptance rejects a missing criterion, duplicate criterion and hidden partial gap', t => {
  const f = fixture(t);
  for (const change of [m => m.criteria.pop(), m => { m.criteria[1].id = m.criteria[0].id; }, m => { m.criteria.at(-1).coverage = 'partial'; }, m => { m.criteria.find(c => c.id === 'I20').coverage = 'covered'; }]) {
    const matrix = structuredClone(f.matrix); change(matrix); assert.throws(() => checkMatrix(matrix));
  }
});
test('acceptance refuses stale or altered log bytes even when their footer claims success', t => {
  const f = fixture(t); f.write('evidence/base-0.log', log('a substituted case')); assert.throws(f.check, /digest mismatch/);
});
test('acceptance requires the exact named case rather than a successful total or substring', t => {
  const f = fixture(t); f.matrix.criteria[0].tests[0].name = 'baseline'; f.write('matrix.json', f.matrix); assert.throws(f.check, /Missing or ambiguous/);
});
test('acceptance rejects failed, skipped, cancelled, duplicate-summary and count-only transcripts', () => {
  for (const value of [log('one').replace('pass 1', 'pass 0').replace('fail 0', 'fail 1'), log('one').replace('skipped 0', 'skipped 1'),
    log('one').replace('cancelled 0', 'cancelled 1'), log('one') + 'ℹ tests 1\n', log('one').replace('✔ one (1.2ms)\n', '')]) assert.throws(() => stats(value));
  assert.equal(stats(log('one').replace('✔ one (1.2ms)', 'ok 1 - one')).passed[0], 'one');
});
test('acceptance detects source, published-file and archive drift', t => {
  for (const name of ['framework/package.json', 'evidence/package/bundle/package.json', 'evidence/package/package.tgz']) {
    const f = fixture(t); f.write(name, 'changed'); assert.throws(f.check, /changed|mismatch|differs/);
  }
});
test('acceptance rejects a supplement from another baseline or modified harness', t => {
  const f = fixture(t); f.supplement.baselineSha256 = '0'.repeat(64); f.write('evidence/supplement.json', f.supplement); assert.throws(f.check, /not bound/);
  const other = fixture(t); other.write('tests/framework-cross-stage.test.mjs', 'different'); assert.throws(other.check, /script changed/);
});
test('acceptance cannot reuse one log as both source and package execution evidence', t => {
  const f = fixture(t); f.supplement.runs[1].log = f.supplement.runs[0].log; f.write('evidence/supplement.json', f.supplement); assert.throws(f.check, /separate source\/package/);
});
test('acceptance rejects path escape and missing supplemental script provenance', t => {
  const f = fixture(t); f.evidence.standalonePackage.archive = '../outside'; f.write('evidence/summary.json', f.evidence); assert.throws(f.check, /escapes root/);
  const other = fixture(t); delete other.supplement.scriptFiles['scripts/framework-acceptance.cjs']; other.write('evidence/supplement.json', other.supplement); assert.throws(other.check, /provenance/);
});
test('acceptance reads cannot rewrite their source evidence or framework files', t => {
  const f = fixture(t), before = fs.readFileSync(path.join(f.root, 'evidence/summary.json')), source = fs.readFileSync(path.join(f.root, 'framework/package.json'));
  f.check(); assert.deepEqual(fs.readFileSync(path.join(f.root, 'evidence/summary.json')), before); assert.deepEqual(fs.readFileSync(path.join(f.root, 'framework/package.json')), source);
});

function volumeFixture(t) {
  const f = fixture(t), restored = {readOnly:false,offline:false}, cases = ['whole-volume-readonly','whole-volume-offline-after-commit'];
  const recovered = () => [0,1].map(() => ({status:'needsReview',cleanupStatus:'unknown',output:null,recovery:{sentRequests:0},effects:[{outcome:'accepted',verification:'passed'}]}));
  const report = {schemaVersion:1,status:'verified',frameworkVersion:'0.10.0',baselineSha256:f.supplement.baselineSha256,frameworkContentHash:f.supplement.frameworkContentHash,
    productionRequests:0,scope:'disposable-VHDX-whole-volume-faults-only',hostPowerLossTested:false,lab:'synthetic-unit-volume',
    cleanup:{detached:{attached:false,root:'synthetic-unit-volume'},restored},
    scriptFiles:Object.fromEntries(['scripts/check-framework-volume.cjs','scripts/framework-volume-lab.ps1','tests/framework-volume-scenarios.mjs'].map(p=>[p,f.write(p,'unit-only-native-helper-stub')])),runs:[]};
  for (const name of ['source','package']) {
    const control='evidence/volume-'+name, result={status:'verified',frameworkVersion:'0.10.0',productionRequests:0,hostPowerLossTested:false,reports:cases};
    const readonly={scenario:cases[0],injected:{readOnly:true},probes:['EPERM','EPERM','EPERM'],restored,unaffected:{status:'completed'},recovered:recovered()};
    const offline={scenario:cases[1],injected:{offline:true},restored,unaffected:{status:'completed'},recovered:recovered(),requests:1,resendRequests:0,pendingActive:true,authorityReceipts:[{unitOnly:true}],unavailableErrors:['ENOENT','ENOENT']};
    const evidenceFiles=Object.fromEntries(Object.entries({readonly,offline,cleanup:{errors:[],restored}}).map(([p,v])=>[control+'/'+p+'.json',f.write(control+'/'+p+'.json',v)]));
    report.runs.push({name,exitCode:0,control,log:control+'.log',sha256:f.write(control+'.log','unit scenario finished'),result,resultSha256:f.write(control+'/result.json',result),evidenceFiles});
  }
  const row=f.matrix.criteria.find(c=>c.id==='I20');row.tests.push(...cases.map(name=>({suite:'volume',name})));f.write('matrix.json',f.matrix);
  const save=()=>f.write('evidence/volume.json',report);save();
  return {...f,report,save,checkVolume:()=>f.check({volume:'evidence/volume.json'})};
}
test('volume acceptance requires both named runtime proofs and keeps the host-fault gap', t => {
  const f=volumeFixture(t);assert.throws(f.check,/requires --volume/);const result=f.checkVolume();
  assert.equal(result.fullGatePassed,false);assert.equal(result.volume.runs.length,2);assert.equal(result.criteria.find(c=>c.id==='I20').tests.at(-1).verifiedIn.length,2);
});
test('volume acceptance rejects altered probes, shared logs, stale helpers and missing cleanup', t => {
  const a=volumeFixture(t);a.write('evidence/volume-source/readonly.json',{});assert.throws(a.checkVolume,/digest mismatch/);
  const b=volumeFixture(t);b.report.runs[1].log=b.report.runs[0].log;b.save();assert.throws(b.checkVolume,/separate evidence/);
  const c=volumeFixture(t);c.write('scripts/framework-volume-lab.ps1','changed');assert.throws(c.checkVolume,/script changed/);
  const d=volumeFixture(t);d.report.cleanup.detached.attached=true;d.save();assert.throws(d.checkVolume,/cleanup/);
});
test('volume acceptance refuses a resealed resend claim or a power-loss claim', t => {
  const f=volumeFixture(t), run=f.report.runs[0], p=run.control+'/offline.json';
  const proof=JSON.parse(fs.readFileSync(path.join(f.root,p)));proof.resendRequests=1;run.evidenceFiles[p]=f.write(p,proof);f.save();assert.throws(f.checkVolume,/no-resend/);
  const g=volumeFixture(t);g.report.hostPowerLossTested=true;g.save();assert.throws(g.checkVolume,/host power-loss/);
});

function hostFixture(t, bindings = {}) {
  const f = fixture(t); f.write('evidence/baseline.json', f.evidence);
  const h = require('./helpers/host-audit-fixture.cjs').fixture(t, { root: f.root,
    baselineSha256: f.supplement.baselineSha256, frameworkContentHash: f.supplement.frameworkContentHash, ...bindings });
  const row = f.matrix.criteria.find(c => c.id === 'I20'); row.gaps = ['other hardware durability boundaries remain untested'];
  row.tests.push(...['host-power-loss-completed-control', 'host-power-loss-committed-artifact', 'host-power-loss-after-send'].map(name => ({ suite: 'host', name })));
  f.write('matrix.json', f.matrix);
  return { ...f, host: h, checkHost: (extra = {}) => f.check({ evidence: 'evidence/baseline.json', host: 'evidence/summary.json', ...extra }) };
}
test('formal matrix requires host evidence and binds both runtime selectors without closing remaining gaps', t => {
  const f = hostFixture(t); assert.throws(() => f.checkHost({ host: undefined }), /requires --host/);
  const result = f.checkHost(); assert.equal(result.host.tasks, 6); assert.equal(result.host.newReconcileCalls, 0);
  assert.equal(result.fullGatePassed, false); assert.deepEqual(result.counts, { covered: 32, partial: 1, unverified: 0 });
  const citations = result.criteria.find(c => c.id === 'I20').tests.filter(c => c.suite === 'host'); assert.equal(citations.length, 3);
  assert.deepEqual(citations[0].verifiedIn.map(v => v.selector), ['runs.source', 'runs.package']);
  assert.equal(citations[0].verifiedIn[0].recoveryPasses.length, 2);
  assert.deepEqual(result.remaining[0].gaps, ['other hardware durability boundaries remain untested']);
});
test('formal matrix rejects host evidence bound to another framework release', t => {
  for (const bindings of [{ baselineSha256: '0'.repeat(64) }, { frameworkContentHash: '0'.repeat(64) }]) {
    const f = hostFixture(t, bindings); assert.throws(f.checkHost, /not bound/);
  }
});
test('formal matrix uses exact named host cases and retains raw receipt checks', t => {
  const f = hostFixture(t); f.matrix.criteria.find(c => c.id === 'I20').tests.at(-1).name = 'host-power-loss';
  f.write('matrix.json', f.matrix); assert.throws(f.checkHost, /Missing or ambiguous/);
  const g = hostFixture(t); g.host.write('evidence/lab/package/authority/calls/receipt.json', {}); assert.throws(g.checkHost, /receipt changed/);
});
test('formal matrix refuses a promoted source report and duplicate recovery evidence', t => {
  const f = hostFixture(t); f.host.summary.formalI20Complete = true; f.host.save(); assert.throws(f.checkHost);
  const g = hostFixture(t); g.host.summary.recovery[1] = g.host.summary.recovery[0]; g.host.save(); assert.throws(g.checkHost, /distinct/);
});
test('original-clause acceptance completes only with all named evidence and no in-scope gap', t => {
  const f = hostFixture(t), row = f.matrix.criteria.find(c => c.id === 'I20');
  row.coverage = 'covered'; row.gaps = []; f.write('matrix.json', f.matrix);
  const result = f.checkHost(); assert.equal(result.fullGatePassed, true);
  assert.deepEqual(result.counts, { covered: 33, partial: 0, unverified: 0 }); assert.deepEqual(result.remaining, []);
  assert.throws(() => f.checkHost({ host: undefined }), /requires --host/);
  f.host.write('evidence/lab/source/authority/calls/receipt.json', { changed: true }); assert.throws(f.checkHost, /receipt changed/);
});
