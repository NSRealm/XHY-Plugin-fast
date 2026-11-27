'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {main} = require('../../activity-registration-answers-cli.cjs');

const identity = {shId: '225', branchId: '7', adminId: '90071992547411801'};
const activityId = '90071992547411802';
const registrationId = '90071992547411803';
const signUpId = '90071992547411804';
const formId = '90071992547411805';
const answerId = '90071992547411806';
const otherAnswerId = '90071992547411807';
const fieldId = '90071992547411808';
const siblingFieldId = '90071992547411809';
const expertRecordId = '90071992547411810';
const expertFormId = '90071992547411811';
const beforeText = '合成单位原值';
const siblingText = '同组其他答案';
const session = {...identity, token: 'activity-answers-fixture', zToken: 'activity-answers-z', version: 'fixture'};
const paths = {activity: '/admin/activity/' + activityId + '/detailV3', config: '/admin/signUp/signInfo',
  list: '/admin/activity_user/list', experts: '/admin/signUp/signUpExpertList',
  form: '/admin/form/pageWithAnswer', update: '/admin/signUp/updateSingleFieldAns'};
const input = (args = {}) => ({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId},
  args: {activityId, registrationId, ...args}});
const expertInput = (args = {}) => ({...input(), args: {activityId, expertRecordId, ...args}});
const updateArgs = (args = {}) => ({fieldId, answerId, expectedText: beforeText, text: '合成单位新值', ...args});
const response = data => new Response(JSON.stringify({errno: 0, data}));
const expertRow = {id: expertRecordId, userId: '90071992547411812', expertId: '90071992547411813', signStatus: true};

function expertPages(pending = false) {
  const scope = {shId: 225, formId: expertFormId};
  const page = {...scope, id: 41};
  const field = {...scope, pageId: page.id, id: '90071992547411814', answer: '', answerItems: [], subFormAnswers: []};
  const group = {...scope, pageId: page.id, id: '90071992547411815', recordId: expertRecordId};
  const answer = {...field, recordId: expertRecordId, answerId: group.id, answer: '合成专家答案', answerItems: [{answer: '合成专家答案'}]};
  return [{...page, pageFieldAnswers: pending ? [{idx: 0, fields: [field]}] : [{...group, fields: [answer]}]}];
}

function backend({lockRoot, foreignGroup = false, foreignField = false, foreignSignup = false, noTextShape = false,
  noTargetChange = false, otherAnswerChanged = false, responseLost = false, empty = false, ordinaryTemplate = false,
  expert = {}} = {}) {
  const signup = {id: registrationId, shId: 225, activityId, suId: foreignSignup ? '14' : signUpId,
    registrationStatus: 1, checkStatus: 0, memberId: 0, companyId: 0, adminNote: '模拟备注', tagIds: ['56']};
  const formScope = {shId: 225, formId, pageId: 0, recordId: registrationId};
  const makeField = (id, groupId, answer, extra = {}) => ({
    ...formScope, id, answerId: groupId, paramType: 'input', fieldProperty: 'companyName',
    answerItems: [{answer}], answer, ...extra
  });
  const first = makeField(fieldId, answerId, beforeText, noTextShape ? {paramType: 'select'} : {});
  const sibling = makeField(siblingFieldId, answerId, siblingText, {fieldProperty: 'custom'});
  const other = makeField(fieldId, otherAnswerId, '第二个答案组的同一字段');
  const groups = [
    {...formScope, id: answerId, fields: [first, sibling]},
    {...formScope, id: otherAnswerId, fields: [other]}
  ];
  if (foreignGroup) groups[1].recordId = '18';
  if (foreignField) sibling.answerId = otherAnswerId;
  const expertRows = expert.rows ?? [{...expertRow, signStatus: !expert.pending}];
  const writes = [];
  const calls = [];
  const deps = {lockRoot,
    load(selected) { assert.deepEqual(selected, identity); return session; },
    async fetcher(url, init) {
      const endpoint = new URL(url);
      assert.equal(endpoint.origin, 'https://www.shanghuiyi.com');
      calls.push(endpoint.pathname);
      const scope = {shId: '225', branchId: '7'};
      if ([paths.activity, paths.config, paths.experts, paths.form].includes(endpoint.pathname)) {
        assert.equal(init.method, 'GET');
        const params = Object.fromEntries(endpoint.searchParams);
        if (endpoint.pathname === paths.activity) {
          assert.deepEqual(params, scope);
          return response({activity: {shId: 225, id: activityId}});
        }
        if (endpoint.pathname === paths.config) {
          assert.deepEqual(params, {...scope, subjectId: activityId, type: '1', cs: '12'});
          return response({id: signUpId, formId, expertForm: expert.formId ?? expertFormId, shId: 225, subjectId: activityId, type: 1});
        }
        if (endpoint.pathname === paths.experts) {
          const page = Number(params.page);
          assert.ok(Number.isInteger(page) && page >= 1);
          assert.deepEqual(params, {...scope, suId: signUpId, page: String(page), size: '100'});
          const offset = (page - 1) * 100;
          return response({total: expertRows.length, list: expertRows.slice(offset, offset + 100)});
        }
        if (params.formId === expertFormId) {
          assert.deepEqual(params, {...scope, formId: expertFormId, recordId: expertRecordId});
          return response(expert.pages ?? expertPages(expert.pending));
        }
        assert.deepEqual(params, {...scope, formId, recordId: registrationId});
        if (empty) return response([]);
        const templates = [{idx: 0, fields: [{id: fieldId, shId: 225, formId, pageId: 0, answerItems: []}]}];
        const data = [{id: 0, shId: 225, formId, pageFieldAnswers: ordinaryTemplate ? templates : groups}];
        return new Response(JSON.stringify({errno: 0, data}).replaceAll('"id":"' + answerId + '"', '"id":' + answerId));
      }
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Content-Type'], 'application/json');
      const body = JSON.parse(init.body);
      if (endpoint.pathname === paths.list) {
        assert.deepEqual(body, {shId: '225', branchId: 7, activityId, page: 1, size: 100,
          keyword: '', registrationStatus: 1, searchCondition: []});
        return response({total: 1, list: [signup]});
      }
      assert.equal(endpoint.pathname, paths.update);
      assert.deepEqual(body, {shId: '225', branchId: 7, recordId: registrationId, fieldId, answerId, answers: body.answers});
      assert.ok(Array.isArray(body.answers));
      writes.push(body);
      if (!noTargetChange) {
        first.answerItems = body.answers;
        first.answer = body.answers[0]?.answer ?? '';
      }
      if (otherAnswerChanged) {
        sibling.answerItems = [{answer: '非目标变化'}];
        sibling.answer = '非目标变化';
      }
      if (responseLost) throw Error('fixture lost response');
      return response(null);
    }};
  return {deps, calls, writes, first, sibling, other};
}

if (require.main === module) {
  main(process.argv.slice(2), backend({lockRoot: path.join(process.cwd(), 'fixture-locks')}).deps)
    .then(result => console.log(JSON.stringify(result))).catch(error => {
      console.error(error.message);
      process.exitCode = error.exitCode || 1;
    });
}
module.exports = {backend, identity, activityId, registrationId, signUpId, formId, answerId, fieldId, beforeText, siblingText,
  input, updateArgs, paths, expertInput, expertPages, expertRow, expertRecordId, expertFormId};
