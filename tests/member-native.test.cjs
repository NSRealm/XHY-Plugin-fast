'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Ajv2020 = require('ajv/dist/2020').default;

const ROOT = path.resolve(__dirname, '..');
const MEMBER_MOD = path.join(ROOT, 'plugins/member/module');

const SH_ID = '225';
const BRANCH_ID = '0';
const ADMIN_ID = '6730324780572664537';

function loadFw(rel) {
  return import(pathToFileURL(path.join(ROOT, 'framework/dist', rel)).href);
}

function collectFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) collectFiles(full, out);
    else out.push(full);
  }
  return out;
}

function makeFakeResponse(bodyObj, status = 200, headers = {}) {
  const text = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
  const hdrs = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: k => hdrs.get(String(k).toLowerCase()) ?? null },
    async text() { return text; },
    async arrayBuffer() {
      const buf = Buffer.isBuffer(bodyObj) ? bodyObj : Buffer.from(text, 'utf8');
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    },
  };
}

function makeBinaryResponse(buf, status = 200, headers = {}) {
  const hdrs = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: k => hdrs.get(String(k).toLowerCase()) ?? null },
    async text() { return buf.toString('utf8'); },
    async arrayBuffer() { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); },
  };
}

function createMockMemberState() {
  const memberId1 = '90071992547420001';
  const memberId2 = '90071992547420002';
  const applyId = '9223372036854775807';
  const processId = '90071992547419999';
  const nodeId = '17';
  const nextNodeId = '18';

  const members = new Map([
    [memberId1, {
      memberId: memberId1,
      id: memberId1,
      userId: '88001',
      shId: SH_ID,
      branchId: BRANCH_ID,
      memberType: 1,
      memberName: '测试个人会员A',
      username: '测试个人会员A',
      companyName: '测试单位A',
      mobile: '13800000001',
      jobId: '101',
      jobName: '普通会员',
      memberNo: 'M-001',
      expireTime: '2026-12-31 23:59:59',
      payedTo: '2026-12-31',
      adminName: '初始管理员',
      depart: false,
      memberStatus: 1,
      fieldAnswer: '初始职称',
      tags: [{ id: '301', tagName: '初始标签' }],
    }],
    [memberId2, {
      memberId: memberId2,
      id: memberId2,
      userId: '88002',
      shId: SH_ID,
      branchId: BRANCH_ID,
      memberType: 2,
      memberName: '测试单位会员B',
      username: '测试联系人B',
      companyName: '测试单位会员B',
      mobile: '13800000002',
      jobId: '102',
      jobName: '理事单位',
      memberNo: 'M-002',
      expireTime: '2026-12-31 23:59:59',
      payedTo: '2026-12-31',
      adminName: '初始管理员',
      depart: false,
      memberStatus: 1,
      fieldAnswer: '高新技术企业',
      tags: [],
    }],
  ]);
  let nextMemberSeq = 90071992547420010n;
  let nextFollowSeq = 70001n;
  let nextOfferSeq = 80001n;
  let nextPoolFieldSeq = 91001n;
  let nextExpertFieldSeq = 95001n;

  const jobs = [
    { id: '101', shId: SH_ID, branchId: BRANCH_ID, jobName: '普通会员', memberType: 1 },
    { id: '102', shId: SH_ID, branchId: BRANCH_ID, jobName: '理事单位', memberType: 2 },
    { id: '103', shId: SH_ID, branchId: BRANCH_ID, jobName: '分会副会长', memberType: 1 },
  ];

  const feesByMember = new Map([
    [memberId1, [{ id: '4001', memberId: memberId1, payTime: '2026-01-01', amount: 1000 }]],
  ]);

  const followTypes = [
    { id: '501', typeName: '电话回访', typeCode: 'PHONE', formId: '601', isOpen: true },
  ];
  const follows = [
    {
      id: '70000',
      memberId: memberId1,
      typeId: '501',
      typeName: '电话回访',
      formId: '601',
      note: '首次回访',
      adminName: '管理员甲',
      companyName: '测试单位A',
      userName: '测试个人会员A',
      publishTime: '2026-11-27 10:00:00',
      createTime: '2026-11-27 10:00:00',
    },
  ];

  const offers = new Map([
    ['80000', {
      id: '80000',
      offerId: '80000',
      shId: SH_ID,
      branchId: BRANCH_ID,
      branchName: '总会',
      memberId: memberId1,
      memberName: '测试个人会员A',
      companyName: '测试单位A',
      jobId: '101',
      jobName: '普通会员',
      depart: false,
      offerStatus: 1,
      departTime: '',
      departNote: '',
    }],
  ]);

  const tagGroups = [
    { id: '30', groupName: '默认分组', tags: [{ id: '301', tagName: '初始标签' }, { id: '302', tagName: 'VIP标签' }] },
  ];

  const regions = [
    {
      id: '110000',
      regionCode: '110000',
      regionName: '北京市',
      childrens: [
        { id: '110101', regionCode: '110101', regionName: '东城区', childrens: [] },
      ],
    },
  ];

  let appAdvanced = false;

  const formConfig = {
    id: SH_ID,
    shId: SH_ID,
    userPool: '10001',
    memberPool: '10002',
    companyPool: '10003',
    personalMemberForm: '20001',
    companyMemberForm: '20002',
    expertForm: '30001',
  };

  const poolFields = new Map([
    ['10001', [
      { id: '91000', shId: SH_ID, formId: '10001', fieldName: '既有用户池字段', paramType: 'input', required: false, sortOrder: 1 },
      { id: '91001', shId: SH_ID, formId: '10001', fieldName: '工作单位', paramType: 'input', required: true, sortOrder: 2 },
    ]],
    ['10002', [
      { id: '92000', shId: SH_ID, formId: '10002', fieldName: '既有会员池字段', paramType: 'input', required: false, sortOrder: 1 },
    ]],
    ['10003', [
      { id: '93000', shId: SH_ID, formId: '10003', fieldName: '既有单位池字段', paramType: 'input', required: false, sortOrder: 1 },
    ]],
  ]);

  // Expert form state
  const expertFields = [
    { id: '95000', shId: SH_ID, formId: '30001', pageId: '30101', pageName: '专家基本资料', fieldName: '姓名', paramType: 'input', required: true, fieldProperty: 'username', refId: '-1', sortOrder: 1 },
  ];
  let expertTemplateUrl = '';

  const uploadedBlobs = new Map();

  return {
    memberId1, memberId2, applyId, processId, nodeId, nextNodeId,
    members, jobs, feesByMember, followTypes, follows, offers, tagGroups, regions,
    formConfig, poolFields, expertFields, uploadedBlobs,
    get appAdvanced() { return appAdvanced; },
    set appAdvanced(v) { appAdvanced = v; },
    get expertTemplateUrl() { return expertTemplateUrl; },
    set expertTemplateUrl(v) { expertTemplateUrl = v; },
    nextMemberId: () => String(++nextMemberSeq),
    nextFollowId: () => String(++nextFollowSeq),
    nextOfferId: () => String(++nextOfferSeq),
    nextPoolFieldId: () => String(++nextPoolFieldSeq),
    nextExpertFieldId: () => String(++nextExpertFieldSeq),
  };
}

function buildMemberDetailPayload(m, formConfig) {
  const formId = m.memberType === 2 ? formConfig.companyMemberForm : formConfig.personalMemberForm;
  return {
    id: m.memberId,
    memberId: m.memberId,
    userId: m.userId,
    shId: m.shId,
    branchId: m.branchId,
    memberType: m.memberType,
    memberName: m.memberName,
    username: m.username,
    companyName: m.companyName,
    mobile: m.mobile,
    jobId: m.jobId,
    jobName: m.jobName,
    memberNo: m.memberNo,
    expireTime: m.expireTime,
    payedTo: m.payedTo,
    adminName: m.adminName,
    depart: m.depart,
    memberStatus: m.memberStatus,
    indentityList: [{ identity: m.jobName }],
    formPages: [
      {
        id: '5001',
        shId: m.shId,
        formId,
        pageName: '基础信息',
        flag: 24,
        pageFieldAnswers: [
          {
            recordId: '60001',
            fields: [
              {
                id: '7001',
                shId: m.shId,
                formId,
                pageId: '5001',
                fieldName: '单位名称',
                paramType: 'input',
                fieldProperty: 'companyName',
                refId: '-1',
                answerId: '80001',
                answerItems: [{ answer: m.companyName, bizValue: '', otherOption: '' }],
                subFormAnswers: [],
                option: [],
              },
            ],
          },
        ],
      },
    ],
  };
}

function parseReqBody(url, init = {}) {
  const u = new URL(url);
  if (init.method === 'GET') return Object.fromEntries(u.searchParams.entries());
  const ct = String(init.headers?.['Content-Type'] || init.headers?.['content-type'] || '');
  if (ct.includes('application/json')) return JSON.parse(String(init.body || '{}'));
  if (ct.includes('multipart/form-data')) return { __multipart: true, raw: Buffer.isBuffer(init.body) ? init.body.toString('utf8') : String(init.body || '') };
  return Object.fromEntries(new URLSearchParams(String(init.body || '')).entries());
}

function makeAdminFetcher(state) {
  return async (url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname;

    // COS PUT upload
    if (u.hostname.endsWith('.myqcloud.com') && init.method === 'PUT') {
      const key = decodeURIComponent(p.slice(1));
      const buf = Buffer.isBuffer(init.body) ? init.body : Buffer.from(init.body);
      state.uploadedBlobs.set(key, buf);
      const md5 = crypto.createHash('md5').update(buf).digest('hex');
      return makeFakeResponse('', 200, { etag: `"${md5}"` });
    }
    if (u.hostname === 'console.shanghuiyidisk.com' && init.method === 'HEAD') {
      const key = decodeURIComponent(p.slice(1));
      return makeFakeResponse('', state.uploadedBlobs.has(key) ? 200 : 404);
    }
    // COS authV2
    if (p === '/resource/cos/authV2') {
      const sp = new URLSearchParams(String(init.body || ''));
      const typeName = sp.get('typeName') || 'form';
      const fileName = sp.get('fileName') || 'template.docx';
      const key = `shy/${SH_ID}/${typeName}/${fileName}`;
      return makeFakeResponse({
        errno: 0,
        data: { key, credentials: { tmpSecretId: 'tmp-id', tmpSecretKey: 'tmp-key', sessionToken: 'tmp-tok' } },
      });
    }
    if (p === '/resource/cos/saveCosInfo' || p === '/admin/resource/cos/saveCosInfo' || p === '/admin/CosInfo/insertCosInfo') {
      return makeFakeResponse({ errno: 0, data: true });
    }

    const body = parseReqBody(url, init);
    const adminPath = p.startsWith('/admin') ? p.slice('/admin'.length) : p;

    // Member list & detail
    if (adminPath === '/user/memberList') {
      const kw = String(body.keyword || '');
      const mt = body.memberType !== undefined && body.memberType !== '' ? Number(body.memberType) : undefined;
      const list = [...state.members.values()].filter(m => !m.depart && (!mt || m.memberType === mt) && (!kw || m.memberName.includes(kw) || m.companyName.includes(kw) || m.mobile.includes(kw) || m.memberId === kw));
      return makeFakeResponse({ errno: 0, data: { count: list.length, list } });
    }
    if (adminPath === '/user/memberDetail') {
      const m = state.members.get(String(body.memberId));
      if (!m) return makeFakeResponse({ errno: 404, errmsg: 'member not found' });
      return makeFakeResponse({ errno: 0, data: buildMemberDetailPayload(m, state.formConfig) });
    }
    if (adminPath === '/chamberConfig/formConfig') {
      return makeFakeResponse({ errno: 0, data: state.formConfig });
    }
    if (adminPath === '/job/listV2') {
      return makeFakeResponse({ errno: 0, data: { list: state.jobs } });
    }
    if (adminPath === '/form/pageWithAnswer') {
      const formId = String(body.formId || '');
      if (formId === state.formConfig.personalMemberForm) {
        return makeFakeResponse({
          errno: 0,
          data: [
            {
              id: '5101', shId: SH_ID, formId, pageName: '个人基础信息', flag: 26, required: true, multiAble: false,
              pageFieldAnswers: [{
                fields: [
                  { id: '7101', shId: SH_ID, formId, pageId: '5101', fieldName: '姓名', paramType: 'input', fieldProperty: 'username', required: true, option: [] },
                  { id: '7102', shId: SH_ID, formId, pageId: '5101', fieldName: '手机号', paramType: 'input', fieldProperty: 'mobile', required: true, option: [] },
                ],
              }],
            },
            {
              id: '5102', shId: SH_ID, formId, pageName: '会籍信息', flag: 24, required: true, multiAble: false,
              pageFieldAnswers: [{
                fields: [
                  { id: '7103', shId: SH_ID, formId, pageId: '5102', fieldName: '会员等级', paramType: 'selectMore', fieldProperty: 'jobId', required: true, option: [] },
                  { id: '7104', shId: SH_ID, formId, pageId: '5102', fieldName: '所属分会', paramType: 'select', fieldProperty: 'branchId', required: true, option: [] },
                ],
              }],
            },
          ],
        });
      }
      if (formId === state.formConfig.expertForm) {
        return makeFakeResponse({
          errno: 0,
          data: [{
            id: '30101',
            pageId: '30101',
            pageName: '专家基本资料',
            fields: state.expertFields,
          }],
        });
      }
      if (state.poolFields.has(formId)) {
        return makeFakeResponse({ errno: 0, data: [{ pageId: '0', fields: state.poolFields.get(formId) }] });
      }
      return makeFakeResponse({ errno: 0, data: [] });
    }
    if (adminPath === '/user/createMember') {
      const newId = state.nextMemberId();
      const uname = body.user?.username || '新建个人会员';
      const mob = body.user?.mobile || '13900000099';
      const rec = {
        memberId: newId,
        id: newId,
        userId: '88099',
        shId: SH_ID,
        branchId: String(body.member?.branchId ?? BRANCH_ID),
        memberType: Number(body.member?.memberType || 1),
        memberName: uname,
        username: uname,
        companyName: body.company?.companyName || '',
        mobile: mob,
        jobId: String(Array.isArray(body.member?.jobId) ? body.member.jobId[0] : (body.member?.jobId || '101')),
        jobName: '普通会员',
        memberNo: 'M-NEW',
        expireTime: '2027-12-31',
        payedTo: '2027-12-31',
        adminName: '初始管理员',
        depart: false,
        memberStatus: 1,
        fieldAnswer: '',
        tags: [],
      };
      state.members.set(newId, rec);
      return makeFakeResponse({ errno: 0, data: newId });
    }
    if (adminPath === '/user/depart') {
      const m = state.members.get(String(body.memberId));
      if (m) m.depart = true;
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/user/getUserListForExport') {
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/import_exl/import_preview') {
      return makeFakeResponse({
        errno: 0,
        data: {
          allRowCount: 1,
          saveFilePath: '/tmp/uploaded-members.xlsx',
          nullRowsList: [],
          columnNameList: [],
          rowIsIncorrectList: [],
          otherJobNameList: [],
          mergedRows: [],
          noJobRows: [],
        },
      });
    }
    if (adminPath === '/import_exl/import') {
      const id = state.nextMemberId();
      state.members.set(id, {
        memberId: id, id, userId: '88111', shId: SH_ID, branchId: BRANCH_ID, memberType: 2,
        memberName: '导入测试单位', username: '导入联系人', companyName: '导入测试单位', mobile: '13811112222',
        jobId: '102', jobName: '理事单位', memberNo: 'M-IMP', expireTime: '2027-12-31 23:59:59',
        payedTo: '2027-12-31', adminName: '初始管理员', depart: false, memberStatus: 1, fieldAnswer: '', tags: [],
      });
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/memberShip/getRecordByMemberId') {
      const list = state.feesByMember.get(String(body.memberId)) || [];
      return makeFakeResponse({ errno: 0, data: { total: list.length, list } });
    }
    if (adminPath === '/memberShip/importRecordList') {
      const list = state.feesByMember.get(state.memberId1) || [];
      list.push({ id: '4002', memberId: state.memberId1, payTime: '2026-11-27', amount: 2000 });
      state.feesByMember.set(state.memberId1, list);
      return makeFakeResponse({ errno: 0, data: { totalError: 0, successCount: 1 } });
    }
    if (adminPath === '/user/memberFields') {
      return makeFakeResponse({
        errno: 0,
        data: [{ pageName: '基础信息', flag: 'member', fields: [{ id: '7001', fieldName: '职称', paramType: 'input' }] }],
      });
    }
    if (adminPath === '/user/updateBizFieldAnswer') {
      const target = [...state.members.values()].find(m => m.memberId === state.memberId1);
      if (target && Array.isArray(body.answers) && body.answers[0]) {
        target.companyName = String(body.answers[0].answer ?? '');
      }
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/region/regionList') {
      return makeFakeResponse({ errno: 0, data: state.regions });
    }
    if (adminPath === '/tag/groupList') {
      return makeFakeResponse({ errno: 0, data: { list: state.tagGroups } });
    }
    if (adminPath === '/tag/batchGetSubjectTags') {
      const sid = String(body.subjectIds || '');
      const m = state.members.get(sid);
      return makeFakeResponse({ errno: 0, data: m ? m.tags.map(t => Number(t.id)) : [] });
    }
    if (adminPath === '/tag/batchAddSubjectTags') {
      for (const sid of body.subjectIds || []) {
        const m = state.members.get(String(sid));
        if (m && !m.tags.some(t => String(t.id) === String(body.tagId))) {
          m.tags.push({ id: String(body.tagId), tagName: 'VIP标签' });
        }
      }
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/tag/batchDeleteSubjectTags') {
      for (const sid of body.subjectIds || []) {
        const m = state.members.get(String(sid));
        if (m) m.tags = m.tags.filter(t => String(t.id) !== String(body.tagId));
      }
      return makeFakeResponse({ errno: 0, data: true });
    }

    // Batch operations
    if (adminPath === '/user/allocateAdmin') {
      const ids = String(body.memberIds || '').split(',').filter(Boolean);
      for (const id of ids) {
        const m = state.members.get(id);
        if (m) m.adminName = '新管理员乙';
      }
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/user/batchDepart') {
      const items = Array.isArray(body) ? body : [];
      for (const item of items) {
        const m = state.members.get(String(item.memberId));
        if (m) m.depart = true;
      }
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/user/updateExpireTime') {
      const ids = Array.isArray(body.memberIds) ? body.memberIds.map(String) : String(body.memberIds || '').split(',').filter(Boolean);
      for (const id of ids) {
        const m = state.members.get(id);
        if (m) m.expireTime = String(body.expireTime);
      }
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/memberNo/batchGenMemberNo') {
      const ids = Array.isArray(body.memberIds) ? body.memberIds.map(String) : String(body.memberIds || '').split(',').filter(Boolean);
      for (const id of ids) {
        const m = state.members.get(id);
        if (m) m.memberNo = 'M-GEN-' + id.slice(-3);
      }
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/user/batchUpdatePayedTo') {
      const ids = Array.isArray(body.memberIds) ? body.memberIds.map(String) : String(body.memberIds || '').split(',').filter(Boolean);
      for (const id of ids) {
        const m = state.members.get(id);
        if (m) m.payedTo = String(body.payedTo);
      }
      return makeFakeResponse({ errno: 0, data: true });
    }

    // Follows
    if (adminPath === '/memberFollow/type/list') {
      return makeFakeResponse({ errno: 0, data: { total: state.followTypes.length, list: state.followTypes } });
    }
    if (adminPath === '/memberFollow/list') {
      return makeFakeResponse({ errno: 0, data: { count: state.follows.length, total: state.follows.length, list: state.follows } });
    }
    if (adminPath === '/memberFollow/createByMember') {
      const id = state.nextFollowId();
      const rec = {
        id,
        memberId: String(Array.isArray(body.memberIds) ? body.memberIds[0] : body.memberId),
        typeId: String(body.typeId),
        typeName: '电话回访',
        formId: String(body.formId),
        note: '新建跟进',
        adminName: String(body.adminName || ''),
        companyName: '测试单位A',
        userName: '测试个人会员A',
        publishTime: String(body.publishTime),
        createTime: String(body.publishTime),
      };
      state.follows.unshift(rec);
      return makeFakeResponse({ errno: 0, data: id });
    }
    if (adminPath === '/memberFollow/update') {
      const rec = state.follows.find(f => f.id === String(body.id));
      if (rec) {
        rec.publishTime = String(body.publishTime);
        rec.adminName = String(body.adminName);
        rec.typeId = String(body.typeId);
      }
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/memberFollow/delete') {
      const idx = state.follows.findIndex(f => f.id === String(body.id));
      if (idx >= 0) state.follows.splice(idx, 1);
      return makeFakeResponse({ errno: 0, data: true });
    }

    // Offers
    if (adminPath === '/memberOffer/offerList') {
      const kw = String(body.keyword || '');
      const list = [...state.offers.values()].filter(o => !kw || o.memberName.includes(kw) || o.companyName.includes(kw) || o.id === kw);
      return makeFakeResponse({ errno: 0, data: { count: list.length, total: list.length, list } });
    }
    if (adminPath === '/memberOffer/offerDetail') {
      const o = state.offers.get(String(body.offerId));
      if (!o) return makeFakeResponse({ errno: 404, errmsg: 'offer not found' });
      return makeFakeResponse({ errno: 0, data: o });
    }
    if (adminPath === '/memberOffer/quickAddOffer') {
      const id = state.nextOfferId();
      const m = state.members.get(String(body.memberId));
      const job = state.jobs.find(j => j.id === String(body.jobId));
      const rec = {
        id, offerId: id, shId: SH_ID, branchId: BRANCH_ID, branchName: '总会',
        memberId: String(body.memberId),
        memberName: m?.memberName || '测试个人会员A',
        companyName: m?.companyName || '测试单位A',
        jobId: String(body.jobId),
        jobName: job?.jobName || '普通会员',
        depart: false, offerStatus: 1, departTime: '', departNote: '',
      };
      state.offers.set(id, rec);
      return makeFakeResponse({ errno: 0, data: id });
    }
    if (adminPath === '/memberOffer/offerDepart') {
      const o = state.offers.get(String(body.offerId));
      if (o) { o.depart = true; o.offerStatus = 0; o.departTime = String(body.departTime || ''); o.departNote = String(body.note || ''); }
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/memberOffer/batchOfferDepart') {
      const ids = Array.isArray(body.offerIds) ? body.offerIds.map(String) : String(body.offerIds || '').split(',').filter(Boolean);
      for (const id of ids) {
        const o = state.offers.get(id);
        if (o) { o.depart = true; o.offerStatus = 0; o.departTime = String(body.departTime || ''); o.departNote = String(body.note || ''); }
      }
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/memberOffer/deleteOffer') {
      state.offers.delete(String(body.offerId));
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/user/batchTransferMember') {
      const ids = Array.isArray(body.offerIds) ? body.offerIds.map(String) : String(body.offerIds || '').split(',').filter(Boolean);
      for (const id of ids) {
        const o = state.offers.get(id);
        if (o) {
          o.branchId = String(body.branchId ?? '7');
          const jid = String(body.jobIds || '103').split(',')[0];
          o.jobId = jid;
          o.jobName = state.jobs.find(j => j.id === jid)?.jobName || '分会副会长';
        }
      }
      return makeFakeResponse({ errno: 0, data: true });
    }

    // Applications
    if (adminPath === '/apply_user/list') {
      return makeFakeResponse({
        errno: 0,
        data: { count: 1, notAuditCount: 1, list: [{ id: state.applyId, shId: Number(SH_ID), auditStatus: 0 }] },
      });
    }
    if (adminPath === '/user_apply_config/getAnswerDetail') {
      return makeFakeResponse({
        errno: 0,
        data: {
          userApply: { id: state.applyId, shId: Number(SH_ID), branchId: Number(BRANCH_ID), auditStatus: 0, applyStatus: 10, memberId: 0 },
          processUserBo: {
            processId: state.processId,
            nodeId: state.appAdvanced ? state.nextNodeId : state.nodeId,
            nodeType: 'operation',
            nodeName: '秘书处审核',
            passNode: { id: state.nextNodeId, type: 'operation', sendMessage: false },
          },
          pageList: [],
          ansMap: { field: '测试回答' },
        },
      });
    }
    if (adminPath === '/process/audit') {
      state.appAdvanced = true;
      return makeFakeResponse({ errno: 0, data: null });
    }

    // Expert form
    if (adminPath === '/expertApply/getExpertApplyFields') {
      return makeFakeResponse({
        errno: 0,
        data: [{ id: '30101', pageName: '专家基本资料', flag: 'expert', fixed: false, pageFieldAnswers: [{ fields: state.expertFields }] }],
      });
    }
    if (adminPath === '/expertApply/getApplyDocTemplate') {
      return makeFakeResponse({ errno: 0, data: state.expertTemplateUrl });
    }
    if (adminPath === '/form/chosenAbleApplyFields') {
      return makeFakeResponse({ errno: 0, data: [] });
    }
    if (adminPath === '/form/addApplyField' || adminPath === '/form/save') {
      const id = body.id ? String(body.id) : state.nextExpertFieldId();
      const idx = state.expertFields.findIndex(f => String(f.id) === id);
      const saved = { ...body, id, shId: SH_ID, formId: String(body.formId || state.formConfig.expertForm), pageId: String(body.pageId || '30101') };
      if (idx >= 0) state.expertFields[idx] = saved;
      else state.expertFields.push(saved);
      return makeFakeResponse({ errno: 0, data: saved });
    }
    if (adminPath === '/expertApply/saveApplyDocTemplate') {
      state.expertTemplateUrl = String(body.docTemplate || '');
      return makeFakeResponse({ errno: 0, data: true });
    }

    return makeFakeResponse({ errno: 404, errmsg: 'unhandled mock admin path: ' + p }, 404);
  };
}

function makeSuperFetcher(state) {
  return async (url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname;
    const body = parseReqBody(url, init);
    const adminPath = p.startsWith('/admin') ? p.slice('/admin'.length) : p;

    if (adminPath === '/chamberConfig/formConfig') {
      return makeFakeResponse({ errno: 0, data: state.formConfig });
    }
    if (adminPath === '/form/pageWithAnswer') {
      const formId = String(body.formId || '');
      const list = state.poolFields.get(formId) || [];
      return makeFakeResponse({ errno: 0, data: [{ pageId: '0', fields: list }] });
    }
    if (adminPath === '/form/save') {
      const formId = String(body.formId || '');
      const list = state.poolFields.get(formId);
      if (!list) return makeFakeResponse({ errno: 404, errmsg: 'pool not found' });
      const id = state.nextPoolFieldId();
      list.push({
        id, shId: SH_ID, formId,
        fieldName: body.fieldName,
        paramType: body.paramType || 'input',
        required: Boolean(body.required),
        sortOrder: Number(body.sortOrder || list.length + 1),
      });
      return makeFakeResponse({ errno: 0, data: { id } });
    }
    if (adminPath === '/form/delete') {
      const fieldId = String(body.id || '');
      for (const [, list] of state.poolFields.entries()) {
        const idx = list.findIndex(f => String(f.id) === fieldId);
        if (idx >= 0) {
          list.splice(idx, 1);
          return makeFakeResponse({ errno: 0, data: true });
        }
      }
      return makeFakeResponse({ errno: 404, errmsg: 'field not found' });
    }
    return makeFakeResponse({ errno: 404, errmsg: 'unhandled mock super path: ' + p }, 404);
  };
}

test('member@2.0.0 static audit: pure native isolated, zero legacy/child_process/external deps, all 40 exports', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(MEMBER_MOD, 'module.json'), 'utf8'));
  assert.equal(manifest.id, 'member');
  assert.equal(manifest.version, '2.0.0');
  assert.equal(manifest.operations.length, 40);

  const reqIfaces = new Set(manifest.requires.map(r => r.interface));
  for (const iface of [
    'xhy.identity/v1',
    'xhy.admin.read/v1',
    'xhy.admin.write/v1',
    'xhy.admin.upload/v1',
    'xhy.super.read/v1',
    'xhy.super.write/v1',
  ]) {
    assert.ok(reqIfaces.has(iface), 'missing required interface: ' + iface);
    const entry = manifest.requires.find(r => r.interface === iface);
    assert.equal(entry.optional, true, 'mixed-identity interface must be optional: ' + iface);
  }

  let readCount = 0;
  let writeCount = 0;
  let superCount = 0;
  const worker = await import(pathToFileURL(path.join(MEMBER_MOD, 'worker.mjs')).href);

  for (const op of manifest.operations) {
    assert.equal(op.executor, 'isolated', 'op must use native isolated executor: ' + op.id);
    assert.equal(typeof worker[op.id], 'function', 'worker missing export: ' + op.id);
    if (op.effect === 'externalRead') readCount++;
    else if (op.effect === 'externalWrite') writeCount++;
    if (op.identityType === 'super') superCount++;

    const outSchema = JSON.parse(fs.readFileSync(path.join(MEMBER_MOD, op.outputSchema), 'utf8'));
    assert.equal(outSchema.properties.executionBoundary.const, 'isolated', op.id + ' executionBoundary must be isolated');
    if (op.effect === 'externalWrite') {
      assert.equal(outSchema.properties.writeTracking?.const, 'framework-broker', op.id + ' writeTracking must be framework-broker');
      assert.ok(outSchema.required.includes('writeTracking'), op.id + ' must require writeTracking');
    } else {
      assert.equal(outSchema.properties.writeTracking, undefined, op.id + ' read op must not declare writeTracking');
    }
  }
  assert.equal(readCount, 16);
  assert.equal(writeCount, 24);
  assert.equal(superCount, 3);

  const cfgSchema = JSON.parse(fs.readFileSync(path.join(MEMBER_MOD, 'schemas/config.json'), 'utf8'));
  assert.equal(cfgSchema.properties.legacy, undefined);

  const files = collectFiles(MEMBER_MOD).filter(f => /\.(m?js|cjs|json)$/.test(f));
  const forbidden = [
    /node:child_process/,
    /child_process/,
    /legacy-isolated/,
    /legacy-write-isolated/,
    /legacy-executor/,
    /legacyRunDir/,
    /cos-nodejs-sdk-v5/,
    /expert_docx\.py/,
    /member-list-cli\.cjs/,
    /field-api\.cjs/,
    /expert-form-cli\.cjs/,
  ];
  for (const f of files) {
    const content = fs.readFileSync(f, 'utf8');
    for (const pat of forbidden) {
      assert.ok(!pat.test(content), `forbidden pattern ${pat} found in ${path.relative(ROOT, f)}`);
    }
  }
});

test('member@2.0.0 installs into ModuleStore and enforces 40-op mixed/single/readonly least-privilege matrix', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-member-native-perm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const { ModuleStore } = await loadFw('packages/registry/store.js');
  const { inspect } = await loadFw('packages/registry/index.js');
  const { compileProfile, assertOperationAllowed } = await loadFw('packages/composition/profile.js');
  const { executionServices, checkIdentity, checkProvider } = await loadFw('packages/services/contracts.js');
  const { frameworkDigest } = await loadFw('packages/runtime/framework.js');

  const storeDir = path.join(dir, 'store');
  const store = new ModuleStore(storeDir);
  store.initialize();
  const installed = store.install(MEMBER_MOD);
  assert.equal(installed.id, 'member');
  assert.equal(installed.version, '2.0.0');

  const resolvedPkg = store.resolve({ id: 'member', version: '2.0.0', recordDigest: installed.recordDigest });
  const modInfo = inspect(path.join(storeDir, 'packages', resolvedPkg.recordDigest, 'package'));
  const manifest = modInfo.manifest;
  const fwDigest = frameworkDigest();
  const adminProvider = checkProvider({
    id: 'xhy-admin-test', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com',
    sessionDir: dir, protectScript: path.join(ROOT, 'protect.ps1'), frameworkDigest: fwDigest,
  });
  const superProvider = checkProvider({
    id: 'xhy-super-test', kind: 'xhy-super', origin: 'https://www.shanghuiyi.com',
    credentialFile: path.join(dir, 'super.dpapi'), protectScript: path.join(ROOT, 'protect.ps1'),
    chamberSessionDir: dir, frameworkDigest: fwDigest,
  });

  const makePlatforms = providers => compileProfile({
    schemaVersion: 1, id: 'p', platformProviders: providers,
    modules: [{ id: 'member', version: '2.0.0', allowEffects: ['externalRead', 'externalWrite'], config: { schemaVersion: 1 } }],
    bindings: {},
  }, [modInfo]).platformServices;

  const bothPlatforms = makePlatforms([adminProvider, superProvider]);
  const adminOnlyPlatforms = makePlatforms([adminProvider]);
  const superOnlyPlatforms = makePlatforms([superProvider]);
  const readonlyProfile = compileProfile({
    schemaVersion: 1, id: 'member-readonly',
    platformProviders: [adminProvider, superProvider],
    modules: [{ id: 'member', version: '2.0.0', allowEffects: ['externalRead'], config: { schemaVersion: 1 } }],
    bindings: {},
  }, [modInfo]);

  const assocIdentity = checkIdentity({ kind: 'association', shId: SH_ID, branchId: BRANCH_ID, adminId: ADMIN_ID });
  const superIdentity = checkIdentity({ kind: 'super', shId: SH_ID, scope: 'field-pool' });

  for (const op of manifest.operations) {
    if (op.effect === 'externalWrite') {
      assert.throws(() => assertOperationAllowed(readonlyProfile.modules[0].operationPolicy, op), { code: 'identityDenied' });
    } else {
      assertOperationAllowed(readonlyProfile.modules[0].operationPolicy, op);
    }
    if (op.identityType === 'association') {
      const granted = executionServices(manifest, op, bothPlatforms, assocIdentity).map(s => s.interface);
      assert.ok(granted.includes('xhy.identity/v1'), op.id);
      assert.ok(granted.includes('xhy.admin.read/v1'), op.id);
      assert.equal(granted.some(x => x.startsWith('xhy.super.')), false, `assoc op ${op.id} must never receive super grants`);
      assert.equal(granted.includes('xhy.admin.write/v1'), op.effect === 'externalWrite', op.id);
      assert.equal(granted.includes('xhy.admin.upload/v1'), op.effect === 'externalWrite', op.id);
      assert.ok(executionServices(manifest, op, adminOnlyPlatforms, assocIdentity).length >= 2);
      assert.throws(() => executionServices(manifest, op, superOnlyPlatforms, assocIdentity), /xhy-admin/);
    } else {
      assert.equal(op.identityType, 'super');
      const granted = executionServices(manifest, op, bothPlatforms, superIdentity).map(s => s.interface);
      assert.ok(granted.includes('xhy.super.read/v1'), op.id);
      assert.equal(granted.some(x => x.startsWith('xhy.admin.') || x === 'xhy.identity/v1'), false, `super op ${op.id} must never receive admin grants`);
      assert.equal(granted.includes('xhy.super.write/v1'), op.effect === 'externalWrite', op.id);
      assert.ok(executionServices(manifest, op, superOnlyPlatforms, superIdentity).length >= 1);
      assert.throws(() => executionServices(manifest, op, adminOnlyPlatforms, superIdentity), /xhy-super/);
    }
  }
});

test('member@2.0.0 full 40/40 E2E via ServiceBroker + Ajv validation + pure-JS DOCX template patch + identity isolation', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-member-native-e2e-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const { ModuleStore } = await loadFw('packages/registry/store.js');
  const { inspect } = await loadFw('packages/registry/index.js');
  const { compileProfile } = await loadFw('packages/composition/profile.js');
  const { executionServices, checkIdentity, checkProvider } = await loadFw('packages/services/contracts.js');
  const { ServiceBroker } = await loadFw('packages/services/broker.js');
  const { registerAdminTransport, resetAdminTransport } = await loadFw('packages/services/xhy-admin.js');
  const { registerSuperTransport, resetSuperTransport } = await loadFw('packages/services/xhy-super.js');
  const { frameworkDigest } = await loadFw('packages/runtime/framework.js');
  const { unresolvedEffects } = await loadFw('packages/persistence/effects.js');
  const { writeZipEntries, readZipEntries } = await import(pathToFileURL(path.join(MEMBER_MOD, 'lib/expert-docx.mjs')).href);

  const state = createMockMemberState();

  // Create tiny valid .docx template & fake .xlsx import files
  const docXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>工作单位</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc></w:tr>' +
    '<w:tr><w:tc><w:p><w:r><w:t>个人简介</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t></w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
    '</w:body></w:document>';
  const docxPath = path.join(dir, 'expert-source.docx');
  fs.writeFileSync(docxPath, writeZipEntries([{ name: 'word/document.xml', data: Buffer.from(docXml, 'utf8') }]));

  const xlsxPath = path.join(dir, 'sample-import.xlsx');
  fs.writeFileSync(xlsxPath, Buffer.from('PK\x03\x04fake-xlsx-content'));

  const sessionRecord = {
    schema: 1, shId: SH_ID, branchId: BRANCH_ID, adminId: ADMIN_ID,
    token: 'mock-admin-token', zToken: 'mock-admin-ztoken', version: 'v2026.11',
    chamberName: '协会易内部测试', expired: false,
  };
  const superSession = {
    schema: 1, token: 'mock-super-token', zToken: 'mock-super-ztoken',
  };

  registerAdminTransport({
    loadSession: () => sessionRecord,
    fetcher: makeAdminFetcher(state),
  });
  registerSuperTransport({
    loadSession: () => superSession,
    fetcher: makeSuperFetcher(state),
  });
  const origCwd = process.cwd();
  t.after(() => {
    process.chdir(origCwd);
    resetAdminTransport();
    resetSuperTransport();
  });

  const storeDir = path.join(dir, 'store');
  const store = new ModuleStore(storeDir);
  store.initialize();
  const installed = store.install(MEMBER_MOD);
  const resolvedPkg = store.resolve({ id: 'member', version: '2.0.0', recordDigest: installed.recordDigest });
  const pkgDir = path.join(storeDir, 'packages', resolvedPkg.recordDigest, 'package');
  const modInfo = inspect(pkgDir);
  const manifest = modInfo.manifest;
  const fwDigest = frameworkDigest();
  const compiled = compileProfile({
    schemaVersion: 1, id: 'member-e2e',
    platformProviders: [
      checkProvider({ id: 'xhy-admin-e2e', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com', sessionDir: path.join(dir, 'sessions'), protectScript: path.join(ROOT, 'protect.ps1'), frameworkDigest: fwDigest }),
      checkProvider({ id: 'xhy-super-e2e', kind: 'xhy-super', origin: 'https://www.shanghuiyi.com', credentialFile: path.join(dir, 'sessions', 'super.dpapi'), protectScript: path.join(ROOT, 'protect.ps1'), chamberSessionDir: path.join(dir, 'sessions'), frameworkDigest: fwDigest }),
    ],
    modules: [{ id: 'member', version: '2.0.0', allowEffects: ['externalRead', 'externalWrite'], config: { schemaVersion: 1 } }],
    bindings: {},
  }, [modInfo]);

  const ajv = new Ajv2020({ strict: false, allErrors: true });
  const worker = await import(pathToFileURL(path.join(pkgDir, 'worker.mjs')).href);

  const executed = new Set();
  let runSeq = 0;
  async function invokeOp(opId, input, expectReject = false) {
    const op = manifest.operations.find(o => o.id === opId);
    assert.ok(op, 'unknown op: ' + opId);

    const inSchema = JSON.parse(fs.readFileSync(path.join(pkgDir, op.inputSchema), 'utf8'));
    const validateIn = ajv.compile(inSchema);
    assert.ok(validateIn(input), `input schema failed for ${opId}: ${JSON.stringify(validateIn.errors)}`);

    const opDir = path.join(dir, 'runs', `${++runSeq}-${opId.replace(/[^a-z0-9.-]/gi, '_')}`);
    fs.mkdirSync(opDir, { recursive: true });
    const identity = checkIdentity(
      op.identityType === 'super'
        ? { kind: 'super', shId: SH_ID, scope: 'field-pool' }
        : { kind: 'association', shId: SH_ID, branchId: BRANCH_ID, adminId: ADMIN_ID }
    );
    const grants = executionServices(manifest, op, compiled.platformServices, identity, compiled.services);
    const events = [];
    const correlation = { runId: crypto.randomUUID(), invocationId: crypto.randomUUID(), attemptId: crypto.randomUUID() };
    const broker = new ServiceBroker({
      correlation,
      identity,
      services: grants,
      record: (type, payload) => events.push({ type, payload, eventHash: '0'.repeat(64) }),
    });

    const artifacts = [];
    let reqCounter = 0;
    const context = {
      services: broker.grants(),
      async service(handle, payload, effectId) {
        reqCounter += 1;
        const reqId = `req-${runSeq}-${reqCounter}`;
        if (effectId !== undefined) {
          const reply = await broker.invokeService(correlation, handle, reqId, payload, effectId);
          if (reply.error) throw reply.error;
          return reply;
        }
        const out = await broker.invoke(correlation, handle, reqId, payload);
        return { requestId: reqId, status: 'ok', output: out };
      },
      artifact: async meta => { artifacts.push(meta); return { artifactId: 'art-' + artifacts.length, ...meta }; },
      progress: async () => {},
    };

    process.chdir(opDir);
    try {
      if (expectReject) {
        let err;
        try {
          await worker[opId](input, { schemaVersion: 1 }, context);
        } catch (e) {
          err = e;
        }
        assert.ok(err, opId + ' was expected to reject');
        return err;
      }

      const out = await worker[opId](input, { schemaVersion: 1 }, context);
      const outSchema = JSON.parse(fs.readFileSync(path.join(pkgDir, op.outputSchema), 'utf8'));
      const validateOut = ajv.compile(outSchema);
      assert.ok(validateOut(out), `output schema failed for ${opId}: ${JSON.stringify(validateOut.errors)}\nOUTPUT: ${JSON.stringify(out)}`);
      assert.equal(out.executionBoundary, 'isolated');
      if (op.effect === 'externalWrite') {
        assert.equal(out.writeTracking, 'framework-broker');
      }
      assert.deepEqual(unresolvedEffects(events), [], opId + ' left unresolved effects');
      assert.ok(artifacts.length >= 1, opId + ' must commit at least one framework artifact');
      const serialized = JSON.stringify(out);
      assert.equal(serialized.includes('mock-admin-token'), false);
      assert.equal(serialized.includes('mock-super-token'), false);
      executed.add(opId);
      return out;
    } finally {
      broker.revoke();
      process.chdir(origCwd);
    }
  }

  const baseTarget = { shId: SH_ID, branchId: BRANCH_ID };
  const baseId = { adminId: ADMIN_ID };

  // 1. Core read ops
  const listOut = await invokeOp('list', { target: baseTarget, identity: baseId, args: { page: 1, size: 10 } });
  assert.equal(listOut.data.count, 2);

  const inspectOut = await invokeOp('inspect', { target: baseTarget, identity: baseId, args: { memberId: state.memberId1 } });
  assert.equal(inspectOut.data.memberId, state.memberId1);

  const fieldsListOut = await invokeOp('fields.list', { target: baseTarget, identity: baseId, args: { memberType: 1 } });
  assert.equal(fieldsListOut.data.fieldCount, 1);

  const feesInspectOut = await invokeOp('fees.inspect', { target: baseTarget, identity: baseId, args: { memberId: state.memberId1 } });
  assert.equal(feesInspectOut.data.total, 1);

  const regionsOut = await invokeOp('regions.list', { target: baseTarget, identity: baseId });
  assert.equal(regionsOut.data.provinceCount, 1);

  const tagsListOut = await invokeOp('tags.list', { target: baseTarget, identity: baseId });
  assert.equal(tagsListOut.data.groupCount, 1);

  // 2. Core write ops (create, fields.update, tags.update, fees.import, import, export)
  const createOut = await invokeOp('create', {
    target: baseTarget, identity: baseId,
    args: { type: 'person', username: '新建个人会员', mobile: '13900000099', jobId: '101' },
  });
  const createdMemberId = createOut.memberId;
  assert.ok(/^\d+$/.test(createdMemberId));

  const fieldsUpdOut = await invokeOp('fields.update', {
    target: baseTarget, identity: baseId,
    records: [{ memberId: state.memberId1, changes: [{ field: { id: '7001', recordId: '60001' }, value: '更新后测试单位A' }] }],
  });
  assert.equal(fieldsUpdOut.writeCount, 1);
  assert.equal(fieldsUpdOut.verified, 1);

  const tagsAddOut = await invokeOp('tags.update', {
    target: baseTarget, identity: baseId,
    args: { memberId: state.memberId1, tagId: 302, action: 'add' },
  });
  assert.equal(tagsAddOut.writeCount, 1);

  const feesImpOut = await invokeOp('fees.import', {
    target: baseTarget, identity: baseId,
    args: { file: xlsxPath, memberId: state.memberId1 },
  });
  assert.equal(feesImpOut.verifyTotal, 2);

  const impOut = await invokeOp('import', {
    target: baseTarget, identity: baseId,
    args: { file: xlsxPath, memberType: 2, keyword: '导入测试单位' },
  });
  assert.equal(impOut.verifyCount, 1);

  const expOut = await invokeOp('export', {
    target: baseTarget, identity: baseId,
    args: { exportTitle: '测试导出', fieldIds: ['7001'] },
  });
  assert.equal(expOut.data.accepted, true);

  // 3. Batch ops (allocate-admin, expire, payed-to, member-no)
  await invokeOp('batch.allocate-admin', {
    target: baseTarget, identity: baseId,
    args: { targetAdminId: ADMIN_ID, memberIds: [state.memberId1], verifyKeywords: ['测试个人会员A'], expectedAdminName: '新管理员乙' },
  });
  await invokeOp('batch.expire', {
    target: baseTarget, identity: baseId,
    args: { memberIds: [state.memberId1], expireTime: '2028-12-31' },
  });
  await invokeOp('batch.payed-to', {
    target: baseTarget, identity: baseId,
    args: { memberIds: [state.memberId1], payedTo: '2028-12-31' },
  });
  await invokeOp('batch.member-no', {
    target: baseTarget, identity: baseId,
    args: { memberIds: [state.memberId1] },
  });

  // 4. Follows (types.list, list, create, update, delete)
  await invokeOp('follows.types.list', { target: baseTarget, identity: baseId });
  await invokeOp('follows.list', { target: baseTarget, identity: baseId, args: { page: 1, size: 10 } });
  const fCreate = await invokeOp('follows.create', {
    target: baseTarget, identity: baseId,
    args: { memberId: state.memberId1, typeId: '501', formId: '601', publishTime: '2026-11-27 11:00:00', adminName: '管理员甲' },
  });
  const createdFollowId = fCreate.data.followId;
  await invokeOp('follows.update', {
    target: baseTarget, identity: baseId,
    args: { followId: createdFollowId, typeId: '501', formId: '601', publishTime: '2026-11-27 12:00:00', adminName: '管理员乙' },
  });
  await invokeOp('follows.delete', {
    target: baseTarget, identity: baseId,
    args: { followId: createdFollowId },
  });

  // 5. Offers (list, detail, quick.create, transfer, depart, batch.depart, delete)
  await invokeOp('offers.list', { target: baseTarget, identity: baseId });
  await invokeOp('offers.detail', { target: baseTarget, identity: baseId, args: { offerId: '80000' } });
  const oCreate1 = await invokeOp('offers.quick.create', {
    target: baseTarget, identity: baseId,
    args: { memberId: state.memberId1, jobId: '101' },
  });
  const offerId1 = oCreate1.data.offerId;
  const oCreate2 = await invokeOp('offers.quick.create', {
    target: baseTarget, identity: baseId,
    args: { memberId: state.memberId1, jobId: '101' },
  });
  const offerId2 = oCreate2.data.offerId;
  await invokeOp('offers.transfer', {
    target: baseTarget, identity: baseId,
    args: { offerIds: [offerId1], targetBranchId: '7', jobIds: ['103'] },
  });
  await invokeOp('offers.depart', {
    target: baseTarget, identity: baseId,
    args: { offerId: offerId1, departTime: '2026-11-27', note: '单条离任', verifyKeyword: '测试个人会员A' },
  });
  await invokeOp('offers.batch.depart', {
    target: baseTarget, identity: baseId,
    args: { offerIds: [offerId2], departTime: '2026-11-27', note: '批量离任' },
  });
  await invokeOp('offers.delete', {
    target: baseTarget, identity: baseId,
    args: { offerId: offerId1 },
  });

  // 6. Depart & batch.depart (clean up created members)
  await invokeOp('depart', {
    target: baseTarget, identity: baseId,
    args: { memberId: createdMemberId, departTime: '2026-11-27', note: '测试退会', verifyKeyword: '新建个人会员' },
  });
  await invokeOp('batch.depart', {
    target: baseTarget, identity: baseId,
    args: { memberIds: [state.memberId2], verifyKeywords: ['测试单位会员B'] },
  });

  // 7. Applications (list, detail, audit)
  const appTarget = { shId: SH_ID };
  const appIdentity = { branchId: BRANCH_ID, adminId: ADMIN_ID };
  await invokeOp('applications.list', { target: appTarget, identity: appIdentity, args: { page: 1, limit: 10 } });
  await invokeOp('applications.detail', { target: appTarget, identity: appIdentity, args: { applyId: state.applyId } });
  await invokeOp('applications.audit', {
    target: appTarget, identity: appIdentity,
    args: { applyId: state.applyId, processId: state.processId, nodeId: state.nodeId, nextNodeId: state.nextNodeId, nextNodeType: 'operation', nextSendsMessage: false },
  });

  // 8. Super Field Pool (pool.read, pool.create, pool.delete)
  const pRead = await invokeOp('pool.read', { target: { shId: SH_ID }, args: { formId: '10001', pool: 'userPool' } });
  assert.equal(pRead.data.fieldCount, 2);

  const pCreate = await invokeOp('pool.create', {
    target: { shId: SH_ID },
    args: { formId: '10001', pool: 'userPool', fieldName: '自动化临时字段' },
  });
  const createdPoolFieldId = pCreate.data.result.fieldId;
  assert.ok(/^\d+$/.test(createdPoolFieldId));

  const pDel = await invokeOp('pool.delete', {
    target: { shId: SH_ID },
    args: { formId: '10001', pool: 'userPool', fieldId: createdPoolFieldId, fieldName: '自动化临时字段' },
  });
  assert.equal(pDel.data.result.verified, true);

  // 9. Expert form (inspect, check, apply + pure-JS DOCX template patch + COS upload, verify)
  await invokeOp('expert.inspect', { target: baseTarget, identity: baseId });

  const expertPlan = {
    version: 1,
    target: { shId: SH_ID },
    pages: [{ key: 'base', name: '专家基本资料' }],
    fields: [
      { key: 'workUnit', page: 'base', label: '工作单位', type: 'input', required: true, reuse: { poolName: '工作单位' } },
      { key: 'bio', page: 'base', label: '个人简介', type: 'textarea', required: false },
    ],
    template: {
      source: docxPath,
      output: 'expert-filled.docx',
      placements: [
        { table: 0, row: 0, col: 1, field: 'workUnit' },
        { table: 0, row: 1, col: 1, field: 'bio' },
      ],
    },
  };

  const checkOut = await invokeOp('expert.check', { target: baseTarget, identity: baseId, args: { plan: expertPlan } });
  assert.equal(checkOut.data.report.preview, true);

  // Verify strict identity separation: expert.apply rejects a plan requiring super userPool creation
  const poolFillPlan = {
    version: 1,
    target: { shId: SH_ID },
    pages: [{ key: 'base', name: '专家基本资料' }],
    fields: [{ key: 'missingPool', page: 'base', label: '缺失超管字段', type: 'input', reuse: { poolName: '缺失超管字段' }, poolFill: true, required: true }],
  };
  const sepErr = await invokeOp('expert.apply', { target: baseTarget, identity: baseId, args: { plan: poolFillPlan } }, true);
  assert.equal(sepErr.code, 'IDENTITY_SEPARATION');

  // Execute real expert.apply with pure-JS DOCX patching + COS upload
  const expertRunDir = path.join(dir, 'expert-apply-run');
  const applyOut = await invokeOp('expert.apply', {
    target: baseTarget, identity: baseId,
    args: { plan: expertPlan, runDir: expertRunDir },
  });
  assert.equal(applyOut.data.report.status, 'requests-completed');
  assert.ok(state.uploadedBlobs.size >= 1, 'DOCX template should have been uploaded via xhy.admin.upload/v1');
  const uploadedDocxBuf = [...state.uploadedBlobs.values()][0];
  const patchedEntries = readZipEntries(uploadedDocxBuf);
  const patchedDocXml = patchedEntries.find(e => e.name === 'word/document.xml').data.toString('utf8');
  assert.ok(/\{\{\d+\}\}/.test(patchedDocXml), 'patched DOCX must contain {{fieldId}} placeholder markers');

  const verifyOut = await invokeOp('expert.verify', {
    target: baseTarget, identity: baseId,
    args: { plan: expertPlan, runDir: expertRunDir },
  });
  assert.equal(verifyOut.data.report.passed, true, JSON.stringify(verifyOut.data.report.checks));

  // Assert ALL 40 / 40 operations executed and passed Ajv input + output validation!
  const missing = manifest.operations.map(o => o.id).filter(id => !executed.has(id));
  assert.deepEqual(missing, [], 'not all 40 member operations were executed');
  assert.equal(executed.size, 40);
});
