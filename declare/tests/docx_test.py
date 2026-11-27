import importlib.util, json, tempfile, unittest, zipfile, sys, random, io
from pathlib import Path
sys.dont_write_bytecode=True

spec=importlib.util.spec_from_file_location('slots',Path(__file__).resolve().parents[1]/'scripts/docx_slots.py')
slots=importlib.util.module_from_spec(spec);spec.loader.exec_module(slots)
TMP=Path(__file__).resolve().parents[1]/'outputs'/'test-tmp'
TMP.mkdir(parents=True,exist_ok=True)
XML=b'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{{123</w:t></w:r><w:r><w:t>456}}</w:t></w:r></w:p><w:p><w:pPr/></w:p></w:body></w:document>'
class Tests(unittest.TestCase):
 def test_font_prefix_risk_and_lossless_package_normalization(self):
  with tempfile.TemporaryDirectory(dir=TMP) as d:
   src=Path(d)/'source.docx';out=Path(d)/'normalized.docx'
   # Full-entry ratio is healthy, while its zero-filled prefix trips a streaming check.
   font=b'\0'*300000+random.Random(7).randbytes(100000)
   with zipfile.ZipFile(src,'w',compression=zipfile.ZIP_DEFLATED) as z:
    z.comment=b'preserved archive comment'
    z.writestr('word/document.xml',XML);z.writestr('word/fonts/font3.odttf',font)
    z.writestr('word/_rels/fontTable.xml.rels',b'<Relationships/>')
   original=src.read_bytes();inspection=slots.inspect(src)
   with zipfile.ZipFile(src) as z:
    info=z.getinfo('word/fonts/font3.odttf');self.assertGreater(info.compress_size/info.file_size,0.01)
   self.assertFalse(inspection['packageCheck']['passed'])
   self.assertEqual(inspection['packageCheck']['sampledInflateRisks'][0]['part'],'word/fonts/font3.odttf')
   result=slots.normalize_package(src,out,{'sourceSha256':inspection['sha256']})
   self.assertTrue(result['allEntryContentsPreserved']);self.assertTrue(result['packageCheck']['passed'])
   self.assertTrue(result['packageCheck']['fontsStored']);self.assertEqual(src.read_bytes(),original)
   with zipfile.ZipFile(src) as a,zipfile.ZipFile(out) as b:
    self.assertEqual(b.comment,a.comment)
    for name in a.namelist():self.assertEqual(a.read(name),b.read(name))
    self.assertEqual(b.getinfo('word/fonts/font3.odttf').compress_type,zipfile.ZIP_STORED)
   with self.assertRaisesRegex(ValueError,'exists'):slots.normalize_package(src,out,{'sourceSha256':inspection['sha256']})
   with self.assertRaisesRegex(ValueError,'hash mismatch'):slots.normalize_package(src,Path(d)/'bad.docx',{'sourceSha256':'bad'})
 def test_patch_and_bind_store_embedded_fonts_without_removing_references(self):
  with tempfile.TemporaryDirectory(dir=TMP) as d:
   src=Path(d)/'source.docx';out=Path(d)/'bound.docx'
   with zipfile.ZipFile(src,'w',compression=zipfile.ZIP_DEFLATED) as z:
    z.writestr('word/document.xml',XML);z.writestr('word/fonts/font.odttf',b'font'*50000)
   result=slots.bind(src,out,{'sourceSha256':slots.inspect(src)['sha256'],
     'bindings':{'fields':{'name':{'id':'987654','paramType':'input'}}},
     'edits':[{'part':'word/document.xml','paragraph':0,'expectedText':'{{123456}}','text':'{{field:name}}'}]})
   self.assertTrue(result['packageCheck']['fontsStored']);self.assertTrue(result['packageCheck']['passed'])
   self.assertEqual(slots.inspect(out)['parts'][0]['paragraphs'][0]['text'],'{{987654}}')
 def test_split_marker_empty_slot_and_package_preservation(self):
  with tempfile.TemporaryDirectory(dir=TMP) as d:
   src=Path(d)/'source.docx';out=Path(d)/'copy.docx'
   with zipfile.ZipFile(src,'w') as z:z.writestr('word/document.xml',XML);z.writestr('word/media/test.bin',b'preserve-exactly')
   inspected=slots.inspect(src);self.assertEqual(inspected['parts'][0]['paragraphs'][0]['markers'],['123456'])
   p={'sourceSha256':inspected['sha256'],'edits':[{'part':'word/document.xml','paragraph':0,'expectedText':'{{123456}}','text':'{{987654}}'},{'part':'word/document.xml','paragraph':1,'expectedText':'','text':'{{42}}'}]}
   slots.patch(src,out,p)
   with zipfile.ZipFile(out) as z:self.assertEqual(z.read('word/media/test.bin'),b'preserve-exactly');self.assertIn('{{42}}',z.read('word/document.xml').decode())
   self.assertEqual(slots.inspect(out)['parts'][0]['paragraphs'][0]['text'],'{{987654}}')
   with self.assertRaises(ValueError):slots.patch(src,out,p)
 def test_stale_paragraph_never_creates_output(self):
  with tempfile.TemporaryDirectory(dir=TMP) as d:
   src=Path(d)/'source.docx';out=Path(d)/'copy.docx'
   with zipfile.ZipFile(src,'w') as z:z.writestr('word/document.xml',XML)
   p={'sourceSha256':slots.inspect(src)['sha256'],'edits':[{'part':'word/document.xml','paragraph':0,'expectedText':'wrong','text':'changed'}]}
   with self.assertRaises(ValueError):slots.patch(src,out,p)
   self.assertFalse(out.exists())
class BindingTests(unittest.TestCase):
 def setup_source(self,d,content='<w:p><w:r><w:t>项目：</w:t></w:r></w:p><w:p/><w:p/>'):
  src=Path(d)/'source.docx'
  with zipfile.ZipFile(src,'w') as z:
   z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+content+'</w:body></w:document>')
   z.writestr('word/media/preserved.bin',b'unchanged')
  return src
 def test_self_closing_text_runs_are_empty_and_survive_binding(self):
  with tempfile.TemporaryDirectory(dir=TMP) as d:
   src=self.setup_source(d,'<w:p><w:r><w:t>第</w:t><w:t xml:space="preserve" /></w:r><w:r><w:t>完成人</w:t></w:r></w:p><w:p><w:r><w:t /></w:r></w:p>')
   inspected=slots.inspect(src);self.assertEqual([p['text'] for p in inspected['parts'][0]['paragraphs']],['第完成人',''])
   spec={'sourceSha256':inspected['sha256'],'bindings':{'fields':{'rank':{'id':'12345678901234567','paramType':'input'},'name':{'id':'12345678901234568','paramType':'input'}}},'requiredFields':['rank','name'],'edits':[
    {'part':'word/document.xml','paragraph':0,'expectedText':'第完成人','text':'第{{field:rank}}完成人'},
    {'part':'word/document.xml','paragraph':1,'expectedText':'','text':'{{field:name}}'}]}
   out=Path(d)/'out.docx';result=slots.bind(src,out,spec);self.assertTrue(result['sourceTextPreserved'])
   self.assertEqual([p['text'] for p in slots.inspect(out)['parts'][0]['paragraphs']],['第{{12345678901234567}}完成人','{{12345678901234568}}'])
 def test_semantic_binding_preserves_text_and_package(self):
  with tempfile.TemporaryDirectory(dir=TMP) as d:
   src=self.setup_source(d);out=Path(d)/'out.docx'
   spec={'sourceSha256':slots.inspect(src)['sha256'],'bindings':{'fields':{'name':{'id':'12345678901234567','paramType':'input'},'intro':{'id':'12345678901234568','paramType':'fullInput'}},'pages':{'people':{'id':'12345678901234569','formId':'900'}}},'requiredFields':['name','intro'],'requiredPages':['people'],'edits':[
    {'part':'word/document.xml','paragraph':0,'expectedText':'项目：','text':'项目：{{field:name}}'},
    {'part':'word/document.xml','paragraph':1,'expectedText':'','text':'{{rich:intro}}'},
    {'part':'word/document.xml','paragraph':2,'expectedText':'','text':'{{page:people}}'}]}
   result=slots.bind(src,out,spec);self.assertEqual(result['fieldMarkerCount'],2);self.assertTrue(result['sourceTextPreserved']);self.assertFalse(result['visualLayoutVerified'])
   with zipfile.ZipFile(out) as z:self.assertEqual(z.read('word/media/preserved.bin'),b'unchanged')
 def test_wrong_type_missing_mapping_and_text_changes_rejected(self):
  with tempfile.TemporaryDirectory(dir=TMP) as d:
   src=self.setup_source(d);base={'sourceSha256':slots.inspect(src)['sha256'],'bindings':{'fields':{'name':{'id':'1','paramType':'fullInput'}}},'edits':[{'part':'word/document.xml','paragraph':0,'expectedText':'项目：','text':'项目：{{field:name}}'}]}
   with self.assertRaises(ValueError):slots.bind(src,Path(d)/'out.docx',base)
   base['edits'][0]['text']='项目：{{rich:missing}}'
   with self.assertRaises(ValueError):slots.bind(src,Path(d)/'out.docx',base)
   base['edits'][0]['text']='删改原文{{rich:name}}'
   with self.assertRaises(ValueError):slots.bind(src,Path(d)/'out.docx',base)
 def test_column_and_repeat_page_ownership(self):
  with tempfile.TemporaryDirectory(dir=TMP) as d:
   src=self.setup_source(d);spec={'sourceSha256':slots.inspect(src)['sha256'],'bindings':{'fields':{'table':{'id':'1','paramType':'subForm','refForm':'20'},'name':{'id':'2','paramType':'input','formId':'99','parentKey':'table'}}},'edits':[{'part':'word/document.xml','paragraph':0,'expectedText':'项目：','text':'项目：{{column:name}}'}]}
   with self.assertRaises(ValueError):slots.bind(src,Path(d)/'bad.docx',spec)
   spec['bindings']['fields']['name']['formId']='20';slots.bind(src,Path(d)/'good.docx',spec)
   spec['bindings']['pages']={'person':{'id':'0','formId':'50'}};spec['pageKey']='person'
   with self.assertRaises(ValueError):slots.bind(src,Path(d)/'wrong-page.docx',spec)
 def test_stale_numeric_markers_are_detected(self):
  with tempfile.TemporaryDirectory(dir=TMP) as d:
   src=self.setup_source(d,'<w:p><w:r><w:t>{{99999999999999999}}</w:t></w:r></w:p>')
   with self.assertRaisesRegex(ValueError,'Unknown numeric'):
    slots.bind(src,Path(d)/'out.docx',{'sourceSha256':slots.inspect(src)['sha256'],'bindings':{'fields':{}},'edits':[]})
 def test_export_text_acceptance_requires_samples_and_no_unresolved_markers(self):
  with tempfile.TemporaryDirectory(dir=TMP) as d:
   src=self.setup_source(d,'<w:p><w:r><w:t>合成样例 {{12345678901234567}}</w:t></w:r></w:p>')
   self.assertFalse(slots.verify_export(src,{'expectedText':['合成样例']})['passed'])
   src=self.setup_source(d,'<w:p><w:r><w:t>合成样例</w:t></w:r></w:p>')
   result=slots.verify_export(src,{'expectedText':['合成样例']});self.assertTrue(result['passed']);self.assertFalse(result['visualLayoutVerified'])
   self.assertFalse(slots.verify_export(src,{'expectedText':['不存在']})['passed'])
   with self.assertRaises(ValueError):slots.verify_export(src,{'expectedText':[]})
 def test_export_follows_referenced_repeat_page_chunks_and_checks_their_markers(self):
  with tempfile.TemporaryDirectory(dir=TMP) as d:
   src=Path(d)/'export.docx'
   def build(content,target='repeat.docx'):
    child=io.BytesIO()
    with zipfile.ZipFile(child,'w') as z:
     z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>'+content+'</w:t></w:r></w:p></w:body></w:document>')
    with zipfile.ZipFile(src,'w') as z:
     z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>主项目</w:t></w:r></w:p><w:altChunk r:id="chunk1"/></w:body></w:document>')
     z.writestr('word/_rels/document.xml.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="chunk1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="../'+target+'"/></Relationships>')
     z.writestr(target,child.getvalue())
   build('第二位测试完成人')
   r=slots.verify_export(src,{'expectedText':['主项目','第二位测试完成人']})
   self.assertTrue(r['passed']);self.assertEqual(r['embeddedDocxChecked'],1)
   build('第二位测试完成人 {{12345678901234567}}')
   self.assertFalse(slots.verify_export(src,{'expectedText':['主项目']})['passed'])
   build('13977960582905856')
   self.assertFalse(slots.verify_export(src,{'expectedText':['主项目'],'pageIds':['13977960582905856']})['passed'])
   build('第二位测试完成人','repeat.html')
   r=slots.verify_export(src,{'expectedText':['主项目']})
   self.assertFalse(r['passed']);self.assertTrue(r['unsupportedAltChunks'])
if __name__=='__main__':unittest.main()
