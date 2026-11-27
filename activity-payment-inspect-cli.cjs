#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const {parseJson} = require('./packages/core/values.cjs');

const help = [
  'node activity-payment-inspect-cli.cjs order --input 输入.json --out 新报告.json',
  'node activity-payment-inspect-cli.cjs fees --input 输入.json --out 新报告.json',
  'node activity-payment-inspect-cli.cjs fee-items --input 输入.json --out 新报告.json',
  'order 按报名行读取订单摘要及明细，fees 读取收费统计，fee-items 读取活动报名收费项目。'
].join('\n');

async function main([command = 'help', ...argv] = process.argv.slice(2), deps = {}) {
  if (['help', '--help'].includes(command)) return {help};
  if (!['order', 'fees', 'fee-items'].includes(command)) throw Error('未知活动费用查询命令');
  const {values} = parseArgs({args: argv, options: {input: {type: 'string'}, out: {type: 'string'}}});
  if (!values.input || !values.out) throw Error('需要 --input 输入文件和 --out 新报告');
  const bytes = fs.readFileSync(values.input);
  const inputSha256 = createHash('sha256').update(bytes).digest('hex');
  return require('./packages/domain/activity-payment-inspect.cjs')[command](parseJson(bytes.toString('utf8')), values.out,
    {...deps, inputSha256});
}

if (require.main === module) main().then(value => console.log(JSON.stringify(value, null, 2))).catch(error => {
  console.error(error.message);
  process.exitCode = error.exitCode || 1;
});
module.exports = {main};
