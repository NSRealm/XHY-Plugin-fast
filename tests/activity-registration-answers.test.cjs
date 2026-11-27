'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {main} = require('../activity-registration-answers-cli.cjs');
const {lockRegistrations} = require('../packages/domain/activity-registrations.cjs');
const {backend, identity, activityId, registrationId, signUpId, formId, answerId, fieldId, beforeText, siblingText,
  input, updateArgs, paths, expertInput, expertPages, expertRow, expertRecordId, expertFormId} =
  require('./helpers/activity-registration-answers-backend.cjs');

const moduleId = 'activity.registrations.answers';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-answers-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true, maxRetries: 8, retryDelay: 100}));
  return directory;
}

function fixture(t, options = {}) {
  const dir = temporary(t);
  const state = backend({lockRoot: path.join(dir, 'locks'), ...options});
  const out = name => path.join(dir, name + '.json');
  return {...state, out,
    async invoke(command, name, args, submit = false) {
      const source = out(name + '-input');
      save(source, command === 'expert-inspect' ? expertInput(args) : input(args));
      return main([command, '--input', source, '--out', out(name), ...(submit ? ['--submit'] : [])], state.deps);
    },
    verify: name => main(['verify', '--report', out(name)], state.deps)};
}

test('inspection discovers the activity form and binds direct answers to the requested row and group', async t => {
  const state = fixture(t);
  const summary = await state.invoke('inspect', 'read');
  assert.deepEqual(summary, {status: 'complete', out: state.out('read'), activityId, registrationId, formId, signUpId,
    pageCount: 1, fieldCount: 3});
  const report = read(state.out('read'));
  assert.equal(String(report.result[0].id), '0');
  assert.equal(report.result[0].pageFieldAnswers[0].id, answerId);
  assert.equal(report.result[0].pageFieldAnswers[0].fields[0].answer, beforeText);
  assert.ok(!JSON.stringify(summary).includes(beforeText));
  assert.deepEqual(state.calls, [paths.activity, paths.config, paths.list, paths.form]);
  const empty = fixture(t, {empty: true});
  assert.equal((await empty.invoke('inspect', 'empty')).pageCount, 0);
  assert.deepEqual(read(empty.out('empty')).result, []);
});

test('preview reads only and one JSON save changes exactly one field in one answer group, including clearing', async t => {
  const state = fixture(t);
  const text = '合成新文本 + & =\n第二行';
  assert.equal((await state.invoke('update-text', 'preview', updateArgs({text}))).status, 'preview');
  assert.equal(state.writes.length, 0);
  assert.equal((await state.invoke('update-text', 'replace', updateArgs({text}), true)).status, 'verified');
  const exact = {shId: '225', branchId: 7, recordId: registrationId, fieldId, answerId};
  assert.deepEqual(state.writes[0], {...exact, answers: [{answer: text}]});
  assert.equal(state.sibling.answer, siblingText);
  assert.equal(state.other.answer, '第二个答案组的同一字段');
  assert.equal((await state.invoke('update-text', 'clear', updateArgs({expectedText: text, text: ''}), true)).status, 'verified');
  assert.deepEqual(state.writes[1], {...exact, answers: []});
  assert.equal((await state.verify('clear')).verified, true);
  assert.equal(state.writes.length, 2);
});

test('foreign answer or registration scope, stale text, and unsupported encodings stop before sending', async t => {
  for (const [options, args, code] of [
    [{foreignGroup: true}, {}, 'SCOPE_MISMATCH'],
    [{foreignField: true}, {}, 'SCOPE_MISMATCH'],
    [{foreignSignup: true}, {}, 'SCOPE_MISMATCH'],
    [{}, {answerId: '43'}, 'SCOPE_MISMATCH'],
    [{}, {expectedText: '未匹配'}, 'READBACK_MISMATCH'],
    [{}, {text: beforeText}, 'INVALID_INPUT'],
    [{noTextShape: true}, {}, 'RESPONSE_INVALID']
  ]) {
    const state = fixture(t, options);
    await assert.rejects(state.invoke('update-text', 'blocked', updateArgs(args), true), {code});
    assert.equal(state.writes.length, 0);
    assert.equal(fs.existsSync(state.out('blocked')), false);
  }
});

test('missing target changes and sibling changes require review, while lost responses can be checked without retransmission', async t => {
  for (const [options, code, verified] of [
    [{noTargetChange: true}, 'READBACK_MISMATCH', false],
    [{otherAnswerChanged: true}, 'READBACK_MISMATCH', false],
    [{responseLost: true}, 'NETWORK_UNKNOWN', true]
  ]) {
    const state = fixture(t, options);
    if (options.responseLost) {
      const release = lockRegistrations(identity, [registrationId], state.deps);
      try {
        await assert.rejects(state.invoke('update-text', 'locked', updateArgs(), true), {code: 'RUN_LOCKED'});
        assert.deepEqual(state.calls, []);
      } finally { release(); }
    }
    await assert.rejects(state.invoke('update-text', 'submitted', updateArgs(), true), {code});
    const report = read(state.out('submitted'));
    assert.equal(report.status, 'needsReview');
    if (options.otherAnswerChanged) assert.equal(report.after.preservedMatched, false);
    assert.equal((await state.verify('submitted')).verified, verified);
    assert.equal(state.writes.length, 1);
  }
});

test('expert inspection binds the expert record and preserves both saved answers and empty templates', async t => {
  for (const pending of [false, true]) {
    const state = fixture(t, {expert: {pending}});
    const summary = await state.invoke('expert-inspect', 'expert');
    assert.deepEqual(summary, {status:'complete',out:state.out('expert'),activityId,expertRecordId,expertFormId,signUpId,
      submitted:!pending,pageCount:1,fieldCount:1,answerGroupCount:pending?0:1});
    assert.deepEqual(state.calls, [paths.activity,paths.config,paths.experts,paths.form]);
    assert.deepEqual(read(state.out('expert')).result, expertPages(pending));
    assert.ok(!JSON.stringify(summary).includes('合成专家答案'));
    assert.equal(state.writes.length,0);
  }
});

test('expert inspection finds records across pages before sending a form query', async t => {
  const rows = [...Array.from({length:100},(_,index)=>({id:String(400+index)})), expertRow];
  const state = fixture(t, {expert:{rows}});
  const summary = await state.invoke('expert-inspect', 'second-page');
  assert.equal(summary.expertRecordId, expertRecordId);
  assert.deepEqual(state.calls, [paths.activity,paths.config,paths.experts,paths.experts,paths.form]);

  const missing = fixture(t);
  await assert.rejects(missing.invoke('expert-inspect','wrong-id',{expertRecordId:expertRow.expertId}), {code:'SCOPE_MISMATCH'});
  assert.equal(missing.calls.includes(paths.form),false);
  const noForm = fixture(t, {expert:{formId:'0'}});
  await assert.rejects(noForm.invoke('expert-inspect','no-form'), {code:'SCOPE_MISMATCH'});
  assert.equal(noForm.calls.includes(paths.form),false);
});

test('expert inspection rejects foreign records and unbound answers while ordinary writes retain strict answer-group checks', async t => {
  const wrongScope = expertPages();
  wrongScope[0].pageFieldAnswers[0].recordId = '73';
  const unbound = expertPages(true);
  unbound[0].pageFieldAnswers[0].fields[0].answerItems = [{answer:'未绑定文本'}];
  for (const pages of [wrongScope, unbound]) {
    const state = fixture(t, {expert:{pages}});
    await assert.rejects(state.invoke('expert-inspect','bad-scope'), {code:'SCOPE_MISMATCH'});
    assert.equal(fs.existsSync(state.out('bad-scope')),false);
  }
  const ordinary = fixture(t, {ordinaryTemplate:true});
  await assert.rejects(ordinary.invoke('update-text','ordinary-template',updateArgs(),true), {code:'SCOPE_MISMATCH'});
  assert.equal(ordinary.writes.length,0);
});

test('installed read and update-text workers validate output boundaries and bind report hashes', {timeout: 90000}, async t => {
  const dir = temporary(t);
  const {createInstalledActivityRunner, adaptLegacyBackendDeps} = require('./helpers/activity-native-runner.cjs');
  const runner = await createInstalledActivityRunner(dir);
  for (const command of ['inspect', 'expert-inspect', 'update-text']) {
    const write = command === 'update-text';
    const expert = command === 'expert-inspect';
    const state = backend({lockRoot: path.join(dir, 'locks-' + command)});
    const status = await runner.runOperation(
      'registration.answers.' + command,
      expert ? expertInput() : input(write ? updateArgs() : {}),
      adaptLegacyBackendDeps(state.deps)
    );
    assert.equal(status.status, 'completed');
    assert.equal(status.cleanupStatus, 'verified');
    assert.equal(status.output.capabilityId, expert ? 'activity.registrations.experts.answers.inspect' : moduleId + (write ? '.text.update' : '.inspect'));
    assert.equal(status.output.executionBoundary, 'isolated');
    if (write) assert.equal(status.output.writeTracking, 'framework-broker');
    assert.deepEqual(status.output.identity, identity);
    const data = status.output.data;
    assert.equal(expert ? data.expertFormId : data.formId, expert ? expertFormId : formId);
    assert.equal(data.signUpId, signUpId);
    assert.equal(expert ? data.expertRecordId : data.registrationId, expert ? expertRecordId : registrationId);
    if (write) {
      assert.equal(data.fieldId, fieldId);
      assert.equal(data.answerId, answerId);
      assert.equal(data.verified, true);
    } else if (expert) {
      assert.equal(data.fieldCount, 1);
      assert.equal(data.answerGroupCount, 1);
      assert.equal(data.submitted, true);
    } else assert.equal(data.fieldCount, 3);
    assert.equal(createHash('sha256').update(fs.readFileSync(data.reportFile)).digest('hex'), data.reportSha256);
  }
});
