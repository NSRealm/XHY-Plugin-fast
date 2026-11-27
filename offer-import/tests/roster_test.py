import importlib.util, json, pathlib, tempfile, unittest, zipfile
spec = importlib.util.spec_from_file_location('roster', pathlib.Path(__file__).resolve().parents[1]/'scripts/read_roster.py')
roster = importlib.util.module_from_spec(spec); spec.loader.exec_module(roster)

class RosterTests(unittest.TestCase):
    def book(self, folder, cells, merge=''):
        p=pathlib.Path(folder)/'test.xlsx'
        with zipfile.ZipFile(p,'w') as z:
            z.writestr('xl/workbook.xml','<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="名单" sheetId="1" r:id="rId1"/></sheets></workbook>')
            z.writestr('xl/_rels/workbook.xml.rels','<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
            z.writestr('xl/sharedStrings.xml','<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>手机号码</t></si><si><t>姓名</t></si><si><r><t>测试</t></r><r><t>甲</t></r></si></sst>')
            z.writestr('xl/worksheets/sheet1.xml','<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>1</v></c></row><row r="3">'+cells+'</row></sheetData>'+merge+'</worksheet>')
        return p
    def test_xlsx_scientific_shared_and_row_numbers(self):
        with tempfile.TemporaryDirectory() as d:
            p=self.book(d,'<c r="A3"><v>1.7000000001E10</v></c><c r="B3" t="s"><v>2</v></c>')
            r=roster.extract(p,'名单',2)
            self.assertEqual(r['rows'][0]['values'],{'手机号码':'17000000001','姓名':'测试甲'})
            self.assertEqual(r['rows'][0]['row'],3)
    def test_formulas_and_merged_data_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            p=self.book(d,'<c r="A3"><f>1+2</f><v>3</v></c>')
            with self.assertRaisesRegex(ValueError,'公式'): roster.extract(p,'名单',2)
            p=self.book(d,'<c r="A3"><v>17000000001</v></c>','<mergeCells><mergeCell ref="A3:A4"/></mergeCells>')
            with self.assertRaisesRegex(ValueError,'合并'): roster.extract(p,'名单',2)
    def test_csv_multiline_and_long_strings(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'test.csv';p.write_text('姓名,手机号码,备注\n测试甲,17000000001,"第一行\n第二行"\n',encoding='utf-8-sig')
            r=roster.extract(p);self.assertEqual(r['rows'][0]['values']['备注'].replace('\r\n','\n'),'第一行\n第二行')
            self.assertEqual(r['rows'][0]['values']['手机号码'],'17000000001')
    def test_duplicate_headers_and_blank_roster_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'test.csv';p.write_text('姓名,姓名\na,b\n',encoding='utf-8')
            with self.assertRaisesRegex(ValueError,'重复'): roster.extract(p)
            p.write_text('姓名,手机号码\n',encoding='utf-8')
            with self.assertRaisesRegex(ValueError,'没有名单'): roster.extract(p)

if __name__=='__main__': unittest.main()
