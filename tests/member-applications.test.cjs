'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');
const {query} = require('../packages/domain/member-applications.cjs');
const {main: legacyCli} = require('../member-applications-cli.cjs');
const {main: moduleCli} = require('../plugins/member/cli.cjs');
const {identity, session, applyId, processId, nodeId, nextNodeId, privateAnswer, input, mockResponse, backend} = require('./helpers/member-applications-backend.cjs');

const listArgs = {page: 2, limit: 7, auditStatus: 0, keyword: '单位 A&B'};
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'member-applications-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true, maxRetries: 8, retryDelay: 100}));
  return directory;
}

test('list and detail use the registered GET contracts and keep long IDs exact', async () => {
  const {deps, requests} = backend();
  const list = await query('list', input(listArgs), deps);
  assert.deepEqual(list.summary, {page: 2, limit: 7, auditStatus: 0, branchId: '7', count: 9, rowCount: 1, notAuditCount: 9});
  assert.equal(list.result.list[0].id, applyId);
  const detail = await query('detail', input({applyId}), deps);
  assert.equal(detail.result.userApply.id, applyId);
  assert.equal(detail.result.processUserBo.processId, processId);
  assert.equal(detail.result.ansMap.field, privateAnswer);
  assert.equal(detail.result.ansMap.token, '[REDACTED]');
  assert.deepEqual(requests, ['/admin/apply_user/list', '/admin/user_apply_config/getAnswerDetail']);
});

test('head office can use an explicit all-branches filter and accepts an empty page', async () => {
  const request = input({branchId: '-1', auditStatus: -1});
  request.identity.branchId = '0';
  const result = await query('list', request, {
    load: () => ({...session, branchId: '0'}),
    fetcher: async url => {
      assert.deepEqual(Object.fromEntries(new URL(url).searchParams), {
        shId: '225', branchId: '-1', auditStatus: '-1', page: '1', limit: '20'
      });
      return mockResponse('{"errno":"0","data":{"list":[],"count":0}}');
    }
  });
  assert.equal(result.summary.rowCount, 0);
  assert.equal(result.summary.count, 0);
});

test('wrong selected identity, a foreign branch filter, or a numeric input ID never sends', async () => {
  let calls = 0;
  const deps = {load: () => session, fetcher: async () => { calls++; throw Error('unexpected'); }};
  await assert.rejects(query('list', input({branchId: '-1'}), deps), {code: 'SCOPE_MISMATCH'});
  await assert.rejects(query('detail', input({applyId: 312}), deps), {code: 'INVALID_INPUT'});
  await assert.rejects(query('detail', input({applyId}), {...deps, load: () => ({...session, adminId: '20'})}), {code: 'SCOPE_MISMATCH'});
  assert.equal(calls, 0);
});

test('rejects wrong detail ownership and unsafe or duplicate list data', async () => {
  const reply = body => ({load: () => session, fetcher: async () => mockResponse(body)});
  await assert.rejects(query('detail', input({applyId}), reply('{"errno":0,"data":{"userApply":{"id":"10"}}}')), {code: 'SCOPE_MISMATCH'});
  await assert.rejects(query('detail', input({applyId}), reply('{"errno":0,"data":{"userApply":{"id":"' + applyId + '","shId":"226"}}}')), {code: 'SCOPE_MISMATCH'});
  const processless = await query('detail', input({applyId}), reply('{"errno":0,"data":{"userApply":{"id":"' + applyId + '"}}}'));
  assert.equal(processless.result.userApply.id, applyId);
  await assert.rejects(query('list', input({}), reply('{"errno":0,"data":{"count":9223372036854775807,"list":[]}}')), {code: 'CONTRACT_DRIFT'});
  await assert.rejects(query('list', input({}), reply('{"errno":0,"data":{"count":2,"list":[{"id":"1"},{"id":1}]}}')), {code: 'CONTRACT_DRIFT'});
  await assert.rejects(query('list', input({}), reply('{"errno":null,"data":{"count":0,"list":[]}}')), {code: 'RESPONSE_INVALID'});
});

test('an expired response stops after one request and a report is created only for a valid result', async t => {
  const directory = temporary(t);
  const source = path.join(directory, 'input.json');
  const out = path.join(directory, 'report.json');
  save(source, input({applyId}));
  let calls = 0;
  let expired = 0;
  const argv = ['detail', '--input', source, '--out', out];
  await assert.rejects(legacyCli(argv, {
    load: () => session,
    expire: selected => { assert.equal(selected, session); expired++; },
    fetcher: async () => { calls++; return {...mockResponse('{}'), status: 401}; }
  }), {code: 'AUTH_EXPIRED'});
  assert.equal(calls, 1);
  assert.equal(expired, 1);
  assert.equal(fs.existsSync(out), false);

  await assert.rejects(legacyCli(argv, {load: () => session, fetcher: async () => mockResponse('{"errno":447,"errmsg":"fixture-only-token"}')}), {
    code: 'BUSINESS_REJECTED', message: '入会申请查询被服务端拒绝（HTTP 200，errno=447）'
  });
  assert.equal(fs.existsSync(out), false);

  const summary = await legacyCli(argv, backend().deps);
  assert.equal(summary.applyId, applyId);
  assert.ok(!JSON.stringify(summary).includes(privateAnswer));
  assert.equal(read(out).result.ansMap.field, privateAnswer);
  await assert.rejects(legacyCli(argv, {load: () => assert.fail('existing output should stop before loading a session')}), /已存在/);
});

test('list, detail and audit install and run in the native framework, then export only the hash-verified report', {timeout: 120000}, async t => {
  const {pathToFileURL} = require('node:url');
  const crypto = require('node:crypto');
  const directory = temporary(t);
  const framework = path.resolve(__dirname, '../framework');
  const fw = rel => import(pathToFileURL(path.join(framework, 'dist', rel)).href);
  const {ModuleStore} = await fw('packages/registry/store.js');
  const {inspect} = await fw('packages/registry/index.js');
  const {compileProfile} = await fw('packages/composition/profile.js');
  const {executionServices, checkIdentity, checkProvider} = await fw('packages/services/contracts.js');
  const {ServiceBroker} = await fw('packages/services/broker.js');
  const {registerAdminTransport, resetAdminTransport} = await fw('packages/services/xhy-admin.js');
  const {frameworkDigest} = await fw('packages/runtime/framework.js');

  const storeDir = path.join(directory, 'store');
  const store = new ModuleStore(storeDir);
  store.initialize();
  const installed = store.install(path.resolve(__dirname, '../plugins/member/module'));
  assert.equal(installed.id, 'member');
  assert.equal(installed.version, '2.0.1');

  const {deps} = backend();
  registerAdminTransport({loadSession: () => ({schema: 1, expired: false, ...session}), fetcher: deps.fetcher});
  const origCwd = process.cwd();
  t.after(() => { process.chdir(origCwd); resetAdminTransport(); });

  const resolvedPkg = store.resolve({id: 'member', version: '2.0.1', recordDigest: installed.recordDigest});
  const pkgDir = path.join(storeDir, 'packages', resolvedPkg.recordDigest, 'package');
  const modInfo = inspect(pkgDir);
  const manifest = modInfo.manifest;
  const compiled = compileProfile({
    schemaVersion: 1, id: 'member-applications-native-test',
    platformProviders: [checkProvider({
      id: 'xhy-admin-test', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com',
      sessionDir: directory, protectScript: path.resolve(__dirname, '../protect.ps1'), frameworkDigest: frameworkDigest(),
    })],
    modules: [{id: 'member', version: '2.0.1', allowEffects: ['externalRead', 'externalWrite'], config: {schemaVersion: 1}}],
    bindings: {},
  }, [modInfo]);
  const worker = await import(pathToFileURL(path.join(pkgDir, 'worker.mjs')).href);

  const auditArgs = {applyId, processId, nodeId, nextNodeId, nextNodeType: 'operation', nextSendsMessage: false};
  for (const [operation, args] of [['list', listArgs], ['detail', {applyId}], ['audit', auditArgs]]) {
    const runDir = path.join(directory, operation);
    fs.mkdirSync(runDir, {recursive: true});
    const opId = 'applications.' + operation;
    const op = manifest.operations.find(o => o.id === opId);
    const assocId = checkIdentity({kind: 'association', ...identity});
    const grants = executionServices(manifest, op, compiled.platformServices, assocId, compiled.services);
    const events = [];
    const correlation = {runId: crypto.randomUUID(), invocationId: crypto.randomUUID(), attemptId: crypto.randomUUID()};
    const broker = new ServiceBroker({
      correlation,
      identity: assocId,
      services: grants,
      record: (type, payload) => events.push({type, payload, eventHash: '0'.repeat(64)}),
    });
    let reqSeq = 0;
    const artifacts = [];
    process.chdir(runDir);
    let output;
    try {
      output = await worker[opId](input(args), {schemaVersion: 1}, {
        services: broker.grants(),
        async service(handle, payload, effectId) {
          reqSeq += 1;
          const reqId = `req-${operation}-${reqSeq}`;
          if (effectId !== undefined) {
            const reply = await broker.invokeService(correlation, handle, reqId, payload, effectId);
            if (reply.error) throw reply.error;
            return reply;
          }
          const out = await broker.invoke(correlation, handle, reqId, payload);
          return {requestId: reqId, status: 'ok', output: out};
        },
        artifact: async meta => { artifacts.push(meta); return {artifactId: 'art-' + artifacts.length, ...meta}; },
        progress: async () => {},
      });
    } finally {
      broker.revoke();
      process.chdir(origCwd);
    }
    assert.equal(output.executionBoundary, 'isolated');
    assert.equal(output.capabilityId, 'member.applications.' + operation);
    assert.deepEqual(output.identity, identity);
    assert.ok(!JSON.stringify(output).includes(privateAnswer));
    assert.ok(artifacts.length >= 1);

    const reportBytes = fs.readFileSync(output.data.reportFile);
    assert.equal(crypto.createHash('sha256').update(reportBytes).digest('hex'), output.data.reportSha256);
    const report = JSON.parse(reportBytes.toString('utf8'));
    if (operation === 'list') assert.equal(report.result.list[0].id, applyId);
    else if (operation === 'audit') {
      assert.equal(report.status, 'verified');
      assert.equal(report.after.nodeId, nextNodeId);
      assert.equal(output.writeTracking, 'framework-broker');
    } else {
      assert.equal(report.result.processUserBo.processId, processId);
      assert.equal(report.result.ansMap.field, privateAnswer);
    }
  }
});
