#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const {parseJson} = require('./packages/core/values.cjs');

const help = [
  'node activity-registration-review-cli.cjs list --input 输入.json --out 新报告.json',
  'node activity-registration-review-cli.cjs detail --input 输入.json --out 新报告.json',
  'node activity-registration-review-cli.cjs audit-preview --input 输入.json --out 新报告.json',
  'list 查询审核列表，detail 查询申请详情及人员明细，audit-preview 生成单条报名审核预览。所有操作均为只读。'
].join('\n');

async function main([command = 'help', ...argv] = process.argv.slice(2), deps = {}) {
  if (['help', '--help'].includes(command)) return {help};
  if (!['list', 'detail', 'audit-preview'].includes(command)) throw Error('未知活动报名审核查询命令');
  const {values} = parseArgs({args: argv, options: {input: {type: 'string'}, out: {type: 'string'}}});
  if (!values.input || !values.out) throw Error('需要 --input 输入文件和 --out 新报告');
  const bytes = fs.readFileSync(values.input);
  return require('./packages/domain/activity-registration-review.cjs')[command](parseJson(bytes.toString('utf8')), values.out,
    {...deps, inputSha256: createHash('sha256').update(bytes).digest('hex')});
}

if (require.main === module) main().then(value => console.log(JSON.stringify(value, null, 2))).catch(error => {
  console.error(error.message);
  process.exitCode = error.exitCode || 1;
});
module.exports = {main};
