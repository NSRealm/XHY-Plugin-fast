'use strict';
const assert = require('node:assert/strict');
const {main} = require('../../activity-payment-inspect-cli.cjs');

const identity = {shId: '225', branchId: '7', adminId: '90071992547411901'};
const activityId = '90071992547411902';
const registrationId = '90071992547411903';
const signUpId = '90071992547411904';
const requestId = '90071992547411905';
const anotherId = '90071992547411906';
const session = {...identity, token: 'fixture-payment-inspect', zToken: 'fixture-payment-z', version: 'fixture'};
const paths = {activity: '/admin/activity/' + activityId + '/detailV3', config: '/admin/signUp/signInfo',
  list: '/admin/activity_user/list', details: '/admin/signUp/requestUserDetail', order: '/admin/signUp/requestOrder',
  fees: '/admin/activity_user/statActivityFeeCount', feeItems: '/admin/signUp/feeList'};
const input = (args = {}) => ({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId},
  args: {activityId, ...args}});
const response = data => new Response(JSON.stringify({errno: 0, data}));
const feeItems = [
  {id: '90071992547411908', shId: 225, suId: signUpId, feeType: 0, feeName: '合成收费项目',
    memberFee: '12.50', noMemberFee: 15, groupFee: '10.00', sortOrder: 2, online: true},
  {id: '90071992547411907', shId: '225', suId: signUpId, feeType: 14, feeName: '合成附加费用',
    memberFee: 0, noMemberFee: '0.00', groupFee: '', sortOrder: 1, online: false}
];

function backend({foreignConfig = false, foreignDetails = false, foreignOrder = false, foreignFees = false,
  absentLink = false, absentPayment = false, missingAnchor = false, duplicate = false, wrapped = false,
  emptyFees = false, malformedFees = false, registrationStatus = 6, feeItemsResponse, configSubject = activityId} = {}) {
  const calls = [];
  const group = [registrationId, anotherId].map(id => ({id, shId: 225, suId: signUpId, requestId,
    registrationId: -1, feeNames: '合成票种', username: '合成报名人'}));
  const row = {id: registrationId, shId: 225, suId: foreignConfig ? '91' : signUpId,
    requestId: absentLink ? '0' : requestId, activityId, registrationStatus};
  if (foreignDetails) group[1].requestId = '92';
  if (missingAnchor) group.shift();
  if (duplicate) group[1].id = registrationId;
  const fees = [{jobName: '合成分组甲', peopleNum: 2, totalMoney: '12.50'}, {jobName: '合成分组乙', peopleNum: 1, totalMoney: 0}];
  if (foreignFees) fees[0].activityId = '17';
  if (malformedFees) fees[0].peopleNum = [2];
  const payment = {orderFee: '12.50', refundFee: 0, totalFee: 12.5, username: '合成付款人', payStatus: 1};
  if (foreignOrder) payment.requestId = '93';
  const deps = {
    load(selected) { assert.deepEqual(selected, identity); return session; },
    async fetcher(url, init) {
      const target = new URL(url);
      assert.equal(target.origin, 'https://www.shanghuiyi.com');
      calls.push(target.pathname);
      if (target.pathname === paths.list) {
        assert.equal(init.method, 'POST');
        assert.deepEqual(JSON.parse(init.body), {shId: '225', branchId: 7, activityId, page: 1, size: 100, keyword: '',
          registrationStatus: registrationStatus === 0 ? 0 : 1, searchCondition: []});
        return response({total: 1, list: [row]});
      }
      assert.equal(init.method, 'GET');
      assert.equal(init.body, undefined);
      const params = Object.fromEntries(target.searchParams);
      const scope = {shId: '225', branchId: '7'};
      switch (target.pathname) {
        case paths.activity:
          assert.deepEqual(params, scope);
          return response({activity: {id: activityId, shId: 225}});
        case paths.config:
          assert.deepEqual(params, {...scope, subjectId: activityId, type: '1', cs: '12'});
          return response({id: signUpId, shId: 225, type: 1, subjectId: configSubject});
        case paths.details:
          assert.deepEqual(params, {...scope, requestId});
          return response(wrapped ? {list: group} : group);
        case paths.order:
          assert.deepEqual(params, {...scope, requestId});
          return response(absentPayment ? null : payment);
        case paths.fees:
          assert.deepEqual(params, {...scope, activityId});
          return response(emptyFees ? [] : fees);
        case paths.feeItems:
          assert.deepEqual(params, {...scope, suId: signUpId});
          return response(feeItemsResponse === undefined ? feeItems : feeItemsResponse);
        default:
          assert.fail('unexpected endpoint ' + target.pathname);
      }
    }
  };
  return {deps, calls, group, payment, fees};
}

if (require.main === module) {
  main(process.argv.slice(2), backend().deps).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  });
}
module.exports = {backend, identity, activityId, registrationId, signUpId, requestId, anotherId, paths, input, feeItems};
