#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const {parseJson} = require('./packages/core/values.cjs');

const help = [
  'node activity-registration-answers-cli.cjs inspect --input 输入.json --out 新报告.json',
  'node activity-registration-answers-cli.cjs expert-inspect --input 输入.json --out 新报告.json',
  'node activity-registration-answers-cli.cjs update-text --input 输入.json --out 新报告.json [--submit]',
  'node activity-registration-answers-cli.cjs verify --report 原写入报告.json',
  'update-text 默认预览，--submit 修改既有报名文本答案，verify 只读回查。'
].join('\n');

async function main([command = 'help', ...argv] = process.argv.slice(2), deps = {}) {
  if (['help', '--help'].includes(command)) return {help};
  const {inspect, inspectExpert, run, verify} = require('./packages/domain/activity-registration-answers.cjs');
  if (command === 'verify') {
    const {values} = parseArgs({args: argv, options: {report: {type: 'string'}}});
    if (!values.report) throw Error('需要 --report 原写入报告');
    return verify(values.report, deps);
  }
  if (!['inspect', 'expert-inspect', 'update-text'].includes(command)) throw Error('未知活动报名答案命令');
  const options = {input: {type: 'string'}, out: {type: 'string'}};
  if (command === 'update-text') options.submit = {type: 'boolean'};
  const {values} = parseArgs({args: argv, options});
  if (!values.input || !values.out) throw Error('需要 --input 输入文件和 --out 新报告');
  const bytes = fs.readFileSync(values.input);
  const input = parseJson(bytes.toString('utf8'));
  const inputSha256 = createHash('sha256').update(bytes).digest('hex');
  if (command === 'inspect') return inspect(input, values.out, {...deps, inputSha256});
  if (command === 'expert-inspect') return inspectExpert(input, values.out, {...deps, inputSha256});
  const {status, plan} = await run(input, values.out, {...deps, inputSha256, submit: values.submit === true});
  return {status, out: values.out, activityId: plan.activityId, registrationId: plan.registrationId, formId: plan.formId,
    signUpId: plan.signUpId, fieldId: plan.fieldId, answerId: plan.answerId};
}

if (require.main === module) main().then(value => console.log(JSON.stringify(value, null, 2))).catch(error => {
  console.error(error.message);
  process.exitCode = error.exitCode || 1;
});
module.exports = {main};
