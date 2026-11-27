'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const Ajv = require('ajv/dist/2020').default;
const { createInstalledActivityRunner } = require('./helpers/activity-native-runner.cjs');

const root = path.resolve(__dirname, '..');
const moduleDir = path.join(root, 'plugins/activity/module');
const manifest = JSON.parse(fs.readFileSync(path.join(moduleDir, 'module.json'), 'utf8'));
const ajv = new Ajv({ allErrors: true, strict: false });

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

test('activity@2.0.0 manifest is pure native isolated with zero child_process imports, installs cleanly, and enforces least-privilege', async () => {
  assert.equal(manifest.id, 'activity');
  assert.equal(manifest.version, '2.0.0');
  assert.equal(manifest.operations.length, 54);
  assert.deepEqual(
    manifest.requires.map(r => r.interface),
    ['xhy.identity/v1', 'xhy.admin.read/v1', 'xhy.admin.write/v1']
  );

  let readCount = 0;
  let writeCount = 0;
  for (const op of manifest.operations) {
    assert.equal(op.executor, 'isolated', `${op.id} must be isolated`);
    if (op.effect === 'externalWrite') writeCount += 1;
    else readCount += 1;
    const outSchema = JSON.parse(fs.readFileSync(path.join(moduleDir, op.outputSchema), 'utf8'));
    assert.equal(outSchema.properties.executionBoundary.const, 'isolated', `${op.id} output executionBoundary`);
    if (op.effect === 'externalWrite') {
      assert.equal(outSchema.properties.writeTracking.const, 'framework-broker', `${op.id} output writeTracking`);
    }
  }
  assert.equal(readCount, 29);
  assert.equal(writeCount, 25);

  // Zero child_process or external non-node dependencies in any module file
  for (const file of walkFiles(moduleDir)) {
    if (!file.endsWith('.mjs') && !file.endsWith('.cjs')) continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(/\bnode:child_process\b|\bchild_process\b/.test(text), false, `unexpected child_process in ${file}`);
    assert.equal(/require\(['"]ajv|require\(['"]lossless-json|from ['"]ajv|from ['"]lossless-json/.test(text), false, `unexpected external npm dep in ${file}`);
  }

  // Real ModuleStore.install + least-privilege executionServices check across all 54 ops
  const { ModuleStore } = await import(pathToFileURL(path.join(root, 'framework/dist/packages/registry/store.js')).href);
  const { inspect } = await import(pathToFileURL(path.join(root, 'framework/dist/packages/registry/index.js')).href);
  const { compileProfile, assertOperationAllowed } = await import(pathToFileURL(path.join(root, 'framework/dist/packages/composition/profile.js')).href);
  const { executionServices, checkIdentity, checkProvider } = await import(pathToFileURL(path.join(root, 'framework/dist/packages/services/contracts.js')).href);
  const { frameworkDigest } = await import(pathToFileURL(path.join(root, 'framework/dist/packages/runtime/framework.js')).href);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-native-store-'));
  try {
    const store = new ModuleStore(path.join(tmp, 'store'));
    store.initialize();
    const installed = store.install(moduleDir);
    assert.equal(installed.id, 'activity');
    assert.equal(installed.version, '2.0.0');
    const resolved = store.resolve({ id: installed.id, version: installed.version, recordDigest: installed.recordDigest });
    const modInfo = inspect(path.join(tmp, 'store', 'packages', resolved.recordDigest, 'package'));

    const provider = checkProvider({
      id: 'xhy-admin-prod',
      kind: 'xhy-admin',
      origin: 'https://www.shanghuiyi.com',
      sessionDir: path.join(tmp, 'fake-sessions'),
      protectScript: path.join(root, 'protect.ps1'),
      frameworkDigest: frameworkDigest(),
    });
    const fullProfile = compileProfile({
      schemaVersion: 1,
      id: 'activity-full',
      platformProviders: [provider],
      modules: [{ id: 'activity', version: '2.0.0', allowEffects: ['externalRead', 'externalWrite'], config: { schemaVersion: 1 } }],
      bindings: {},
    }, [modInfo]);
    const roProfile = compileProfile({
      schemaVersion: 1,
      id: 'activity-ro',
      platformProviders: [provider],
      modules: [{ id: 'activity', version: '2.0.0', allowEffects: ['externalRead'], config: { schemaVersion: 1 } }],
      bindings: {},
    }, [modInfo]);

    const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
    for (const op of modInfo.manifest.operations) {
      const granted = executionServices(modInfo.manifest, op, fullProfile.platformServices, identity, fullProfile.services)
        .map(s => s.interface).sort();
      if (op.effect === 'externalRead') {
        assert.deepEqual(granted, ['xhy.admin.read/v1', 'xhy.identity/v1'], `${op.id} read op must not get write`);
        assertOperationAllowed(roProfile.modules[0].operationPolicy, op);
      } else {
        assert.deepEqual(granted, ['xhy.admin.read/v1', 'xhy.admin.write/v1', 'xhy.identity/v1'], `${op.id} write op services`);
        assert.throws(() => assertOperationAllowed(roProfile.modules[0].operationPolicy, op), { code: 'identityDenied' });
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('activity@2.0.0 all 9 core ops + single note update run end-to-end through installed ModuleStore and real ServiceBroker', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-core-native-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runner = await createInstalledActivityRunner(dir);

  const shId = '225';
  const branchId = '0';
  const adminId = '6730324780572664537';
  const session = { schema: 1, shId, branchId, adminId, token: 'mock-activity-token-123', zToken: 'mock-activity-z-123', version: '5.10.0' };
  const baseSel = { target: { shId, branchId }, identity: { adminId } };
  const noteSel = { target: { shId }, identity: { branchId, adminId } };

  const activities = new Map([
    ['9223372036854775801', {
      id: '9223372036854775801', shId, title: '原生测试活动', activityType: 1,
      publishStatus: 0, auditStatus: 1,
      activityStartTime: '2026-12-01 09:00:00', activityEndTime: '2026-12-01 18:00:00',
      activityAddress: '测试会场',
      tencentMeeting: { id: 'm1' }, activityLive: { open: false }, activityJump: { jumpType: 1 },
    }],
  ]);
  const participants = new Map([
    ['9223372036854775901', {
      id: '9223372036854775901', shId, activityId: '9223372036854775801',
      userId: '888888', username: '张三', mobile: '13800000001',
      registrationStatus: 1, checkStatus: 0, adminNote: '旧备注', registrationTime: '2026-11-27 09:00:00',
    }],
  ]);

  let nextActId = 9223372036854775802n;
  const seenWrites = [];
  const transport = {
    loadSession: () => session,
    async fetcher(url, init) {
      const u = new URL(url);
      const p = u.pathname;
      const ok = data => ({ ok: true, status: 200, text: async () => JSON.stringify({ errno: 0, data }) });
      const err = (errno, errmsg) => ({ ok: true, status: 200, text: async () => JSON.stringify({ errno, errmsg, data: null }) });

      if (p === '/admin/activity/list') {
        const list = [...activities.values()];
        return ok({ total: list.length, list });
      }
      const detailMatch = /^\/admin\/activity\/(\d+)\/detailV3$/.exec(p);
      if (detailMatch) {
        const act = activities.get(detailMatch[1]);
        if (!act) return err(404, '活动不存在');
        return ok({ activity: act, signUpInfo: { id: '777777' } });
      }
      if (p === '/admin/activity_user/number') {
        return ok({ registrationNum: participants.size, checkNum: 0 });
      }
      if (p === '/admin/activity_user/list') {
        const body = JSON.parse(init.body);
        const list = [...participants.values()].filter(r => r.activityId === String(body.activityId));
        return ok({ total: list.length, list });
      }
      if (p === '/admin/activity/add_v3') {
        const body = JSON.parse(init.body);
        const newId = String(nextActId++);
        activities.set(newId, { id: newId, shId, title: body.title, activityType: 1, activityAddress: body.activityAddress });
        seenWrites.push(p);
        return ok({ id: newId });
      }
      if (p === '/admin/activity/update') {
        const body = JSON.parse(init.body);
        assert.equal('tencentMeeting' in body, false);
        assert.equal('activityLive' in body, false);
        assert.equal('activityJump' in body, false);
        const cur = activities.get(String(body.id));
        cur.title = body.title;
        seenWrites.push(p);
        return ok(null);
      }
      const delMatch = /^\/admin\/activity\/(\d+)\/delete$/.exec(p);
      if (delMatch) {
        activities.delete(delMatch[1]);
        seenWrites.push(p);
        return ok(null);
      }
      if (p === '/admin/activity_user/updateCheckStatus') {
        const body = Object.fromEntries(new URLSearchParams(init.body));
        const row = participants.get(body.id);
        row.checkStatus = Number(body.checkStatus);
        seenWrites.push(p);
        return ok(null);
      }
      if (p === '/admin/activity_user/updateNote') {
        const body = Object.fromEntries(new URLSearchParams(init.body));
        const row = participants.get(body.id);
        row.adminNote = body.note;
        seenWrites.push(p);
        return ok(null);
      }
      if (p === '/admin/activity_user/exportActivityUserList') {
        seenWrites.push(p);
        return ok({ taskId: 'exp-1' });
      }
      assert.fail('unexpected path: ' + p);
    },
  };

  // 1. list
  const listRes = await runner.runOperation('list', { ...baseSel, args: { page: 1, limit: 10 } }, transport);
  assert.equal(listRes.output.data.total, 1);
  assert.equal(listRes.output.data.rows[0].id, '9223372036854775801');

  // 2. detail
  const detailRes = await runner.runOperation('detail', { ...baseSel, args: { id: '9223372036854775801' } }, transport);
  assert.equal(detailRes.output.data.title, '原生测试活动');
  assert.equal(detailRes.output.data.signUpInfoId, '777777');

  // 3. stats
  const statsRes = await runner.runOperation('stats', { ...baseSel, args: { activityId: '9223372036854775801' } }, transport);
  assert.equal(statsRes.output.data.stats.registrationNum, 1);

  // 4. participants.list
  const partRes = await runner.runOperation('participants.list', {
    ...baseSel, args: { activityId: '9223372036854775801', page: 1, size: 20 },
  }, transport);
  assert.equal(partRes.output.data.total, 1);
  assert.equal(partRes.output.data.rows[0].id, '9223372036854775901');

  // 5. create
  const createRes = await runner.runOperation('create', {
    ...baseSel,
    args: {
      title: '新建原生测试活动',
      activityAddress: '测试地址',
      activityStartTime: '2026-12-10 09:00:00',
      activityEndTime: '2026-12-10 18:00:00',
      classificationId: '1',
    },
  }, transport);
  const createdId = createRes.output.data.id;
  assert.equal(createdId, '9223372036854775802');
  assert.equal(createRes.output.writeTracking, 'framework-broker');

  // 6. update
  const updateRes = await runner.runOperation('update', {
    ...baseSel,
    args: { id: createdId, title: '改名后的原生测试活动' },
  }, transport);
  assert.equal(updateRes.output.data.beforeTitle, '新建原生测试活动');
  assert.equal(updateRes.output.data.title, '改名后的原生测试活动');

  // 7. remove
  const removeRes = await runner.runOperation('remove', {
    ...baseSel,
    args: { id: createdId, confirmId: createdId },
  }, transport);
  assert.equal(removeRes.output.data.removed, true);
  assert.equal(activities.has(createdId), false);

  // 8. checkin.update
  const checkinRes = await runner.runOperation('checkin.update', {
    ...baseSel,
    args: { activityId: '9223372036854775801', id: '9223372036854775901', checkStatus: 1 },
  }, transport);
  assert.equal(checkinRes.output.data.beforeCheckStatus, 0);
  assert.equal(checkinRes.output.data.afterCheckStatus, 1);

  // 9. registrations.export
  const exportRes = await runner.runOperation('registrations.export', {
    ...baseSel,
    args: { activityId: '9223372036854775801' },
  }, transport);
  assert.equal(exportRes.output.data.accepted, true);

  // 10. registration.note.update (single)
  const noteRes = await runner.runOperation('registration.note.update', {
    ...noteSel,
    args: {
      activityId: '9223372036854775801',
      registrationId: '9223372036854775901',
      expectedNote: '旧备注',
      note: '新备注',
    },
  }, transport);
  assert.equal(noteRes.output.data.verified, true);
  assert.equal(
    crypto.createHash('sha256').update(fs.readFileSync(noteRes.output.data.reportFile)).digest('hex'),
    noteRes.output.data.reportSha256
  );

  assert.equal(seenWrites.length, 6);
});
