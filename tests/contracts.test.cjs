'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {loadRegistry} = require('../packages/core/registry.cjs');
const {parseJson, hash} = require('../packages/core/values.cjs');
const {readPerson} = require('../packages/domain/read-person.cjs');
const {main} = require('../xhy.cjs');
const session = {shId: '225', branchId: '0', adminId: '123', token: 'synthetic-token', zToken: 'synthetic-z', version: 'test'};
const input = {target: {shId: '225'}, identity: {branchId: '0', adminId: '123'}, args: {size: 1}};
const response = body => ({ok: true, status: 200, text: async () => body});
function fixture(t, mutate) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-contract-'));
  fs.cpSync(path.join(__dirname, '../contracts'), root, {recursive: true});
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  mutate(root); return root;
}
function edit(root, file, mutate) {
  const p = path.join(root, file), value = JSON.parse(fs.readFileSync(p, 'utf8'));
  mutate(value); fs.writeFileSync(p, JSON.stringify(value));
}
test('catalog validates scoped contracts; write capability cannot use read or bypass run arguments', async () => {
  const r = loadRegistry();
  assert.equal(Object.keys(r.contracts).length, 192);
  assert.deepEqual(r.capabilities['member.depart'].contractIds, ['admin.member.depart.v1']);
  assert.equal(r.contracts['admin.member.depart.v1'].path, '/user/depart');
  assert.equal(r.contracts['admin.member.depart.v1'].encoding, 'form');
  assert.equal(r.capabilities['activity.registrations.agendas.update'].lifecycle, 'ready');
  for (const capabilityId of ['activity.tags.list', 'activity.registrations.tags.add', 'activity.registrations.tags.remove']) {
    assert.equal(r.capabilities[capabilityId].lifecycle, 'ready');
  }
  assert.equal(r.capabilities['album.create'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.print.settings.inspect'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.print.settings.card-inspect'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.print.settings.card-inspect'].contractIds, ['admin.activity.print.settings.inspect.v1']);
  const cardUpdate = 'admin.activity.print.settings.card-update.v1';
  assert.equal(r.capabilities['activity.print.settings.card-update'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.print.settings.card-update'].contractIds, [cardUpdate]);
  assert.equal(r.contracts[cardUpdate].effect, 'write');
  assert.equal(r.contracts[cardUpdate].path, r.contracts['admin.activity.print.settings.update.v1'].path);
  assert.notEqual(r.contracts[cardUpdate].requestSchemaRef, r.contracts['admin.activity.print.settings.update.v1'].requestSchemaRef);
  assert.equal(r.capabilities['activity.print.settings.update'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.registrations.reminder.update'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.registrations.answers.inspect'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.registrations.answers.text.update'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.registrations.order.inspect'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.fees.stats.inspect'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.fees.items.list'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.registrations.review.list'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.registrations.review.detail'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.registrations.review.audit.preview'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.registrations.logs.list'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.registrations.experts.list'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.registrations.experts.answers.inspect'].contractIds, ['admin.activity.registrations.answers.inspect.v1']);
  assert.equal(r.capabilities['activity.registrations.experts.answers.inspect'].lifecycle, 'ready');
  assert.equal(r.capabilities['activity.registrations.pass-card.inspect'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.registrations.pass-card.inspect'].contractIds, ['admin.activity.detail.inspect.v1']);
  const passCardUpdate = 'admin.activity.registrations.pass-card.update.v1';
  assert.equal(r.capabilities['activity.registrations.pass-card.update'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.registrations.pass-card.update'].contractIds, [passCardUpdate]);
  assert.equal(r.contracts[passCardUpdate].effect, 'write');
  assert.equal(r.contracts[passCardUpdate].encoding, 'form');
  const tableUpdate='admin.activity.resources.table.update.v1';
  for (const id of ['activity.resources.table.capacity.update', 'activity.resources.table.name.update']) {
    assert.equal(r.capabilities[id].lifecycle, 'ready');
    assert.deepEqual(r.capabilities[id].contractIds, [tableUpdate]);
  }
  assert.equal(r.contracts[tableUpdate].method, 'POST');
  assert.equal(r.contracts[tableUpdate].effect, 'write');
  assert.equal(r.contracts[tableUpdate].encoding, 'json');
  const unallocatedSeatUpdate = 'admin.activity.resources.unallocated-seat.update.v1';
  assert.equal(r.capabilities['activity.resources.unallocated-seat.update'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.resources.unallocated-seat.update'].contractIds, [unallocatedSeatUpdate]);
  assert.equal(r.contracts[unallocatedSeatUpdate].method, 'POST');
  assert.equal(r.contracts[unallocatedSeatUpdate].effect, 'write');
  assert.equal(r.contracts[unallocatedSeatUpdate].encoding, 'form');
  const displayUpdate = 'admin.activity.resources.display.update.v1';
  assert.equal(r.capabilities['activity.resources.display.update'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.resources.display.update'].contractIds, [displayUpdate]);
  assert.equal(r.contracts[displayUpdate].method, 'POST');
  assert.equal(r.contracts[displayUpdate].effect, 'write');
  assert.equal(r.contracts[displayUpdate].encoding, 'form');
  const resource = {shId:'225',id:'46254'};
  for (const flags of [{onShow:0,groupVisible:false},{onShow:1},{autoGroupNo:1},{autoGroupNo:0}]) {
    r.validateInput(displayUpdate, {...resource,...flags});
  }
  for (const flags of [{onShow:0},{onShow:0,groupVisible:true},{onShow:1,groupVisible:false},{onShow:1,autoGroupNo:0}]) {
    assert.throws(() => r.validateInput(displayUpdate, {...resource,...flags}));
  }
  const groupVisibilityUpdate = 'admin.activity.resources.group-visibility.update.v1';
  assert.equal(r.capabilities['activity.resources.group-visibility.update'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.resources.group-visibility.update'].contractIds, [groupVisibilityUpdate]);
  assert.equal(r.contracts[groupVisibilityUpdate].path, r.contracts[displayUpdate].path);
  assert.equal(r.contracts[groupVisibilityUpdate].effect, 'write');
  assert.equal(r.contracts[groupVisibilityUpdate].encoding, 'form');
  for (const flags of [{groupVisible:true},{groupVisible:false},{groupInsideVisible:true},{groupInsideVisible:false}]) {
    r.validateInput(groupVisibilityUpdate, {...resource,...flags});
  }
  for (const flags of [{},{groupVisible:1},{groupInsideVisible:'false'},{groupVisible:true,groupInsideVisible:false},
    {groupVisible:false,onShow:0},{autoGroupNo:1}]) {
    assert.throws(() => r.validateInput(groupVisibilityUpdate, {...resource,...flags}));
  }
  assert.throws(() => r.validateInput(displayUpdate, {...resource,groupVisible:true}));
  const resourceNameUpdate = 'admin.activity.resources.name.update.v1';
  assert.equal(r.capabilities['activity.resources.name.update'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.resources.name.update'].contractIds, [resourceNameUpdate]);
  assert.equal(r.contracts[resourceNameUpdate].path, r.contracts[displayUpdate].path);
  assert.equal(r.contracts[resourceNameUpdate].effect, 'write');
  assert.equal(r.contracts[resourceNameUpdate].encoding, 'form');
  const namedResource = {...resource,activityId:'16318',resourceName:'合成新名称'};
  r.validateInput(resourceNameUpdate, {...namedResource,agendaId:'0',resourceLink:0});
  r.validateInput(resourceNameUpdate, {...namedResource,agendaId:'90071992547411055',resourceLink:'90071992547411066'});
  assert.throws(() => r.validateInput(resourceNameUpdate, {...namedResource,agendaId:'0'}));
  assert.throws(() => r.validateInput(resourceNameUpdate, {...namedResource,agendaId:'0',resourceLink:0,onShow:1}));
  const resourceAssociationsUpdate = 'admin.activity.resources.associations.update.v1';
  assert.equal(r.capabilities['activity.resources.associations.update'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.resources.associations.update'].contractIds, [resourceAssociationsUpdate]);
  assert.deepEqual(r.capabilities['activity.resources.associations.update'].dependencies,
    ['activity.resources.detail','activity.agendas.list','article.detail']);
  assert.equal(r.contracts[resourceAssociationsUpdate].path, r.contracts[resourceNameUpdate].path);
  assert.equal(r.contracts[resourceAssociationsUpdate].requestSchemaRef, r.contracts[resourceNameUpdate].requestSchemaRef);
  r.validateInput(resourceAssociationsUpdate, {...namedResource,agendaId:'90071992547411055',resourceLink:'90071992547411066'});
  assert.throws(() => r.validateInput(resourceAssociationsUpdate, {...namedResource,agendaId:'0'}));
  const resourceLocationUpdate = 'admin.activity.resources.location.update.v1';
  assert.equal(r.capabilities['activity.resources.location.update'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.resources.location.update'].contractIds, [resourceLocationUpdate]);
  assert.equal(r.contracts[resourceLocationUpdate].path, r.contracts[resourceNameUpdate].path);
  assert.equal(r.contracts[resourceLocationUpdate].method, 'POST');
  assert.equal(r.contracts[resourceLocationUpdate].effect, 'write');
  assert.equal(r.contracts[resourceLocationUpdate].encoding, 'form');
  r.validateInput(resourceLocationUpdate, {...resource,latitude:0,longitude:-180});
  r.validateInput(resourceLocationUpdate, {...resource,latitude:'',longitude:''});
  for (const coordinates of [{latitude:'',longitude:0},{latitude:0},{latitude:91,longitude:120},{latitude:20,longitude:181}]) {
    assert.throws(() => r.validateInput(resourceLocationUpdate, {...resource,...coordinates}));
  }
  const tableOrderUpdate = 'admin.activity.resources.table.order.update.v1';
  assert.equal(r.capabilities['activity.resources.table.order.update'].lifecycle, 'ready');
  assert.deepEqual(r.capabilities['activity.resources.table.order.update'].contractIds, [tableOrderUpdate]);
  assert.equal(r.contracts[tableOrderUpdate].path, '/banquet/table/move');
  assert.equal(r.contracts[tableOrderUpdate].method, 'POST');
  assert.equal(r.contracts[tableOrderUpdate].effect, 'write');
  assert.equal(r.contracts[tableOrderUpdate].encoding, 'form');
  const orderedGroup = {shId:'225',resourceId:'49078',groupId:'90071992547411057',sortOrder:4};
  r.validateInput(tableOrderUpdate,orderedGroup);
  assert.throws(() => r.validateInput(tableOrderUpdate,{...orderedGroup,sortOrder:0}));
  assert.throws(() => r.validateInput(tableOrderUpdate,{...orderedGroup,activityId:'17258'}));
  for (const capabilityId of ['activity.registrations.print.fields.list', 'activity.registrations.print.info.inspect',
    'activity.resources.list', 'activity.registrations.resources.inspect', 'activity.resources.detail', 'activity.resources.tables.list',
    'activity.resources.table.users.list', 'activity.resources.customers.list']) {
    const contractId = 'admin.' + capabilityId + '.v1';
    assert.equal(r.capabilities[capabilityId].lifecycle, 'ready');
    assert.deepEqual(r.capabilities[capabilityId].contractIds, [contractId]);
    assert.equal(r.contracts[contractId].method, 'GET');
  }
  const auditContractId = 'admin.activity.registrations.review.audit.v1';
  assert.equal(r.contracts[auditContractId].effect, 'write');
  assert.ok(Object.values(r.capabilities).every(c => !c.contractIds.includes(auditContractId)));
  await assert.rejects(main(['operation', 'read', 'album.create']), /仅实现/);
  await assert.rejects(main(['operation', 'apply', 'album.create']), /参数/);
});
test('new evidence changes snapshot but never immutable contract hash', t => {
  const before = loadRegistry();
  const root = fixture(t, r => edit(r, 'catalog.json', c => c.evidence.push({
    ...c.evidence[0], evidenceId: 'ev-additional-synthetic', notes: 'synthetic test only'
  })));
  const after = loadRegistry(root);
  assert.deepEqual(after.contractHashes, before.contractHashes);
  assert.notEqual(after.snapshotHash, before.snapshotHash);
});
test('reject duplicate contracts, read/write mismatch, unresolved evidence, remote refs and escaping paths', t => {
  for (const mutate of [
    c => c.contractFiles.push(c.contractFiles[0]),
    c => c.capabilities[0].contractIds.push('admin.album.create.v1'),
    c => { c.capabilities[0].contractIds = []; },
    c => c.evidence[0].contractId = 'admin.missing.v1',
    c => c.capabilities[0].dependencies.push('person.list')
  ]) {
    const root = fixture(t, r => edit(r, 'catalog.json', mutate));
    assert.throws(() => loadRegistry(root));
  }
  const remote = fixture(t, r => edit(r, 'schemas/person-list.input.json', s => { s.$ref = 'https://invalid.test/schema'; }));
  assert.throws(() => loadRegistry(remote), /自包含/);
  const escape = fixture(t, r => edit(r, 'endpoints/admin.person.list.v1.json', s => { s.requestSchemaRef = '../../../package.json'; }));
  assert.throws(() => loadRegistry(escape));
});
test('lossless parse preserves large integer IDs; canonical input rejects already rounded numbers', () => {
  assert.equal(parseJson('{"id":9223372036854775807}').id, '9223372036854775807');
  assert.throws(() => hash({id: 9223372036854775807}), /精度/);
  assert.throws(() => parseJson('{"id":9.223372036854776e18}'), /不安全/);
});
test('filters preserve explicit values; selected identity scope, long IDs and extra response fields survive', async () => {
  let calls = 0;
  const result = await readPerson({...input, args: {size: 1, identity: 0, hasLogin: false}}, {
    load: () => session, fetcher: async (url, init) => {
      calls++; assert.equal(url, 'https://www.shanghuiyi.com/admin/user/manage/getPersonList');
      assert.equal(init.redirect, 'error');
      const p = JSON.parse(init.body);
      assert.equal(p.identity, 0); assert.equal(p.hasLogin, false); assert.equal(p.shId, '225');
      return response('{"errno":0,"data":{"total":1,"list":[{"userId":9223372036854775807,"extra":"kept"}]}}');
    }
  });
  assert.equal(calls, 1); assert.equal(result.data.list[0].userId, '9223372036854775807');
  assert.equal(result.data.list[0].extra, 'kept'); assert.equal(result.complete, false);
});
test('bad input, mismatched identity and pre-cancel never send', async () => {
  let calls = 0; const fetcher = async () => {calls++; throw Error('unexpected');};
  await assert.rejects(readPerson({...input, args: {unknown: true}}, {load: () => session, fetcher}));
  await assert.rejects(readPerson(input, {load: () => ({...session, shId: '226'}), fetcher}), /不符/);
  await assert.rejects(readPerson(input, {load: () => session, fetcher, signal: AbortSignal.abort()}), /取消/);
  assert.equal(calls, 0);
});
test('malformed shape and unsafe totals fail; authentication and network failure never retry', async () => {
  for (const body of [
    '{"errno":0,"data":{"list":[]}}',
    '{"errno":0,"data":{"list":[{}],"total":1}}',
    '{"errno":0,"data":{"list":[],"total":9223372036854775807}}',
    '<html>error</html>'
  ]) {
    let calls = 0;
    await assert.rejects(readPerson(input, {load: () => session, fetcher: async () => {calls++; return response(body);}}));
    assert.equal(calls, 1);
  }
  let expired = 0, calls = 0;
  await assert.rejects(readPerson(input, {load: () => session, expire: () => expired++, fetcher: async () => {
    calls++; return {...response('{}'), status: 401};
  }}), {code: 'AUTH_EXPIRED'});
  assert.equal(expired, 1); assert.equal(calls, 1);
  await assert.rejects(readPerson(input, {load: () => session, fetcher: async () => {throw Error('network');}}), {code: 'NETWORK_UNKNOWN'});
});
test('all pages check duplicate IDs and stable totals; no false complete marker', async () => {
  const pages = [
    '{"errno":0,"data":{"list":[{"userId":"1"}],"total":2}}',
    '{"errno":0,"data":{"list":[{"userId":"2"}],"total":2}}'
  ];
  const result = await readPerson({...input, all: true}, {load: () => session, fetcher: async () => response(pages.shift())});
  assert.equal(result.complete, true); assert.equal(result.requests, 2);
  await assert.rejects(readPerson({...input, all: true}, {load: () => session,
    fetcher: async () => response('{"errno":0,"data":{"list":[{"userId":"1"}],"total":2}}')}), /重复/);
});
test('CLI reserves output before calling backend and keeps business values out of summary', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-cli-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'input.json'), out = path.join(dir, 'output.json');
  fs.writeFileSync(file, JSON.stringify(input));
  let calls = 0;
  const deps = {load: () => session, fetcher: async () => {
    calls++; return response('{"errno":0,"data":{"list":[{"userId":"1","mobile":"synthetic-private"}],"total":1}}');
  }};
  const args = ['operation', 'read', 'person.list', '--input', file, '--out', out];
  const summary = await main(args, deps);
  assert.equal(JSON.stringify(summary).includes('synthetic-private'), false);
  assert.equal(JSON.parse(fs.readFileSync(out)).data.list[0].mobile, 'synthetic-private');
  await assert.rejects(main(args, deps), {code: 'EEXIST'});
  assert.equal(calls, 1);
});
test('shared request builder retains safe numeric branch encoding but never rounds long branches', () => {
  const {buildRequest} = require('../packages/core/transport/admin-request.cjs');
  assert.equal(JSON.parse(buildRequest({...session, branchId: '9'}, 'json', '/test', {}).init.body).branchId, 9);
  assert.equal(JSON.parse(buildRequest({...session, branchId: '9223372036854775807'}, 'json', '/test', {}).init.body).branchId, '9223372036854775807');
});

test('observed empty object is zero results; partial nonempty shapes remain invalid', async () => {
  for (const all of [false, true]) {
    const r = await readPerson({...input, all}, {load: () => session, fetcher: async () => response('{"errno":0,"data":{}}')});
    assert.deepEqual(r.data, {list: [], total: 0}); assert.equal(r.requests, 1);
  }
  const {listPersons} = require('../person-api.cjs');
  assert.deepEqual(await listPersons(session, {}, async () => ({data: {}})), {list: [], total: 0});
  for (const data of [{total: 0}, {list: []}, null, []]) {
    await assert.rejects(readPerson(input, {load: () => session, fetcher: async () => response(JSON.stringify({errno: 0, data}))}));
  }
});

test('business diagnostics survive local reporting without session secrets or personal contact values', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-diagnostic-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = path.join(dir, 'input.json'), out = path.join(dir, 'output.json');
  fs.writeFileSync(file, JSON.stringify(input));
  const errmsg = '字段选项不符 ' + session.token + ' ' + session.zToken + ' 13812345678 a@example.test';
  let error;
  try { await main(['operation','read','person.list','--input',file,'--out',out], {
    load: () => session, fetcher: async () => response(JSON.stringify({errno:534,errmsg}))
  }); } catch (e) { error = e; }
  assert.equal(error.errno, 534);
  const raw = fs.readFileSync(out, 'utf8'), report = JSON.parse(raw);
  assert.equal(report.httpStatus, 200); assert.equal(report.errno, 534); assert.match(report.serverMessage, /字段选项不符/);
  for (const secret of [session.token, session.zToken, '13812345678','a@example.test']) assert.ok(!raw.includes(secret));
  assert.ok(!JSON.stringify(require('../xhy.cjs').errorResult(error)).includes('字段选项不符'));
});
