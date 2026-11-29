'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const FW_CLI = path.join(ROOT, 'framework/dist/apps/cli/main.js');
const PERSON_MOD_DIR = path.join(ROOT, 'plugins/person/module');

function callFw(...args) {
  return JSON.parse(execFileSync(process.execPath, [FW_CLI, ...args], { encoding: 'utf8', windowsHide: true }));
}

function makeMockContext(router) {
  const artifacts = [];
  const calls = [];
  const services = [
    { serviceHandle: 'h-id', interface: 'xhy.identity/v1', operation: 'identify', effect: 'none' },
    { serviceHandle: 'h-read', interface: 'xhy.admin.read/v1', operation: 'read', effect: 'externalRead' },
    { serviceHandle: 'h-write', interface: 'xhy.admin.write/v1', operation: 'write', effect: 'externalWrite' },
    { serviceHandle: 'h-upload', interface: 'xhy.admin.upload/v1', operation: 'upload', effect: 'externalWrite' },
  ];
  const seenEffects = new Set();
  return {
    artifacts,
    calls,
    context: {
      services,
      async service(handle, payload, effectId) {
        const svc = services.find(s => s.serviceHandle === handle);
        assert.ok(svc, 'unknown service handle: ' + handle);
        if (svc.effect === 'externalWrite') {
          assert.ok(typeof effectId === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(effectId), 'write/upload must supply valid effectId');
          assert.equal(seenEffects.has(effectId), false, 'duplicate effectId replay: ' + effectId);
          seenEffects.add(effectId);
        } else {
          assert.equal(effectId, undefined, 'non-write must not supply effectId');
        }
        calls.push({ iface: svc.interface, payload, effectId });
        const out = await router(svc.interface, payload, effectId);
        return svc.effect === 'externalWrite'
          ? { requestId: 'r-' + calls.length, status: 'ok', output: out, receipt: { effectId, outcome: 'accepted', verification: 'passed', receiptDigest: '0'.repeat(64) } }
          : { requestId: 'r-' + calls.length, status: 'ok', output: out };
      },
      async artifact(meta) {
        artifacts.push(meta);
        return { ...meta, committed: true };
      },
      async progress() {},
    },
  };
}

test('person@2.0.1 passes framework static inspect and enforces least-privilege service grants', async () => {
  const inspected = callFw('module', 'inspect', '--directory', PERSON_MOD_DIR);
  assert.equal(inspected.status, 'available');
  assert.equal(inspected.manifest.id, 'person');
  assert.equal(inspected.manifest.version, '2.0.1');
  assert.deepEqual(
    inspected.manifest.requires.map(r => r.interface).sort(),
    ['xhy.admin.read/v1', 'xhy.admin.upload/v1', 'xhy.admin.write/v1', 'xhy.identity/v1']
  );
  assert.equal(inspected.manifest.operations.length, 6);
  for (const op of inspected.manifest.operations) {
    assert.equal(op.executor, 'isolated', 'op must be native isolated: ' + op.id);
    assert.equal(op.identityType, 'association');
  }

  const { inspect } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/registry/index.js')).href);
  const { compileProfile, assertOperationAllowed } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/composition/profile.js')).href);
  const { executionServices, checkIdentity, checkProvider } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/services/contracts.js')).href);
  const { frameworkDigest } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/runtime/framework.js')).href);

  const mod = inspect(PERSON_MOD_DIR);
  const provider = checkProvider({
    id: 'xhy-admin-prod',
    kind: 'xhy-admin',
    origin: 'https://www.shanghuiyi.com',
    sessionDir: path.join(os.tmpdir(), 'fake-sessions'),
    protectScript: path.join(ROOT, 'protect.ps1'),
    frameworkDigest: frameworkDigest(),
  });
  const compiled = compileProfile({
    schemaVersion: 1,
    id: 'person-readonly-test',
    platformProviders: [provider],
    modules: [{ id: 'person', version: '2.0.1', allowEffects: ['externalRead'], config: { schemaVersion: 1 } }],
    bindings: {},
  }, [mod]);
  const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
  const previewOp = mod.manifest.operations.find(o => o.id === 'photos.preview');
  const uploadOp = mod.manifest.operations.find(o => o.id === 'photos.upload');

  const readGrants = executionServices(mod.manifest, previewOp, compiled.platformServices, identity, compiled.services);
  assert.deepEqual(readGrants.map(g => g.interface).sort(), ['xhy.admin.read/v1', 'xhy.identity/v1']);
  const writeGrants = executionServices(mod.manifest, uploadOp, compiled.platformServices, identity, compiled.services);
  assert.deepEqual(writeGrants.map(g => g.interface).sort(), ['xhy.admin.read/v1', 'xhy.admin.upload/v1', 'xhy.admin.write/v1', 'xhy.identity/v1']);
  assert.throws(() => assertOperationAllowed(compiled.modules[0].operationPolicy, uploadOp), { code: 'identityDenied' });
});

test('person domain CLI advertises ops/install and validates submit arguments', async () => {
  const { main } = require('../plugins/person/cli.cjs');
  const help = await main(['help']);
  assert.match(help.help, /plugins\/person\/cli\.cjs install/);
  assert.match(help.help, /list \(READ\)/);
  assert.match(help.help, /photos\.upload \(WRITE\)/);
  assert.throws(() => main(['submit', '--framework', 'x']), /submit 需要/);
  assert.throws(() => main(['submit', '--framework', path.join(ROOT, 'framework'), '--store', 's', '--profile', 'p', '--operation', 'photos.upload', '--input', 'i', '--run-dir', 'r']), /须明确指定 --submit/);
  assert.equal(main(['ops']).matched, 6);
  assert.equal(main(['ops', '--effect', 'read']).matched, 5);
  assert.equal(main(['ops', '--effect', 'write']).matched, 1);
});

test('person@2.0.1 native handlers execute list, detail, fields.list, and photos.{preview,upload,verify} without legacy CLI', async t => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-person-native-'));
  const prevCwd = process.cwd();
  t.after(() => {
    process.chdir(prevCwd);
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const worker = await import(pathToFileURL(path.join(PERSON_MOD_DIR, 'worker.mjs')).href);
  const WHO = { shId: '225', branchId: '0', adminId: '13163442108006400', chamberName: '离线协会' };
  const USER_ID = '9223372036854775807';
  const FIELD_ID = '14276824707637248';
  const ANSWER_ID = '14276824707637249';
  let currentIdPhoto = '';

  const router = async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    if (iface === 'xhy.admin.read/v1') {
      if (payload.path === '/user/manage/getPersonList') {
        if (payload.params.keyword === '13999999999') return { errno: 0, identity: WHO, data: {} };
        return { errno: 0, identity: WHO, data: { list: [{ userId: USER_ID, username: '离线人员', mobile: '13800138000' }], total: 1 } };
      }
      if (payload.path === '/user/manage/getUserInfo') {
        return { errno: 0, identity: WHO, data: { id: USER_ID, shId: '225', username: '离线人员', mobile: '13800138000', idPhoto: currentIdPhoto } };
      }
      if (payload.path === '/user/manage/userFields') {
        return {
          errno: 0, identity: WHO,
          data: [{
            pageName: '基本资料',
            fields: [{
              id: FIELD_ID, shId: '225', recordId: USER_ID, fieldProperty: 'idPhoto', paramType: 'imgUpload',
              answerId: ANSWER_ID, answerItems: currentIdPhoto ? [{ answer: currentIdPhoto }] : [],
            }],
          }],
        };
      }
    }
    if (iface === 'xhy.admin.upload/v1') {
      assert.equal(payload.kind, 'cos');
      assert.equal(payload.typeName, 'form');
      assert.equal(payload.registerCosInfo, true);
      const key = 'shy/225/form/' + payload.fileName;
      return {
        kind: 'cos',
        url: 'https://console.shanghuiyidisk.com/' + key,
        key,
        fileName: payload.fileName,
        bytes: fs.statSync(payload.filePath).size,
        sha256: crypto.createHash('sha256').update(fs.readFileSync(payload.filePath)).digest('hex'),
        registered: true,
        identity: WHO,
      };
    }
    if (iface === 'xhy.admin.write/v1') {
      assert.equal(payload.path, '/form/updateSingleFieldAns');
      assert.equal(payload.params.fieldId, FIELD_ID);
      assert.equal(payload.params.recordId, USER_ID);
      assert.equal(payload.params.answerId, ANSWER_ID);
      currentIdPhoto = payload.params.answers[0].answer;
      return { errno: 0, identity: WHO, data: true };
    }
    throw new Error('unexpected call: ' + iface + ' ' + payload?.path);
  };

  // 1. list
  const dirList = path.join(workDir, 'list'); fs.mkdirSync(dirList); process.chdir(dirList);
  const mockList = makeMockContext(router);
  const listOut = await worker.list({ target: { shId: '225' }, identity: { branchId: '0', adminId: '13163442108006400' }, args: { size: 1 } }, {}, mockList.context);
  assert.equal(listOut.executionBoundary, 'isolated');
  assert.equal(listOut.chamberName, '离线协会');
  assert.equal(listOut.data.total, 1);
  assert.equal(listOut.data.list[0].userId, USER_ID);
  assert.equal(mockList.artifacts.length, 1);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(listOut.data.reportFile)).digest('hex'), listOut.data.reportSha256);

  // Selector mismatch & invalid args rejected
  await assert.rejects(() => worker.list({ target: { shId: '225' }, identity: { branchId: '7' } }, {}, mockList.context), /branchId 与选择器不符/);
  await assert.rejects(() => worker.list({ target: { shId: '225' }, args: { size: 201 } }, {}, mockList.context), /args\.size/);

  // 2. detail
  const dirDetail = path.join(workDir, 'detail'); fs.mkdirSync(dirDetail); process.chdir(dirDetail);
  const mockDetail = makeMockContext(router);
  const detailOut = await worker.detail({ target: { shId: '225' }, identity: { branchId: '0', adminId: '13163442108006400' }, args: { userId: USER_ID } }, {}, mockDetail.context);
  assert.equal(detailOut.executionBoundary, 'isolated');
  assert.equal(detailOut.data.id, USER_ID);
  assert.equal(mockDetail.artifacts.length, 1);

  // 3. fields.list
  const dirFields = path.join(workDir, 'fields'); fs.mkdirSync(dirFields); process.chdir(dirFields);
  const mockFields = makeMockContext(router);
  const fieldsOut = await worker['fields.list']({ target: { shId: '225', branchId: '0' }, identity: { adminId: '13163442108006400' }, args: { userId: USER_ID } }, {}, mockFields.context);
  assert.equal(fieldsOut.executionBoundary, 'isolated');
  assert.equal(fieldsOut.data.pageCount, 1);
  assert.equal(mockFields.artifacts.length, 1);

  // 4. photos.preview (ready=true & ready=false)
  const photoDirOk = path.join(workDir, 'photos-ok'); fs.mkdirSync(photoDirOk);
  fs.writeFileSync(path.join(photoDirOk, '13800138000.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const photoDirBad = path.join(workDir, 'photos-bad'); fs.mkdirSync(photoDirBad);
  fs.writeFileSync(path.join(photoDirBad, '13999999999.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  const dirPrevOk = path.join(workDir, 'prev-ok'); fs.mkdirSync(dirPrevOk); process.chdir(dirPrevOk);
  const mockPrevOk = makeMockContext(router);
  const prevOk = await worker['photos.preview']({ target: { shId: '225' }, identity: { branchId: '0', adminId: '13163442108006400' }, args: { dir: photoDirOk } }, {}, mockPrevOk.context);
  assert.equal(prevOk.executionBoundary, 'isolated');
  assert.equal(prevOk.data.preview, true);
  assert.equal(prevOk.data.ready, true);
  assert.equal(prevOk.data.photoCount, 1);
  assert.equal(prevOk.data.report.plan.records[0].userId, USER_ID);
  assert.equal(mockPrevOk.artifacts.length, 1);

  const dirPrevBad = path.join(workDir, 'prev-bad'); fs.mkdirSync(dirPrevBad); process.chdir(dirPrevBad);
  const mockPrevBad = makeMockContext(router);
  const prevBad = await worker['photos.preview']({ target: { shId: '225' }, identity: { branchId: '0', adminId: '13163442108006400' }, args: { dir: photoDirBad } }, {}, mockPrevBad.context);
  assert.equal(prevBad.data.ready, false);
  assert.equal(prevBad.data.photoCount, 0);

  // 5. photos.upload (COS upload + updateSingleFieldAns + readback)
  const dirUpload = path.join(workDir, 'upload'); fs.mkdirSync(dirUpload); process.chdir(dirUpload);
  const mockUpload = makeMockContext(router);
  const upOut = await worker['photos.upload']({ target: { shId: '225' }, identity: { branchId: '0', adminId: '13163442108006400' }, args: { dir: photoDirOk } }, {}, mockUpload.context);
  assert.equal(upOut.executionBoundary, 'isolated');
  assert.equal(upOut.writeTracking, 'framework-broker');
  assert.equal(upOut.data.preview, false);
  assert.equal(upOut.data.verifiedCount, 1);
  assert.equal(mockUpload.artifacts.length, 1);

  // 6. photos.verify using upload report
  const dirVerify = path.join(workDir, 'verify'); fs.mkdirSync(dirVerify); process.chdir(dirVerify);
  const mockVerify = makeMockContext(router);
  const verOut = await worker['photos.verify']({ target: { shId: '225' }, identity: { branchId: '0', adminId: '13163442108006400' }, args: { reportFile: upOut.data.reportFile } }, {}, mockVerify.context);
  assert.equal(verOut.executionBoundary, 'isolated');
  assert.equal(verOut.data.totalCount, 1);
  assert.equal(verOut.data.verifiedCount, 1);
  assert.equal(mockVerify.artifacts.length, 1);
});
