'use strict';

const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  { spawnSync } = require('node:child_process');
const W = require('./workflow.cjs'),
  C = require('./core.cjs'),
  S = require('../identity.cjs');
const VERSION = 1,
  keyRE = /^[a-z][a-z0-9_-]*$/;
const ROLES = { project: 6, person: 5, company: 4, talent: 29, team: 30, general: -1 };
const TYPES = new Set(require('./capabilities.cjs').CREATE_TYPES);
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
function atomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}
const fields = (pg) => pg.pageFieldAnswers.flatMap((g) => g.fields);
function unique(rows, test, label) {
  const found = rows.filter(test);
  if (found.length !== 1) throw Error(label + '需要唯一匹配，实际 ' + found.length);
  return found[0];
}
function keys(obj, allowed, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error(label + '必须是对象');
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) throw Error(label + '不支持属性 ' + k);
}
function clean(f) {
  const x = { ...f };
  for (const k of [
    'answer',
    'answerItems',
    'subFormAnswers',
    'subFieldAnswers',
    'createTime',
    'updateTime',
    'dynamicFieldId',
    'answerMapKey',
    'questionTitle',
  ])
    delete x[k];
  return x;
}
function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) return false;
  const d = new Date(value.replace(' ', 'T') + 'Z');
  return Number.isFinite(+d) && d.toISOString().slice(0, 19).replace('T', ' ') === value;
}
function normalize(plan, base, { checkFiles = true } = {}) {
  keys(plan, ['version', 'target', 'project', 'pages', 'unusedDefaults', 'category', 'templates', 'signoff'], '计划');
  if (plan.version !== 1) throw Error('业务计划需要version:1');
  keys(plan.target, ['shId', 'branchId', 'adminId', 'chamberName'], 'target');
  S.id(plan.target.shId, 'shId');
  for (const k of ['branchId', 'adminId']) if (plan.target[k] !== undefined) S.id(plan.target[k], k);
  keys(
    plan.project,
    ['title', 'subject', 'publishTime', 'endTime', 'publishStatus', 'introduction', 'note', 'settings'],
    'project',
  );
  const p = plan.project;
  if (
    !p.title ||
    typeof p.title !== 'string' ||
    ![1, 2, 3].includes(p.subject) ||
    !date(p.publishTime) ||
    !date(p.endTime) ||
    p.publishTime >= p.endTime
  )
    throw Error('项目名称、主体或申报时间不完整/无效');
  if (p.publishStatus !== undefined && typeof p.publishStatus !== 'boolean') throw Error('publishStatus必须是布尔值');
  if (p.settings)
    keys(
      p.settings,
      [
        'applyCompanyCheck',
        'applyUserCheck',
        'applySubmitCheck',
        'isDistinctUser',
        'isCheckRepeat',
        'openWaterMark',
        'waterMark',
        'isTrimMean',
        'allowReviewHistory',
        'enableMultiWorkGroup',
        'blindReviewEnabled',
        'commentEditable',
      ],
      'project.settings',
    );
  const files = [];
  function file(f, label) {
    keys(f, ['file', 'sha256'], label);
    if (typeof f.file !== 'string' || !/^[a-f0-9]{64}$/.test(f.sha256 || '')) throw Error(label + '需要file和sha256');
    const value = { file: path.resolve(base, f.file), sha256: f.sha256 };
    if (checkFiles && W.digest(fs.readFileSync(value.file)) !== value.sha256) throw Error(label + '源文件哈希变化');
    files.push(value);
    return value;
  }
  const intro = file(p.introduction, 'introduction');
  if (!Array.isArray(plan.pages) || !plan.pages.length) throw Error('需要pages');
  if (!['hide', 'keep'].includes(plan.unusedDefaults || 'hide')) throw Error('unusedDefaults为hide或keep');
  const pageKeys = new Set(),
    fieldKeys = new Set(),
    roleKeys = new Set(),
    definitions = [];
  function field(f, pageKey, parentKey) {
    keys(
      f,
      [
        'key',
        'name',
        'type',
        'required',
        'reuse',
        'options',
        'limits',
        'tip',
        'fullTips',
        'regEx',
        'defaultValue',
        'editable',
        'canExport',
        'template',
        'repeat',
        'columns',
      ],
      'field',
    );
    if (!keyRE.test(f.key) || fieldKeys.has(f.key) || typeof f.name !== 'string' || !f.name || !TYPES.has(f.type))
      throw Error('字段key重复或名称/类型无效');
    fieldKeys.add(f.key);
    for (const k of ['required', 'editable', 'canExport', 'template'])
      if (f[k] !== undefined && typeof f[k] !== 'boolean') throw Error(f.key + '.' + k + '必须是布尔值');
    if (f.reuse) {
      keys(f.reuse, ['property', 'name'], 'reuse');
      if (Object.keys(f.reuse).length !== 1 || !Object.values(f.reuse)[0]) throw Error('reuse选property或name之一');
    }
    if (
      f.options &&
      (!Array.isArray(f.options) ||
        f.options.some((x) => typeof x !== 'string') ||
        new Set(f.options).size !== f.options.length)
    )
      throw Error('options为不重复的文本数组');
    if (f.limits)
      keys(
        f.limits,
        [
          'maxLimitLength',
          'dateSize',
          'alloweUploadFileType',
          'fileSize',
          'fileNum',
          'minFileNum',
          'allowZip',
          'multiAble',
          'submitLimit',
        ],
        'limits',
      );
    if (f.type === 'subForm') {
      if (parentKey) throw Error('嵌套子表尚未编码');
      if (!Number.isSafeInteger(f.repeat) || f.repeat < 1 || !Array.isArray(f.columns) || !f.columns.length)
        throw Error('子表需要repeat正整数与columns');
    } else if (f.columns || f.repeat !== undefined) throw Error('只有subForm使用repeat/columns');
    const d = { ...f, pageKey, parentKey, required: f.required ?? false };
    definitions.push(d);
    const names = new Set();
    for (const c of f.columns || []) {
      if (names.has(c.name)) throw Error('同子表列名重复');
      names.add(c.name);
      field(c, pageKey, f.key);
    }
    return d;
  }
  for (const pg of plan.pages) {
    keys(pg, ['key', 'name', 'role', 'repeat', 'required', 'fields'], 'page');
    if (
      !keyRE.test(pg.key) ||
      pageKeys.has(pg.key) ||
      typeof pg.name !== 'string' ||
      !pg.name ||
      !Object.hasOwn(ROLES, pg.role) ||
      !Array.isArray(pg.fields)
    )
      throw Error('页面定义无效');
    pageKeys.add(pg.key);
    if (pg.role !== 'general') {
      if (roleKeys.has(pg.role)) throw Error('业务页角色重复');
      roleKeys.add(pg.role);
    }
    if (pg.repeat !== undefined && (!Number.isSafeInteger(pg.repeat) || pg.repeat < 1))
      throw Error('重复页repeat须为正整数');
    if (pg.required !== undefined && typeof pg.required !== 'boolean') throw Error('页面required须为布尔值');
    const names = new Set();
    for (const f of pg.fields) {
      if (names.has(f.name)) throw Error('同页字段名称重复');
      names.add(f.name);
      field(f, pg.key);
    }
  }
  if (new Set(plan.pages.map((p) => p.name)).size !== plan.pages.length) throw Error('页面名称重复');
  const templates = [],
    templateKeys = new Set(),
    templatePages = new Set();
  let mainCount = 0;
  for (const t of plan.templates || []) {
    keys(t, ['key', 'kind', 'page', 'name', 'file', 'sha256', 'slots', 'obsoletePageIds'], 'template');
    if (!keyRE.test(t.key) || templateKeys.has(t.key) || !['main', 'page'].includes(t.kind) || !Array.isArray(t.slots))
      throw Error('模板key/kind/slots无效');
    templateKeys.add(t.key);
    if (t.kind === 'main') {
      mainCount++;
      if (t.page) throw Error('主模板不指定page');
    } else {
      if (!pageKeys.has(t.page) || templatePages.has(t.page)) throw Error('分页模板page错误或重复');
      templatePages.add(t.page);
    }
    const source = file({ file: t.file, sha256: t.sha256 }, 'template ' + t.key);
    templates.push({ ...t, ...source });
  }
  if (mainCount > 1) throw Error('固定流程目前支持一个默认主模板');
  if (plan.category) keys(plan.category, ['name', 'introduction'], 'category');
  if (plan.category && !plan.category.name) throw Error('申报类型需要name');
  if (plan.signoff) {
    keys(plan.signoff, ['name', 'fieldName', 'tip', 'required', 'fileSize'], 'signoff');
    if (mainCount !== 1) throw Error('签章流程需要一份主模板');
    if (plan.signoff.required !== undefined && typeof plan.signoff.required !== 'boolean')
      throw Error('signoff.required须为布尔值');
  }
  const mainRole = { 1: 'team', 2: 'talent', 3: 'project' }[p.subject];
  if (!roleKeys.has(mainRole)) throw Error('需要与主体对应的业务页角色 ' + mainRole);
  return {
    plan,
    hash: W.digest(JSON.stringify(plan)),
    intro,
    templates,
    definitions,
    files,
    unused: plan.unusedDefaults || 'hide',
  };
}
function fieldBody(def, page, order, base) {
  return {
    ...(base ? clean(base) : {}),
    formId: page.formId,
    pageId: page.id,
    pageNum: page.id,
    subjectType: 5,
    fieldName: def.name,
    paramType: def.type,
    fieldProperty: base?.fieldProperty || '',
    refId: base?.refId || '-1',
    required: def.required ?? false,
    onShow: 1,
    canExport: def.canExport ?? true,
    editable: def.editable ?? true,
    option: (def.options || []).map((t) => ({ t })),
    tipMsg: def.tip || '',
    fullTips: def.fullTips || '',
    regEx: def.regEx || '',
    defaultValue: def.defaultValue || '',
    sampleFileUrl: '',
    bzType: '',
    counterEnable: false,
    sortOrder: order,
    formParamLimit: {
      ...(def.type === 'date' ? { dateSize: 'day' } : {}),
      ...(def.limits || {}),
      ...(def.type === 'subForm' ? { multiAble: true, submitLimit: def.repeat } : {}),
    },
  };
}
function expectedField(body) {
  const keys = [
    'fieldName',
    'paramType',
    'fieldProperty',
    'refId',
    'required',
    'onShow',
    'canExport',
    'editable',
    'option',
    'tipMsg',
    'fullTips',
    'regEx',
    'defaultValue',
    'sortOrder',
    'formParamLimit',
  ];
  return Object.fromEntries(keys.map((k) => [k, body[k]]));
}
function pageBody(pg, project, id) {
  return {
    declareId: project.id,
    formId: project.formId,
    ...(id ? { id } : {}),
    pageName: pg.name,
    flag: ROLES[pg.role],
    multiAble: !!pg.repeat,
    multiLimit: pg.repeat || 0,
    required: pg.required ?? !!pg.repeat,
    showType: 1,
    nodeId: '',
    scoreLimit: 0,
    scoreMin: 0,
    scoreCategory: '0',
    splitByType: false,
  };
}
function expectedPage(body) {
  return Object.fromEntries(['pageName', 'flag', 'multiAble', 'multiLimit', 'required'].map((k) => [k, body[k]]));
}
function templateSpec(t, n, runtime) {
  const pageTemplates = new Set(n.templates.filter((x) => x.kind === 'page').map((x) => x.page));
  const required = n.definitions
    .filter(
      (d) =>
        (t.kind === 'page' ? d.pageKey === t.page : !pageTemplates.has(d.pageKey)) &&
        (d.template ?? !['fileUpload', 'multiFileUpload'].includes(d.type)),
    )
    .map((d) => d.key);
  return {
    bindings: { fields: runtime.fields, pages: runtime.pages },
    ...(t.kind === 'page' ? { pageKey: t.page } : {}),
    requiredFields: required,
    requiredPages: t.kind === 'main' ? [...pageTemplates] : [],
    edits: t.slots,
    obsoletePageIds: t.obsoletePageIds || [],
  };
}
function preflightTemplates(n, runDir, python, spawn = spawnSync) {
  if (!n.templates.length) return;
  const check = spawn(python, ['-B', '-X', 'utf8', '-c', 'import sys; assert sys.version_info.major == 3'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  });
  if (check.status !== 0) throw Error('Python不可用，请安装 Python 3；尚未发送业务请求');
  const runtime = { fields: {}, pages: {} },
    forms = {};
  let counter = 90000000000000000n;
  const id = () => String(counter++);
  const formId = id();
  for (const pg of n.plan.pages) runtime.pages[pg.key] = { id: id(), formId };
  for (const d of n.definitions) {
    if (d.type === 'subForm') forms[d.key] = id();
    runtime.fields[d.key] = {
      id: id(),
      paramType: d.type,
      pageId: runtime.pages[d.pageKey].id,
      formId: d.parentKey ? forms[d.parentKey] : formId,
      ...(d.parentKey ? { parentKey: d.parentKey } : {}),
      ...(d.type === 'subForm' ? { refForm: forms[d.key] } : {}),
    };
  }
  const dir = path.join(runDir, 'preflight');
  fs.mkdirSync(dir, { recursive: true });
  for (const t of n.templates) {
    const spec = path.join(dir, t.key + '-spec.json'),
      out = path.join(dir, t.key + '-report.json');
    atomic(spec, { ...templateSpec(t, n, runtime), sourceSha256: t.sha256 });
    // C1: force UTF-8 stdout and skip bytecode writes in packaged plugin directory.
    const result = spawn(
      python,
      ['-B', '-X', 'utf8', path.join(__dirname, 'docx_slots.py'), 'check-bind', t.file, '--spec', spec, '--output', out],
      { encoding: 'utf8', windowsHide: true },
    );
    if (result.status !== 0)
      throw Error('模板槽位预检失败 ' + t.key + ': ' + String(result.stderr || result.error || '').slice(0, 1000));
  }
}
async function execute({
  planFile,
  runDir,
  mode = 'apply',
  submit = false,
  session,
  python = 'python',
  recoverLock = false,
  retryUploadAuthorization = false,
  repairFile,
  deps = {},
}) {
  if (!['preview', 'preflight', 'apply', 'resume', 'verify', 'status', 'repair-tips'].includes(mode))
    throw Error('project模式为preview/apply/resume/verify/status/repair-tips');
  const plan = readJSON(planFile),
    n = normalize(plan, path.dirname(path.resolve(planFile)), { checkFiles: mode !== 'status' });
  const summary = {
    title: plan.project.title,
    target: plan.target,
    pages: plan.pages.length,
    fields: n.definitions.filter((d) => !d.parentKey).length,
    subforms: n.definitions.filter((d) => d.type === 'subForm').length,
    columns: n.definitions.filter((d) => d.parentKey).length,
    templates: n.templates.length,
    signoff: !!plan.signoff,
    publishStatus: plan.project.publishStatus ?? false,
    unusedDefaults: n.unused,
  };
  if (mode === 'preview' || (['apply', 'resume'].includes(mode) && !submit))
    return { preview: true, ...summary, onlineOwnershipVerified: false, templateSlotsVerified: false };
  if (!runDir) throw Error('需要--run-dir');
  runDir = path.resolve(runDir);
  const metaFile = path.join(runDir, 'project-state.json');
  if (mode === 'preflight') {
    let sdkAvailable = true;
    try {
      (deps.resolveSDK || require.resolve)('cos-nodejs-sdk-v5');
    } catch {
      sdkAvailable = false;
    }
    preflightTemplates(n, runDir, python, deps.spawn || spawnSync);
    const result = {
      ...summary,
      ready: sdkAvailable,
      writing: false,
      onlineOwnershipVerified: false,
      templateSlotsVerified: true,
      sdkAvailable,
      capabilities: require('./capabilities.cjs').matrix(),
    };
    fs.mkdirSync(runDir, { recursive: true });
    atomic(path.join(runDir, 'preflight-report.json'), result);
    return result;
  }
  if (mode === 'status') {
    const m = readJSON(metaFile);
    if (m.planHash !== n.hash) throw Error('业务计划已改变');
    return m;
  }
  fs.mkdirSync(runDir, { recursive: true });
  const lock = path.join(runDir, 'project.lock');
  if (recoverLock && fs.existsSync(lock)) {
    const l = readJSON(lock);
    if (l.host !== os.hostname()) throw Error('锁属于另一主机');
    let alive = true;
    try {
      process.kill(l.pid, 0);
    } catch (e) {
      if (e.code === 'ESRCH') alive = false;
      else throw e;
    }
    if (alive) throw Error('项目进程仍在运行');
    fs.unlinkSync(lock);
  }
  let fd;
  try {
    fd = fs.openSync(lock, 'wx');
  } catch {
    throw Error('项目执行目录已锁定');
  }
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname() }));
  fs.closeSync(fd);
  let meta;
  const calls = path.join(runDir, 'reads');
  fs.mkdirSync(calls, { recursive: true });
  let seq = 0;
  try {
    const exists = fs.existsSync(metaFile);
    if (['resume', 'verify', 'repair-tips'].includes(mode) && !exists) throw Error('尚无项目执行状态');
    const fresh = () => ({
      version: VERSION,
      planHash: n.hash,
      target: plan.target,
      status: 'running',
      stages: [],
      runtime: { pages: {}, fields: {}, hidden: [], templates: {} },
    });
    let m = exists ? readJSON(metaFile) : fresh();
    if (mode === 'apply' && m.version === VERSION && m.planHash !== n.hash && m.stages.length === 0) m = fresh();
    if (m.version !== VERSION || m.planHash !== n.hash)
      throw Error('计划或执行器版本变化；恢复必须使用原计划与对应执行器');
    meta = m;
    for (const [key, repair] of Object.entries(meta.fieldTipRepairs || {})) {
      const def = n.definitions.find((d) => d.key === key),
        field = plan.pages.flatMap((p) => p.fields).find((d) => d.key === key);
      if (!def || !field || repair.originalTip !== (field.tip || '')) throw Error('提示修复与原计划不一致');
      Object.assign(def, repair.values);
      Object.assign(field, repair.values);
    }
    const save = () => atomic(metaFile, meta);
    if (mode !== 'verify') preflightTemplates(n, runDir, python, deps.spawn || spawnSync);
    if (!session) throw Error('缺少插件会话');
    for (const k of ['shId', 'branchId', 'adminId', 'chamberName'])
      if (plan.target[k] !== undefined && String(session[k] ?? 0) !== String(plan.target[k]))
        throw Error('会话目标不符 ' + k);
    const read = async (method, endpoint, params) => {
      const out = path.join(calls, Date.now() + '-' + seq++ + '.json');
      await deps.run({ session, method, endpoint, params, out });
      return readJSON(out).data;
    };
    await read('get', '/declaration/list', { page: 1, size: 1 });
    const snapshot = async (key, loader) => {
      const file = path.join(runDir, key + '.snapshot.json');
      if (fs.existsSync(file)) return readJSON(file);
      const data = await loader();
      atomic(file, data);
      return data;
    };
    const stage = async (key, builder) => {
      key =
        meta.fieldTipRepairs?.[key.slice(6)] && key.startsWith('field-')
          ? meta.fieldTipRepairs[key.slice(6)].stage
          : key;
      if (!keyRE.test(key)) throw Error('步骤键无效，不能用作目录名');
      const dir = path.join(runDir, 'stages', key),
        file = path.join(dir, 'plan.json');
      fs.mkdirSync(dir, { recursive: true });
      if (!fs.existsSync(file)) {
        const steps = await builder();
        atomic(file, { version: 1, target: plan.target, steps });
      }
      if (!meta.stages.includes(key)) {
        meta.stages.push(key);
        save();
      }
      const sortKey = 'field-sort-' + key.slice(6);
      if (
        key.startsWith('field-') &&
        !key.startsWith('field-sort-') &&
        fs.existsSync(path.join(runDir, 'stages', sortKey, 'plan.json'))
      )
        await stage(sortKey, async () => {
          throw Error('已有排序阶段计划不可重建');
        });
      const executeStage = () =>
        W.execute({
          planFile: file,
          runDir: dir,
          mode: fs.existsSync(path.join(dir, 'state.json')) ? 'resume' : 'run',
          submit: true,
          session,
          python,
          recoverLock,
          retryUploadAuthorization,
          deps,
        });
      try {
        await executeStage();
      } catch (error) {
        const compiled = readJSON(file),
          step = compiled.steps.length === 1 ? compiled.steps[0] : null;
        const stateFile = path.join(dir, 'state.json'),
          state = fs.existsSync(stateFile) ? readJSON(stateFile) : null;
        const attempt = state?.steps?.saved;
        if (
          !key.startsWith('field-') ||
          key.startsWith('field-sort-') ||
          step?.path !== '/form/save' ||
          step.effect !== 'create' ||
          attempt?.phase !== 'attempting' ||
          !attempt.out ||
          !fs.existsSync(attempt.out + '.pending') ||
          !Object.hasOwn(step.verify.expect, 'sortOrder')
        )
          throw error;
        const actual = W.matching(await read(step.verify.method, step.verify.path, step.verify.params), {
          ...step.verify,
          expect: {},
        });
        const { sortOrder, ...rest } = step.verify.expect;
        if (actual.status !== 'matched' || actual.value.sortOrder === sortOrder || !W.subset(actual.value, rest))
          throw error;
        const value = actual.value;
        await stage(sortKey, async () =>
          request('/form/save', { ...clean(value), ...step.params, id: value.id }, { id: step.target }, 'update', {
            ...step.verify,
            match: { pageId: value.pageId, id: value.id },
          }),
        );
        await executeStage();
      }
      const s = readJSON(path.join(dir, 'state.json'));
      const last = readJSON(file).steps.at(-1).key;
      if (deps.progress) deps.progress({ stage: key, phase: 'done' });
      return s.results[last];
    };
    const readPages = (p) =>
      read('form', '/declaration/form/pageWithAnswer', { declareId: p.id, formId: p.formId, recordId: '' });
    const mainProbe = (p, match, expect, at = '') => ({
      method: 'form',
      path: '/declaration/form/pageWithAnswer',
      params: { declareId: p.id, formId: p.formId, recordId: '' },
      at,
      match,
      expect,
    });
    const fieldProbe = (p, page, match, expect) =>
      page.formId === p.formId
        ? mainProbe(p, { pageId: page.id, ...match }, expect, '*.pageFieldAnswers.*.fields.*')
        : {
            method: 'get',
            path: '/form/pageWithAnswer',
            params: { formId: page.formId, recordId: '' },
            at: '*.pageFieldAnswers.*.fields.*',
            match: { pageId: page.id, ...match },
            expect,
          };
    const request = (endpoint, params, p, effect, verify, method = 'json') => [
      { key: 'saved', action: 'request', method, path: endpoint, params, target: p?.id, effect, verify },
    ];
    if (mode === 'repair-tips') {
      if (!repairFile) throw Error('缺少字段提示修复计划。');
      const repair = readJSON(repairFile);
      keys(repair, ['key', 'tip', 'fullTips'], '提示修复');
      const def = n.definitions.find((d) => d.key === repair.key),
        p = meta.runtime.project,
        pg = def && meta.runtime.pages[def.pageKey];
      if (!def || def.parentKey || !p || !pg || meta.runtime.fields[repair.key] || meta.fieldTipRepairs?.[repair.key])
        throw Error('仅支持尚未建成的主表字段提示修复');
      const oldKey = 'field-' + repair.key,
        dir = path.join(runDir, 'stages', oldKey),
        oldPlan = readJSON(path.join(dir, 'plan.json')),
        oldState = readJSON(path.join(dir, 'state.json'));
      const entry = oldState.steps?.saved,
        step = oldPlan.steps?.[0];
      if (
        meta.status !== 'needs-attention' ||
        meta.stages.at(-1) !== oldKey ||
        oldState.planHash !== W.digest(JSON.stringify(oldPlan)) ||
        oldPlan.steps.length !== 1 ||
        step?.effect !== 'create' ||
        step.path !== '/form/save' ||
        step.params.id ||
        entry?.phase !== 'attempting'
      )
        throw Error('失败阶段不符合提示修复条件');
      const receipt = readJSON(entry.out),
        pending = readJSON(entry.out + '.pending');
      const prepared = C.prepare(step.path, step.method, step.params, session.shId);
      if (
        receipt.phase !== 'error-or-unknown' ||
        !/^接口失败（HTTP 200，errno=534）：/.test(receipt.message) ||
        pending.requestSha256 !== W.digest(JSON.stringify(prepared.params))
      )
        throw Error('只支持有完整证据的534错误；未知结果不得修复重发');
      if (
        typeof repair.tip !== 'string' ||
        !repair.tip ||
        repair.tip === (def.tip || '') ||
        typeof repair.fullTips !== 'string' ||
        !repair.fullTips.includes(def.tip || '') ||
        !(def.tip || '') ||
        def.fullTips
      )
        throw Error('修复必须改变简短提示并在完整说明保留全部原提示');
      const detail = await read('get', '/declaration/detail', { id: p.id });
      if (
        String(detail.id) !== String(p.id) ||
        String(detail.formId) !== String(p.formId) ||
        String(detail.shId) !== String(session.shId) ||
        String(pg.formId) !== String(p.formId) ||
        step.target !== p.id ||
        step.params.pageId !== pg.id ||
        step.params.fieldName !== def.name
      )
        throw Error('修复字段目标不一致');
      const live = (await readPages(p)).find((x) => String(x.id) === String(pg.id));
      if (!live || fields(live).some((f) => f.fieldName === def.name && !f.deleted))
        throw Error('回查字段已存在；不得通过提示修复重复创建');
      const values = { tip: repair.tip, fullTips: repair.fullTips };
      const replacement = oldKey + '-tips-' + W.digest(JSON.stringify(values)).slice(0, 8);
      meta.fieldTipRepairs ??= {};
      meta.fieldTipRepairs[repair.key] = {
        values,
        originalTip: def.tip,
        stage: replacement,
        supersededStage: oldKey,
        at: new Date().toISOString(),
        reason: receipt.message,
      };
      meta.stages = meta.stages.filter((k) => k !== oldKey);
      save();
      return {
        registered: true,
        businessWriting: false,
        fieldKey: repair.key,
        originalEvidencePreserved: true,
        next: '用原 runId 继续 resume',
      };
    }
    if (mode === 'verify') return await verifyProject(n, meta, runDir, read, session, deps);
    const creationState = path.join(runDir, 'stages', 'project', 'state.json'),
      created = fs.existsSync(creationState) ? readJSON(creationState) : null,
      attempt = created?.steps?.saved;
    const hasCreationEvidence =
      attempt?.phase === 'done' || !!(attempt?.out && fs.existsSync(attempt.out + '.pending'));
    if (!hasCreationEvidence) {
      const matches = await read('get', '/declaration/list', { title: plan.project.title, page: 1, size: 100 });
      if (
        !Array.isArray(matches.list) ||
        Number(matches.total) > 100 ||
        matches.list.some((x) => x.title === plan.project.title)
      )
        throw Error('已有同名项目或结果未查全，停止于资源上传前；不能自动认领');
    }
    save();
    const intro = await stage('introduction', async () => [
      { key: 'uploaded', action: 'upload', ...n.intro, typeName: 'fullInput' },
    ]);
    const p = await stage('project', async () =>
      request(
        '/declaration/create',
        {
          title: plan.project.title,
          declarationSubject: plan.project.subject,
          publishTime: plan.project.publishTime,
          endTime: plan.project.endTime,
          publishStatus: plan.project.publishStatus ?? false,
          contentUrl: intro.url,
          note: plan.project.note || '',
          applyCompanyCheck: 0,
          applyUserCheck: 0,
          applySubmitCheck: 0,
          isCheckRepeat: true,
          ...plan.project.settings,
        },
        null,
        'create',
        {
          method: 'get',
          path: '/declaration/list',
          params: { title: plan.project.title, page: 1, size: 100 },
          at: 'list',
          match: { title: plan.project.title },
          expect: {
            title: plan.project.title,
            declarationSubject: plan.project.subject,
            publishStatus: plan.project.publishStatus ?? false,
            publishTime: plan.project.publishTime,
            endTime: plan.project.endTime,
            ...(plan.project.settings || {}),
          },
        },
      ),
    );
    const detail = await read('get', '/declaration/detail', { id: p.id });
    if (
      String(detail.id) !== String(p.id) ||
      String(detail.shId) !== String(plan.target.shId) ||
      detail.title !== plan.project.title
    )
      throw Error('新项目归属不符');
    meta.runtime.project = detail;
    meta.runtime.introduction = intro;
    save();
    const initial = await snapshot('initial', async () => ({
      pages: await readPages(p),
      types: await read('get', '/declaration/projectType/projectTypes', { declareId: p.id }),
      nodes: await read('get', '/declaration/process/getNodesByTemplateId', {
        declareId: p.id,
        templateId: detail.processTemplateId,
      }),
    }));
    const used = new Set();
    async function applyField(def, page, order, baseline, newBusinessPage = false) {
      const value = await stage('field-' + def.key, async () => {
        const matches = baseline.filter((f) =>
          def.reuse?.property
            ? f.fieldProperty === def.reuse.property
            : def.reuse?.name
            ? f.fieldName === def.reuse.name
            : f.fieldName === def.name,
        );
        const newProperty =
          newBusinessPage &&
          matches.length === 0 &&
          def.reuse?.property &&
          { 5: 'username', 4: 'companyName' }[page.flag] === def.reuse.property
            ? def.reuse.property
            : null;
        if (matches.length > 1 || (def.reuse && matches.length !== 1 && !newProperty))
          throw Error('默认字段复用不唯一 ' + def.key);
        const base = matches[0];
        if (base && used.has(base.id)) throw Error('默认字段被重复复用 ' + def.key);
        const body = fieldBody(def, page, order, base);
        if (newProperty) body.fieldProperty = newProperty;
        return request(
          '/form/save',
          body,
          p,
          base ? 'update' : 'create',
          fieldProbe(p, page, base ? { id: base.id } : { fieldName: def.name }, expectedField(body)),
        );
      });
      if (used.has(value.id)) throw Error('两个语义字段指向同一实例 ' + def.key);
      used.add(value.id);
      meta.runtime.fields[def.key] = { ...value, ...(def.parentKey ? { parentKey: def.parentKey } : {}) };
      save();
      if (def.type === 'subForm') {
        const baseline = await snapshot('sub-' + def.key, async () =>
          read('get', '/form/pageWithAnswer', { formId: value.refForm, recordId: '' }),
        );
        if (
          baseline.length !== 1 ||
          String(baseline[0].formId) !== String(value.refForm) ||
          String(baseline[0].shId) !== String(plan.target.shId)
        )
          throw Error('子表归属或页面数量不符');
        for (const [i, col] of def.columns.entries())
          await applyField({ ...col, parentKey: def.key }, baseline[0], i + 1, fields(baseline[0]));
        await hideExtras(baseline[0]);
      }
    }
    async function hideExtras(page) {
      if (n.unused !== 'hide') return;
      for (const extra of fields(page).filter((f) => !used.has(f.id))) {
        const value = await stage('hide-' + extra.id, async () =>
          request(
            '/form/save',
            { ...clean(extra), subjectType: 5, pageNum: page.id, required: false, onShow: 0, canExport: false },
            p,
            'update',
            fieldProbe(p, page, { id: extra.id }, { required: false, onShow: 0, canExport: false }),
          ),
        );
        if (!meta.runtime.hidden.some((x) => x.id === value.id))
          meta.runtime.hidden.push({ id: value.id, formId: page.formId, pageId: page.id });
        save();
      }
    }
    const handledPages = new Set();
    for (const pg of plan.pages) {
      const candidates = pg.role === 'general' ? [] : initial.pages.filter((x) => x.flag === ROLES[pg.role]);
      if (candidates.length > 1) throw Error('默认业务页不唯一 ' + pg.role);
      const base = candidates[0] || null;
      const page = await stage('page-' + pg.key, async () => {
        const body = pageBody(pg, p, base?.id);
        return request(
          '/declaration/form/' + (base ? 'updatePage' : 'addPage'),
          body,
          p,
          base ? 'update' : 'create',
          mainProbe(p, base ? { id: base.id } : { pageName: pg.name }, expectedPage(body)),
        );
      });
      handledPages.add(page.id);
      meta.runtime.pages[pg.key] = page;
      save();
      const baseline =
        base ||
        (await snapshot('page-' + pg.key, async () =>
          unique(await readPages(p), (x) => x.id === page.id && x.formId === page.formId, '本次新增页面'),
        ));
      for (const [i, f] of pg.fields.entries())
        await applyField(f, page, i + 1, fields(baseline), !base && pg.role !== 'general');
      await hideExtras(baseline);
    }
    for (const page of initial.pages.filter((x) => !handledPages.has(x.id))) await hideExtras(page);
    for (const [i, pg] of plan.pages.entries()) {
      const page = meta.runtime.pages[pg.key];
      await stage('order-' + pg.key, async () =>
        request(
          '/form/movePage',
          { formId: p.formId, pageId: page.id, sortOrder: i + 1 },
          p,
          'update',
          mainProbe(p, { id: page.id }, { sortOrder: i + 1 }),
          'form',
        ),
      );
    }
    if (plan.category) {
      const type = unique(initial.types, () => true, '默认申报类型');
      meta.runtime.category = await stage('category', async () =>
        request(
          '/declaration/projectType/update',
          {
            id: type.id,
            declarationId: p.id,
            name: plan.category.name,
            introduction: plan.category.introduction || '',
            publishStatus: true,
          },
          p,
          'update',
          {
            method: 'get',
            path: '/declaration/projectType/projectTypes',
            params: { declareId: p.id },
            match: { id: type.id },
            expect: { name: plan.category.name, publishStatus: true },
          },
        ),
      );
      save();
    }
    for (const t of n.templates) {
      const local = await stage('template-' + t.key, async () => [
        { key: 'bound', action: 'template', file: t.file, sha256: t.sha256, spec: templateSpec(t, n, meta.runtime) },
      ]);
      const uploaded = await stage('upload-' + t.key, async () => [
        {
          key: 'uploaded',
          action: 'upload',
          file: local.file,
          sha256: local.sha256,
          typeName: t.kind === 'main' ? 'doc' : 'form',
        },
      ]);
      if (t.kind === 'page') {
        const page = meta.runtime.pages[t.page];
        await stage('bind-' + t.key, async () =>
          request(
            '/declaration/form/updatePage',
            {
              ...pageBody(
                plan.pages.find((x) => x.key === t.page),
                p,
                page.id,
              ),
              docTemplate: uploaded.url,
            },
            p,
            'update',
            mainProbe(p, { id: page.id }, { docTemplate: uploaded.url }),
          ),
        );
        meta.runtime.templates[t.key] = { kind: 'page', page: t.page, local, uploaded };
      } else {
        const template = await stage('bind-' + t.key, async () =>
          request(
            '/declaration/docTemplate/add',
            {
              declarationId: p.id,
              docName: t.name || plan.project.title,
              type: 1,
              templateTypeBoList: [
                {
                  shId: String(plan.target.shId),
                  declarationId: p.id,
                  templateId: 0,
                  projectTypeId: '0',
                  docUrl: uploaded.url,
                  exportType: 0,
                },
              ],
            },
            p,
            'create',
            {
              method: 'get',
              path: '/declaration/docTemplate/list',
              params: { declarationId: p.id, type: 1 },
              match: { docName: t.name || plan.project.title },
              expect: {
                docName: t.name || plan.project.title,
                type: 1,
                templateTypeBoList: [{ docUrl: uploaded.url, exportType: 0, projectTypeId: '0' }],
              },
            },
          ),
        );
        meta.runtime.templates[t.key] = { kind: 'main', local, uploaded, template };
      }
      save();
    }
    if (plan.signoff) {
      if (initial.nodes.length !== 2) throw Error('初始流程包含其他节点，固定签章流程不能直接改写');
      const start = unique(initial.nodes, (x) => x.type === 'start', '开始节点'),
        end = unique(initial.nodes, (x) => x.type === 'end', '结束节点'),
        main = Object.values(meta.runtime.templates).find((t) => t.kind === 'main');
      const opts = plan.signoff,
        bo = {
          templateId: main.template.id,
          fieldName: opts.fieldName || '签章申报书（PDF）',
          tipMsg: opts.tip || '下载申报书，签字盖章后上传PDF。',
          onShow: 1,
          required: opts.required ?? true,
          formParamLimit: {
            alloweUploadFileType: 'pdf',
            ...(opts.fileSize === undefined ? {} : { fileSize: opts.fileSize }),
          },
        };
      const probe = (match, expect) => ({
        method: 'get',
        path: '/declaration/process/getNodesByTemplateId',
        params: { declareId: p.id, templateId: detail.processTemplateId },
        match,
        expect,
      });
      const upload = await stage('signoff-upload', async () =>
        request(
          '/declaration/process/addProcessNode',
          {
            templateId: detail.processTemplateId,
            declareId: p.id,
            name: opts.name || '上传签章申报书',
            type: 'uploadDeclareApplyDoc',
            sortOrder: start.sortOrder + 1,
            approvers: [{ id: '0', name: '申请人', type: 'applyUser' }],
            operatorId: ['0'],
            startTime: '',
            endTime: '',
            formId: '',
            sendMessage: false,
            onceNode: false,
            passId: end.id,
            rejectId: '',
            value: '',
            feeAmount: 0,
            declareTemplateBo: bo,
          },
          p,
          'create',
          probe(
            { type: 'uploadDeclareApplyDoc' },
            { name: opts.name || '上传签章申报书', passId: end.id, sendMessage: false, declareTemplateBo: bo },
          ),
        ),
      );
      await stage('signoff-connect', async () =>
        request(
          '/declaration/process/updateProcessNode',
          { ...start, declareId: p.id, passId: upload.id, sendMessage: false },
          p,
          'update',
          probe({ id: start.id }, { passId: upload.id, sendMessage: false }),
        ),
      );
      meta.runtime.signoff = { startId: start.id, uploadId: upload.id, endId: end.id };
      save();
    }
    const report = await verifyProject(n, meta, runDir, read, session, deps);
    if (!report.passed) throw Error('最终验收未通过，见project-verification.json');
    meta.status = 'complete';
    delete meta.error;
    save();
    return {
      ...summary,
      id: p.id,
      status: 'complete',
      verified: true,
      report: path.join(runDir, 'project-verification.json'),
    };
  } catch (e) {
    if (meta) {
      meta.status = 'needs-attention';
      meta.error = e.message;
      atomic(metaFile, meta);
    }
    throw e;
  } finally {
    fs.unlinkSync(lock);
  }
}
async function verifyProject(n, meta, runDir, read, session, deps) {
  const checks = [],
    out = path.join(runDir, 'project-verification.json'),
    r = meta.runtime,
    p = r.project;
  const report = {
    at: new Date().toISOString(),
    planHash: n.hash,
    id: p?.id,
    checks,
    passed: false,
    layoutVerified: false,
    filledExportVerified: false,
  };
  atomic(out, report);
  const check = (label, value) => checks.push({ label, passed: !!value });
  try {
    if (!p) throw Error('项目尚未创建');
    const required = [
      'introduction',
      'project',
      ...n.plan.pages.flatMap((pg) => ['page-' + pg.key, 'order-' + pg.key]),
      ...n.definitions.map((d) => 'field-' + d.key),
      ...n.templates.flatMap((t) => ['template-' + t.key, 'upload-' + t.key, 'bind-' + t.key]),
      ...(n.plan.category ? ['category'] : []),
      ...(n.plan.signoff ? ['signoff-upload', 'signoff-connect'] : []),
    ];
    check(
      '业务计划步骤齐全',
      required.every((key) =>
        meta.stages.includes(key.startsWith('field-') ? meta.fieldTipRepairs?.[key.slice(6)]?.stage || key : key),
      ),
    );

    const cache = new Map(),
      query = async (spec) => {
        const key = JSON.stringify([spec.method, spec.path, spec.params]);
        if (!cache.has(key)) cache.set(key, await read(spec.method, spec.path, spec.params));
        return cache.get(key);
      };
    for (const key of meta.stages) {
      const dir = path.join(runDir, 'stages', key),
        file = path.join(dir, 'plan.json'),
        stateFile = path.join(dir, 'state.json');
      if (!fs.existsSync(stateFile)) {
        check('步骤完成 ' + key, false);
        continue;
      }
      const state = readJSON(stateFile),
        compiled = readJSON(file);
      check('步骤完成 ' + key, state.status === 'complete');
      check('步骤计划未改变 ' + key, W.digest(JSON.stringify(compiled)) === state.planHash);
      for (const raw of compiled.steps) {
        const step = W.resolve(raw, state.results),
          entry = state.steps[step.key];
        if (step.action === 'request' && C.catalog[step.path].mode === 'write') {
          const v = W.matching(await query(step.verify), step.verify);
          check(
            '保存回查 ' + key,
            entry?.phase === 'done' &&
              v.status === 'matched' &&
              (entry.objectId === undefined || String(v.value?.id) === entry.objectId),
          );
        }
      }
    }
    const detail = await query({ method: 'get', path: '/declaration/detail', params: { id: p.id } });
    check(
      '项目归属与介绍',
      String(detail.shId) === String(n.plan.target.shId) &&
        detail.id === p.id &&
        detail.formId === p.formId &&
        String(detail.processTemplateId) === String(p.processTemplateId) &&
        detail.contentUrl === r.introduction?.url,
    );
    for (const [key, value] of Object.entries(n.plan.project.settings || {}))
      check('项目设置 ' + key, Object.hasOwn(detail, key) && W.subset(detail[key], value));
    const pages = await query({
      method: 'form',
      path: '/declaration/form/pageWithAnswer',
      params: { declareId: p.id, formId: p.formId, recordId: '' },
    });
    const initial = readJSON(path.join(runDir, 'initial.snapshot.json'));
    report.retainedDefaultPages = initial.pages
      .filter((pg) => !Object.values(r.pages).some((x) => x.id === pg.id))
      .map((pg) => ({ id: pg.id, name: pg.pageName, flag: pg.flag }));
    const expectedPages = new Set([...initial.pages.map((x) => x.id), ...Object.values(r.pages).map((x) => x.id)]);
    check('完整页面集合', pages.length === expectedPages.size && pages.every((x) => expectedPages.has(x.id)));
    const allFields = pages.flatMap(fields),
      expectedFields = new Set([
        ...initial.pages.flatMap(fields).map((f) => f.id),
        ...Object.values(r.fields).map((f) => f.id),
      ]);
    for (const pg of n.plan.pages) {
      const file = path.join(runDir, 'page-' + pg.key + '.snapshot.json');
      if (fs.existsSync(file)) for (const f of fields(readJSON(file))) expectedFields.add(f.id);
    }
    for (const d of n.definitions.filter((x) => x.type === 'subForm')) {
      const parent = r.fields[d.key];
      if (!parent) {
        check('子表存在 ' + d.key, false);
        continue;
      }
      const sub = await query({
        method: 'get',
        path: '/form/pageWithAnswer',
        params: { formId: parent.refForm, recordId: '' },
      });
      allFields.push(...sub.flatMap(fields));
      const file = path.join(runDir, 'sub-' + d.key + '.snapshot.json');
      if (fs.existsSync(file)) for (const f of readJSON(file).flatMap(fields)) expectedFields.add(f.id);
      const expected = n.definitions.filter((x) => x.parentKey === d.key).map((x) => r.fields[x.key]?.id);
      const visible = sub.flatMap(fields).filter((x) => x.onShow !== 0);
      check(
        '子表列集合 ' + d.key,
        n.unused === 'keep'
          ? expected.every((id) => visible.some((f) => f.id === id))
          : visible.length === expected.length && visible.every((x) => expected.includes(x.id)),
      );
    }
    check('完整字段集合', allFields.length === expectedFields.size && allFields.every((f) => expectedFields.has(f.id)));
    for (const [i, pg] of n.plan.pages.entries()) {
      const page = pages.find((x) => x.id === r.pages[pg.key]?.id);
      check('页面顺序 ' + pg.key, pages[i]?.id === page?.id && !!page);
      const wanted = pg.fields.map((f) => r.fields[f.key]?.id),
        visible = page ? fields(page).filter((f) => f.onShow !== 0) : [];
      check(
        '可见字段集合 ' + pg.key,
        n.unused === 'keep'
          ? wanted.every((id) => visible.some((f) => f.id === id))
          : visible.length === wanted.length && visible.every((f) => wanted.includes(f.id)),
      );
    }
    for (const hidden of r.hidden)
      check(
        '默认字段隐藏 ' + hidden.id,
        allFields.some(
          (f) => f.id === hidden.id && f.formId === hidden.formId && f.onShow === 0 && !f.required && !f.canExport,
        ),
      );
    check(
      '全部语义字段已配置',
      n.definitions.every((d) => r.fields[d.key] && allFields.some((f) => f.id === r.fields[d.key].id)),
    );
    for (const d of n.definitions) {
      const saved = r.fields[d.key],
        actual = allFields.find((f) => f.id === saved?.id);
      check(
        '字段归属与子表引用 ' + d.key,
        !!saved &&
          !!actual &&
          actual.formId === saved.formId &&
          actual.pageId === saved.pageId &&
          (d.type !== 'subForm' || actual.refForm === saved.refForm),
      );
    }
    for (const t of n.templates) {
      const bound = r.templates[t.key];
      check('模板绑定完成 ' + t.key, !!bound);
      if (!bound) continue;
      check('模板文件哈希 ' + t.key, W.digest(fs.readFileSync(bound.local.file)) === bound.local.sha256);
      check('源文档保持不变 ' + t.key, W.digest(fs.readFileSync(t.file)) === t.sha256);
    }
    const templates = await query({
        method: 'get',
        path: '/declaration/docTemplate/list',
        params: { declarationId: p.id, type: 1 },
      }),
      mainTemplates = Object.values(r.templates).filter((t) => t.kind === 'main');
    check(
      '主模板集合',
      templates.length === mainTemplates.length &&
        templates.every((t) => mainTemplates.some((x) => x.template.id === t.id)),
    );
    const types = await query({
      method: 'get',
      path: '/declaration/projectType/projectTypes',
      params: { declareId: p.id },
    });
    check(
      '申报类型集合',
      types.length === initial.types.length && types.every((t) => initial.types.some((x) => x.id === t.id)),
    );
    const uploads = [r.introduction, ...Object.values(r.templates).map((t) => t.uploaded)];
    for (const u of uploads) {
      if (!u) {
        check('资源上传完成', false);
        continue;
      }
      let good = false;
      try {
        const url = new URL(u.url);
        if (
          u.stage !== 'complete' ||
          url.protocol !== 'https:' ||
          url.hostname !== 'console.shanghuiyidisk.com' ||
          !decodeURIComponent(url.pathname).startsWith('/shy/' + session.shId + '/')
        )
          throw Error('资源归属不符');
        if (deps.verifyUpload) {
          await deps.verifyUpload(u);
          good = true;
        } else {
          const res = await deps.fetcher(u.url, {
            redirect: 'error',
            headers: {
              Referer: 'https://www.shanghuiyi.com/console/',
              'User-Agent': session.userAgent || 'Mozilla/5.0',
            },
            signal: AbortSignal.timeout(30000),
          });
          good = res.ok && W.digest(Buffer.from(await res.arrayBuffer())) === u.sha256;
        }
      } catch {}
      check('上传下载哈希 ' + u.fileName, good);
    }
    if (n.plan.signoff) {
      const nodes = await query({
          method: 'get',
          path: '/declaration/process/getNodesByTemplateId',
          params: { declareId: p.id, templateId: p.processTemplateId },
        }),
        s = r.signoff;
      check(
        '完整签章流程',
        !!s &&
          nodes.length === 3 &&
          nodes.find((x) => x.id === s.startId)?.passId === s.uploadId &&
          nodes.find((x) => x.id === s.uploadId)?.passId === s.endId &&
          nodes.every((x) => !x.sendMessage),
      );
    }
    report.passed = checks.every((x) => x.passed);
    atomic(out, report);
    return report;
  } catch (e) {
    report.error = e.message;
    atomic(out, report);
    throw e;
  }
}
module.exports = { normalize, fieldBody, expectedField, templateSpec, execute, verifyProject };
