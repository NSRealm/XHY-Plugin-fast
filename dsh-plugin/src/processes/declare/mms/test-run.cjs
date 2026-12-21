'use strict';

const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  assert = require('node:assert/strict');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
function atomic(file, value) {
  const temp = file + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}
function summary(dir) {
  const file = path.join(dir, 'test-state.json');
  if (!fs.existsSync(file)) return { status: 'not-started', resumeAllowed: false };
  const s = read(file),
    pending = fs.existsSync(path.join(dir, 'commit.pending.json')),
    response = fs.existsSync(path.join(dir, 'commit-result.json'));
  return {
    status: s.status,
    recordId: s.recordId,
    mode: s.mode,
    uploads: Object.keys(s.uploads || {}),
    commitPending: pending,
    commitResponseSaved: response,
    recovery: !pending ? 'continue-unsent' : response || s.recordId ? 'readback-first' : 'record-id-required-no-replay',
    nodeSubmitted: !!s.nodeSubmitted,
  };
}
async function verifyUpload(receipt, item, session, deps, hash) {
  if (receipt.stage !== 'complete' || receipt.sha256 !== item.sha256) throw Error('上传收据与输入不匹配。');
  const u = new URL(receipt.url);
  if (
    u.protocol !== 'https:' ||
    u.hostname !== 'mms.shanghuiyidisk.com' ||
    !decodeURIComponent(u.pathname).startsWith('/shy/' + session.shId + '/')
  )
    throw Error('恢复资源不属于当前协会。');
  if (deps.verifyUpload) return deps.verifyUpload(receipt, item);
  const r = await deps.fetcher(u, {
    redirect: 'error',
    headers: { Referer: 'https://mms.xiehuiyi.com/', 'User-Agent': session.userAgent || 'Mozilla/5.0' },
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok || hash(Buffer.from(await r.arrayBuffer())) !== item.sha256) throw Error('恢复资源下载哈希不符，不重传。');
}
async function write(ctx) {
  const { mode, dir, job, session, snap, call, deps, helpers: h, recordId, recoverLock } = ctx;
  const stateFile = path.join(dir, 'test-state.json'),
    lock = path.join(dir, 'test.lock');
  if (mode === 'apply' && fs.existsSync(dir) && fs.readdirSync(dir).length)
    throw Error('执行目录已有记录，先 verify/reconcile 或 resume；禁止换目录盲目重放同一任务。');
  if (mode === 'resume' && !fs.existsSync(stateFile)) throw Error('没有原执行记录可恢复。');
  fs.mkdirSync(dir, { recursive: true });
  if (recoverLock && fs.existsSync(lock)) {
    const l = read(lock);
    if (l.host !== os.hostname() || !Number.isInteger(l.pid) || l.pid <= 0) throw Error('锁主机或进程标识不符');
    let alive = true;
    try {
      process.kill(l.pid, 0);
    } catch (e) {
      if (e.code === 'ESRCH') alive = false;
      else throw e;
    }
    if (alive) throw Error('原进程仍在运行');
    fs.unlinkSync(lock);
  }
  const fd = fs.openSync(lock, 'wx');
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname() }));
  fs.closeSync(fd);
  let state;
  const checkpoint = () => atomic(stateFile, state),
    progress = (stage) => deps.progress?.({ stage, mode, recordId: state.recordId });
  const report = (name, value) => {
    let f = path.join(dir, name + '.json');
    if (fs.existsSync(f)) f = path.join(dir, name + '-' + Date.now() + '.json');
    h.save(f, value);
    return f;
  };
  async function once(name, route, payload) {
    const pending = path.join(dir, name + '.pending.json'),
      result = path.join(dir, name + '-result.json');
    if (fs.existsSync(pending) || fs.existsSync(result)) throw Error(name + ' 已有请求证据，不重放。');
    h.save(pending, { route, payloadHash: h.hash(payload), at: new Date().toISOString() });
    const response = await call('json', route, payload);
    h.save(result, response);
    return response;
  }
  try {
    state =
      mode === 'resume'
        ? read(stateFile)
        : {
            version: 2,
            jobHash: job.jobHash,
            identity: h.identityKeys(session),
            schema: snap.schema,
            mode: job.input.mode,
            status: 'running',
            uploads: {},
          };
    h.matchState(state, job, session);
    assert.deepEqual(snap.schema, state.schema, '当前表单定义已变化');
    const commitPending = path.join(dir, 'commit.pending.json'),
      commitResult = path.join(dir, 'commit-result.json');
    if (state.recordId && !fs.existsSync(commitPending)) throw Error('记录ID缺少原提交证据，停止恢复');
    if (fs.existsSync(commitPending) && !fs.existsSync(commitResult) && !state.recordId && !recordId)
      throw Error('主提交结果未知，请只读查明记录ID后 reconcile；不重放提交。');
    delete state.error;
    state.status = 'running';
    checkpoint();
    if (!fs.existsSync(path.join(dir, 'snapshot.json'))) h.save(path.join(dir, 'snapshot.json'), snap);
    for (const [key, item] of Object.entries(job.uploads)) {
      progress('upload:' + key);
      const out = path.join(dir, 'upload-' + key + '.json');
      let receipt = state.uploads[key] || (fs.existsSync(out) ? read(out) : null);
      if (receipt) {
        await verifyUpload(receipt, item, session, deps, h.hash);
        state.uploads[key] = receipt;
        checkpoint();
        continue;
      }
      if (fs.existsSync(out + '.pending')) throw Error('上传结果未知，先核对原收据，不重传：' + key);
      if (h.hash(fs.readFileSync(item.file)) !== item.sha256) throw Error('上传前本地文件已变化');
      receipt = await h.upload({
        session,
        file: item.file,
        typeName: item.typeName,
        out,
        submit: true,
        call: (s, m, r, p) => call(m, r, p),
      });
      if (receipt.stage !== 'complete' || receipt.sha256 !== item.sha256) throw Error('上传尚未完整核验。');
      if (!fs.existsSync(out)) h.save(out, receipt);
      state.uploads[key] = receipt;
      checkpoint();
    }
    const fresh = await h.snapshot(job, session, call);
    assert.deepEqual(fresh.schema, snap.schema, '写入前实时表单已变化');
    const payload = JSON.parse(JSON.stringify(h.payloadFor(job, session, snap, state.uploads))),
      payloadFile = path.join(dir, 'payload.json');
    if (fs.existsSync(payloadFile)) assert.deepEqual(read(payloadFile), payload, '原提交payload已变化');
    else h.save(payloadFile, payload);
    const route = job.input.mode === 'draft' ? '/mms/declaration/commitDraft' : '/mms/declaration/commit';
    if (fs.existsSync(commitPending)) {
      const e = read(commitPending);
      if (e.route !== route || e.payloadHash !== h.hash(payload)) throw Error('主提交证据不匹配');
    }
    if (fs.existsSync(commitResult)) {
      if (!fs.existsSync(commitPending)) throw Error('提交响应缺少原请求证据');
      const response = read(commitResult),
        rid = h.responseId(response, job.input.mode);
      if (state.recordId && state.recordId !== rid) throw Error('响应记录ID与状态冲突');
      state.recordId = rid;
    }
    if (recordId) {
      if (!fs.existsSync(commitPending)) throw Error('未发送的任务不能认领外部记录');
      const rid = h.id(recordId, 'recordId');
      if (state.recordId && state.recordId !== rid) throw Error('指定记录与本次记录不一致');
      await h.verifyAnswers(job, session, snap, call, payload, rid);
      state.recordId = rid;
    }
    if (!state.recordId) {
      progress('commit');
      const response = await once('commit', route, payload);
      state.recordId = h.responseId(response, job.input.mode);
      checkpoint();
    }
    progress('verify-answers');
    const result = await h.verifyAnswers(job, session, snap, call, payload, state.recordId);
    const main = h.verification(job, result, state.recordId);
    report('main-verification', main);
    if (!main.verified) throw Error('答案已保存，但提交状态未通过验证：' + main.submissionState.reason);
    checkpoint();
    if (job.input.signoff) {
      const pending = path.join(dir, 'node.pending.json'),
        response = path.join(dir, 'node-result.json');
      if (state.nodeSubmitted || fs.existsSync(pending) || fs.existsSync(response)) {
        if (!(await h.verifyNode(call, state.recordId, state.uploads[job.input.signoff.upload].url)))
          throw Error('节点结果尚未核实，不重放。');
        state.nodeSubmitted = true;
        checkpoint();
      } else {
        progress('signoff-node');
        const record = (await call('get', '/mms/declaration/recordDetail', { recordId: state.recordId })).data.record;
        h.assertRecord(record, job, session);
        const pages = (
          await call('form', '/mms/declaration/form/pageWithAnswer', {
            declareId: job.declarationId,
            formId: record.processUserBo?.formId,
            recordId: state.recordId,
            projectTypeId: snap.category.id,
          })
        ).data;
        const payload = JSON.parse(
          JSON.stringify(
            h.buildUploadNodePayload({ session, record, pages, url: state.uploads[job.input.signoff.upload].url }),
          ),
        );
        const p = path.join(dir, 'node-payload.json');
        if (fs.existsSync(p)) assert.deepEqual(read(p), payload, '原节点payload已变化');
        else h.save(p, payload);
        await once('node', '/mms/process/audit', payload);
        state.nodeSubmitted = true;
        checkpoint();
      }
    }
    state.status = 'written';
    checkpoint();
    progress('verify-final');
    const final = await h.finalVerify(state);
    report('verification', final);
    if (!final.verified) throw Error('最终提交状态或节点附件尚未通过验证');
    state.status = 'verified';
    delete state.error;
    checkpoint();
    return final;
  } catch (e) {
    if (state) {
      state.status = 'attention';
      state.error = e.message;
      checkpoint();
    }
    throw Object.assign(Error(e.message + '；保留执行目录并先只读核验，不自动重试。'), e?.code ? { code: e.code } : {});
  } finally {
    fs.unlinkSync(lock);
  }
}
module.exports = { write, summary, verifyUpload };
