import fs from 'node:fs';
import path from 'node:path';
import { buildRecords, cell, columnLabel, readWorkbook, writeXlsxTable } from './table-io.mjs';

// C1: the whole roster comparison runs inside the plugin; only counts and row numbers go back to the model.
const RESULT_MATCHED = '已匹配';
const RESULT_MISSING = '未找到';
const RESULT_REVIEW = '待复核';

const COLUMN_ALIASES = {
  name: ['姓名', '会员姓名', '名字', '名称', '会员名称', '单位名称', '企业名称', 'companyname', 'username', 'name'],
  idCard: ['身份证号', '身份证号码', '身份证', '证件号', '证件号码', '身份证件号', '身份证件号码', 'idcard', 'idcardno', 'idno', 'cardno', 'identitycard'],
  mobile: ['手机号码', '手机号', '手机', '联系电话', '移动电话', '联系方式', 'mobile', 'phone', 'telephone'],
  memberNo: ['会员编号', '会员编码', '会员号', '会员卡号', 'memberno', 'membercode'],
};

const FIELD_ALIASES = {
  name: ['username', 'name', 'membername', 'companyname', '姓名', '单位名称'],
  idCard: ['idcard', 'idcardno', 'identitycard', 'identitycardno', 'identityno', 'idno', 'cardno', 'idnumber', '身份证号', '身份证号码', '证件号', '证件号码'],
  mobile: ['mobile', 'phone', 'telephone', 'mobileno', 'mobilephone', 'phonenumber', '手机号码', '手机号', '手机'],
  memberNo: ['memberno', 'membercode', 'membernumber', '会员编号', '会员号', '会员编码'],
};

const FIELD_NAME_HINTS = {
  name: [/^(姓名|会员姓名|名称|会员名称|单位名称|企业名称)$/],
  idCard: [/身份证/, /证件号/, /^证件号码$/],
  mobile: [/^手机/, /^联系手机$/, /^移动电话$/, /^联系电话$/],
  memberNo: [/^会员编号$/, /^会员编码$/, /^会员号$/, /^会员卡号$/],
};

const REPORT_COLUMNS = ['原始行号', '姓名', '证件号', '手机号', '会员编号', '核对结果', '匹配依据', '后台会员编号', '编号情况', '复核原因'];
const REVERSE_COLUMNS = ['后台会员编号', '会员标识', '姓名', '手机号'];

function normalizeHeader(value) {
  return String(value ?? '').replace(/[\s\u00a0（）()【】\[\]:：*]/g, '').toLowerCase();
}

function normalizeName(value) {
  return String(value ?? '').replace(/[\s\u00a0]+/g, '');
}

function normalizeIdCard(value) {
  return String(value ?? '').replace(/[\s\u00a0-]/g, '').toUpperCase();
}

function normalizeMobile(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function isValidIdCard(value) {
  return /^\d{15}$/.test(value) || /^\d{17}[\dX]$/.test(value);
}

function isValidMobile(value) {
  return /^1\d{10}$/.test(value);
}

function maskIdCard(value) {
  if (!value) return '';
  if (value.length <= 8) return `${value.slice(0, 2)}****${value.slice(-2)}`;
  return `${value.slice(0, 6)}${'*'.repeat(Math.max(0, value.length - 10))}${value.slice(-4)}`;
}

function maskMobile(value) {
  if (!value) return '';
  if (value.length < 7) return '****';
  return `${value.slice(0, 3)}****${value.slice(-4)}`;
}

function maskName(value) {
  const text = String(value ?? '');
  if (!text) return '';
  if (text.length === 1) return '*';
  return `${text.slice(0, 1)}${'*'.repeat(Math.min(3, text.length - 1))}`;
}

function letterIndex(letter) {
  const text = String(letter || '').toUpperCase();
  if (!/^[A-Z]+$/.test(text)) return -1;
  let index = 0;
  for (const ch of text) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

function canonicalPath(filePath) {
  const resolved = path.resolve(String(filePath));
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function isSameFile(a, b) {
  const left = canonicalPath(a);
  const right = canonicalPath(b);
  if (left === right) return true;
  return process.platform === 'win32' && left.toLowerCase() === right.toLowerCase();
}

function uniqueReportPath(directory, baseName) {
  const base = baseName.replace(/[\\/:*?"<>|]/g, '_');
  let candidate = path.join(directory, `${base}.xlsx`);
  for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(directory, `${base}-${i}.xlsx`);
  return candidate;
}

function timestamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function detectHeaderRow(rows) {
  const aliases = [...new Set(Object.values(COLUMN_ALIASES).flat())];
  let best = { rowNumber: rows[0].rowNumber, score: -1 };
  for (const row of rows.slice(0, 10)) {
    const cells = row.cells.map(normalizeHeader);
    const score = cells.filter(value => value && aliases.some(alias => value === alias || value.includes(alias))).length;
    if (score > best.score) best = { rowNumber: row.rowNumber, score };
  }
  return best.score >= 2 ? best.rowNumber : rows[0].rowNumber;
}

function resolveColumn(physical, target, explicit) {
  if (explicit !== undefined && explicit !== null && String(explicit).trim() !== '') {
    const text = String(explicit).trim();
    if (/^[A-Za-z]{1,3}$/.test(text)) {
      const byLetter = physical.find(column => column.letter === text.toUpperCase());
      return byLetter ? { column: byLetter } : { error: `指定的 ${target} 列字母「${text}」不存在` };
    }
    if (/^\d+$/.test(text)) {
      const byIndex = physical[Number(text) - 1];
      return byIndex ? { column: byIndex } : { error: `指定的 ${target} 列序号「${text}」超出表头范围` };
    }
    const normalized = normalizeHeader(text);
    const byLabel = physical.filter(column => column.label && column.normalized === normalized);
    if (byLabel.length === 1) return { column: byLabel[0] };
    if (byLabel.length > 1) return { ambiguous: byLabel };
    return { error: `指定的 ${target} 列「${text}」不存在` };
  }
  const aliases = COLUMN_ALIASES[target];
  const labeled = physical.filter(column => column.label);
  const exact = labeled.filter(column => aliases.includes(column.normalized));
  if (exact.length === 1) return { column: exact[0] };
  if (exact.length > 1) return { ambiguous: exact };
  const partial = labeled.filter(column => {
    const normalized = column.normalized;
    return normalized.length >= 2 && aliases.some(alias => normalized.includes(alias) || alias.includes(normalized));
  });
  if (partial.length === 1) return { column: partial[0] };
  if (partial.length > 1) return { ambiguous: partial };
  return {};
}

function readRoster(params) {
  let workbook;
  try {
    workbook = readWorkbook(params.inputFile, { sheet: params.sheet, maxRows: Number(params.maxRows) || 200000 });
  } catch (err) {
    return {
      error: {
        ok: false,
        complete: false,
        code: err?.code || 'TABLE_READ_FAILED',
        message: String(err?.message || err),
        ...(err?.sheets ? { sheets: err.sheets } : {}),
      },
    };
  }
  const headerRowNumber = Number(params.headerRow) || detectHeaderRow(workbook.rows);
  const headerRow = workbook.rows.find(row => row.rowNumber === headerRowNumber);
  if (!headerRow) {
    return { error: { ok: false, complete: false, code: 'TABLE_HEADER_ROW_MISSING', message: `未找到第 ${headerRowNumber} 行表头。` } };
  }
  const physical = headerRow.cells.map((label, index) => ({
    index,
    letter: columnLabel(index),
    label: cell(label),
    normalized: normalizeHeader(label),
  }));
  const table = buildRecords(workbook.rows, headerRowNumber);
  const resolved = {};
  const problems = [];
  for (const target of ['name', 'idCard', 'mobile', 'memberNo']) {
    const outcome = resolveColumn(physical, target, params.columns?.[target]);
    if (outcome.error) problems.push(outcome.error);
    else if (outcome.ambiguous) problems.push(`${target} 列不唯一：${outcome.ambiguous.map(column => `${column.letter}:${column.label}`).join('、')}`);
    else if (outcome.column) resolved[target] = outcome.column;
  }
  const tableSummary = {
    file: workbook.file,
    sheet: workbook.sheet,
    sheets: workbook.sheets.map(item => item.name),
    headerRow: headerRowNumber,
    columns: physical.filter(column => column.label).map(column => ({ letter: column.letter, label: column.label })),
  };
  if (problems.length) {
    return {
      error: {
        ok: false,
        complete: false,
        code: 'TABLE_COLUMNS_AMBIGUOUS',
        message: `无法确定名单列：${problems.join('；')}。请用 columns 指定 name/idCard/mobile/memberNo 对应的表头文字、列字母或列序号。`,
        table: tableSummary,
        nextStep: '用 columns（列文字、列字母 A/B/C 或列序号）指定所需列后重试。',
      },
    };
  }
  if (!resolved.idCard && !resolved.mobile) {
    return {
      error: {
        ok: false,
        complete: false,
        code: 'TABLE_COLUMNS_MISSING',
        message: `名单缺少可比对的证件号或手机号列。当前表头：${physical.filter(column => column.label).map(column => column.label).join('、')}。请用 columns 指定列。`,
        table: tableSummary,
      },
    };
  }
  if (!resolved.name && !resolved.idCard) {
    return {
      error: {
        ok: false,
        complete: false,
        code: 'TABLE_COLUMNS_MISSING',
        message: `名单缺少姓名或证件号列，无法确认到人。当前表头：${physical.filter(column => column.label).map(column => column.label).join('、')}。`,
        table: tableSummary,
      },
    };
  }
  const precisionIndexes = {};
  for (const [rowNumber, letters] of Object.entries(workbook.precision || {})) {
    precisionIndexes[rowNumber] = letters.map(letter => letterIndex(letter)).filter(index => index >= 0);
  }
  const rows = table.records.map(record => {
    const cells = record.__cells || [];
    const read = target => (resolved[target] ? cell(cells[resolved[target].index]) : '');
    const nameRaw = read('name');
    const idCardRaw = read('idCard');
    const mobileRaw = read('mobile');
    const memberNoRaw = read('memberNo');
    const idCard = normalizeIdCard(idCardRaw);
    const mobile = normalizeMobile(mobileRaw);
    return {
      row: record.__row,
      name: cell(nameRaw),
      nameKey: normalizeName(nameRaw),
      idCard,
      idCardUsable: isValidIdCard(idCard),
      mobile,
      mobileUsable: isValidMobile(mobile),
      mobileMasked: /[*＊]/.test(mobileRaw),
      memberNo: cell(memberNoRaw),
      precisionLostIdCard: resolved.idCard
        ? (precisionIndexes[record.__row] || []).includes(resolved.idCard.index)
        : false,
    };
  });
  return {
    roster: {
      file: workbook.file,
      sheet: workbook.sheet,
      sheetNames: workbook.sheets.map(item => item.name),
      headerRow: headerRowNumber,
      headers: physical.filter(column => column.label).map(column => column.label),
      columns: Object.fromEntries(Object.entries(resolved).map(([target, column]) => [target, column.label])),
      columnMap: resolved,
      rows,
      warnings: [],
    },
  };
}

function resolveExplicitField(fields, target, explicit) {
  const text = String(explicit ?? '').trim();
  if (!text) return null;
  const byId = fields.find(field => field.id === text);
  if (byId) return { field: byId };
  const lowered = text.toLowerCase();
  const byCanonical = fields.filter(field => field.origin && field.origin === lowered);
  if (byCanonical.length === 1) return { field: byCanonical[0] };
  if (byCanonical.length > 1) return { ambiguous: byCanonical };
  const byName = fields.filter(field => normalizeHeader(field.name) === normalizeHeader(text));
  if (byName.length === 1) return { field: byName[0] };
  if (byName.length > 1) return { ambiguous: byName };
  return { error: `指定的 ${target} 字段「${text}」不存在` };
}

function mapFields(fieldPages, memberType, fieldMap) {
  const fields = [];
  const pages = Array.isArray(fieldPages) ? fieldPages : Array.isArray(fieldPages?.items) ? fieldPages.items : [];
  for (const page of pages) {
    for (const field of page?.fields || []) {
      fields.push({
        id: String(field.id ?? ''),
        name: cell(field.fieldName),
        // C4: the backend records the canonical key in fieldProperty; originFieldName is often empty.
        origin: String(field.fieldProperty || field.originFieldName || '').toLowerCase(),
        page: cell(page.pageName ?? page.name),
      });
    }
  }
  const mapping = {};
  const ambiguous = {};
  const errors = {};
  const details = {};
  const describeField = field => ({ id: field.id, name: field.name, page: field.page, origin: field.origin });
  const printable = list => list.map(field => `${field.name}(${field.page || '未分组'}；编码=${field.origin || '未标注'}；ID=${field.id})`);
  for (const target of ['name', 'idCard', 'mobile', 'memberNo']) {
    const explicit = fieldMap?.[target];
    if (explicit !== undefined && explicit !== null && String(explicit).trim() !== '') {
      const outcome = resolveExplicitField(fields, target, explicit);
      if (outcome?.field) {
        mapping[target] = outcome.field;
        continue;
      }
      if (outcome?.ambiguous) {
        ambiguous[target] = printable(outcome.ambiguous);
        details[target] = outcome.ambiguous.map(describeField);
      } else {
        errors[target] = outcome?.error || `指定的 ${target} 字段不可用`;
        details[target] = [];
      }
      continue;
    }
    // C4: an exact canonical key wins over title text, so a "身份证照片" field cannot disable the real ID field.
    const canonical = fields.filter(field => field.origin && FIELD_ALIASES[target].includes(field.origin));
    const hints = FIELD_NAME_HINTS[target];
    let candidates = canonical.length
      ? canonical
      : fields.filter(field => hints.some(regex => regex.test(field.name)));
    if (target === 'name' && candidates.length > 1) {
      // C4: a person roster uses 姓名, a company roster uses 单位名称; prefer the one matching the member type.
      const person = candidates.filter(field => field.origin === 'username' || /姓名/.test(field.name));
      const company = candidates.filter(field => ['companyname', '单位名称'].includes(field.origin) || /单位|企业/.test(field.name));
      const preferred = memberType === 2 ? company : person;
      if (preferred.length === 1) candidates = preferred;
    }
    if (candidates.length === 1) mapping[target] = candidates[0];
    else if (candidates.length > 1) {
      ambiguous[target] = printable(candidates);
      details[target] = candidates.map(describeField);
    }
  }
  return { fields, mapping, ambiguous, errors, details, allFields: fields.slice(0, 80).map(describeField) };
}

function answerValues(row, field) {
  if (!field) return { values: [], conflict: false };
  const entries = row?.fieldAnswers?.[field.id];
  if (!Array.isArray(entries)) return { values: [], conflict: false };
  const values = entries.map(entry => cell(entry?.answer)).filter(Boolean);
  const distinct = [...new Set(values)];
  return { values: distinct, conflict: distinct.length > 1 };
}

function senderNameOf(row) {
  return cell(row?.memberName) || cell(row?.username);
}

function memberRecord(row, mapping, ambiguousNames = []) {
  const idCards = answerValues(row, mapping.idCard);
  const mobiles = answerValues(row, mapping.mobile);
  const names = answerValues(row, mapping.name);
  const memberNos = answerValues(row, mapping.memberNo);
  // C4: a disputed name can keep a candidate in review, but cannot establish a match.
  const nameUncertain = ambiguousNames.length > 0;
  const name = nameUncertain || names.conflict ? '' : names.values[0] || senderNameOf(row);
  const reviewNames = name ? [name] : [
    ...names.values,
    ...ambiguousNames.flatMap(field => answerValues(row, field).values),
    senderNameOf(row),
  ];
  const memberNoValues = [...new Set(memberNos.values.map(value => cell(value)).filter(Boolean))];
  return {
    row,
    memberKey: String(row?.memberId ?? row?.id ?? '').trim(),
    name,
    nameKey: normalizeName(name),
    reviewNameKeys: [...new Set(reviewNames.map(normalizeName).filter(Boolean))],
    nameConflict: names.conflict,
    nameUncertain,
    idCardValues: [...new Set(idCards.values.map(normalizeIdCard).filter(isValidIdCard))],
    idCardConflict: idCards.conflict,
    mobileValues: [...new Set(mobiles.values.map(normalizeMobile).filter(isValidMobile))],
    mobileConflict: mobiles.conflict,
    // C4: a multi-valued member number is never reduced to its first answer; the row stays reviewable.
    memberNo: memberNoValues.length === 1 ? memberNoValues[0] : (memberNoValues.length ? '' : cell(row?.memberNo)),
    memberNoValues,
    memberNoConflict: memberNos.conflict || memberNoValues.length > 1,
  };
}

function pushIndex(map, key, record) {
  if (!key) return;
  if (!map.has(key)) map.set(key, []);
  const list = map.get(key);
  if (!list.some(existing => existing === record)) list.push(record);
}

function resultOf(kind, evidence, candidate, reason, candidates) {
  return {
    kind,
    evidence,
    candidate: candidate || null,
    candidates: candidates || (candidate ? [candidate] : []),
    reason: reason || '',
  };
}

function keyOf(record) {
  return record?.memberKey || `row:${record?.row}`;
}

function unionCandidates(...groups) {
  const out = [];
  const seen = new Set();
  for (const record of groups.flat()) {
    if (!record) continue;
    const key = keyOf(record);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(record);
  }
  return out;
}

// C4: collect every valid evidence set first; conflicting or multiple evidence never becomes a confirmed match.
function matchRosterRecord(source, indexes, capability) {
  const mobileCandidates = source.mobileUsable ? (indexes.byMobile.get(source.mobile) || []) : [];
  const nameCandidates = source.nameKey ? (indexes.byReviewName.get(source.nameKey) || []) : [];
  if (source.precisionLostIdCard) {
    // C4: a precision-lost row is still reviewable and its mobile/name candidates stay excluded from reverse extras.
    return resultOf(RESULT_REVIEW, '证件号已丢失精度', null, '表格证件号以数值保存，末位已丢失，不能猜回，请补全后重核。', unionCandidates(mobileCandidates, nameCandidates));
  }
  const compareId = source.idCardUsable && capability.idCard;
  const idCandidates = compareId ? (indexes.byIdCard.get(source.idCard) || []) : [];

  if (capability.empty) {
    // C4: a server-confirmed empty member set still lets a strongly-identified row be "not found".
    if (source.idCardUsable) {
      return resultOf(RESULT_MISSING, '证件号未命中（后台已确认零会员）', null, '');
    }
    if (source.mobileUsable && source.nameKey) {
      return resultOf(RESULT_MISSING, '手机号未命中（后台已确认零会员）', null, '');
    }
    return resultOf(RESULT_REVIEW, '缺少可比对的会员依据', null, '后台已确认没有会员，但本行缺少可独立比对的证件号或“完整手机+姓名”。', unionCandidates(nameCandidates));
  }

  if (idCandidates.length > 1) {
    // C4: keep every valid evidence candidate so a third person is never reported as a confirmed extra member.
    return resultOf(RESULT_REVIEW, '证件号命中多人', null, `后台证件号命中 ${idCandidates.length} 条会员记录。`, unionCandidates(idCandidates, mobileCandidates));
  }
  if (idCandidates.length === 1) {
    const candidate = idCandidates[0];
    if (candidate.idCardConflict) {
      return resultOf(RESULT_REVIEW, '后台证件字段多值冲突', null, '后台该会员的证件字段有多个不同答案，不能确认。', unionCandidates([candidate], mobileCandidates));
    }
    if (mobileCandidates.length > 1) {
      return resultOf(RESULT_REVIEW, '手机号命中多人', null, `后台完整手机号命中 ${mobileCandidates.length} 条会员记录。`, unionCandidates([candidate], mobileCandidates));
    }
    if (mobileCandidates.length === 1 && keyOf(mobileCandidates[0]) !== keyOf(candidate)) {
      return resultOf(RESULT_REVIEW, '证据冲突', null, '证件号指向一位会员，完整手机号指向另一位，未自动合并。', unionCandidates([candidate], mobileCandidates));
    }
    if (candidate.mobileConflict && source.mobileUsable) {
      return resultOf(RESULT_REVIEW, '后台手机字段多值冲突', null, '后台该会员的手机号字段有多个不同答案，不能确认。', unionCandidates([candidate], mobileCandidates));
    }
    if (candidate.nameConflict) {
      return resultOf(RESULT_REVIEW, '后台姓名字段多值冲突', null, '后台该会员的姓名字段有多个不同答案，不能确认。', unionCandidates([candidate], nameCandidates));
    }
    const nameDiffers = Boolean(source.nameKey && candidate.nameKey && source.nameKey !== candidate.nameKey);
    return resultOf(RESULT_MATCHED, '证件号唯一命中', candidate, nameDiffers ? '姓名与后台不一致' : '');
  }

  if (compareId || source.mobileUsable) {
    if (!compareId && !capability.mobile) {
      // C4: without comparable backend mobile data a full phone cannot prove "not found".
      return resultOf(RESULT_REVIEW, '后台缺少可比对的手机号', null, '后台会员表单没有手机号字段或手机答案，完整手机号无法比对，不能认定未找到。', unionCandidates(nameCandidates));
    }
    if (mobileCandidates.length > 1) {
      return resultOf(RESULT_REVIEW, '手机号命中多人', null, `后台完整手机号命中 ${mobileCandidates.length} 条会员记录。`, unionCandidates(mobileCandidates));
    }
    if (mobileCandidates.length === 1) {
      const candidate = mobileCandidates[0];
      if (candidate.mobileConflict) {
        return resultOf(RESULT_REVIEW, '后台手机字段多值冲突', null, '后台该会员的手机号字段有多个不同答案，不能确认。', [candidate]);
      }
      if (!source.nameKey) {
        return resultOf(RESULT_REVIEW, '仅有手机号', null, '名单缺少姓名，无法确认到人。', [candidate]);
      }
      if (candidate.nameUncertain) {
        return resultOf(RESULT_REVIEW, '后台姓名无法确认', null, '后台有多个姓名字段且未指定，无法用姓名确认。', [candidate]);
      }
      if (candidate.nameConflict) {
        return resultOf(RESULT_REVIEW, '后台姓名字段多值冲突', null, '后台该会员的姓名字段有多个不同答案，不能确认。', [candidate]);
      }
      if (candidate.nameKey !== source.nameKey) {
        return resultOf(RESULT_REVIEW, '姓名不一致', null, '手机号命中唯一会员，但姓名与名单不一致。', [candidate]);
      }
      if (candidate.idCardConflict) {
        return resultOf(RESULT_REVIEW, '后台证件字段多值冲突', null, '后台该会员的证件字段有多个不同答案，不能确认。', [candidate]);
      }
      if (compareId && candidate.idCardValues.length) {
        return resultOf(RESULT_REVIEW, '证据冲突', null, '名单证件号未命中，手机号和姓名指向的会员另有有效证件号。', [candidate]);
      }
      return resultOf(RESULT_MATCHED, candidate.idCardValues.length ? '手机号+姓名命中' : '手机号+姓名命中（后台无证件号）', candidate, '');
    }
    const evidence = compareId ? '证件号未命中' : '手机号未命中';
    if (nameCandidates.length) {
      return resultOf(RESULT_REVIEW, evidence + '，存在同名候选', null, `后台有 ${nameCandidates.length} 条姓名候选，不能认定未找到。`, nameCandidates);
    }
    return resultOf(RESULT_MISSING, evidence, null, '');
  }

  if (source.nameKey) {
    return resultOf(RESULT_REVIEW, '仅有姓名', null, nameCandidates.length
      ? `后台有 ${nameCandidates.length} 条同名会员，无法按姓名确认。`
      : '名单只有姓名，无法确认到人。', unionCandidates(nameCandidates));
  }
  return resultOf(RESULT_REVIEW, '信息不足', null, '该行没有可用的姓名、证件号或手机号。');
}

function memberNoStateOf(entry, memberNoStatus) {
  const source = entry.source;
  const candidate = entry.result.candidate;
  if (!memberNoStatus.column) return '未核对（名单无编号列）';
  if (!memberNoStatus.checked) return '未核对（已关闭编号核对）';
  if (entry.result.kind === RESULT_REVIEW) return '待复核，未比对编号';
  if (entry.result.kind === RESULT_MISSING) return '无从比对（未找到会员）';
  if (!source.memberNo) return '该行未填';
  if (candidate?.memberNoConflict) return '待复核（后台编号多值）';
  if (!candidate?.memberNo) return '后台无会员编号';
  return candidate.memberNo === source.memberNo ? '一致' : '不一致';
}

function buildReportRows(results, memberNoStatus) {
  return results.map(entry => {
    const source = entry.source;
    const candidate = entry.result.candidate;
    return {
      '原始行号': source.row,
      '姓名': source.name,
      '证件号': source.idCard ? maskIdCard(source.idCard) : '',
      '手机号': source.mobileUsable ? maskMobile(source.mobile) : (source.mobile ? '[已脱敏或格式无效]' : ''),
      '会员编号': source.memberNo,
      '核对结果': entry.result.kind,
      '匹配依据': entry.result.evidence,
      '后台会员编号': candidate?.memberNoConflict ? '[多值待复核]' : (candidate?.memberNo || ''),
      '编号情况': memberNoStateOf(entry, memberNoStatus),
      '复核原因': entry.result.reason,
    };
  });
}

function compareReportRows(expected, actual) {
  if (expected.length !== actual.length) return false;
  for (let index = 0; index < expected.length; index++) {
    for (const column of REPORT_COLUMNS) {
      if (String(expected[index][column] ?? '') !== String(actual[index][column] ?? '')) return false;
    }
  }
  return true;
}

export function createMemberReconcile({ http, ledger }) {
  async function reconcile(params = {}, chooseAssociation, defaultAssociation, signal) {
    const memberType = Number(params.memberType ?? 1);
    if (![1, 2].includes(memberType)) throw new Error('memberType 只能是 1（个人会员）或 2（单位会员）。');
    if (memberType !== 1) {
      return {
        ok: false,
        complete: false,
        code: 'MEMBER_TYPE_UNSUPPORTED',
        message: '当前只核对个人会员（memberType=1）。单位会员的匹配依据尚未核实，未套用个人证件规则；如需单位会员核对，请先确认匹配口径。',
      };
    }
    const checkDuplicates = params.checkDuplicates !== false;
    const checkMemberNo = params.checkMemberNo !== false;
    const reverseCompare = params.reverseCompare === true;
    const generateReport = params.generateReport !== false;
    const sampleLimit = Math.max(1, Math.min(50, Number(params.sampleLimit) || 20));

    const rosterRead = readRoster(params);
    if (rosterRead.error) return { ok: false, complete: false, ...rosterRead.error };
    const roster = rosterRead.roster;
    if (!roster.rows.length) {
      return {
        ok: false,
        complete: false,
        code: 'TABLE_NO_DATA_ROWS',
        message: `名单「${roster.sheet}」在表头第 ${roster.headerRow} 行之后没有数据行。`,
        table: { file: roster.file, sheet: roster.sheet, headerRow: roster.headerRow, headers: roster.headers },
      };
    }

    const fieldPages = await readFieldPages(params, chooseAssociation, defaultAssociation, signal);
    if (fieldPages.error) return fieldPages.error;
    const fieldMap = params.fieldMap && typeof params.fieldMap === 'object' && !Array.isArray(params.fieldMap) ? params.fieldMap : undefined;
    const fieldInfo = mapFields(fieldPages.data, memberType, fieldMap);
    const knownTargets = ['name', 'idCard', 'mobile', 'memberNo'];
    const explicitTargets = fieldMap
      ? Object.keys(fieldMap).filter(key => fieldMap[key] !== undefined && fieldMap[key] !== null && String(fieldMap[key]).trim() !== '')
      : [];
    const unknownTargets = explicitTargets.filter(key => !knownTargets.includes(key));
    const invalidTargets = explicitTargets.filter(key => knownTargets.includes(key) && (fieldInfo.errors[key] || fieldInfo.ambiguous[key]));
    if (unknownTargets.length || invalidTargets.length) {
      const problems = [
        ...unknownTargets.map(key => `不支持的映射字段「${key}」`),
        ...invalidTargets.map(key => `${key}：${fieldInfo.errors[key] || `不唯一（${fieldInfo.ambiguous[key].join('、')}）`}`),
      ];
      return {
        ok: false,
        complete: false,
        code: 'FIELD_MAPPING_INVALID',
        message: `字段映射无法解析：${problems.join('；')}。已停止核对，请修正 fieldMap 后重试。`,
        fields: {
          ambiguous: fieldInfo.ambiguous,
          errors: fieldInfo.errors,
          details: fieldInfo.details,
          availableFields: fieldInfo.allFields,
        },
        nextStep: '用 fieldMap 指定已存在的字段 ID、字段名或字段编码，例如 {"name":"姓名"}。',
      };
    }
    const criticalTargets = ['idCard', 'mobile'].filter(target => fieldInfo.ambiguous[target]);
    if (criticalTargets.length) {
      return {
        ok: false,
        complete: false,
        code: 'FIELD_MAPPING_AMBIGUOUS',
        message: `无法确定后台字段：${criticalTargets.map(target => `${target}：${fieldInfo.ambiguous[target].join('/')}`).join('；')}。请用 fieldMap 指定字段 ID 后重试。`,
        fields: {
          ambiguous: Object.fromEntries(criticalTargets.map(target => [target, fieldInfo.details[target] || []])),
          availableFields: fieldInfo.allFields,
        },
        nextStep: '例如 params.fieldMap={"idCard":"<字段ID>"}，字段 ID 见 fields.ambiguous。',
      };
    }
    const capability = {
      name: true,
      idCard: Boolean(fieldInfo.mapping.idCard),
      mobile: Boolean(fieldInfo.mapping.mobile),
    };
    if (!capability.idCard && !capability.mobile) {
      const names = fieldInfo.fields.map(field => `${field.name}${field.page ? `(${field.page})` : ''}`);
      return {
        ok: false,
        complete: false,
        code: 'MATCH_BASIS_UNAVAILABLE',
        message: `后台会员表单未找到证件号或手机号字段，无法核对。可用字段：${names.slice(0, 40).join('、') || '无'}`,
        identity: fieldPages.identity,
        fields: fieldInfo.ambiguous,
      };
    }

    const members = await readMembers(params, memberType, fieldPages.identity, chooseAssociation, defaultAssociation, signal);
    if (members.error) return members.error;
    const { result: listResult, dataset, identity } = members;
    if (listResult.complete !== true) {
      return {
        ok: false,
        complete: listResult.complete,
        code: 'MEMBER_LIST_INCOMPLETE',
        message: `会员列表没有取全（pages=${listResult.pagesFetched}，已取 ${listResult.totalFetched}/${listResult.serverTotal ?? '未知'}，原因 ${listResult.stopReason}），本次不产出“查不到”或“全部找到”的结论。请稍后重试或缩小范围。`,
        identity,
        backend: {
          pagesFetched: listResult.pagesFetched,
          serverTotal: listResult.serverTotal,
          totalFetched: listResult.totalFetched,
          complete: listResult.complete,
          stopReason: listResult.stopReason,
          ...(listResult.keyCheck ? { keyCheck: listResult.keyCheck } : {}),
        },
      };
    }

    // C4: an ambiguous name field is not a usable evidence field; rows that need a name must go to review.
    const nameUncertain = Boolean(fieldInfo.ambiguous.name);
    const records = dataset.rows.map(row => memberRecord(row, fieldInfo.mapping, fieldInfo.details.name));
    const indexes = { byIdCard: new Map(), byMobile: new Map(), byReviewName: new Map() };
    for (const record of records) {
      for (const value of record.idCardValues) pushIndex(indexes.byIdCard, value, record);
      for (const value of record.mobileValues) pushIndex(indexes.byMobile, value, record);
      for (const key of record.reviewNameKeys) pushIndex(indexes.byReviewName, key, record);
    }
    // C4: a field that exists but has no usable answers cannot be treated as comparable evidence.
    const hasIdCardData = records.some(record => record.idCardValues.length > 0);
    const hasMobileData = records.some(record => record.mobileValues.length > 0);
    const effectiveCapability = {
      name: true,
      idCard: capability.idCard && hasIdCardData,
      mobile: capability.mobile && hasMobileData,
      empty: records.length === 0,
    };

    const results = roster.rows.map(source => ({ source, result: matchRosterRecord(source, indexes, effectiveCapability) }));
    const matched = results.filter(entry => entry.result.kind === RESULT_MATCHED);
    const missing = results.filter(entry => entry.result.kind === RESULT_MISSING);
    const review = results.filter(entry => entry.result.kind === RESULT_REVIEW);
    const byEvidence = evidence => matched.filter(entry => entry.result.evidence === evidence).length;
    const byIdCard = byEvidence('证件号唯一命中');
    const byMobileAndName = matched.filter(entry => entry.result.evidence.startsWith('手机号+姓名')).length;
    const memberNoColumn = Boolean(roster.columnMap.memberNo);
    const memberNoChecked = checkMemberNo && memberNoColumn;
    const memberNoStatus = { column: memberNoColumn, checked: memberNoChecked };

    const flags = {
      memberNoColumn,
      memberNoChecked,
      memberNoMismatch: 0,
      memberNoConflict: 0,
      memberNoSourceEmpty: 0,
      memberNoBackendEmpty: 0,
      nameDifferences: 0,
      nameUnverified: 0,
    };
    for (const entry of results) {
      if (memberNoChecked && !entry.source.memberNo) flags.memberNoSourceEmpty++;
    }
    if (memberNoChecked) {
      for (const entry of matched) {
        const candidate = entry.result.candidate;
        if (candidate?.memberNoConflict) {
          flags.memberNoConflict++;
          continue;
        }
        const sourceNo = entry.source.memberNo;
        const backendNo = candidate?.memberNo || '';
        if (!backendNo) flags.memberNoBackendEmpty++;
        else if (sourceNo && sourceNo !== backendNo) flags.memberNoMismatch++;
      }
    }
    for (const entry of matched) {
      const candidate = entry.result.candidate;
      if (entry.source.nameKey && candidate?.nameKey && entry.source.nameKey !== candidate.nameKey) flags.nameDifferences++;
    }
    // C4: an independent ID match may proceed, but an unverified name is recorded separately.
    for (const entry of matched) {
      if (entry.source.nameKey && entry.result.candidate?.nameUncertain) flags.nameUnverified++;
    }

    let duplicateRows = 0;
    let duplicateGroups = [];
    let distinctSourceKeys = null;
    if (checkDuplicates) {
      const groups = new Map();
      for (const source of roster.rows) {
        const key = source.idCardUsable
          ? `ID:${source.idCard}`
          : source.mobileUsable && source.nameKey
            ? `M:${source.mobile}|${source.nameKey}`
            : source.memberNo && source.nameKey
              ? `N:${source.memberNo}|${source.nameKey}`
              : `R:${source.row}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(source.row);
      }
      duplicateGroups = [...groups.values()].filter(rows => rows.length > 1);
      duplicateRows = duplicateGroups.reduce((sum, rows) => sum + rows.length - 1, 0);
      distinctSourceKeys = groups.size;
    }
    const confirmedKeys = new Set();
    let confirmedWithoutKey = 0;
    for (const entry of matched) {
      const key = entry.result.candidate?.memberKey;
      if (key) confirmedKeys.add(key);
      else confirmedWithoutKey++;
    }
    const confirmedMembers = confirmedKeys.size + confirmedWithoutKey;

    const reviewCandidateKeys = new Set();
    for (const entry of review) for (const candidate of entry.result.candidates) if (candidate?.memberKey) reviewCandidateKeys.add(candidate.memberKey);
    const matchedMemberIds = new Set(matched.map(entry => entry.result.candidate?.memberKey).filter(Boolean));
    let reverse = null;
    let reverseRows = [];
    if (reverseCompare) {
      const extra = records.filter(record => record.memberKey && !matchedMemberIds.has(record.memberKey) && !reviewCandidateKeys.has(record.memberKey));
      reverseRows = extra.map(record => ({
        '后台会员编号': record.memberNo,
        '会员标识': record.memberKey,
        '姓名': maskName(record.name),
        '手机号': record.mobileValues.length ? maskMobile(record.mobileValues[0]) : '',
      }));
      reverse = {
        extra: extra.length,
        samples: extra.slice(0, sampleLimit).map(record => ({
          memberNo: record.memberNo,
          memberKey: record.memberKey,
          name: maskName(record.name),
          mobile: record.mobileValues.length ? maskMobile(record.mobileValues[0]) : '',
        })),
        nameMasked: true,
        mobileMasked: true,
        sheet: '后台多出会员',
      };
    }

    const precisionRows = results.filter(entry => entry.source.precisionLostIdCard).length;
    const notes = [];
    if (effectiveCapability.empty) {
      notes.push(`后台已确认本次范围内有 0 名会员。名单中 ${missing.length} 行未找到，${review.length} 行因信息不足或精度问题待复核。`);
    } else {
      if (!capability.idCard) {
        notes.push('后台会员表单没有证件号字段。');
      } else if (!hasIdCardData) {
        notes.push('后台会员表单的证件号字段没有可比对答案，证件号匹配未生效。');
      }
      if (!capability.mobile) {
        notes.push('后台会员表单没有手机号字段，无法按手机核对。');
      } else if (!hasMobileData) {
        notes.push('后台会员表单的手机号字段没有可比对答案，无法按手机核对。');
      }
      if (roster.rows.every(source => !source.mobileUsable)) {
        notes.push('名单没有可用的完整手机号，手机号匹配未生效。');
      }
    }
    if (!memberNoColumn) {
      notes.push('名单没有识别到会员编号列（支持别名：会员编码），未核对编号差异；如名单确有编号列，请用 columns.memberNo 指定。');
    } else if (!checkMemberNo) {
      notes.push('已关闭会员编号核对（checkMemberNo=false），摘要与明细都不比对编号差异。');
    }
    if (Object.keys(fieldInfo.ambiguous).length) {
      notes.push(`后台存在重名可选字段，未自动采用：${Object.entries(fieldInfo.ambiguous).map(([target, names]) => `${target}=${names.join('/')}`).join('；')}`);
    }
    if (nameUncertain && !effectiveCapability.empty) {
      notes.push('后台有多个姓名字段且未指定；需要“完整手机+姓名”确认的行进入待复核，独立证件命中的行另记姓名未核实。');
    }
    for (const warning of roster.warnings) notes.push(warning);

    const reportRows = buildReportRows(results, memberNoStatus);
    const extraSheets = reverseCompare
      ? [{ sheetName: '后台多出会员', columns: REVERSE_COLUMNS, records: reverseRows }]
      : [];
    let report = null;
    if (generateReport) {
      const directory = path.dirname(roster.file);
      const baseName = `${path.basename(roster.file, path.extname(roster.file))}-会员核对-${timestamp()}`;
      const explicit = params.outputFile ? path.resolve(String(params.outputFile)) : null;
      const targetIsUnsafe = explicit && (
        !/\.xlsx$/i.test(explicit)
        || isSameFile(explicit, roster.file)
        || fs.existsSync(explicit)
      );
      if (targetIsUnsafe) {
        const reason = !/\.xlsx$/i.test(explicit)
          ? '报告文件名必须以 .xlsx 结尾。'
          : isSameFile(explicit, roster.file)
            ? '报告路径不能与原名单相同，原表不会被覆盖。'
            : '目标报告文件已存在，为避免覆盖已停止写入。';
        report = { delivered: false, verified: false, error: reason };
        notes.push(`核对结果已完成，但明细表未生成：${reason}`);
      } else {
        let written = null;
        let writeError = null;
        for (let attempt = 0; attempt < 20; attempt++) {
          const candidate = explicit || uniqueReportPath(directory, attempt === 0 ? baseName : `${baseName}-${attempt + 1}`);
          try {
            written = writeXlsxTable(candidate, {
              columns: REPORT_COLUMNS,
              records: reportRows,
              sheetName: '会员核对结果',
              numberColumns: ['原始行号'],
              extraSheets,
              exclusive: true,
            });
            break;
          } catch (err) {
            writeError = err;
            if (err?.code !== 'FILE_EXISTS' || explicit) break;
          }
        }
        if (!written) {
          report = { delivered: false, verified: false, error: `报告写出失败：${writeError?.message || '未知原因'}` };
          notes.push(`核对结果已完成，但明细表未生成：${writeError?.message || '未知原因'}`);
        } else {
          let fileVerified = false;
          let rowsVerified = false;
          let reverseVerified = reverseCompare ? false : null;
          let statsVerified = false;
          try {
            const backRead = readWorkbook(written.filePath, { sheet: written.sheetName });
            const backTable = buildRecords(backRead.rows, 1);
            const shapeVerified = backTable.headers.length === REPORT_COLUMNS.length
              && REPORT_COLUMNS.every((column, index) => backTable.headers[index] === column);
            rowsVerified = shapeVerified && compareReportRows(reportRows, backTable.records.map(record => {
              const row = {};
              for (const column of REPORT_COLUMNS) row[column] = record[column] ?? '';
              return row;
            }));
            const backCounts = { [RESULT_MATCHED]: 0, [RESULT_MISSING]: 0, [RESULT_REVIEW]: 0 };
            for (const row of backTable.records) {
              const value = String(row['核对结果'] ?? '');
              if (Object.hasOwn(backCounts, value)) backCounts[value]++;
            }
            statsVerified = backCounts[RESULT_MATCHED] === matched.length
              && backCounts[RESULT_MISSING] === missing.length
              && backCounts[RESULT_REVIEW] === review.length;
            if (reverseCompare) {
              const reverseRead = readWorkbook(written.filePath, { sheet: '后台多出会员' });
              const reverseTable = buildRecords(reverseRead.rows, 1);
              const reverseActual = reverseTable.records.map(record => {
                const row = {};
                for (const column of REVERSE_COLUMNS) row[column] = record[column] ?? '';
                return row;
              });
              reverseVerified = reverseActual.length === reverseRows.length
                && reverseTable.headers.length === REVERSE_COLUMNS.length
                && REVERSE_COLUMNS.every((column, index) => reverseTable.headers[index] === column)
                && reverseRows.every((row, index) => REVERSE_COLUMNS.every(column => String(row[column] ?? '') === String(reverseActual[index][column] ?? '')));
            }
            fileVerified = rowsVerified && statsVerified && (reverseVerified !== false);
          } catch (err) {
            report = { delivered: false, verified: false, path: written.filePath, error: `报告回读失败：${err?.message || err}` };
            notes.push(`核对结果已完成，但明细表回读失败：${err?.message || err}`);
          }
          if (!report) {
            report = {
              delivered: fileVerified,
              verified: fileVerified,
              rowsVerified,
              statsVerified,
              ...(reverseCompare ? { reverseVerified } : {}),
              path: written.filePath,
              rows: reportRows.length,
              sheets: written.sheets.map(sheet => sheet.name),
              masked: ['证件号', '手机号', ...(reverseCompare ? ['反向姓名', '反向手机号'] : [])],
              ...(fileVerified ? {} : { warning: '报告回读与预期不一致，请打开核对。' }),
            };
            if (!fileVerified) notes.push('核对结果已完成，但明细表回读未通过，报告未交付。');
          }
        }
      }
    }

    const result = {
      ok: true,
      complete: true,
      identity,
      scope: { memberType },
      source: {
        file: roster.file,
        sheet: roster.sheet,
        headerRow: roster.headerRow,
        rows: roster.rows.length,
        ...(checkDuplicates ? { distinctSourceKeys, duplicateRows, duplicateGroups: duplicateGroups.slice(0, 10) } : {}),
        confirmedMembers,
        unresolvedRows: review.length,
        ...(precisionRows ? { precisionLostRows: precisionRows } : {}),
      },
      backend: {
        pagesFetched: listResult.pagesFetched,
        serverTotal: listResult.serverTotal,
        uniqueMemberIds: dataset.keyCheck?.distinct ?? new Set(records.map(record => record.memberKey).filter(Boolean)).size,
        complete: listResult.complete,
        stopReason: listResult.stopReason,
        ...(dataset.keyCheck?.alternativeField ? { keyField: dataset.keyCheck.field, keyFieldAlternative: true } : {}),
      },
      matches: {
        byIdCard,
        byMobileAndName,
        missing: missing.length,
        review: review.length,
      },
      flags,
      ...(reverse ? { reverse } : {}),
      report,
      missingRows: missing.slice(0, sampleLimit).map(entry => entry.source.row),
      reviewRows: review.slice(0, sampleLimit).map(entry => ({ row: entry.source.row, reason: entry.result.reason })),
      notes,
    };
    return result;
  }

  // C2, C4: credentials and identity errors must reach the caller untouched so the host can re-login
  // or ask for the target association instead of reporting a data problem.
  const PASSTHROUGH_CODES = new Set([
    'SESSION_EXPIRED', 'SUPER_EXPIRED', 'SESSION_REAUTH_REQUIRED', 'ASSOCIATION_CONFIRMATION_REQUIRED',
    'ASSOCIATION_MISMATCH', 'TARGET_REQUIRED', 'USER_CANCELLED', 'VERSION_REQUIRED', 'CONSOLE_VERSION_FETCH_FAILED', 'SESSION_CHANGED', 'ABORT_ERR',
    'AMBIGUOUS_IDENTITY', 'AMBIGUOUS_ASSOCIATION', 'SESSION_NOT_FOUND', 'AMBIGUOUS_MMS', 'MMS_EXPIRED',
  ]);

  async function readFieldPages(params, chooseAssociation, defaultAssociation, signal) {
    try {
      const { result } = await http.executeReadDataset({
        service: 'admin',
        op: 'user.memberFields',
        chamber: params.chamber,
        shId: params.shId,
        branchId: params.branchId,
        adminId: params.adminId,
        params: { memberType: Number(params.memberType ?? 1) },
      }, chooseAssociation, defaultAssociation, signal);
      return { data: result.data, identity: result.identity };
    } catch (err) {
      if (PASSTHROUGH_CODES.has(err?.code)) throw err;
      return {
        error: {
          ok: false,
          complete: false,
          code: 'MEMBER_FIELDS_UNAVAILABLE',
          message: `无法读取本协会会员字段定义：${err?.message || err}`,
        },
      };
    }
  }

  async function readMembers(params, memberType, identity, chooseAssociation, defaultAssociation, signal) {
    try {
      const response = await http.executeReadDataset({
        service: 'admin',
        op: 'user.memberList',
        shId: identity.shId,
        branchId: identity.branchId,
        adminId: identity.adminId,
        params: { page: 1, size: 200, keyword: '', memberType, searchCondition: [] },
        paginate: { pageParam: 'page', sizeParam: 'size', size: 200, maxPages: 100, listPath: 'list', totalPath: 'count' },
        maxItems: 0,
      }, chooseAssociation, defaultAssociation, signal);
      return { result: response.result, dataset: response.dataset, identity: response.result.identity };
    } catch (err) {
      if (PASSTHROUGH_CODES.has(err?.code)) throw err;
      return {
        error: {
          ok: false,
          complete: false,
          code: 'MEMBER_LIST_UNAVAILABLE',
          message: `无法读取本协会会员列表：${err?.message || err}`,
          identity,
        },
      };
    }
  }

  return { reconcile };
}
