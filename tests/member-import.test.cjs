'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const ROOT = path.join(__dirname, '..');
const COLUMNS = ['会员等级', '会员编号', '入会时间', '有效期至', '已缴费至', '会员区域', '单位名称', '单位地址', '主营业务', '单位性质', '姓名', '手机号码', '单位职务', '联系地址', '联络人姓名', '联络人手机号码', '联络人微信', '联络人Email'];

function python(args) {
  return spawnSync('python', args, {encoding: 'utf8', windowsHide: true});
}

test('member import CLI explains usage without any session or network', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'member-import-cli.cjs')], {encoding: 'utf8', windowsHide: true});
  assert.equal(r.status, 1);
  assert.match(r.stderr, /用法/);
});

test('member import CLI stops before upload when the identity is missing', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'member-import-cli.cjs'), 'verify', '--sh-id', '999999'], {encoding: 'utf8', windowsHide: true});
  assert.equal(r.status, 1);
  assert.match(r.stderr, /没有匹配会话/);
});

test('xlsx transform maps levels, dates and regions and drops conflicting contact pairs', t => {
  const probe = python(['-c', 'import openpyxl']);
  if (probe.status !== 0) return t.skip('openpyxl 不可用');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'member-import-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const source = path.join(dir, 'source.xlsx');
  const template = path.join(dir, 'template.xlsx');
  const out = path.join(dir, 'out.xlsx');
  const manifest = path.join(dir, 'manifest.json');
  const script = path.join(dir, 'build.py');
  fs.writeFileSync(script, `
import openpyxl, sys
source=openpyxl.Workbook(); ws=source.active; ws.title='Sheet1'
headers=${JSON.stringify(['会员编号', '会员等级', '单位名称', '省份', '有效期至', '主营业务', '入会时间', '姓名', '手机号码', '单位职务', '联系地址', '联系人姓名', '联系人手机号', '联系人微信', '联系人邮箱', '公司性质', '单位地址'])}
ws.append(headers)
rows=[
 ['A001','会员','甲公司','北京','2026-01-02',',清洗工程施工','2025-01-02','张三','13800000001','法人','地址甲，李四，13800000001','李四','13800000001','','a@example.com','私营企业','地址甲'],
 ['A002','理事','乙公司','天津','',',清洗工程施工','2024-05-06','王五','13800000002','法人','地址乙，赵六，13800000003','赵六','13800000003','','','国有企业','地址乙'],
 ['A003','副理事长','丙公司','上海','','','2023-08-09','孙七','','法人','地址丙','周八','13800000004','','','','地址丙'],
]
for row in rows: ws.append(row)
source.save(sys.argv[1])
template=openpyxl.Workbook(); t=template.active; t.merge_cells('A1:R1'); t['A1']='注意：标红为必填项'
t.append([None]*18)
for i,name in enumerate(${JSON.stringify(COLUMNS)},1): t.cell(row=2,column=i,value=name)
template.save(sys.argv[2])
`, 'utf8');
  const built = python([script, source, template]);
  assert.equal(built.status, 0, built.stderr);
  const converted = python([path.join(ROOT, 'scripts', 'member_import_xlsx.py'), '--source', source, '--template', template, '--out', out, '--manifest', manifest]);
  assert.equal(converted.status, 0, converted.stderr);
  const data = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  assert.equal(data.total, 3);
  assert.equal(data.adjustments.length, 1);
  const rows = data.records.map(r => r.values);
  assert.equal(rows[0]['会员等级'], '会员单位');
  assert.equal(rows[0]['会员区域'], '北京市');
  assert.equal(rows[0]['入会时间'], '2025-01-02');
  assert.equal(rows[0]['主营业务'], '清洗工程施工');
  assert.equal(rows[0]['联络人姓名'], '', '同一手机号对应不同姓名时丢弃联络人整组');
  assert.equal(rows[0]['联络人手机号码'], '');
  assert.equal(rows[1]['会员等级'], '理事单位');
  assert.equal(rows[1]['会员区域'], '天津市');
  assert.equal(rows[2]['会员等级'], '副理事长单位');
  assert.equal(rows[2]['会员区域'], '上海市');
  assert.equal(rows[2]['手机号码'], '', '来源本就为空的代表人手机号保持为空');
});
