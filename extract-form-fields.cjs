#!/usr/bin/env node
'use strict';
// 从 pageWithAnswer 响应中抽取表单定义，生成 prepare_manifest.py 可用的 JSON 字段元数据。
// 只读取 data（页面数组），丢弃答卷相关字段，保持字段元数据原样。
const fs = require('node:fs');
const [src, dst] = process.argv.slice(2);
if (!src || !dst) {
  console.error('用法: node extract-form-fields.cjs <pageWithAnswer.json> <out-fields.json>');
  process.exit(1);
}
const raw = JSON.parse(fs.readFileSync(src, 'utf8').replace(/^\uFEFF/, ''));
if (raw.errno !== 0) throw new Error('源响应 errno=' + raw.errno);
fs.writeFileSync(dst, JSON.stringify(raw.data, null, 2));
const pages = raw.data;
let n = 0;
const lines = [];
for (const p of pages) {
  for (const pfa of p.pageFieldAnswers || []) n += (pfa.fields || []).length;
  lines.push('page ' + p.sortOrder + ' ' + p.pageName + ' id=' + p.id +
    ' multiAble=' + p.multiAble + ' required=' + p.required +
    ' docTemplate=' + JSON.stringify(p.docTemplate ?? null));
}
console.log(lines.join('\n'));
console.log('字段数=' + n);
