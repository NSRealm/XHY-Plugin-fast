const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), {spawnSync} = require('node:child_process');
const api = require('../expert-form-api.cjs');

const SESSION = {shId: '986', branchId: '0', adminId: '1', version: '9.9.9', token: 't', zToken: 'z', chamberName: '测试协会', adminName: '管理员'};
const PLAN = {
  version: 1,
  target: {shId: '986'},
  pages: [{key: 'personal', name: '个人信息'}],
  fields: [
    {key: 'name', page: 'personal', label: '姓名', type: 'input', reuse: {poolName: '姓名'}},
    {key: 'years', page: 'personal', label: '从事专业年限', type: 'inputNum', reuse: {poolName: '从事专业年限'}, poolFill: true},
    {key: 'edu', page: 'personal', label: '教育背景', type: 'subForm', repeat: 2, columns: [{label: '学校', type: 'input', required: true}]},
  ],
};

function fixture() {
  const state = {
    fields: [],
    pool: [{id: '9001', fieldName: '姓名', paramType: 'input', fieldProperty: 'username', required: true, option: []}],
    subforms: {},
    applied: new Set(),
    next: 1000,
  };
  const pages = [{id: 'PG1', pageName: '个人信息', flag: 26}, {id: 'PG2', pageName: '专家信息', flag: 28}];
  const request = async (session, method, url, params) => {
    if (url === '/chamberConfig/formConfig') return {data: {id: 986, expertForm: 'F1', userPool: 'P1'}};
    if (url === '/expertApply/getExpertApplyFields') {
      return {data: pages.map(p => ({...p, pageFieldAnswers: [{fields: state.fields.filter(f => f.pageId === p.id && state.applied.has(String(f.id)))}]}))};
    }
    if (url === '/form/pageWithAnswer') {
      if (params.formId === 'F1') return {data: structuredClone(state.fields)};
      if (params.formId === 'P1') return {data: structuredClone(state.pool)};
      return {data: structuredClone(state.subforms[params.formId] || [])};
    }
    if (url === '/form/save') {
      const id = String(state.next++);
      const record = {...params, id, ...(params.paramType === 'subForm' ? {refForm: 'RF' + id} : {})};
      if (params.formId === 'P1') state.pool.push(record);
      else if (params.formId === 'F1') state.fields.push(record);
      else {
        if (!state.subforms[params.formId]) state.subforms[params.formId] = [];
        state.subforms[params.formId].push(record);
      }
      return {errno: 0, data: [record]};
    }
    if (url === '/form/chosenAbleApplyFields') {
      return {data: state.fields.filter(f => String(f.pageId) === String(params.pageId) && !state.applied.has(String(f.id)))};
    }
    if (url === '/form/addApplyField') { state.applied.add(String(params.fieldId)); return {errno: 0}; }
    if (url === '/CosInfo/insertCosInfo') return {errno: 0};
    if (url === '/expertApply/getApplyDocTemplate') return {data: state.templateUrl || null};
    throw Error('unexpected request ' + url);
  };
  const superRequest = async (session, body) => {
    const record = {...body, id: String(state.next++)};
    state.pool.push(record);
    return {errno: 0, data: [record]};
  };
  return {state, request, superRequest};
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'expert-form-'));

function applyFixture(mock, plan, runDir, extra = {}) {
  return api.applyPlan({plan: api.normalizePlan(plan, SESSION), session: SESSION, request: mock.request,
    superRequest: mock.superRequest, runDir, submit: true, template: false, ...extra});
}

function syntheticDocx(directory) {
  const file = path.join(directory, 'source.docx');
  const code = 'import zipfile,sys\nxml=\'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl></w:body></w:document>\'\nwith zipfile.ZipFile(sys.argv[1],"w") as z: z.writestr("word/document.xml",xml)';
  const p = spawnSync(process.env.EXPERT_PYTHON || 'python', ['-c', code, file], {encoding: 'utf8', windowsHide: true});
  assert.equal(p.status, 0, p.stderr || String(p.error));
  return file;
}

test('shared newly filled pool sources are created once and retain metadata across pages', async () => {
  for (const reuse of [{poolName: 'Shared'}, {poolProperty: 'sharedProperty'}]) {
    const mock = fixture(), root = tmp();
    const first = {key: 'one', page: 'personal', label: 'Shared', type: 'select', reuse, poolFill: true,
      required: true, options: ['A', 'B'], limits: {selectLimitMax: 1}, tip: 'shared tip'};
    const plan = {version: 1, target: PLAN.target, pages: [...PLAN.pages, {key: 'expert', name: '专家信息'}],
      fields: [first, {key: 'two', page: 'expert', label: 'Alias', type: 'select', reuse, poolFill: true}]};
    const result = await applyFixture(mock, plan, path.join(root, 'first'));
    assert.equal(result.report.created.filter(x => x.kind === 'pool').length, 1);
    const [a, b] = mock.state.fields;
    assert.equal(a.refId, b.refId); assert.equal(b.required, true);
    assert.deepEqual(b.option, a.option); assert.deepEqual(b.formParamLimit, a.formParamLimit); assert.equal(b.tipMsg, a.tipMsg);
    const normalized = api.normalizePlan(plan, SESSION);
    assert.equal((await require('../expert-form-cli.cjs').verifyPlan({plan: normalized, session: SESSION, request: mock.request})).passed, true);
    assert.equal((await applyFixture(mock, plan, path.join(root, 'second'))).report.created.length, 0);
  }
});

test('a conflicting type cannot create a duplicate source or a mismatched page reference', async () => {
  const mock = fixture();
  const plan = {version: 1, target: PLAN.target, pages: [...PLAN.pages, {key: 'expert', name: '专家信息'}],
    fields: ['personal', 'expert'].map((page, i) => ({key: 'f' + i, page, label: 'Shared', type: i ? 'date' : 'input', reuse: {poolName: 'Shared'}, poolFill: true}))};
  await assert.rejects(applyFixture(mock, plan, path.join(tmp(), 'run')), /类型不同/);
  assert.equal(mock.state.pool.filter(f => f.fieldName === 'Shared').length, 1);
  assert.equal(mock.state.fields.length, 1);
});

test('template verification requires readable matching evidence and successful content readback', async () => {
  const root = tmp(), mock = fixture(), cli = require('../expert-form-cli.cjs'), runDir = path.join(root, 'run');
  const plan = {...PLAN, fields: [PLAN.fields[0]], template: {source: syntheticDocx(root), placements: [{field: 'name', table: 0, row: 0, col: 0}]}};
  await applyFixture(mock, plan, runDir, {template: true, upload: false});
  mock.state.templateUrl = 'https://example.test/template.docx';
  const normalized = api.normalizePlan(plan, SESSION), file = path.join(runDir, 'expert-form-report.json');
  const original = JSON.parse(fs.readFileSync(file)), bytes = fs.readFileSync(original.template.docx);
  let downloads = 0;
  const opts = {plan: normalized, session: SESSION, request: mock.request, runDir,
    fetcher: async () => { downloads++; return {ok: true, arrayBuffer: async () => bytes}; }};
  assert.equal((await cli.verifyPlan(opts)).passed, true);
  for (const dir of [undefined, path.join(root, 'absent')]) {
    const before = downloads; assert.equal((await cli.verifyPlan({...opts, runDir: dir})).passed, false); assert.equal(downloads, before);
  }
  for (const mutate of [r => {r.template = null;}, r => {delete r.template.sha256;}, r => {r.planHash = '0'.repeat(64);},
    r => {r.target.shId = '999';}, r => {r.target.branchId = '99';}, r => {r.target.adminId = '99';}]) {
    const report = structuredClone(original); mutate(report); fs.writeFileSync(file, JSON.stringify(report));
    const before = downloads; assert.equal((await cli.verifyPlan(opts)).passed, false); assert.equal(downloads, before);
  }
  fs.writeFileSync(file, 'broken'); assert.equal((await cli.verifyPlan(opts)).passed, false);
  fs.writeFileSync(file, JSON.stringify(original));
  assert.equal((await cli.verifyPlan({...opts, fetcher: async () => ({ok: false, arrayBuffer: async () => bytes})})).passed, false);
  assert.equal((await cli.verifyPlan({...opts, fetcher: async () => ({ok: true, arrayBuffer: async () => Buffer.from('old template')})})).passed, false);
  assert.equal((await cli.verifyPlan({...opts, fetcher: async () => {throw Error('offline');}})).passed, false);
  assert.equal((await cli.verifyPlan(opts)).passed, true);
});

test('apply inherits pool metadata and verify detects each lost setting', async () => {
  const cli = require('../expert-form-cli.cjs'), mock = fixture();
  Object.assign(mock.state.pool[0], {paramType: 'select', option: [{t: 'A', i: 1}], formParamLimit: {selectLimitMax: 2}, tipMsg: '说明', fullTips: '详情', regEx: 'pattern'});
  const plan = {...PLAN, fields: [{...PLAN.fields[0], type: 'select'}]};
  await applyFixture(mock, plan, path.join(tmp(), 'run'));
  const saved = mock.state.fields[0], original = structuredClone(saved);
  assert.equal(saved.fieldProperty, 'username'); assert.equal(saved.required, true);
  assert.deepEqual(saved.option, [{t: 'A', i: 1}]); assert.deepEqual(saved.formParamLimit, {selectLimitMax: 2});
  for (const reuse of [{poolName: '姓名'}, {poolProperty: 'username'}, {refId: '9001'}]) {
    const normalized = api.normalizePlan({...plan, fields: [{...plan.fields[0], reuse}]}, SESSION);
    assert.equal((await cli.verifyPlan({plan: normalized, session: SESSION, request: mock.request})).passed, true);
    for (const [key, value] of Object.entries({fieldProperty: '', required: false, option: [], formParamLimit: {}, tipMsg: '', fullTips: '', regEx: '', refId: 'wrong'})) {
      saved[key] = value;
      assert.equal((await cli.verifyPlan({plan: normalized, session: SESSION, request: mock.request})).passed, false, key);
      Object.assign(saved, structuredClone(original));
    }
  }
});

test('explicit settings override inherited defaults while preserving other pool limits', () => {
  const source = {id: '9', required: true, option: [{t: 'old'}], formParamLimit: {a: 1, b: 2}, fieldProperty: 'name'};
  const body = api.fieldBody({type: 'select', label: 'x', required: false, options: [], limits: {b: 3}}, '1', 1, source, {});
  assert.equal(body.required, false); assert.deepEqual(body.option, []);
  assert.deepEqual(body.formParamLimit, {a: 1, b: 3});
});

test('same labels on different pages produce distinct template IDs and apply registrations', async () => {
  const dir = tmp(), mock = fixture();
  const plan = {version: 1, target: {shId: '986'}, pages: [{key: 'personal', name: '个人信息'}, {key: 'expert', name: '专家信息'}],
    fields: [{key: 'pnote', page: 'personal', label: '备注', type: 'input'}, {key: 'enote', page: 'expert', label: '备注', type: 'input'}],
    template: {source: syntheticDocx(dir), placements: [{field: 'pnote', table: 0, row: 0, col: 0}, {field: 'enote', table: 0, row: 0, col: 1}]}};
  const run = path.join(dir, 'run'); await applyFixture(mock, plan, run, {template: true, upload: false});
  const spec = JSON.parse(fs.readFileSync(path.join(run, 'docx-placements.json')));
  assert.deepEqual(spec.placements.map(p => p.text), mock.state.fields.map(f => '{{' + f.id + '}}'));
  assert.notEqual(spec.placements[0].text, spec.placements[1].text);
  assert.equal(mock.state.applied.size, 2);
  assert.equal(fs.existsSync(path.join(run, 'preflight-unused.docx')), false);
});

test('same-page names and ambiguous existing fields are rejected before writing', () => {
  assert.throws(() => api.normalizePlan({...PLAN, fields: [PLAN.fields[0], {...PLAN.fields[0], key: 'other'}]}, SESSION), /名称重复/);
  const plan = api.normalizePlan({...PLAN, fields: [{key: 'x', page: 'personal', label: 'X', type: 'input'}]}, SESSION);
  assert.throws(() => api.planActions(plan, {pages: [{id: '1', name: '个人信息'}], pool: [], fields: [{id: '10', pageId: '1', fieldName: 'X'}, {id: '11', pageId: '1', fieldName: 'X'}]}), /不唯一/);
});

test('existing subform fills only absent columns and repeat 0/2 is encoded and verified', async () => {
  const cli = require('../expert-form-cli.cjs');
  for (const repeat of [0, 2]) {
    const mock = fixture();
    const first = {...PLAN, fields: [{...PLAN.fields[2], repeat}]};
    await applyFixture(mock, first, path.join(tmp(), 'first'));
    const parent = mock.state.fields[0], id = parent.id;
    assert.deepEqual(parent.formParamLimit, {multiAble: true, submitLimit: repeat});
    const more = {...first, fields: [{...first.fields[0], columns: [...first.fields[0].columns, {label: '专业', type: 'input'}]}]};
    const out = await applyFixture(mock, more, path.join(tmp(), 'second'));
    assert.equal(mock.state.fields[0].id, id); assert.equal(mock.state.fields.length, 1);
    assert.deepEqual(mock.state.subforms[parent.refForm].map(c => c.fieldName), ['学校', '专业']);
    assert.deepEqual(out.report.created.map(c => c.kind), ['column']);
    const normalized = api.normalizePlan(more, SESSION);
    assert.equal((await cli.verifyPlan({plan: normalized, session: SESSION, request: mock.request})).passed, true);
    parent.formParamLimit = {};
    assert.equal((await cli.verifyPlan({plan: normalized, session: SESSION, request: mock.request})).passed, false);
  }
});

test('partial subform failure retains intent; after readback, new run skips saved column', async () => {
  const mock = fixture(), request = mock.request, root = tmp(); let fail = true;
  const plan = {...PLAN, fields: [{...PLAN.fields[2], columns: [...PLAN.fields[2].columns, {label: '专业', type: 'input'}]}]};
  mock.request = async (s, method, url, params) => {
    const response = await request(s, method, url, params);
    if (fail && url === '/form/save' && params.fieldName === '专业') throw Error('response lost');
    return response;
  };
  const dir = path.join(root, 'first');
  await assert.rejects(applyFixture(mock, plan, dir), /response lost/);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'expert-form-report.json')));
  assert.equal(report.status, 'uncertain'); assert.equal(report.steps.at(-1).column, '专业');
  // Explicit readback proves both columns exist; the following new run must issue no form/save.
  const columns = await request(SESSION, 'get', '/form/pageWithAnswer', {formId: mock.state.fields[0].refForm});
  assert.equal(columns.data.length, 2); fail = false;
  let writes = 0; mock.request = async (...args) => { if (args[2] === '/form/save') writes++; return request(...args); };
  await applyFixture(mock, plan, path.join(root, 'after-readback'));
  assert.equal(writes, 0); assert.equal(mock.state.subforms[mock.state.fields[0].refForm].length, 2);
});

test('first lost response leaves a durable sending receipt before the request and no secret values', async () => {
  const mock = fixture(), request = mock.request, dir = path.join(tmp(), 'run'); let writes = 0;
  mock.request = async (...args) => {
    if (args[2] !== '/form/save') return request(...args);
    writes++;
    const receipt = JSON.parse(fs.readFileSync(path.join(dir, 'expert-form-report.json')));
    assert.equal(receipt.steps.at(-1).status, 'sending');
    assert.equal(receipt.steps.at(-1).params.fieldName, '姓名');
    await request(...args); throw Error('lost secret-token-value');
  };
  const plan = {...PLAN, fields: [PLAN.fields[0]]};
  await assert.rejects(applyFixture(mock, plan, dir), /lost/);
  const text = fs.readFileSync(path.join(dir, 'expert-form-report.json'), 'utf8'), report = JSON.parse(text);
  assert.equal(report.status, 'uncertain'); assert.equal(report.steps[0].status, 'uncertain');
  assert.equal(report.target.adminId, '1'); assert.equal(mock.state.fields.length, 1); assert.equal(writes, 1);
  assert(!text.includes('secret-token-value'));
  await assert.rejects(applyFixture(mock, plan, dir), /已存在/); assert.equal(writes, 1);
});

test('explicit rejection is retained and stops subsequent field requests', async () => {
  const mock = fixture(), request = mock.request, dir = path.join(tmp(), 'run'); let writes = 0;
  mock.request = async (...args) => {
    if (args[2] === '/form/save') { writes++; return {errno: 403, errmsg: 'SECRET-message'}; }
    return request(...args);
  };
  await assert.rejects(applyFixture(mock, PLAN, dir), /errno=403/);
  const text = fs.readFileSync(path.join(dir, 'expert-form-report.json'), 'utf8'), report = JSON.parse(text);
  assert.equal(writes, 1); assert.equal(report.status, 'rejected');
  assert.equal(report.steps[0].errno, 403); assert(!text.includes('SECRET-message'));
});

test('upload checkpoints precede writes, retain key/hash on failure, and redact temporary credentials', async () => {
  for (const failure of ['authorizing', 'uploading', 'registering', 'saving-template', 'none']) {
    const dir = tmp(), file = path.join(dir, 'a.docx'), evidence = path.join(dir, 'receipt.json');
    fs.writeFileSync(file, 'docx'); const key = 'shy/986/expertApply/a.docx', url = 'https://console.shanghuiyidisk.com/' + key;
    const events = [], stage = () => JSON.parse(fs.readFileSync(evidence)).stage;
    const maybeFail = name => { assert.equal(stage(), name); if (failure === name) throw Error('lost upload response'); };
    const fetch = async target => {
      if (target.includes('/cos/authV2')) { maybeFail('authorizing'); return {ok: true, json: async () => ({errno: 0, data: {key, credentials: {tmpSecretId: 'SECRET-ID', tmpSecretKey: 'SECRET-KEY', sessionToken: 'SECRET-TOKEN'}}})}; }
      if (target === url) return {ok: true, arrayBuffer: async () => fs.readFileSync(file)};
      maybeFail('saving-template'); return {ok: true, json: async () => ({errno: 0})};
    };
    class COS { putObject(params, callback) { try { maybeFail('uploading'); callback(null, {statusCode: 200}); } catch (e) { callback(e); } } }
    const request = async (s, method, p) => {
      if (p === '/CosInfo/insertCosInfo') { maybeFail('registering'); return {errno: 0}; }
      return {data: url};
    };
    const promise = api.uploadTemplate(SESSION, file, 'expertApply', request, {fetch, COSClass: COS, checkpoint: value => { events.push(value); fs.writeFileSync(evidence, JSON.stringify(value)); }});
    if (failure === 'none') await promise; else await assert.rejects(promise, /lost/);
    const last = events.at(-1);
    assert.equal(last.stage, failure === 'none' ? 'verified' : failure);
    assert.equal(last.sha256.length, 64);
    if (failure !== 'authorizing') { assert.equal(last.key, key); assert.equal(last.url, url); }
    assert(!JSON.stringify(events).includes('SECRET-'));
    assert.equal(events.filter(e => e.stage === 'uploading').length, failure === 'authorizing' ? 0 : 1);
  }
});

test('inspect passes branch/admin selectors and selected Python is used for preflight and generation', async () => {
  const cli = require('../expert-form-cli.cjs'), cp = require('node:child_process'), original = cp.spawnSync;
  const dir = tmp(), mock = fixture(), source = syntheticDocx(dir), input = path.join(dir, 'plan.json');
  fs.writeFileSync(input, JSON.stringify({...PLAN, fields: [PLAN.fields[0]], template: {source, placements: [{field: 'name', table: 0, row: 0, col: 0}]}}));
  let selector; const calls = [], log = console.log; console.log = () => {};
  try {
    await cli.main(['inspect', '--sh-id', '986', '--branch-id', '5', '--admin-id', '7'], {load: value => {selector = value; return {...SESSION, branchId: '5', adminId: '7'};}, request: mock.request});
    assert.deepEqual(selector, {shId: '986', branchId: '5', adminId: '7'});
    cp.spawnSync = (exe, args, options) => { calls.push({exe, args}); return original(process.env.EXPERT_PYTHON || 'python', args, options); };
    await cli.main(['apply', '--input', input, '--run-dir', path.join(dir, 'run'), '--submit', '--no-upload', '--python', 'chosen-python.exe'], {load: () => SESSION, request: mock.request, superRequest: mock.superRequest});
    assert.equal(calls.length, 2); assert(calls.every(x => x.exe === 'chosen-python.exe'));
    assert(calls[0].args.includes('--validate-only')); assert(!calls[1].args.includes('--validate-only'));
  } finally { cp.spawnSync = original; console.log = log; }
});

test('invalid Python and document coordinates fail before any remote write', async () => {
  const dir = tmp(), source = syntheticDocx(dir);
  for (const invalidPython of [true, false]) {
    const mock = fixture(), request = mock.request; let writes = 0;
    mock.request = async (...args) => { if (args[1] !== 'get') writes++; return request(...args); };
    const plan = {...PLAN, fields: [PLAN.fields[0]], template: {source, placements: [{field: 'name', table: 0, row: invalidPython ? 0 : 99, col: 0}]}};
    await assert.rejects(applyFixture(mock, plan, path.join(dir, invalidPython ? 'python' : 'coords'), {template: true, python: invalidPython ? path.join(dir, 'missing-python.exe') : undefined}), /Python|Word/);
    assert.equal(writes, 0); assert.equal(mock.state.fields.length, 0);
  }
});

test('source skill ZIP includes expert runtime, docs, example, and every npm test entry', () => {
  const dir = tmp(), root = path.resolve(__dirname, '..'), archive = path.join(dir, 'skill.zip');
  const python = process.env.EXPERT_PYTHON || 'python';
  const built = spawnSync(python, [path.join(root, 'scripts/build-skill.py'), '--out', archive], {encoding: 'utf8', windowsHide: true});
  assert.equal(built.status, 0, built.stderr);
  const inspected = spawnSync(python, ['-c', 'import json,zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps(z.namelist()))', archive], {encoding: 'utf8', windowsHide: true});
  assert.equal(inspected.status, 0, inspected.stderr);
  const names = new Set(JSON.parse(inspected.stdout).map(x => x.replace(/^xiehuiyi-automatic\//, '')));
  const testFiles = JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).scripts.test.split(' ').filter(x => x.endsWith('.test.cjs'));
  for (const file of ['expert-form-cli.cjs', 'expert-form-api.cjs', 'scripts/expert_docx.py', '专家字段与申请表模板-使用说明.md', 'examples/expert-form-986.plan.json', ...testFiles]) assert(names.has(file), 'package missing ' + file);
  const extracted = path.join(dir, 'extracted');
  const unpacked = spawnSync(python, ['-c', 'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', archive, extracted], {encoding: 'utf8', windowsHide: true});
  assert.equal(unpacked.status, 0, unpacked.stderr);
  const help = spawnSync(process.execPath, [path.join(extracted, 'xiehuiyi-automatic/expert-form-cli.cjs'), '--help'], {cwd: dir, encoding: 'utf8', windowsHide: true, env: {...process.env, NODE_PATH: '', NODE_OPTIONS: ''}});
  assert.equal(help.status, 0, help.stderr); assert.match(help.stdout, /专家字段与申请表模板/);
});

test('plan validation requires pages, unique keys and typed placements', () => {
  assert.throws(() => api.normalizePlan({...PLAN, version: 2}, SESSION), /version/);
  assert.throws(() => api.normalizePlan({...PLAN, target: {shId: '1'}}, SESSION), /shId/);
  assert.throws(() => api.normalizePlan({...PLAN, pages: [{key: 'x'}]}, SESSION), /name/);
  assert.throws(() => api.normalizePlan({...PLAN, fields: [{...PLAN.fields[0], page: 'nope'}]}, SESSION), /page/);
  assert.throws(() => api.normalizePlan({...PLAN, fields: [{...PLAN.fields[0], type: 'video'}]}, SESSION), /type/);
  assert.throws(() => api.normalizePlan({...PLAN, fields: [{...PLAN.fields[0], type: 'subForm', repeat: 1}]}, SESSION), /columns/);
  const withTemplate = {...PLAN, template: {source: 'a.docx', placements: [{field: 'name', table: 0, row: 0, col: 0}]}};
  assert.equal(api.normalizePlan(withTemplate, SESSION).template.placements.length, 1);
  assert.throws(() => api.normalizePlan({...withTemplate, template: {source: 'a.docx', placements: [{field: 'ghost', table: 0, row: 0, col: 0}]}}, SESSION), /未定义/);
  assert.throws(() => api.normalizePlan({...withTemplate, template: {source: 'a.docx', placements: [{field: 'name', column: 'x', table: 0, row: 0, col: 0}]}}, SESSION), /子表/);
});

test('pool lookup by name, property and id rejects duplicates', () => {
  const pool = [{id: '1', fieldName: '姓名', fieldProperty: 'username'}, {id: '2', fieldName: '姓名', fieldProperty: 'other'}];
  assert.equal(api.findPoolSource([pool[0]], {poolName: '姓名'}).id, '1');
  assert.equal(api.findPoolSource(pool.slice(0, 1), {poolProperty: 'username'}).id, '1');
  assert.equal(api.findPoolSource(pool.slice(0, 1), {refId: '1'}).id, '1');
  assert.equal(api.findPoolSource(pool.slice(0, 1), {poolName: '不存在'}), null);
  assert.throws(() => api.findPoolSource(pool, {poolName: '姓名'}), /不唯一/);
  assert.throws(() => api.findPoolSource(pool, {refId: '9'}), /不存在/);
});

test('reference body keeps pool property/options and page assignment', () => {
  const source = {id: '7', fieldProperty: 'username', option: [{t: 'A'}], formParamLimit: {dateSize: 'month'}, required: true};
  const def = {key: 'x', label: '姓名', type: 'input'};
  const body = api.fieldBody(def, 'PG1', 3, source, {formId: 'F1', pageId: 'PG1'});
  assert.equal(body.refId, '7');
  assert.equal(body.fieldProperty, 'username');
  assert.equal(body.required, true);
  assert.equal(body.sortOrder, 3);
  assert.equal(body.subjectType, 28);
  assert.deepEqual(body.option, [{t: 'A'}]);
  const custom = api.fieldBody({key: 'y', label: '自定义', type: 'input'}, 'PG1', 4, null, {formId: 'F1', pageId: 'PG1'});
  assert.equal(custom.refId, '-1');
  assert.equal(custom.fieldProperty, '');
});

test('apply creates references, pool fields, subform columns and apply fields', async () => {
  const mock = fixture();
  const dir = path.join(tmp(), 'run');
  const plan = api.normalizePlan(PLAN, SESSION);
  const out = await api.applyPlan({plan, session: SESSION, request: mock.request, superRequest: mock.superRequest, runDir: dir, submit: true, template: false});
  const labels = out.report.created.map(x => x.kind + ':' + x.label);
  assert.ok(labels.includes('pool:从事专业年限'));
  assert.ok(labels.includes('field:姓名'));
  assert.ok(labels.includes('field:教育背景'));
  assert.ok(labels.includes('column:教育背景/学校'));
  assert.equal(out.report.skipped.length, 0);
  assert.equal(out.report.applyAdded.length, 3);
  assert.ok(fs.existsSync(path.join(dir, 'expert-form-report.json')));
  const name = mock.state.fields.find(f => f.fieldName === '姓名');
  assert.equal(name.refId, '9001');
  const edu = mock.state.fields.find(f => f.fieldName === '教育背景');
  assert.ok(edu.refForm);
  assert.equal(mock.state.subforms[edu.refForm][0].fieldName, '学校');
});

test('second apply skips existing fields and registers nothing twice', async () => {
  const mock = fixture();
  await api.applyPlan({plan: api.normalizePlan(PLAN, SESSION), session: SESSION, request: mock.request, superRequest: mock.superRequest, runDir: path.join(tmp(), 'run'), submit: true, template: false});
  const writesBefore = mock.state.fields.length + mock.state.pool.length;
  const out = await api.applyPlan({plan: api.normalizePlan(PLAN, SESSION), session: SESSION, request: mock.request, superRequest: mock.superRequest, runDir: path.join(tmp(), 'run'), submit: true, template: false});
  assert.equal(out.report.created.length, 0);
  assert.equal(out.report.skipped.length, 3);
  assert.equal(out.report.applyAdded.length, 0);
  assert.equal(mock.state.fields.length + mock.state.pool.length, writesBefore);
});

test('preview performs no writes and requires a new run directory on submit', async () => {
  const mock = fixture();
  const out = await api.applyPlan({plan: api.normalizePlan(PLAN, SESSION), session: SESSION, request: mock.request, superRequest: mock.superRequest, submit: false});
  assert.equal(out.report.preview, true);
  assert.equal(mock.state.fields.length, 0);
  await assert.rejects(api.applyPlan({plan: api.normalizePlan(PLAN, SESSION), session: SESSION, request: mock.request, superRequest: mock.superRequest, submit: true}), /run-dir/);
  const dir = tmp();
  await assert.rejects(api.applyPlan({plan: api.normalizePlan(PLAN, SESSION), session: SESSION, request: mock.request, superRequest: mock.superRequest, runDir: dir, submit: true, template: false}), /已存在/);
});

test('template upload authorizes, uploads, registers and verifies the stored URL', async () => {
  const file = path.join(tmp(), 'template.docx');
  fs.writeFileSync(file, Buffer.from('fake-docx'));
  const key = 'shy/986/expertApply/1/abc/template.docx';
  const url = 'https://console.shanghuiyidisk.com/' + key.split('/').map(encodeURIComponent).join('/');
  const calls = [];
  const fetch = async (target, init = {}) => {
    calls.push(String(target));
    if (String(target).includes('/resource/cos/authV2')) return {ok: true, json: async () => ({errno: 0, data: {key, credentials: {tmpSecretId: 'a', tmpSecretKey: 'b', sessionToken: 'c'}}})};
    if (String(target) === url) return {ok: true, arrayBuffer: async () => fs.readFileSync(file)};
    if (String(target).includes('/admin/expertApply/saveApplyDocTemplate')) return {ok: true, json: async () => ({errno: 0})};
    throw Error('unexpected fetch ' + target);
  };
  class COS {
    constructor(opts) { assert.equal(opts.SecretId, 'a'); }
    putObject(opts, cb) { assert.equal(opts.Key, key); cb(null, {statusCode: 200}); }
  }
  const request = async (session, method, p) => {
    if (p === '/CosInfo/insertCosInfo') return {errno: 0};
    if (p === '/expertApply/getApplyDocTemplate') return {data: url};
    throw Error('unexpected request ' + p);
  };
  const result = await api.uploadTemplate(SESSION, file, 'expertApply', request, {fetch, COSClass: COS});
  assert.equal(result.url, url);
  assert.equal(result.upload ? true : result.registered, true);
  assert.ok(calls.some(x => x.includes('/resource/cos/authV2')));
  assert.ok(calls.some(x => x === url));
});

test('docx helper writes {{id}} and [columnId] markers when Python is available', t => {
  const python = process.env.EXPERT_PYTHON || 'python';
  const probe = spawnSync(python, ['-c', 'import sys; print(sys.version_info[0])'], {encoding: 'utf8'});
  if (probe.error || probe.status !== 0) { t.skip('Python 不可用'); return; }
  const dir = tmp();
  const fixture = path.join(dir, 'form.docx');
  const script = 'import zipfile,sys\n' +
    'xml="""<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>附件1</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>姓名</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr><w:tr><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl><w:sectPr/></w:body></w:document>"""\n' +
    'z=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED);z.writestr("word/document.xml",xml);z.close()';
  const built = spawnSync(python, ['-c', script, fixture], {encoding: 'utf8'});
  assert.equal(built.status, 0, built.stderr);
  const spec = path.join(dir, 'spec.json');
  fs.writeFileSync(spec, JSON.stringify({stripBefore: '附件1', placements: [
    {table: 0, row: 0, col: 1, mode: 'replace', text: '{{11}}'},
    {table: 0, row: 1, col: 0, mode: 'replace', text: '[22]'},
  ]}));
  const out = path.join(dir, 'out.docx');
  const helper = path.join(__dirname, '..', 'scripts', 'expert_docx.py');
  const applied = spawnSync(python, [helper, 'apply', '--input', fixture, '--spec', spec, '--out', out], {encoding: 'utf8'});
  assert.equal(applied.status, 0, applied.stderr);
  const inspect = spawnSync(python, [helper, 'inspect', '--input', out, '--out', path.join(dir, 'i.json')], {encoding: 'utf8'});
  assert.equal(inspect.status, 0, inspect.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'i.json'), 'utf8'));
  assert.equal(report.tables[0].rows[0].cells[1].text, '{{11}}');
  assert.equal(report.tables[0].rows[1].cells[0].text, '[22]');
});
