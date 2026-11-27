'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Ajv = require('ajv/dist/2020').default;

const root = path.resolve(__dirname, '..');
const moduleDir = path.join(root, 'plugins/cert/module');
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

function validateOutput(opId, output) {
  const op = manifest.operations.find(o => o.id === opId);
  assert.ok(op, 'missing operation in manifest: ' + opId);
  const schema = JSON.parse(fs.readFileSync(path.join(moduleDir, op.outputSchema), 'utf8'));
  const check = ajv.compile(schema);
  const ok = check(output);
  assert.equal(ok, true, `${opId} output schema mismatch: ${JSON.stringify(check.errors)}`);
}

test('cert@2.0.0 manifest is pure native isolated with zero child_process imports and installs cleanly', async () => {
  assert.equal(manifest.id, 'cert');
  assert.equal(manifest.version, '2.0.0');
  assert.equal(manifest.operations.length, 24);
  assert.deepEqual(
    manifest.requires.map(r => r.interface),
    ['xhy.identity/v1', 'xhy.admin.read/v1', 'xhy.admin.write/v1']
  );
  for (const op of manifest.operations) {
    assert.equal(op.executor, 'isolated', `${op.id} must be isolated`);
  }
  for (const file of walkFiles(moduleDir)) {
    if (!file.endsWith('.mjs')) continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(/\bnode:child_process\b|\bchild_process\b/.test(text), false, `unexpected child_process in ${file}`);
  }

  // Real ModuleStore.install validation
  const { ModuleStore } = await import(pathToFileURL(path.join(root, 'framework/dist/packages/registry/store.js')).href);
  const storeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cert-store-'));
  try {
    const store = new ModuleStore(path.join(storeTmp, 'store'));
    store.initialize();
    const installed = store.install(moduleDir);
    assert.equal(installed.id, 'cert');
    assert.equal(installed.version, '2.0.0');
  } finally {
    fs.rmSync(storeTmp, { recursive: true, force: true });
  }

  // Least-privilege service scoping check
  const contracts = await import(pathToFileURL(path.join(root, 'framework/dist/packages/services/contracts.js')).href);
  const { frameworkDigest } = await import(pathToFileURL(path.join(root, 'framework/dist/packages/runtime/framework.js')).href);
  const provider = {
    id: 'xhy-admin-prod',
    kind: 'xhy-admin',
    origin: 'https://www.shanghuiyi.com',
    sessionDir: path.join(root, 'outputs'),
    protectScript: path.join(root, 'protect.ps1'),
    frameworkDigest: frameworkDigest(),
  };
  const platforms = {
    'xhy.identity/v1': { interface: 'xhy.identity/v1', provider, operation: 'identify', effect: 'none', serviceVersion: '1.0.0' },
    'xhy.admin.read/v1': { interface: 'xhy.admin.read/v1', provider, operation: 'read', effect: 'externalRead', serviceVersion: '1.0.0' },
    'xhy.admin.write/v1': { interface: 'xhy.admin.write/v1', provider, operation: 'write', effect: 'externalWrite', serviceVersion: '1.0.0' },
  };
  const identity = { kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' };
  for (const op of manifest.operations) {
    const granted = contracts.executionServices(manifest, op, platforms, identity).map(s => s.interface);
    if (op.effect === 'externalRead') {
      assert.deepEqual(granted, ['xhy.identity/v1', 'xhy.admin.read/v1'], `${op.id} read op must not get write`);
    } else {
      assert.deepEqual(
        granted,
        ['xhy.identity/v1', 'xhy.admin.read/v1', 'xhy.admin.write/v1'],
        `${op.id} write op services mismatch`
      );
    }
  }
});

test('cert@2.0.0 all 24 native handlers pass via Mock ServiceBroker and match output schemas', async t => {
  const worker = await import(pathToFileURL(path.join(moduleDir, 'worker.mjs')).href);
  const prevCwd = process.cwd();
  const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cert-native-test-'));
  t.after(() => {
    process.chdir(prevCwd);
    fs.rmSync(baseTmp, { recursive: true, force: true });
  });

  const shId = '225';
  const branchId = '0';
  const adminId = '6730324780572664537';
  const baseSel = { target: { shId, branchId }, identity: { adminId } };

  const state = {
    nextTplId: 600,
    nextFormId: 14200000000000000n,
    nextPageId: 14300000000000000n,
    nextFieldId: 14400000000000000n,
    defaultCert: { defaultPersonalCert: 501, defaultPersonalCertName: '默认个人证书' },
    templates: [
      { id: '501', shId, certName: '测试个人证书', type: 1, formId: '14200000000000001', pages: [{ id: '14300000000000001' }] },
    ],
    pagesByForm: new Map([
      [
        '14200000000000001',
        [
          {
            id: '14300000000000001',
            pageName: '默认页',
            pageFieldAnswers: [
              {
                fields: [
                  { id: '14400000000000001', fieldName: '证书编号', questionTitle: '证书编号', paramType: 'input', required: true, fixed: true, fieldProperty: 'certNo', refId: '1', sortOrder: 1 },
                ],
              },
            ],
          },
        ],
      ],
    ]),
    records: new Map([
      [
        '70001',
        {
          id: '70001',
          shId,
          certId: 501,
          certName: '测试个人证书',
          certNo: 'CERT-2026-001',
          certOwn: '张三',
          userId: '88001',
          companyId: '0',
          awardStatus: 1,
          online: true,
          certImg: 'https://console.shanghuiyidisk.com/shy/225/old.png',
          idPhoto: 'https://console.shanghuiyidisk.com/shy/225/photo.png',
          multiTemplate: false,
          fieldAnswers: {},
          formAnswers: [
            { id: '1', refId: '1', formId: '14200000000000001', refForm: '1', pageId: '14300000000000001', shId, recordId: '70001', fieldName: '证书编号', fieldProperty: 'certNo', paramType: 'input', answer: 'CERT-2026-001', answerItems: [{ answer: 'CERT-2026-001' }] },
            { id: '2', refId: '2', formId: '14200000000000001', refForm: '1', pageId: '14300000000000001', shId, recordId: '70001', fieldName: '证书图片', fieldProperty: 'certImg', paramType: 'multiUpload', answer: 'https://console.shanghuiyidisk.com/shy/225/old.png', answerItems: [{ answer: 'https://console.shanghuiyidisk.com/shy/225/old.png' }] },
            { id: '3', refId: '3', formId: '14200000000000001', refForm: '1', pageId: '14300000000000001', shId, recordId: '70001', fieldName: '姓名', fieldProperty: 'username', paramType: 'input', answer: '张三', answerItems: [{ answer: '张三' }] },
          ],
        },
      ],
      [
        '70002',
        {
          id: '70002',
          shId,
          certId: 501,
          certName: '测试个人证书',
          certNo: 'CERT-2026-002',
          certOwn: '李四',
          userId: '88002',
          companyId: '0',
          awardStatus: 0,
          online: true,
          certImg: '',
          idPhoto: '',
          multiTemplate: false,
          fieldAnswers: {},
          formAnswers: [
            { id: '1', refId: '1', formId: '14200000000000001', refForm: '1', pageId: '14300000000000001', shId, recordId: '70002', fieldName: '证书编号', fieldProperty: 'certNo', paramType: 'input', answer: 'CERT-2026-002', answerItems: [{ answer: 'CERT-2026-002' }] },
          ],
        },
      ],
    ]),
  };

  function makeContext(subName) {
    const work = path.join(baseTmp, subName);
    fs.mkdirSync(work, { recursive: true });
    process.chdir(work);
    const artifacts = [];
    const handlers = {
      'xhy.identity/v1': async () => ({ shId, branchId, adminId, chamberName: '测试协会' }),
      'xhy.admin.read/v1': async ({ method, path: apiPath, params }) => {
        if (apiPath === '/cert/certList') {
          let rows = structuredClone(state.templates);
          if (params.type !== undefined) rows = rows.filter(r => Number(r.type) === Number(params.type));
          return { errno: 0, data: rows };
        }
        if (apiPath === '/cert/templateDetail') {
          const tpl = state.templates.find(t => String(t.id) === String(params.id));
          if (!tpl) return { errno: 404, errmsg: 'tpl not found' };
          return { errno: 0, data: structuredClone(tpl) };
        }
        if (apiPath === '/cert/getDefaultCert') {
          return { errno: 0, data: structuredClone(state.defaultCert) };
        }
        if (apiPath === '/form/pageWithAnswer') {
          return { errno: 0, data: structuredClone(state.pagesByForm.get(String(params.formId)) || []) };
        }
        if (apiPath === '/cert/searchMemberCerts') {
          let rows = [...state.records.values()].filter(r => String(r.certId) === String(params.certId));
          if (params.keyword) rows = rows.filter(r => r.certNo.includes(params.keyword) || r.certOwn.includes(params.keyword));
          const page = Number(params.page || 1);
          const size = Number(params.size || 20);
          return { errno: 0, data: { total: rows.length, list: structuredClone(rows.slice((page - 1) * size, page * size)) } };
        }
        if (apiPath === '/cert/certDetail') {
          const rec = state.records.get(String(params.memberCertId));
          if (!rec) return { errno: 447, errmsg: '该证书不存在！', data: null };
          return { errno: 0, data: structuredClone(rec) };
        }
        throw new Error('Unhandled mock read: ' + method + ' ' + apiPath);
      },
      'xhy.admin.write/v1': async ({ method, path: apiPath, params }) => {
        if (apiPath === '/cert/createCert') {
          const id = String(++state.nextTplId);
          const formId = String(++state.nextFormId);
          const pageId = String(++state.nextPageId);
          state.templates.push({ id, shId, certName: params.certName, type: 1, formId, pages: [{ id: pageId }] });
          state.pagesByForm.set(formId, [{ id: pageId, pageName: '默认页', pageFieldAnswers: [{ fields: [] }] }]);
          return { errno: 0, data: { id } };
        }
        if (apiPath === '/cert/updateCert') {
          const tpl = state.templates.find(t => String(t.id) === String(params.id));
          if (!tpl) return { errno: 404, errmsg: 'tpl not found' };
          tpl.certName = params.certName;
          return { errno: 0, data: null };
        }
        if (apiPath === '/cert/deleteCert') {
          state.templates = state.templates.filter(t => String(t.id) !== String(params.certId));
          return { errno: 0, data: null };
        }
        if (apiPath === '/cert/updateDefaultCert') {
          state.defaultCert.defaultPersonalCert = params.defaultPersonalCert;
          state.defaultCert.defaultPersonalCertName = params.defaultPersonalCertName;
          return { errno: 0, data: null };
        }
        if (apiPath === '/form/addPage') {
          const pages = state.pagesByForm.get(String(params.formId)) || [];
          pages.push({ id: String(++state.nextPageId), pageName: params.pageName, pageFieldAnswers: [{ fields: [] }] });
          state.pagesByForm.set(String(params.formId), pages);
          return { errno: 0, data: null };
        }
        if (apiPath === '/form/updatePage') {
          for (const pages of state.pagesByForm.values()) {
            const p = pages.find(x => String(x.id) === String(params.id));
            if (p) p.pageName = params.pageName;
          }
          return { errno: 0, data: null };
        }
        if (apiPath === '/form/deletePage') {
          for (const [k, pages] of state.pagesByForm.entries()) {
            state.pagesByForm.set(k, pages.filter(x => String(x.id) !== String(params.pageId)));
          }
          return { errno: 0, data: null };
        }
        if (apiPath === '/form/save') {
          const pages = state.pagesByForm.get(String(params.formId)) || [];
          const p = pages.find(x => String(x.id) === String(params.pageId));
          if (!p) return { errno: 404, errmsg: 'page not found' };
          const list = p.pageFieldAnswers[0].fields;
          if (params.id) {
            const f = list.find(x => String(x.id) === String(params.id));
            if (f) f.fieldName = params.fieldName;
          } else {
            list.push({ id: String(++state.nextFieldId), fieldName: params.fieldName, questionTitle: params.fieldName, paramType: 'input', required: false, fixed: false, fieldProperty: '', refId: '-1', sortOrder: params.sortOrder });
          }
          return { errno: 0, data: null };
        }
        if (apiPath === '/form/isRequired') {
          for (const pages of state.pagesByForm.values()) {
            for (const p of pages) {
              for (const g of p.pageFieldAnswers || []) {
                const f = (g.fields || []).find(x => String(x.id) === String(params.id));
                if (f) f.required = String(params.required) === '1';
              }
            }
          }
          return { errno: 0, data: null };
        }
        if (apiPath === '/form/delete') {
          for (const pages of state.pagesByForm.values()) {
            for (const p of pages) {
              for (const g of p.pageFieldAnswers || []) {
                g.fields = (g.fields || []).filter(x => String(x.id) !== String(params.id));
              }
            }
          }
          return { errno: 0, data: null };
        }
        if (apiPath === '/cert/updateMemberCert') {
          const rec = state.records.get(String(params.memberCertId));
          if (!rec) return { errno: 404, errmsg: 'rec not found' };
          rec.awardStatus = Number(params.awardStatus);
          rec.formAnswers = structuredClone(params.answers);
          return { errno: 0, data: null };
        }
        if (apiPath === '/cert/updateMemberCertImg') {
          const rec = state.records.get(String(params.memberCertId));
          if (!rec) return { errno: 404, errmsg: 'rec not found' };
          const urls = params.answer.map(a => a.answer);
          rec.certImg = urls.join(',');
          const f = rec.formAnswers.find(x => x.fieldProperty === 'certImg');
          f.answer = rec.certImg;
          f.answerItems = structuredClone(params.answer);
          return { errno: 0, data: null };
        }
        if (apiPath === '/cert/batchDeleteMemberCertImg') {
          const rec = state.records.get(String(params.ids));
          if (!rec) return { errno: 404, errmsg: 'rec not found' };
          rec.certImg = '';
          const f = rec.formAnswers.find(x => x.fieldProperty === 'certImg');
          f.answer = '';
          f.answerItems = [];
          return { errno: 0, data: null };
        }
        if (apiPath === '/cert/batchOnlineMemberCert') {
          for (const id of String(params.ids).split(',')) {
            const rec = state.records.get(id);
            if (rec) rec.online = String(params.online) === '1';
          }
          return { errno: 0, data: null };
        }
        if (apiPath === '/cert/deleteMemberCerts') {
          for (const id of String(params.ids).split(',')) state.records.delete(id);
          return { errno: 0, data: null };
        }
        if (apiPath === '/cert/deleteMemberCert') {
          state.records.delete(String(params.id));
          return { errno: 0, data: null };
        }
        throw new Error('Unhandled mock write: ' + method + ' ' + apiPath);
      },
    };
    const grants = Object.keys(handlers).map(iface => ({ interface: iface, serviceHandle: 'h:' + iface }));
    return {
      services: grants,
      service: async (handle, payload, effectId) => {
        const iface = handle.replace(/^h:/, '');
        const fn = handlers[iface];
        if (iface === 'xhy.admin.write/v1') assert.ok(typeof effectId === 'string' && effectId.length > 0);
        const output = await fn(payload);
        return { output, receipt: effectId ? { effectId, status: 'accepted' } : null };
      },
      progress: async () => {},
      artifact: async a => { artifacts.push(a); },
      artifacts,
    };
  }

  try {
    // 1-6. All 6 READ ops
    const rTpls = await worker['templates.list']({ ...baseSel, args: {} }, {}, makeContext('tpl-list'));
    validateOutput('templates.list', rTpls);

    const rTplDet = await worker['templates.detail']({ ...baseSel, args: { certId: '501' } }, {}, makeContext('tpl-det'));
    validateOutput('templates.detail', rTplDet);

    const rTplFields = await worker['template.fields.inspect']({ ...baseSel, args: { formId: '14200000000000001' } }, {}, makeContext('tpl-fields'));
    validateOutput('template.fields.inspect', rTplFields);

    const rRecList = await worker['records.list']({ ...baseSel, args: { certId: 501, certType: 1, page: 1, size: 10 } }, {}, makeContext('rec-list'));
    validateOutput('records.list', rRecList);

    const rRecDet = await worker['records.detail']({ ...baseSel, args: { memberCertId: '70001' } }, {}, makeContext('rec-det'));
    validateOutput('records.detail', rRecDet);

    const imgInput = {
      target: { shId, certId: '501', chamberName: '测试协会' },
      identity: { branchId, adminId },
      args: { certNo: 'CERT-2026-001', imageUrl: 'https://console.shanghuiyidisk.com/shy/225/new.png', mode: 'cert-image', imageMode: 'replace' },
    };
    const rImgPrev = await worker['images.preview'](imgInput, {}, makeContext('img-prev'));
    validateOutput('images.preview', rImgPrev);

    // 7-13. Record & image WRITE ops
    const rImgUpd = await worker['images.update'](imgInput, {}, makeContext('img-upd'));
    validateOutput('images.update', rImgUpd);

    const rStatus = await worker['records.status.update']({ ...baseSel, args: { memberCertId: '70001', certId: '501', awardStatus: 0 } }, {}, makeContext('rec-status'));
    validateOutput('records.status.update', rStatus);

    const rField = await worker['records.field.update']({ ...baseSel, args: { memberCertId: '70001', certId: '501', fieldProperty: 'username', newValue: '张三改', expectedOld: '张三' } }, {}, makeContext('rec-field'));
    validateOutput('records.field.update', rField);

    const rImgClr = await worker['records.image.clear']({ ...baseSel, args: { memberCertId: '70001', certId: '501' } }, {}, makeContext('img-clr'));
    validateOutput('records.image.clear', rImgClr);

    const rBatchOnline = await worker['records.batch.online']({ ...baseSel, args: { ids: ['70001'], online: 0, certId: '501', certType: 1 } }, {}, makeContext('batch-online'));
    validateOutput('records.batch.online', rBatchOnline);

    const rRecRemove = await worker['records.remove']({ ...baseSel, args: { memberCertId: '70002', certId: '501' } }, {}, makeContext('rec-remove'));
    validateOutput('records.remove', rRecRemove);

    const rBatchDel = await worker['records.batch.delete']({ ...baseSel, args: { ids: ['70001'], certId: '501', certType: 1 } }, {}, makeContext('batch-del'));
    validateOutput('records.batch.delete', rBatchDel);

    // 14-24. Template, page & field WRITE ops
    const rTplCreate = await worker['template.create']({ ...baseSel, args: { certName: '新建模板' } }, {}, makeContext('tpl-create'));
    validateOutput('template.create', rTplCreate);
    const newTplId = rTplCreate.data.id;
    const newFormId = state.templates.find(x => x.id === newTplId).formId;

    const rTplUpd = await worker['template.update']({ ...baseSel, args: { certId: newTplId, certName: '新建模板改名' } }, {}, makeContext('tpl-upd'));
    validateOutput('template.update', rTplUpd);

    const rTplDef = await worker['template.default']({ ...baseSel, args: { certId: newTplId, certName: '新建模板改名' } }, {}, makeContext('tpl-def'));
    validateOutput('template.default', rTplDef);

    const rPageAdd = await worker['template.page.add']({ ...baseSel, args: { certId: newTplId, pageName: '附加页' } }, {}, makeContext('page-add'));
    validateOutput('template.page.add', rPageAdd);
    const newPageId = rPageAdd.data.pageId;

    const rPageUpd = await worker['template.page.update']({ ...baseSel, args: { certId: newTplId, pageId: newPageId, pageName: '附加页改名' } }, {}, makeContext('page-upd'));
    validateOutput('template.page.update', rPageUpd);

    const rFieldSave = await worker['template.field.save']({ ...baseSel, args: { formId: newFormId, pageId: newPageId, fieldName: '测试字段' } }, {}, makeContext('field-save'));
    validateOutput('template.field.save', rFieldSave);
    const newFieldId = rFieldSave.data.fieldId;

    const rFieldUpd = await worker['template.field.update']({ ...baseSel, args: { formId: newFormId, fieldId: newFieldId, fieldName: '测试字段改名' } }, {}, makeContext('field-upd'));
    validateOutput('template.field.update', rFieldUpd);

    const rFieldReq = await worker['template.field.required']({ ...baseSel, args: { formId: newFormId, fieldId: newFieldId, required: 1 } }, {}, makeContext('field-req'));
    validateOutput('template.field.required', rFieldReq);

    const rFieldRem = await worker['template.field.remove']({ ...baseSel, args: { formId: newFormId, fieldId: newFieldId, confirmFieldId: newFieldId } }, {}, makeContext('field-rem'));
    validateOutput('template.field.remove', rFieldRem);

    const rPageRem = await worker['template.page.remove']({ ...baseSel, args: { certId: newTplId, pageId: newPageId, confirmPageId: newPageId } }, {}, makeContext('page-rem'));
    validateOutput('template.page.remove', rPageRem);

    const rTplRem = await worker['template.remove']({ ...baseSel, args: { certId: newTplId, confirmCertId: newTplId } }, {}, makeContext('tpl-rem'));
    validateOutput('template.remove', rTplRem);
  } finally {
    process.chdir(prevCwd);
  }
});

test('cert.records.remove distinguishes confirmed errno=447 absence from readback timeout/session failures via real ServiceBroker', async t => {
  const { pathToFileURL } = require('node:url');
  const crypto = require('node:crypto');
  const fw = rel => import(pathToFileURL(path.join(root, 'framework/dist', rel)).href);
  const { ServiceBroker } = await fw('packages/services/broker.js');
  const { checkIdentity, checkProvider } = await fw('packages/services/contracts.js');
  const { registerAdminTransport, resetAdminTransport } = await fw('packages/services/xhy-admin.js');
  const { frameworkDigest } = await fw('packages/runtime/framework.js');
  const worker = await import(pathToFileURL(path.join(root, 'plugins/cert/module/worker.mjs')).href);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-cert-p1-'));
  const prevCwd = process.cwd();
  t.after(() => {
    process.chdir(prevCwd);
    resetAdminTransport();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const shId = '225', branchId = '0', adminId = '6730324780572664537';
  const provider = checkProvider({
    id: 'xhy-admin-cert-p1', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com',
    sessionDir: path.join(tmp, 'sessions'), protectScript: path.join(root, 'protect.ps1'), frameworkDigest: frameworkDigest(),
  });
  const identity = checkIdentity({ kind: 'association', shId, branchId, adminId });
  const bindings = [
    { provider, interface: 'xhy.identity/v1', operation: 'identify', effect: 'none', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' },
    { provider, interface: 'xhy.admin.read/v1', operation: 'read', effect: 'externalRead', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' },
    { provider, interface: 'xhy.admin.write/v1', operation: 'write', effect: 'externalWrite', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' },
  ];

  async function runScenario(name, readbackMode) {
    let deleted = false;
    registerAdminTransport({
      loadSession: () => ({ schema: 1, shId, branchId, adminId, token: 'TOK-CERT-1', zToken: 'ZTOK-CERT-1', version: 'v1', expired: false }),
      fetcher: async url => {
        const p = new URL(url).pathname.replace(/^\/admin/, '');
        if (p === '/cert/deleteMemberCert') {
          deleted = true;
          return { ok: true, status: 200, async text() { return '{"errno":0,"data":null}'; } };
        }
        if (p === '/cert/certDetail') {
          if (!deleted) {
            return { ok: true, status: 200, async text() { return '{"errno":0,"data":{"id":"70002","certId":501,"certName":"测试证书","certOwn":"李四","awardStatus":0}}'; } };
          }
          if (readbackMode === '447') {
            return { ok: true, status: 200, async text() { return '{"errno":447,"errmsg":"该证书不存在！","data":null}'; } };
          }
          if (readbackMode === 'timeout') {
            throw new Error('simulated readback timeout');
          }
          if (readbackMode === 'expired') {
            return { ok: true, status: 200, async text() { return '{"errno":556,"errmsg":"session expired"}'; } };
          }
        }
        throw new Error('unexpected path: ' + p);
      },
    });
    const work = path.join(tmp, name);
    fs.mkdirSync(work, { recursive: true });
    const corr = { runId: crypto.randomUUID(), invocationId: crypto.randomUUID(), attemptId: crypto.randomUUID() };
    const events = [];
    const broker = new ServiceBroker({ correlation: corr, identity, services: bindings, record: (type, payload) => events.push({ type, payload }) });
    let reqSeq = 0;
    process.chdir(work);
    try {
      const ctx = {
        services: broker.grants(),
        async service(handle, payload, effectId) {
          const reqId = `r-${++reqSeq}`;
          if (effectId !== undefined) {
            const reply = await broker.invokeService(corr, handle, reqId, payload, effectId);
            if (reply.error) throw reply.error;
            return reply;
          }
          return { requestId: reqId, status: 'ok', output: await broker.invoke(corr, handle, reqId, payload) };
        },
        artifact: async a => a,
        progress: async () => {},
      };
      const out = await worker['records.remove']({ target: { shId, branchId }, identity: { adminId }, args: { memberCertId: '70002', certId: '501' } }, {}, ctx);
      return { out, brokerClosed: broker.closed, events };
    } finally {
      broker.revoke();
      process.chdir(prevCwd);
    }
  }

  // Case 1: real production errno=447 succeeds cleanly with afterErrno=447 and ZERO service errors
  const ok = await runScenario('confirmed-447', '447');
  assert.equal(ok.out.data.deleted, true);
  assert.equal(ok.out.data.afterErrno, 447);
  assert.equal(ok.events.some(e => e.type === 'service.responded' && e.payload.status === 'error'), false);

  // Case 2: readback timeout MUST reject (never claim deleted=true)
  await assert.rejects(() => runScenario('readback-timeout', 'timeout'), e => e.code === 'dependencyUnavailable');

  // Case 3: readback session expiry (556) MUST reject (never claim deleted=true)
  await assert.rejects(() => runScenario('readback-expired', 'expired'), e => e.code === 'identityDenied');
});

test('legacy cert-record-delete-cli.cjs only accepts errno=447 as confirmed deleted and rejects timeout/session/unexpected errors', async t => {
  const cli = require(path.join(root, 'cert-record-delete-cli.cjs'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-cert-legacy-del-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const fakeSession = { shId: '225', branchId: '0', adminId: '6730324780572664537', token: 'T', zToken: 'Z' };
  const runCase = async (name, afterHandler) => {
    const outFile = path.join(tmp, `${name}.json`);
    let calls = 0;
    await cli.main(
      ['remove', '--sh-id', '225', '--member-cert-id', '70002', '--cert-id', '501', '--out', outFile, '--submit'],
      {
        load: () => fakeSession,
        request: async (_s, method, apiPath) => {
          calls += 1;
          if (apiPath === '/cert/certDetail' && calls === 1) {
            return { errno: 0, data: { certId: '501', certName: '测试证书', certOwn: '李四', awardStatus: 0 } };
          }
          if (apiPath === '/cert/deleteMemberCert') {
            return { errno: 0, data: null };
          }
          if (apiPath === '/cert/certDetail') {
            return afterHandler();
          }
          throw new Error('unexpected: ' + method + ' ' + apiPath);
        },
      }
    );
    return outFile;
  };

  // 1. Real shy-api error string for HTTP 200 errno=447 succeeds
  const okOut = await runCase('ok-447', () => { throw new Error('接口失败：HTTP 200，errno=447，该证书不存在！'); });
  const okReport = JSON.parse(fs.readFileSync(okOut, 'utf8'));
  assert.equal(okReport.deleted, true);
  assert.equal(okReport.afterErrno, 447);

  // 2. Timeout error MUST fail and NOT create report
  await assert.rejects(
    () => runCase('timeout', () => { throw new Error('请求超时/连接失败/重定向被阻止。'); }),
    /结果待核验/
  );
  assert.equal(fs.existsSync(path.join(tmp, 'timeout.json')), false);

  // 3. Session expired error MUST fail and NOT create report
  await assert.rejects(
    () => runCase('expired', () => { throw new Error('登录会话已过期'); }),
    /结果待核验/
  );
  assert.equal(fs.existsSync(path.join(tmp, 'expired.json')), false);

  // 4. Unexpected errno=500 MUST fail and NOT create report
  await assert.rejects(
    () => runCase('errno-500', () => { throw new Error('接口失败：HTTP 200，errno=500，服务异常'); }),
    /结果待核验/
  );
  assert.equal(fs.existsSync(path.join(tmp, 'errno-500.json')), false);
});
