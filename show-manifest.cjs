#!/usr/bin/env node
'use strict';
// 只读打印 manifest 的字段、候选与现存占位符，便于人工核对后编写 mapping。
const fs = require('node:fs');
const m = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
console.log('role=' + m.documentRole.kind + ' fields=' + m.fields.length +
  ' outOfScope=' + (m.outOfScopeFields || []).length + ' candidates=' + m.candidates.length +
  ' existingPlaceholders=' + (m.existingPlaceholders || []).length);
console.log('\n== fields ==');
for (const f of m.fields) {
  console.log([f.id, f.fieldName, f.paramType, f.placeholderStyle, f.expectedPlaceholder,
    'group=' + (f.repeatableGroup ? f.repeatableGroup.kind : '-')].join(' | '));
}
console.log('\n== candidates ==');
for (const c of m.candidates) {
  console.log([c.candidateId, c.candidateType, 'label=' + JSON.stringify(c.labelText ?? c.documentLabel ?? ''),
    'value=' + JSON.stringify(c.valueText ?? ''),
    'state=' + (c.currentState || '-'),
    'slot=' + (c.slot ? c.slot.index + '/' + c.slot.count + (c.slot.role ? ':' + c.slot.role : '') : '-'),
    'ph=' + JSON.stringify(c.existingPlaceholders || [])].join(' | '));
}
console.log('\n== existingPlaceholders ==');
for (const p of m.existingPlaceholders || []) {
  console.log(JSON.stringify(p));
}
if ((m.invalidItems || []).length) {
  console.log('\n== invalidItems ==');
  for (const i of m.invalidItems) console.log(JSON.stringify(i));
}
if ((m.repeatableGroups || []).length) {
  console.log('\n== repeatableGroups ==');
  for (const g of m.repeatableGroups) console.log(JSON.stringify(g));
}
if ((m.externalTemplateAnchorGroups || []).length) {
  console.log('\n== externalTemplateAnchorGroups ==');
  for (const g of m.externalTemplateAnchorGroups) console.log(JSON.stringify(g));
}
