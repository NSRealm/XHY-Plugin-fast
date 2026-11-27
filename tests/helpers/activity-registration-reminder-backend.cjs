'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {main} = require('../../activity-registration-reminder-cli.cjs');

const identity = {shId: '225', branchId: '7', adminId: '90071992547411401'};
const activityId = '90071992547411402';
const registrationIds = ['90071992547411403', '90071992547411404'];
const original = ['合成旧值', ''];
const session = {...identity, token: 'fixture-activity-reminder', zToken: 'fixture-reminder-z', version: 'fixture'};
const paths = {activity: '/admin/activity/' + activityId + '/detailV3',
  list: '/admin/activity_user/list', write: '/admin/activity_user/updateReminder'};
const input = args => ({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId},
  args: {activityId, ...args}});
const targets = (values = original) => values.map((expectedReminder, index) => ({registrationId: registrationIds[index], expectedReminder}));
const response = data => new Response(JSON.stringify({errno: 0, data}));

function backend({lockRoot, missing = false, foreign = false, removeField = false, partial = false,
  preservedChanged = false, responseLost = false} = {}) {
  const rows = registrationIds.map((id, index) => ({id, shId: 225, activityId, registrationStatus: 1, checkStatus: index,
    checkTime: null, adminNote: '合成管理员备注', agendaIds: ['91'], tagIds: ['92'], suId: '93', reminder: original[index]}));
  if (removeField) delete rows[0].reminder;
  if (foreign) rows[0].activityId = '18';
  const calls = [];
  const writes = [];
  const deps = {lockRoot,
    load(selected) { assert.deepEqual(selected, identity); return session; },
    async fetcher(url, init) {
      const endpoint = new URL(url);
      assert.equal(endpoint.origin, 'https://www.shanghuiyi.com');
      calls.push(endpoint.pathname);
      if (endpoint.pathname === paths.activity) {
        assert.equal(init.method, 'GET');
        assert.deepEqual(Object.fromEntries(endpoint.searchParams), {shId: identity.shId, branchId: identity.branchId});
        return response({activity: {id: activityId, shId: 225}});
      }
      assert.equal(init.method, 'POST');
      if (endpoint.pathname === paths.list) {
        assert.equal(init.headers['Content-Type'], 'application/json');
        assert.deepEqual(JSON.parse(init.body), {shId: identity.shId, branchId: 7, activityId, page: 1, size: 100,
          keyword: '', registrationStatus: 1, searchCondition: []});
        const list = rows.slice(0, missing ? 1 : rows.length);
        return response({total: list.length, list});
      }
      assert.equal(endpoint.pathname, paths.write);
      assert.equal(init.headers['Content-Type'], 'application/x-www-form-urlencoded');
      const body = Object.fromEntries(new URLSearchParams(init.body));
      assert.deepEqual(body, {shId: identity.shId, branchId: identity.branchId, id: body.id, reminder: body.reminder});
      assert.equal(typeof body.reminder, 'string');
      const ids = body.id.split(',');
      assert.ok(ids.length && ids.every(id => registrationIds.includes(id)));
      writes.push(body);
      const changed = partial ? ids.slice(0, 1) : ids;
      for (const row of rows.filter(row => changed.includes(row.id))) row.reminder = body.reminder;
      if (preservedChanged) rows[0].adminNote = '意外修改';
      if (responseLost) throw Error('fixture response lost');
      return response(null);
    }};
  return {deps, calls, writes, rows};
}

if (require.main === module) {
  const deps = backend({lockRoot: path.join(process.cwd(), 'fixture-locks')}).deps;
  main(process.argv.slice(2), deps).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  });
}
module.exports = {backend, identity, activityId, registrationIds, original, input, targets, paths};
