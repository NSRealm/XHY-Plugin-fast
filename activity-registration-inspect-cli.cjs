#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const {query} = require('./packages/domain/activity-registration-inspect.cjs');
const {updatePassCard, verifyPassCard} = require('./packages/domain/activity-pass-card.cjs');
const {updateCapacity, verifyCapacity, updateName, verifyName} = require('./packages/domain/activity-table-update.cjs');
const {updateTableOrder, verifyTableOrder} = require('./packages/domain/activity-table-order.cjs');
const {updateUnallocatedSeat, verifyUnallocatedSeat} = require('./packages/domain/activity-unallocated-seat.cjs');
const {updateResourceDisplay, verifyResourceDisplay, updateGroupVisibility, verifyGroupVisibility} = require('./packages/domain/activity-resource-display.cjs');
const {updateResourceName, verifyResourceName} = require('./packages/domain/activity-resource-name.cjs');
const {updateResourceAssociations, verifyResourceAssociations} = require('./packages/domain/activity-resource-associations.cjs');
const {updateResourceLocation, verifyResourceLocation} = require('./packages/domain/activity-resource-location.cjs');
const {newReportPath} = require('./packages/domain/admin-transaction.cjs');
const {parseJson} = require('./packages/core/values.cjs');
const {writeNew} = require('./packages/core/runs/storage.cjs');

const help = [
  'node activity-registration-inspect-cli.cjs config --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs agendas --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs records --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs logs --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs experts --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs pass-card --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs print-fields --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs print-info --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs resources --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs resource-allocation --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs resource-detail --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs resource-tables --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs table-users --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs resource-customers --input 输入.json --out 新报告.json',
  'node activity-registration-inspect-cli.cjs pass-card-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-inspect-cli.cjs pass-card-verify --report 原写入报告.json',
  'node activity-registration-inspect-cli.cjs table-capacity-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-inspect-cli.cjs table-capacity-verify --report 原写入报告.json',
  'node activity-registration-inspect-cli.cjs table-name-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-inspect-cli.cjs table-name-verify --report 原写入报告.json',
  'node activity-registration-inspect-cli.cjs table-order-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-inspect-cli.cjs table-order-verify --report 原写入报告.json',
  'node activity-registration-inspect-cli.cjs unallocated-seat-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-inspect-cli.cjs unallocated-seat-verify --report 原写入报告.json',
  'node activity-registration-inspect-cli.cjs resource-display-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-inspect-cli.cjs resource-display-verify --report 原写入报告.json',
  'node activity-registration-inspect-cli.cjs resource-group-visibility-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-inspect-cli.cjs resource-group-visibility-verify --report 原写入报告.json',
  'node activity-registration-inspect-cli.cjs resource-name-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-inspect-cli.cjs resource-name-verify --report 原写入报告.json',
  'node activity-registration-inspect-cli.cjs resource-associations-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-inspect-cli.cjs resource-associations-verify --report 原写入报告.json',
  'node activity-registration-inspect-cli.cjs resource-location-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-inspect-cli.cjs resource-location-verify --report 原写入报告.json',
  '输入需显式指定普通协会身份。写操作默认预览，--submit 保存后回查。'
].join('\n');

const writes = {'pass-card-update': updatePassCard, 'table-capacity-update': updateCapacity,
  'table-name-update': updateName, 'table-order-update': updateTableOrder,
  'unallocated-seat-update': updateUnallocatedSeat, 'resource-display-update': updateResourceDisplay,
  'resource-group-visibility-update': updateGroupVisibility, 'resource-name-update': updateResourceName,
  'resource-associations-update': updateResourceAssociations, 'resource-location-update': updateResourceLocation};
const verifiers = {'pass-card-verify': verifyPassCard, 'table-capacity-verify': verifyCapacity,
  'table-name-verify': verifyName, 'table-order-verify': verifyTableOrder,
  'unallocated-seat-verify': verifyUnallocatedSeat, 'resource-display-verify': verifyResourceDisplay,
  'resource-group-visibility-verify': verifyGroupVisibility, 'resource-name-verify': verifyResourceName,
  'resource-associations-verify': verifyResourceAssociations, 'resource-location-verify': verifyResourceLocation};

async function main([command = 'help', ...argv] = process.argv.slice(2), deps = {}) {
  if (['help', '--help'].includes(command)) return {help};
  if (Object.hasOwn(verifiers, command)) {
    const {values} = parseArgs({args: argv, options: {report: {type: 'string'}}});
    if (!values.report) throw Error('需要 --report 原写入报告');
    return verifiers[command](values.report, deps);
  }
  const write = Object.hasOwn(writes, command);
  if (!write && !['config', 'agendas', 'records', 'logs', 'experts', 'pass-card', 'print-fields', 'print-info',
    'resources', 'resource-allocation', 'resource-detail', 'resource-tables', 'table-users', 'resource-customers'].includes(command)) {
    throw Error('未知活动报名查询操作');
  }
  const options = {input: {type: 'string'}, out: {type: 'string'}};
  if (write) options.submit = {type: 'boolean'};
  const {values} = parseArgs({args: argv, options});
  if (!values.input || !values.out) throw Error('需要 --input 输入文件和 --out 新报告');
  const bytes = fs.readFileSync(values.input);
  const input = parseJson(bytes.toString('utf8'));
  const inputSha256 = createHash('sha256').update(bytes).digest('hex');
  if (write) return writes[command](input, values.out, {...deps, submit: values.submit === true, inputSha256});
  const out = newReportPath(values.out);
  const report = await query(command, input, deps);
  writeNew(out, {...report, inputSha256});
  return {status: report.status, out, ...report.summary};
}

if (require.main === module) main().then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
  const suffix = Number.isSafeInteger(error.errno) ? '，errno=' + error.errno : '';
  console.error((error.code ? error.code + ' ' : '') + error.message + suffix);
  process.exitCode = error.exitCode || 1;
});
module.exports = {main};
