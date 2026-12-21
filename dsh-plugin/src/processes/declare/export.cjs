'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  { spawnSync } = require('node:child_process'),
  { createHash } = require('node:crypto');
const S = require('../identity.cjs'),
  C = require('./core.cjs');
const hash = (x) => createHash('sha256').update(x).digest('hex');
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
async function execute(
  {
    shId,
    declarationId,
    recordId,
    templateId,
    runDir,
    specFile,
    branchId,
    adminId,
    python = 'python',
    resume = false,
    recoverLock = false,
  },
  deps = {},
) {
  for (const [k, v] of Object.entries({ shId, declarationId, recordId, templateId })) S.id(v, k);
  if (!runDir || !specFile) throw Error('export需要run-dir及spec');
  const spec = read(specFile);
  if (
    !Array.isArray(spec.expectedText) ||
    !spec.expectedText.length ||
    spec.expectedText.some((x) => typeof x !== 'string' || !x)
  )
    throw Error('spec需要非空expectedText字符串数组');
  const spawn = deps.spawn || spawnSync;
  if (
    spawn(python, ['-B', '-X', 'utf8', '-c', 'import sys; assert sys.version_info.major == 3'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10000,
    }).status !== 0
  )
    throw Error('Python预检失败，尚未生成导出文件');
  const session = deps.session;
  if (String(session.shId) !== shId) throw Error('导出协会与会话不一致');
  const dir = path.resolve(runDir),
    manifest = {
      shId,
      declarationId,
      recordId,
      templateId,
      identity: {
        shId: String(session.shId),
        branchId: String(session.branchId ?? 0),
        adminId: String(session.adminId),
      },
      specHash: hash(JSON.stringify(spec)),
    };
  if (!resume && fs.existsSync(dir) && fs.readdirSync(dir).length)
    throw Error('导出目录已有记录；使用resume只复用已保存响应');
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, 'export.lock');
  if (recoverLock && fs.existsSync(lock)) {
    if (!resume) throw Error('解除旧锁需要resume');
    const l = read(lock);
    if (l.host !== os.hostname() || !Number.isInteger(l.pid) || l.pid <= 0) throw Error('锁主机或进程标识不符');
    let alive = true;
    try {
      process.kill(l.pid, 0);
    } catch (e) {
      if (e.code === 'ESRCH') alive = false;
      else throw e;
    }
    if (alive) throw Error('原导出进程仍在运行');
    fs.unlinkSync(lock);
  }
  const fd = fs.openSync(lock, 'wx');
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, host: os.hostname() }));
  fs.closeSync(fd);
  try {
    const stateFile = path.join(dir, 'export-state.json');
    if (resume) {
      if (JSON.stringify(read(stateFile)) !== JSON.stringify(manifest)) throw Error('导出目标、身份或验收样例已变化');
    } else C.save(stateFile, manifest);
    const responseFile = path.join(dir, 'export-response.json'),
      pending = path.join(dir, 'export.pending.json');
    if (!fs.existsSync(responseFile)) {
      if (fs.existsSync(pending)) throw Error('导出请求结果未知，不重复生成；先查明原结果');
      const op = C.prepare('/declaration/getApplyDocByDeclarationRecordId', 'get', { recordId, templateId }, shId);
      await (deps.guard || C.guard)(session, op, declarationId, deps.call);
      deps.progress?.({ stage: 'export-request' });
      C.save(pending, manifest);
      await deps.run({
        session,
        endpoint: '/declaration/getApplyDocByDeclarationRecordId',
        method: 'get',
        submit: true,
        params: { recordId, templateId },
        target: declarationId,
        out: responseFile,
        ...(deps.call ? { call: deps.call } : {}),
      });
    }
    const response = read(responseFile);
    if (typeof response.data !== 'string') throw Error('没有成功导出URL；保留证据，不重放');
    const url = new URL(response.data);
    if (
      url.protocol !== 'https:' ||
      !['pcweb.shanghuiyidisk.com', 'console.shanghuiyidisk.com'].includes(url.hostname) ||
      !decodeURIComponent(url.pathname).startsWith('/shy/' + shId + '/') ||
      !/\.docx$/i.test(url.pathname)
    )
      throw Error('导出资源归属或格式不符');
    const docx = path.join(dir, 'export.docx'),
      receipt = path.join(dir, 'download.json');
    if (fs.existsSync(docx)) {
      if (
        !fs.existsSync(receipt) ||
        read(receipt).sha256 !== hash(fs.readFileSync(docx)) ||
        read(receipt).url !== url.href
      )
        throw Error('本地导出文件缺少有效下载收据或哈希已变化');
    } else {
      deps.progress?.({ stage: 'download' });
      const r = await (deps.fetcher || fetch)(url.href, {
        redirect: 'error',
        headers: { Referer: 'https://www.shanghuiyi.com/console/', 'User-Agent': session.userAgent || 'Mozilla/5.0' },
        signal: AbortSignal.timeout(60000),
      });
      if (!r.ok) throw Error('导出下载失败；可resume复用同一URL');
      const bytes = Buffer.from(await r.arrayBuffer());
      if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50) throw Error('下载内容不是DOCX ZIP');

      const part = docx + '.part';
      fs.writeFileSync(part, bytes);
      if (fs.existsSync(receipt)) {
        if (read(receipt).sha256 !== hash(bytes)) throw Error('同一URL下载内容变化');
      } else C.save(receipt, { url: url.href, sha256: hash(bytes), bytes: bytes.length });
      fs.renameSync(part, docx);
    }
    const specPath = path.join(dir, 'expected.json');
    if (!fs.existsSync(specPath)) C.save(specPath, spec);
    const output = path.join(dir, 'word-verification-' + Date.now() + '.json');
    deps.progress?.({ stage: 'verify-word-text' });
    // C1: force UTF-8 stdout and skip bytecode writes in packaged plugin directory.
    const result = spawn(
      python,
      ['-B', '-X', 'utf8', path.join(__dirname, 'docx_slots.py'), 'verify-export', docx, '--spec', specPath, '--output', output],
      { encoding: 'utf8', windowsHide: true, timeout: 60000 },
    );
    const verified = fs.existsSync(output) ? read(output) : null;
    const report = {
      recordId,
      templateId,
      serverExportVerified: true,
      downloadVerified: true,
      wordTextVerified: result.status === 0 && verified?.passed === true,
      pdfVerified: false,
      layoutVerified: false,
      docx,
      textReport: output,
      at: new Date().toISOString(),
    };
    C.save(path.join(dir, 'export-verification-' + Date.now() + '.json'), report);
    if (!report.wordTextVerified) throw Error('导出文字验收未通过，检查本地验收报告');
    return report;
  } finally {
    fs.unlinkSync(lock);
  }
}
module.exports = { execute };
