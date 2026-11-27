#!/usr/bin/env node
'use strict';
// Read-only renderer: prints the question/field structure of a pageWithAnswer response.
const fs = require('node:fs');
const file = process.argv[2];
if (!file) { console.error('用法: node summarize-form.cjs <pageWithAnswer.json>'); process.exit(1); }
const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const pages = raw.data || [];
const lines = [];
lines.push('errno=' + raw.errno + ' errmsg=' + raw.errmsg);
lines.push('pages=' + pages.length);
let fieldCount = 0;
for (const page of pages) {
  lines.push('');
  lines.push('== 页 ' + page.sortOrder + ' ' + page.pageName + ' (pageId=' + page.id + ', required=' + page.required + ', multiAble=' + page.multiAble + ')');
  for (const pfa of page.pageFieldAnswers || []) {
    for (const f of pfa.fields || []) {
      fieldCount++;
      const opts = (f.option || []).map(o => o.t).filter(v => v !== undefined && v !== null);
      const bits = [];
      bits.push('#' + (f.sortOrder ?? ''));
      bits.push('[' + f.paramType + ']');
      bits.push(f.fieldName);
      bits.push(f.required ? '必填' : '选填');
      if (opts.length) bits.push('选项=' + JSON.stringify(opts));
      if (f.defaultValue) bits.push('默认=' + JSON.stringify(f.defaultValue));
      if (f.tipMsg) bits.push('提示=' + JSON.stringify(f.tipMsg));
      if (f.formParamLimit && (f.formParamLimit.minLimitLength || f.formParamLimit.maxLimitLength)) {
        bits.push('长度=' + (f.formParamLimit.minLimitLength || 0) + '~' + (f.formParamLimit.maxLimitLength || '∞'));
      }
      lines.push('  ' + bits.join(' '));
    }
  }
}
lines.push('');
lines.push('字段总数=' + fieldCount);
console.log(lines.join('\n'));
