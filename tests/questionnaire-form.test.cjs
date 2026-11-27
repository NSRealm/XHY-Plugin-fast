'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {run, verifyReceipt} = require('../packages/domain/questionnaire/operations.cjs');
const {backend, input, identity, formId, pageId, fieldId, optionId} = require('./helpers/questionnaire-backend.cjs');

function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'questionnaire-form-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true, maxRetries: 8, retryDelay: 150}));
  const {state, deps} = backend({...options, lockRoot: path.join(dir, 'locks')});
  return {dir, state, deps, out: name => path.join(dir, name + '.json')};
}
const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const newRadio = {mode: 'create', pageId, paramType: 'radio', fieldName: '新题', options: [{t: '甲'}, {t: '乙'}]};

test('answers preserve long numeric IDs and paging filters; stats use the form owned by the questionnaire', async t => {
  const {state, deps, out} = fixture(t);
  const r = await run('answers', input({page: 2, size: 5, searchVal: '测试'}), out('rows'), deps);
  assert.equal(r.count, 2);
  const report = read(r.out);
  assert.equal(report.result.list[0].recordId, '90071992547419999');
  assert.deepEqual(report.identity, identity);
  assert.equal(state.calls[1].method, 'POST');
  assert.deepEqual([state.calls[1].p.page, state.calls[1].p.size, state.calls[1].p.searchVal], [2, 5, '测试']);
  await run('stats', input(), out('stats'), deps);
  assert.equal(state.calls.at(-1).method, 'GET');
  assert.deepEqual([state.calls.at(-1).p.formId, state.calls.at(-1).p.subjectType], [formId, '7']);
  assert.equal(read(out('stats')).summary.questionCount, 1);
  assert.equal(state.writes, 0);
});
test('empty pages succeed; malformed or foreign rows fail', async t => {
  for (const [i, result] of [{list: [], count: 0}, {list: [], count: null}, {list: [{questionnaireId: '2'}], count: 1}].entries()) {
    const {deps, out} = fixture(t, {answers: result});
    const job = run('answers', input(), out('answer' + i), deps);
    if (i === 0) assert.equal((await job).rowCount, 0);
    else { await assert.rejects(job); assert.equal(read(out('answer' + i)).status, 'failed'); }
  }
});
test('preflight verifies the questionnaire, form, page and identity before a write', async t => {
  for (const [options, changes] of [[{detail: {type: 4}}, {}], [{detail: {shId: '7'}}, {}], [{}, {formId: '7'}], [{}, {pageId: '7'}]]) {
    const {state, deps, out} = fixture(t, options);
    await assert.rejects(run('save-field', input({...newRadio, ...changes}), out('mismatch'), {...deps, submit: true}));
    assert.equal(state.writes, 0);
  }
  const {state, deps, out} = fixture(t);
  const foreign = {...input(), target: {shId: identity.shId, branchId: '3'}};
  await assert.rejects(run('stats', foreign, out('scope'), deps), /会话/);
  assert.equal(state.calls.length, 0);
});
test('save previews and then verifies an input or radio by the new ID; existing receipts prevent a second write', async t => {
  for (const args of [newRadio, {mode: 'create', pageId, paramType: 'input', fieldName: '意见', tipMsg: '请填写', limits: {maxLimitLength: 100}}]) {
    const {state, deps, out} = fixture(t);
    assert.equal((await run('save-field', input(args), out('preview'), deps)).status, 'preview');
    assert.equal(state.writes, 0);
    const result = await run('save-field', input(args), out('write'), {...deps, submit: true});
    assert.equal(result.fieldId, '90071992547410041');
    assert.equal(read(out('write')).status, 'verified');
    assert.equal((await verifyReceipt(out('write'), deps)).fieldId, result.fieldId);
    await assert.rejects(run('save-field', input(args), out('write'), {...deps, submit: true}), {code: 'EEXIST'});
    assert.equal(state.writes, 1);
  }
});
test('radio edit preserves option IDs and unrelated settings, and rejects unknown option IDs before sending', async t => {
  const {state, deps, out} = fixture(t);
  const args = {mode: 'edit', pageId, fieldId, options: [{id: optionId, t: '改名'}, {t: '乙'}], required: true};
  await run('save-field', input(args), out('edit'), {...deps, submit: true});
  const sent = state.calls.find(r => r.endpoint === '/form/save').p;
  assert.deepEqual(sent.option, [{id: optionId, t: '改名', j: 3}, {t: '乙'}]);
  assert.equal(sent.fullTips, '保留');
  assert.equal(Object.hasOwn(sent, 'answerItems'), false);
  assert.equal(state.fields[0].required, true);
  await assert.rejects(run('save-field', input({...args, options: [{id: '404', t: '未知'}]}), out('bad-option'), {...deps, submit: true}));
  assert.equal(state.writes, 1);
});
test('editing an input preserves limits omitted by the caller and verifies the known field ID', async t => {
  const {state, deps, out} = fixture(t);
  const original = state.fields[0];
  Object.assign(original, {paramType: 'input', option: [], formParamLimit: {minLimitLength: 2, maxLimitLength: 20}});
  const args = {mode: 'edit', pageId, fieldId, fieldName: '新题名', limits: {maxLimitLength: 40}};
  assert.equal((await run('save-field', input(args), out('input-edit'), {...deps, submit: true})).fieldId, fieldId);
  assert.deepEqual(state.fields[0].formParamLimit, {minLimitLength: 2, maxLimitLength: 40});
  assert.equal(state.fields[0].fieldName, '新题名');
  assert.equal(state.fields.length, 1);
});
test('after-send loss keeps the original receipt and reconciliation performs only reads', async t => {
  const {state, deps, out} = fixture(t, {dropResponse: true});
  await assert.rejects(run('save-field', input(newRadio), out('unknown'), {...deps, submit: true}), {exitCode: 4});
  assert.equal(read(out('unknown')).status, 'needsReview');
  assert.equal((await verifyReceipt(out('unknown'), deps)).mode, 'create');
  assert.equal(state.writes, 1);
  const changed = read(out('unknown'));
  changed.plan.payload.fieldName = '无效修改';
  fs.writeFileSync(out('altered'), JSON.stringify(changed));
  await assert.rejects(verifyReceipt(out('altered'), deps), /摘要/);
  assert.equal(state.writes, 1);
});
test('a rejected save or ambiguous readback is never marked verified', async t => {
  for (const [options, status] of [[{reject: true}, 'rejected'], [{afterSave: s => {s.fields[0].fieldName = '并发变更';}}, 'needsReview']]) {
    const {state, deps, out} = fixture(t, options);
    await assert.rejects(run('save-field', input(newRadio), out('bad'), {...deps, submit: true}));
    assert.equal(read(out('bad')).status, status);
    assert.equal(state.writes, 1);
  }
});
test('the existing required and sort domain operations pin the questionnaire scope and keep non-root branches', async t => {
  const {dir} = fixture(t);
  const {pathToFileURL} = require('node:url');
  const prevCwd = process.cwd();
  try {
  const pkg = path.join(__dirname, '..', 'plugins/questionnaire');
  const m = read(path.join(pkg, 'module/module.json'));
  assert.equal(read(path.join(pkg, 'profile.example.json')).modules[0].version, m.version);
  const w = await import(pathToFileURL(path.join(pkg, 'module/worker.mjs')).href);
  const services = [
    {serviceHandle: 'id', interface: 'xhy.identity/v1', operation: 'identify', effect: 'none'},
    {serviceHandle: 'rd', interface: 'xhy.admin.read/v1', operation: 'read', effect: 'externalRead'},
    {serviceHandle: 'wr', interface: 'xhy.admin.write/v1', operation: 'write', effect: 'externalWrite'},
  ];
  for (const name of ['required', 'sort']) {
    const opId = 'field.' + name;
    const op = m.operations.find(o => o.id === opId);
    assert.ok(op, 'missing operation ' + opId);
    assert.deepEqual(op.resourceScopes, ['questionnaire']);
    const opDir = path.join(dir, 'native-' + name);
    fs.mkdirSync(opDir);
    process.chdir(opDir);
    let requiredVal = false, sortVal = 1;
    const makeCtx = whoBranch => ({
      services,
      async service(handle, payload) {
        if (handle === 'id') return {output: {shId: identity.shId, branchId: whoBranch, adminId: identity.adminId}};
        if (handle === 'rd') return {output: {errno: 0, identity, data: [{id: pageId, shId: identity.shId, formId, pageFieldAnswers: [{fields: [{id: fieldId, fieldName: '测试题', required: requiredVal, sortOrder: sortVal}]}]}]}};
        if (payload.path === '/form/isRequired') requiredVal = payload.params.required === '1';
        if (payload.path === '/form/move') sortVal = Number(payload.params.sortOrder);
        return {output: {errno: 0, identity, data: true}, receipt: {effectId: 'e1', outcome: 'accepted', verification: 'passed', receiptDigest: '0'.repeat(64)}};
      },
      async artifact(meta) { return meta; },
      async progress() {},
    });
    const args = name === 'required' ? {required: 1} : {sortOrder: 2};
    const ok = await w[opId](input({formId, fieldId, ...args}), {}, makeCtx(identity.branchId));
    assert.equal(ok.identity.branchId, identity.branchId);
    assert.equal(ok.executionBoundary, 'isolated');
    const wrongDir = path.join(dir, name + '-mismatch');
    fs.mkdirSync(wrongDir);
    process.chdir(wrongDir);
    await assert.rejects(() => w[opId](input({formId, fieldId, ...args}), {}, makeCtx('0')), /冻结服务身份与输入目标\/身份不一致/);
  }
  } finally {
    process.chdir(prevCwd);
  }
});
