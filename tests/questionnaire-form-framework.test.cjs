'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const FW_CLI = path.join(ROOT, 'framework/dist/apps/cli/main.js');
const Q_MOD_DIR = path.join(ROOT, 'plugins/questionnaire/module');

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

test('questionnaire@2.0.0 passes framework static inspect and enforces least-privilege service grants across all 14 ops', async () => {
  const inspected = callFw('module', 'inspect', '--directory', Q_MOD_DIR);
  assert.equal(inspected.status, 'available');
  assert.equal(inspected.manifest.id, 'questionnaire');
  assert.equal(inspected.manifest.version, '2.0.0');
  assert.deepEqual(
    inspected.manifest.requires.map(r => r.interface).sort(),
    ['xhy.admin.read/v1', 'xhy.admin.write/v1', 'xhy.identity/v1']
  );
  assert.equal(inspected.manifest.operations.length, 14);
  for (const op of inspected.manifest.operations) {
    assert.equal(op.executor, 'isolated', 'op must be native isolated: ' + op.id);
    assert.equal(op.identityType, 'association');
  }

  const { inspect } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/registry/index.js')).href);
  const { compileProfile, assertOperationAllowed } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/composition/profile.js')).href);
  const { executionServices, checkIdentity, checkProvider } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/services/contracts.js')).href);
  const { frameworkDigest } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/runtime/framework.js')).href);

  const mod = inspect(Q_MOD_DIR);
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
    id: 'questionnaire-readonly-test',
    platformProviders: [provider],
    modules: [{ id: 'questionnaire', version: '2.0.0', allowEffects: ['externalRead'], config: { schemaVersion: 1 } }],
    bindings: {},
  }, [mod]);
  const identity = checkIdentity({ kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' });
  const readOp = mod.manifest.operations.find(o => o.id === 'form.answers');
  const writeOp = mod.manifest.operations.find(o => o.id === 'form.save');

  assert.deepEqual(executionServices(mod.manifest, readOp, compiled.platformServices, identity, compiled.services).map(g => g.interface).sort(), ['xhy.admin.read/v1', 'xhy.identity/v1']);
  assert.deepEqual(executionServices(mod.manifest, writeOp, compiled.platformServices, identity, compiled.services).map(g => g.interface).sort(), ['xhy.admin.read/v1', 'xhy.admin.write/v1', 'xhy.identity/v1']);
  assert.throws(() => assertOperationAllowed(compiled.modules[0].operationPolicy, writeOp), { code: 'identityDenied' });
});

test('questionnaire@2.0.0 executes all 14 native handlers via ServiceBroker without legacy CLI', async t => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-q-native-'));
  const prevCwd = process.cwd();
  t.after(() => {
    process.chdir(prevCwd);
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  const worker = await import(pathToFileURL(path.join(Q_MOD_DIR, 'worker.mjs')).href);
  const WHO = { shId: '225', branchId: '0', adminId: '6730324780572664537' };
  const FORM_ID = '90071992547410010';
  const PAGE_ID = '90071992547410020';
  const FIELD_1 = '90071992547410030';
  const OPT_1 = '90071992547410031';
  const FIELD_NEW = '90071992547410041';

  const questionnaires = new Map();
  let nextQId = 90071992547420001n;
  const fields = [
    {
      id: FIELD_1, shId: '225', formId: FORM_ID, pageId: PAGE_ID, paramType: 'radio',
      fieldName: '单选原题', questionTitle: '单选原题', refId: '-1', required: false,
      canExport: true, onShow: 1, editable: true, sortOrder: 1, fullTips: '保留',
      formParamLimit: {}, option: [{ id: OPT_1, t: '原选项', j: 3 }],
    },
  ];

  const router = async (iface, payload) => {
    if (iface === 'xhy.identity/v1') return WHO;
    if (iface === 'xhy.admin.read/v1') {
      if (payload.path === '/questionnaire/questionnaireList') {
        const list = [...questionnaires.values()].filter(q => !payload.params.title || q.title.includes(payload.params.title));
        return { errno: 0, identity: WHO, data: { count: list.length, list } };
      }
      if (payload.path === '/questionnaire/questionnaireDetail') {
        const q = questionnaires.get(String(payload.params.id));
        if (!q) throw new Error('问卷不存在');
        return { errno: 0, identity: WHO, data: { ...q } };
      }
      if (payload.path === '/form/pageWithAnswer') {
        return { errno: 0, identity: WHO, data: [{ id: PAGE_ID, shId: '225', formId: FORM_ID, pageName: '第一页', pageFieldAnswers: [{ fields: structuredClone(fields) }] }] };
      }
      if (payload.path === '/questionnaire/getUserListByQuestionnaireId') {
        return { errno: 0, identity: WHO, data: { count: 2, list: [{ recordId: '90071992547419999', questionnaireId: payload.params.questionnaireId, shId: '225', answer: 'synthetic answer' }] } };
      }
      if (payload.path === '/form/answerStat') {
        return { errno: 0, identity: WHO, data: [{ fieldId: FIELD_1, total: 2 }] };
      }
    }
    if (iface === 'xhy.admin.write/v1') {
      if (payload.path === '/questionnaire/addQuestionnaire') {
        const id = (nextQId++).toString();
        questionnaires.set(id, { id, shId: '225', title: payload.params.title, publishStatus: 0, type: 0, formId: FORM_ID, updateTime: '2026-11-27 10:00:00' });
        return { errno: 0, identity: WHO, data: id };
      }
      if (payload.path === '/questionnaire/updateQuestionnaire') {
        const q = questionnaires.get(String(payload.params.id));
        q.title = payload.params.title;
        return { errno: 0, identity: WHO, data: true };
      }
      if (payload.path === '/questionnaire/publish') {
        const q = questionnaires.get(String(payload.params.id));
        q.publishStatus = Number(payload.params.publishStatus);
        return { errno: 0, identity: WHO, data: true };
      }
      if (payload.path === '/questionnaire/copyQuestionnaire') {
        const id = (nextQId++).toString();
        questionnaires.set(id, { id, shId: '225', title: payload.params.newQuestionnaireName, publishStatus: 0, type: 0, formId: FORM_ID, updateTime: '2026-11-27 10:01:00' });
        return { errno: 0, identity: WHO, data: { id } };
      }
      if (payload.path.endsWith('/questionnaireDelete')) {
        const id = payload.path.split('/')[2];
        questionnaires.delete(id);
        return { errno: 0, identity: WHO, data: true };
      }
      if (payload.path === '/form/isRequired') {
        const f = fields.find(x => x.id === String(payload.params.id));
        f.required = payload.params.required === '1';
        return { errno: 0, identity: WHO, data: true };
      }
      if (payload.path === '/form/move') {
        const f = fields.find(x => x.id === String(payload.params.id));
        f.sortOrder = Number(payload.params.sortOrder);
        return { errno: 0, identity: WHO, data: true };
      }
      if (payload.path === '/form/save') {
        const p = payload.params;
        if (p.id === undefined) {
          const added = { ...structuredClone(p), id: FIELD_NEW, option: (p.option || []).map((o, idx) => ({ ...o, id: String(90071992547410050n + BigInt(idx)) })) };
          fields.push(added);
          return { errno: 0, identity: WHO, data: FIELD_NEW };
        }
        const idx = fields.findIndex(x => x.id === String(p.id));
        fields[idx] = { ...fields[idx], ...structuredClone(p), option: (p.option || []).map((o, i) => ({ ...o, id: o.id ?? String(90071992547410060n + BigInt(i)) })) };
        return { errno: 0, identity: WHO, data: p.id };
      }
      if (payload.path === '/questionnaire/exportCommitRecordWithSearch') {
        return { errno: 0, identity: WHO, data: { taskCode: 'exp-1' } };
      }
    }
    throw new Error('unexpected call: ' + iface + ' ' + payload?.path);
  };

  const base = { target: { shId: '225', branchId: '0' }, identity: { adminId: '6730324780572664537' } };
  const runOp = async (name, opId, args) => {
    const dir = path.join(workDir, name);
    fs.mkdirSync(dir);
    process.chdir(dir);
    const mock = makeMockContext(router);
    const out = await worker[opId]({ ...base, args }, {}, mock.context);
    assert.equal(out.executionBoundary, 'isolated', opId);
    assert.equal(mock.artifacts.length, 1, opId);
    assert.equal(crypto.createHash('sha256').update(fs.readFileSync(out.data.reportFile)).digest('hex'), out.data.reportSha256, opId);
    return out;
  };

  // 1. create
  const created = await runOp('create', 'create', { title: '原生问卷试点' });
  const qId = created.data.id;
  assert.equal(created.writeTracking, 'framework-broker');
  assert.equal(created.data.publishStatus, '0');

  // 2. list
  const listed = await runOp('list', 'list', { page: 1, limit: 20, title: '原生问卷' });
  assert.equal(listed.data.count, 1);
  assert.equal(listed.data.rows[0].id, qId);

  // 3. detail
  const det = await runOp('detail', 'detail', { id: qId });
  assert.equal(det.data.formId, FORM_ID);

  // 4. questions.inspect
  const qs = await runOp('questions', 'questions.inspect', { formId: FORM_ID });
  assert.equal(qs.data.pageCount, 1);
  assert.equal(qs.data.fieldCount, 1);

  // 5. update
  const upd = await runOp('update', 'update', { id: qId, title: '原生问卷已改名' });
  assert.equal(upd.data.beforeTitle, '原生问卷试点');
  assert.equal(upd.data.afterTitle, '原生问卷已改名');

  // 6. publish
  const pub = await runOp('publish', 'publish', { id: qId, publishStatus: 1 });
  assert.equal(pub.data.publishStatus, '1');

  // 7. field.required
  const req = await runOp('req', 'field.required', { formId: FORM_ID, fieldId: FIELD_1, required: 1 });
  assert.equal(req.data.beforeRequired, false);
  assert.equal(req.data.afterRequired, true);

  // 8. field.sort
  const sort = await runOp('sort', 'field.sort', { formId: FORM_ID, fieldId: FIELD_1, sortOrder: 2 });
  assert.equal(sort.data.beforeSortOrder, 1);
  assert.equal(sort.data.afterSortOrder, 2);

  // 9. form.save (create + edit preserving option metadata & fullTips)
  const fCreate = await runOp('fcreate', 'form.save', { questionnaireId: qId, mode: 'create', pageId: PAGE_ID, paramType: 'radio', fieldName: '新题', options: [{ t: '甲' }, { t: '乙' }] });
  assert.equal(fCreate.data.mode, 'create');
  assert.equal(fCreate.data.fieldId, FIELD_NEW);
  const fEdit = await runOp('fedit', 'form.save', { questionnaireId: qId, mode: 'edit', pageId: PAGE_ID, fieldId: FIELD_1, options: [{ id: OPT_1, t: '改名' }, { t: '乙' }] });
  assert.equal(fEdit.data.mode, 'edit');
  assert.equal(fEdit.data.fieldId, FIELD_1);
  assert.equal(fields[0].option[0].j, 3);
  assert.equal(fields[0].fullTips, '保留');

  // 10. form.answers
  const ans = await runOp('answers', 'form.answers', { questionnaireId: qId, page: 2, size: 5 });
  assert.equal(ans.data.count, 2);
  assert.equal(ans.data.rowCount, 1);
  assert.ok(!JSON.stringify(ans).includes('synthetic answer'));
  assert.equal(JSON.parse(fs.readFileSync(ans.data.reportFile, 'utf8')).result.list[0].recordId, '90071992547419999');

  // 11. form.stats
  const st = await runOp('stats', 'form.stats', { questionnaireId: qId });
  assert.equal(st.data.questionCount, 1);

  // 12. answers.export
  const exp = await runOp('export', 'answers.export', { questionnaireId: qId });
  assert.equal(exp.data.accepted, true);

  // 13. copy
  const copied = await runOp('copy', 'copy', { sourceId: qId, newName: '原生问卷副本' });
  assert.equal(copied.data.sourceId, qId);

  // 14. delete (both original and copy)
  const delCopy = await runOp('del-copy', 'delete', { id: copied.data.copyId });
  assert.equal(delCopy.data.deleted, true);
  const delOrig = await runOp('del-orig', 'delete', { id: qId });
  assert.equal(delOrig.data.deleted, true);
  assert.equal(questionnaires.size, 0);
});
