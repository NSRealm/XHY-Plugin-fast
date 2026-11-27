import importlib.util
import pathlib
import sys
import tempfile
import unittest
import zipfile

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('reader', pathlib.Path(__file__).parents[1] / 'scripts' / 'read_roster.py')
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)

class ReaderTests(unittest.TestCase):
    def test_csv_preserves_zeroes_and_row(self):
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / 'input.csv'
            p.write_text('证书编号,图片地址\n00123,https://example.com/a.png\n', encoding='utf-8-sig')
            out = reader.extract(p)
            self.assertEqual(out['rows'][0]['values']['证书编号'], '00123')
            self.assertEqual(out['rows'][0]['row'], 2)
            self.assertEqual(len(out['source']['sha256']), 64)

    def xlsx(self, p, cell):
        with zipfile.ZipFile(p, 'w') as z:
            z.writestr('xl/workbook.xml', '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="图片" sheetId="1" r:id="rId1"/></sheets></workbook>')
            z.writestr('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
            z.writestr('xl/worksheets/sheet1.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>证书编号</t></is></c></row><row r="3">' + cell + '</row></sheetData></worksheet>')

    def test_xlsx_numeric_type_is_not_disguised_as_text(self):
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / 'input.xlsx'
            self.xlsx(p, '<c r="A3"><v>123</v></c>')
            out = reader.extract(p, '图片', 2)
            self.assertEqual(out['rows'][0]['cellTypes']['证书编号'], 'number')

    def test_formula_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            p = pathlib.Path(d) / 'input.xlsx'
            self.xlsx(p, '<c r="A3"><f>1+1</f><v>2</v></c>')
            with self.assertRaisesRegex(ValueError, '公式'):
                reader.extract(p, '图片', 2)

if __name__ == '__main__':
    unittest.main()
