#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const {parseJson} = require('./packages/core/values.cjs');

const help = [
  'node activity-registration-reminder-cli.cjs update --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-reminder-cli.cjs verify --report 原写入报告.json',
  'update 为同一活动的一条或多条报名设置温馨提示，默认预览。--submit 实际执行，verify 只读回查。'
].join('\n');

async function main([command = 'help', ...argv] = process.argv.slice(2), deps = {}) {
  if (['help', '--help'].includes(command)) return {help};
  const {run, verify} = require('./packages/domain/activity-registration-reminder.cjs');
  if (command === 'verify') {
    const {values} = parseArgs({args: argv, options: {report: {type: 'string'}}});
    if (!values.report) throw Error('需要 --report 原写入报告');
    return verify(values.report, deps);
  }
  if (command !== 'update') throw Error('未知活动报名温馨提示命令');
  const {values} = parseArgs({args: argv, options: {input: {type: 'string'}, out: {type: 'string'}, submit: {type: 'boolean'}}});
  if (!values.input || !values.out) throw Error('需要 --input 输入文件和 --out 新报告');
  const bytes = fs.readFileSync(values.input);
  const report = await run(parseJson(bytes.toString('utf8')), values.out, {
    ...deps, submit: values.submit === true, inputSha256: createHash('sha256').update(bytes).digest('hex')
  });
  const {activityId, targets, writeIds} = report.plan;
  return {status: report.status, out: values.out, activityId, registrationIds: targets.map(target => target.registrationId),
    updatedCount: writeIds.length};
}

if (require.main === module) main().then(value => console.log(JSON.stringify(value, null, 2))).catch(error => {
  console.error(error.message);
  process.exitCode = error.exitCode || 1;
});
module.exports = {main};
