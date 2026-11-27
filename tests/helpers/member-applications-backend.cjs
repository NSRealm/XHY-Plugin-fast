'use strict';
const assert = require('node:assert/strict');
const {main} = require('../../member-applications-cli.cjs');

const identity = {shId: '225', branchId: '7', adminId: '19'};
const session = {...identity, token: 'fixture-only-token', zToken: 'fixture-only-z', version: 'fixture'};
const applyId = '9223372036854775807';
const processId = '90071992547419999';
const nodeId = '17';
const nextNodeId = '18';
const privateAnswer = '合成申请答案';
const listParams = {shId: '225', branchId: '7', page: '2', limit: '7', auditStatus: '0', keyword: '单位 A&B'};
const target = {shId: identity.shId};
const input = args => ({target, identity: {branchId: identity.branchId, adminId: identity.adminId}, args});
const mockResponse = body => ({ok: true, status: 200, text: async () => body});

function backend() {
  const requests = [];
  let advanced = false;
  const deps = {
    load(selector) {
      assert.deepEqual(selector, identity);
      return session;
    },
    async fetcher(url, init) {
      const {origin, pathname, searchParams} = new URL(url);
      assert.equal(origin, 'https://www.shanghuiyi.com');
      assert.equal(init.redirect, 'error');
      requests.push(pathname);
      if (pathname === '/admin/process/audit') {
        assert.equal(init.method, 'POST');
        assert.equal(advanced, false);
        assert.deepEqual(JSON.parse(init.body), {shId: identity.shId, branchId: 7, userId: identity.adminId, processId, auditStatus: 1, auditRemark: ''});
        advanced = true;
        return mockResponse('{"errno":0,"data":null}');
      }
      assert.equal(init.method, 'GET');
      assert.equal(init.body, undefined);
      if (pathname === '/admin/apply_user/list') {
        assert.deepEqual(Object.fromEntries(searchParams), listParams);
        return mockResponse('{"errno":0,"data":{"count":"9","notAuditCount":9,"list":[{"id":' + applyId + ',"shId":225,"auditStatus":0}]}}');
      }
      assert.equal(pathname, '/admin/user_apply_config/getAnswerDetail');
      assert.deepEqual(Object.fromEntries(searchParams), {shId: '225', branchId: '7', applyId, showAll: 'true'});
      return mockResponse('{"errno":0,"data":{"userApply":{"id":' + applyId + ',"shId":225,"branchId":7,"auditStatus":0,"applyStatus":10,"memberId":0},' +
        '"processUserBo":{"processId":' + processId + ',"nodeId":' + (advanced ? nextNodeId : nodeId) + ',"nodeType":"operation","nodeName":"秘书处审核",' +
        '"passNode":{"id":"' + nextNodeId + '","type":"operation","sendMessage":false}},"pageList":[],' +
        '"ansMap":{"field":"' + privateAnswer + '","token":"' + session.token + '"}}}');
    }
  };
  return {deps, requests};
}

if (require.main === module) {
  main(process.argv.slice(2), backend().deps).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  });
}
module.exports = {identity, session, applyId, processId, nodeId, nextNodeId, privateAnswer, input, mockResponse, backend};
