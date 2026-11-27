'use strict';
// Synthetic HTTP boundary shared by the CLI tests and the installed worker smoke test.
const path = require('node:path');
const {parseJson} = require('../../packages/core/values.cjs');
const identity = {shId: '701', branchId: '90071992547410013', adminId: '90071992547410017'};
const formId = '90071992547410023', pageId = '90071992547410027';
const fieldId = '90071992547410031', optionId = '90071992547410033';
const questionnaireId = '19';
function input(args = {}) {
  return {target: {shId: identity.shId, branchId: identity.branchId}, identity: {adminId: identity.adminId},
    args: {questionnaireId, ...args}};
}
function backend(options = {}) {
  const state = {writes: 0, calls: [], fields: [{id: fieldId, formId, pageId, shId: identity.shId,
    paramType: 'radio', fieldName: '选择', refId: '-1', sortOrder: 1, editable: true, required: false,
    formParamLimit: {}, fullTips: '保留', onShow: 1, option: [{id: optionId, t: '甲', j: 3}],
    answerItems: [], updateTime: '2026-01-01'}]};
  const session = {...identity, version: 'fixture', token: 'offline-only-token', zToken: 'offline-only-ztoken'};
  const json = body => new Response(JSON.stringify(body), {headers: {'Content-Type': 'application/json'}});
  async function fetcher(url, init) {
    const u = new URL(url);
    const endpoint = u.pathname.slice('/admin'.length);
    const p = init.body ? parseJson(init.body) : Object.fromEntries(u.searchParams);
    state.calls.push({endpoint, p, method: init.method});
    if (String(p.shId) !== identity.shId || String(p.branchId) !== identity.branchId) throw Error('fixture identity mismatch');
    if (endpoint === '/questionnaire/questionnaireDetail') return json({errno: 0, data: {shId: identity.shId,
      id: questionnaireId, formId, type: 0, ...options.detail}});
    if (endpoint === '/form/pageWithAnswer') return json({errno: 0, data: [{id: pageId, shId: identity.shId,
      formId, pageFieldAnswers: [{idx: 0, fields: state.fields}]}]});
    if (endpoint === '/questionnaire/getUserListByQuestionnaireId') {
      if (options.answers !== undefined) return json({errno: 0, data: options.answers});
      return new Response('{"errno":0,"data":{"list":[{"recordId":90071992547419999,"note":"synthetic answer"}],"count":2,"notCommitList":[]}}');
    }
    if (endpoint === '/form/answerStat') return json({errno: 0, data: [{questionId: fieldId, answerCount: 2, list: []}]});
    if (endpoint !== '/form/save') throw Error('unknown fixture request');
    state.writes++;
    if (options.reject) return json({errno: 403, errmsg: 'fixture rejection'});
    const previous = state.fields.find(f => f.id === p.id);
    const saved = {...previous, ...p, id: p.id ?? '90071992547410041',
      option: p.option.map((o, i) => ({...o, id: o.id ?? String(51 + i)}))};
    if (previous) state.fields[state.fields.indexOf(previous)] = saved;
    else state.fields.push(saved);
    if (options.afterSave) options.afterSave(state);
    if (options.dropResponse) throw Error('synthetic connection loss after commit');
    return json({errno: 0}); // Observed form/save may omit data and the new ID.
  }
  return {state, deps: {load: () => session, fetcher, lockRoot: options.lockRoot}};
}
if (require.main === module) {
  const {deps} = backend({lockRoot: path.join(process.cwd(), 'synthetic-locks')});
  require('../../questionnaire-cli.cjs').main(process.argv.slice(2), deps)
    .catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
}
module.exports = {backend, input, identity, questionnaireId, formId, pageId, fieldId, optionId};
