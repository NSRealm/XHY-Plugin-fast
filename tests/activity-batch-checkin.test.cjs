'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');
const {main} = require('../activity-checkin-cli.cjs');
const {lockRegistrations} = require('../packages/domain/activity-registrations.cjs');

const identity = {shId: '225', branchId: '0', adminId: '90071992547411001'};
const session = {...identity, token: 'only-checkin-fixture', zToken: 'only-checkin-z', version: 'fixture'};
const activityId = '12';
const registrationIds = ['90071992547411002', '90071992547411003'];
const capabilityId = 'activity.checkin.batch.update';
const input = (ids = registrationIds) => ({target: {shId: identity.shId},
  identity: {branchId: identity.branchId, adminId: identity.adminId}, args: {activityId, registrationIds: ids}});
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-checkin-batch-'));
  t.after(() => fs.rmSync(directory, {recursive:true, force:true, maxRetries:8, retryDelay:100}));
  return directory;
}

function setup(t, {firstStatus = 0, missing = false, partial = false, noteChanged = false, responseLost = false,
  ids = registrationIds} = {}) {
  const directory = temporary(t);
  const file = path.join(directory, 'input.json');
  save(file, input(ids));
  const rows = registrationIds.slice(0, missing ? 1 : 2).map((id, index) => ({
    id, activityId, shId: 225, registrationStatus: 1, checkStatus: index ? 0 : firstStatus,
    adminNote: index ? '' : '已有备注', checkTime: null
  }));
  const calls = [];
  const writes = [];
  const deps = {lockRoot: path.join(directory, 'locks'),
    load: selected => { assert.deepEqual(selected, identity); return session; },
    fetcher: async (url, init) => {
      assert.equal(init.method, 'POST');
      const endpoint = new URL(url).pathname;
      calls.push(endpoint);
      if (endpoint === '/admin/activity_user/list') {
        assert.deepEqual(JSON.parse(init.body), {shId:'225', activityId, page:1, size:100,
          keyword:'', registrationStatus:1, searchCondition:[]});
        return new Response(JSON.stringify({errno:0, data:{total:rows.length,list:rows}}));
      }
      assert.equal(endpoint, '/admin/activity_user/batchUpdateCheckStatus');
      assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
      const body=Object.fromEntries(new URLSearchParams(init.body));
      writes.push(body);
      assert.deepEqual(body,{shId:'225', ids:registrationIds.join(',')});
      for (const row of rows.slice(0, partial ? 1 : 2)) {
        row.checkStatus = 1;
        row.checkTime = '2026-11-24 20:00:00';
      }
      if (noteChanged) rows[0].adminNote = '';
      if (responseLost) throw Error('synthetic connection loss');
      return new Response('{"errno":0,"data":null}');
    }};
  const out = name => path.join(directory, name + '.json');
  return {deps, calls, writes, rows, out,
    args: (name, submit=false) => ['batch-checkin','--input',file,'--out',out(name),...(submit?['--submit']:[])]};
}

test('batch preview performs only a scoped read, then sends one FORM request and verifies both statuses and notes', async t => {
  const fixture=setup(t);
  assert.equal((await main(fixture.args('preview'), fixture.deps)).status, 'preview');
  assert.deepEqual(fixture.calls, ['/admin/activity_user/list']);
  assert.equal((await main(fixture.args('submit',true), fixture.deps)).status, 'verified');
  assert.equal(fixture.writes.length,1);
  const report=read(fixture.out('submit'));
  assert.deepEqual(report.plan.before.map(row=>[row.registrationId,row.checkStatus,row.adminNote]),
    [[registrationIds[0],0,'已有备注'],[registrationIds[1],0,'']]);
  assert.ok(report.after.registrations.every(row=>row.checkStatus===1&&row.noteMatched&&row.verified));
  const verified=await main(['verify-batch','--report',fixture.out('submit')],fixture.deps);
  assert.equal(verified.verified,true);
  assert.ok(verified.registrations.every(row=>!Object.hasOwn(row,'adminNote')));
  assert.equal(fixture.writes.length,1);
});

test('stale, duplicate or missing registrations leave the entire batch untouched', async t => {
  for (const [options, expected] of [
    [{firstStatus:1},{code:'READBACK_MISMATCH'}], [{firstStatus:2},{code:'READBACK_MISMATCH'}],
    [{missing:true},{code:'SCOPE_MISMATCH'}], [{ids:[registrationIds[0],registrationIds[0]]},/不符合约定/]
  ]) {
    const fixture=setup(t,options);
    await assert.rejects(main(fixture.args('submit',true),fixture.deps),expected);
    assert.equal(fixture.writes.length,0);
    assert.equal(fs.existsSync(fixture.out('submit')),false);
  }
});

test('partially applied statuses and unexpected note changes retain per-registration evidence', async t => {
  const fixture=setup(t,{partial:true,noteChanged:true});
  await assert.rejects(main(fixture.args('submit',true),fixture.deps),{code:'READBACK_MISMATCH'});
  const report=read(fixture.out('submit'));
  assert.equal(report.status,'needsReview');
  assert.deepEqual(report.after.registrations.map(row=>[row.checkStatus,row.noteMatched,row.verified]),[[1,false,false],[0,true,false]]);
  const checked=await main(['verify-batch','--report',fixture.out('submit')],fixture.deps);
  assert.equal(checked.verified,false);
  assert.equal(fixture.writes.length,1);
});

test('unknown response can be verified from the original receipt without sending another batch', async t => {
  const fixture=setup(t,{responseLost:true});
  await assert.rejects(main(fixture.args('submit',true),fixture.deps),{code:'NETWORK_UNKNOWN'});
  assert.equal(read(fixture.out('submit')).status,'needsReview');
  assert.equal((await main(['verify-batch','--report',fixture.out('submit')],fixture.deps)).verified,true);
  assert.equal(fixture.writes.length,1);
});

test('the single-state update and batch both honor the same registration lock', async t => {
  const fixture=setup(t);
  const held=lockRegistrations(identity,[registrationIds[1]],fixture.deps);
  try {
    await assert.rejects(main(fixture.args('batch',true),fixture.deps),{code:'RUN_LOCKED'});
    await assert.rejects(main(['update','--sh-id','225','--branch-id','0','--admin-id',identity.adminId,
      '--activity-id',activityId,'--id',registrationIds[1],'--check-status','0','--out',fixture.out('single')],
    {load:()=>session,lockRoot:fixture.deps.lockRoot,request:()=>assert.fail('single cannot enter a locked record')}),{code:'RUN_LOCKED'});
    assert.equal(fixture.calls.length,0);
    lockRegistrations(identity,[registrationIds[0]],fixture.deps)();
  } finally { held(); }
});

test('single update preserves its prior report and rejects an occupied output before sending', async t => {
  const fixture=setup(t);
  const out=fixture.out('single');
  const argv=['update','--sh-id','225','--branch-id','0','--admin-id',identity.adminId,'--activity-id',activityId,
    '--id',registrationIds[0],'--check-status','0','--out',out];
  let checkStatus=1;
  let writes=0;
  const deps={load:selected=>{assert.deepEqual(selected,identity);return session;},lockRoot:fixture.deps.lockRoot,
    request:async(_session,method,endpoint,payload)=>{
      if(endpoint==='/activity_user/list') return {errno:0,data:{list:[{id:registrationIds[0],checkStatus}]}};
      assert.equal(endpoint,'/activity_user/updateCheckStatus');
      assert.equal(method,'form');
      assert.deepEqual(payload,{id:registrationIds[0],activityId,checkStatus:'0'});
      checkStatus=0;
      writes++;
      return {errno:0};
    }};
  await main(argv,deps);
  assert.deepEqual(read(out),{schemaVersion:1,command:'update',status:'complete',identity,activityId,id:registrationIds[0],
    beforeCheckStatus:1,afterCheckStatus:0});
  await assert.rejects(main(argv,deps),/已存在/);
  assert.equal(writes,1);
});

test('framework runs batch-checkin with the installed module and binds the full set of targets', {timeout:90000}, async t => {
  const directory=temporary(t);
  const {createInstalledActivityRunner, adaptLegacyBackendDeps}=require('./helpers/activity-native-runner.cjs');
  const runner=await createInstalledActivityRunner(directory);
  const fixture=setup(t);
  const status=await runner.runOperation('checkin.batch-checkin', input(), adaptLegacyBackendDeps(fixture.deps));
  assert.equal(status.status,'completed');
  assert.equal(status.cleanupStatus,'verified');
  assert.equal(status.output.capabilityId,capabilityId);
  assert.equal(status.output.executionBoundary,'isolated');
  assert.equal(status.output.writeTracking,'framework-broker');
  assert.deepEqual(status.output.data.registrationIds,registrationIds);
  assert.equal(status.output.data.verified,true);
});
