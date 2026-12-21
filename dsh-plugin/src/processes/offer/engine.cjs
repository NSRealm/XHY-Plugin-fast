'use strict';
const assert = require('node:assert/strict');
const { id } = require('../identity.cjs');
const clone = (x) => JSON.parse(JSON.stringify(x));
const fail = (message) => {
  throw Error(message);
};
function normalize(input) {
  const c = clone(input);
  if (!c.target?.shId || !c.target.chamberName) fail('target需要shId和chamberName');
  for (const k of ['shId', 'branchId', 'adminId']) if (c.target[k] != null) c.target[k] = id(c.target[k]);
  c.columns = { name: '姓名', mobile: '手机号码', branch: '任职机构', job: '任职职务', ...(c.columns || {}) };
  if (
    Object.keys(c.columns).some((k) => !['name', 'mobile', 'branch', 'job'].includes(k)) ||
    Object.values(c.columns).some((v) => typeof v !== 'string' || !v.trim()) ||
    new Set(Object.values(c.columns)).size !== 4
  )
    fail('四个核心列映射必须完整且互不重复');
  if (!['none', 'match'].includes(c.membership)) fail('membership必须明确为none或match');
  c.action = c.action || 'import';
  if (!['import', 'link'].includes(c.action)) fail('action必须为import或link');
  if (c.action === 'link' && c.membership !== 'match') fail('关联会籍需要membership=match');
  if (![1, 2, 4].includes(c.branchType)) fail('branchType需要明确为1分会、2专委会或4服务中心');
  if (!Array.isArray(c.rows) || !c.rows.length) fail('名单为空');
  const seen = new Set(),
    personBranches = new Set(),
    names = new Map();
  c.rows = c.rows.map((r, i) => {
    const values = r.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) fail('名单行需要values对象');
    for (const [k, v] of Object.entries(values)) {
      if (v != null && typeof v !== 'string') fail('名单所有值必须为字符串：' + k);
      values[k] = (v ?? '').trim();
    }
    const get = (k) => values[c.columns[k]] || '';
    const row = {
      sheet: r.sheet || '',
      row: r.row ?? i + 1,
      values,
      name: get('name'),
      mobile: get('mobile'),
      branchName: get('branch'),
      jobName: get('job'),
    };
    if (!/^1\d{10}$/.test(row.mobile) || !row.name || !row.branchName || !row.jobName)
      fail('第' + row.row + '行缺少姓名、完整手机号、机构或职务');
    if (names.has(row.mobile) && names.get(row.mobile) !== row.name) fail('同一手机号对应不同姓名');
    names.set(row.mobile, row.name);
    const key = [row.mobile, row.branchName, row.jobName].join('|');
    if (seen.has(key)) fail('名单有重复任职：第' + row.row + '行');
    seen.add(key);
    const personBranch = [row.mobile, row.branchName].join('|');
    if (personBranches.has(personBranch)) fail('同一人在同一机构有多个职务，本入口需先扩展该组合，未发送请求');
    personBranches.add(personBranch);
    return row;
  });
  return c;
}
async function paginate(request, route, params, countKey = 'total', method = 'json') {
  const list = [];
  let total;
  const seen = new Set();
  for (let page = 1; page <= 3000; page++) {
    const response = await request(method, route, { ...params, page, size: 100 });
    const { data } = response;

    if (
      route === '/user/manage/getPersonList' &&
      page === 1 &&
      Number(response.errno) === 0 &&
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.keys(data).length === 0
    )
      return [];
    if (!Array.isArray(data?.list) || !/^\d+$/.test(String(data[countKey]))) fail('列表返回结构无效：' + route);
    const n = Number(data[countKey]);
    if (!Number.isSafeInteger(n)) fail('列表总数不安全');
    if (total !== undefined && n !== total) fail('分页期间总数变化');
    total = n;
    for (const r of data.list) {
      const key = id(
        route === '/user/memberList' ? r.memberId : route === '/user/manage/getPersonList' ? r.userId : r.id,
      );
      if (seen.has(key)) fail('分页有重复ID');
      seen.add(key);
      list.push(r);
    }
    if (list.length === total) return list;
    if (!data.list.length || list.length > total) fail('列表分页不完整');
  }
  fail('列表超过分页上限');
}
async function getPerson(request, userId, shId) {
  const { data } = await request('get', '/user/manage/getUserInfo', { userId });
  if (id(data?.id) !== userId || id(data.shId) !== shId) fail('个人详情归属不符');
  return data;
}
async function lookup(c, request) {
  const results = [],
    cache = new Map();
  for (const row of c.rows) {
    if (!cache.has(row.mobile)) {
      const people = await paginate(request, '/user/manage/getPersonList', { keyword: row.mobile });
      const exact = people.filter((p) => String(p.mobile ?? '') === row.mobile);
      const result = { personCount: exact.length, members: [], issues: [] };
      if (exact.length === 0 && people.length === 0) {
        result.personAction = c.action === 'import' ? 'create' : 'missing';
        result.members = await paginate(
          request,
          '/user/memberList',
          { keyword: row.mobile, memberType: 0, searchCondition: [] },
          'count',
        );
        if (result.members.length) result.issues.push('未找到个人但存在会籍查询结果，需核对');
      } else if (exact.length !== 1)
        result.issues.push('个人列表精确匹配数为' + exact.length + '，无法唯一确认个人或确认不存在');
      else {
        result.personAction = 'reuse';
        const userId = id(exact[0].userId),
          p = await getPerson(request, userId, c.target.shId);
        if (String(p.mobile) !== row.mobile) fail('个人列表与详情手机号不一致');
        result.person = { userId, mobile: String(p.mobile), name: p.username };
        const members = await paginate(
          request,
          '/user/memberList',
          { keyword: row.mobile, memberType: 0, searchCondition: [] },
          'count',
        );
        for (const m of members) {
          if (id(m.userId) !== userId) continue;
          result.members.push({
            memberId: id(m.memberId),
            userId,
            memberType: Number(m.memberType),
            name: m.username || m.memberName,
            branchId: id(m.branchId),
            jobName: m.jobName,
            expireTime: m.expireTime || '',
          });
        }
      }
      cache.set(row.mobile, result);
    }
    const match = clone(cache.get(row.mobile));
    if (match.person && match.person.name !== row.name) match.issues.push('姓名与个人详情不一致');
    const personal = match.members.filter((m) => m.memberType === 1);
    const selectedId = c.memberIds?.[row.mobile];
    let selected;
    if (selectedId != null) {
      const selectedMatches = personal.filter((m) => m.memberId === id(selectedId));
      if (selectedMatches.length !== 1) match.issues.push('指定会籍不属于该手机号的个人会籍');
      else selected = selectedMatches[0];
    } else if (personal.length === 1) selected = personal[0];
    else if (personal.length > 1 && c.membership === 'match') match.issues.push('多个人会籍，请在memberIds中选择');
    results.push({ ...row, ...match, selectedMemberId: c.membership === 'match' ? selected?.memberId : null });
  }
  return results;
}
function schemaFields(pages, shId, formId) {
  if (!Array.isArray(pages) || !pages.length) fail('任职表单为空');
  const fields = [],
    seen = new Set();
  for (const p of pages) {
    if (id(p.shId) !== shId || id(p.formId) !== formId) fail('任职表单归属不符');
    if (![24, 26].includes(p.flag) || p.multiAble || p.pageFieldAnswers?.length !== 1) fail('尚未编码此任职页面结构');
    for (const f of p.pageFieldAnswers[0].fields) {
      if (id(f.shId) !== shId || id(f.formId) !== formId || id(f.pageId) !== id(p.id)) fail('字段归属不符');
      if (seen.has(id(f.id))) fail('重复字段ID');
      seen.add(id(f.id));
      fields.push({ ...f, section: p.flag === 24 ? 'member' : 'user' });
    }
  }
  for (const key of ['member.branchId', 'member.jobId', 'user.username', 'user.mobile'])
    if (fields.filter((f) => f.section + '.' + f.fieldProperty === key).length !== 1) fail('缺少唯一业务字段：' + key);
  return fields;
}
function payloadFor(c, row, fields) {
  const payload = {
    shId: c.target.shId,
    linkId: row.selectedMemberId || -1,
    user: { formAnswers: [], isLunarCalendar: 0 },
    member: { formAnswers: [], memberType: 1 },
  };
  const handled = new Set(),
    used = new Set();
  for (const f of fields) {
    const column =
      Object.entries(c.columns).find(
        ([k]) => ({ name: 'username', mobile: 'mobile', branch: 'branchId', job: 'jobId' }[k] === f.fieldProperty),
      )?.[1] || f.fieldName;
    const value = row.values[column];
    if (value == null || value === '') continue;
    if (used.has(column)) fail('同名字段不唯一：' + column);
    used.add(column);
    handled.add(column);
    const a = {};
    for (const k of ['id', 'refId', 'refForm', 'formId', 'paramType', 'pageId', 'fieldName', 'fieldProperty'])
      if (f[k] !== undefined) a[k] = clone(f[k]);
    a.option = clone(f.option || []);
    let business;
    if (f.fieldProperty === 'branchId' || f.fieldProperty === 'jobId') {
      const job = f.fieldProperty === 'jobId';
      if (!['select', 'selectMore'].includes(f.paramType)) fail('机构/职务字段类型未编码');
      a.answerItems = [
        {
          answer: value,
          bizValue: job ? row.jobId : row.branchId,
          otherOption: '',
          ...(f.paramType === 'selectMore' ? { selectNum: 1 } : {}),
        },
      ];
      business = job ? [row.jobId] : row.branchId;
    } else if (f.paramType === 'subForm') {
      if (!(c.emptySubforms?.[column] || []).includes(value)) fail('子表需明确编码，不能把文字自动当空子表：' + column);
      a.subFieldAnswers = [];
    } else if (['input', 'textarea', 'date', 'inputNum'].includes(f.paramType)) {
      if (f.paramType === 'date' && /^\d+(\.\d+)?$/.test(value))
        fail('Excel日期序号需要按源单元格格式解释为日期：' + column);
      a.answerItems = [{ answer: value }];
      business = value;
    } else if (['radio', 'select', 'selectMore', 'selectMoreTile'].includes(f.paramType)) {
      const multi = ['selectMore', 'selectMoreTile'].includes(f.paramType),
        values = multi ? value.split(c.multiSeparator || '/').map((v) => v.trim()) : [value];
      if (new Set(values).size !== values.length) fail('重复选项：' + column);
      a.answerItems = values.map((v) => {
        const opts = (f.option || []).filter((o) => o.t === v);
        if (opts.length !== 1) fail('选项不唯一或不存在：' + column + '=' + v);
        if (opts[0].i) fail('选项需要补充文本，需扩展编码：' + column);
        return { answer: v, bizValue: opts[0].bizValue || '', otherOption: '', ...(multi ? { selectNum: 1 } : {}) };
      });
      if (f.fieldProperty) {
        if (a.answerItems.some((a) => a.bizValue === '')) fail('业务选项缺少动态编码：' + column);
        if (['gender', 'declarePass', 'companyId', 'registrationType', 'applyJob'].includes(f.fieldProperty))
          business = a.answerItems.map((a) => a.bizValue).join(',');
        else fail('尚未编码此业务选择字段：' + f.fieldProperty);
      }
    } else fail('尚未编码字段：' + column + ' (' + f.paramType + ')');
    if (f.fieldProperty) {
      if (
        [
          '__proto__',
          'constructor',
          'prototype',
          'formAnswers',
          'memberType',
          'isLunarCalendar',
          'userId',
          'id',
        ].includes(f.fieldProperty)
      )
        fail('不允许覆盖保留业务属性');
      if (business !== undefined) payload[f.section][f.fieldProperty] = business;
    }
    payload[f.section].formAnswers.push(a);
  }
  for (const [k, v] of Object.entries(row.values)) if (v && !handled.has(k)) fail('没有对应字段：' + k);
  return payload;
}
async function detail(request, offerId) {
  return (await request('get', '/memberOffer/offerDetail', { offerId })).data;
}
function fieldList(d) {
  return (d.formPages || []).flatMap((p) => (p.pageFieldAnswers || []).flatMap((a) => a.fields || []));
}
function validateDetail(d, row, memberId, payload) {
  if (
    id(d.userId) !== row.person.userId ||
    id(d.branchId) !== row.branchId ||
    String(d.memberId) !== String(memberId || -1)
  )
    fail('任职人员、机构或会籍不一致');
  if (d.offerSource !== (memberId ? '个人会员' : '非会员')) fail('任职来源不一致');
  const fields = fieldList(d);
  for (const [property, value] of [
    ['username', row.name],
    ['mobile', row.mobile],
    ['jobId', row.jobName],
  ]) {
    const matches = fields.filter((f) => f.fieldProperty === property);
    if (matches.length !== 1 || !matches[0].answerItems?.some((a) => a.answer === value))
      fail('任职字段不一致：' + property);
  }
  if (payload)
    for (const a of [...payload.user.formAnswers, ...payload.member.formAnswers]) {
      const found = fields.filter((f) => String(f.id) === String(a.id));
      if (found.length !== 1) fail('回查字段缺失');
      const f = found[0];
      if (a.subFieldAnswers) {
        if ((f.subFieldAnswers || []).length || (f.subFormAnswers || []).length) fail('子表并非空');
      } else {
        const normalize = (items) =>
          (items || [])
            .map((x) => JSON.stringify([String(x.answer ?? ''), String(x.bizValue ?? ''), String(x.otherOption ?? '')]))
            .sort();
        assert.deepEqual(normalize(f.answerItems), normalize(a.answerItems), '答案回查不一致：' + a.fieldName);
      }
    }
  return true;
}
async function prepare(c, request) {
  const rows = await lookup(c, request);
  const issues = rows.flatMap((r) => r.issues.map((message) => ({ row: r.row, message })));
  if (issues.length) return { ready: false, issues, rows };
  const config = (await request('get', '/chamberConfig/formConfig', {})).data;
  if (id(config.id) !== c.target.shId) fail('协会表单配置归属不符');
  const formId = id(config.offerForm);
  const pages = (await request('get', '/form/pageWithAnswer', { formId, recordId: '' })).data,
    fields = schemaFields(pages, c.target.shId, formId);
  const branches = new Map(),
    snapshots = new Map();
  for (const row of rows) {
    try {
      if (!branches.has(row.branchName)) {
        const all = await paginate(
          request,
          '/chamber_branch/listWithOutSettledChamber',
          { branchType: c.branchType, branchName: row.branchName },
          'count',
          'get',
        );
        const matched = all.filter(
          (b) =>
            b.branchName === row.branchName && Number(b.branchType) === c.branchType && id(b.shId) === c.target.shId,
        );
        if (matched.length !== 1) fail('机构名称不存在或不唯一');
        const b = matched[0],
          branchId = id(b.branchId ?? b.id);
        if (c.target.branchId && c.target.branchId !== '0' && c.target.branchId !== branchId)
          fail('会话分会与目标机构不一致');
        const jobs = (await request('get', '/job/listV2', { branchId, type: 2 })).data.list;
        if (!Array.isArray(jobs)) fail('职务列表结构不符');
        branches.set(row.branchName, { branchId, jobs });
        snapshots.set(
          branchId,
          await paginate(request, '/memberOffer/offerList', { branchId, keyword: '', memberType: 0, offerStatus: '' }),
        );
      }
      const b = branches.get(row.branchName);
      row.branchId = b.branchId;
      const jobs = b.jobs.filter((j) => j.jobName === row.jobName && id(j.shId) === c.target.shId);
      if (jobs.length !== 1) fail('职务不存在或不唯一');
      row.jobId = id(jobs[0].jobId ?? jobs[0].id);
      row.payload = c.action === 'import' ? payloadFor(c, row, fields) : null;
      if (!row.person && snapshots.get(row.branchId).some((o) => String(o.mobile ?? '') === row.mobile))
        fail('未找到个人但已有对应手机号任职');
      const existing = row.person
        ? snapshots
            .get(row.branchId)
            .filter((o) => id(o.userId) === row.person.userId && id(o.branchId) === row.branchId)
        : [];
      if (existing.length > 1 || existing.some((o) => o.jobName !== row.jobName))
        fail('人员在机构已有其他或多个任职，需要明确处理');
      if (existing.length) {
        const old = existing[0];
        row.offerId = id(old.id);
        row.originalMemberId = String(old.memberId);
        row.original = old;
        if (c.membership === 'none' && row.originalMemberId !== '-1') fail('既有任职已关联会籍，不自动解除');
        if (row.selectedMemberId && row.originalMemberId !== row.selectedMemberId) {
          if (row.originalMemberId !== '-1') fail('已关联其他会籍，不自动替换');
          row.operation = 'link';
        } else row.operation = 'skip';
        const d = await detail(request, row.offerId);
        validateDetail(
          d,
          row,
          row.originalMemberId === '-1' ? null : row.originalMemberId,
          c.action === 'import' ? row.payload : null,
        );
        row.beforeDetail = d;
      } else if (c.action === 'link') {
        if (row.selectedMemberId) fail('未找到需要关联的既有任职');
        row.operation = 'skip-no-member';
      } else row.operation = 'create';
      if (c.action === 'link' && !row.selectedMemberId) row.operation = 'skip-no-member';
    } catch (e) {
      if (e.remote || e.exitCode) throw e;
      issues.push({ row: row.row, message: e.message });
    }
  }
  const creators = new Map();
  for (const [index, row] of rows.entries())
    if (row.personAction === 'create') {
      if (creators.has(row.mobile)) {
        row.personAction = 'reuse-created';
        row.personSourceRow = creators.get(row.mobile);
      } else creators.set(row.mobile, index);
    }
  return {
    ready: !issues.length,
    issues,
    rows,
    formId,
    pages,
    fields,
    branches: [...branches.values()],
    snapshots: [...snapshots].map(([branchId, list]) => ({ branchId, list })),
  };
}
async function recheck(c, row, request) {
  if (row.personAction === 'create') {
    if ((await paginate(request, '/user/manage/getPersonList', { keyword: row.mobile })).length)
      fail('执行前个人已出现，需重新核对计划');
    if (
      (
        await paginate(
          request,
          '/user/memberList',
          { keyword: row.mobile, memberType: 0, searchCondition: [] },
          'count',
        )
      ).length
    )
      fail('执行前出现会籍，需重新核对计划');
    if (
      (
        await paginate(request, '/memberOffer/offerList', {
          branchId: row.branchId,
          keyword: row.mobile,
          memberType: 0,
          offerStatus: '',
        })
      ).length
    )
      fail('执行前已有任职，重新预览');
    return;
  }
  const p = await getPerson(request, row.person.userId, c.target.shId);
  if (String(p.mobile) !== row.mobile || p.username !== row.name) fail('执行前人员发生变化');
  if (row.selectedMemberId) {
    const matches = (
      await paginate(request, '/user/memberList', { keyword: row.mobile, memberType: 0, searchCondition: [] }, 'count')
    ).filter((m) => id(m.userId) === row.person.userId && Number(m.memberType) === 1);
    if (!matches.some((m) => id(m.memberId) === row.selectedMemberId)) fail('目标会籍不存在或归属改变');
  }
  const current = await paginate(request, '/memberOffer/offerList', {
    branchId: row.branchId,
    keyword: row.mobile,
    memberType: 0,
    offerStatus: '',
  });
  const matches = current.filter((o) => id(o.userId) === row.person.userId && id(o.branchId) === row.branchId);
  if (row.operation === 'create') {
    if (matches.length) fail('执行前已有任职，重新预览');
  } else {
    if (
      matches.length !== 1 ||
      id(matches[0].id) !== row.offerId ||
      matches[0].jobName !== row.jobName ||
      String(matches[0].memberId) !== row.originalMemberId
    )
      fail('既有任职发生变化');
  }
}
async function resolveCreatedPerson(c, row, request) {
  const people = await paginate(request, '/user/manage/getPersonList', { keyword: row.mobile });
  const matches = people.filter((p) => String(p.mobile ?? '') === row.mobile);
  if (matches.length !== 1) fail('新增个人回查非唯一或尚未找到');
  const userId = id(matches[0].userId),
    p = await getPerson(request, userId, c.target.shId);
  if (String(p.mobile) !== row.mobile || p.username !== row.name) fail('新增个人姓名或手机号不符');
  if (row.person && row.person.userId !== userId) fail('新增个人ID发生变化');
  row.person = { userId, mobile: row.mobile, name: row.name };
  const { data } = await request('get', '/user/manage/userFields', { userId });
  const fields = fieldList({ formPages: data });
  for (const [property, value] of [
    ['username', row.name],
    ['mobile', row.mobile],
  ]) {
    const found = fields.filter((f) => f.fieldProperty === property);
    if (
      found.length !== 1 ||
      id(found[0].shId) !== c.target.shId ||
      id(found[0].recordId) !== userId ||
      !found[0].answerItems?.some((a) => a.answer === value)
    )
      fail('新增个人字段答案或归属不符：' + property);
  }
  if (
    (await paginate(request, '/user/memberList', { keyword: row.mobile, memberType: 0, searchCondition: [] }, 'count'))
      .length
  )
    fail('新增个人后出现非预期会籍');
  row.personVerified = true;
  return row.person;
}
async function verifyRow(row, request) {
  const d = await detail(request, row.offerId);
  validateDetail(d, row, row.selectedMemberId, row.operation === 'create' ? row.payload : null);
  if (row.operation === 'link')
    assert.deepEqual(
      fieldList(d).map((f) => ({ id: f.id, answers: f.answerItems, sub: f.subFormAnswers })),
      fieldList(row.beforeDetail).map((f) => ({ id: f.id, answers: f.answerItems, sub: f.subFormAnswers })),
      '关联后原字段发生变化',
    );
  return d;
}
module.exports = {
  normalize,
  paginate,
  lookup,
  schemaFields,
  payloadFor,
  prepare,
  recheck,
  detail,
  validateDetail,
  verifyRow,
  fieldList,
  resolveCreatedPerson,
};
