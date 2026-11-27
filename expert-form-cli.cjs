#!/usr/bin/env node
'use strict';
/*
 * 专家字段与申请表模板 CLI（普通协会会话；个人字段池新增使用共享超管凭证）。
 *
 *   node expert-form-cli.cjs inspect --sh-id 986 [--out 新文件]
 *   node expert-form-cli.cjs check  --input plan.json [--out 新文件]
 *   node expert-form-cli.cjs apply  --input plan.json --run-dir 新目录 [--submit] [--no-template] [--no-upload] [--python 路径]
 *   node expert-form-cli.cjs verify --input plan.json [--run-dir 原目录] [--out 新文件]
 *
 * apply 默认只做只读预检；--submit 才创建字段、登记申请字段、写入 Word 标记并上传模板。
 */
const fs = require('node:fs');
const path = require('node:path');
const {loadSession, apiRequest, buildRequest, identity, parseJson} = require('./shy-api.cjs');
const {protect} = require('./credential-protect.cjs');
const {sharedStore} = require('./super-session.cjs');
const api = require('./expert-form-api.cjs');

const HELP = `专家字段与申请表模板（普通协会会话）
  node expert-form-cli.cjs inspect --sh-id ID [--out 新文件]
  node expert-form-cli.cjs check --input plan.json [--out 新文件]
  node expert-form-cli.cjs apply --input plan.json --run-dir 新目录 [--submit] [--no-template] [--no-upload] [--python 路径]
  node expert-form-cli.cjs verify --input plan.json [--run-dir 原目录] [--out 新文件]
说明：
  - 计划包含 target/pages/fields/template；个人信息字段用 reuse/poolFill 优先取个人字段池。
  - 创建的个人池字段通过共享超管凭证写入，版本取当前协会会话。
  - 子表先建父字段，再在 refForm 中建列；所有计划字段登记为专家申请字段。
  - template.placements 按表格行列写入 {{字段ID}}、{{@图片ID}}、[列ID]；模板上传走 COS 授权、登记与 saveApplyDocTemplate。
  - 所有写操作需新 --run-dir；默认预览，--submit 执行后回查。`;

function parse(argv) {
  argv = [...argv];
  const command = argv.shift() || 'help';
  if (['help', '--help'].includes(command)) return {command: 'help', o: {}};
  if (!['inspect', 'check', 'apply', 'verify'].includes(command)) throw Error('未知命令');
  const allowed = ['sh-id', 'branch-id', 'admin-id', 'input', 'out', 'run-dir', 'python', 'submit', 'no-template', 'no-upload'];
  const o = {};
  while (argv.length) {
    const key = argv.shift();
    if (!key.startsWith('--') || !allowed.includes(key.slice(2))) throw Error('无效参数：' + key);
    const k = key.slice(2);
    if (Object.hasOwn(o, k)) throw Error('重复参数：' + key);
    if (['submit', 'no-template', 'no-upload'].includes(k)) o[k] = true;
    else {
      if (!argv.length || argv[0].startsWith('--')) throw Error('缺少参数值：' + key);
      o[k] = argv.shift();
    }
  }
  if (command === 'inspect' && !o['sh-id']) throw Error('inspect 需要 --sh-id');
  if (['check', 'apply', 'verify'].includes(command) && !o.input) throw Error('需要 --input 计划文件');
  if (command === 'apply' && o.submit && !o['run-dir']) throw Error('--submit 需要新的 --run-dir');
  return {command, o};
}

function superRequestFactory(deps) {
  if (deps.superRequest) return deps.superRequest;
  return async (session, body) => {
    const creds = sharedStore(protect).load();
    const sup = {token: creds.token, zToken: creds.zToken, shId: String(session.shId), version: session.version};
    return (deps.request || apiRequest)(sup, 'json', '/form/save', body);
  };
}

async function verifyPlan({plan, session, request, runDir, fetcher = fetch}) {
  const state = await api.readExpert(session, request);
  const checks = [];
  const check = (label, ok, detail) => checks.push({label, ok: !!ok, detail});
  for (const pg of plan.pages) {
    const page = api.unique(state.pages, p => p.name === pg.name, '页面 ' + pg.name);
    check('页面存在 ' + pg.name, !!page, page && {id: page.id, flag: page.flag});
    if (!page) continue;
    const fields = state.fields.filter(f => String(f.pageId) === page.id);
    for (const def of plan.fields.filter(f => f.page === pg.key)) {
      const hit = api.unique(fields, f => f.fieldName === def.label, '字段 ' + pg.key + '/' + def.label);
      check('字段 ' + pg.key + '/' + def.label, !!hit && hit.paramType === def.type, hit && {id: String(hit.id), type: hit.paramType, refId: String(hit.refId)});
      if (!hit) continue;
      const source = def.reuse ? api.findPoolSource(state.pool, def.reuse) : null;
      if (def.reuse) {
        check('引用池字段 ' + def.label, !!source && String(hit.refId) === String(source.id), source && String(hit.refId));
      }
      const differences = api.fieldDifferences(def, hit, source);
      check('字段配置 ' + pg.key + '/' + def.label, differences.length === 0, differences);
      if (def.type === 'subForm') {
        check('子表 refForm ' + def.label, !!hit.refForm && String(hit.refForm) !== '0', String(hit.refForm || '0'));
        if (hit.refForm && String(hit.refForm) !== '0') {
          const columns = api.collectFields((await request(session, 'get', '/form/pageWithAnswer', {shId: String(session.shId), formId: String(hit.refForm), recordId: ''})).data);
          for (const c of def.columns) {
            const column = api.unique(columns, x => x.fieldName === c.label, '子表列 ' + c.label);
            const drift = column ? api.fieldDifferences(c, column, null) : ['missing'];
            check('子表列 ' + def.label + '/' + c.label, drift.length === 0, drift);
          }
        }
      }
    }
  }
  const apply = (await request(session, 'get', '/expertApply/getExpertApplyFields', {shId: String(session.shId)})).data || [];
  for (const pg of plan.pages) {
    const page = apply.find(p => p.pageName === pg.name);
    const ids = new Set((page?.pageFieldAnswers || []).flatMap(g => g.fields || []).map(f => String(f.id)));
    for (const def of plan.fields.filter(f => f.page === pg.key)) {
      const field = api.unique(state.fields, f => String(f.pageId) === String(page?.id) && f.fieldName === def.label, '申请字段 ' + def.label);
      check('申请字段 ' + def.label, !!field && ids.has(String(field.id)));
    }
  }
  const tpl = plan.template ? await request(session, 'get', '/expertApply/getApplyDocTemplate', {shId: String(session.shId)}) : null;
  if (tpl) check('专家申请表模板', typeof tpl.data === 'string' && /^https?:\/\//.test(tpl.data), typeof tpl.data === 'string' ? tpl.data : null);
  let report, reportMatches = false;
  if (runDir) {
    const reportFile = path.join(path.resolve(runDir), 'expert-form-report.json');
    try { report = parseJson(fs.readFileSync(reportFile, 'utf8')); } catch { /* Missing or unreadable evidence cannot pass verification. */ }
    check('运行报告可读', !!report);
    const planHash = require('node:crypto').createHash('sha256').update(JSON.stringify(plan)).digest('hex');
    reportMatches = report?.schemaVersion === 2 && report.planHash === planHash &&
      ['shId', 'branchId', 'adminId'].every(k => String(report.target?.[k]) === String(plan.target[k]) && String(plan.target[k]) === String(session[k] ?? (k === 'branchId' ? '0' : '')));
    check('运行报告归属与计划', reportMatches);
  }
  if (plan.template) {
    const hasEvidence = reportMatches && /^[a-f0-9]{64}$/.test(report?.template?.sha256 || '');
    check('模板内容证据', hasEvidence);
    if (hasEvidence && typeof tpl?.data === 'string' && /^https?:\/\//.test(tpl.data)) {
      try {
        const res = await fetcher(tpl.data, {redirect: 'error', signal: AbortSignal.timeout(30000)});
        const hash = require('node:crypto').createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex');
        check('模板文件哈希', res.ok && hash === report.template.sha256, hash);
      } catch { check('模板文件哈希', false, '模板下载未完成'); }
    }
  }
  return {shId: String(session.shId), checkedAt: new Date().toISOString(), passed: checks.every(c => c.ok), checks};
}

async function main(argv = process.argv.slice(2), deps = {}) {
  const {command, o} = parse(argv);
  if (command === 'help') { console.log(HELP); return; }
  const request = deps.request || apiRequest;
  if (command === 'inspect') {
    const selector = {shId: o['sh-id']};
    if (o['branch-id'] !== undefined) selector.branchId = o['branch-id'];
    if (o['admin-id'] !== undefined) selector.adminId = o['admin-id'];
    const session = (deps.load || loadSession)(selector);
    if (!session) throw Error('没有匹配会话，请先登录');
    const report = await api.inspectExpert(session, request);
    if (o.out) { fs.writeFileSync(o.out, JSON.stringify(report, null, 2), {flag: 'wx'}); console.log(JSON.stringify({out: path.resolve(o.out)}, null, 2)); }
    else console.log(JSON.stringify(report, null, 2));
    return report;
  }
  const plan = parseJson(fs.readFileSync(o.input, 'utf8').replace(/^\uFEFF/, ''));
  const target = plan.target || {};
  const selector = {shId: String(target.shId || o['sh-id'] || '')};
  if (o['branch-id'] !== undefined) selector.branchId = o['branch-id'];
  if (o['admin-id'] !== undefined) selector.adminId = o['admin-id'];
  const session = (deps.load || loadSession)(selector);
  if (!session) throw Error('没有匹配会话，请先登录');
  if (String(session.shId) !== selector.shId) throw Error('会话协会与计划不一致');
  const normalized = api.normalizePlan(plan, session);
  let report;
  if (command === 'check') {
    const state = await api.readExpert(session, request);
    const actions = api.planActions(normalized, state);
    report = {shId: String(session.shId), preview: true, identity: identity(session), actions: actions.map(a => ({kind: a.kind, page: a.page, label: a.def?.label || a.label, type: a.def?.type || a.type, id: a.id, source: a.source, poolFill: !!a.poolFill})), template: normalized.template ? {source: normalized.template.source, placements: normalized.template.placements.length} : null};
  } else if (command === 'apply') {
    const result = await api.applyPlan({plan: normalized, session, request, superRequest: superRequestFactory(deps), runDir: o['run-dir'], submit: !!o.submit, template: o['no-template'] ? false : true, upload: o['no-upload'] ? false : true, python: o.python});
    report = result.report;
  } else {
    report = await verifyPlan({plan: normalized, session, request, runDir: o['run-dir'], fetcher: deps.fetch});
  }
  if (o.out) fs.writeFileSync(o.out, JSON.stringify(report, null, 2), {flag: 'wx'});
  console.log(JSON.stringify(o.out ? {...report, out: path.resolve(o.out)} : report, null, 2));
  if (command === 'verify' && !report.passed) process.exitCode = 2;
  return report;
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = e.exitCode || 1; });
module.exports = {main, parse, verifyPlan};
