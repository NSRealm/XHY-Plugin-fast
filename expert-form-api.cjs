'use strict';
/*
 * 专家字段与申请表模板 capability.
 *
 * Plan-driven workflow:
 *   1. resolve the two expert pages and the personal field pool;
 *   2. create/reuse personal-pool fields and reference them on 个人信息;
 *   3. create expert-specific fields and subform columns on 专家信息;
 *   4. register every planned field as an expert apply field;
 *   5. write {{fieldId}} / [columnId] markers into a Word template and upload it.
 *
 * All remote writes go through the normal association session; personal-pool
 * additions use the shared super token with the session's console version.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {buildRequest, identity} = require('./shy-api.cjs');
const {isDeepStrictEqual} = require('node:util');

const TYPES = new Set(['input', 'inputNum', 'textarea', 'radio', 'select', 'selectMore', 'selectMoreTile', 'date', 'region', 'address', 'imgUpload', 'multiUpload', 'fileUpload', 'multiFileUpload', 'fullInput', 'handSign', 'delimiter', 'subForm']);
const optionOk = o => (typeof o === 'string' && !!o.trim()) || (o && typeof o === 'object' && typeof o.t === 'string' && !!o.t.trim() && (o.i === undefined || o.i === 0 || o.i === 1));
const optionList = list => list.map(o => (typeof o === 'string' ? {t: o} : {...o}));
const SHA = b => crypto.createHash('sha256').update(b).digest('hex');

function unique(items, predicate, label) {
  const matches = items.filter(predicate);
  if (matches.length > 1) throw Error(label + ' 不唯一');
  return matches[0];
}

function sourceDefinition(source) {
  if (!source) return null;
  const keys = ['id', 'fieldName', 'paramType', 'fieldProperty', 'required', 'option', 'formParamLimit', 'tipMsg', 'fullTips', 'regEx'];
  return structuredClone(Object.fromEntries(keys.filter(k => source[k] !== undefined).map(k => [k, source[k]])));
}

function saveReport(file, report) {
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  const fd = fs.openSync(temporary, 'wx');
  try { fs.writeFileSync(fd, JSON.stringify(report, null, 2)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temporary, file);
}

// Compare effective field settings, ignoring server-assigned option IDs and extra defaults.
function fieldDifferences(def, actual, source) {
  const expected = fieldBody(def, '', 0, source, {}), differences = [];
  if (actual.paramType !== def.type) differences.push('paramType');
  if (source && String(actual.refId) !== String(source.id)) differences.push('refId');
  for (const [key, input] of [['fieldProperty', 'fieldProperty'], ['required', 'required'], ['tipMsg', 'tip'], ['fullTips', 'fullTips'], ['regEx', 'regEx']]) {
    if (!source && def[input] === undefined) continue;
    const value = key === 'required' ? actual[key] === true || actual[key] === 1 || actual[key] === '1' : (actual[key] ?? '');
    if (value !== expected[key]) differences.push(key);
  }
  if (source || def.options !== undefined) {
    const options = xs => (xs || []).map(x => ({t: typeof x === 'string' ? x : x.t, i: Number(x.i || 0)}));
    if (!isDeepStrictEqual(options(actual.option), options(expected.option))) differences.push('option');
  }
  for (const [key, value] of Object.entries(expected.formParamLimit)) {
    const observed = actual.formParamLimit?.[key];
    const same = typeof value === 'boolean' ? (observed === true || observed === 1 || observed === '1') === value
      : typeof value === 'number' ? observed !== undefined && observed !== null && Number(observed) === value
      : isDeepStrictEqual(observed, value);
    if (!same) differences.push('formParamLimit.' + key);
  }
  return differences;
}

function normalizePlan(plan, session) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw Error('计划必须是对象');
  if (plan.version !== 1) throw Error('计划 version 必须为 1');
  if (!plan.target || typeof plan.target !== 'object') throw Error('计划缺少 target');
  if (String(plan.target.shId) !== String(session.shId)) throw Error('计划 shId 与会话不一致');
  if (!Array.isArray(plan.pages) || !plan.pages.length) throw Error('计划缺少 pages');
  const pageKeys = new Set(), pageNames = new Set();
  const pages = plan.pages.map((p, i) => {
    if (!p || typeof p !== 'object') throw Error('pages[' + i + '] 必须是对象');
    if (typeof p.key !== 'string' || !/^[a-z][a-z0-9_-]*$/i.test(p.key)) throw Error('page.key 无效：' + p.key);
    if (pageKeys.has(p.key)) throw Error('page.key 重复：' + p.key);
    pageKeys.add(p.key);
    if (typeof p.name !== 'string' || !p.name.trim()) throw Error('page.name 不能为空');
    if (pageNames.has(p.name.trim())) throw Error('page.name 重复：' + p.name);
    pageNames.add(p.name.trim());
    return {key: p.key, name: p.name.trim()};
  });
  if (!Array.isArray(plan.fields) || !plan.fields.length) throw Error('计划缺少 fields');
  const fieldKeys = new Set(), labels = new Set();
  const fields = plan.fields.map((f, i) => {
    if (!f || typeof f !== 'object') throw Error('fields[' + i + '] 必须是对象');
    if (typeof f.key !== 'string' || !/^[a-z][a-z0-9_-]*$/i.test(f.key)) throw Error('field.key 无效：' + f.key);
    if (fieldKeys.has(f.key)) throw Error('field.key 重复：' + f.key);
    fieldKeys.add(f.key);
    if (!pageKeys.has(f.page)) throw Error(f.key + ' 的 page 不存在');
    if (typeof f.label !== 'string' || !f.label.trim()) throw Error(f.key + ' 缺少 label');
    if (!TYPES.has(f.type)) throw Error(f.key + ' 的 type 不支持：' + f.type);
    if (f.options !== undefined && (!Array.isArray(f.options) || f.options.some(o => !optionOk(o))))
      throw Error(f.key + ' 的 options 必须是文本或 {t,i} 数组');
    if (f.limits !== undefined && (typeof f.limits !== 'object' || Array.isArray(f.limits))) throw Error(f.key + ' 的 limits 必须是对象');
    if (f.reuse !== undefined) {
      if (!f.reuse || typeof f.reuse !== 'object') throw Error(f.key + ' 的 reuse 必须是对象');
      const allowed = ['poolName', 'poolProperty', 'refId'].filter(k => f.reuse[k] !== undefined);
      if (allowed.length !== 1) throw Error(f.key + ' 的 reuse 只能指定 poolName/poolProperty/refId 之一');
    }
    if (f.type === 'subForm') {
      if (!Number.isSafeInteger(f.repeat) || f.repeat < 0) throw Error(f.key + ' 的 repeat 必须是非负整数');
      if (!Array.isArray(f.columns) || !f.columns.length) throw Error(f.key + ' 的子表需要 columns');
      const names = new Set();
      f.columns.forEach((c, ci) => {
        if (!c || typeof c !== 'object') throw Error(f.key + '.columns[' + ci + '] 必须是对象');
        if (typeof c.label !== 'string' || !c.label.trim()) throw Error(f.key + '.columns[' + ci + '] 缺少 label');
        if (names.has(c.label)) throw Error(f.key + ' 列名重复：' + c.label);
        names.add(c.label);
        if (!TYPES.has(c.type) || c.type === 'subForm') throw Error(f.key + ' 列类型不支持：' + c.type);
        if (c.options !== undefined && (!Array.isArray(c.options) || c.options.some(o => !optionOk(o))))
          throw Error(f.key + '.' + c.label + ' 的 options 无效');
      });
      if (f.reuse || f.poolFill) throw Error(f.key + ' 子表不支持 reuse/poolFill');
    } else if (f.columns !== undefined) throw Error(f.key + ' 只有 subForm 可以使用 columns');
    if (labels.has(f.page + '/' + f.label)) throw Error('同一页面字段名称重复：' + f.label);
    labels.add(f.page + '/' + f.label);
    return f;
  });
  if (plan.template) {
    const t = plan.template;
    if (typeof t.source !== 'string' || !t.source.trim()) throw Error('template.source 不能为空');
    if (t.stripBefore !== undefined && (typeof t.stripBefore !== 'string' || !t.stripBefore.trim())) throw Error('template.stripBefore 必须是非空文本');
    if (!Array.isArray(t.placements) || !t.placements.length) throw Error('template.placements 不能为空');
    for (const [i, p] of t.placements.entries()) {
      if (!p || typeof p !== 'object') throw Error('placements[' + i + '] 必须是对象');
      if (![p.table, p.row, p.col].every(v => Number.isSafeInteger(v) && v >= 0))
        throw Error('placements[' + i + '] 需要整数 table/row/col');
      if (p.mode !== undefined && !['replace', 'append'].includes(p.mode)) throw Error('placements[' + i + '].mode 只能是 replace/append');
      if (p.paragraph !== undefined && (!Number.isSafeInteger(p.paragraph))) throw Error('placements[' + i + '].paragraph 必须是整数');
      if (p.kind === 'text') { if (typeof p.text !== 'string' || !p.text) throw Error('placements[' + i + '].text 不能为空'); continue; }
      const field = fields.find(f => f.key === p.field);
      if (!field) throw Error('placements[' + i + '].field 未定义：' + p.field);
      if (p.column !== undefined) {
        if (field.type !== 'subForm') throw Error('placements[' + i + '] 只有子表可以使用 column');
        if (!field.columns.some(c => c.label === p.column)) throw Error('placements[' + i + '] 子表列不存在：' + p.column);
      }
    }
  }
  return {version: 1, target: {shId: String(session.shId), branchId: String(session.branchId ?? '0'), adminId: String(session.adminId)}, pages, fields, template: plan.template || null};
}

function findPoolSource(pool, reuse) {
  if (!reuse) return null;
  if (reuse.refId) {
    const found = pool.filter(f => String(f.id) === String(reuse.refId));
    if (found.length !== 1) throw Error('reuse.refId 在个人字段池中不唯一或不存在：' + reuse.refId);
    return found[0];
  }
  if (reuse.poolName) {
    const found = pool.filter(f => f.fieldName === reuse.poolName);
    if (found.length > 1) throw Error('字段池同名字段不唯一：' + reuse.poolName);
    return found[0] || null;
  }
  if (reuse.poolProperty) {
    const found = pool.filter(f => f.fieldProperty === reuse.poolProperty);
    if (found.length > 1) throw Error('字段池属性不唯一：' + reuse.poolProperty);
    return found[0] || null;
  }
  return null;
}

function fieldBody(def, page, order, source, options) {
  const o = options || {};
  const base = source || {};
  const opt = def.options ? optionList(def.options) : (base.option || []).map(x => ({...x}));
  return {
    formId: o.formId, pageId: o.pageId, pageNum: o.pageId, subjectType: o.subjectType ?? 28,
    fieldName: def.label, paramType: def.type,
    fieldProperty: def.fieldProperty ?? base.fieldProperty ?? '',
    refId: source ? String(source.id) : '-1',
    required: def.required ?? (source ? !!source.required : false),
    onShow: 1, canExport: def.canExport ?? true, editable: def.editable ?? true,
    option: opt,
    tipMsg: def.tip ?? base.tipMsg ?? '',
    fullTips: def.fullTips ?? base.fullTips ?? '',
    regEx: def.regEx ?? base.regEx ?? '',
    defaultValue: '', sampleFileUrl: '', bzType: '', counterEnable: false,
    sortOrder: order,
    formParamLimit: {...(source?.formParamLimit || {}), ...(def.limits || {}), ...(def.type === 'subForm' ? {multiAble: true, submitLimit: def.repeat} : {})},
  };
}

function poolBody(def, order) {
  return {
    pageNum: '0', fieldName: def.label, option: optionList(def.options || []), paramType: def.type,
    required: def.required ?? false, canExport: true, onShow: 1, subjectType: 1,
    tipMsg: def.tip || '', counterEnable: false, fullTips: '', regEx: '', sampleFileUrl: '',
    fieldProperty: '', bzType: '', defaultValue: '', refId: '-1', pageId: '0',
    formParamLimit: {...(def.limits || {})}, sortOrder: order,
  };
}

function collectFields(value, out = []) {
  if (Array.isArray(value)) for (const v of value) collectFields(v, out);
  else if (value && typeof value === 'object') {
    if (typeof value.fieldName === 'string') out.push(value);
    for (const v of Object.values(value)) if (v && typeof v === 'object') collectFields(v, out);
  }
  return out;
}

async function readExpert(session, request) {
  const cfg = (await request(session, 'get', '/chamberConfig/formConfig', {shId: String(session.shId)})).data;
  if (!cfg || String(cfg.id) !== String(session.shId) || !cfg.expertForm || String(cfg.expertForm) === '0')
    throw Error('目标协会没有专家申请表配置');
  const pagesRes = await request(session, 'get', '/expertApply/getExpertApplyFields', {shId: String(session.shId)});
  const pages = (pagesRes.data || []).map(p => ({id: String(p.id), name: p.pageName, flag: p.flag, fixed: !!p.fixed}));
  const fields = collectFields((await request(session, 'get', '/form/pageWithAnswer', {shId: String(session.shId), formId: String(cfg.expertForm), recordId: ''})).data);
  const pool = collectFields((await request(session, 'get', '/form/pageWithAnswer', {shId: String(session.shId), formId: String(cfg.userPool), recordId: ''})).data);
  return {cfg, expertForm: String(cfg.expertForm), userPool: String(cfg.userPool), pages, fields, pool};
}

function planActions(plan, state) {
  const actions = [];
  for (const pg of plan.pages) {
    const page = unique(state.pages, p => p.name === pg.name, '专家申请页 ' + pg.name);
    if (!page) throw Error('专家申请页不存在：' + pg.name);
    const existing = state.fields.filter(f => String(f.pageId) === page.id);
    let order = Math.max(0, ...existing.map(f => Number(f.sortOrder)).filter(Number.isFinite));
    for (const def of plan.fields.filter(f => f.page === pg.key)) {
      const hit = unique(existing, f => f.fieldName === def.label, '字段 ' + pg.name + '/' + def.label);
      const source = def.reuse ? findPoolSource(state.pool, def.reuse) : null;
      if (hit) {
        if (def.reuse && !source) throw Error(def.key + ' 已存在但字段池来源不存在');
        const drift = fieldDifferences(def, hit, source);
        if (drift.length) throw Error(def.key + ' 已存在但配置不一致：' + drift.join(', '));
        actions.push({kind: 'skip', page: page.id, pageKey: pg.key, def, label: def.label, id: String(hit.id), refForm: String(hit.refForm || '0'), type: def.type});
        continue;
      }
      order += 1;
      if (def.reuse && !source && !def.poolFill) throw Error(def.key + ' 指定的字段池来源不存在，且未设置 poolFill');
      if (def.reuse && source && source.paramType !== def.type) throw Error(def.key + ' 引用的池字段类型不同：' + source.paramType);
      actions.push({kind: 'create', page: page.id, pageKey: pg.key, def, order, source: sourceDefinition(source), poolFill: !source && !!def.poolFill});
    }
  }
  return actions;
}

async function applyPlan({plan, session, request, superRequest, runDir, submit, template, upload, python}) {
  const state = await readExpert(session, request);
  const actions = planActions(plan, state);
  const report = {schemaVersion: 2, target: plan.target, planHash: SHA(JSON.stringify(plan)), status: 'prepared', steps: [], shId: String(session.shId), expertForm: state.expertForm, userPool: state.userPool, preview: !submit, actions: actions.map(a => ({kind: a.kind, key: a.def.key, label: a.def.label, page: a.page, id: a.id, source: a.source, type: a.def.type})), created: [], skipped: [], applyAdded: [], template: null};
  if (!submit) return {report, state};
  if (!runDir) throw Error('--submit 需要 --run-dir 新目录');
  const dir = path.resolve(runDir);
  if (fs.existsSync(dir)) throw Error('--run-dir 已存在，请使用新目录');
  fs.mkdirSync(path.dirname(dir), {recursive: true});
  fs.mkdirSync(dir);
  const save = () => saveReport(path.join(dir, 'expert-form-report.json'), report);
  save();
  const write = async (intent, send) => {
    const step = {...intent, status: 'sending'};
    report.steps.push(step); report.status = 'running'; save();
    try {
      const result = await send();
      if (result?.errno !== undefined && Number(result.errno) !== 0) {
        step.status = 'rejected'; step.errno = Number(result.errno);
        report.status = 'rejected'; save();
        throw Error('写请求返回业务错误，errno=' + step.errno);
      }
      step.status = 'returned';
      step.ids = collectFields(result?.data).filter(f => f.id !== undefined).map(f => String(f.id));
      save();
      return result;
    } catch (error) {
      if (step.status !== 'rejected') {
        step.status = error.exitCode === 3 || error.code === 'CONSOLE_VERSION_REQUIRED' ? 'rejected' : 'uncertain';
        report.status = step.status;
      }
      save();
      throw error;
    }
  };

  try {
    // Validate the selected interpreter, source document and coordinates before any remote write.
    if (plan.template && template !== false) {
      const spec = {placements: plan.template.placements.map(p => ({...p, mode: p.mode || 'replace', text: p.kind === 'text' ? p.text : '{{1}}'}))};
      if (plan.template.stripBefore) spec.stripBefore = plan.template.stripBefore;
      const specFile = path.join(dir, 'docx-preflight.json');
      fs.writeFileSync(specFile, JSON.stringify(spec, null, 2));
      await runPythonDocx(plan.template.source, specFile, path.join(dir, 'preflight-unused.docx'), python, true);
    }

    let pool = state.pool.slice();
    let poolOrder = Math.max(0, ...pool.map(f => Number(f.sortOrder)).filter(Number.isFinite));
    const createdIds = new Map();
    for (const action of actions) {
      const def = action.def;
      let entry;
      if (action.kind === 'skip') {
        report.skipped.push({key: def.key, label: def.label, id: action.id, page: action.page});
        entry = {id: action.id, refForm: action.refForm};
        save();
      } else {
        // Earlier actions may have filled this source since planActions took its snapshot.
        let source = def.reuse ? sourceDefinition(findPoolSource(pool, def.reuse)) : action.source;
        if (source && source.paramType !== def.type) throw Error(def.key + ' 引用的池字段类型不同：' + source.paramType);
        if (action.poolFill && !source) {
          poolOrder += 1;
          const body = poolBody(def, poolOrder);
          if (def.reuse?.poolName) body.fieldName = def.reuse.poolName;
          if (def.reuse?.poolProperty) body.fieldProperty = def.reuse.poolProperty;
          body.shId = String(session.shId);
          body.formId = state.userPool;
          const res = await write({kind: 'pool', key: def.key, identity: 'super', method: 'json', endpoint: '/form/save', params: body}, () => superRequest(session, body));
          const created = collectFields(res.data)[0];
          const observed = created?.id ? created : unique((await readExpert(session, request)).pool, f => f.fieldName === body.fieldName, '新建个人池字段 ' + body.fieldName);
          const idNew = observed?.id;
          if (!idNew) throw Error('个人池字段创建后未回查到：' + def.label);
          source = sourceDefinition({...body, ...observed, id: String(idNew)});
          pool.push(source);
          report.created.push({kind: 'pool', label: def.label, id: source.id});
          save();
        }
        const body = fieldBody(def, action.page, action.order, source, {formId: state.expertForm, pageId: action.page, subjectType: 28});
        const res = await write({kind: 'field', key: def.key, identity: 'association', method: 'json', endpoint: '/form/save', params: body}, () => request(session, 'json', '/form/save', body));
        if (res.errno !== 0) throw Error('字段保存失败：' + def.label + ' ' + res.errmsg);
        const savedId = collectFields(res.data)[0]?.id;
        if (!savedId) throw Error('字段保存后未返回 ID：' + def.label);
        entry = {id: String(savedId), refForm: '0'};
        report.created.push({kind: 'field', label: def.label, id: entry.id, page: action.page, refId: source ? String(source.id) : '-1'});
        save();
      }
      if (def.type === 'subForm') {
        const current = collectFields((await request(session, 'get', '/form/pageWithAnswer', {shId: String(session.shId), formId: state.expertForm, recordId: ''})).data).find(f => String(f.id) === entry.id);
        if (!current || !current.refForm || String(current.refForm) === '0') throw Error('子表未生成 refForm：' + def.label);
        entry.refForm = String(current.refForm);
        const sub = collectFields((await request(session, 'get', '/form/pageWithAnswer', {shId: String(session.shId), formId: entry.refForm, recordId: ''})).data);
        for (const [i, column] of def.columns.entries()) {
          const existing = unique(sub, f => f.fieldName === column.label, def.label + '/' + column.label);
          if (existing) {
            const drift = fieldDifferences(column, existing, null);
            if (drift.length) throw Error('子表列已存在但配置不一致：' + column.label + ' ' + drift.join(', '));
            continue;
          }
          const colBody = {
            formId: entry.refForm, pageId: '0', pageNum: '0', subjectType: 28,
            fieldName: column.label, paramType: column.type, fieldProperty: '', refId: '-1',
            required: !!column.required, onShow: 1, canExport: true, editable: true,
            option: optionList(column.options || []), tipMsg: column.tip || '', fullTips: '', regEx: '',
            defaultValue: '', sampleFileUrl: '', bzType: '', counterEnable: false,
            sortOrder: i + 1, formParamLimit: {...(column.limits || {})},
          };
          const colRes = await write({kind: 'column', key: def.key, column: column.label, identity: 'association', method: 'json', endpoint: '/form/save', params: colBody}, () => request(session, 'json', '/form/save', colBody));
          if (colRes.errno !== 0) throw Error('子表列保存失败：' + def.label + '/' + column.label + ' ' + colRes.errmsg);
          report.created.push({kind: 'column', label: def.label + '/' + column.label, id: String(collectFields(colRes.data)[0]?.id || '')});
          save();
        }
      }
      createdIds.set(def.key, {...entry, page: action.page});
    }

    // Register apply fields (candidates exclude already registered fields).
    for (const pg of plan.pages) {
      const page = state.pages.find(p => p.name === pg.name);
      const wanted = new Set(plan.fields.filter(f => f.page === pg.key).map(f => createdIds.get(f.key).id));
      if (!wanted.size) continue;
      const candidates = (await request(session, 'get', '/form/chosenAbleApplyFields', {shId: String(session.shId), formId: state.expertForm, pageId: page.id})).data || [];
      for (const candidate of candidates) {
        if (!wanted.has(String(candidate.id))) continue;
        const params = {...candidate, shId: String(session.shId), fieldId: String(candidate.id)};
        const res = await write({kind: 'apply-field', identity: 'association', method: 'json', endpoint: '/form/addApplyField', params}, () => request(session, 'json', '/form/addApplyField', params));
        if (res.errno !== 0) throw Error('申请字段登记失败：' + candidate.fieldName + ' ' + res.errmsg);
        report.applyAdded.push({label: candidate.fieldName, id: String(candidate.id)});
        save();
      }
    }

    // Template markers and upload.
    if (plan.template && template !== false) {
      const current = collectFields((await request(session, 'get', '/form/pageWithAnswer', {shId: String(session.shId), formId: state.expertForm, recordId: ''})).data);
      const placements = [];
      for (const p of plan.template.placements) {
        if (p.kind === 'text') { placements.push({table: p.table, row: p.row, col: p.col, mode: p.mode || 'replace', text: p.text, paragraph: p.paragraph}); continue; }
        const selected = createdIds.get(p.field);
        const def = plan.fields.find(f => f.key === p.field);
        const field = unique(current, f => String(f.id) === selected.id && String(f.pageId) === selected.page && f.fieldName === def.label, '模板字段 ' + p.field);
        if (!field) throw Error('模板标记字段未创建：' + p.field);
        let text;
        if (p.column !== undefined) {
          const parent = field;
          if (!parent || !parent.refForm || String(parent.refForm) === '0') throw Error('子表缺少 refForm：' + p.field);
          const columns = collectFields((await request(session, 'get', '/form/pageWithAnswer', {shId: String(session.shId), formId: String(parent.refForm), recordId: ''})).data);
          const column = unique(columns, c => c.fieldName === p.column, '模板子表列 ' + p.column);
          if (!column) throw Error('模板子表列未创建：' + p.column);
          text = '[' + String(column.id) + ']';
        } else {
          text = (p.media ? '{{@' : '{{') + field.id + '}}';
        }
        placements.push({table: p.table, row: p.row, col: p.col, mode: p.mode || 'replace', text, paragraph: p.paragraph});
      }
      const specPath = path.join(dir, 'docx-placements.json');
      const specDoc = {placements};
      if (plan.template.stripBefore) specDoc.stripBefore = plan.template.stripBefore;
      fs.writeFileSync(specPath, JSON.stringify(specDoc, null, 2));
      const outDocx = path.join(dir, path.basename(plan.template.output || 'expert-template.docx'));
      const patch = await runPythonDocx(plan.template.source, specPath, outDocx, python);
      report.template = {placements: placements.length, docx: outDocx, sha256: SHA(fs.readFileSync(outDocx)), patch};
      save();
      if (upload !== false && plan.template.upload !== false) {
        const uploaded = await uploadTemplate(session, outDocx, plan.template.typeName || 'expertApply', request, {checkpoint: receipt => {
          report.template.upload = receipt;
          save();
        }});
        report.template.upload = uploaded;
        save();
      }
    }
    report.status = 'requests-completed'; save();
    return {report, state};
  } catch (error) {
    if (!['uncertain', 'rejected'].includes(report.status)) report.status = report.template?.upload ? 'uncertain' : 'stopped';
    // Keep the last durable upload phase/key/hash; never persist credentials or raw errors.
    save();
    throw error;
  }
}

async function runPythonDocx(source, spec, output, python, validateOnly = false) {
  const exe = python || process.env.EXPERT_PYTHON || 'python';
  const script = path.join(__dirname, 'scripts', 'expert_docx.py');
  const {spawnSync} = require('node:child_process');
  const result = spawnSync(exe, [script, 'apply', '--input', source, '--spec', spec, '--out', output, ...(validateOnly ? ['--validate-only'] : [])], {encoding: 'utf8', windowsHide: true});
  if (result.error) throw Error('无法运行 Python：' + result.error.message + '（用 --python 或 EXPERT_PYTHON 指定）');
  if (result.status !== 0) throw Error('Word 标记失败：' + String(result.stderr || result.stdout).slice(0, 800));
  return JSON.parse(result.stdout);
}

function multipart(fields, boundary) {
  const chunks = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + value + '\r\n'));
  }
  chunks.push(Buffer.from('--' + boundary + '--\r\n'));
  return Buffer.concat(chunks);
}

async function uploadTemplate(session, file, typeName, request, deps = {}) {
  const bytes = fs.readFileSync(file), name = path.basename(file), sha256 = SHA(bytes);
  const fetcher = deps.fetch || fetch;
  const COS = deps.COSClass || require('cos-nodejs-sdk-v5');
  const receipt = {shId: String(session.shId), fileName: name, typeName, sha256, bytes: bytes.length};
  const checkpoint = async stage => {
    receipt.stage = stage;
    if (deps.checkpoint) await deps.checkpoint(structuredClone(receipt));
  };
  const authReq = buildRequest(session, 'form', '/cos/authV2', {typeName, fileName: name});
  await checkpoint('authorizing');
  const authRes = await fetcher('https://www.shanghuiyi.com/resource/cos/authV2', {...authReq.init, signal: AbortSignal.timeout(30000)});
  const auth = await authRes.json().catch(() => ({}));
  if (!authRes.ok || Number(auth.errno) !== 0) throw Error('COS 授权失败：' + String(auth.errmsg || authRes.status));
  const data = auth.data, creds = data && data.credentials;
  if (!data?.key?.startsWith('shy/' + session.shId + '/') || !creds?.tmpSecretId || !creds?.tmpSecretKey || !creds?.sessionToken)
    throw Error('COS 授权返回无效');
  const key = data.key;
  const url = 'https://console.shanghuiyidisk.com/' + key.split('/').map(encodeURIComponent).join('/');
  Object.assign(receipt, {key, url});
  await checkpoint('authorized');
  const cos = new COS({SecretId: creds.tmpSecretId, SecretKey: creds.tmpSecretKey, SecurityToken: creds.sessionToken, FileParallelLimit: 1, ChunkRetryTimes: 0, Timeout: 30000, AutoSwitchHost: false});
  await checkpoint('uploading');
  const put = await new Promise((resolve, reject) => cos.putObject({Bucket: 'shy-prod-1-1256800999', Region: 'ap-shanghai', Key: key, Body: require('node:stream').Readable.from([bytes]), ContentLength: bytes.length, ContentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}, (err, value) => err ? reject(Error('COS 上传失败：' + err.message)) : resolve(value)));
  if (put?.statusCode !== 200) throw Error('COS 上传返回异常');
  await checkpoint('uploaded');
  const download = await fetcher(url, {headers: {Referer: 'https://www.shanghuiyi.com/console/', 'User-Agent': session.userAgent || 'Mozilla/5.0'}, redirect: 'error', signal: AbortSignal.timeout(30000)});
  const bytesBack = Buffer.from(await download.arrayBuffer());
  if (!download.ok || SHA(bytesBack) !== sha256) throw Error('COS 回读哈希不一致');
  await checkpoint('content-verified');
  await checkpoint('registering');
  const reg = await request(session, 'json', '/CosInfo/insertCosInfo', {url: key, storageSize: bytes.length, fileName: name});
  if (reg.errno !== 0) throw Error('文件登记失败：' + reg.errmsg);
  await checkpoint('registered');
  const boundary = '----XhyExpert' + Date.now().toString(16);
  const base = buildRequest(session, 'form', '/expertApply/saveApplyDocTemplate', {shId: String(session.shId), docTemplate: url});
  const headers = {...base.init.headers, 'Content-Type': 'multipart/form-data; boundary=' + boundary};
  await checkpoint('saving-template');
  const save = await fetcher(base.url, {method: 'POST', headers, body: multipart({shId: String(session.shId), docTemplate: url}, boundary), redirect: 'error', signal: AbortSignal.timeout(30000)});
  const saved = await save.json().catch(() => ({}));
  if (!save.ok || Number(saved.errno) !== 0) throw Error('模板保存失败：' + String(saved.errmsg || save.status));
  await checkpoint('template-returned');
  const check = await request(session, 'get', '/expertApply/getApplyDocTemplate', {shId: String(session.shId)});
  if (check.data !== url) throw Error('模板回查地址不一致');
  await checkpoint('verified');
  return {url, key, sha256, bytes: bytes.length, registered: true};
}

async function inspectExpert(session, request) {
  const state = await readExpert(session, request);
  const template = await request(session, 'get', '/expertApply/getApplyDocTemplate', {shId: String(session.shId)}).catch(() => ({data: null}));
  return {
    identity: identity(session),
    expertForm: state.expertForm,
    userPool: state.userPool,
    pages: state.pages.map(p => ({id: p.id, name: p.name, flag: p.flag, fields: state.fields.filter(f => String(f.pageId) === p.id).map(f => ({id: String(f.id), name: f.fieldName, type: f.paramType, refId: String(f.refId), refForm: String(f.refForm || '0'), required: !!f.required, sortOrder: f.sortOrder}))})),
    pool: state.pool.map(f => ({id: String(f.id), name: f.fieldName, type: f.paramType, property: f.fieldProperty})),
    template: typeof template.data === 'string' ? template.data : null,
  };
}

module.exports = {
  TYPES, normalizePlan, findPoolSource, fieldBody, poolBody, planActions,
  inspectExpert, applyPlan, uploadTemplate, runPythonDocx, readExpert, collectFields, fieldDifferences, unique,
};
