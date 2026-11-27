#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const {query} = require('./packages/domain/member-applications.cjs');
const {parseJson} = require('./packages/core/values.cjs');
const {writeNew} = require('./packages/core/runs/storage.cjs');

const help = [
  'node member-applications-cli.cjs list --input 输入.json --out 新报告.json',
  'node member-applications-cli.cjs detail --input 输入.json --out 新报告.json',
  'node member-applications-cli.cjs audit --input 输入.json --out 新报告.json [--submit]',
  'node member-applications-cli.cjs verify-audit --report 原写入报告.json',
  '使用普通协会会话。audit 默认预览，--submit 执行固定节点的通过操作。'
].join('\n');

async function main([command = 'help', ...argv] = process.argv.slice(2), deps = {}) {
  if (['help', '--help'].includes(command)) return {help};
  if (command === 'verify-audit') {
    const {values} = parseArgs({args: argv, options: {report: {type: 'string'}}});
    if (!values.report) throw Error('需要 --report 原写入报告');
    return require('./packages/domain/member-application-audit.cjs').verify(values.report, deps);
  }
  if (!['list', 'detail', 'audit'].includes(command)) throw Error('操作必须为 list、detail 或 audit');
  const options = {input: {type: 'string'}, out: {type: 'string'}};
  if (command === 'audit') options.submit = {type: 'boolean'};
  const {values} = parseArgs({args: argv, options});
  if (!values.input || !values.out) throw Error('需要 --input 输入文件和 --out 新报告');
  if (command === 'audit') {
    const bytes = fs.readFileSync(values.input);
    const {run} = require('./packages/domain/member-application-audit.cjs');
    const report = await run(parseJson(bytes.toString('utf8')), values.out, {
      ...deps, submit: values.submit === true, inputSha256: createHash('sha256').update(bytes).digest('hex')
    });
    return {status: report.status, out: values.out, applyId: report.plan.applyId, next: report.plan.next,
      ...(report.after ? {after: report.after} : {})};
  }
  const out = path.resolve(values.out);
  const parent = fs.realpathSync(path.dirname(out));
  if ([out, parent].some(name => name.split(/[\\/]/).some(part => ['.git', '.private'].includes(part.toLowerCase())))) {
    throw Error('报告不能保存在凭证或 Git 目录');
  }
  if (fs.existsSync(out)) throw Error('指定报告已存在');
  const input = fs.readFileSync(values.input);
  const report = await query(command, parseJson(input.toString('utf8')), deps);
  writeNew(out, {...report, inputSha256: createHash('sha256').update(input).digest('hex')});
  return {status: report.status, out, ...report.summary};
}

if (require.main === module) {
  main().then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  });
}
module.exports = {main};
