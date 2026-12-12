import fs from 'node:fs';
import path from 'node:path';
import { buildRecords, readWorkbook, writeXlsxTable } from './table-io.mjs';

// C1: local-only table steps keep full intermediate records inside the plugin; the model sees summaries.
const ROW_NUMBER = '原始行号';
const SIDE = '对比结果';
const LEFT_ROW = '左表行号';
const RIGHT_ROW = '右表行号';

// C6: local workbooks may hold passwords or tokens; those columns never reach the model or an exported file.
const REDACTED = '[REDACTED]';
// C6: check PIN boundaries before collapsing separators or changing case (login_pin, loginPIN, 登录PIN).
const PIN_FIELD = /(?:^|[^a-z0-9])pin(?:$|[^a-z0-9])|(?:login|auth|payment)pin(?:code)?$|^pincode$/i;
function isSensitiveColumn(header) {
  const raw = String(header ?? '').normalize('NFKC').trim();
  if (!raw) return false;
  if (PIN_FIELD.test(raw) || /[a-z0-9](?:PIN|Pin)(?![a-zA-Z])/.test(raw)) return true;
  // C6: normalize separators first so 密 码 / 验_证_码 / 密-码 and permanent_code / keyBytes / certKey all match.
  const normalized = raw.toLowerCase().replace(/[\s\u00a0_\-./\\·|]+/g, '');
  if (!normalized) return false;
  if (/密码|口令|验证码|短信码|动态码|授权码|凭证|密钥|私钥|票据|会话|登录码|pin码/.test(normalized)) return true;
  if (/(password|passwd|pwd|passcode|secret|token|permanentcode|keybytes|privatekey|secretkey|sessionkey|accesskey|apikey|mchkey|paycert|credential|cookie|authorization|bearer|session|ticket|smscode|verifycode|verificationcode|vcode|otp|captcha|signature|nonce|certkey|certificatekey)/.test(normalized)) return true;
  return /^(?:pin|cvv|cvc)$/.test(normalized);
}

function columnValue(record, column) {
  if (!record || typeof record !== 'object') return '';
  if (column === ROW_NUMBER || column === '__row') return record.__row ?? '';
  if (Object.hasOwn(record, column)) {
    const value = record[column];
    if (Array.isArray(value)) return '[内部数组字段]';
    if (value && typeof value === 'object') return '[内部对象字段]';
    return value ?? '';
  }
  return '';
}

function normalizeKey(value) {
  return String(value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function sampleRows(records, { maxItems = 0, pickFields } = {}) {
  const limit = Math.max(0, Number(maxItems) || 0);
  if (!limit) return [];
  return records.slice(0, limit).map(record => {
    const columns = pickFields?.length ? pickFields : Object.keys(record).filter(key => !key.startsWith('__'));
    const projected = { [ROW_NUMBER]: record.__row ?? '' };
    for (const column of columns) projected[column] = columnValue(record, column);
    return projected;
  });
}

function asRecords(value, name) {
  if (!Array.isArray(value)) {
    throw Object.assign(new Error(`本地步骤的 ${name} 必须是记录数组，当前收到 ${value === null ? 'null' : typeof value}。`), { code: 'STEP_DATA_INVALID' });
  }
  return value;
}

function requireKey(step, name = 'key') {
  const key = String(step[name] ?? '').trim();
  if (!key) throw Object.assign(new Error(`本地步骤 ${step.action} 需要 ${name}。`), { code: 'STEP_DATA_INVALID' });
  return key;
}

function availableColumns(records) {
  const columns = new Set();
  for (const record of records.slice(0, 50)) {
    for (const key of Object.keys(record || {})) if (!key.startsWith('__')) columns.add(key);
  }
  return [...columns];
}

// C4: a full-set local operation may only run on a dataset proven complete and from one identity.
function inputProvenance(provenance, label) {
  const source = provenance || { complete: null, identities: [], steps: [], reason: '未追踪到数据集来源' };
  if (source.complete !== true) {
    throw Object.assign(new Error(`${label} 的数据未证明完整（${source.reason || '完整度未知'}），不能作为全量集合求差、统计或导出。请用 paginate 取全或 readTable 读取完整文件。`), {
      code: 'STEP_SOURCE_INCOMPLETE',
      complete: source.complete,
      steps: source.steps || [],
    });
  }
  return source;
}

function mergedIdentities(sources) {
  const identities = new Map();
  for (const source of sources) {
    for (const identity of source?.identities || []) identities.set(JSON.stringify(identity), identity);
  }
  return [...identities.values()];
}

function assertSameIdentity(identities, label) {
  if (identities.length > 1) {
    const scope = identities.map(identity => `${identity.chamberName || '协会'}（shId=${identity.shId}${identity.branchId && identity.branchId !== '0' ? `, 分会=${identity.branchId}` : ''}${identity.adminId ? `, 管理员=${identity.adminId}` : ''}${identity.userId ? `, 申请人=${identity.userId}` : ''}）`).join('、');
    throw Object.assign(new Error(`${label} 同时引用了不同身份的数据：${scope}。已在处理前停止，请分开处理。`), {
      code: 'STEP_IDENTITY_MISMATCH',
      identities,
    });
  }
  return identities[0];
}

function assertKeyColumn(records, key, label, columns = []) {
  if (!records.length) {
    // C1: an empty side still has to declare the key column; otherwise the other side is not "missing".
    if (!columns.length) {
      throw Object.assign(new Error(`${label} 没有数据且没有列定义，无法确认「${key}」列是否存在。请先读取含表头的数据。`), {
        code: 'STEP_KEY_COLUMN_MISSING',
        availableColumns: [],
      });
    }
    if (!columns.includes(key) && key !== ROW_NUMBER && key !== '__row') {
      throw Object.assign(new Error(`${label} 没有数据，且列定义中没有「${key}」列。现有列：${columns.join('、')}。`), {
        code: 'STEP_KEY_COLUMN_MISSING',
        availableColumns: columns,
      });
    }
    return;
  }
  const present = records.some(record => Object.hasOwn(record, key) || ((key === ROW_NUMBER || key === '__row') && record.__row !== undefined));
  if (!present) {
    throw Object.assign(new Error(`${label} 中没有「${key}」列，无法按该列比较。现有列：${availableColumns(records).join('、') || '无'}。请先确认表头或用 columns/readTable 显式指定。`), {
      code: 'STEP_KEY_COLUMN_MISSING',
      availableColumns: availableColumns(records),
    });
  }
}

// C6: a redacted credential column must never act as a real matching key.
function assertNotSensitiveKey(records, key, label) {
  if (isSensitiveColumn(key)) {
    throw Object.assign(new Error(`${label} 的键「${key}」是凭证类列，读取时已遮盖，不能作为匹配键。请改用非敏感的编号或姓名列。`), {
      code: 'STEP_SENSITIVE_KEY',
    });
  }
  const values = records.map(record => normalizeKey(columnValue(record, key))).filter(Boolean);
  if (values.length && values.every(value => value === REDACTED)) {
    throw Object.assign(new Error(`${label} 的键「${key}」读取时已被统一遮盖，不能作为真实匹配键。请改用非敏感的编号或姓名列。`), {
      code: 'STEP_SENSITIVE_KEY',
    });
  }
}

function columnsOf(provenance) {
  return [...new Set(provenance?.columns || [])];
}

function indexByKey(records, key) {
  const index = new Map();
  const emptyRows = [];
  const duplicates = [];
  for (const record of records) {
    const value = normalizeKey(columnValue(record, key));
    if (!value) {
      emptyRows.push(record.__row ?? '');
      continue;
    }
    if (index.has(value)) {
      duplicates.push({ key: value, rows: [index.get(value).__row, record.__row].filter(row => row !== undefined) });
      continue;
    }
    index.set(value, record);
  }
  return { index, emptyRows, duplicates };
}

function uniqueName(fileName, directory) {
  const base = path.basename(String(fileName || '导出.xlsx')).replace(/[\\/:*?"<>|]/g, '_');
  const name = base.toLowerCase().endsWith('.xlsx') ? base : `${base}.xlsx`;
  let candidate = path.join(directory, name);
  for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(directory, `${path.basename(name, '.xlsx')}-${i}.xlsx`);
  return candidate;
}

function exportStep(step, { stateDir, signal, inputs }) {
  signal?.throwIfAborted?.();
  if (!stateDir) throw new Error('缺少本机导出目录。');
  const source = inputProvenance(inputs.source, 'source');
  const sameIdentity = assertSameIdentity(mergedIdentities([source]), '导出步骤');
  const records = asRecords(step.source, 'source');
  const sourceColumns = columnsOf(source);
  let columns = Array.isArray(step.columns) && step.columns.length
    ? step.columns.map(String)
    : [...new Set(records.flatMap(record => Object.keys(record || {})).filter(key => !key.startsWith('__')))];
  // C1: a header-only result still exports the upstream column definition instead of failing.
  if (!columns.length && records.length === 0) columns = [...sourceColumns];
  if (!columns.length) throw Object.assign(new Error('导出步骤没有可写的列。'), { code: 'STEP_DATA_INVALID' });
  for (const column of columns) {
    if (column === ROW_NUMBER || column === '__row') continue;
    if (records.length) {
      if (!records.some(record => Object.hasOwn(record, column))) {
        throw Object.assign(new Error(`导出列「${column}」在数据中不存在。现有列：${availableColumns(records).join('、') || '无'}。`), { code: 'STEP_EXPORT_COLUMN_MISSING' });
      }
    } else if (sourceColumns.length && !sourceColumns.includes(column)) {
      throw Object.assign(new Error(`导出列「${column}」不在上游列定义中。可用列：${sourceColumns.join('、')}。`), { code: 'STEP_EXPORT_COLUMN_MISSING' });
    }
  }
  const directory = path.join(stateDir, 'exports');
  fs.mkdirSync(directory, { recursive: true });
  const rows = records.map(record => {
    const row = {};
    for (const column of columns) row[column] = String(columnValue(record, column));
    return row;
  });
  if (step.fileName && /[\\/]/.test(String(step.fileName))) {
    throw Object.assign(new Error('导出文件名只能是文件名，不能包含目录。'), { code: 'STEP_DATA_INVALID' });
  }
  let candidate = uniqueName(step.fileName || '本地表格导出.xlsx', directory);
  let written;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      written = writeXlsxTable(candidate, {
        columns,
        records: rows,
        sheetName: step.sheetName || '结果',
        numberColumns: [ROW_NUMBER],
        exclusive: true,
      });
      break;
    } catch (err) {
      if (err?.code !== 'FILE_EXISTS') throw err;
      candidate = uniqueName(`${path.basename(candidate, '.xlsx')}-${attempt + 2}.xlsx`, directory);
    }
  }
  if (!written) throw new Error('导出文件重名过多，未能写出。');
  // C1: reopen the written workbook so a broken report is never handed back as done.
  const readBack = readWorkbook(written.filePath);
  const table = buildRecords(readBack.rows, 1);
  const verified = table.headers.length === columns.length && table.records.length === rows.length
    && columns.every((column, index) => table.headers[index] === column);
  return {
    result: {
      filePath: written.filePath,
      rowsWritten: written.rowsWritten,
      columns: written.columns,
      sheet: written.sheetName,
      verified,
      sourceComplete: true,
      ...(records.length === 0 ? { emptySource: true, note: '没有差异行，报告仅含表头。' } : {}),
      ...(sameIdentity ? { identity: sameIdentity } : {}),
      ...(verified ? {} : { warning: '写出的表格回读与预期不一致，请打开核对。' }),
    },
    dataset: { rows: rows.map((row, index) => ({ ...row, [ROW_NUMBER]: records[index]?.__row ?? '' })), filePath: written.filePath, columns, verified },
    meta: { complete: true, identities: mergedIdentities([source]), columns },
  };
}

function diffStep(step, inputs) {
  const leftProvenance = inputProvenance(inputs.left, 'left');
  const left = asRecords(step.left, 'left');
  const rightProvenance = inputProvenance(inputs.right, 'right');
  const right = asRecords(step.right, 'right');
  const sameIdentity = assertSameIdentity(mergedIdentities([leftProvenance, rightProvenance]), 'diff 左右数据');
  const key = requireKey(step);
  assertKeyColumn(left, key, 'left', columnsOf(leftProvenance));
  assertKeyColumn(right, key, 'right', columnsOf(rightProvenance));
  assertNotSensitiveKey(left, key, 'left');
  assertNotSensitiveKey(right, key, 'right');
  const direction = String(step.direction || 'leftOnly');
  if (!['leftOnly', 'rightOnly', 'both'].includes(direction)) {
    throw Object.assign(new Error('diff 的 direction 只能是 leftOnly、rightOnly 或 both。'), { code: 'STEP_DATA_INVALID' });
  }
  const leftIndex = indexByKey(left, key);
  const rightIndex = indexByKey(right, key);
  const rows = [];
  for (const [value, record] of leftIndex.index) {
    const other = rightIndex.index.get(value);
    if (direction === 'leftOnly' && other) continue;
    if (direction === 'both' && !other) continue;
    if (direction === 'rightOnly') continue;
    rows.push({
      ...record,
      [ROW_NUMBER]: record.__row ?? '',
      [SIDE]: other ? '两表都有' : '仅左表',
      ...(other ? { [RIGHT_ROW]: other.__row ?? '' } : {}),
    });
  }
  if (direction === 'rightOnly') {
    for (const [value, record] of rightIndex.index) {
      if (leftIndex.index.has(value)) continue;
      rows.push({ ...record, [SIDE]: '仅右表', [LEFT_ROW]: '' });
    }
  }
  const leftOnly = [...leftIndex.index.keys()].filter(value => !rightIndex.index.has(value)).length;
  const rightOnly = [...rightIndex.index.keys()].filter(value => !leftIndex.index.has(value)).length;
  const both = [...leftIndex.index.keys()].filter(value => rightIndex.index.has(value)).length;
  const counts = {
    leftRows: left.length,
    rightRows: right.length,
    leftKeys: leftIndex.index.size,
    rightKeys: rightIndex.index.size,
    both,
    leftOnly,
    rightOnly,
    emptyKeys: leftIndex.emptyRows.length + rightIndex.emptyRows.length,
    duplicateKeys: leftIndex.duplicates.length + rightIndex.duplicates.length,
  };
  const identities = mergedIdentities([leftProvenance, rightProvenance]);
  const limit = Math.max(0, Number(step.maxItems) || 0);
  const sourceColumns = [...new Set([...columnsOf(leftProvenance), ...columnsOf(rightProvenance)])];
  return {
    result: {
      ...counts,
      ...(sameIdentity ? { identity: sameIdentity } : {}),
      data: {
        ...(limit && leftIndex.emptyRows.length + rightIndex.emptyRows.length
          ? { emptyKeyRows: [...leftIndex.emptyRows, ...rightIndex.emptyRows].slice(0, limit) }
          : {}),
        ...(limit && leftIndex.duplicates.length + rightIndex.duplicates.length
          ? { duplicateKeySamples: [...leftIndex.duplicates, ...rightIndex.duplicates].slice(0, limit) }
          : {}),
        sample: sampleRows(rows, step),
      },
    },
    dataset: { rows, counts },
    meta: {
      complete: true,
      identities,
      columns: [...new Set([...sourceColumns, ROW_NUMBER, SIDE, LEFT_ROW, RIGHT_ROW])],
    },
  };
}

function deduplicateStep(step, inputs) {
  const source = inputProvenance(inputs.source, 'source');
  const sameIdentity = assertSameIdentity(mergedIdentities([source]), 'deduplicate');
  const records = asRecords(step.source, 'source');
  const key = requireKey(step);
  assertKeyColumn(records, key, 'source', columnsOf(source));
  assertNotSensitiveKey(records, key, 'source');
  const { index, emptyRows, duplicates } = indexByKey(records, key);
  const rows = [...index.values()];
  return {
    result: {
      sourceRows: records.length,
      distinct: index.size,
      duplicateRows: records.length - index.size - emptyRows.length,
      emptyKeyRows: emptyRows.length,
      ...(sameIdentity ? { identity: sameIdentity } : {}),
      data: {
        sample: (step.maxItems ? duplicates.slice(0, Math.max(0, Number(step.maxItems) || 0)) : []),
      },
    },
    dataset: { rows, counts: { rows: records.length, distinct: index.size, emptyKeys: emptyRows.length }, duplicates },
    meta: { complete: true, identities: mergedIdentities([source]), columns: columnsOf(source) },
  };
}

function groupByStep(step, inputs) {
  const source = inputProvenance(inputs.source, 'source');
  const sameIdentity = assertSameIdentity(mergedIdentities([source]), 'groupBy');
  const records = asRecords(step.source, 'source');
  const key = requireKey(step);
  assertKeyColumn(records, key, 'source', columnsOf(source));
  assertNotSensitiveKey(records, key, 'source');
  const counts = new Map();
  for (const record of records) {
    const value = normalizeKey(columnValue(record, key)) || '(空)';
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  const groups = [...counts].map(([group, count]) => ({ 分组: group, 行数: count }));
  const limit = Math.max(0, Number(step.maxItems) || 0);
  return {
    result: {
      sourceRows: records.length,
      totalGroups: groups.length,
      ...(sameIdentity ? { identity: sameIdentity } : {}),
      data: { groups: limit ? groups.slice(0, limit) : [] },
    },
    dataset: { rows: groups, counts: Object.fromEntries(counts) },
    meta: { complete: true, identities: mergedIdentities([source]), columns: ['分组', '行数'] },
  };
}

function readTableStep(step) {
  if (!step.inputFile) throw Object.assign(new Error('readTable 需要 inputFile（本机表格完整路径）。'), { code: 'STEP_DATA_INVALID' });
  const workbook = readWorkbook(step.inputFile, { sheet: step.sheet, maxRows: Number(step.maxRows) || 200000 });
  let headerRow = Number(step.headerRow) || 0;
  if (!headerRow) headerRow = workbook.rows[0].rowNumber;
  const table = buildRecords(workbook.rows, headerRow);
  const sensitiveColumns = table.headers.filter(header => isSensitiveColumn(header));
  const records = table.records.map(record => {
    const normalized = { ...record, [ROW_NUMBER]: record.__row };
    delete normalized.__cells;
    for (const column of sensitiveColumns) normalized[column] = REDACTED;
    return normalized;
  });
  const warnings = [];
  if (workbook.multipleSheetsWithData) warnings.push(`工作簿还有其它非空工作表：${workbook.sheets.filter(sheet => sheet.nonEmptyRows > 0).map(sheet => sheet.name).join('、')}，本次读取「${workbook.sheet}」。`);
  if (table.duplicateHeaders.length) warnings.push(`表头存在重名列：${table.duplicateHeaders.join('、')}。`);
  const precisionCount = Object.keys(workbook.precision || {}).length;
  return {
    result: {
      file: workbook.file,
      sheet: workbook.sheet,
      sheets: workbook.sheets.map(sheet => sheet.name),
      headerRow,
      columns: table.headers,
      rowCount: table.records.length,
      ...(sensitiveColumns.length ? { sensitiveColumns } : {}),
      ...(precisionCount ? { precisionLostRows: Object.keys(workbook.precision).slice(0, 20) } : {}),
      ...(warnings.length ? { warnings } : {}),
      data: { sample: sampleRows(records, step) },
    },
    dataset: { rows: records, columns: table.headers, file: workbook.file, sheet: workbook.sheet, rowCount: table.records.length, precision: workbook.precision },
    meta: { complete: true, identities: [], sensitiveColumns, columns: table.headers },
  };
}

export function executeLocalStep(step, { stateDir, signal, inputs = {} } = {}) {
  signal?.throwIfAborted?.();
  switch (step.action) {
    case 'readTable': return readTableStep(step);
    case 'diff': return diffStep(step, inputs);
    case 'deduplicate': return deduplicateStep(step, inputs);
    case 'groupBy': return groupByStep(step, inputs);
    case 'export': return exportStep(step, { stateDir, signal, inputs });
    default: throw Object.assign(new Error(`不支持的本地步骤 action「${step.action}」。`), { code: 'STEP_ACTION_UNSUPPORTED' });
  }
}
