#!/usr/bin/env node
'use strict';
// 只读探针：打印 manifest 中每个候选的表格/段落上下文，便于人工核对语义位置。
const fs = require('node:fs');
const m = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
for (const c of m.candidates) {
  const t = c.target || {};
  console.log(c.candidateId + ' ' + c.candidateType +
    ' table=' + (t.tableIndex ?? '-') + ' row=' + (t.rowIndex ?? '-') + ' col=' + (t.cellIndex ?? '-') +
    ' para=' + (t.paragraphIndex ?? '-'));
  console.log('  text=' + JSON.stringify(c.valueText ?? '') +
    '  writeMode=' + (c.writeMode ?? '-') +
    '  valueRange=' + JSON.stringify(c.valueRange ?? null));
  const ctx = c.context || c.rowContext || c.nearbyText || null;
  if (ctx) console.log('  ctx=' + JSON.stringify(ctx));
}
console.log('\n== candidate keys sample ==');
console.log(Object.keys(m.candidates[0]).join(', '));
console.log('\n== candidate with most keys ==');
const best = m.candidates.reduce((a, b) => (Object.keys(b).length > Object.keys(a).length ? b : a));
console.log(best.candidateId + ' -> ' + Object.keys(best).join(', '));
