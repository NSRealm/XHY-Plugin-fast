'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { renderInputSchema } = require('../scripts/sync-verified-read.cjs');

const moduleDir = path.resolve(__dirname, '../plugins/verified-read/module');
const moduleWorker = import('../plugins/verified-read/module/worker.mjs');
const rootDir = path.resolve(__dirname, '..');
const branchId = '90071992547409931234';
const scope = { shId: '455', branchId, adminId: '42' };
const cases = [
  ['admin.cert.template.defaults.inspect.v1', '/cert/getDefaultCert', {}],
  ['admin.member.tags.batch.v1', '/tag/batchGetSubjectTags', { subjectType: 1, subjectIds: '90071992547409931230,22' }],
  ['admin.site.slides.list.v1', '/infoApp/homeSlide/list', { page: 1, limit: 25, slideType: 1 }],
];
function input([contractId, apiPath, params] = cases[0]) {
  return {
    target: { shId: scope.shId, branchId },
    identity: { adminId: scope.adminId },
    args: { contractId, method: 'get', path: apiPath, params: { ...params } },
  };
}

test('the deployed pilot schema matches the registered request contracts and exact read allowlist', async () => {
  const { inspect, validateOperation } = await import('../framework/dist/packages/registry/index.js');
  const schemaFile = path.join(moduleDir, 'schemas/query.input.json');
  assert.equal(fs.readFileSync(schemaFile, 'utf8'), renderInputSchema());
  const module = inspect(moduleDir);
  const valid = cases.map(candidate => input(candidate));
  for (const value of valid) validateOperation(module, 'query', 'input', value);

  const wrongSlideType = input(cases[2]);
  wrongSlideType.args.params.slideType = 0;
  assert.throws(() => validateOperation(module, 'query', 'input', wrongSlideType), { code: 'inputInvalid' });
  const missingTagIds = input(cases[1]);
  delete missingTagIds.args.params.subjectIds;
  assert.throws(() => validateOperation(module, 'query', 'input', missingTagIds), { code: 'inputInvalid' });
  const extraFields = input();
  extraFields.args.params.siteId = '2';
  assert.throws(() => validateOperation(module, 'query', 'input', extraFields), { code: 'inputInvalid' });
});

test('the worker rejects unregistered and write routes, known reads outside the pilot, and scope overrides before any service call', async () => {
  const { query } = await moduleWorker;
  const context = { service() { assert.fail('must not call any service'); } };
  for (const route of [
    ['admin.unknown.inspect.v1', '/foo/bar', {}],
    ['admin.form.delete.v1', '/form/delete', {}],
    [cases[0][0], '/form/delete', {}],
    ['admin.site.global.inspect.v1', '/infoApp/web/globalSetting', { siteId: '2' }],
  ]) {
    await assert.rejects(query(input(route), {}, context), { code: 'identityDenied' });
  }
  const encoding = input();
  encoding.args.method = 'form';
  await assert.rejects(query(encoding, {}, context), { code: 'identityDenied' });
  for (const foreign of [{ shId: '999' }, { branchId: '1' }]) {
    const value = input();
    value.args.params = foreign;
    await assert.rejects(query(value, {}, context), { code: 'identityDenied' });
  }
  const branchOverride = input();
  delete branchOverride.target.branchId;
  branchOverride.args.params.branchId = branchId;
  await assert.rejects(query(branchOverride, {}, context), { code: 'identityDenied' });
});

test('all three pilot queries pass through the real broker with frozen identity, lossless IDs and an offline transport', async t => {
  const { query } = await moduleWorker;
  const { ServiceBroker } = await import('../framework/dist/packages/services/broker.js');
  const { inspect, validateOperation } = await import('../framework/dist/packages/registry/index.js');
  const { compileProfile } = await import('../framework/dist/packages/composition/profile.js');
  const { executionServices } = await import('../framework/dist/packages/services/contracts.js');
  const { registerAdminTransport, resetAdminTransport } = await import('../framework/dist/packages/services/xhy-admin.js');
  const { frameworkDigest } = await import('../framework/dist/packages/runtime/framework.js');
  const module = inspect(moduleDir);
  const identity = { kind: 'association', ...scope };
  const provider = {
    id: 'verified-read-fixture', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com',
    sessionDir: path.join(os.tmpdir(), 'fixture-only'), protectScript: path.join(rootDir, 'protect.ps1'),
    frameworkDigest: frameworkDigest(),
  };
  const profile = compileProfile({
    schemaVersion: 1, id: 'verified-read-fixture', platformProviders: [provider], bindings: {},
    modules: [{ id: 'verified-read', version: '1.0.0', config: {}, allowEffects: ['externalRead'] }],
  }, [module]);
  const services = executionServices(module.manifest, module.manifest.operations[0], profile.platformServices, identity, profile.services);
  assert.deepEqual(services.map(grant => grant.interface).sort(), ['xhy.admin.read/v1', 'xhy.identity/v1']);

  const requests = [];
  let errno = 0;
  registerAdminTransport({
    loadSession: () => ({ schema: 1, ...scope, token: 'test-bearer-token', zToken: 'test-z-token', version: 'fixture' }),
    async fetcher(url, init) {
      requests.push(new URL(url));
      assert.equal(init.method, 'GET');
      return { ok: true, status: 200, text: async () => '{"errno":' + errno + ',"data":{"id":9223372036854775807,"token":"test-secret"}}' };
    },
  });
  t.after(resetAdminTransport);
  const correlation = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
  const createBroker = () => new ServiceBroker({ correlation, identity, services, record() {} });
  const broker = createBroker();
  t.after(() => broker.revoke());
  const context = {
    services: broker.grants(),
    async service(handle, payload) {
      return { output: await broker.invoke(correlation, handle, randomUUID(), payload) };
    },
  };
  for (const candidate of cases) {
    const value = input(candidate);
    const result = await query(value, {}, context);
    validateOperation(module, 'query', 'output', result);
    assert.equal(result.ok, true);
    assert.equal(result.data.id, '9223372036854775807');
    assert.equal(result.data.token, '[REDACTED]');
    assert.equal(requests.at(-1).pathname, '/admin' + candidate[1]);
    assert.equal(requests.at(-1).searchParams.get('shId'), scope.shId);
    assert.equal(requests.at(-1).searchParams.get('branchId'), branchId);
  }
  assert.equal(requests[1].searchParams.get('subjectIds'), cases[1][2].subjectIds);
  assert.equal(requests[2].searchParams.get('slideType'), '1');

  errno = 321;
  const allowed = input();
  allowed.args.allowedErrnos = [321];
  const knownError = await query(allowed, {}, context);
  assert.equal(knownError.errno, 321);
  assert.equal(knownError.ok, false);
  assert.equal(requests.length, 4);
  for (const apiPath of ['/foo/bar', '/form/delete']) {
    const blocked = createBroker();
    const readHandle = blocked.grants().find(grant => grant.interface === 'xhy.admin.read/v1').serviceHandle;
    try {
      await assert.rejects(blocked.invoke(correlation, readHandle, randomUUID(), {
        method: 'get', path: apiPath, params: { shId: scope.shId },
      }), { code: 'identityDenied' });
    } finally { blocked.revoke(); }
  }
  assert.equal(requests.length, 4);
});

test('large authorized read results are returned as an artifact instead of expanding the model output', async t => {
  const { query } = await moduleWorker;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verified-read-artifact-'));
  const before = process.cwd();
  process.chdir(dir);
  t.after(() => { process.chdir(before); fs.rmSync(dir, { recursive: true, force: true }); });
  const data = { notes: '测试字段'.repeat(1200) };
  let artifact;
  const result = await query(input(), {}, {
    services: [
      { interface: 'xhy.identity/v1', serviceHandle: 'id' },
      { interface: 'xhy.admin.read/v1', serviceHandle: 'read' },
    ],
    async service(handle) { return { output: handle === 'id' ? scope : { errno: 0, identity: scope, data } }; },
    async artifact(metadata) { artifact = metadata; return { artifactId: 'art-test' }; },
  });
  const stored = fs.readFileSync(artifact.path);
  assert.equal(createHash('sha256').update(stored).digest('hex'), artifact.sha256);
  assert.equal(result.data, null);
  assert.equal(result.dataBytes, stored.length);
  assert.deepEqual(JSON.parse(stored), data);
  assert.equal(result.artifact.artifactId, 'art-test');
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 512);
});

test('a frozen identity mismatch stops the pilot before its business read', async () => {
  const { query } = await moduleWorker;
  let calls = 0;
  await assert.rejects(query(input(), {}, {
    services: [
      { interface: 'xhy.identity/v1', serviceHandle: 'id' },
      { interface: 'xhy.admin.read/v1', serviceHandle: 'read' },
    ],
    async service(handle) {
      calls++;
      assert.equal(handle, 'id');
      return { output: { ...scope, adminId: '99' } };
    },
  }), /冻结身份/);
  assert.equal(calls, 1);
});
