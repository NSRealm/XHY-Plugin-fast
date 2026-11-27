#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const {parseJson} = require('./packages/core/values.cjs');

const help = [
  'node activity-registration-tags-cli.cjs list --input 输入.json --out 新报告.json',
  'node activity-registration-tags-cli.cjs add|remove --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-tags-cli.cjs verify --report 原写入报告.json',
  'add 和 remove 默认预览。--submit 实际执行，verify 只读回查。'
].join('\n');

async function main([command = 'help', ...argv] = process.argv.slice(2), deps = {}) {
  if (['help', '--help'].includes(command)) return {help};
  const {list, run, verify} = require('./packages/domain/activity-registration-tags.cjs');
  if (command === 'verify') {
    const {values} = parseArgs({args: argv, options: {report: {type: 'string'}}});
    if (!values.report) throw Error('需要 --report 原写入报告');
    return verify(values.report, deps);
  }
  if (!['list', 'add', 'remove'].includes(command)) throw Error('未知活动标签命令');
  const options = {input: {type: 'string'}, out: {type: 'string'}};
  if (command !== 'list') options.submit = {type: 'boolean'};
  const {values} = parseArgs({args: argv, options});
  if (!values.input || !values.out) throw Error('需要 --input 输入文件和 --out 新报告');
  const bytes = fs.readFileSync(values.input);
  const input = parseJson(bytes.toString('utf8'));
  const inputSha256 = createHash('sha256').update(bytes).digest('hex');
  if (command === 'list') return list(input, values.out, {...deps, inputSha256});
  const {status, plan} = await run(command, input, values.out, {...deps, submit: values.submit === true, inputSha256});
  return {status, out: values.out, activityId: plan.activityId, tagId: plan.tagId, operation: plan.operation,
    registrationIds: plan.targets.map(target => target.registrationId), writeCount: plan.writeIds.length};
}

if (require.main === module) main().then(value => console.log(JSON.stringify(value, null, 2))).catch(error => {
  console.error(error.message);
  process.exitCode = error.exitCode || 1;
});
module.exports = {main};
