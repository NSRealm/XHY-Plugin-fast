'use strict';
const fs = require('node:fs'),
  { createHash } = require('node:crypto');
const { scopeAdminParams: scopeParams } = require('../../sign.mjs'),
  { redact } = require('../../dpapi.mjs'),
  { id } = require('../identity.cjs');
// C6: extract string secret values for dpapi.redact(value, secrets[]).
const secrets = (s) => [s?.token, s?.zToken, ...(s?.cookies || []).map((c) => c?.value)].filter(Boolean);
const catalog = {};
for (const [method, mode, paths] of [
  [
    'get',
    'read',
    [
      '/declaration/list',
      '/declaration/detail',
      '/form/pageWithAnswer',
      '/declaration/projectType/projectTypes',
      '/declaration/docTemplate/list',
      '/declaration/process/getNodesByTemplateId',
      '/declaration/form/mappingOptions',
    ],
  ],
  ['get', 'export', ['/declaration/getApplyDocByDeclarationRecordId']],
  ['form', 'read', ['/declaration/form/pageWithAnswer']],
  [
    'json',
    'write',
    [
      '/declaration/create',
      '/declaration/update',
      '/declaration/form/addPage',
      '/declaration/form/updatePage',
      '/form/save',
      '/declaration/form/mapField',
      '/declaration/projectType/addType',
      '/declaration/projectType/update',
      '/declaration/docTemplate/add',
      '/declaration/docTemplate/update',
      '/declaration/process/addProcessNode',
      '/declaration/process/updateProcessNode',
    ],
  ],
  ['form', 'write', ['/form/movePage']],
])
  for (const p of paths) catalog[p] = { method, mode };
function validateIds(v, k = '') {
  if (v && typeof v === 'object') {
    for (const [key, x] of Object.entries(v)) validateIds(x, key);
  } else if (/(?:^id$|Id$|^refForm$)/.test(k) && typeof v === 'number' && !Number.isSafeInteger(v))
    throw Error(k + '长ID必须为字符串');
}
function prepare(endpoint, method, params, shId) {
  const c = catalog[endpoint];
  if (!c || c.method !== method) throw Error('本工具未编码该路径或方法；先补契约，不能推断服务端禁止');
  if (!params || Array.isArray(params) || typeof params !== 'object') throw Error('参数必须是对象');
  validateIds(params);
  function nested(v) {
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      if (k === 'shId' && String(x) !== shId) throw Error('嵌套shId不符');
      nested(x);
    }
  }
  nested(params);
  const scoped = scopeParams(params, { shId });
  if (endpoint.endsWith('/pageWithAnswer') && scoped.recordId !== '')
    throw Error('本工具配置查询需显式recordId为空；不查询申请人答卷');
  if (endpoint === '/declaration/create') {
    if (
      !scoped.title ||
      ![1, 2, 3].includes(scoped.declarationSubject) ||
      !scoped.publishTime ||
      !scoped.endTime ||
      !scoped.contentUrl
    )
      throw Error('创建缺少主题、主体、日期或介绍URL');
    if (scoped.publishStatus === undefined) scoped.publishStatus = false;
  }
  if (endpoint === '/declaration/getApplyDocByDeclarationRecordId') {
    for (const k of ['recordId', 'templateId']) id(scoped[k], k);
    if (Object.keys(scoped).some((k) => !['recordId', 'templateId', 'shId', 'branchId'].includes(k)))
      throw Error('导出按已提交记录和当前模板生成，不接受替换答案或任意模板URL');
  }
  return { ...c, endpoint, params: scoped };
}
async function guard(session, op, target, call) {
  const a = op.params,
    e = op.endpoint,
    sh = String(session.shId);
  const resource = (url) => {
    if (!url) return;
    let u;
    try {
      u = new URL(url);
    } catch {
      throw Error('资源URL无效');
    }
    if (
      u.protocol !== 'https:' ||
      u.hostname !== 'console.shanghuiyidisk.com' ||
      !decodeURIComponent(u.pathname).startsWith('/shy/' + sh + '/')
    )
      throw Error('资源不属于目标协会；先上传到目标协会');
  };
  resource(a.contentUrl);
  resource(a.docTemplate);
  for (const row of a.templateTypeBoList || []) resource(row.docUrl);
  if (e === '/declaration/create') {
    for (const k of ['id', 'formId', 'processTemplateId', 'expertAcceptanceForm'])
      if (a[k]) throw Error('创建不能复用已有对象ID');
    if (a.docTemplates?.length) throw Error('先创建再绑定新模板');
    const matches = (await call(session, 'get', '/declaration/list', { page: 1, size: 100, title: a.title })).data;
    if (matches.list?.some((x) => x.title === a.title) || Number(matches.total) > 100)
      throw Error('存在同名项目或匹配结果未查全；先核对，不重复创建');
    return;
  }
  const targetId = id(target, 'declaration-id'),
    d = (await call(session, 'get', '/declaration/detail', { id: targetId })).data;
  if (String(d?.shId) !== sh || String(d.id) !== targetId) throw Error('项目归属不符');
  for (const k of ['declareId', 'declarationId'])
    if (a[k] !== undefined && String(a[k]) !== targetId) throw Error(k + '不匹配目标');
  if (e === '/declaration/getApplyDocByDeclarationRecordId') {
    const record = (await call(session, 'get', '/declaration/recordDetail', { recordId: a.recordId })).data;
    if (
      String(record?.id) !== String(a.recordId) ||
      String(record?.shId) !== sh ||
      String(record?.declarationId) !== targetId
    )
      throw Error('答卷不属于目标项目或协会');
    const templates = (
      await call(session, 'get', '/declaration/docTemplate/list', { declarationId: targetId, type: 1 })
    ).data;
    if (!templates.some((t) => String(t.id) === String(a.templateId))) throw Error('申报模板不属于目标项目');
    return;
  }
  if (e === '/declaration/update') {
    if (String(a.id) !== targetId) throw Error('编辑目标ID不符');
    if (a.deleted) throw Error('删除未编码，另行核对契约和数据影响');
    for (const k of ['formId', 'processTemplateId', 'expertAcceptanceForm'])
      if (a[k] !== undefined && String(a[k]) !== String(d[k])) throw Error('不能换用外部' + k);
    if (a.docTemplates && JSON.stringify(a.docTemplates) !== JSON.stringify(d.docTemplates))
      throw Error('请通过模板接口修改模板');
    return;
  }
  if (e.startsWith('/declaration/projectType/')) {
    if (String(a.declarationId) !== targetId) throw Error('类型归属参数不符');
    if (e.endsWith('/update')) {
      const rows = (await call(session, 'get', '/declaration/projectType/projectTypes', { declareId: targetId })).data;
      if (!rows.some((x) => String(x.id) === String(a.id))) throw Error('类型不属于项目');
    }
    return;
  }
  if (e.startsWith('/declaration/docTemplate/')) {
    if (String(a.declarationId) !== targetId) throw Error('模板归属参数不符');
    const rows = (
      await call(session, 'get', '/declaration/docTemplate/list', { declarationId: targetId, type: a.type ?? 1 })
    ).data;
    const current = rows.find((x) => String(x.id) === String(a.id));
    if (e.endsWith('/update') && !current) throw Error('模板不属于项目');
    const types = (await call(session, 'get', '/declaration/projectType/projectTypes', { declareId: targetId })).data;
    for (const r of a.templateTypeBoList || []) {
      if (String(r.declarationId) !== targetId || String(r.templateId) !== String(current?.id ?? 0))
        throw Error('模板行引用不符');
      if (String(r.projectTypeId) !== '0' && !types.some((x) => String(x.id) === String(r.projectTypeId)))
        throw Error('业务类型不属于项目');
      if (r.id && !current?.templateTypeBoList?.some((x) => String(x.id) === String(r.id)))
        throw Error('模板配置行不属于当前模板');
    }
    return;
  }
  if (e.startsWith('/declaration/process/')) {
    if (!['start', 'end', 'uploadDeclareApplyDoc'].includes(a.type))
      throw Error('此封装仅核验开始、结束和申报书上传节点；其他审核人/表单需补归属契约');
    if (
      (a.approvers || []).some((x) => x.type !== 'applyUser' || String(x.id) !== '0') ||
      (a.operatorId || []).some((x) => String(x) !== '0')
    )
      throw Error('其他操作人需先补身份归属核验');
    if (String(a.templateId) !== String(d.processTemplateId) || String(a.declareId) !== targetId)
      throw Error('流程归属不符');
    const nodes = (
      await call(session, 'get', '/declaration/process/getNodesByTemplateId', {
        templateId: d.processTemplateId,
        declareId: targetId,
      })
    ).data;
    for (const k of ['id', 'passId', 'rejectId'])
      if (a[k] && !nodes.some((x) => String(x.id) === String(a[k]))) throw Error('流程节点引用不符');
    if (e.endsWith('/updateProcessNode') && !a.id) throw Error('更新节点需要id');
    if (a.declareTemplateBo?.templateId) {
      const ts = (await call(session, 'get', '/declaration/docTemplate/list', { declarationId: targetId, type: 1 }))
        .data;
      if (!ts.some((x) => String(x.id) === String(a.declareTemplateBo.templateId))) throw Error('节点主模板不属于项目');
    }
    if (a.formId) throw Error('独立审核表单需另行核对归属后扩展工具');
    return;
  }
  const pages = (
    await call(session, 'form', '/declaration/form/pageWithAnswer', {
      declareId: targetId,
      formId: d.formId,
      recordId: '',
    })
  ).data;
  const ff = (pg) => pg.pageFieldAnswers.flatMap((x) => x.fields),
    forms = new Set([String(d.formId)]);
  if (e === '/form/save' && !forms.has(String(a.formId))) {
    for (let i = 0; i < pages.length; i++) {
      for (const f of ff(pages[i])) {
        if (f.paramType !== 'subForm' || !f.refForm || String(f.refForm) === '0' || forms.has(String(f.refForm)))
          continue;
        forms.add(String(f.refForm));
        const subs = (await call(session, 'get', '/form/pageWithAnswer', { formId: f.refForm, recordId: '' })).data;
        if (subs.some((x) => String(x.shId) !== sh)) throw Error('子表归属错误');
        pages.push(...subs);
      }
    }
  }
  if (pages.some((pg) => String(pg.shId) !== sh)) throw Error('页面协会不符');
  if (e === '/declaration/form/addPage') {
    if (String(a.formId) !== String(d.formId) || String(a.declareId) !== targetId) throw Error('新页面归属错误');
    return;
  }
  if (e === '/declaration/form/mapField') {
    if (!pages.flatMap(ff).some((f) => String(f.id) === String(a.fieldId))) throw Error('映射字段不属于项目');
    if (String(a.refId) !== '-1') throw Error('字段池来源未实现归属核验；先补契约');
    return;
  }
  const page = pages.find((x) => String(x.id) === String(a.pageId ?? a.id) && String(x.formId) === String(a.formId));
  if (!page) throw Error('页面/表单不属于项目');
  if (e === '/form/save') {
    if (a.pageNum !== undefined && String(a.pageNum) !== String(page.id)) throw Error('pageNum必须与pageId相同');
    const f = a.id ? ff(page).find((x) => String(x.id) === String(a.id)) : null;
    if (a.id && !f) throw Error('字段不属于页面');
    if (a.refForm && String(a.refForm) !== '0' && String(a.refForm) !== String(f?.refForm))
      throw Error('不能复用外部子表');
    if (a.refId !== undefined && String(a.refId) !== '-1' && String(a.refId) !== String(f?.refId))
      throw Error('新字段池关联需使用已核对契约');
  }
}
function save(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { flag: 'wx' });
}
async function run({ session, endpoint, method, params, target, submit = false, out, call }) {
  const op = prepare(endpoint, method, params, id(session.shId, 'shId'));
  if (op.mode !== 'read' && !submit) {
    const preview = { preview: true, method, endpoint, params: op.params, requiresOnlineOwnershipCheck: true };
    if (out) save(out, preview);
    return preview;
  }
  if (!out) throw Error('执行必须指定新的--out文件');
  if (fs.existsSync(out) || fs.existsSync(out + '.pending')) throw Error('输出或执行标记已存在，先回查，不重放');
  if (op.mode === 'write' || endpoint === '/declaration/getApplyDocByDeclarationRecordId')
    await guard(session, op, target, call);
  if (op.mode === 'write')
    save(out + '.pending', {
      endpoint,
      method,
      shId: String(session.shId),
      target: target ?? null,
      at: new Date().toISOString(),
      requestSha256: createHash('sha256').update(JSON.stringify(op.params)).digest('hex'),
    });
  try {
    const r = await call(session, method, endpoint, op.params);
    if (endpoint === '/declaration/detail' && String(r.data?.shId) !== String(session.shId))
      throw Error('详情协会归属不符');
    if (
      endpoint.endsWith('/pageWithAnswer') &&
      (!Array.isArray(r.data) ||
        r.data.some((pg) => String(pg.shId) !== String(session.shId) || String(pg.formId) !== String(op.params.formId)))
    )
      throw Error('定义查询返回了其他协会或表单');
    if (endpoint === '/declaration/list' && r.data?.list?.some((x) => String(x.shId) !== String(session.shId)))
      throw Error('列表返回了其他协会项目');
    save(out, { phase: 'response', verified: false, ...redact(r, secrets(session)) });
    return { out, errno: r.errno, verified: false };
  } catch (error) {
    save(out, { phase: 'error-or-unknown', message: String(redact(error.message, secrets(session))), automaticRetry: false });
    throw error;
  }
}
module.exports = { catalog, prepare, guard, run, save };
