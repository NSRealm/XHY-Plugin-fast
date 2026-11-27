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
const JOURNAL_MOD_DIR = path.join(ROOT, 'plugins/journal/module');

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

test('journal@2.0.0 passes framework static inspect and enforces least-privilege service grants (including upload)', async () => {
  const inspected = callFw('module', 'inspect', '--directory', JOURNAL_MOD_DIR);
  assert.equal(inspected.status, 'available');
  assert.equal(inspected.manifest.id, 'journal');
  assert.equal(inspected.manifest.version, '2.0.0');
  assert.deepEqual(
    inspected.manifest.requires.map(r => r.interface).sort(),
    ['xhy.admin.read/v1', 'xhy.admin.upload/v1', 'xhy.admin.write/v1', 'xhy.identity/v1']
  );
  assert.equal(inspected.manifest.operations.length, 5);
  for (const op of inspected.manifest.operations) {
    assert.equal(op.executor, 'isolated', 'op must be native isolated: ' + op.id);
    assert.equal(op.identityType, 'association');
  }

  const { inspect } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/registry/index.js')).href);
  const { compileProfile, assertOperationAllowed } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/composition/profile.js')).href);
  const { executionServices, checkIdentity, checkProvider } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/services/contracts.js')).href);
  const { frameworkDigest } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/runtime/framework.js')).href);

  const mod = inspect(JOURNAL_MOD_DIR);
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
    id: 'journal-readonly-test',
    platformProviders: [provider],
    modules: [{ id: 'journal', version: '2.0.0', allowEffects: ['externalRead'], config: { schemaVersion: 1 } }],
    bindings: {},
  }, [mod]);
  const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
  const listOp = mod.manifest.operations.find(o => o.id === 'list');
  const publishOp = mod.manifest.operations.find(o => o.id === 'publish');

  const readGrants = executionServices(mod.manifest, listOp, compiled.platformServices, identity, compiled.services);
  assert.deepEqual(readGrants.map(g => g.interface).sort(), ['xhy.admin.read/v1', 'xhy.identity/v1']);
  const writeGrants = executionServices(mod.manifest, publishOp, compiled.platformServices, identity, compiled.services);
  assert.deepEqual(writeGrants.map(g => g.interface).sort(), ['xhy.admin.read/v1', 'xhy.admin.upload/v1', 'xhy.admin.write/v1', 'xhy.identity/v1']);
  assert.throws(() => assertOperationAllowed(compiled.modules[0].operationPolicy, publishOp), { code: 'identityDenied' });
});

test('journal@2.0.0 native handlers execute list, categories, publish (dedupe + COS upload), edit, and delete without legacy CLI', async t => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-journal-native-'));
  const prevCwd = process.cwd();
  t.after(() => {
    process.chdir(prevCwd);
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const worker = await import(pathToFileURL(path.join(JOURNAL_MOD_DIR, 'worker.mjs')).href);
  const WHO = { shId: '225', branchId: '0', adminId: '6730324780572664537' };

  // Shared mock backend store
  const store = [
    {
      id: '9223372036854775801',
      title: '2026年第一期',
      publishTime: '2026-01-01 00:00:00',
      publishStatus: 0,
      tagId: '19053',
      tagName: '会刊',
      roleCode: 3,
      resourcePath: 'https://console.shanghuiyidisk.com/shy/225/journal/existing.pdf',
      thumbImg: 'https://console.shanghuiyidisk.com/shy/225/journal/existing.jpg',
      pdfImg: true,
    },
  ];

  // 1. list
  const dirList = path.join(workDir, 'list');
  fs.mkdirSync(dirList);
  process.chdir(dirList);
  const mockList = makeMockContext(async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    assert.equal(payload.path, '/periodical/getList');
    return { errno: 0, identity: WHO, data: { count: store.length, list: structuredClone(store), hasUnKnownTag: false } };
  });
  const listOut = await worker.list({ target: { shId: '225', branchId: '0' }, identity: { adminId: '6730324780572664537' } }, {}, mockList.context);
  assert.equal(listOut.executionBoundary, 'isolated');
  assert.equal(listOut.data.count, 1);
  assert.equal(listOut.data.list[0].id, '9223372036854775801');
  assert.equal(mockList.artifacts.length, 1);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(listOut.data.reportFile)).digest('hex'), listOut.data.reportSha256);

  // 2. categories
  const dirCat = path.join(workDir, 'categories');
  fs.mkdirSync(dirCat);
  process.chdir(dirCat);
  const mockCat = makeMockContext(async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    assert.equal(payload.path, '/classification/getList');
    assert.equal(payload.params.type, 4);
    return { errno: 0, identity: WHO, data: { list: [{ id: '19053', tagName: '会刊' }] } };
  });
  const catOut = await worker.categories({ target: { shId: '225' }, identity: { adminId: '6730324780572664537' } }, {}, mockCat.context);
  assert.equal(catOut.executionBoundary, 'isolated');
  assert.equal(catOut.data.categoryCount, 1);
  assert.deepEqual(catOut.data.categories, [{ id: '19053', tagName: '会刊' }]);
  assert.equal(mockCat.artifacts.length, 1);

  // 3. publish (dedupe skip when PDF filename already exists online)
  const dirSkip = path.join(workDir, 'publish-skip');
  fs.mkdirSync(dirSkip);
  process.chdir(dirSkip);
  const dupPdf = path.join(workDir, 'existing.pdf');
  fs.writeFileSync(dupPdf, '%PDF-1.4\n%%EOF\n');
  const mockSkip = makeMockContext(async (iface) => {
    if (iface === 'xhy.identity/v1') return WHO;
    if (iface === 'xhy.admin.read/v1') return { errno: 0, identity: WHO, data: { count: store.length, list: structuredClone(store) } };
    throw new Error('must not upload or write when PDF filename already exists');
  });
  const skipOut = await worker.publish({
    target: { shId: '225' }, identity: { adminId: '6730324780572664537' }, args: { file: dupPdf, publishStatus: 0 },
  }, {}, mockSkip.context);
  assert.equal(skipOut.createCount, 0);
  assert.equal(skipOut.writeCount, 0);
  assert.equal(mockSkip.artifacts.length, 1);

  // 4. publish (happy path with coverFile -> 2x COS upload + 1x addPeriodical + readback)
  const dirPub = path.join(workDir, 'publish-ok');
  fs.mkdirSync(dirPub);
  process.chdir(dirPub);
  const newPdf = path.join(workDir, '01_原生测试会刊.pdf');
  const newCover = path.join(workDir, '01_原生测试会刊.jpg');
  fs.writeFileSync(newPdf, '%PDF-1.4\n%native-journal\n%%EOF\n');
  fs.writeFileSync(newCover, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const newJournalId = '9223372036854775809';
  const mockPub = makeMockContext(async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    if (iface === 'xhy.admin.read/v1') return { errno: 0, identity: WHO, data: { count: store.length, list: structuredClone(store) } };
    if (iface === 'xhy.admin.upload/v1') {
      assert.equal(payload.kind, 'cos');
      assert.equal(payload.typeName, 'journal');
      const key = 'shy/225/journal/' + payload.fileName;
      return {
        kind: 'cos',
        url: 'https://console.shanghuiyidisk.com/' + key.split('/').map(encodeURIComponent).join('/'),
        key,
        fileName: payload.fileName,
        bytes: fs.statSync(payload.filePath).size,
        sha256: crypto.createHash('sha256').update(fs.readFileSync(payload.filePath)).digest('hex'),
        registered: true,
        identity: WHO,
      };
    }
    if (iface === 'xhy.admin.write/v1') {
      assert.equal(payload.path, '/periodical/addPeriodical');
      store.push({
        id: newJournalId,
        title: payload.params.title,
        publishTime: payload.params.publishTime,
        publishStatus: payload.params.publishStatus,
        tagId: payload.params.tagId || '',
        tagName: '会刊',
        roleCode: payload.params.roleCode,
        resourcePath: payload.params.resourcePath,
        thumbImg: payload.params.thumbImg,
        pdfImg: true,
      });
      return { errno: 0, identity: WHO, data: true };
    }
    throw new Error('unexpected call: ' + iface);
  });
  const pubOut = await worker.publish({
    target: { shId: '225' },
    identity: { adminId: '6730324780572664537' },
    args: { file: newPdf, coverFile: newCover, publishStatus: 0, tagId: '19053' },
  }, {}, mockPub.context);
  assert.equal(pubOut.executionBoundary, 'isolated');
  assert.equal(pubOut.writeTracking, 'framework-broker');
  assert.equal(pubOut.createCount, 1);
  assert.equal(pubOut.writeCount, 3);
  assert.equal(pubOut.results[0].status, 'created-and-verified');
  assert.equal(pubOut.results[0].journal.id, newJournalId);
  assert.equal(mockPub.artifacts.length, 1);

  // 5. edit + readback
  const dirEdit = path.join(workDir, 'edit');
  fs.mkdirSync(dirEdit);
  process.chdir(dirEdit);
  const mockEdit = makeMockContext(async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    if (iface === 'xhy.admin.read/v1') return { errno: 0, identity: WHO, data: { count: store.length, list: structuredClone(store) } };
    assert.equal(iface, 'xhy.admin.write/v1');
    assert.equal(payload.path, '/periodical/updatePeriodical');
    const row = store.find(r => r.id === payload.params.id);
    row.title = payload.params.title;
    row.publishStatus = payload.params.publishStatus;
    return { errno: 0, identity: WHO, data: true };
  });
  const editOut = await worker.edit({
    target: { shId: '225' }, identity: { adminId: '6730324780572664537' }, args: { id: newJournalId, title: '原生测试会刊-已改名', publishStatus: 0 },
  }, {}, mockEdit.context);
  assert.equal(editOut.before.title, '原生测试会刊');
  assert.equal(editOut.after.title, '原生测试会刊-已改名');
  assert.equal(mockEdit.artifacts.length, 1);

  // 6. delete + readback
  const dirDel = path.join(workDir, 'delete');
  fs.mkdirSync(dirDel);
  process.chdir(dirDel);
  const mockDel = makeMockContext(async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    if (iface === 'xhy.admin.read/v1') return { errno: 0, identity: WHO, data: { count: store.length, list: structuredClone(store) } };
    assert.equal(iface, 'xhy.admin.write/v1');
    assert.equal(payload.path, '/periodical/deletePeriodical');
    const idx = store.findIndex(r => r.id === payload.params.id);
    store.splice(idx, 1);
    return { errno: 0, identity: WHO, data: true };
  });
  const delOut = await worker.delete({
    target: { shId: '225' }, identity: { adminId: '6730324780572664537' }, args: { id: newJournalId },
  }, {}, mockDel.context);
  assert.equal(delOut.deletedId, newJournalId);
  assert.equal(delOut.finalCount, 1);
  assert.equal(mockDel.artifacts.length, 1);

  // 7. Identity mismatch rejected before any read/write
  await assert.rejects(
    () => worker.list({ target: { shId: '999' }, identity: { adminId: '6730324780572664537' } }, {}, mockList.context),
    /冻结服务身份与输入目标\/身份不一致/
  );
});
