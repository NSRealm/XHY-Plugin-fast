"""DOCX inspection and guarded text edits, Python standard library only."""
import argparse, copy, hashlib, html, json, re, zipfile, tempfile, struct, zlib, io, posixpath
from pathlib import Path
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

PARA=re.compile(r'<w:p(?:\s[^>]*)?/>|<w:p(?:\s[^>]*)?>[\s\S]*?</w:p>')
TEXT=re.compile(r'<w:t(?![^>]*?/\s*>)(?:\s[^>]*)?>([\s\S]*?)</w:t>')
MARK=re.compile(r'\{\{@?(\d+)\}\}|\[(\d+)\]')
LOGICAL=re.compile(r'\{\{(field|rich|column|page):([A-Za-z0-9_.-]+)\}\}')

def font_part(name):
    return name.startswith('word/fonts/') and not name.endswith('/')

def prefix_risk(z,info):
    """Sample incremental inflation, not an exact emulation of a server POI version.

    Whole-entry ratios miss highly compressible prefixes of otherwise normal fonts.
    Count consumed compressed bytes and produced bytes after each 4 KiB output read.
    """
    if info.compress_type!=zipfile.ZIP_DEFLATED:return None
    z.fp.seek(info.header_offset)
    header=z.fp.read(30)
    if len(header)!=30 or header[:4]!=b'PK\x03\x04':raise ValueError('Invalid ZIP local header')
    name_len,extra_len=struct.unpack_from('<HH',header,26)
    z.fp.seek(name_len+extra_len,1)
    decoder=zlib.decompressobj(-15);remaining=info.compress_size;raw=expanded=0
    while remaining:
        block=z.fp.read(min(1024,remaining));remaining-=len(block)
        if not block:raise ValueError('Truncated ZIP entry')
        while block:
            output=decoder.decompress(block,4096)
            consumed=len(block)-len(decoder.unconsumed_tail)-len(decoder.unused_data)
            raw+=consumed;expanded+=len(output);block=decoder.unconsumed_tail
            if expanded>100000 and raw/max(expanded,1)<0.01:
                return {'part':info.filename,'compressedRead':raw,'expandedRead':expanded,'ratio':raw/expanded}
            if decoder.eof:break
    return None

def check_package(source):
    fonts=[];risks=[]
    with zipfile.ZipFile(source) as z:
        if len(z.namelist())!=len(set(z.namelist())):raise ValueError('Duplicate ZIP entry names')
        bad=z.testzip()
        if bad:raise ValueError('ZIP CRC failed: '+bad)
        for info in z.infolist():
            if font_part(info.filename):
                fonts.append({'part':info.filename,'stored':info.compress_type==zipfile.ZIP_STORED,
                              'bytes':info.file_size,'compressedBytes':info.compress_size})
            risk=prefix_risk(z,info)
            if risk:risks.append(risk)
    return {'crcValid':True,'embeddedFonts':fonts,'fontsStored':all(f['stored'] for f in fonts),
            'sampledInflateRisks':risks,'passed':not risks,
            'scope':'Local incremental ZIP diagnostic; server export and visual layout require separate verification'}

def write_package(z,target,contents):
    # Embedded font bytes and their OOXML references remain intact; only ZIP storage changes.
    with zipfile.ZipFile(target,'x') as out:
        out.comment=z.comment
        for source_info in z.infolist():
            info=copy.copy(source_info)
            if font_part(info.filename):info.compress_type=zipfile.ZIP_STORED
            out.writestr(info,contents[info.filename])
def paras(xml):
    return [(m, ''.join(html.unescape(t.group(1)) for t in TEXT.finditer(m.group()))) for m in PARA.finditer(xml)]
def inspect(source):
    parts=[]
    with zipfile.ZipFile(source) as z:
        for name in z.namelist():
            if name.startswith('word/') and name.endswith('.xml'):
                xml=z.read(name).decode('utf-8'); ET.fromstring(xml)
                ps=paras(xml)
                if ps:
                    complex_indices=[i for i,(m,_) in enumerate(ps) if len(re.findall(r'<w:p(?:\s|/?>)',m.group()))!=1]
                    parts.append({'part':name,'complexParagraphs':complex_indices,'paragraphs':[{'index':i,'text':s,'markers':[a or b for a,b in MARK.findall(s)]} for i,(_,s) in enumerate(ps)]})
    return {'file':str(source),'sha256':hashlib.sha256(Path(source).read_bytes()).hexdigest(),'parts':parts,
            'packageCheck':check_package(source)}
def replace_text(paragraph,old,new):
    nodes=list(TEXT.finditer(paragraph))
    if not nodes:
        if old!='':raise ValueError('Unexpected paragraph text')
        if paragraph.endswith('/>'):paragraph=paragraph[:-2]+'></w:p>'
        return paragraph.replace('</w:p>','<w:r><w:t xml:space="preserve">'+escape(new)+'</w:t></w:r></w:p>',1)
    # Preserve run properties; redistribute text over original runs, allowing the final run to grow.
    values=[];offset=0
    for i,t in enumerate(nodes):
        size=len(html.unescape(t.group(1)))
        value=new[offset:] if i==len(nodes)-1 else new[offset:offset+size]
        offset+=size;values.append((t.start(1),t.end(1),escape(value)))
    for a,b,value in reversed(values):paragraph=paragraph[:a]+value+paragraph[b:]
    # Whitespace introduced at run boundaries must survive Word loading.
    paragraph=re.sub(r'<w:t(?![^>]*?/\s*>)(\s[^>]*)?>',lambda m:m.group() if 'xml:space=' in m.group() else m.group()[:-1]+' xml:space="preserve">',paragraph)
    return paragraph
def patch(source,target,spec):
    if Path(target).exists():raise ValueError('Output already exists; choose a new path')
    if Path(source).resolve()==Path(target).resolve():raise ValueError('Do not modify source')
    original=Path(source).read_bytes()
    if spec.get('sourceSha256')!=hashlib.sha256(original).hexdigest():raise ValueError('Source hash mismatch')
    edits=spec.get('edits',[]);seen=set();changed=[];result={}
    with zipfile.ZipFile(source) as z:
        for name in z.namelist():
            raw=z.read(name);local=[(i,e) for i,e in enumerate(edits) if e['part']==name]
            if not local:result[name]=raw;continue
            xml=raw.decode('utf-8');ps=paras(xml);replacements=[];used=set()
            for i,e in local:
                index=e['paragraph']
                if index in used:raise ValueError('One edit per paragraph; combine edits')
                used.add(index);m,old=ps[index]
                if len(re.findall(r'<w:p(?:\s|/?>)',m.group()))!=1:raise ValueError('Nested textbox paragraph requires dedicated OOXML handling')
                if old!=e['expectedText']:raise ValueError('Paragraph text mismatch')
                if not isinstance(e['text'],str):raise ValueError('Replacement text must be a string')
                replacements.append((m.start(),m.end(),replace_text(m.group(),old,e['text'])));seen.add(i)
            for a,b,value in sorted(replacements,reverse=True):xml=xml[:a]+value+xml[b:]
            ET.fromstring(xml);result[name]=xml.encode('utf-8');changed.append(name)
        if len(seen)!=len(edits):raise ValueError('Some edits reference missing parts')
        write_package(z,target,result)
    if Path(source).read_bytes()!=original:raise RuntimeError('Source unexpectedly changed')
    package=check_package(target)
    if not package['passed']:raise ValueError('Generated ZIP has sampled inflate risk; inspect package before upload')
    return {'output':str(target),'sha256':hashlib.sha256(Path(target).read_bytes()).hexdigest(),'changedParts':changed,'sourceUnchanged':True,'visualLayoutVerified':False,
            'packageCheck':package,'embeddedFontStorage':'ZIP_STORED'}

def normalize_package(source,target,spec):
    if spec.get('edits'):raise ValueError('Package normalization does not accept text edits')
    before=check_package(source)
    result=patch(source,target,{'sourceSha256':spec['sourceSha256'],'edits':[]})
    with zipfile.ZipFile(source) as a,zipfile.ZipFile(target) as b:
        if a.namelist()!=b.namelist() or any(a.read(n)!=b.read(n) for n in a.namelist()):
            raise RuntimeError('Package normalization changed entry contents')
    result.update({'allEntryContentsPreserved':True,'beforePackageCheck':before})
    return result

def bind(source,target,spec):
    """Resolve semantic keys only from this run's checked server objects."""
    bindings=spec['bindings'];fields=bindings.get('fields',{});pages=bindings.get('pages',{})
    used_fields=set();used_pages=set();all_ids=set();page_ids=set()
    def identifier(obj):
        v=obj.get('id')
        if not isinstance(v,str) or not v.isdecimal():raise ValueError('Binding IDs must be decimal strings')
        return v
    for f in fields.values():all_ids.add(identifier(f))
    for p in pages.values():page_ids.add(identifier(p))
    def token(m):
        kind,key=m.groups();obj=(pages if kind=='page' else fields).get(key)
        if obj is None:raise ValueError('Missing semantic binding: '+key)
        value=identifier(obj)
        if kind=='page':used_pages.add(key);return value
        used_fields.add(key)
        if kind=='column':
            parent=fields.get(obj.get('parentKey'))
            if not parent or parent.get('paramType')!='subForm' or str(parent.get('refForm'))!=str(obj.get('formId')):
                raise ValueError('Column must belong to its bound subform: '+key)
            if spec.get('pageKey'):
                p=pages.get(spec['pageKey'])
                if not p or str(parent.get('pageId'))!=str(p.get('id')) or str(parent.get('formId'))!=str(p.get('formId')):
                    raise ValueError('Subform belongs to another repeat page: '+key)
            return '['+value+']'
        if obj.get('parentKey'):raise ValueError('Use column marker for a subform column: '+key)
        rich=obj.get('paramType') in ('fullInput','imgUpload')
        if rich!=(kind=='rich'):raise ValueError('Marker kind and field type differ: '+key)
        page_key=spec.get('pageKey')
        if page_key:
            p=pages.get(page_key)
            if not p or str(obj.get('pageId'))!=str(p.get('id')) or str(obj.get('formId'))!=str(p.get('formId')):
                raise ValueError('Field belongs to another repeat page: '+key)
        return '{{'+('@' if rich else '')+value+'}}'
    edits=[]
    for edit in spec['edits']:
        new=edit['text']
        if '{{page:' in new and not re.fullmatch(r'\s*\{\{page:[A-Za-z0-9_.-]+\}\}\s*',new):
            raise ValueError('Repeat-page marker must occupy its own paragraph')
        original_without_markers=MARK.sub('',edit['expectedText'])
        new_without_markers=LOGICAL.sub('',new)
        # Old page markers may be explicitly replaced when listed as obsolete.
        for old_id in spec.get('obsoletePageIds',[]):original_without_markers=original_without_markers.replace(str(old_id),'')
        if new_without_markers!=original_without_markers:raise ValueError('Binding must preserve original text; use patch for intentional text edits')
        edits.append({**edit,'text':LOGICAL.sub(token,new)})
    missing=set(spec.get('requiredFields',[]))-used_fields
    if missing:raise ValueError('Required fields have no template slot: '+','.join(sorted(missing)))
    missing=set(spec.get('requiredPages',[]))-used_pages
    if missing:raise ValueError('Required repeat pages have no slot: '+','.join(sorted(missing)))
    result=patch(source,target,{**spec,'edits':edits})
    inspection=inspect(target);found=set()
    for part in inspection['parts']:
        for p in part['paragraphs']:
            if LOGICAL.search(p['text']):raise ValueError('Unresolved semantic marker')
            found.update(p['markers'])
            if p['text'].strip() in {str(x) for x in spec.get('obsoletePageIds',[])}:raise ValueError('Obsolete page marker remains')
    if found-all_ids:raise ValueError('Unknown numeric field markers remain: '+','.join(sorted(found-all_ids)))
    if {identifier(fields[k]) for k in used_fields}-found:raise ValueError('Some bound markers are missing from the generated file')
    paragraphs={p['text'].strip() for part in inspection['parts'] for p in part['paragraphs']}
    if {identifier(pages[k]) for k in used_pages}-paragraphs:raise ValueError('Some repeat-page markers are missing from the generated file')
    result.update({'file':str(Path(target).resolve()),'source':str(Path(source).resolve()),'sourceSha256':spec['sourceSha256'],
                   'fieldKeys':sorted(used_fields),'pageKeys':sorted(used_pages),'fieldMarkerCount':len(found),
                   'sourceTextPreserved':True,'filledExportVerified':False})
    return result

def export_parts(source,label='',depth=0):
    """Inspect referenced DOCX altChunks, which Word merges only when opening the file."""
    if depth>8:raise ValueError('Nested export DOCX depth exceeds diagnostic limit')
    parts=[];unsupported=[];chunks=0
    with zipfile.ZipFile(source) as z:
        for name in z.namelist():
            if not name.startswith('word/') or not name.endswith('.xml'):continue
            xml=z.read(name).decode('utf-8');root=ET.fromstring(xml)
            parts.append({'part':label+name,'paragraphs':[{'text':s} for _,s in paras(xml)]})
            active={n.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id')
                    for n in root.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}altChunk')}
            if not active:continue
            rel_name=posixpath.join(posixpath.dirname(name),'_rels',posixpath.basename(name)+'.rels')
            if rel_name not in z.namelist():raise ValueError('Missing altChunk relationships: '+name)
            rels={r.get('Id'):r for r in ET.fromstring(z.read(rel_name))}
            for rid in sorted(active):
                r=rels.get(rid)
                if r is None or not r.get('Type','').endswith('/aFChunk'):raise ValueError('Invalid altChunk relationship')
                target=posixpath.normpath(posixpath.join(posixpath.dirname(name),r.get('Target','')))
                if r.get('TargetMode')=='External' or target.startswith(('../','/')) or not target.endswith('.docx'):
                    unsupported.append(label+name+'#'+str(rid));continue
                if target not in z.namelist():raise ValueError('Missing embedded DOCX: '+target)
                child=export_parts(io.BytesIO(z.read(target)),label+target+'!/',depth+1)
                parts.extend(child['parts']);unsupported.extend(child['unsupported']);chunks+=1+child['chunks']
    return {'parts':parts,'unsupported':unsupported,'chunks':chunks}

def verify_export(source,spec):
    inspection=inspect(source);expanded=export_parts(source)
    text='\n'.join(p['text'] for part in expanded['parts'] for p in part['paragraphs'])
    leftovers=re.findall(r'\{\{[^{}]+\}\}|\[\d{13,}\]',text)
    for page_id in spec.get('pageIds',[]):
        if not isinstance(page_id,str) or not page_id.isdecimal():raise ValueError('pageIds must be decimal strings')
        if re.search(r'(?m)^\s*'+re.escape(page_id)+r'\s*$',text):leftovers.append(page_id)
    expected=spec.get('expectedText',[])
    if not expected or any(not isinstance(x,str) or not x for x in expected):raise ValueError('Provide non-empty synthetic expectedText strings')
    missing=[x for x in expected if x not in text]
    passed=not leftovers and not missing and not expanded['unsupported']
    return {'file':str(Path(source).resolve()),'sha256':inspection['sha256'],'passed':passed,
            'unresolvedMarkers':leftovers,'missingExpectedText':missing,'checkedExpectedText':len(expected),
            'embeddedDocxChecked':expanded['chunks'],'unsupportedAltChunks':expanded['unsupported'],
            'textExportVerified':passed,'visualLayoutVerified':False,
            'scope':'Only this supplied exported DOCX text; no server export or visual rendering was performed'}
def main():
    ap=argparse.ArgumentParser();ap.add_argument('command',choices=['inspect','patch','bind','check-bind','normalize-package','verify-export']);ap.add_argument('source');ap.add_argument('--spec');ap.add_argument('--output',required=True);ap.add_argument('--report');a=ap.parse_args()
    if a.command=='inspect':
        with open(a.output,'x',encoding='utf-8') as f:json.dump(inspect(a.source),f,ensure_ascii=False,indent=2)
        print('Inspection saved')
    else:
        spec=json.loads(Path(a.spec).read_text(encoding='utf-8-sig'))
        if a.command=='check-bind':
            with tempfile.TemporaryDirectory(prefix='bind-check-',dir=Path(a.output).resolve().parent) as tmp:
                result=bind(a.source,Path(tmp)/'check.docx',spec)
            result={k:v for k,v in result.items() if k not in ('file','output','sha256')}
            result.update({'preflight':True,'passed':True,'usesSyntheticBindings':True})
            Path(a.output).write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
            print(json.dumps(result,ensure_ascii=False))
        elif a.command=='verify-export':
            result=verify_export(a.source,spec)
            with open(a.output,'x',encoding='utf-8') as f:json.dump(result,f,ensure_ascii=False,indent=2)
            print(json.dumps(result,ensure_ascii=False))
            if not result['passed']:raise SystemExit(1)
        else:
            if a.report and Path(a.report).exists():raise ValueError('Report already exists')
            result=({'bind':bind,'patch':patch,'normalize-package':normalize_package}[a.command])(a.source,a.output,spec)
            if a.report:
                with open(a.report,'x',encoding='utf-8') as f:json.dump(result,f,ensure_ascii=False,indent=2)
            print(json.dumps(result,ensure_ascii=False))
if __name__=='__main__':main()
