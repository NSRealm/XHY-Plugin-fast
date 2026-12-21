import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createCatalogIndex } from '../dsh-plugin/src/catalog.mjs';
import { createWorkflowService } from '../dsh-plugin/src/workflows.mjs';
import { createWriteLedger } from '../dsh-plugin/src/ledger.mjs';
import { processHttp } from '../dsh-plugin/src/process-http.mjs';
import E from '../dsh-plugin/src/processes/offer/engine.cjs';
import e from '../dsh-plugin/src/processes/cert/engine.cjs';

const clone = (x) => JSON.parse(JSON.stringify(x)),
  image = 'https://images.example/new.png';
const python = process.platform === 'win32' ? 'python' : 'python3';
const W = { digest: (x) => createHash('sha256').update(x).digest('hex') };

// C4, C5
function offerFixture(overrides = {}) {
  const session = { shId: '100', branchId: '0', adminId: '900', chamberName: '模拟协会' };
  const raw = {
    target: { shId: '100', branchId: '0', adminId: '900', chamberName: '模拟协会' },
    membership: 'match',
    branchType: 2,
    emptySubforms: { 传承人: ['否'] },
    rows: [
      {
        row: 3,
        values: {
          姓名: '测试甲',
          手机号码: '17000000001',
          任职机构: '模拟专委会',
          任职职务: '委员',
          是否: '否',
          传承人: '否',
        },
      },
    ],
    ...overrides,
  };
  const config = E.normalize(raw);
  const branches = [...new Set(config.rows.map((r) => r.branchName))].map((branchName, i) => ({
    id: 20 + i,
    branchId: 20 + i,
    shId: 100,
    branchType: 2,
    branchName,
  }));
  let next = 1000,
    writes = 0,
    failWrite = null,
    failRead = false;
  const users = [...new Map(config.rows.map((r) => [r.mobile, r])).values()].map((r, i) => ({
    id: String(500 + i),
    shId: 100,
    username: r.name,
    mobile: r.mobile,
  }));
  const members = users.map((u, i) => ({
    memberId: String(400 + i),
    userId: u.id,
    shId: '100',
    branchId: 0,
    memberType: 1,
    username: u.username,
    jobName: '个人会员',
    expireTime: '2020-01-01',
  }));
  const field = (n, name, property, type, page, option = []) => ({
    id: String(n),
    shId: 100,
    formId: '10',
    pageId: String(page),
    refId: String(n + 100),
    refForm: type === 'subForm' ? '99' : '0',
    fieldName: name,
    fieldProperty: property,
    paramType: type,
    option,
    required: true,
  });
  const pages = [
    {
      id: '11',
      shId: 100,
      formId: '10',
      flag: 24,
      pageFieldAnswers: [
        { fields: [field(1, '任职机构', 'branchId', 'select', 11), field(2, '任职职务', 'jobId', 'select', 11)] },
      ],
    },
    {
      id: '12',
      shId: 100,
      formId: '10',
      flag: 26,
      pageFieldAnswers: [
        {
          fields: [
            field(3, '姓名', 'username', 'input', 12),
            field(4, '手机号码', 'mobile', 'input', 12),
            field(5, '是否', '', 'radio', 12, [
              { id: 1, t: '是' },
              { id: 2, t: '否' },
            ]),
            field(6, '传承人', '', 'subForm', 12),
          ],
        },
      ],
    },
  ];
  const offers = [],
    details = new Map();
  function add(payload, offerId = String(next++)) {
    const memberId = String(payload.linkId),
      source = memberId === '-1' ? '非会员' : '个人会员';
    const answerPages = clone(pages);
    for (const p of answerPages)
      for (const f of p.pageFieldAnswers[0].fields) {
        const supplied = [...payload.user.formAnswers, ...payload.member.formAnswers].find((a) => a.id === f.id);
        f.answerItems = clone(supplied?.answerItems || []);
        f.subFormAnswers = [];
      }
    let u = users.find((u) => u.mobile === payload.user.mobile);
    if (!u) {
      u = { id: String(next++), shId: 100, username: payload.user.username, mobile: payload.user.mobile };
      users.push(u);
    }
    if (failWrite === 'person-only') throw Error('个人已创建，任职结果未知');
    const branchId = Number(payload.member.branchId);
    const d = { userId: u.id, branchId, memberId, offerSource: source, formPages: answerPages };
    details.set(offerId, d);
    offers.push({
      id: offerId,
      offerId,
      userId: u.id,
      branchId,
      memberId,
      offerSource: source,
      offerStatus: 1,
      jobName: '委员',
      username: u.username,
      mobile: u.mobile,
      fieldAnswers: { 3: [{ answer: u.username }] },
    });
    return offerId;
  }
  async function request(method, route, p = {}) {
    const page = (list) => ({
      data: { list: clone(list.slice((p.page - 1) * p.size, p.page * p.size)), total: list.length, count: list.length },
      errno: 0,
    });
    if (route === '/user/manage/getPersonList') {
      const list = users.filter((u) => u.mobile === p.keyword).map((u) => ({ userId: u.id, mobile: u.mobile }));
      return list.length ? page(list) : { errno: 0, data: {} };
    }
    if (route === '/user/manage/getUserInfo') {
      if (failRead) {
        failRead = false;
        throw Error('只读查询中断');
      }
      return { data: clone(users.find((u) => u.id === p.userId)) };
    }
    if (route === '/user/manage/userFields') {
      const u = users.find((u) => u.id === p.userId);
      return {
        data: [
          {
            pageFieldAnswers: [
              {
                fields: ['username', 'mobile'].map((property, i) => ({
                  id: String(800 + i),
                  shId: 100,
                  recordId: u.id,
                  fieldProperty: property,
                  answerItems: [{ answer: u[property] }],
                })),
              },
            ],
          },
        ],
      };
    }
    if (route === '/user/memberList')
      return page(members.filter((m) => users.find((u) => u.id === m.userId)?.mobile === p.keyword));
    if (route === '/chamberConfig/formConfig') return { data: { id: 100, offerForm: '10' } };
    if (route === '/form/pageWithAnswer') return { data: clone(pages) };
    if (route === '/chamber_branch/listWithOutSettledChamber')
      return page(branches.filter((b) => !p.branchName || b.branchName === p.branchName));
    if (route === '/job/listV2') return { data: { list: [{ id: 30, jobId: 30, shId: 100, jobName: '委员' }] } };
    if (route === '/memberOffer/offerList')
      return page(
        offers.filter((o) => String(o.branchId) === String(p.branchId) && (!p.keyword || o.mobile === p.keyword)),
      );
    if (route === '/memberOffer/offerDetail') {
      if (!details.has(p.offerId)) throw Error('未找到任职');
      return { data: clone(details.get(p.offerId)) };
    }
    if (route === '/memberOffer/addOffer' || route === '/memberOffer/updateOfferLink') {
      writes++;
      if (failWrite === 'before') throw Error('结果未知');
      let result;
      if (route.endsWith('addOffer')) {
        assert.equal(method, 'json');
        result = add(p);
      } else {
        assert.equal(method, 'form');
        const d = details.get(p.offerId),
          o = offers.find((o) => o.id === p.offerId);
        d.memberId = o.memberId = p.memberId;
        d.offerSource = o.offerSource = '个人会员';
        result = true;
      }
      if (failWrite === 'after') {
        failWrite = null;
        throw Error('响应丢失');
      }
      return { errno: 0, data: result };
    }
    throw Error('未模拟接口:' + route);
  }
  return {
    config,
    session,
    request,
    pages,
    users,
    members,
    offers,
    details,
    add,
    get writes() {
      return writes;
    },
    set failWrite(v) {
      failWrite = v;
    },
    set failRead(v) {
      failRead = v;
    },
  };
}

// C4, C5
const session = { shId: '10', branchId: '0', adminId: '9000000000000000001', chamberName: '模拟协会' };
function certFixture(mode = 'cert-image', { count = 1, sameUser = false } = {}) {
  const certs = {},
    people = {},
    fields = {},
    writes = [];
  let lost = false,
    storeOnLost = true;
  for (let n = 1; n <= count; n++) {
    const key = String(9000000000000000100n + BigInt(n)),
      userId = sameUser ? '300' : String(300 + n);
    const f = (name, prop, type, answerItems, i) => ({
      id: String(500 + n * 10 + i),
      shId: '10',
      recordId: key,
      formId: '700',
      refId: '-1',
      refForm: '0',
      pageId: '0',
      fieldName: name,
      fieldProperty: prop,
      paramType: type,
      answerItems,
      subFormAnswers: [],
    });
    certs[key] = {
      certId: '20',
      certName: '模拟模板',
      userId,
      companyId: '0',
      awardStatus: 1,
      auditStatus: 1,
      multiTemplate: false,
      formAnswers: [
        f('证书编号', 'certNo', 'input', [{ answer: 'NO' + n }], 1),
        f('性别', 'gender', 'radio', [{ answer: '女', bizValue: '2', otherOption: '' }], 2),
        f('个人证件照', 'idPhoto', 'imgUpload', [{ answer: 'https://images.example/old-photo.png' }], 3),
        f('证书图片', 'certImg', 'multiUpload', [{ answer: 'https://images.example/old-cert.png' }], 4),
      ],
    };
    people[userId] = {
      id: userId,
      shId: '10',
      mobile: '13000000000',
      username: '测试人员',
      idPhoto: 'https://images.example/old-person.png',
    };
    fields[userId] = {
      pageFieldAnswers: [
        {
          fields: [
            {
              id: '880',
              shId: '10',
              recordId: userId,
              answerId: '990',
              fieldProperty: 'idPhoto',
              paramType: 'imgUpload',
              answerItems: [{ answer: people[userId].idPhoto }],
            },
            {
              id: '881',
              recordId: userId,
              shId: '10',
              fieldProperty: 'username',
              paramType: 'input',
              answerItems: [{ answer: '测试人员' }],
            },
          ],
        },
      ],
    };
  }
  const ids = Object.keys(certs),
    list = () =>
      ids.map((key) => {
        const d = certs[key],
          fields = Object.fromEntries(d.formAnswers.map((f) => [f.id, clone(f.answerItems)]));
        return {
          id: key,
          certId: '20',
          shId: '10',
          certNo: d.formAnswers[0].answerItems[0].answer,
          userId: d.userId,
          awardStatus: d.awardStatus,
          auditStatus: d.auditStatus,
          certImg: d.formAnswers
            .find((f) => f.fieldProperty === 'certImg')
            .answerItems.map((x) => x.answer)
            .join(','),
          fieldAnswers: fields,
        };
      });
  const request = async (method, p, a) => {
    if (p === '/cert/templateDetail') return { data: { id: '20', shId: '10', type: 2, multiTemplate: false } };
    if (p === '/cert/searchMemberCerts') {
      const all = list();
      return { data: { total: all.length, list: all.slice((a.page - 1) * a.size, a.page * a.size) } };
    }
    if (p === '/cert/certDetail') return { data: clone(certs[a.memberCertId]) };
    if (p === '/user/manage/getUserInfo') return { data: clone(people[a.userId]) };
    if (p === '/user/manage/userFields') return { data: clone(fields[a.userId]) };
    writes.push({ method, p, a: clone(a) });
    if (!lost || storeOnLost) {
      if (p === '/cert/updateMemberCertImg')
        certs[a.memberCertId].formAnswers.find((f) => f.fieldProperty === 'certImg').answerItems = clone(a.answer);
      else if (p === '/cert/updateMemberCert') {
        const d = certs[a.memberCertId];
        for (const f of d.formAnswers) f.answerItems = clone(a.answers.find((x) => x.id === f.id).answerItems);
        d.userId = a.userId;
        d.companyId = a.companyId;
        d.awardStatus = a.awardStatus;
      } else if (p === '/form/updateSingleFieldAns') {
        people[a.recordId].idPhoto = a.answers[0].answer;
        fields[a.recordId].pageFieldAnswers[0].fields[0].answerItems = clone(a.answers);
      } else throw Error('unexpected write ' + p);
    }
    if (lost) {
      lost = false;
      throw Error('模拟响应丢失');
    }
    return { errno: 0, data: true };
  };
  const config = e.normalize({
    mode,
    target: { shId: '10', certId: '20' },
    rows: ids.map((key, i) => ({ certNo: 'NO' + (i + 1), imageUrl: image, row: i + 2 })),
  });
  return {
    config,
    request,
    writes,
    certs,
    people,
    fields,
    loseResponse(save = true) {
      lost = true;
      storeOnLost = save;
    },
  };
}

// C4, C5
function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'declare-project-')),
    planFile = path.join(root, 'business.json'),
    runDir = path.join(root, 'run');
  fs.writeFileSync(path.join(root, 'intro.txt'), '合成填报说明');
  const source = (file) => ({ file, sha256: W.digest(fs.readFileSync(path.join(root, file))) });
  const writeDoc = (file, count) => {
    const s = spawnSync(
      python,
      [
        '-c',
        'import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1],"w") as z:z.writestr("word/document.xml",\'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>\'+"<w:p/>"*int(sys.argv[2])+\'</w:body></w:document>\')',
        path.join(root, file),
        String(count),
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    assert.equal(s.status, 0, String(s.stderr || s.error));
  };
  const slots = (tokens) =>
    tokens.map((text, paragraph) => ({ part: 'word/document.xml', paragraph, expectedText: '', text }));
  writeDoc('main.docx', 9);
  writeDoc('person.docx', 2);
  writeDoc('company.docx', 1);
  const plan = {
    version: 1,
    target: { shId: '42', branchId: '0', adminId: '81', chamberName: '合成协会' },
    project: {
      title: '合成科技申报',
      subject: 3,
      publishTime: '2026-10-04 00:00:00',
      endTime: '2026-11-04 23:59:59',
      introduction: source('intro.txt'),
    },
    unusedDefaults: 'hide',
    pages: [
      {
        key: 'basic',
        name: '基本信息',
        role: 'project',
        fields: [
          { key: 'project-name', name: '项目名称', type: 'input', required: true, reuse: { property: 'projectName' } },
          { key: 'summary', name: '成果简介', type: 'fullInput', reuse: { name: '项目介绍' } },
        ],
      },
      {
        key: 'catalogues',
        name: '证明目录',
        role: 'general',
        fields: [
          {
            key: 'applications',
            name: '应用单位',
            type: 'subForm',
            repeat: 10,
            columns: [
              { key: 'app-name', name: '应用单位名称', type: 'input' },
              { key: 'app-date', name: '应用日期', type: 'date' },
            ],
          },
          {
            key: 'patents',
            name: '知识产权',
            type: 'subForm',
            repeat: 5,
            columns: [{ key: 'patent-name', name: '知识产权名称', type: 'input' }],
          },
        ],
      },
      {
        key: 'people',
        name: '主要完成人',
        role: 'person',
        repeat: 2,
        fields: [
          { key: 'person-name', name: '姓名', type: 'input', reuse: { property: 'username' } },
          { key: 'person-role', name: '贡献', type: 'textarea', limits: { maxLimitLength: 300 } },
        ],
      },
      {
        key: 'companies',
        name: '完成单位',
        role: 'company',
        repeat: 3,
        fields: [{ key: 'company-name', name: '单位名称', type: 'input', reuse: { property: 'companyName' } }],
      },
    ],
    category: { name: '综合奖' },
    templates: [
      {
        key: 'main',
        kind: 'main',
        name: '合成申报书',
        ...source('main.docx'),
        slots: slots([
          '{{field:project-name}}',
          '{{rich:summary}}',
          '{{field:applications}}',
          '{{column:app-name}}',
          '{{column:app-date}}',
          '{{field:patents}}',
          '{{column:patent-name}}',
          '{{page:people}}',
          '{{page:companies}}',
        ]),
      },
      {
        key: 'person',
        kind: 'page',
        page: 'people',
        ...source('person.docx'),
        slots: slots(['{{field:person-name}}', '{{field:person-role}}']),
      },
      {
        key: 'company',
        kind: 'page',
        page: 'companies',
        ...source('company.docx'),
        slots: slots(['{{field:company-name}}']),
      },
    ],
    signoff: { fieldName: '盖章申报书' },
  };
  const savePlan = () => fs.writeFileSync(planFile, JSON.stringify(plan));
  savePlan();
  let counter = 90071992547410000n;
  const id = () => String(counter++),
    data = {
      project: null,
      pages: [],
      subs: new Map(),
      types: [],
      templates: [],
      nodes: [],
      writes: [],
      uploads: [],
      resources: new Map(),
      fault: null,
    };
  function field(page, name, property) {
    return {
      id: id(),
      shId: 42,
      formId: page.formId,
      pageId: page.id,
      fieldName: name,
      fieldProperty: property,
      paramType: 'input',
      refId: '-1',
      refForm: '0',
      option: [],
      formParamLimit: {},
      required: true,
      fixed: true,
      onShow: 1,
      canExport: true,
      editable: true,
      sortOrder: 1,
    };
  }
  function page(flag, names, formId = data.project.formId) {
    const pg = {
      id: id(),
      shId: 42,
      formId,
      flag,
      pageName: '默认' + flag,
      sortOrder: data.pages.length + 1,
      multiAble: false,
      multiLimit: 0,
      required: false,
      pageFieldAnswers: [{ fields: [] }],
    };
    pg.pageFieldAnswers[0].fields = names.map(([n, p], i) => ({ ...field(pg, n, p), sortOrder: i + 1 }));
    return pg;
  }
  const cloned = (x) => JSON.parse(JSON.stringify(x));
  async function call(s, m, e, p) {
    let result;
    if (e === '/declaration/list')
      return { errno: 0, data: { total: data.project ? 1 : 0, list: data.project ? [cloned(data.project)] : [] } };
    if (e === '/declaration/detail') return { errno: 0, data: cloned(data.project) };
    if (e === '/declaration/form/pageWithAnswer') return { errno: 0, data: cloned(data.pages) };
    if (e === '/form/pageWithAnswer') return { errno: 0, data: cloned(data.subs.get(p.formId) || []) };
    if (e === '/declaration/projectType/projectTypes') return { errno: 0, data: cloned(data.types) };
    if (e === '/declaration/docTemplate/list') return { errno: 0, data: cloned(data.templates) };
    if (e === '/declaration/process/getNodesByTemplateId') return { errno: 0, data: cloned(data.nodes) };
    if (data.rejectBefore?.(e, p)) throw Error('接口失败：HTTP 200，errno=534，合成字段提示保存错误');
    data.writes.push({ e, p: cloned(p) });
    if (e === '/declaration/create') {
      data.project = { ...p, id: id(), formId: id(), shId: 42, processTemplateId: 9 };
      const mainFlag = p.declarationSubject === 1 ? 30 : p.declarationSubject === 2 ? 29 : 6;
      data.pages.push(
        page(mainFlag, [
          ['项目名称', 'projectName'],
          ['项目介绍', ''],
        ]),
      );
      data.pages.push(
        page(4, [
          ['单位名称', 'companyName'],
          ['默认职务', 'companyJob'],
        ]),
      );
      data.pages.push(
        page(5, [
          ['申报人姓名', 'username'],
          ['身份证号', 'idCard'],
        ]),
      );
      if (data.onlyMainPage) data.pages = data.pages.filter((x) => x.flag === mainFlag);
      data.types = [{ id: id(), name: '默认类型', publishStatus: true }];
      data.nodes = [
        {
          id: id(),
          type: 'start',
          name: '开始',
          sortOrder: 1,
          templateId: 9,
          sendMessage: false,
          operatorId: ['0'],
          approvers: [{ id: '0', type: 'applyUser' }],
        },
        { id: id(), type: 'end', name: '结束', sortOrder: 5, templateId: 9, sendMessage: false },
      ];
      data.nodes[0].passId = data.nodes[1].id;
    } else if (e === '/declaration/form/addPage') {
      data.pages.push({ ...page(-1, []), ...p, id: id() });
    } else if (e === '/declaration/form/updatePage') {
      Object.assign(
        data.pages.find((x) => x.id === p.id),
        p,
      );
    } else if (e === '/form/save') {
      const pg = [...data.pages, ...[...data.subs.values()].flat()].find(
        (x) => x.id === p.pageId && x.formId === p.formId,
      );
      assert.ok(pg, 'mock page exists');
      const arr = pg.pageFieldAnswers[0].fields;
      let f = p.id ? arr.find((x) => x.id === p.id) : null;
      const created = !f;
      const appendedOrder = arr.reduce((m, x) => Math.max(m, x.sortOrder || 0), 0) + 1;
      if (!f) {
        f = { id: id(), shId: 42, refForm: '0' };
        arr.push(f);
      }
      Object.assign(f, p);
      if (created && data.appendSort) f.sortOrder = appendedOrder;
      if (p.paramType === 'subForm' && f.refForm === '0') {
        f.refForm = id();
        data.subs.set(f.refForm, [{ id: '0', formId: f.refForm, shId: 42, pageFieldAnswers: [{ fields: [] }] }]);
      }
    } else if (e === '/form/movePage') {
      const i = data.pages.findIndex((x) => x.id === p.pageId),
        pg = data.pages.splice(i, 1)[0];
      data.pages.splice(p.sortOrder - 1, 0, pg);
      data.pages.forEach((x, i) => (x.sortOrder = i + 1));
    } else if (e === '/declaration/projectType/update') {
      Object.assign(
        data.types.find((x) => x.id === p.id),
        p,
      );
    } else if (e === '/declaration/docTemplate/add') {
      data.templates.push({ ...p, id: id() });
    } else if (e === '/declaration/process/addProcessNode') {
      data.nodes.push({ ...p, id: id() });
    } else if (e === '/declaration/process/updateProcessNode') {
      Object.assign(
        data.nodes.find((x) => x.id === p.id),
        p,
      );
    } else throw Error('Unexpected mock write ' + e);
    if (data.fault?.(e, p)) throw Error('SIMULATED_RESPONSE_LOSS');
    return { errno: 0, data: result };
  }
  return { root, planFile, plan, data, call };
}

// C1, C4, C5, C6
function harness(t, identity, request, services = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-process-'));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const http = {
    resolveConfirmedContext: async ({ service, shId }) => {
      assert.equal(shId, identity.shId);
      return { service, target: { ...identity, service }, session: { ...identity, token: 'sensitive-token' } };
    },
    dispatchRaw: async ({ routePath, method, encoding, params, session }) => {
      assert.equal(session.token, 'sensitive-token');
      if (routePath === '/chamber_admin/getAdminByUserId')
        return {
          data: { userId: identity.adminId, shId: identity.shId, identityList: [{ branchId: identity.branchId }] },
        };
      return request(method === 'GET' ? 'get' : encoding, routePath, params);
    },
  };
  const ledger = createWriteLedger({ stateDir });
  const fetcher = async (url) => {
    assert.equal(url, image);
    return new Response(Buffer.from('89504e470d0a1a0a', 'hex'), { headers: { 'content-type': 'image/png' } });
  };
  const service = createWorkflowService({ http, ledger, fetcher, ...services });
  return async (name, params, decision = 'allowed-once') => {
    const result = await service.run({ name, params, requestApproval: async () => decision });
    assert.doesNotMatch(JSON.stringify(result), /sensitive-token/);
    return result;
  };
}

test('C2 C4 C14 platform administrator keeps the selected association and branch', async () => {
  const session = { shId: '100', adminId: '900', branchId: '2' };
  const platform = { id: 900, userId: 900, shId: 0, identityList: [{ branchId: 0 }, { branchId: 2 }] };
  const calls = [];
  const verify = (admin, association) => {
    const http = {
      dispatchRaw: async ({ method, routePath, params, session: current }) => {
        assert.equal(method, 'GET');
        assert.equal(current, session);
        calls.push(routePath);
        if (routePath === '/chamber_admin/getAdminByUserId') {
          assert.equal(params.userId, session.adminId);
          return { data: admin };
        }
        assert.equal(routePath, '/chamberConfig/formConfig');
        return { data: { id: association } };
      },
    };
    return processHttp({ http }, { service: 'admin', session }, {});
  };
  const valid = await verify(platform, 100);
  assert.deepEqual(valid.session, { ...session, chamberName: undefined });
  await assert.rejects(valid.request('json', '/memberOffer/updateOfferLink', {}), /请求方式/);
  await assert.rejects(valid.request('get', '/mms/declaration/detail', {}), /接口身份/);
  assert.deepEqual(calls, ['/chamber_admin/getAdminByUserId', '/chamberConfig/formConfig']);
  await assert.rejects(verify(platform, 101), /登录协会/);
  await assert.rejects(verify(platform), /登录协会/);
  calls.length = 0;
  await assert.rejects(verify({ ...platform, shId: 101 }, 100), /登录协会/);
  for (const wrong of [{ id: 1 }, { userId: 1 }, { userId: undefined }, { identityList: [{ branchId: 0 }] }])
    await assert.rejects(verify({ ...platform, ...wrong }, 100), /管理员会话/);
  assert.ok(calls.every((route) => route === '/chamber_admin/getAdminByUserId'));
});

test('C1 C4 C13 workflow discovery and negation', () => {
  const c = createCatalogIndex();
  for (const [query, op] of [
    ['从Excel批量导入专委会任职', 'offer.import'],
    ['按证书编号批量更新证书图片', 'cert.update_images'],
    ['根据Word创建项目申报', 'declaration.project'],
    ['提交虚构测试答卷', 'declaration.test'],
    ['导出申报表Word并核验', 'declaration.export'],
  ]) {
    assert.equal(c.find({ query }).items[0]?.id, 'workflow.' + op);
    assert.ok(c.find({ query: '不要' + query }).items.every((e) => e.effect === 'read'));
  }
});
test('C1 C4 C5 offer import pins identity, exports verified people and blocks duplicate delivery', async (t) => {
  const f = offerFixture();
  f.users.length = 0;
  f.members.length = 0;
  const run = harness(t, f.session, f.request),
    name = 'workflow.offer.import';
  const p = await run(name, { plan: f.config });
  assert.equal(p.ready, true);
  assert.equal(f.writes, 0);
  const args = { stage: 'apply', runId: p.runId, submit: true };
  await assert.rejects(run(name, { ...args, shId: '101' }), /身份/);
  await assert.rejects(run(name, { ...args, submit: false }), /submit/);
  await assert.rejects(run(name, args, 'denied'), /未确认/);
  assert.equal(f.writes, 0);
  const done = await run(name, args);
  assert.equal(done.verified, true);
  assert.equal(done.newPersonCount, 1);
  await assert.rejects(run(name, args), /已开始/);
  assert.ok((await run(name, { runId: p.runId, stage: 'verify' })).verified);
  const { newPersonsOut } = await run(name, { runId: p.runId, stage: 'report' });
  assert.match(fs.readFileSync(newPersonsOut, 'utf8'), /测试甲/);
  assert.equal(f.writes, 1);
});
test('C4 C5 cert images, certificate photos and personal photos recover a lost reply without replay', async (t) => {
  for (const mode of ['cert-image', 'cert-photo', 'person-photo']) {
    const f = certFixture(mode),
      run = harness(t, session, f.request),
      name = 'cert.update_images';
    const p = await run(name, { plan: f.config });
    assert.equal(p.ready, true);
    assert.equal(f.writes.length, 0);
    f.loseResponse();
    const args = { runId: p.runId, submit: true, stage: 'apply' };
    await assert.rejects(run(name, args), /丢失/);
    assert.equal((await run(name, { stage: 'reconcile', runId: p.runId })).verified, true);
    assert.equal((await run(name, { ...args, stage: 'resume' })).verified, true);
    assert.equal(f.writes.length, 1);
  }
});
test('C1 C4 C5 XLSX/CSV inputs preserve certificate text IDs and reject unverified writes', async (t) => {
  const f = certFixture(),
    run = harness(t, session, f.request),
    name = 'cert.update_images';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-roster-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const ext of ['csv', 'xlsx']) {
    const rosterPath = path.join(dir, 'list.' + ext);
    if (ext === 'csv') fs.writeFileSync(rosterPath, '证书编号,图片地址\r\n0001,' + image);
    else
      (await import('../dsh-plugin/src/table-io.mjs')).writeXlsxTable(rosterPath, {
        columns: ['证书编号', '图片地址'],
        records: [{ 证书编号: '0001', 图片地址: image }],
      });
    const extracted = await run(name, { stage: 'extract', rosterPath });
    assert.equal(JSON.parse(fs.readFileSync(extracted.out)).rows[0].values.证书编号, '0001');
    const p = await run(name, { rosterPath, plan: { target: f.config.target, mode: 'cert-image' } });
    assert.equal(p.ready, false);
    await assert.rejects(run(name, { stage: 'apply', runId: p.runId, submit: true }), /未就绪/);
  }
  assert.equal(f.writes.length, 0);
});
test('C1 C4 C5 C6 project preflight, COS, repeat pages, subforms, templates, verify and resume', async (t) => {
  const f = makeFixture();
  t.after(() => fs.rmSync(f.root, { recursive: true, force: true }));
  const resources = new Map();
  class COS {
    async putObject({ Key, Body }, cb) {
      const data = [];
      for await (const part of Body) data.push(part);
      const bytes = Buffer.concat(data);
      resources.set(Key, bytes);
      cb(null, { statusCode: 200, ETag: createHash('md5').update(bytes).digest('hex') });
    }
  }
  const run = harness(
    t,
    f.plan.target,
    async (m, e, p) => {
      if (e === '/cos/authV2')
        return {
          data: {
            key: 'shy/42/' + resources.size,
            credentials: { tmpSecretId: 'id', tmpSecretKey: 'key', sessionToken: 'tmp' },
          },
        };
      if (e === '/CosInfo/insertCosInfo') return { data: true };
      return f.call(null, m, e, p);
    },
    { COS, fetcher: async (url) => new Response(resources.get(new URL(url).pathname.slice(1))) },
  );
  const name = 'declaration.project';
  const p = await run(name, { stage: 'preflight', inputFile: f.planFile });
  assert.ok(p.templateSlotsVerified);
  assert.equal(resources.size, 0);
  const done = await run(name, { stage: 'apply', submit: true, runId: p.runId });
  assert.equal(done.verified, true);
  assert.equal(resources.size, 4);
  const n = f.data.writes.length;
  assert.ok((await run(name, { stage: 'verify', runId: p.runId })).passed);
  await run(name, { stage: 'resume', runId: p.runId, submit: true });
  assert.equal(f.data.writes.length, n);
  assert.equal(resources.size, 4);
});

test('C2 C4 C5 C14 MMS uses the selected applicant and checks answers without resubmitting', async (t) => {
  const s = { shId: '45', userId: '58', memberId: '71', offerId: '0', companyId: '0', level: '0' },
    declarationId = '80';
  const page = {
    id: '1',
    formId: '2',
    shId: s.shId,
    pageName: '介绍',
    pageFieldAnswers: [{ fields: [{ id: '3', formId: '2', pageId: '1', fieldName: '简介', paramType: 'input' }] }],
  };
  const online = { memberUser: { id: s.userId, shId: s.shId }, member: { id: s.memberId, shId: s.shId } };
  let saved,
    count = 0;
  const run = harness(t, s, async (m, route, p) => {
    switch (route) {
      case '/mms/my/userInfo':
        return { data: online };
      case '/mms/declaration/detail':
        return { data: { declaration: { shId: s.shId, id: declarationId, formId: '2', declarationSubject: 3 } } };
      case '/mms/declaration/projectType/projectTypes':
        return { data: [{ id: '4', name: '项目', shId: s.shId, declarationId }] };
      case '/mms/declaration/form/pageWithAnswer':
        return { data: p.recordId ? saved : [page] };
      case '/mms/declaration/commit':
        assert.equal(p.userId, s.userId);
        assert.equal(p.memberId, s.memberId);
        saved = clone(p.formPages);
        count++;
        return { data: { subjectId: '100' } };
      case '/mms/declaration/recordDetail':
        return {
          data: {
            record: {
              ...s,
              id: '100',
              declarationId,
              projectTypeId: '4',
              processId: '44',
              processUserBo: { nodeType: 'end' },
            },
          },
        };
      default:
        throw Error(route);
    }
  });
  const name = 'workflow.declaration.test';
  const draft = await run(name, { stage: 'scaffold', plan: { target: { shId: s.shId, declarationId } } });
  const plan = JSON.parse(fs.readFileSync(draft.out));
  assert.equal(plan.mode, 'draft');
  plan.mode = 'submit';
  const p = await run(name, { plan });
  assert.ok(p.ready);
  assert.equal(count, 0);
  const args = { stage: 'apply', runId: p.runId, submit: true };
  await assert.rejects(run(name, { ...args, userId: '89' }), /身份/);
  online.memberUser.id = '89';
  await assert.rejects(run(name, args), /申请人会话/);
  online.memberUser.id = s.userId;
  online.member.id = '72';
  await assert.rejects(run(name, args), /申请人会话/);
  online.member.id = s.memberId;
  assert.equal(count, 0);
  const done = await run(name, args);
  assert.equal(done.verified, true);
  assert.equal(done.fieldAnswerChecks, 1);
  await run(name, { stage: 'verify', runId: p.runId });
  await run(name, { ...args, stage: 'resume' });
  assert.equal(count, 1);
});

test('C4 C5 C13 Word generation GET checks the record and template and only runs once', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-export-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const doc = path.join(dir, 'example.docx');
  const cmd =
    "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1],'w'); z.writestr('word/document.xml','<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:p><w:r><w:t>申报示例</w:t></w:r></w:p></w:document>');z.close()";
  assert.equal(spawnSync(python, ['-X', 'utf8', '-c', cmd, doc], { windowsHide: true }).status, 0);
  let calls = 0;
  const run = harness(
    t,
    session,
    async (m, r) => {
      if (r === '/declaration/detail') return { data: { id: '1', shId: session.shId } };
      if (r === '/declaration/recordDetail') return { data: { id: '2', declarationId: '1', shId: session.shId } };
      if (r === '/declaration/docTemplate/list') return { data: [{ id: '3' }] };
      if (r === '/declaration/getApplyDocByDeclarationRecordId') {
        calls++;
        return { data: 'https://console.shanghuiyidisk.com/shy/10/export.docx' };
      }
      throw Error(r);
    },
    { fetcher: async () => new Response(fs.readFileSync(doc)) },
  );
  const name = 'declaration.export',
    p = await run(name, {
      shId: '10',
      plan: { declarationId: '1', recordId: '2', templateId: '3', expectedText: ['申报示例'] },
    });
  assert.equal(calls, 0);
  const done = await run(name, { stage: 'apply', runId: p.runId, submit: true });
  assert.ok(done.wordTextVerified);
  assert.equal(done.layoutVerified, false);
  await run(name, { stage: 'resume', runId: p.runId, submit: true });
  assert.equal(calls, 1);
});
