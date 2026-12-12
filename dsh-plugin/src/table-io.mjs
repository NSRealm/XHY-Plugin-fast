import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// C1, C9: read and write the roster workbook inside the plugin process, with no external
// parser, office suite or Git dependency on the work computer.
const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_EOCD = 0x06054b50;
const XLSX_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE_SIGNATURE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function readZipEntries(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === ZIP_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('文件不是可识别的 XLSX 压缩包（缺少目录结尾）。');
  const count = buffer.readUInt16LE(eocd + 10);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let offset = directoryOffset;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== ZIP_CENTRAL) {
      throw new Error('XLSX 压缩包目录结构异常，无法读取。');
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== ZIP_LOCAL) {
      throw new Error(`XLSX 内部文件「${name}」的本地头异常。`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`XLSX 使用了不支持的压缩方式 ${method}。`);
    if (uncompressedSize !== 0 && data.length !== uncompressedSize) {
      throw new Error(`XLSX 内部文件「${name}」长度校验失败。`);
    }
    entries.set(name.replace(/^\/+/, ''), data);
  }
  return entries;
}

function writeZip(parts) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of parts) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const compressed = zlib.deflateRawSync(data, { level: 6 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(ZIP_LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(ZIP_CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(ZIP_EOCD, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...centrals, end]);
}

function decodeXmlText(text) {
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeXmlText(value) {
  return String(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function textOfFragment(fragment) {
  const texts = [];
  for (const match of String(fragment).matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) texts.push(decodeXmlText(match[1]));
  return texts.join('');
}

function columnIndex(reference) {
  const letters = /^[A-Za-z]+/.exec(String(reference || ''))?.[0];
  if (!letters) return -1;
  let index = 0;
  for (const ch of letters.toUpperCase()) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

function columnName(index) {
  let name = '';
  let value = index + 1;
  while (value > 0) {
    const rest = (value - 1) % 26;
    name = String.fromCharCode(65 + rest) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

// C1: callers may resolve a physical column by its Excel letter, which survives empty or duplicated headers.
export function columnLabel(index) {
  return columnName(Number(index) || 0);
}

function parseRelationships(xml) {
  const map = new Map();
  for (const match of String(xml).matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = match[1];
    const id = /\bId\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
    const target = /\bTarget\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
    const type = /\bType\s*=\s*"([^"]*)"/.exec(attrs)?.[1] || '';
    if (id && target) map.set(id, { target, type });
  }
  return map;
}

function normalizePartPath(base, target) {
  if (target.startsWith('/')) return target.slice(1);
  if (base) return path.posix.normalize(path.posix.join(path.posix.dirname(base), target));
  return path.posix.normalize(target);
}

function parseWorkbookParts(entries) {
  const workbookXml = entries.get('xl/workbook.xml');
  if (!workbookXml) throw new Error('该文件不是 XLSX 工作簿（缺少 xl/workbook.xml）。');
  const relsXml = entries.get('xl/_rels/workbook.xml.rels');
  const rels = relsXml ? parseRelationships(relsXml.toString('utf8')) : new Map();
  const sheets = [];
  for (const match of workbookXml.toString('utf8').matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const attrs = match[1];
    const name = decodeXmlText(/\bname\s*=\s*"([^"]*)"/.exec(attrs)?.[1] || '');
    const relationId = /\br:id\s*=\s*"([^"]*)"/.exec(attrs)?.[1];
    const relation = relationId ? rels.get(relationId) : undefined;
    const target = relation?.target || `worksheets/sheet${sheets.length + 1}.xml`;
    sheets.push({ name, part: normalizePartPath('xl/workbook.xml', target) });
  }
  if (!sheets.length) throw new Error('XLSX 工作簿中没有工作表。');
  return sheets;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const values = [];
  for (const match of String(xml).matchAll(/<si>([\s\S]*?)<\/si>/g)) values.push(textOfFragment(match[1]));
  return values;
}

function isPrecisionLoss(value) {
  if (typeof value !== 'string') return false;
  if (/[eE][+-]?\d+$/.test(value)) return true;
  return /^-?\d{15,}$/.test(value) && !Number.isSafeInteger(Number(value));
}

function parseSheetXml(xml, sharedStrings) {
  const rows = [];
  const precision = new Map();
  for (const rowMatch of String(xml).matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowAttrs = rowMatch[1];
    const rowNumber = Number(/\br\s*=\s*"(\d+)"/.exec(rowAttrs)?.[1] || rows.length + 1);
    const cells = [];
    const precisionColumns = [];
    for (const cellMatch of rowMatch[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1];
      const body = cellMatch[2] || '';
      const reference = /\br\s*=\s*"([A-Za-z]+\d+)"/.exec(attrs)?.[1];
      const index = columnIndex(reference);
      if (index < 0) continue;
      const type = /\bt\s*=\s*"([^"]*)"/.exec(attrs)?.[1] || 'n';
      const valueRaw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value = '';
      let lostPrecision = false;
      if (type === 'inlineStr') value = textOfFragment(body);
      else if (type === 's') value = sharedStrings[Number(valueRaw)] ?? '';
      else if (type === 'str' || type === 'e') value = decodeXmlText(valueRaw ?? '');
      else if (type === 'b') value = valueRaw === '1' ? 'TRUE' : 'FALSE';
      else if (type === 'd') value = decodeXmlText(valueRaw ?? '');
      else if (valueRaw !== undefined) {
        const text = decodeXmlText(valueRaw).trim();
        lostPrecision = isPrecisionLoss(text);
        value = text;
      } else {
        value = textOfFragment(body);
      }
      if (lostPrecision) precisionColumns.push(columnName(index));
      cells[index] = String(value ?? '').replace(/\r\n/g, '\n');
    }
    for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = '';
    rows.push({ rowNumber, cells });
    if (precisionColumns.length) precision.set(rowNumber, precisionColumns);
  }
  return { rows, precision };
}

function detectFormat(buffer) {
  if (buffer.subarray(0, 4).equals(XLSX_SIGNATURE)) return 'xlsx';
  if (buffer.subarray(0, 8).equals(OLE_SIGNATURE)) return 'biff';
  return 'unknown';
}

// C1: identify the workbook by its content, so a roster saved as .xls but written as XLSX still opens.
export function readWorkbook(inputFile, { sheet, maxRows = 200000 } = {}) {
  if (typeof inputFile !== 'string' || !inputFile.trim()) throw new Error('请提供本机名单文件的完整路径（inputFile）。');
  const file = path.resolve(inputFile.trim());
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error(`名单路径不是普通文件：${file}`);
  const buffer = fs.readFileSync(file);
  const format = detectFormat(buffer);
  if (format === 'biff') {
    throw Object.assign(new Error('该文件是旧版 Excel 二进制格式（BIFF .xls），当前插件只支持 XLSX 内容。请用 Excel/WPS 另存为 .xlsx 后重试。'), { code: 'UNSUPPORTED_FILE_FORMAT' });
  }
  if (format !== 'xlsx') {
    throw Object.assign(new Error('无法按 XLSX 识别该名单文件（不是 ZIP 压缩的 XLSX 内容）。请另存为 .xlsx 后重试。'), { code: 'UNSUPPORTED_FILE_FORMAT' });
  }
  const entries = readZipEntries(buffer);
  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml')?.toString('utf8'));
  const allSheets = parseWorkbookParts(entries);
  const candidates = [];
  for (const info of allSheets) {
    const part = entries.get(info.part);
    if (!part) continue;
    const parsed = parseSheetXml(part.toString('utf8'), sharedStrings);
    const nonEmpty = parsed.rows.filter(row => row.cells.some(cell => String(cell).trim() !== '')).length;
    candidates.push({ name: info.name, ...parsed, nonEmpty });
  }
  if (!candidates.length) throw new Error('XLSX 工作簿中没有可读取的工作表内容。');
  const withData = candidates.filter(candidate => candidate.nonEmpty > 0);
  let chosen;
  if (sheet !== undefined && sheet !== null && String(sheet).trim() !== '') {
    chosen = candidates.find(candidate => candidate.name === String(sheet));
    if (!chosen) {
      throw Object.assign(new Error(`未找到工作表「${sheet}」。可用工作表：${candidates.map(c => c.name).join('、')}`), {
        code: 'SHEET_NOT_FOUND',
        sheets: candidates.map(c => c.name),
      });
    }
  } else if (withData.length === 1) {
    chosen = withData[0];
  } else if (withData.length === 0) {
    chosen = candidates[0];
  } else {
    // C4: several candidate rosters must be chosen explicitly; a default pick must not imply a complete answer.
    throw Object.assign(new Error(`工作簿有 ${withData.length} 张非空工作表（${withData.map(c => c.name).join('、')}），无法确定核对哪一张。请用 sheet 指定工作表。`), {
      code: 'SHEET_AMBIGUOUS',
      sheets: withData.map(c => c.name),
    });
  }
  const rows = chosen.rows.filter(row => row.cells.some(cell => String(cell).trim() !== ''));
  if (!rows.length) throw Object.assign(new Error(`工作表「${chosen.name}」没有可读取的数据行。`), { code: 'EMPTY_SHEET' });
  if (rows.length > maxRows) {
    throw Object.assign(new Error(`工作表「${chosen.name}」数据行数 ${rows.length} 超过单次处理上限 ${maxRows}。`), { code: 'TOO_MANY_ROWS' });
  }
  return {
    file,
    format: 'xlsx',
    sheets: candidates.map(candidate => ({ name: candidate.name, nonEmptyRows: candidate.nonEmpty })),
    sheet: chosen.name,
    rows,
    precision: Object.fromEntries(chosen.precision),
    multipleSheetsWithData: withData.length > 1,
  };
}

export function cell(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').replace(/\r\n|\r/g, '\n').trim();
}

// C1: keep original row numbers and text values, including leading zeros and ID card case.
export function buildRecords(rows, headerRowNumber) {
  const headerRow = rows.find(row => row.rowNumber === headerRowNumber);
  if (!headerRow) throw new Error(`未找到第 ${headerRowNumber} 行表头。`);
  const headers = headerRow.cells.map(cell);
  const records = [];
  for (const row of rows) {
    if (row.rowNumber <= headerRowNumber) continue;
    const record = { __row: row.rowNumber, __cells: headers.map((_, index) => row.cells[index] ?? '') };
    for (let index = 0; index < headers.length; index++) {
      const name = headers[index];
      if (!name) continue;
      record[name] = row.cells[index] ?? '';
    }
    records.push(record);
  }
  const seen = new Map();
  for (const name of headers.filter(Boolean)) seen.set(name, (seen.get(name) || 0) + 1);
  return {
    headers: headers.filter((name, index) => name && headers.indexOf(name) === index),
    duplicateHeaders: [...seen].filter(([, count]) => count > 1).map(([name]) => name),
    records,
  };
}

function sheetXml(rows, numberColumns = new Set()) {
  const body = rows.map((row, rowIndex) => {
    const cells = row.map((value, columnIndexValue) => {
      const text = String(value ?? '');
      if (text === '') return '';
      const reference = `${columnName(columnIndexValue)}${rowIndex + 1}`;
      const numeric = rowIndex > 0 && numberColumns.has(columnIndexValue) && /^\d{1,15}$/.test(text);
      if (numeric) return `<c r="${reference}"><v>${Number(text)}</v></c>`;
      return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${escapeXmlText(text)}</t></is></c>`;
    }).join('');
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

// C1: write a self-contained XLSX report that Excel and WPS open without any extra runtime.
// C1: `extraSheets` carry the full reverse detail in the same verified file; `exclusive` never replaces an existing file.
export function writeXlsxTable(outputFile, { columns, records, sheetName = 'Sheet1', numberColumns = [], extraSheets = [], exclusive = false }) {
  if (!Array.isArray(columns) || !columns.length) throw new Error('写出表格需要非空 columns。');
  if (!Array.isArray(records)) throw new Error('写出表格需要 records 数组。');
  const file = path.resolve(outputFile);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const sheets = [
    { name: sheetName, columns, records, numberColumns },
    ...extraSheets.map(sheet => ({
      name: sheet?.sheetName || sheet?.name || '明细',
      columns: sheet?.columns || [],
      records: sheet?.records || [],
      numberColumns: sheet?.numberColumns || [],
    })),
  ];
  const safeNames = [];
  for (const sheet of sheets) {
    const safe = String(sheet.name || 'Sheet1').replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || 'Sheet1';
    safeNames.push(safeNames.includes(safe) ? `${safe.slice(0, 28)}_${safeNames.length + 1}` : safe);
  }
  const parts = [];
  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
  ];
  const workbookSheets = [];
  const relationships = [];
  for (let index = 0; index < sheets.length; index++) {
    const part = `xl/worksheets/sheet${index + 1}.xml`;
    const relationId = `rId${index + 1}`;
    contentTypes.push(`<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    workbookSheets.push(`<sheet name="${escapeXmlText(safeNames[index])}" sheetId="${index + 1}" r:id="${relationId}"/>`);
    relationships.push(`<Relationship Id="${relationId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`);
    const sheetRows = [sheets[index].columns.map(String)];
    for (const record of sheets[index].records) sheetRows.push(sheets[index].columns.map(column => String(record[column] ?? '')));
    const numericIndexes = new Set(sheets[index].columns.map((column, columnIndex) => (
      sheets[index].numberColumns.map(String).includes(String(column)) ? columnIndex : -1
    )).filter(columnIndex => columnIndex >= 0));
    parts.push([part, sheetXml(sheetRows, numericIndexes)]);
  }
  contentTypes.push('</Types>');
  parts.push(['[Content_Types].xml', contentTypes.join('')]);
  parts.push(['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>']);
  parts.push(['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${workbookSheets.join('')}</sheets></workbook>`]);
  parts.push(['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships.join('')}</Relationships>`]);
  const buffer = writeZip(parts);
  try {
    fs.writeFileSync(file, buffer, exclusive ? { flag: 'wx' } : undefined);
  } catch (err) {
    if (err?.code === 'EEXIST') throw Object.assign(new Error(`目标文件已存在，为避免覆盖已停止写入：${file}`), { code: 'FILE_EXISTS' });
    throw err;
  }
  return {
    filePath: file,
    rowsWritten: records.length,
    columns: columns.map(String),
    sheetName: safeNames[0],
    sheets: sheets.map((sheet, index) => ({ name: safeNames[index], columns: sheet.columns.map(String), rows: sheet.records.length })),
  };
}
