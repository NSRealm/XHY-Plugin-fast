'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { serializePages, fieldsOf } = require('./mms-answers.cjs');
const { buildUploadNodePayload } = require('./mms-node.cjs');
const { normalizeSelector, id, identity, ID_KEYS } = require('./mms-session.cjs');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const hash = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
    .digest('hex');
const visible = (defs) => defs.filter((f) => !f.deleted && Number(f.onShow) !== 0);
function save(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
}
function schema(pages, subforms) {
  const field = (f) => ({
    id: String(f.id),
    pageId: String(f.pageId),
    formId: String(f.formId),
    name: f.fieldName,
    type: f.paramType,
    refId: f.refId,
    refForm: f.refForm,
    property: f.fieldProperty,
    options: f.option,
  });
  return JSON.parse(
    JSON.stringify({
      pages: pages.map((p) => ({
        id: String(p.id),
        formId: String(p.formId),
        multiAble: p.multiAble,
        flag: p.flag,
        fields: visible(fieldsOf(p)).map(field),
      })),
      subforms: Object.fromEntries(Object.entries(subforms).map(([k, v]) => [k, visible(v).map(field)])),
    }),
  );
}
function loadInput(inputFile, writing = true) {
  const file = path.resolve(inputFile),
    base = path.dirname(file),
    input = read(file);
  const selector = normalizeSelector(input.target);
  const declarationId = id(input.target?.declarationId, 'declarationId');
  if (input.target.projectTypeId !== undefined) id(input.target.projectTypeId, 'projectTypeId');
  if (writing && (input.testOnly !== true || !['draft', 'submit'].includes(input.mode)))
    throw Error('测试数据必须声明 testOnly:true 和 mode:draft|submit。');
  if (input.signoff && (input.mode !== 'submit' || input.signoff.unsignedTestOnly !== true))
    throw Error('测试上传节点仅用于正式提交，并需声明 unsignedTestOnly:true。');
  const uploads = Object.create(null);
  for (const [key, item] of Object.entries(input.uploads || {})) {
    if (!/^[a-zA-Z0-9_-]+$/.test(key) || !['fullInput', 'activity'].includes(item.typeName))
      throw Error('上传键或类型不支持。');
    const file = path.resolve(base, item.file),
      bytes = fs.readFileSync(file);
    if (item.typeName === 'activity' ? !/\.pdf$/i.test(file) : !/\.txt$/i.test(file))
      throw Error('上传样例仅支持 PDF 或富文本 txt。');
    uploads[key] = { file, typeName: item.typeName, sha256: hash(bytes) };
  }
  if (input.signoff && uploads[input.signoff.upload]?.typeName !== 'activity')
    throw Error('signoff.upload 必须引用本次 PDF 上传键。');
  let project;
  if (input.projectRun || input.projectPlan) {
    if (!input.projectRun || !input.projectPlan) throw Error('语义数据需要 projectRun 和 projectPlan。');
    const state = read(path.join(path.resolve(base, input.projectRun), 'project-state.json')),
      plan = read(path.resolve(base, input.projectPlan));
    if (state.status !== 'complete' || state.planHash !== hash(plan)) throw Error('创建计划或执行状态不完整/已变化。');
    if (
      String(state.runtime.project.id) !== declarationId ||
      String(state.target.shId) !== selector.shId ||
      String(plan.target.shId) !== selector.shId
    )
      throw Error('创建执行目录与当前目标不一致。');
    project = { state, plan };
  }

  const stableProject = project && {
    planHash: project.state.planHash,
    target: project.state.target,
    project: { id: project.state.runtime.project.id, formId: project.state.runtime.project.formId },
    pages: Object.fromEntries(
      Object.entries(project.state.runtime.pages).map(([k, p]) => [k, { id: p.id, formId: p.formId }]),
    ),
    fields: Object.fromEntries(
      Object.entries(project.state.runtime.fields).map(([k, f]) => [
        k,
        {
          id: f.id,
          formId: f.formId,
          pageId: f.pageId,
          refForm: f.refForm,
          paramType: f.paramType,
          parentKey: f.parentKey,
        },
      ]),
    ),
  };
  return {
    input,
    base,
    selector,
    declarationId,
    uploads,
    project,
    jobHash: hash({ input, uploads, project: stableProject }),
    legacyJobHash: hash({ input, uploads, project }),
  };
}
function resolveValues(value, uploads) {
  if (Array.isArray(value)) return value.map((x) => resolveValues(x, uploads));
  if (value && typeof value === 'object') {
    if (Object.hasOwn(value, '$upload')) {
      if (Object.keys(value).length !== 1 || !Object.hasOwn(uploads, value.$upload)) throw Error('未知上传引用。');
      return uploads[value.$upload].url;
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveValues(v, uploads)]));
  }
  return value;
}
function rowsFor(job, pages, uploads, subforms = {}) {
  const input = job.input;
  if (!job.project) {
    if (!input.rowsByPage || input.rowsByPageKey) throw Error('独立填报需要 rowsByPage；语义键需创建计划。');
    for (const key of Object.keys(input.rowsByPage))
      if (!pages.some((p) => String(p.id) === key)) throw Error('答案引用了当前表单之外的页面。');
    return resolveValues(input.rowsByPage, uploads);
  }
  if (!input.rowsByPageKey || input.rowsByPage) throw Error('语义填报需要 rowsByPageKey。');
  const { state, plan } = job.project,
    rows = {};
  for (const key of Object.keys(input.rowsByPageKey))
    if (!plan.pages.some((p) => p.key === key)) throw Error('未知页面语义键。');
  for (const p of plan.pages) {
    const actual = pages.find((x) => String(x.id) === String(state.runtime.pages[p.key]?.id));
    if (!actual || actual.pageName !== p.name) throw Error('当前页面与创建映射不一致。');
    const defs = visible(fieldsOf(actual));
    for (const f of p.fields) {
      const live = defs.find((x) => String(x.id) === String(state.runtime.fields[f.key]?.id));
      if (!live || live.fieldName !== f.name || live.paramType !== f.type) throw Error('当前字段与创建映射不一致。');
      if (f.type === 'subForm') {
        const saved = state.runtime.fields[f.key];
        if (String(live.refForm) !== String(saved.refForm)) throw Error('子表与创建映射不一致：' + f.key);
        for (const c of f.columns) {
          const old = state.runtime.fields[c.key],
            now = (subforms[live.id] || []).find((x) => String(x.id) === String(old?.id));
          if (
            !old ||
            !now ||
            now.fieldName !== c.name ||
            now.paramType !== c.type ||
            String(now.formId) !== String(live.refForm) ||
            String(now.formId) !== String(old.formId) ||
            String(now.pageId) !== String(old.pageId)
          )
            throw Error('子表列与创建映射不一致：' + c.key);
        }
      }
    }
    const source = input.rowsByPageKey[p.key];
    if (!Array.isArray(source)) throw Error('缺少语义页面答案：' + p.key);
    rows[actual.id] = source.map((row) => {
      for (const key of Object.keys(row))
        if (!p.fields.some((f) => f.key === key)) throw Error('未知字段语义键：' + key);
      return Object.fromEntries(
        p.fields.map((f) => {
          let value = row[f.key];
          if (f.type === 'subForm' && value !== undefined) {
            if (!Array.isArray(value)) throw Error('子表需要行数组。');
            value = value.map((r) => {
              for (const key of Object.keys(r))
                if (!f.columns.some((c) => c.key === key)) throw Error('未知子表列语义键。');
              return Object.fromEntries(f.columns.map((c) => [c.name, r[c.key]]));
            });
          }
          return [f.name, value];
        }),
      );
    });
  }
  return resolveValues(rows, uploads);
}
async function snapshot(job, session, call) {
  const p = (await call('get', '/mms/declaration/detail', { id: job.declarationId, userId: session.userId })).data
    ?.declaration;
  if (!p || String(p.id) !== job.declarationId || String(p.shId) !== session.shId) throw Error('申报项目归属不一致。');
  id(p.formId, 'formId');
  if (!Number.isInteger(p.declarationSubject)) throw Error('项目申报对象类型缺失，不能猜测提交参数。');
  if (job.project && String(p.formId) !== String(job.project.state.runtime.project.formId)) throw Error('主表已变化。');
  const types = (await call('get', '/mms/declaration/projectType/projectTypes', { declareId: p.id })).data;
  if (!Array.isArray(types)) throw Error('申报类型响应不支持。');
  const matches = types.filter(
    (t) =>
      !t.deleted &&
      (job.input.target.projectTypeId === undefined || String(t.id) === String(job.input.target.projectTypeId)),
  );
  if (matches.length !== 1) throw Error('申报类型不唯一，需要明确 projectTypeId。');
  const category = matches[0];
  if (String(category.shId) !== session.shId || String(category.declarationId) !== job.declarationId)
    throw Error('申报类型归属不一致。');
  const pages = (
    await call('form', '/mms/declaration/form/pageWithAnswer', {
      declareId: p.id,
      formId: p.formId,
      recordId: '',
      projectTypeId: category.id,
    })
  ).data;
  if (!Array.isArray(pages) || !pages.length || new Set(pages.map((x) => String(x.id))).size !== pages.length)
    throw Error('实时主表页面不完整。');
  const subforms = {},
    refs = new Set();
  for (const pg of pages) {
    if (String(pg.shId) !== session.shId || String(pg.formId) !== String(p.formId)) throw Error('页面归属不一致。');
    for (const f of visible(fieldsOf(pg))) {
      if (String(f.pageId) !== String(pg.id) || String(f.formId) !== String(p.formId)) throw Error('字段归属不一致。');
      if (f.paramType !== 'subForm') continue;
      if (refs.has(String(f.refForm))) throw Error('共享子表尚不能准确区分答案，本地编码需扩展。');
      refs.add(String(f.refForm));
      const sub = (await call('get', '/mms/form/pageWithAnswer', { formId: f.refForm, recordId: '' })).data;
      if (
        !Array.isArray(sub) ||
        sub.length !== 1 ||
        String(sub[0].shId) !== session.shId ||
        String(sub[0].formId) !== String(f.refForm)
      )
        throw Error('子表归属不一致。');
      subforms[f.id] = visible(fieldsOf(sub[0]));
      for (const c of subforms[f.id])
        if (String(c.formId) !== String(f.refForm) || String(c.pageId) !== String(sub[0].id))
          throw Error('子表列归属不一致。');
    }
  }
  return { project: p, category, pages, subforms, schema: schema(pages, subforms) };
}
function payloadFor(job, session, snap, uploads) {
  if (![1, 2, 3].includes(snap.project.declarationSubject))
    throw Error('当前 MMS 测试入口支持集体类1、人才类2及项目类3；其他申报对象需补充参数契约，不代表服务端禁止。');
  const formPages = serializePages(snap.pages, rowsFor(job, snap.pages, uploads, snap.subforms), snap.subforms);
  function checkAssets(fields) {
    for (const f of fields) {
      if (['imgUpload', 'fullInput', 'fileUpload', 'multiFileUpload'].includes(f.paramType))
        for (const a of f.answerItems) {
          const u = new URL(a.answer);
          if (
            u.protocol !== 'https:' ||
            !['mms.shanghuiyidisk.com', 'console.shanghuiyidisk.com', 'pcweb.shanghuiyidisk.com'].includes(
              u.hostname,
            ) ||
            !decodeURIComponent(u.pathname).startsWith('/shy/' + session.shId + '/')
          )
            throw Error('附件或富文本资源不属于当前协会。');
        }
      for (const row of f.subFieldAnswers || []) checkAssets(row.fields);
    }
  }
  for (const p of formPages) for (const g of p.pageFieldAnswers) checkAssets(g.fields);
  return {
    formPages,
    declarationId: job.declarationId,
    declarationSubject: snap.project.declarationSubject,
    userId: session.userId,
    memberId: session.memberId,
    shId: session.shId,
    formId: String(snap.project.formId),
    projectTypeId: String(snap.category.id),
    projectType: snap.category.name,
    auditCompany: 0,
  };
}
function assertRecord(record, job, session) {
  for (const [key, expected] of Object.entries({
    shId: session.shId,
    userId: session.userId,
    declarationId: job.declarationId,
  })) {
    if (String(record?.[key]) !== expected) throw Error('申报记录不属于当前目标/申请人。');
  }
  id(record.id, 'recordId');
}
function compareAnswers(expected, pages, children) {
  let checks = 0;
  function compareFields(wanted, actual) {
    for (const e of wanted) {
      const a = actual.find((x) => String(x.id) === String(e.id));
      assert.ok(a, '答案字段不存在：' + e.fieldName);
      assert.deepEqual(
        (a.answerItems || []).map((x) => x.answer),
        e.answerItems.map((x) => x.answer),
        '答案未保存：' + e.fieldName,
      );
      for (const [i, item] of e.answerItems.entries())
        for (const key of ['bizValue', 'otherOption', 'selectNum'])
          if (item[key] !== undefined && item[key] !== '')
            assert.equal(a.answerItems[i][key], item[key], key + ' 未保存：' + e.fieldName);
      checks++;
      if (e.paramType === 'subForm') {
        const sub = children.find((x) => String(x.formId) === String(a.refForm));
        assert.ok(sub, '子表答案不存在');
        assert.equal(sub.pageFieldAnswers.length, e.subFieldAnswers.length, '子表行数不一致');
        e.subFieldAnswers.forEach((g, i) => compareFields(g.fields, sub.pageFieldAnswers[i].fields));
      }
    }
  }
  assert.equal(pages.length, expected.length, '答案页面集合不一致');
  for (const p of expected) {
    const actual = pages.find((x) => String(x.id) === String(p.id));
    assert.ok(actual, '答案页面不存在');
    assert.equal(actual.pageFieldAnswers.length, p.pageFieldAnswers.length, '重复页面组数不一致');
    p.pageFieldAnswers.forEach((g, i) => compareFields(g.fields, actual.pageFieldAnswers[i].fields));
  }
  return checks;
}
async function verifyAnswers(job, session, snap, call, payload, recordId) {
  const record = (await call('get', '/mms/declaration/recordDetail', { recordId })).data?.record;
  assertRecord(record, job, session);
  assert.equal(String(record.id), recordId);
  assert.equal(String(record.projectTypeId), String(snap.category.id));
  const pages = (
    await call('form', '/mms/declaration/form/pageWithAnswer', {
      declareId: job.declarationId,
      formId: snap.project.formId,
      recordId,
      projectTypeId: snap.category.id,
    })
  ).data;
  const formIds = snap.pages
    .flatMap((p) =>
      visible(fieldsOf(p))
        .filter((f) => f.paramType === 'subForm')
        .map((f) => String(f.refForm)),
    )
    .join(',');
  const children = formIds ? (await call('get', '/mms/form/subFormAnswers', { recordId, formIds })).data : [];
  const fieldAnswerChecks = compareAnswers(payload.formPages, pages, children);
  return { record, pages, children, fieldAnswerChecks };
}
function matchState(state, job, session) {
  if (
    ![job.jobHash, ...(state.version === 1 ? [job.legacyJobHash] : [])].includes(state.jobHash) ||
    JSON.stringify(state.identity) !== JSON.stringify(identityKeys(session))
  )
    throw Error('计划或选定身份与执行记录不一致。');
}
const identityKeys = (session) => Object.fromEntries(ID_KEYS.map((k) => [k, session[k]]));
function responseId(response, mode) {
  return id(
    mode === 'draft' && typeof response.data === 'string' ? response.data : response.data?.subjectId,
    'recordId',
  );
}
function verification(job, result, recordId) {
  const r = result.record,
    nodeType = r.processUserBo?.nodeType;
  const draft =
    r.recordStatusShow === '草稿'
      ? true
      : r.processId && String(r.processId) !== '0' && nodeType && nodeType !== 'start'
      ? false
      : null;
  const submissionStateVerified = draft !== null && draft === (job.input.mode === 'draft');
  return {
    verified: submissionStateVerified,
    answersVerified: true,
    submissionStateVerified,
    recordId,
    fieldAnswerChecks: result.fieldAnswerChecks,
    status: r.status,
    statusShow: r.recordStatusShow,
    nodeType,
    draft,
    submissionState: {
      expected: job.input.mode,
      observed: draft === null ? 'unknown' : draft ? 'draft' : 'submitted',
      reason: submissionStateVerified ? 'matched' : '服务端状态与请求意图不符或依据不足',
    },
    wordTextVerified: false,
    pdfVerified: false,
    layoutVerified: false,
    at: new Date().toISOString(),
  };
}
async function verifyNode(call, recordId, url) {
  if (typeof url !== 'string' || !url) return false;
  const process = (await call('get', '/mms/declaration/getUploadApplyProcess', { recordId })).data;
  return (
    Array.isArray(process) &&
    process
      .flatMap((x) => x.formPages || [])
      .flatMap((x) => x.pageFieldAnswers || [])
      .flatMap((x) => x.fields || [])
      .some((f) => f.fieldProperty === 'applyDoc' && f.answerItems?.some((a) => a.answer === url))
  );
}
async function execute({ mode, inputFile, runDir, out, submit = false, recordId, recoverLock = false }, deps = {}) {
  if (!['inspect', 'scaffold', 'preview', 'apply', 'verify', 'resume', 'reconcile', 'status'].includes(mode))
    throw Error('未知 test 模式');
  if (mode === 'status') {
    if (!runDir) throw Error('status需要run-dir');
    return require('./test-run.cjs').summary(path.resolve(runDir));
  }
  if (!['apply', 'resume'].includes(mode) && submit) throw Error('--submit 只用于 apply/resume。');
  if (['apply', 'resume'].includes(mode) && !submit) mode = 'preview';
  const job = loadInput(inputFile, !['inspect', 'scaffold'].includes(mode));
  const session = deps.session;
  const call = (method, route, params) => deps.call(session, method, route, params);
  const snap = await snapshot(job, session, call);
  if (deps.previewSchema) assert.deepEqual(snap.schema, deps.previewSchema, '预览后的申报表已变化');
  if (mode === 'scaffold') return require('./scaffold.cjs').generate({ job, session, snap, out });
  if (mode === 'inspect') {
    if (!out) throw Error('inspect 需要新 --out 文件。');
    const result = {
      target: {
        ...job.selector,
        declarationId: job.declarationId,
        formId: String(snap.project.formId),
        projectTypeId: String(snap.category.id),
      },
      title: snap.project.title,
      pages: snap.pages,
      subforms: snap.subforms,
      rowsByPage: Object.fromEntries(
        snap.pages.map((p) => [
          p.id,
          [
            Object.fromEntries(
              visible(fieldsOf(p)).map((f) => [
                f.fieldName,
                f.paramType === 'subForm'
                  ? [Object.fromEntries(visible(snap.subforms[f.id]).map((c) => [c.fieldName, '']))]
                  : '',
              ]),
            ),
          ],
        ]),
      ),
    };
    save(path.resolve(out), result);
    return { mode, onlineValidated: true, pages: snap.pages.length, out: path.resolve(out) };
  }

  const previewUploads = Object.fromEntries(
    Object.entries(job.uploads).map(([k, u]) => [
      k,
      { ...u, url: 'https://mms.shanghuiyidisk.com/shy/' + session.shId + '/preview/' + k },
    ]),
  );
  const preview = payloadFor(job, session, snap, previewUploads);
  if (mode === 'preview') {
    if (!out) throw Error('preview 需要新 --out 文件。');
    save(path.resolve(out), {
      mode: job.input.mode,
      ready: true,
      onlineValidated: true,
      writing: false,
      identity: identity(session),
      schema: snap.schema,
      payload: preview,
      uploads: job.uploads,
      signoff: job.input.signoff || null,
    });
    return { mode: 'preview', ready: true, writing: false, pages: preview.formPages.length, out: path.resolve(out) };
  }
  if (!runDir) throw Error('apply/verify 需要 --run-dir。');
  const dir = path.resolve(runDir);
  async function finalVerify(state, chosen = state.recordId) {
    const result = await verifyAnswers(job, session, snap, call, read(path.join(dir, 'payload.json')), chosen);
    const report = verification(job, result, chosen);
    report.nodeAttachmentVerified = job.input.signoff
      ? await verifyNode(call, chosen, state.uploads[job.input.signoff.upload]?.url)
      : null;
    report.verified = report.verified && report.nodeAttachmentVerified !== false;
    return report;
  }
  if (['verify', 'reconcile'].includes(mode)) {
    const state = read(path.join(dir, 'test-state.json'));
    matchState(state, job, session);
    assert.deepEqual(snap.schema, state.schema, '当前表单定义已变化');
    const responseFile = path.join(dir, 'commit-result.json');
    const responseRecord = fs.existsSync(responseFile) ? responseId(read(responseFile), job.input.mode) : null;
    const chosen = id(recordId || state.recordId || responseRecord, 'recordId');
    if ((state.recordId && chosen !== state.recordId) || (responseRecord && chosen !== responseRecord))
      throw Error('指定记录与本次写入记录不一致。');
    const pending = read(path.join(dir, 'commit.pending.json'));
    if (pending.payloadHash !== hash(read(path.join(dir, 'payload.json')))) throw Error('原提交证据不匹配');
    const report = await finalVerify(state, chosen);
    let output = out || path.join(dir, 'verification.json');
    if (!out && fs.existsSync(output)) output = path.join(dir, 'verification-' + Date.now() + '.json');
    save(path.resolve(output), report);
    return report;
  }
  return require('./test-run.cjs').write({
    mode,
    dir,
    job,
    session,
    snap,
    call,
    deps,
    recordId,
    recoverLock,
    helpers: {
      save,
      hash,
      id,
      identityKeys,
      matchState,
      responseId,
      snapshot,
      payloadFor,
      verifyAnswers,
      verification,
      verifyNode,
      assertRecord,
      buildUploadNodePayload,
      finalVerify,
      upload: deps.upload,
    },
  });
}

module.exports = { loadInput, execute };
