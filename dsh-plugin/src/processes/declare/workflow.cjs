'use strict';

const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  crypto = require('node:crypto'),
  { spawnSync } = require('node:child_process');
const C = require('./core.cjs'),
  S = require('../identity.cjs'),
  { redact } = require('../../dpapi.mjs');
const digest = (x) => crypto.createHash('sha256').update(x).digest('hex');
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
const keyRE = /^[a-z][a-z0-9_-]*$/;
function atomic(file, value) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}
// C6: pass string secret array to dpapi.redact instead of a raw session object.
const secrets = (s) => [s?.token, s?.zToken, ...(s?.cookies || []).map((c) => c?.value)].filter(Boolean);
function safeState(state, session) {
  const list = secrets(session);
  const clean = redact({ ...state, steps: null, results: null }, list);
  for (const map of ['steps', 'results'])
    clean[map] = Object.fromEntries(Object.entries(state[map]).map(([key, value]) => [key, redact(value, list)]));
  return clean;
}
function select(value, at = '') {
  let values = [value];
  for (const segment of at ? at.split('.') : [])
    values = values.flatMap((v) =>
      segment === '*' ? (Array.isArray(v) ? v : []) : v != null && Object.hasOwn(v, segment) ? [v[segment]] : [],
    );
  return values;
}
function subset(actual, expected, key = '') {
  if (Array.isArray(expected))
    return Array.isArray(actual) && actual.length === expected.length && expected.every((v, i) => subset(actual[i], v));
  if (expected && typeof expected === 'object')
    return (
      actual != null &&
      typeof actual === 'object' &&
      Object.entries(expected).every(([k, v]) => Object.hasOwn(actual, k) && subset(actual[k], v, k))
    );
  if (
    /^(id|shId|branchId|adminId|formId|pageId|refForm|templateId|declareId|declarationId)$/.test(key) &&
    actual != null &&
    expected != null
  )
    return String(actual) === String(expected);
  return actual === expected;
}
function resolve(value, results) {
  if (Array.isArray(value)) return value.map((v) => resolve(v, results));
  if (value && typeof value === 'object') {
    if (Object.hasOwn(value, '$ref')) {
      if (Object.keys(value).length !== 1 || typeof value.$ref !== 'string')
        throw Error('引用必须是单独的 {$ref:"步骤.属性"}');
      const [step, ...parts] = value.$ref.split('.');
      if (!Object.hasOwn(results, step)) throw Error('尚无步骤结果 ' + step);
      let result = results[step];
      for (const k of parts) {
        if (!result || typeof result !== 'object' || !Object.hasOwn(result, k)) throw Error('引用不存在 ' + value.$ref);
        result = result[k];
      }
      return structuredClone(result);
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, results)]));
  }
  return value;
}
function validate(plan, base, { checkFiles = true } = {}) {
  if (plan.version !== 1 || !plan.target || !Array.isArray(plan.steps) || !plan.steps.length)
    throw Error('需要 version:1、target、steps');
  S.id(plan.target.shId, 'target.shId');
  for (const k of ['branchId', 'adminId']) if (plan.target[k] !== undefined) S.id(plan.target[k], k);
  const known = new Set(),
    files = [];
  function refs(v) {
    if (!v || typeof v !== 'object') return;
    if (Object.hasOwn(v, '$ref')) {
      if (Object.keys(v).length !== 1 || typeof v.$ref !== 'string' || !known.has(v.$ref.split('.')[0]))
        throw Error('引用必须指向前面的步骤');
      return;
    }
    for (const x of Object.values(v)) refs(x);
  }
  function source(step) {
    if (typeof step.file !== 'string' || !step.file || !/^[a-f0-9]{64}$/.test(step.sha256 || ''))
      throw Error(step.key + '需要源file和sha256');
    const file = path.resolve(base, step.file);
    if (checkFiles && digest(fs.readFileSync(file)) !== step.sha256) throw Error('源文件哈希变化 ' + step.key);
    files.push({ key: step.key, file, sha256: step.sha256 });
  }
  for (const step of plan.steps) {
    if (!keyRE.test(step.key) || known.has(step.key)) throw Error('步骤key格式错误或重复');
    refs(step);
    if (step.action === 'request') {
      const op = C.catalog[step.path];
      if (!op || op.method !== step.method) throw Error('路径或方法未编码 ' + step.key);
      if (!step.params || Array.isArray(step.params)) throw Error('步骤params必须是对象');
      if (op.mode === 'write') {
        if (!['create', 'update'].includes(step.effect)) throw Error('写步骤需要effect:create/update');
        const v = step.verify;
        if (
          !v ||
          C.catalog[v.path]?.mode !== 'read' ||
          C.catalog[v.path]?.method !== v.method ||
          !v.params ||
          !v.match ||
          !Object.keys(v.match).length ||
          !v.expect ||
          !Object.keys(v.expect).length
        )
          throw Error('写步骤需要只读verify、唯一match和expect');
        if (step.path !== '/declaration/create' && !step.target) throw Error('写步骤需要target项目引用');
      }
    } else if (step.action === 'upload') {
      if (!['doc', 'form', 'fullInput'].includes(step.typeName)) throw Error('上传类型错误');
      if (step.file && typeof step.file === 'object') {
        if (!step.file.$ref || !step.sha256?.$ref) throw Error('生成文件需引用前序file和sha256');
      } else source(step);
    } else if (step.action === 'template') {
      source(step);
      if (!step.spec || !Array.isArray(step.spec.edits) || !step.spec.bindings)
        throw Error('模板需要spec.edits/bindings');
    } else throw Error('不支持的步骤动作 ' + step.action);
    known.add(step.key);
  }
  return {
    hash: digest(JSON.stringify(plan)),
    files,
    steps: plan.steps.map((s) => ({ key: s.key, action: s.action, path: s.path, effect: s.effect })),
    target: plan.target,
  };
}
function matching(data, spec) {
  const candidates = select(data, spec.at || '').flatMap((x) => (Array.isArray(x) ? x : [x]));
  const hits = candidates.filter((x) => subset(x, spec.match || {}));
  if (hits.length === 0) return { status: 'missing' };
  if (hits.length !== 1) return { status: 'ambiguous', count: hits.length };
  return { status: subset(hits[0], spec.expect || {}) ? 'matched' : 'different', value: hits[0] };
}
function inside(root, name) {
  const file = path.resolve(root, name),
    relative = path.relative(root, file);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw Error('输出越过执行目录');
  return file;
}
async function execute({
  planFile,
  runDir,
  mode = 'run',
  submit = false,
  session,
  python = 'python',
  deps = {},
  recoverLock = false,
  retryUploadAuthorization = false,
}) {
  const plan = readJSON(planFile),
    base = path.dirname(path.resolve(planFile)),
    info = validate(plan, base, { checkFiles: mode !== 'status' });
  if (!['run', 'resume', 'verify', 'status', 'preview'].includes(mode))
    throw Error('模式应为preview/run/resume/verify/status');
  if (mode === 'preview' || (['run', 'resume'].includes(mode) && !submit))
    return { preview: true, ...info, onlineOwnershipVerified: false };
  if (!runDir) throw Error('需要run-dir');
  runDir = path.resolve(runDir);
  const stateFile = inside(runDir, 'state.json');
  if (mode === 'status') {
    const s = readJSON(stateFile);
    if (s.planHash !== info.hash) throw Error('计划与执行记录不一致');
    return { target: s.target, status: s.status, steps: s.steps };
  }
  if (mode !== 'verify' && plan.steps.some((s) => s.action === 'template')) {
    const check = (deps.spawn || spawnSync)(
      python,
      ['-B', '-X', 'utf8', '-c', 'import sys,zipfile,json,hashlib,xml.etree.ElementTree; assert sys.version_info.major == 3'],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 },
    );
    if (check.status !== 0) throw Error('Python环境不可用，请安装 Python 3；尚未执行任何业务请求');
  }
  if (!session) throw Error('缺少插件会话');
  for (const k of ['shId', 'branchId', 'adminId', 'chamberName'])
    if (plan.target[k] !== undefined && String(session[k] ?? 0) !== String(plan.target[k]))
      throw Error('会话与计划目标不符 ' + k);
  fs.mkdirSync(runDir, { recursive: true });
  const lockFile = inside(runDir, 'workflow.lock');
  if (recoverLock && fs.existsSync(lockFile)) {
    const l = readJSON(lockFile);
    if (l.host !== os.hostname()) throw Error('锁属于其他主机，不能自动恢复');
    let live = true;
    try {
      process.kill(l.pid, 0);
    } catch (e) {
      if (e.code === 'ESRCH') live = false;
      else throw e;
    }
    if (live) throw Error('锁进程仍在运行');
    fs.unlinkSync(lockFile);
  }
  let lock;
  try {
    lock = fs.openSync(lockFile, 'wx');
  } catch {
    throw Error('执行目录已被锁定；确认原进程结束后再继续');
  }
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, host: os.hostname() }));
  fs.closeSync(lock);
  const run = deps.run,
    upload = deps.upload;
  let state;
  const checks = [];
  try {
    const exists = fs.existsSync(stateFile);
    if (mode === 'run' && exists) throw Error('目录已有执行记录，请用resume或verify');
    if (mode !== 'run' && !exists) throw Error('未找到可恢复执行记录');
    const loaded = exists
      ? readJSON(stateFile)
      : {
          version: 1,
          planHash: info.hash,
          target: plan.target,
          status: 'running',
          steps: {},
          results: {},
          files: info.files,
        };
    if (loaded.planHash !== info.hash) throw Error('计划已改变，不能恢复；使用原计划或单独制定修改计划');
    state = loaded;
    const save = () => atomic(stateFile, safeState(state, session));
    if (!exists) save();
    if (mode === 'verify')
      atomic(inside(runDir, 'verification.json'), {
        at: new Date().toISOString(),
        planHash: info.hash,
        target: plan.target,
        passed: false,
        status: 'running',
        checks: [],
      });
    const callDir = inside(runDir, 'calls');
    fs.mkdirSync(callDir, { recursive: true });
    let index = 0;
    const read = async (spec) => {
      const out = path.join(callDir, 'read-' + Date.now() + '-' + index++ + '.json');
      await run({ session, endpoint: spec.path, method: spec.method, params: spec.params, out });
      return readJSON(out).data;
    };
    const probe = async (spec) => matching(await read(spec), spec);
    const checkUpload = async (result, step) => {
      if (result.sha256 !== step.sha256 || result.stage !== 'complete' || typeof result.url !== 'string')
        throw Error('上传记录不匹配 ' + step.key);
      const u = new URL(result.url);
      if (
        u.protocol !== 'https:' ||
        u.hostname !== 'console.shanghuiyidisk.com' ||
        !decodeURIComponent(u.pathname).startsWith('/shy/' + session.shId + '/')
      )
        throw Error('上传记录资源归属不符');
      if (deps.verifyUpload) return deps.verifyUpload(result);
      const response = await deps.fetcher(result.url, {
        redirect: 'error',
        headers: { Referer: 'https://www.shanghuiyi.com/console/', 'User-Agent': session.userAgent || 'Mozilla/5.0' },
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok || digest(Buffer.from(await response.arrayBuffer())) !== result.sha256)
        throw Error('上传资源回查失败 ' + step.key);
    };

    for (const raw of plan.steps) {
      const step = resolve(raw, state.results),
        entry = state.steps[step.key];
      if (step.action === 'request' && C.catalog[step.path].mode === 'read') {
        if (mode === 'verify' && !entry) {
          checks.push({ key: step.key, passed: false, reason: 'not-executed' });
          continue;
        }
        const data = await read(step);
        let value = data;
        if (step.match) {
          const p = matching(data, step);
          if (p.status !== 'matched') throw Error('查询选择不唯一或不符合预期 ' + step.key + ': ' + p.status);
          value = p.value;
        } else if (step.expect && !subset(data, step.expect)) throw Error('查询结果不符合预期 ' + step.key);
        if (entry?.phase === 'done' && digest(JSON.stringify(value)) !== entry.resultHash) {
          for (const k of step.pin || (value && typeof value === 'object' && Object.hasOwn(value, 'id') ? ['id'] : []))
            if (!subset(select(value, k), select(state.results[step.key], k)))
              throw Error('查询引用已变化 ' + step.key + '.' + k);
        }
        state.results[step.key] = value;
        state.steps[step.key] = { phase: 'done', resultHash: digest(JSON.stringify(value)) };
        save();
        checks.push({ key: step.key, passed: true });
        continue;
      }
      if (step.action === 'request') {
        const observed = await probe(step.verify);
        if (mode === 'verify') {
          const sameObject = entry?.objectId === undefined || String(observed.value?.id) === entry.objectId;
          checks.push({
            key: step.key,
            passed: entry?.phase === 'done' && observed.status === 'matched' && sameObject,
            reason: sameObject ? observed.status : 'object-replaced',
          });
          continue;
        }
        if (entry?.phase === 'done') {
          if (observed.status !== 'matched') throw Error('已完成步骤发生变化 ' + step.key + ': ' + observed.status);
          if (entry.objectId !== undefined && String(observed.value.id) !== entry.objectId)
            throw Error('已完成对象被替换 ' + step.key);
          state.results[step.key] = observed.value;
          continue;
        }
        const pending = entry?.out && fs.existsSync(entry.out + '.pending');
        if (pending) {
          if (observed.status !== 'matched') throw Error('写入结果待核对，未重放 ' + step.key + ': ' + observed.status);
          state.results[step.key] = observed.value;
          state.steps[step.key] = {
            ...entry,
            phase: 'done',
            recoveredByRead: true,
            objectId: observed.value.id === undefined ? undefined : String(observed.value.id),
          };
          save();
          continue;
        }
        if (observed.status === 'ambiguous') throw Error('匹配到多个对象 ' + step.key);
        if (step.effect === 'create' && observed.status !== 'missing')
          throw Error('已有同名或同键对象，禁止自动认领 ' + step.key);
        if (step.effect === 'update' && observed.status === 'missing') throw Error('更新对象不存在 ' + step.key);
        if (step.effect === 'update' && observed.status === 'matched') {
          state.results[step.key] = observed.value;
          state.steps[step.key] = {
            phase: 'done',
            alreadySatisfied: true,
            objectId: observed.value.id === undefined ? undefined : String(observed.value.id),
          };
          save();
          continue;
        }
        const attempt = (entry?.attempt || 0) + 1,
          out = path.join(callDir, step.key + '-' + attempt + '.json');
        state.steps[step.key] = { phase: 'attempting', attempt, out };
        save();
        await run({
          session,
          endpoint: step.path,
          method: step.method,
          params: step.params,
          target: step.target,
          submit: true,
          out,
        });
        const after = await probe(step.verify);
        if (after.status !== 'matched') throw Error('保存后回查未通过 ' + step.key + ': ' + after.status);
        state.results[step.key] = after.value;
        state.steps[step.key] = {
          ...state.steps[step.key],
          phase: 'done',
          objectId: after.value.id === undefined ? undefined : String(after.value.id),
        };
        save();
      } else if (step.action === 'upload') {
        const file = path.resolve(base, step.file);
        if (digest(fs.readFileSync(file)) !== step.sha256) throw Error('上传文件已改变 ' + step.key);
        if (entry?.phase === 'done') {
          await checkUpload(state.results[step.key], step);
          checks.push({ key: step.key, passed: true });
          continue;
        }
        if (mode === 'verify') {
          checks.push({ key: step.key, passed: false, reason: 'not-complete' });
          continue;
        }
        if (entry) {
          const receipt = fs.existsSync(entry.out) ? readJSON(entry.out) : null;
          if (receipt?.stage === 'complete' && receipt.sha256 === step.sha256) {
            await checkUpload(receipt, step);
            state.results[step.key] = receipt;
            state.steps[step.key] = { ...entry, phase: 'done', recoveredFromReceipt: true };
            save();
            continue;
          }
          const authorizationOnly =
            retryUploadAuthorization &&
            receipt?.stage === 'authorizing' &&
            !receipt.key &&
            !receipt.url &&
            receipt.sha256 === step.sha256 &&
            String(receipt.shId) === String(session.shId) &&
            receipt.typeName === step.typeName;
          if ((receipt || fs.existsSync(entry.out + '.pending')) && !authorizationOnly)
            throw Error('上传阶段待核对，不重传 ' + step.key + '；报告 ' + entry.out);
          if (authorizationOnly) {
            state.uploadRecoveries ??= [];
            state.uploadRecoveries.push({
              key: step.key,
              previousOut: entry.out,
              reason: 'Explicit recovery: authorizing checkpoint has no object key or URL; file upload was not started',
            });
            save();
          }
        }
        const attempt = (entry?.attempt || 0) + 1,
          out = path.join(callDir, step.key + '-upload-' + attempt + '.json');
        state.steps[step.key] = { phase: 'attempting', attempt, out };
        save();
        const result = await upload({ session, file, typeName: step.typeName, out, submit: true });
        if (result.stage !== 'complete') throw Error('上传未完成');
        state.results[step.key] = result;
        state.steps[step.key] = { phase: 'done', out };
        save();
      } else if (step.action === 'template') {
        if (entry?.phase === 'done') {
          const r = state.results[step.key];
          if (digest(fs.readFileSync(r.file)) !== r.sha256) throw Error('生成模板已改变 ' + step.key);
          checks.push({ key: step.key, passed: true });
          continue;
        }
        if (mode === 'verify') {
          checks.push({ key: step.key, passed: false, reason: 'not-complete' });
          continue;
        }
        const dir = inside(runDir, 'artifacts');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, step.key + '.docx'),
          report = path.join(dir, step.key + '.json');
        if (entry) {
          if (fs.existsSync(report)) {
            const r = readJSON(report);
            if (digest(fs.readFileSync(r.file)) === r.sha256) {
              state.results[step.key] = r;
              state.steps[step.key] = { phase: 'done', recoveredFromReceipt: true };
              save();
              continue;
            }
          }
          throw Error('本地模板生成中断；核对现有文件，不能覆盖');
        }
        const spec = path.join(dir, step.key + '-spec.json');
        atomic(spec, { ...step.spec, sourceSha256: step.sha256 });
        state.steps[step.key] = { phase: 'attempting', file, report };
        save();
        // C1: force UTF-8 stdout and skip bytecode writes in packaged plugin directory.
        const args = [
          '-B',
          '-X',
          'utf8',
          path.join(__dirname, 'docx_slots.py'),
          'bind',
          path.resolve(base, step.file),
          '--spec',
          spec,
          '--output',
          file,
          '--report',
          report,
        ];
        const result = (deps.spawn || spawnSync)(python, args, { encoding: 'utf8', windowsHide: true });
        if (result.status !== 0)
          throw Error('模板绑定失败 ' + String(result.stderr || result.error || '').slice(0, 1500));
        const receipt = readJSON(report);
        state.results[step.key] = receipt;
        state.steps[step.key] = { phase: 'done' };
        save();
      }
      if (deps.progress) deps.progress({ key: step.key, phase: state.steps[step.key]?.phase });
    }
    if (mode === 'verify') {
      const report = {
        at: new Date().toISOString(),
        planHash: info.hash,
        target: plan.target,
        passed: checks.every((c) => c.passed),
        checks,
        layoutVerified: false,
        filledExportVerified: false,
      };
      atomic(inside(runDir, 'verification.json'), report);
      return report;
    }
    state.status = 'complete';
    delete state.error;
    save();
    return {
      status: 'complete',
      steps: Object.keys(state.steps).length,
      runDir,
      plannedStepsVerified: true,
      layoutVerified: false,
      filledExportVerified: false,
    };
  } catch (e) {
    if (state) {
      state.status = 'needs-attention';
      state.error = String(redact(e.message, secrets(session)));
      atomic(stateFile, safeState(state, session));
      if (mode === 'verify')
        atomic(inside(runDir, 'verification.json'), {
          at: new Date().toISOString(),
          planHash: info.hash,
          target: plan.target,
          passed: false,
          status: 'error',
          checks,
          error: state.error,
          layoutVerified: false,
          filledExportVerified: false,
        });
    }
    throw e;
  } finally {
    fs.unlinkSync(lockFile);
  }
}
module.exports = { validate, resolve, select, subset, matching, execute, digest };
