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
function sourceHash(source) {
  if (source && hash(fs.readFileSync(source.file)) !== source.sha256) throw Error('原名单变化，不允许继续原执行');
}
function assertIdentity(c, s) {
  if (String(s.shId) !== c.target.shId || s.chamberName !== c.target.chamberName) throw Error('目标协会不符');
  for (const k of ['branchId', 'adminId'])
    if (c.target[k] != null && String(s[k] ?? 0) !== c.target[k]) throw Error('管理身份不符');
}
function newPersons(r) {
  return (r.plan?.rows || [])
    .filter((row) => row.personAction === 'create' && row.stage === 'verified' && row.personVerified)
    .map((row) => ({
      sheet: row.sheet || '',
      row: row.row,
      name: row.name,
      mobile: row.mobile,
      userId: row.person.userId,
      offerId: row.offerId,
      branchName: row.branchName,
      jobName: row.jobName,
    }));
}
function write(file, value) {
  if (value.plan) value.newPersons = newPersons(value);
  const temp = file + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}
function summary(r) {
  const stages = {};
  for (const row of r.plan?.rows || []) stages[row.stage || 'planned'] = (stages[row.stage || 'planned'] || 0) + 1;
  const created = newPersons(r);
  return {
    status: r.status,
    ready: r.plan?.ready,
    rows: r.plan?.rows?.length || 0,
    stages,
    plannedNewPersons: (r.plan?.rows || []).filter((row) => row.personAction === 'create').length,
    newPersonCount: created.length,
    newPersons: created,
    issues: r.plan?.issues || [],
    error: r.error,
  };
}
async function verifyRow(r, row, request) {
  if (row.personAction === 'create') await engine.resolveCreatedPerson(r.config, row, request);
  return engine.verifyRow(row, request);
}
function immutable(r) {
  const { rows, ...plan } = r.plan;
  return {
    config: r.config,
    source: r.source,
    plan,
    rows: rows.map(({ payload, operation, selectedMemberId, branchId, jobId, personAction, mobile, beforeDetail }) => ({
      payload,
      operation,
      selectedMemberId,
      branchId,
      jobId,
      personAction,
      mobile,
      beforeDetail,
    })),
  };
}
async function preview(config, source, session, request, runDir) {
  assertIdentity(config, session);
  sourceHash(source);
  const plan = await engine.prepare(config, request);
  const r = {
    version: 1,
    config,
    source,
    configHash: hash(config),
    identity: sessions.identity(session),
    startedAt: new Date().toISOString(),
    status: plan.ready ? 'prepared' : 'blocked',
    plan,
  };
  for (const row of plan.rows) row.stage = 'planned';
  r.planHash = hash(immutable(r));
  fs.mkdirSync(path.dirname(runDir), { recursive: true });
  fs.mkdirSync(runDir);
  write(path.join(runDir, 'report.json'), r);
  return r;
}
async function audit(r, request) {
  const targetIds = new Set(r.plan.rows.filter((row) => row.offerId).map((row) => row.offerId));
  const snapshots = [];
  for (const before of r.plan.snapshots) {
    const after = await engine.paginate(request, '/memberOffer/offerList', {
      branchId: before.branchId,
      keyword: '',
      memberType: 0,
      offerStatus: '',
    });
    snapshots.push({ branchId: before.branchId, list: after });
    const expected = new Set(before.list.map((x) => String(x.id)));
    for (const row of r.plan.rows) if (row.branchId === before.branchId && row.offerId) expected.add(row.offerId);
    assert.deepEqual(new Set(after.map((x) => String(x.id))), expected, '任职集合有新增之外的变化，需要核对');
    for (const old of before.list) {
      const now = after.find((x) => String(x.id) === String(old.id));
      assert(now);
      for (const k of ['userId', 'branchId', 'jobName', 'username', 'offerStatus'])
        assert.equal(String(now[k]), String(old[k]), '原任职属性改变：' + k);
      assert.deepEqual(now.fieldAnswers, old.fieldAnswers, '原字段改变');
      if (!targetIds.has(String(old.id))) {
        assert.equal(String(now.memberId), String(old.memberId));
        assert.equal(now.offerSource, old.offerSource);
      }
    }
  }
  for (const row of r.plan.rows) {
    if (!row.offerId) continue;
    const matches = snapshots.flatMap((s) => s.list).filter((x) => String(x.id) === row.offerId);
    assert.equal(matches.length, 1);
    const x = matches[0];
    assert.equal(String(x.userId), row.person.userId);
    assert.equal(String(x.branchId), row.branchId);
    assert.equal(x.jobName, row.jobName);
    assert.equal(x.offerStatus, 1);
    const member = row.operation === 'skip-no-member' ? row.originalMemberId : row.selectedMemberId || '-1';
    assert.equal(String(x.memberId), String(member));
    assert.equal(x.offerSource, String(member) === '-1' ? '非会员' : '个人会员');
  }
  r.audit = { checkedAt: new Date().toISOString(), snapshots };
}
async function reconcile(r, request, persist) {
  for (const row of r.plan.rows) {
    if (['planned', 'skipped'].includes(row.stage)) continue;
    try {
      if (row.personAction === 'create') await engine.resolveCreatedPerson(r.config, row, request);
      if (!row.offerId) {
        const candidates = (
          await engine.paginate(request, '/memberOffer/offerList', {
            branchId: row.branchId,
            keyword: row.mobile,
            memberType: 0,
            offerStatus: '',
          })
        ).filter(
          (x) =>
            String(x.userId) === row.person.userId && String(x.branchId) === row.branchId && x.jobName === row.jobName,
        );
        const prior = new Set(r.plan.snapshots.flatMap((s) => s.list).map((x) => String(x.id)));
        if (candidates.length === 1 && !prior.has(String(candidates[0].id))) {
          row.offerId = String(candidates[0].id);
          row.reconciledFromList = true;
        }
      }
      if (row.offerId) {
        row.afterDetail = await engine.verifyRow(row, request);
        row.stage = 'verified';
        delete row.verifyError;
      }
    } catch (e) {
      row.stage = 'uncertain';
      row.verifyError = e.message;
      if (e.remote || e.exitCode) {
        persist();
        throw e;
      }
    }
    persist();
  }
  const unknown = r.plan.rows.filter((row) => !['planned', 'verified', 'skipped'].includes(row.stage));
  r.status = unknown.length
    ? 'uncertain'
    : r.plan.rows.every((row) => ['verified', 'skipped'].includes(row.stage))
    ? 'verified'
    : 'ready-to-resume';
  persist();
  return unknown;
}
async function execute(runDir, session, request, { resume = false, readOnly = false, onProgress = () => {} } = {}) {
  const file = path.join(runDir, 'report.json'),
    lock = path.join(runDir, '.lock');
  const fd = fs.openSync(lock, 'wx');
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
  try {
    const r = read(file),
      persist = () => write(file, r);
    assert.equal(r.version, 1);
    assert.equal(hash(immutable(r)), r.planHash, '输入发生变化');
    sourceHash(r.source);
    assertIdentity(r.config, session);
    assert.deepEqual(sessions.identity(session).shId, r.identity.shId);
    for (const k of ['branchId', 'adminId']) assert.equal(sessions.identity(session)[k], r.identity[k]);
    if (!r.plan.ready) throw Error('预览未就绪');
    if (readOnly || resume) {
      const unknown = await reconcile(r, request, persist);
      if (unknown.length) {
        if (readOnly) return r;
        throw Error('存在结果不明记录，只读回查后仍不能重放');
      }
    }
    if (readOnly) {
      if (r.plan.rows.every((row) => ['verified', 'skipped'].includes(row.stage))) {
        for (const row of r.plan.rows) if (row.stage === 'verified') await verifyRow(r, row, request);
        await audit(r, request);
        r.status = 'complete';
        persist();
      }
      return r;
    }
    if (!resume && r.status !== 'prepared') throw Error('执行已开始，请用reconcile/resume核对原目录');
    const current = (await request('get', '/form/pageWithAnswer', { formId: r.plan.formId, recordId: '' })).data;
    assert.deepEqual(current, r.plan.pages, '任职表单变化，请核对后重新规划');
    r.status = 'running';
    persist();
    try {
      for (const row of r.plan.rows) {
        if (['verified', 'skipped'].includes(row.stage)) continue;
        if (row.stage !== 'planned') throw Error('记录已发送，禁止重放');
        if (['skip', 'skip-no-member'].includes(row.operation)) {
          if (row.offerId)
            engine.validateDetail(
              await engine.detail(request, row.offerId),
              row,
              row.originalMemberId === '-1' ? null : row.originalMemberId,
              row.operation === 'skip' && r.config.action === 'import' ? row.payload : null,
            );
          row.stage = 'skipped';
          persist();
          continue;
        }
        if (row.personAction === 'reuse-created') {
          const source = r.plan.rows[row.personSourceRow];
          assert(
            source?.personAction === 'create' &&
              source.stage === 'verified' &&
              source.personVerified &&
              source.mobile === row.mobile &&
              source.name === row.name,
            '本批新增个人尚未完成回查',
          );
          row.person = { ...source.person };
          persist();
        }
        const jobs = (await request('get', '/job/listV2', { branchId: row.branchId, type: 2 })).data.list;
        assert(
          jobs.some(
            (j) =>
              String(j.jobId ?? j.id) === row.jobId &&
              j.jobName === row.jobName &&
              String(j.shId) === r.config.target.shId,
          ),
          '职务发生变化',
        );
        const branches = await engine.paginate(
          request,
          '/chamber_branch/listWithOutSettledChamber',
          { branchType: r.config.branchType, branchName: row.branchName },
          'count',
          'get',
        );
        assert(
          branches.some(
            (b) =>
              String(b.branchId ?? b.id) === row.branchId &&
              b.branchName === row.branchName &&
              String(b.shId) === r.config.target.shId,
          ),
          '机构发生变化',
        );
        await engine.recheck(r.config, row, request);
        if (row.operation === 'link') {
          const d = await engine.detail(request, row.offerId);
          engine.validateDetail(d, row, null);
          assert.deepEqual(engine.fieldList(d), engine.fieldList(row.beforeDetail), '原任职字段发生变化');
        }
        row.stage = 'sending';
        persist();
        row.response = await request(
          row.operation === 'create' ? 'json' : 'form',
          row.operation === 'create' ? '/memberOffer/addOffer' : '/memberOffer/updateOfferLink',
          row.operation === 'create' ? row.payload : { offerId: row.offerId, memberId: row.selectedMemberId },
          row.beforeDetail,
        );
        row.stage = 'returned';
        persist();
        if (row.operation === 'create') row.offerId = sessions.id(row.response.data);
        row.stage = 'saved';
        persist();
        row.afterDetail = await verifyRow(r, row, request);
        row.stage = 'verified';
        persist();
        onProgress(summary(r));
      }
      for (const row of r.plan.rows) if (row.stage === 'verified') await verifyRow(r, row, request);
      await audit(r, request);
      r.status = 'complete';
      r.completedAt = new Date().toISOString();
      delete r.error;
      persist();
      return r;
    } catch (e) {
      r.status = 'stopped';
      r.error = e.message;
      persist();
      throw e;
    }
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}
function reportCsv(r, file) {
  const created = newPersons(r);
  const out = path.resolve(file),
    parsed = path.parse(out),
    newPersonsOut = path.join(parsed.dir, parsed.name + '.new-persons.csv');
  if (out === newPersonsOut || [out, newPersonsOut].some((f) => fs.existsSync(f)))
    throw Error('报告输出已存在，请使用新文件名');
  const personStatus = (x) =>
    x.personAction === 'create'
      ? created.some((p) => p.userId === x.person?.userId)
        ? '新增已核验'
        : x.person
        ? '发现个人，任职待核验'
        : '计划新增，结果未确认'
      : x.personAction === 'reuse-created'
      ? '复用本批新增'
      : x.personAction === 'missing'
      ? '未找到，跳过'
      : '复用已有';
  const rows = [
    [
      '源行号',
      '姓名',
      '手机号码',
      '任职机构',
      '职务',
      '会籍',
      '操作',
      '执行阶段',
      '个人处理',
      'userId',
      'offerId',
      '核验问题',
    ],
    ...r.plan.rows.map((x) => [
      x.row,
      x.name,
      x.mobile,
      x.branchName,
      x.jobName,
      x.selectedMemberId ? '关联个人会籍' : '未选择会籍',
      x.operation || '',
      x.stage,
      personStatus(x),
      x.person?.userId || '',
      x.offerId || '',
      x.verifyError || '',
    ]),
  ];
  const newRows = [
    ['源工作表', '源行号', '姓名', '手机号码', 'userId', 'offerId', '任职机构', '职务'],
    ...created.map((x) => [x.sheet, x.row, x.name, x.mobile, x.userId, x.offerId, x.branchName, x.jobName]),
  ];
  const quote = (v) =>
    '"' +
    String(v ?? '')
      .replace(/^[=+@\-\t\r]/, (m) => "'" + m)
      .replaceAll('"', '""') +
    '"';
  const handles = [];
  try {
    for (const f of [out, newPersonsOut]) handles.push(fs.openSync(f, 'wx', 0o600));
    for (const [i, data] of [rows, newRows].entries())
      fs.writeFileSync(handles[i], '\uFEFF' + data.map((row) => row.map(quote).join(',')).join('\r\n'));
  } finally {
    for (const fd of handles) fs.closeSync(fd);
  }
  return newPersonsOut;
}
module.exports = { reportCsv, hash, read, summary, newPersons, preview, execute, reconcile, audit, write };
