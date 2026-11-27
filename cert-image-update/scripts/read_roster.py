"""Read XLSX/CSV without Excel or third-party packages. No source writes."""
import argparse, csv, decimal, hashlib, json, pathlib, posixpath, re, zipfile
import xml.etree.ElementTree as ET
NS = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
RID = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'

def colnum(ref):
    n = 0
    for char in re.match(r'[A-Z]+', ref).group(): n = n * 26 + ord(char) - 64
    return n

def extract(file, sheet=None, header_row=1):
    file = pathlib.Path(file)
    raw = file.read_bytes()
    if file.suffix.lower() == '.csv':
        if sheet: raise ValueError('CSV不接受sheet参数')
        rows = list(csv.reader(raw.decode('utf-8-sig').splitlines(keepends=True)))
        grid = {n: {i+1: v for i, v in enumerate(row)} for n, row in enumerate(rows, 1)}
        cell_types = {}
        title = file.stem
    elif file.suffix.lower() == '.xlsx':
        with zipfile.ZipFile(file) as z:
            if sum(i.file_size for i in z.infolist()) > 100_000_000: raise ValueError('工作簿解压内容超过100MB')
            workbook = ET.fromstring(z.read('xl/workbook.xml'))
            sheets = workbook.findall('s:sheets/s:sheet', NS)
            matches = [s for s in sheets if sheet is None or s.attrib['name'] == sheet]
            if len(matches) != 1: raise ValueError('请指定唯一工作表，现有：' + ', '.join(s.attrib['name'] for s in sheets))
            selected = matches[0]; title = selected.attrib['name']
            rels = ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))
            rel = next(r for r in rels if r.attrib['Id'] == selected.attrib[RID])
            if rel.attrib.get('TargetMode') == 'External': raise ValueError('不读取外部工作表')
            target = rel.attrib['Target']
            target = target.lstrip('/') if target.startswith('/') else posixpath.normpath('xl/' + target)
            if not target.startswith('xl/'): raise ValueError('工作表路径无效')
            strings = []
            if 'xl/sharedStrings.xml' in z.namelist():
                strings = [''.join(t.text or '' for t in si.iter('{'+NS['s']+'}t')) for si in ET.fromstring(z.read('xl/sharedStrings.xml'))]
            root = ET.fromstring(z.read(target)); grid = {}; cell_types = {}
            for row in root.findall('s:sheetData/s:row', NS):
                n = int(row.attrib['r']); cells = {}
                for cell in row.findall('s:c', NS):
                    if cell.find('s:f', NS) is not None and n >= header_row: raise ValueError('名单含公式，请先转成值：' + cell.attrib['r'])
                    t = cell.attrib.get('t'); v = cell.find('s:v', NS); value = v.text if v is not None and v.text else ''
                    if t == 's': value = strings[int(value)]
                    elif t == 'inlineStr': value = ''.join(x.text or '' for x in cell.findall('.//s:t', NS))
                    elif t == 'e': raise ValueError('单元格错误：' + cell.attrib['r'])
                    elif not t and value:
                        number = decimal.Decimal(value)
                        value = format(number, 'f')
                        if '.' in value: value = value.rstrip('0').rstrip('.')
                    column = colnum(cell.attrib['r'])
                    cells[column] = value
                    cell_types[(n, column)] = 'number' if (not t or t == 'n') and value else 'text'
                grid[n] = cells
            for merged in root.findall('s:mergeCells/s:mergeCell', NS):
                bounds = [int(re.search(r'\d+', ref).group()) for ref in merged.attrib['ref'].split(':')]
                if max(bounds) >= header_row: raise ValueError('表头或名单数据区存在合并单元格：' + merged.attrib['ref'])
    else: raise ValueError('仅支持xlsx和UTF-8 CSV；xls需先另存为xlsx')
    headers = {c: v.strip() for c, v in grid.get(header_row, {}).items() if v.strip()}
    if not headers or len(headers) != len(set(headers.values())): raise ValueError('表头缺失或重复')
    records = []
    for n, row in sorted(grid.items()):
        if n <= header_row or not any(str(v).strip() for v in row.values()): continue
        if any(str(v).strip() and c not in headers for c, v in row.items()): raise ValueError('有数据列没有表头：行'+str(n))
        records.append({'sheet': title, 'row': n, 'values': {name: row.get(c, '').strip() for c, name in headers.items()}, 'cellTypes': {name: cell_types.get((n, c), 'text') for c, name in headers.items()}})
    if not records: raise ValueError('没有名单数据')
    return {'source': {'file': str(file.resolve()), 'sha256': hashlib.sha256(raw).hexdigest(), 'sheet': title, 'headerRow': header_row}, 'rows': records}

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--file', required=True); parser.add_argument('--sheet'); parser.add_argument('--header-row', type=int, default=1); parser.add_argument('--out')
    args = parser.parse_args()
    result = extract(args.file, args.sheet, args.header_row)
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        with open(args.out, 'x', encoding='utf-8') as f: f.write(text)
        print(json.dumps({'rows': len(result['rows']), 'out': str(pathlib.Path(args.out).resolve())}, ensure_ascii=False))
    else: print(text)
