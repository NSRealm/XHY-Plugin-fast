'use strict';
const assert = require('node:assert/strict'),
  { id } = require('../identity.cjs');
const clone = (x) => JSON.parse(JSON.stringify(x));
function stable(x) {
  if (Array.isArray(x)) return x.map(stable);
  if (x && typeof x === 'object')
    return Object.fromEntries(
      Object.keys(x)
        .sort()
        .map((k) => [k, stable(x[k])]),
    );
  return x;
}
function url(value) {
  assert.equal(typeof value, 'string', '图片地址必须是文本');
  const u = new URL(value);
  assert(
    ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.hash,
    '图片地址必须是无账号密码的HTTP(S) URL',
  );
  return value;
}
function normalize(input) {
  assert(
    ['cert-image', 'cert-photo', 'person-photo'].includes(input.mode),
    '明确选择mode: cert-image / cert-photo / person-photo',
  );
  const target = { ...input.target, shId: id(input.target?.shId), certId: id(input.target?.certId) };
  for (const k of ['branchId', 'adminId']) if (target[k] != null) target[k] = id(target[k]);
  assert(['stop', 'skip'].includes(input.onUnmatched || 'stop'));
  assert(['replace', 'append'].includes(input.imageMode || 'replace'));
  if (input.mode !== 'cert-image') assert((input.imageMode || 'replace') === 'replace', '证件照只支持替换单图');
  assert(Array.isArray(input.rows) && input.rows.length, '没有输入记录');
  const columns = { certNo: '证书编号', imageUrl: '图片地址', ...(input.columns || {}) };
  const rows = input.rows.map((r, i) => {
    const no = r.values ? r.values[columns.certNo] : r.certNo;
    assert(typeof no === 'string' && no.trim(), `第${r.row || i + 1}行证书编号必须是文本`);
    if (r.cellTypes) assert(r.cellTypes[columns.certNo] !== 'number', 'Excel证书编号必须以文本保存，避免丢失前导零');
    const raw = r.values ? r.values[columns.imageUrl] : r.imageUrls || r.imageUrl;
    const images = Array.isArray(raw) ? raw : [raw];
    assert(images.length > 0);
    const imageUrls = images.map((x) => url(typeof x === 'string' ? x.trim() : x));
    assert.equal(new Set(imageUrls).size, imageUrls.length, '同一行图片地址重复');
    if (input.mode !== 'cert-image') assert.equal(imageUrls.length, 1, '证件照每条只能一张');
    return { row: r.row || i + 1, sheet: r.sheet, certNo: no.trim(), imageUrls };
  });
  const skipCertNos = input.skipCertNos || [];
  assert(Array.isArray(skipCertNos) && skipCertNos.every((x) => typeof x === 'string'));
  return {
    mode: input.mode,
    target,
    onUnmatched: input.onUnmatched || 'stop',
    imageMode: input.imageMode || 'replace',
    skipCertNos,
    rows,
  };
}
async function listCerts(c, request) {
  const result = [],
    seen = new Set();
  let total;
  for (let page = 1; page <= 10000; page++) {
    const { data } = await request('json', '/cert/searchMemberCerts', {
      certId: c.target.certId,
      certType: String(c.certType),
      mcIds: '',
      keyword: '',
      page,
      size: 100,
    });
    assert(Array.isArray(data?.list), '列表响应无list');
    const n = Number(data.total);
    assert(Number.isSafeInteger(n) && n >= 0, 'total错误');
    if (total === undefined) total = n;
    assert.equal(total, n, '分页期间total变化');
    for (const row of data.list) {
      const key = id(row.id);
      assert(!seen.has(key), '分页重复ID');
      seen.add(key);
      assert.equal(id(row.shId), c.target.shId);
      assert.equal(id(row.certId), c.target.certId);
      result.push({ ...row, id: key });
    }
    assert(result.length <= total);
    if (result.length === total) return result;
    assert(data.list.length, '分页提前结束');
  }
  throw Error('分页超过10000页');
}
function field(d, prop) {
  const matches = d.formAnswers.filter((f) => f.fieldProperty === prop);
  assert.equal(matches.length, 1, `${prop}字段不唯一或不存在`);
  return matches[0];
}
function items(f) {
  assert(Array.isArray(f.answerItems), '缺少当前answerItems');
  return f.answerItems;
}
function certValues(d, excluded) {
  const attrs = Object.fromEntries(
    Object.entries(d).filter(([k]) => !['formAnswers', 'pages', 'newCanEdit', 'allowAutoGenerate'].includes(k)),
  );
  const fields = d.formAnswers
    .filter((f) => f.fieldProperty !== excluded)
    .map((f) => ({
      id: id(f.id),
      formId: id(f.formId),
      recordId: id(f.recordId),
      fieldProperty: f.fieldProperty,
      paramType: f.paramType,
      answerItems: items(f),
      subFormAnswers: f.subFormAnswers || [],
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return stable({ attrs, fields });
}
function checkCert(c, row, d) {
  assert.equal(id(d.certId), c.target.certId);
  assert(Array.isArray(d.formAnswers) && d.formAnswers.length);
  for (const f of d.formAnswers) {
    assert.equal(id(f.shId), c.target.shId);
    assert.equal(id(f.recordId), row.memberCertId);
  }
  assert.deepEqual(
    items(field(d, 'certNo')).map((a) => a.answer),
    [row.certNo],
    '证书编号变化',
  );
}
function personFields(data) {
  const found = [];
  function walk(v) {
    if (!v || typeof v !== 'object') return;
    if (v.fieldProperty === 'idPhoto') found.push(v);
    for (const child of Object.values(v)) walk(child);
  }
  walk(data);
  return found;
}
function personValues(d, fields, excluded) {
  const values = [];
  function walk(v) {
    if (!v || typeof v !== 'object') return;
    if (v.id != null && Array.isArray(v.answerItems)) {
      if (id(v.id) !== excluded)
        values.push({
          id: id(v.id),
          recordId: id(v.recordId),
          answerItems: v.answerItems,
          subFormAnswers: v.subFormAnswers || [],
        });
      return;
    }
    for (const x of Object.values(v)) walk(x);
  }
  walk(fields);
  const attrs = { ...d };
  delete attrs.updateTime;
  if (excluded) delete attrs.idPhoto;
  return stable({ attrs, fields: values.sort((a, b) => a.id.localeCompare(b.id)) });
}
async function current(c, row, request) {
  const d = (await request('get', '/cert/certDetail', { memberCertId: row.memberCertId })).data;
  checkCert(c, row, d);
  if (c.mode !== 'person-photo') {
    const prop = c.mode === 'cert-image' ? 'certImg' : 'idPhoto',
      f = field(d, prop);
    assert.equal(f.paramType, c.mode === 'cert-image' ? 'multiUpload' : 'imgUpload', '图片字段类型不符');
    return {
      cert: d,
      field: clone(f),
      images: items(f).map((a) => a.answer),
      snapshot: certValues(d),
      others: certValues(d, prop),
    };
  }
  const userId = id(d.userId);
  assert(BigInt(userId) > 0n, '证书没有关联真实个人，不能更新个人资料');
  if (row.userId) assert.equal(userId, row.userId, '证书关联个人变化');
  const person = (await request('get', '/user/manage/getUserInfo', { userId })).data;
  assert.equal(id(person.id), userId);
  assert.equal(id(person.shId), c.target.shId);
  const fields = (await request('get', '/user/manage/userFields', { userId })).data,
    found = personFields(fields);
  assert.equal(found.length, 1, '个人idPhoto字段不唯一');
  const f = found[0];
  assert.equal(f.paramType, 'imgUpload');
  assert.equal(id(f.shId), c.target.shId);
  assert.equal(id(f.recordId), userId);
  id(f.id);
  id(f.answerId);
  assert.deepEqual(
    items(f).map((a) => a.answer),
    person.idPhoto ? [person.idPhoto] : [],
    '个人详情与字段照片不一致',
  );
  return {
    cert: d,
    userId,
    person,
    personFields: fields,
    field: clone(f),
    images: items(f).map((a) => a.answer),
    snapshot: personValues(person, fields),
    others: personValues(person, fields, id(f.id)),
    certSnapshot: certValues(d),
  };
}
function fullCertPayload(c, row, now) {
  const d = now.cert;
  assert.equal(d.multiTemplate, false, '多模板完整更新编码需补证');
  const supported = new Set([
    'input',
    'textarea',
    'date',
    'inputNum',
    'location',
    'region',
    'address',
    'fullInput',
    'imgUpload',
    'multiUpload',
    'fileUpload',
    'multiFileUpload',
    'video',
    'handSign',
    'radio',
    'select',
    'selectMore',
    'selectMoreTile',
    'inputMore',
    'selectWithDataSource',
    'secondaryLinkage',
  ]);
  const answers = d.formAnswers.map((f) => {
    assert(
      supported.has(f.paramType) && !(f.subFormAnswers || []).length,
      `完整更新尚未编码${f.paramType}字段：${f.fieldName}`,
    );
    const a = {};
    for (const k of ['id', 'refId', 'formId', 'refForm', 'paramType', 'pageId', 'fieldName', 'fieldProperty']) {
      assert(f[k] !== undefined, `字段缺少${k}`);
      a[k] = f[k];
    }
    a.answerItems = f.fieldProperty === 'idPhoto' ? row.expectedImages.map((answer) => ({ answer })) : clone(items(f));
    if (f.sourceOption) a.option = clone(f.sourceOption);
    return a;
  });
  assert(d.userId !== undefined && d.companyId !== undefined && d.awardStatus !== undefined, '缺少当前归属或颁发状态');
  const payload = {
    certId: c.target.certId,
    memberCertId: row.memberCertId,
    userId: d.userId,
    companyId: d.companyId,
    noticeReceiver: false,
    awardStatus: d.awardStatus,
    answers,
  };
  for (const k of ['offerId', 'memberId', 'multPageIds']) {
    const v = d[k] ?? row.listBefore[k];
    if (v !== undefined && v !== null && v !== '') payload[k] = clone(v);
  }
  return payload;
}
function writeSpec(c, row, now) {
  if (c.mode === 'cert-image')
    return {
      path: '/cert/updateMemberCertImg',
      params: { memberCertId: row.memberCertId, answer: row.expectedImages.map((answer) => ({ answer })) },
    };
  if (c.mode === 'cert-photo') return { path: '/cert/updateMemberCert', params: fullCertPayload(c, row, now) };
  return {
    path: '/form/updateSingleFieldAns',
    params: {
      fieldId: id(now.field.id),
      recordId: now.userId,
      answerId: id(now.field.answerId),
      answers: row.expectedImages.map((answer) => ({ answer })),
    },
  };
}
async function imageCheck(value, fetcher = fetch) {
  const u = new URL(url(value)),
    headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36',
    };
  if (/(^|\.)(shanghuiyidisk\.com|xiehuiyi\.com)$/.test(u.hostname))
    headers.Referer = 'https://www.shanghuiyi.com/console/';
  const r = await fetcher(value, { headers, redirect: 'error', signal: AbortSignal.timeout(30000) });
  assert(r.ok, `图片HTTP ${r.status}`);
  assert((r.headers.get('content-type') || '').startsWith('image/'), '图片地址返回非image内容');
  const reader = r.body.getReader();
  let bytes = Buffer.alloc(0);
  try {
    while (bytes.length < 16) {
      const v = await reader.read();
      if (v.done) break;
      bytes = Buffer.concat([bytes, Buffer.from(v.value)]);
    }
  } finally {
    await reader.cancel();
  }
  const type =
    bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      ? 'png'
      : bytes.length >= 3 && bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
      ? 'jpeg'
      : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
      ? 'webp'
      : null;
  assert(type, '图片实际格式尚未支持（PNG/JPEG/WebP）');
  return { url: value, type, contentLength: r.headers.get('content-length'), checkedAt: new Date().toISOString() };
}
async function prepare(c, request, check = imageCheck) {
  const template = (await request('get', '/cert/templateDetail', { id: c.target.certId })).data;
  assert.equal(id(template.id), c.target.certId);
  assert.equal(id(template.shId), c.target.shId);
  assert(['1', '2'].includes(String(template.type)));
  if (c.target.certType != null) assert.equal(String(template.type), String(c.target.certType));
  const config = { ...c, certType: String(template.type) },
    list = await listCerts(config, request),
    counts = new Map();
  for (const r of c.rows) counts.set(r.certNo, (counts.get(r.certNo) || 0) + 1);
  const rows = [];
  for (const r of c.rows) {
    const row = { ...r, stage: 'planned' };
    rows.push(row);
    if (c.skipCertNos.includes(row.certNo)) {
      row.stage = 'skipped';
      row.reason = '用户指定保留';
      continue;
    }
    if (counts.get(row.certNo) > 1) {
      row.stage = 'blocked';
      row.reason = '输入证书编号重复';
      continue;
    }
    const matches = list.filter((x) => x.certNo === row.certNo);
    if (matches.length !== 1) {
      row.stage = matches.length === 0 && c.onUnmatched === 'skip' ? 'skipped' : 'blocked';
      row.reason = matches.length ? '系统证书编号重复' : '未精确匹配证书编号';
      continue;
    }
    row.memberCertId = matches[0].id;
    row.listBefore = matches[0];
    try {
      const now = await current(config, row, request);
      row.userId = now.userId;
      if (c.mode === 'person-photo' && row.listBefore.userId != null)
        assert.equal(id(row.listBefore.userId), row.userId, '证书列表与详情关联个人不一致');
      row.before = now;
      row.expectedImages = c.imageMode === 'append' ? [...new Set([...now.images, ...row.imageUrls])] : row.imageUrls;
      writeSpec(config, row, now);
      row.imageChecks = [];
      for (const image of row.imageUrls) row.imageChecks.push(await check(image));
      row.writeKey = c.mode === 'person-photo' ? 'person:' + now.userId : 'cert:' + row.memberCertId;
      row.stage = JSON.stringify(now.images) === JSON.stringify(row.expectedImages) ? 'already_current' : 'planned';
    } catch (e) {
      if (e.remote || e.exitCode) throw e;
      row.stage = 'blocked';
      row.reason = e.message;
    }
  }

  for (const key of new Set(rows.map((r) => r.writeKey).filter(Boolean))) {
    const group = rows.filter((r) => r.writeKey === key);
    if (group.length < 2) continue;
    if (group.some((r) => JSON.stringify(r.expectedImages) !== JSON.stringify(group[0].expectedImages))) {
      for (const r of group) {
        r.stage = 'blocked';
        r.reason = '同一更新对象对应冲突图片';
      }
    } else
      for (const r of group.slice(1)) {
        r.stage = 'shared_target';
        r.primaryRow = group[0].row;
      }
  }
  return { config, template, list, rows, ready: rows.every((r) => r.stage !== 'blocked') };
}
async function verifyRow(c, row, request) {
  const after = await current(c, row, request);
  assert.deepEqual(after.images, row.expectedImages, '写后图片不符');
  assert.deepEqual(after.others, row.before.others, '非目标字段发生变化');
  if (c.mode === 'person-photo')
    assert.deepEqual(after.certSnapshot, row.before.certSnapshot, '修改个人照片后证书记录发生变化');
  return after;
}
module.exports = {
  normalize,
  listCerts,
  field,
  certValues,
  current,
  writeSpec,
  imageCheck,
  prepare,
  verifyRow,
  stable,
};
