'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {spawnSync} = require('node:child_process');
const runner = require('../packages/domain/album/run.cjs');
const {openRun} = require('../packages/core/runs/storage.cjs');
const {resource, acquire} = require('../packages/core/runs/locks.cjs');
const {main} = require('../xhy.cjs');
const {backend} = require('./helpers/album-backend.cjs');
const session = {shId: '225', branchId: '0', adminId: '123', token: 'synthetic', zToken: 'synthetic-z', version: 'test'};
const input = {target: {shId: '225'}, identity: {branchId: '0', adminId: '123'},
  args: {title: 'synthetic-test', publishTime: '2026-10-21', images: ['https://example.test/a.jpg', 'https://example.test/a.jpg']}};
async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'album-run-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const server = backend(), dir = path.join(root, 'run');
  const deps = {load: () => session, fetcher: server.fetcher, resourceRoot: path.join(root, 'locks')};
  await runner.preview(input, dir, deps);
  return {root, dir, server, deps};
}
test('preview sends zero writes; apply creates ordered duplicates once and resume never repeats', async t => {
  const {dir, server, deps} = await setup(t);
  assert.equal(server.state.writes.length, 0);
  assert.equal(runner.status(dir).status, 'preview');
  const result = await runner.operate(dir, 'apply', deps);
  assert.equal(result.status, 'completed'); assert.equal(server.state.writes.length, 3);
  assert.match(result.albums[0].albumId, /^922337/);
  assert.equal((await runner.operate(dir, 'resume', deps)).status, 'completed');
  assert.equal((await runner.operate(dir, 'verify', deps)).status, 'completed');
  assert.equal(server.state.writes.length, 3);
  fs.writeFileSync(path.join(dir, 'state.json'), '{"broken":true}');
  assert.equal(runner.status(dir).status, 'completed'); // Cache is never the recovery authority.
});
test('interrupted after known first photo resumes only unsent steps', async t => {
  const {dir, server, deps} = await setup(t);
  await assert.rejects(runner.operate(dir, 'apply', {...deps, afterStep: () => {throw Error('synthetic interruption');}}));
  assert.equal(server.state.writes.length, 1);
  assert.equal(runner.status(dir).steps[0].status, 'accepted');
  assert.equal((await runner.operate(dir, 'resume', deps)).status, 'completed');
  assert.equal(server.state.writes.length, 3);
});
test('lost photo response stays unknown and blocks another run across identity selectors', async t => {
  const {root, dir, server, deps} = await setup(t);
  server.state.failPhoto = true;
  await assert.rejects(runner.operate(dir, 'apply', deps), {code: 'NETWORK_UNKNOWN'});
  assert.equal((await runner.operate(dir, 'reconcile', deps)).status, 'unknown');
  const other = path.join(root, 'other');
  const otherDeps = {...deps, load: () => ({...session, adminId: '456'})};
  await runner.preview({...input, identity: {branchId: '0', adminId: '456'}, args: {...input.args, title: 'other'}}, other, otherDeps);
  await assert.rejects(runner.operate(other, 'apply', otherDeps), {code: 'RESOURCE_UNRESOLVED'});
  assert.equal((await runner.operate(dir, 'resume', deps)).status, 'unknown');
  assert.equal(server.state.writes.length, 1);
});
test('lost final response reconciles exact photo IDs without another creation', async t => {
  const {dir, server, deps} = await setup(t);
  server.state.failCreate = true;
  await assert.rejects(runner.operate(dir, 'apply', deps), {code: 'NETWORK_UNKNOWN'});
  assert.equal(server.state.albums.length, 1);
  const result = await runner.operate(dir, 'reconcile', deps);
  assert.equal(result.status, 'completed'); assert.equal(server.state.writes.length, 3);
  assert.equal(resource('225', deps.resourceRoot).pending(), null);
});
test('readback mismatch stays unverified; later verify resolves without write replay', async t => {
  const {dir, server, deps} = await setup(t);
  server.state.mismatch = true;
  await assert.rejects(runner.operate(dir, 'apply', deps), {code: 'READBACK_MISMATCH'});
  assert.equal(runner.status(dir).status, 'needs-attention');
  assert.ok(resource('225', deps.resourceRoot).pending());
  server.state.mismatch = false;
  assert.equal((await runner.operate(dir, 'verify', deps)).status, 'completed');
  assert.equal(server.state.writes.length, 3);
});
test('same title without matching photo IDs is never adopted after lost creation response', async t => {
  const {dir, server, deps} = await setup(t);
  server.state.failCreate = true;
  await assert.rejects(runner.operate(dir, 'apply', deps));
  server.state.albums[0].photoList[0].id = '1234';
  await assert.rejects(runner.operate(dir, 'reconcile', deps), {code: 'READBACK_MISMATCH'});
  assert.equal(server.state.writes.length, 3);
});
test('live resource lock blocks a second process; dead writer lock recovers but unknown receipt remains', async t => {
  const {root, dir, server, deps} = await setup(t);
  const code = `
    const runner = require(${JSON.stringify(require.resolve('../packages/domain/album/run.cjs'))});
    const {backend} = require(${JSON.stringify(require.resolve('./helpers/album-backend.cjs'))});
    const b = backend();
    runner.operate(process.argv[1], 'apply', {load: () => (${JSON.stringify(session)}), fetcher: b.fetcher,
      resourceRoot: process.argv[2], afterResponse: () => process.exit(86)}).catch(() => process.exit(87));
  `;
  const child = spawnSync(process.execPath, ['-e', code, dir, deps.resourceRoot], {encoding: 'utf8'});
  assert.equal(child.status, 86, child.stderr);
  assert.equal(runner.status(dir).steps[0].status, 'dispatching');
  const result = await runner.operate(dir, 'resume', deps);
  assert.equal(result.status, 'unknown'); assert.equal(server.state.writes.length, 0);
  assert.ok(resource('225', deps.resourceRoot).pending());
  const gate = resource('226', deps.resourceRoot), release = gate.acquire();
  try {
    const script = `const {resource}=require(${JSON.stringify(require.resolve('../packages/core/runs/locks.cjs'))});try{resource('226',process.argv[1]).acquire();process.exit(2)}catch(e){process.exit(e.code==='RUN_LOCKED'?0:3)}`;
    assert.equal(spawnSync(process.execPath, ['-e', script, deps.resourceRoot]).status, 0);
  } finally { release(); }
});
test('crash between pending record and dispatch is provably unsent and can resume', async t => {
  const {dir, deps, server} = await setup(t);
  const run = openRun(dir), gate = resource('225', deps.resourceRoot), release = gate.acquire();
  gate.mark({runId: run.plan.runId, runDir: run.dir, planHash: run.plan.planHash, stepId: 'photo-0-0'});
  release();
  assert.equal((await runner.operate(dir, 'resume', deps)).status, 'completed');
  assert.equal(server.state.writes.length, 3);
});
test('cancellation before writes and after known partial work prevents later writes', async t => {
  const a = await setup(t);
  assert.equal((await runner.cancel(a.dir, a.deps)).status, 'cancelled');
  await assert.rejects(runner.operate(a.dir, 'resume', a.deps), {code: 'CANCELLED'});
  assert.equal(a.server.state.writes.length, 0);
  const b = await setup(t);
  await assert.rejects(runner.operate(b.dir, 'apply', {...b.deps, afterStep: () => {throw Error('pause');}}));
  assert.equal((await runner.cancel(b.dir, b.deps)).status, 'cancelled');
  assert.equal(b.server.state.writes.length, 1);
});
test('plan mutation or truncated journal cannot resume; report path cannot be reused', async t => {
  const a = await setup(t);
  const file = path.join(a.dir, 'plan.json'), plan = JSON.parse(fs.readFileSync(file));
  plan.records[0].title = 'changed'; fs.writeFileSync(file, JSON.stringify(plan));
  await assert.rejects(runner.operate(a.dir, 'resume', a.deps), {code: 'RUN_CORRUPT'});
  const b = await setup(t);
  fs.appendFileSync(path.join(b.dir, 'events.jsonl'), '{"incomplete"');
  await assert.rejects(runner.operate(b.dir, 'resume', b.deps), {code: 'RUN_CORRUPT'});
  await assert.rejects(runner.preview(input, b.dir, b.deps), {code: 'EEXIST'});
  assert.equal(a.server.state.writes.length + b.server.state.writes.length, 0);
});
test('CLI apply/resume without submit only reports existing state; invalid flags stop', async t => {
  const {dir, server, deps} = await setup(t);
  assert.equal((await main(['operation', 'apply', '--run-dir', dir], deps)).submitRequired, true);
  assert.equal((await main(['run', 'resume', '--run-dir', dir], deps)).submitRequired, true);
  assert.equal(server.state.writes.length, 0);
  await assert.rejects(main(['run', 'verify', '--run-dir', dir, '--submit'], deps), /参数/);
});
test('business rejection after dispatch is unknown rather than proof of no side effects', async t => {
  const {dir, deps} = await setup(t);
  let writes = 0;
  const fetcher = async (url, init) => {
    if (init.method === 'POST') {
      writes++;
      return {status: 200, ok: true, text: async () => '{"errno":443,"errmsg":"synthetic"}'};
    }
    return deps.fetcher(url, init);
  };
  await assert.rejects(runner.operate(dir, 'apply', {...deps, fetcher}), {code: 'BUSINESS_REJECTED'});
  assert.equal(runner.status(dir).status, 'unknown');
  assert.equal((await runner.operate(dir, 'resume', {...deps, fetcher})).status, 'unknown');
  assert.equal(writes, 1);
});
test('cancel request during a running job stops remaining steps without undoing accepted photo', async t => {
  const {dir, deps, server} = await setup(t);
  const result = await runner.operate(dir, 'apply', {...deps, afterStep: async () => {
    assert.equal((await runner.cancel(dir, deps)).status, 'cancellation-requested');
  }});
  assert.equal(result.status, 'cancelled'); assert.equal(server.state.writes.length, 1);
  assert.equal(result.steps[0].status, 'accepted');
});
test('version mismatch is rejected before network and unfamiliar library modes never write', async t => {
  const {dir, deps, server} = await setup(t);
  const {hash} = require('../packages/core/values.cjs');
  const planFile = path.join(dir, 'plan.json'), plan = JSON.parse(fs.readFileSync(planFile));
  delete plan.planHash; plan.binding.nodeMajor = '0'; plan.planHash = hash(plan);
  fs.writeFileSync(planFile, JSON.stringify(plan));
  let previous = null;
  const eventsFile = path.join(dir, 'events.jsonl');
  const lines = fs.readFileSync(eventsFile, 'utf8').trim().split('\n').map(line => {
    const v = JSON.parse(line); delete v.eventHash; v.planHash = plan.planHash; v.previous = previous;
    v.eventHash = hash(v); previous = v.eventHash; return JSON.stringify(v);
  });
  fs.writeFileSync(eventsFile, lines.join('\n') + '\n');
  const reads = server.state.reads.length;
  await assert.rejects(runner.operate(dir, 'resume', deps), {code: 'VERSION_MISMATCH'});
  await assert.rejects(runner.operate(dir, 'misspelled', deps), {code: 'INVALID_INPUT'});
  assert.equal(server.state.reads.length, reads); assert.equal(server.state.writes.length, 0);
});

test('creation readback rejects another branch under a head-office identity', async t => {
  const {dir, deps, server} = await setup(t);
  const fetcher = async (url, init) => {
    const response = await deps.fetcher(url, init);
    if (!new URL(url).pathname.endsWith('/detail')) return response;
    const body = JSON.parse(await response.text()); body.data.album.branchId = '999';
    return {...response, text: async () => JSON.stringify(body)};
  };
  await assert.rejects(runner.operate(dir,'apply',{...deps,fetcher}), {code:'READBACK_MISMATCH'});
  assert.notEqual(runner.status(dir).status,'completed');
  assert.ok(resource('225',deps.resourceRoot).pending());
  assert.equal((await runner.operate(dir,'verify',deps)).status,'completed');
  assert.equal(server.state.writes.length,3);
});

function assessmentRegistry(contractId, disabled = false) {
  const r = require('../packages/core/registry.cjs').loadRegistry();
  r.catalog.assessments.push({assessmentId:'ev-test-drift',contractId,state:'confirmed-drift',scope:{shId:'225'}});
  if (disabled) r.capabilities['album.create'].lifecycle = 'disabled';
  return r;
}
test('write drift or disabled creation does not block exact read-only reconciliation', async t => {
  const {dir,deps,server} = await setup(t);
  server.state.failCreate = true;
  await assert.rejects(runner.operate(dir,'apply',deps));
  const writes = server.state.writes.length;
  const registry = () => assessmentRegistry('admin.album.create.v1',true);
  assert.equal((await runner.operate(dir,'reconcile',{...deps,registry})).status,'completed');
  assert.equal(server.state.writes.length,writes); assert.equal(resource('225',deps.resourceRoot).pending(),null);
});
test('write drift prevents remaining writes; read drift prevents readback', async t => {
  const {dir,deps,server} = await setup(t);
  await assert.rejects(runner.operate(dir,'apply',{...deps,registry:()=>assessmentRegistry('admin.album.photo.add.v1')}),{code:'CONTRACT_DRIFT'});
  assert.equal(server.state.writes.length,0);
  const reads = server.state.reads.length;
  await assert.rejects(runner.operate(dir,'verify',{...deps,registry:()=>assessmentRegistry('admin.album.detail.v1')}),{code:'CONTRACT_DRIFT'});
  assert.equal(server.state.reads.length,reads);
});
test('write-only binding revision permits verification but not further sends', async t => {
  const {dir,deps,server} = await setup(t);
  await assert.rejects(runner.operate(dir,'apply',{...deps,afterStep:()=>{throw Error('pause');}}));
  const registry = () => {
    const r = require('../packages/core/registry.cjs').loadRegistry();
    r.catalog.bindings['admin.album.create.v1'].adapterVersion = 'test-new-write'; return r;
  };
  assert.equal((await runner.operate(dir,'verify',{...deps,registry})).status,'paused');
  await assert.rejects(runner.operate(dir,'resume',{...deps,registry}),{code:'VERSION_MISMATCH'});
  assert.equal(server.state.writes.length,1);
});
test('CLI error outcome uses durable unknown state and retains business code', async t => {
  const {dir,deps} = await setup(t);
  const fetcher = async (url, init) => init.method === 'POST'
    ? {status:200,ok:true,text:async()=>'{"errno":534,"errmsg":"synthetic field error"}'} : deps.fetcher(url,init);
  let error;
  try { await main(['operation','apply','--run-dir',dir,'--submit'],{...deps,fetcher}); } catch(e) { error=e; }
  const {errorResult,errorExitCode} = require('../xhy.cjs');
  assert.equal(errorExitCode(error),4);
  const result = errorResult(error);
  assert.equal(result.status,'unknown'); assert.equal(result.nextAction,'reconcile'); assert.equal(result.errno,534);
  assert.equal(openRun(dir).state.diagnostic.serverMessage,'[REDACTED] field error');
});
