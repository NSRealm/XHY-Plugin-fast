'use strict';
const assert = require('node:assert/strict');
const {main} = require('../../activity-registration-review-cli.cjs');

const identity = {shId: '225', branchId: '7', adminId: '90071992547412301'};
const activityId = '90071992547412302';
const signUpId = '90071992547412303';
const requestId = '90071992547412304';
const selectedFormId = '90071992547412305';
const currentFormId = '90071992547412306';
const session = {...identity, token: 'fixture-review', zToken: 'fixture-review-z', version: 'fixture'};
const paths = {activity: '/admin/activity/' + activityId + '/detailV3', config: '/admin/signUp/signInfo',
  list: '/admin/signUp/requestList', detail: '/admin/signUp/signUpUserList'};
const input = (args = {}) => ({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId},
  args: {activityId, ...args}});
const reply = value => new Response(JSON.stringify({errno: 0, data: value}));
const listed = (id, fields = {}) => ({requestId: id, suId: signUpId, formId: selectedFormId, title: '合成活动',
  username: '本地合成申请人', auditStatus: 1, ...fields});
const auditPending = {auditRow: {auditStatus: 0, cancelStatus: -2, totalFee: '0.01', payStatus: 1, refundStatus: 0},
  auditDetail: {auditStatus: '0', cancelStatus: -2}};

function backend({foreignList = false, foreignDetail = false, foreignUser = false, missing = false, duplicate = false,
  changedTotal = false, shortPage = false, emptyUsers = false, auditRow = {}, auditDetail = {}} = {}) {
  const calls = [];
  const paramsSeen = [];
  const pages = Array.from({length: 50}, (_, index) => listed(String(33000 + index)));
  const selected = listed(requestId, {auditStatus: -1, cancelStatus: -2, ...auditRow});
  const pending = [
    listed('73001', {auditStatus: 1, cancelStatus: 0, enableCancelAudit: true}),
    listed('73002', {auditStatus: 0, enableSignAudit: true})
  ];
  if (foreignList) pending[0].suId = '42';
  const detail = {subjectId: foreignDetail ? '73' : activityId, formId: selectedFormId, auditStatus: '-1', cancelStatus: -2,
    signUpUsers: emptyUsers ? [] : [{id: '90071992547412307', shId: 225, suId: signUpId,
      requestId: foreignUser ? '56' : requestId, username: '本地合成人员'}], ...auditDetail};
  const deps = {
    load(selected) { assert.deepEqual(selected, identity); return session; },
    async fetcher(url, init) {
      const target = new URL(url);
      assert.equal(target.origin, 'https://www.shanghuiyi.com');
      assert.equal(init.method, 'GET');
      assert.equal(init.body, undefined);
      calls.push(target.pathname);
      const params = Object.fromEntries(target.searchParams);
      const scope = {shId: '225', branchId: '7'};
      switch (target.pathname) {
        case paths.activity:
          assert.deepEqual(params, scope);
          return reply({activity: {shId: 225, id: activityId}});
        case paths.config:
          assert.deepEqual(params, {...scope, subjectId: activityId, type: '1', cs: '12'});
          return reply({id: signUpId, shId: 225, subjectId: activityId, type: 1, formId: currentFormId});
        case paths.list: {
          const {page, size, auditStatus, keyword, keyType} = params;
          assert.deepEqual(params, {...scope, suId: signUpId, page, size, auditStatus, keyword, keyType, type: '', feeId: ''});
          paramsSeen.push(params);
          if (auditStatus === '0') return reply({total: 2, list: pending});
          if (auditStatus === '-1') return reply({total: 0, list: []});
          assert.equal(auditStatus, '');
          assert.equal(size, '50');
          if (page === '1') return reply({total: 51, list: shortPage ? pages.slice(0, 49) : pages});
          assert.equal(page, '2');
          return reply({total: changedTotal ? 52 : 51, list: [missing ? listed('31001') : duplicate ? pages[0] : selected]});
        }
        case paths.detail:
          assert.deepEqual(params, {...scope, requestId});
          return reply(detail);
        default:
          assert.fail('unexpected endpoint ' + target.pathname);
      }
    }
  };
  return {deps, calls, paramsSeen, pending, selected, detail};
}

if (require.main === module) {
  const command = process.argv[2];
  const state = backend(command === 'audit-preview' ? auditPending : undefined);
  main(process.argv.slice(2), state.deps).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  });
}
module.exports = {backend, identity, activityId, signUpId, requestId, selectedFormId, paths, input, auditPending};
