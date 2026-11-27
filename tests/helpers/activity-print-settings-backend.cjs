'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const {main} = require('../../activity-print-settings-cli.cjs');

const identity = {shId: '225', branchId: '7', adminId: '90071992547411501'};
const activityId = '90071992547411502';
const settingsId = '90071992547411503';
const expectedSettings = {showMobile: true, showRoom: true, canEditPrintInfo: false, printUnitPrice: '3.50', feeName: '合成费用'};
const session = {...identity, token: 'print-settings-fixture', zToken: 'print-settings-z', version: 'fixture'};
const paths = {detail: '/admin/activity/' + activityId + '/detailV3', inspect: '/admin/activity/getPrinterSetting',
  update: '/admin/activity/savePrinterSetting'};
const template = '{"backgroundImage":"","items":[{"type":"resource","resourceId":90071992547411504}],"paperWidth":60}';
const updatedTemplate = template.replace('"paperWidth":60', '"paperWidth":72');
const input = (args = {}) => ({target: {shId: identity.shId}, identity: {branchId: identity.branchId, adminId: identity.adminId},
  args: {activityId, ...args}});
const updateInput = (args = {}) => ({settingsId, expectedSettings, changes: {showRoom: false}, ...args});
const cardInput = (args = {}) => ({settingsId, expectedLayoutJson: template, layoutJson: updatedTemplate, ...args});
const reply = data => new Response(JSON.stringify({errno: 0, data}));

function backend({lockRoot, empty = false, foreign = false, numericId = false, malformed = false,
  partial = false, templateTouched = false, settingsTouched = false, lost = false} = {}) {
  const state = {id: numericId ? 271 : settingsId, shId: 225, activityId,
    ...expectedSettings, nameCardConfig: template, createTime: '2026-11-24 10:00:00', updateTime: '2026-11-24 10:01:00'};
  if (foreign) state.activityId = '431';
  if (malformed) delete state.feeName;
  const calls = [];
  const writes = [];
  const deps = {lockRoot,
    load(selected) { assert.deepEqual(selected, identity); return session; },
    async fetcher(url, init) {
      const endpoint = new URL(url);
      assert.equal(endpoint.origin, 'https://www.shanghuiyi.com');
      calls.push(endpoint.pathname);
      const scope = {shId: identity.shId, branchId: identity.branchId};
      if (endpoint.pathname === paths.detail) {
        assert.equal(init.method, 'GET');
        assert.deepEqual(Object.fromEntries(endpoint.searchParams), scope);
        return reply({activity: {shId: 225, id: activityId}});
      }
      if (endpoint.pathname === paths.inspect) {
        assert.equal(init.method, 'GET');
        assert.equal(init.body, undefined);
        assert.deepEqual(Object.fromEntries(endpoint.searchParams), {...scope, activityId});
        if (empty) return reply(null);
        if (numericId) return reply(state);
        return new Response(JSON.stringify({errno: 0, data: state}).replace('"id":"' + settingsId + '"', '"id":' + settingsId));
      }
      assert.equal(endpoint.pathname, paths.update);
      assert.equal(init.method, 'POST');
      assert.equal(init.headers['Content-Type'], 'application/json');
      const body = JSON.parse(init.body);
      assert.equal(body.shId, identity.shId);
      assert.equal(body.branchId, 7);
      assert.equal(body.activityId, activityId);
      writes.push(body);
      if (Object.hasOwn(body, 'nameCardConfig')) {
        assert.deepEqual(Object.keys(body).sort(), ['activityId', 'branchId', 'nameCardConfig', 'shId']);
        if (!partial) state.nameCardConfig = body.nameCardConfig;
        if (settingsTouched) state.showRoom = !state.showRoom;
      } else {
        assert.deepEqual(Object.keys(body).sort(), ['shId', 'branchId', 'activityId', 'id', ...Object.keys(expectedSettings)].sort());
        assert.equal(body.id, state.id);
        for (const key of Object.keys(expectedSettings)) {
          if (!(partial && key === 'showRoom')) state[key] = body[key];
        }
        if (templateTouched) state.nameCardConfig = '意外改变';
      }
      state.updateTime = '2026-11-24 10:02:00';
      if (lost) throw Error('response lost after fixture write');
      return reply(null);
    }};
  return {deps, calls, writes, state};
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  main(argv, backend({empty: argv[0] === 'inspect', lockRoot: path.join(process.cwd(), 'fixture-locks')}).deps)
    .then(result => console.log(JSON.stringify(result))).catch(error => {
      console.error(error.message);
      process.exitCode = error.exitCode || 1;
    });
}

module.exports = {backend, identity, activityId, settingsId, expectedSettings, paths, input, updateInput,
  cardInput, template, updatedTemplate};
