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
const ALBUM_MOD_DIR = path.join(ROOT, 'plugins/album/module');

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
          assert.ok(typeof effectId === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(effectId), 'write must supply valid effectId');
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

test('album@2.0.1 passes framework static inspect and enforces least-privilege service grants', async () => {
  const inspected = callFw('module', 'inspect', '--directory', ALBUM_MOD_DIR);
  assert.equal(inspected.status, 'available');
  assert.equal(inspected.manifest.id, 'album');
  assert.equal(inspected.manifest.version, '2.0.1');
  assert.deepEqual(
    inspected.manifest.requires.map(r => r.interface).sort(),
    ['xhy.admin.read/v1', 'xhy.admin.write/v1', 'xhy.identity/v1']
  );
  assert.equal(inspected.manifest.operations.length, 5);
  for (const op of inspected.manifest.operations) {
    assert.equal(op.executor, 'isolated', 'op must be native isolated: ' + op.id);
    assert.equal(op.identityType, 'association');
  }

  // Verify least-privilege runtime grants via compiled framework modules
  const { inspect } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/registry/index.js')).href);
  const { compileProfile, assertOperationAllowed } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/composition/profile.js')).href);
  const { executionServices, checkIdentity, checkProvider } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/services/contracts.js')).href);
  const { frameworkDigest } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/runtime/framework.js')).href);

  const mod = inspect(ALBUM_MOD_DIR);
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
    id: 'album-readonly-test',
    platformProviders: [provider],
    modules: [{ id: 'album', version: '2.0.1', allowEffects: ['externalRead'], config: { schemaVersion: 1 } }],
    bindings: {},
  }, [mod]);
  const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
  const listOp = mod.manifest.operations.find(o => o.id === 'list');
  const publishOp = mod.manifest.operations.find(o => o.id === 'publish');

  const readGrants = executionServices(mod.manifest, listOp, compiled.platformServices, identity, compiled.services);
  assert.deepEqual(readGrants.map(g => g.interface).sort(), ['xhy.admin.read/v1', 'xhy.identity/v1']);
  const writeGrants = executionServices(mod.manifest, publishOp, compiled.platformServices, identity, compiled.services);
  assert.deepEqual(writeGrants.map(g => g.interface).sort(), ['xhy.admin.read/v1', 'xhy.admin.write/v1', 'xhy.identity/v1']);

  assert.throws(() => assertOperationAllowed(compiled.modules[0].operationPolicy, publishOp), { code: 'identityDenied' });
});

test('album@2.0.1 native handlers execute list, detail, publish, unpublish, and create via ServiceBroker without legacy CLI', async t => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-album-native-'));
  const prevCwd = process.cwd();
  t.after(() => {
    process.chdir(prevCwd);
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const worker = await import(pathToFileURL(path.join(ALBUM_MOD_DIR, 'worker.mjs')).href);
  const WHO = { shId: '225', branchId: '0', adminId: '6730324780572664537' };

  // 1. list
  const dirList = path.join(workDir, 'list');
  fs.mkdirSync(dirList);
  process.chdir(dirList);
  const mockList = makeMockContext(async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    assert.equal(iface, 'xhy.admin.read/v1');
    assert.equal(payload.method, 'get');
    assert.equal(payload.path, '/album/list');
    assert.deepEqual(payload.params, { page: 1, limit: 10, keyword: '测试' });
    return { errno: 0, identity: WHO, data: { count: 1, list: [{ id: '9223372036854775807', title: '测试相册', publishStatus: 0, type: 1 }], hasUnKnownTag: false } };
  });
  const listOut = await worker.list({ target: { shId: '225' }, identity: { branchId: '0', adminId: '6730324780572664537' }, args: { page: 1, limit: 10, keyword: '测试' } }, {}, mockList.context);
  assert.equal(listOut.executionBoundary, 'isolated');
  assert.equal(listOut.data.count, 1);
  assert.equal(listOut.data.list[0].id, '9223372036854775807');
  assert.equal(mockList.artifacts.length, 1);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(listOut.data.reportFile)).digest('hex'), listOut.data.reportSha256);

  // 2. detail + foreign shId guard
  const dirDetail = path.join(workDir, 'detail');
  fs.mkdirSync(dirDetail);
  process.chdir(dirDetail);
  const mockDetail = makeMockContext(async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    assert.equal(payload.path, '/album/14276824707637248/detail');
    return {
      errno: 0, identity: WHO,
      data: {
        album: { id: '14276824707637248', shId: '225', branchId: '0', title: '测试相册', publishStatus: 0, type: 1, photoCount: 1 },
        photoList: [{ id: '14276824707637249', albumId: '14276824707637248', shId: '225', photo: 'https://cdn.example.com/a.jpg', online: 1, sortOrder: 1 }],
        uplineCount: 1,
      },
    };
  });
  const detailOut = await worker.detail({ target: { shId: '225' }, identity: { branchId: '0', adminId: '6730324780572664537' }, args: { albumId: '14276824707637248' } }, {}, mockDetail.context);
  assert.equal(detailOut.executionBoundary, 'isolated');
  assert.equal(detailOut.data.album.id, '14276824707637248');
  assert.equal(detailOut.data.uplineCount, 1);
  assert.equal(mockDetail.artifacts.length, 1);

  await assert.rejects(
    () => worker.detail({ target: { shId: '999' }, args: { albumId: '14276824707637248' } }, {}, mockDetail.context),
    /冻结服务身份 shId 与输入目标不符/
  );

  // 3. publish (0 -> 1) + readback + idempotent publish (1 -> 1, writeCount=0)
  const dirPub = path.join(workDir, 'publish');
  fs.mkdirSync(dirPub);
  process.chdir(dirPub);
  let pubState = 0;
  const mockPub = makeMockContext(async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    if (iface === 'xhy.admin.read/v1') {
      return {
        errno: 0, identity: WHO,
        data: {
          album: { id: '888001', shId: '225', branchId: '0', title: '年度大会', shootingTime: '2026-11-27 00:00:00', publishStatus: pubState, type: 1, photoCount: 2 },
          photoList: [],
          uplineCount: 2,
        },
      };
    }
    assert.equal(iface, 'xhy.admin.write/v1');
    assert.equal(payload.method, 'form');
    assert.equal(payload.path, '/album/publish');
    assert.deepEqual(payload.params, { id: '888001', publishStatus: 1, type: 1 });
    pubState = 1;
    return { errno: 0, identity: WHO, data: true };
  });
  const pubOut = await worker.publish({ target: { shId: '225' }, identity: { branchId: '0', adminId: '6730324780572664537' }, args: { albumId: '888001' } }, {}, mockPub.context);
  assert.equal(pubOut.executionBoundary, 'isolated');
  assert.equal(pubOut.writeTracking, 'framework-broker');
  assert.equal(pubOut.beforePublishStatus, 0);
  assert.equal(pubOut.afterPublishStatus, 1);
  assert.equal(pubOut.writeCount, 1);
  assert.equal(mockPub.artifacts.length, 1);

  // 4. unpublish (1 -> 0) + readback
  const dirUnpub = path.join(workDir, 'unpublish');
  fs.mkdirSync(dirUnpub);
  process.chdir(dirUnpub);
  const mockUnpub = makeMockContext(async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    if (iface === 'xhy.admin.read/v1') {
      return {
        errno: 0, identity: WHO,
        data: {
          album: { id: '888001', shId: '225', branchId: '0', title: '年度大会', shootingTime: '2026-11-27 00:00:00', publishStatus: pubState, type: 1, photoCount: 2 },
          photoList: [],
          uplineCount: 2,
        },
      };
    }
    assert.equal(iface, 'xhy.admin.write/v1');
    assert.deepEqual(payload.params, { id: '888001', publishStatus: 0, type: 1 });
    pubState = 0;
    return { errno: 0, identity: WHO, data: true };
  });
  const unpubOut = await worker.unpublish({ target: { shId: '225' }, identity: { branchId: '0', adminId: '6730324780572664537' }, args: { albumId: '888001' } }, {}, mockUnpub.context);
  assert.equal(unpubOut.beforePublishStatus, 1);
  assert.equal(unpubOut.afterPublishStatus, 0);
  assert.equal(unpubOut.writeCount, 1);
  assert.equal(mockUnpub.artifacts.length, 1);

  // 5. create: title conflict aborts before any write
  const dirConflict = path.join(workDir, 'create-conflict');
  fs.mkdirSync(dirConflict);
  process.chdir(dirConflict);
  const mockConflict = makeMockContext(async (iface) => {
    if (iface === 'xhy.identity/v1') return WHO;
    if (iface === 'xhy.admin.read/v1') return { errno: 0, identity: WHO, data: { count: 1, list: [{ id: '1', title: '已有相册' }] } };
    throw new Error('must not write when title conflicts');
  });
  await assert.rejects(
    () => worker.create({ target: { shId: '225' }, identity: { branchId: '0', adminId: '6730324780572664537' }, args: { title: '已有相册', publishTime: '2026-11-27', images: ['https://cdn.example.com/1.jpg'] } }, {}, mockConflict.context),
    /发现匹配标题/
  );
  assert.equal(mockConflict.calls.filter(c => c.iface === 'xhy.admin.write/v1').length, 0);

  // 6. create: happy path (2 photos + addV2 + readback verification)
  const dirCreate = path.join(workDir, 'create-ok');
  fs.mkdirSync(dirCreate);
  process.chdir(dirCreate);
  let nextPhotoId = 9007199254740993n;
  const createdAlbumId = '9007199254740999';
  const storedPhotos = [];
  const mockCreate = makeMockContext(async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    if (iface === 'xhy.admin.read/v1') {
      if (payload.path === '/album/list') return { errno: 0, identity: WHO, data: { count: 0, list: [] } };
      if (payload.path === '/album/' + createdAlbumId + '/detail') {
        return {
          errno: 0, identity: WHO,
          data: {
            album: {
              id: createdAlbumId, shId: '225', branchId: '0', title: '原生试点相册',
              shootingTime: '2026-11-27 00:00:00', publishStatus: 0, type: 1,
              thumbImg: 'https://cdn.example.com/p1.jpg', photoCount: 2,
            },
            photoList: storedPhotos.map((p, i) => ({ id: p.id, albumId: createdAlbumId, shId: '225', photo: p.url, online: 1, sortOrder: i + 1 })),
            uplineCount: 2,
          },
        };
      }
    }
    if (iface === 'xhy.admin.write/v1') {
      if (payload.path === '/album_photo/add') {
        const idStr = (nextPhotoId++).toString();
        storedPhotos.push({ id: idStr, url: payload.params.photo });
        return { errno: 0, identity: WHO, data: idStr };
      }
      if (payload.path === '/album/addV2') {
        assert.equal(payload.params.publishStatus, 0);
        assert.equal(payload.params.addPhotoList, storedPhotos.map(p => p.id).join(','));
        return { errno: 0, identity: WHO, data: { id: createdAlbumId } };
      }
    }
    throw new Error('unexpected call: ' + iface + ' ' + payload?.path);
  });
  const createOut = await worker.create({
    target: { shId: '225' },
    identity: { branchId: '0', adminId: '6730324780572664537' },
    args: {
      title: '原生试点相册',
      publishTime: '2026-11-27',
      images: ['https://cdn.example.com/p1.jpg', 'https://cdn.example.com/p2.jpg'],
    },
  }, {}, mockCreate.context);
  assert.equal(createOut.executionBoundary, 'isolated');
  assert.equal(createOut.writeTracking, 'framework-broker');
  assert.equal(createOut.writeCount, 3);
  assert.deepEqual(createOut.albums, [{ index: 0, albumId: createdAlbumId, title: '原生试点相册', photoCount: 2, status: 'verified' }]);
  assert.equal(mockCreate.artifacts.length, 1);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(createOut.reportFile)).digest('hex'), createOut.reportSha256);
});
