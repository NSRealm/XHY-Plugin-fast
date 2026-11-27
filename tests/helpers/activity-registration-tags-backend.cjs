'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {main} = require('../../activity-registration-tags-cli.cjs');

const identity = {shId: '225', branchId: '7', adminId: '90071992547411101'};
const activityId = '90071992547411102';
const registrationIds = ['90071992547411103', '90071992547411104'];
const tagId = '90071992547411105';
const original = [['90071992547411106'], []];
const session = {...identity, token: 'activity-tags-fixture', zToken: 'activity-tags-z', version: 'fixture'};
const paths = {
  detail: '/admin/activity/' + activityId + '/detailV3',
  definitions: '/admin/activityTag/list',
  participants: '/admin/activity_user/list',
  add: '/admin/activityTag/batchAddTags',
  remove: '/admin/activityTag/batchDeleteTags'
};
const input = (args = {}) => ({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId},
  args: {activityId, ...args}});
const targets = (tagged = []) => registrationIds.map((registrationId, index) => ({
  registrationId, expectedTagIds: tagged.includes(index) ? [...original[index], tagId] : [...original[index]]
}));
const success = data => new Response(JSON.stringify({errno: 0, data}));

function backend({lockRoot, activityType = 1, foreignTag = false, foreignActivity = false, missing = false,
  partial = false, protectedChanged = false, lostResponse = false, tagged = []} = {}) {
  const rows = targets(tagged).map((target, index) => ({id: target.registrationId, shId: 225, activityId,
    registrationStatus: 1, adminNote: '合成报名备注', checkStatus: index, suId: '98', agendaIds: ['81'],
    tagIds: target.expectedTagIds.length ? target.expectedTagIds : null}));
  const calls = [];
  const writes = [];
  const tagType = [4, 5].includes(activityType) ? 3 : 2;
  const deps = {lockRoot,
    load(selected) { assert.deepEqual(selected, identity); return session; },
    async fetcher(url, init) {
      const endpoint = new URL(url);
      calls.push(endpoint.pathname);
      assert.equal(endpoint.origin, 'https://www.shanghuiyi.com');
      if ([paths.detail, paths.definitions].includes(endpoint.pathname)) {
        assert.equal(init.method, 'GET');
        assert.equal(init.body, undefined);
        const params = {shId: identity.shId, branchId: identity.branchId};
        if (endpoint.pathname === paths.detail) {
          assert.deepEqual(Object.fromEntries(endpoint.searchParams), params);
          return success({activity: {id: activityId, shId: foreignActivity ? 226 : 225, activityType}});
        }
        assert.deepEqual(Object.fromEntries(endpoint.searchParams), {...params, type: String(tagType)});
        return new Response('{"errno":0,"data":[{"id":' + tagId + ',"tagName":"合成身份","shId":' +
          (foreignTag ? 226 : 225) + ',"type":' + tagType + '}]}');
      }
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Content-Type'], 'application/json');
      const body = JSON.parse(init.body);
      if (endpoint.pathname === paths.participants) {
        assert.deepEqual(body, {shId: identity.shId, branchId: 7, activityId, page: 1, size: 100,
          keyword: '', registrationStatus: 1, searchCondition: []});
        const list = rows.slice(0, missing ? 1 : rows.length);
        return success({total: list.length, list});
      }
      assert.ok([paths.add, paths.remove].includes(endpoint.pathname));
      assert.deepEqual(body, {shId: identity.shId, branchId: 7, tagId, signUserIds: body.signUserIds});
      assert.ok(body.signUserIds.length > 0 && body.signUserIds.every(id => registrationIds.includes(id)));
      writes.push({path: endpoint.pathname, body});
      const changed = (partial ? body.signUserIds.slice(0, 1) : body.signUserIds);
      for (const row of rows.filter(row => changed.includes(row.id))) {
        const ids = new Set(row.tagIds ?? []);
        if (endpoint.pathname === paths.add) ids.add(tagId);
        else ids.delete(tagId);
        row.tagIds = ids.size ? [...ids] : null;
      }
      if (protectedChanged) rows[0].checkTime = '2026-11-24 12:00:00';
      if (lostResponse) throw Error('synthetic response loss');
      return success(null);
    }};
  return {deps, rows, calls, writes};
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const deps = backend({lockRoot: path.join(process.cwd(), 'fixture-locks'), tagged: argv[0] === 'remove' ? [0, 1] : []}).deps;
  main(argv, deps).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  });
}
module.exports = {backend, identity, activityId, registrationIds, tagId, input, targets, original, paths};
