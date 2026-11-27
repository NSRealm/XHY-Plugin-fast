'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const ROOT = path.join(__dirname, '..');

function python(args) {
  return spawnSync('python', args, {encoding: 'utf8', windowsHide: true});
}

test('fee import CLI explains usage without any session or upload', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'fee-import-cli.cjs')], {encoding: 'utf8', windowsHide: true});
  assert.equal(r.status, 1);
  assert.match(r.stderr, /用法/);
});

test('fee import CLI stops before upload when the identity is missing', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'fee-import-cli.cjs'), 'import', '--file', 'missing.xlsx', '--sh-id', '999999'], {encoding: 'utf8', windowsHide: true});
  assert.equal(r.status, 1);
  assert.match(r.stderr, /没有匹配会话/);
});

test('fee xlsx transform parses amounts and anchors periods to join dates when provided', t => {
  const probe = python(['-c', 'import openpyxl']);
  if (probe.status !== 0) return t.skip('openpyxl 不可用');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fee-import-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const source = path.join(dir, 'source.xlsx');
  const template = path.join(dir, 'template.xlsx');
  const members = path.join(dir, 'members.json');
  const joins = path.join(dir, 'joins.json');
  const out = path.join(dir, 'out.xlsx');
  const manifest = path.join(dir, 'manifest.json');
  const script = path.join(dir, 'build.py');
  fs.writeFileSync(joins, JSON.stringify({'甲公司': '2014-11-28'}), 'utf8');
  fs.writeFileSync(members, JSON.stringify({data: {list: [
    {companyName: '甲公司', jobName: '会员单位', memberId: '1'},
    {companyName: '乙公司', jobName: '理事单位', memberId: '2'},
    {companyName: '丙公司', jobName: '会员单位', memberId: '3'},
  ]}}), 'utf8');
  fs.writeFileSync(script, `
import openpyxl, sys
source=openpyxl.Workbook(); ws=source.active; ws.title='Sheet1'
ws.append(['单位名称','2026年缴费','2026年缴费时间','2025年缴费','2025年缴费时间','缴费备注'])
ws.append(['甲公司','20000','2026-03-27','6000（补）','2025-01-10','备注甲'])
ws.append(['乙公司','2000+2000','2026-05-01','20000+20000（补17年）','2025-06-06',''])
ws.append(['丙公司','','2025-04-01','','','仅日期'])
source.save(sys.argv[1])
template=openpyxl.Workbook(); t=template.active
for i,name in enumerate(['缴费时间','缴费主体','缴费职务','缴费金额','缴费起始日','缴费至','支付方式'],1): t.cell(row=1,column=i,value=name)
template.save(sys.argv[2])
`, 'utf8');
  const built = python([script, source, template]);
  assert.equal(built.status, 0, built.stderr);
  const converted = python([path.join(ROOT, 'scripts', 'member_fee_import_xlsx.py'), '--source', source, '--template', template, '--members', members, '--joins', joins, '--out', out, '--manifest', manifest, '--sheet', 'Sheet1', '--pay-type', '其他']);
  assert.equal(converted.status, 0, converted.stderr);
  const data = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  assert.equal(data.total, 4);
  assert.equal(data.totalAmount, 70000);
  assert.equal(data.warnings.length, 0);
  const rows = data.records.map(r => ({...r.values, year: r.year, composite: r.composite}));
  assert.deepEqual(rows.map(r => r['缴费主体'] + r.year), ['甲公司2026', '甲公司2025', '乙公司2026', '乙公司2025']);
  assert.equal(rows[0]['缴费金额'], 20000);
  assert.equal(rows[0]['缴费起始日'], '2026-11-28');
  assert.equal(rows[0]['缴费至'], '2027-11-28');
  assert.equal(rows[0]['缴费职务'], '会员单位');
  assert.equal(rows[0]['支付方式'], '其他');
  assert.equal(rows[1]['缴费金额'], 6000);
  assert.equal(rows[1]['缴费时间'], '2025-01-10');
  assert.equal(rows[1]['缴费起始日'], '2025-11-28');
  assert.equal(rows[1]['缴费至'], '2026-11-28');
  assert.equal(rows[2]['缴费金额'], 4000);
  assert.equal(rows[2]['缴费职务'], '理事单位');
  assert.equal(rows[2]['composite'], true);
  assert.equal(rows[2]['缴费起始日'], '2026-01-01');
  assert.equal(rows[2]['缴费至'], '2026-12-31');
  const missing = data.records.filter(r => r['缴费主体'] === '丙公司');
  assert.equal(missing.length, 0, '只有日期没有金额的单元格不生成记录');
});
