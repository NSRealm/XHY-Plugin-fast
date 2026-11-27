#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const {parseJson} = require('./packages/core/values.cjs');

const help = [
  'node activity-registration-note-cli.cjs update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-note-cli.cjs batch-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-note-cli.cjs verify --report 原报告.json',
  'update 和 batch-update 默认预览。--submit 修改备注，verify 只读核验原计划。'
].join('\n');

async function main([command = 'help', ...argv] = process.argv.slice(2), deps = {}) {
  if (['help', '--help'].includes(command)) return {help};
  const {run, runBatch, verify} = require('./packages/domain/activity-registration-note.cjs');
  if (command === 'verify') {
    const {values} = parseArgs({args: argv, options: {report: {type: 'string'}}});
    if (!values.report) throw Error('需要 --report 原写入报告');
    const result = await verify(values.report, deps);
    return result.registrations
      ? {activityId: result.activityId, registrations: result.registrations, verified: result.verified}
      : {activityId: result.activityId, registrationId: result.registrationId, verified: result.verified};
  }
  const operations = {update: run, 'batch-update': runBatch};
  if (!Object.hasOwn(operations, command)) throw Error('未知活动报名备注命令');
  const {values} = parseArgs({args: argv, options: {input: {type: 'string'}, out: {type: 'string'}, submit: {type: 'boolean'}}});
  if (!values.input || !values.out) throw Error('需要 --input 输入文件和 --out 新报告');
  const bytes = fs.readFileSync(values.input);
  const report = await operations[command](parseJson(bytes.toString('utf8')), values.out, {
    ...deps, submit: values.submit === true, inputSha256: createHash('sha256').update(bytes).digest('hex')
  });
  const summary = command === 'update' ? {registrationId: report.plan.registrationId}
    : {registrationIds: report.plan.targets.map(target => target.registrationId), changeCount: report.plan.writeIds.length};
  return {status: report.status, out: values.out, activityId: report.plan.activityId, ...summary};
}

if (require.main === module) main().then(value => console.log(JSON.stringify(value, null, 2))).catch(error => {
  console.error(error.message);
  process.exitCode = error.exitCode || 1;
});
module.exports = {main};
