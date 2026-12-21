'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  assert = require('node:assert/strict');
const engine = require('./engine.cjs'),
  sessions = require('../identity.cjs');
const hash = (x) =>
  crypto
    .createHash('sha256')
    .update(typeof x === 'string' || Buffer.isBuffer(x) ? x : JSON.stringify(x))
    .digest('hex');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
function write(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function sourceCheck(source) {
  if (source) assert.equal(hash(fs.readFileSync(source.file)), source.sha256, '原始名单文件发生变化');
}
function identityCheck(target, s, prior) {
  const now = sessions.identity(s);
  assert.equal(now.shId, target.shId);
  if (target.chamberName) assert.equal(now.chamberName, target.chamberName);
  for (const k of ['branchId', 'adminId']) if (target[k] != null) assert.equal(now[k], target[k]);
  if (prior) for (const k of ['shId', 'branchId', 'adminId']) assert.equal(now[k], prior[k], '执行身份变化');
}
function summary(r) {
  const stages = {};
  for (const x of r.execution || []) stages[x.stage] = (stages[x.stage] || 0) + 1;
  return {
    status: r.status,
    ready: r.plan?.ready,
    mode: r.plan?.config.mode,
    target: r.identity,
    rows: r.execution?.length || 0,
    stages,
    error: r.error,
    audit: r.audit ? { passed: r.audit.passed, issues: r.audit.issues } : undefined,
  };
}
function immutable(r) {
  return { plan: r.plan, source: r.source };
}
async function preview(config, source, s, request, runDir, { checkImage = engine.imageCheck } = {}) {
  identityCheck(config.target, s);
  sourceCheck(source);
  fs.mkdirSync(path.dirname(runDir), { recursive: true });
  fs.mkdirSync(runDir);
  const file = path.join(runDir, 'report.json'),
    r = {
      version: 1,
      identity: sessions.identity(s),
      source,
      status: 'preparing',
      createdAt: new Date().toISOString(),
    };
  write(file, r);
  try {
    r.plan = await engine.prepare(config, request, checkImage);
    r.planHash = hash(immutable(r));
    r.execution = r.plan.rows.map((x) => ({ stage: x.stage }));
    r.status = r.plan.ready ? 'prepared' : 'blocked';
    write(file, r);
    return r;
  } catch (e) {
    r.status = 'preflight_failed';
    r.error = e.message;
    write(file, r);
    throw e;
  }
}
async function reconcile(r, request, persist) {
  for (let i = 0; i < r.execution.length; i++) {
    const e = r.execution[i],
      row = r.plan.rows[i];
    if (!['sending', 'returned', 'uncertain', 'verified'].includes(e.stage)) continue;
    try {
      e.after = await engine.verifyRow(r.plan.config, row, request);
      e.stage = 'verified';
      e.verifiedAt = new Date().toISOString();
      delete e.error;
    } catch (error) {
      e.stage = 'uncertain';
      e.error = error.message;
      persist();
      if (error.remote || error.exitCode) throw error;
    }
    persist();
  }
  return r.execution.some((x) => x.stage === 'uncertain');
}
async function audit(r, request) {
  const c = r.plan.config,
    after = await engine.listCerts(c, request),
    before = r.plan.list,
    issues = [];
  assert.deepEqual(after.map((x) => id(x.id)).sort(), before.map((x) => id(x.id)).sort(), '证书集合变化');
  for (const old of before) {
    const now = after.find((x) => id(x.id) === id(old.id));
    let exclude;
    const index = r.plan.rows.findIndex((x) => x.memberCertId === id(old.id));
    if (
      index >= 0 &&
      ['verified', 'already_current', 'shared_target'].includes(r.execution[index].stage) &&
      c.mode !== 'person-photo'
    )
      exclude = c.mode === 'cert-image' ? 'certImg' : 'idPhoto';
    if (exclude === 'certImg' && now.certImg !== r.plan.rows[index].expectedImages.join(','))
      issues.push({ memberCertId: id(old.id), field: 'certImg', reason: '列表图片与目标不一致' });

    for (const k of [
      'certNo',
      'userId',
      'companyId',
      'memberId',
      'offerId',
      'awardTime',
      'expireTime',
      'awardSource',
      'awardStatus',
      'auditStatus',
      'online',
      'invalid',
      'certImg',
      'idPhoto',
      'certPdf',
      'qrCode',
    ]) {
      if (k !== exclude && JSON.stringify(now[k]) !== JSON.stringify(old[k]))
        issues.push({ memberCertId: id(old.id), field: k });
    }
    const cleanFields = (x) =>
      Object.fromEntries(
        Object.entries(x.fieldAnswers || {}).filter(([key]) => {
          if (!exclude) return true;
          const f = r.plan.rows[index].before.cert.formAnswers.find((f) => f.fieldProperty === exclude);
          return key !== id(f.id);
        }),
      );
    if (JSON.stringify(engine.stable(cleanFields(now))) !== JSON.stringify(engine.stable(cleanFields(old))))
      issues.push({ memberCertId: id(old.id), field: 'fieldAnswers' });
  }
  r.audit = { checkedAt: new Date().toISOString(), passed: issues.length === 0, issues, afterList: after };
  assert.equal(issues.length, 0, '列表非目标属性变化，见audit.issues');
}
const id = sessions.id;
async function execute(runDir, s, request, { resume = false, readOnly = false, onProgress = () => {} } = {}) {
  const file = path.join(runDir, 'report.json'),
    lock = path.join(runDir, '.lock'),
    fd = fs.openSync(lock, 'wx');
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  let r,
    validated = false;
  try {
    r = read(file);
    assert.equal(r.version, 1);
    assert(r.plan?.ready, '预览未就绪');
    assert.equal(hash(immutable(r)), r.planHash, '计划被修改，禁止执行');
    sourceCheck(r.source);
    identityCheck(r.plan.config.target, s, r.identity);
    const persist = () => write(file, r),
      c = r.plan.config;
    if (!resume && !readOnly) assert.equal(r.status, 'prepared', '执行已开始，先reconcile再resume');
    validated = true;
    if (resume || readOnly) {
      const unknown = await reconcile(r, request, persist);
      if (unknown) {
        r.status = 'uncertain';
        persist();
        if (readOnly) return r;
        throw Error('仍有未知结果，不允许重放');
      }
    }
    if (!readOnly) {
      r.status = 'running';
      persist();
      for (let i = 0; i < r.execution.length; i++) {
        const e = r.execution[i],
          row = r.plan.rows[i];
        if (e.stage !== 'planned') continue;
        const now = await engine.current(c, row, request);
        assert.deepEqual(now.snapshot, row.before.snapshot, '预览后记录发生变化');
        if (c.mode === 'person-photo')
          assert.deepEqual(now.certSnapshot, row.before.certSnapshot, '证书归属或答案变化');
        assert.equal(id(now.field.id), id(row.before.field.id), '目标字段变化');
        if (c.mode === 'person-photo')
          assert.equal(id(now.field.answerId), id(row.before.field.answerId), '答案容器变化');
        const spec = engine.writeSpec(c, row, now);
        e.stage = 'sending';
        e.sentAt = new Date().toISOString();
        persist();
        e.response = await request('json', spec.path, spec.params, row.before);
        e.stage = 'returned';
        persist();
        e.after = await engine.verifyRow(c, row, request);
        e.stage = 'verified';
        e.verifiedAt = new Date().toISOString();
        persist();
        onProgress(summary(r));
      }
    }
    for (let i = 0; i < r.execution.length; i++)
      if (['already_current', 'shared_target'].includes(r.execution[i].stage)) {
        r.execution[i].after = await engine.verifyRow(c, r.plan.rows[i], request);
      }
    const complete = r.execution.every((x) =>
      ['verified', 'skipped', 'already_current', 'shared_target'].includes(x.stage),
    );
    if (complete) {
      for (let i = 0; i < r.execution.length; i++)
        if (r.execution[i].stage === 'verified')
          r.execution[i].after = await engine.verifyRow(c, r.plan.rows[i], request);
      await audit(r, request);
      r.status = 'complete';
      r.completedAt = new Date().toISOString();
    } else r.status = 'ready-to-resume';
    delete r.error;
    persist();
    return r;
  } catch (e) {
    if (r && validated) {
      r.error = e.message;
      r.status = r.execution?.some((x) => ['sending', 'returned', 'uncertain'].includes(x.stage))
        ? 'uncertain'
        : 'stopped';
      write(file, r);
    }
    throw e;
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}
function reportCsv(r, file) {
  const labels = {
    verified: '更新成功且回查通过',
    skipped: '保留未更新',
    already_current: '目标图片已存在',
    shared_target: '同一对象共用更新',
    planned: '尚未发送',
    blocked: '待解决',
    uncertain: '结果未知',
    sending: '请求发送中',
    returned: '请求成功待核验',
  };
  const quote = (v) =>
    '"' +
    String(v ?? '')
      .replace(/^[=+@\-\t\r]/, (m) => "'" + m)
      .replaceAll('"', '""') +
    '"';
  const rows = [
    ['源行号', '证书编号', '证书记录ID', '个人ID', '模式', '结果', '原图片', '目标图片', '异常'],
    ...r.plan.rows.map((x, i) => [
      x.row,
      x.certNo,
      x.memberCertId,
      x.userId,
      r.plan.config.mode,
      labels[r.execution[i].stage] || r.execution[i].stage,
      (x.before?.images || []).join('\n'),
      (x.expectedImages || x.imageUrls).join('\n'),
      r.execution[i].error || x.reason || '',
    ]),
  ];
  fs.writeFileSync(file, '\uFEFF' + rows.map((x) => x.map(quote).join(',')).join('\r\n'), { flag: 'wx', mode: 0o600 });
}
module.exports = { hash, read, write, preview, execute, summary, reportCsv };
