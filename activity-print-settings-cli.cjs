#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const {parseJson} = require('./packages/core/values.cjs');

const help = [
  'node activity-print-settings-cli.cjs inspect --input 输入.json --out 新报告.json',
  'node activity-print-settings-cli.cjs card-inspect --input 输入.json --out 新报告.json',
  'node activity-print-settings-cli.cjs update --input 输入.json --out 新报告.json [--submit]',
  'node activity-print-settings-cli.cjs card-update --input 输入.json --out 新报告.json [--submit]',
  'node activity-print-settings-cli.cjs verify --report 原写入报告.json',
  'update 和 card-update 默认预览，--submit 修改既有配置。verify 只读核验。'
].join('\n');

async function main([command = 'help', ...argv] = process.argv.slice(2), deps = {}) {
  if (['help', '--help'].includes(command)) return {help};
  const {inspect, run, verify} = require('./packages/domain/activity-print-settings.cjs');
  if (command === 'verify') {
    const {values} = parseArgs({args: argv, options: {report: {type: 'string'}}});
    if (!values.report) throw Error('需要 --report 原写入报告');
    return verify(values.report, deps);
  }
  if (!['inspect', 'card-inspect', 'update', 'card-update'].includes(command)) throw Error('未知活动打印配置命令');
  const card = command === 'card-update';
  const write = command === 'update' || card;
  const options = {input: {type: 'string'}, out: {type: 'string'}};
  if (write) options.submit = {type: 'boolean'};
  const {values} = parseArgs({args: argv, options});
  if (!values.input || !values.out) throw Error('需要 --input 输入文件和 --out 新报告');
  const bytes = fs.readFileSync(values.input);
  const input = parseJson(bytes.toString('utf8'));
  const inputSha256 = createHash('sha256').update(bytes).digest('hex');
  if (!write) return inspect(input, values.out, {...deps, inputSha256, card: command === 'card-inspect'});
  const {status, plan} = await run(input, values.out, {...deps, inputSha256, card, submit: values.submit === true});
  return {status, out: values.out, activityId: plan.activityId, settingsId: plan.settingsId,
    ...(card ? {itemCount: plan.itemCount} : {changedFields: plan.changedFields})};
}

if (require.main === module) main().then(value => console.log(JSON.stringify(value, null, 2))).catch(error => {
  console.error(error.message);
  process.exitCode = error.exitCode || 1;
});
module.exports = {main};
