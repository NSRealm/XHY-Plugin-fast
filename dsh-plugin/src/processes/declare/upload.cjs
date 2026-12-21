'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  { Readable } = require('node:stream'),
  { createHash } = require('node:crypto');
const { diagnostic, failure } = require('./mms/upload-diagnostics.cjs');

const { save } = require('./core.cjs');
const hash = (b, algo = 'sha256') => createHash(algo).update(b).digest('hex');
async function upload({
  session,
  file,
  typeName,
  out,
  submit = false,
  fetcher = fetch,
  COSClass,
  authorize,
  call,
  readBytes,
}) {
  if (!['doc', 'form', 'fullInput'].includes(typeName)) throw Error('typeName为doc主模板/form分页/fullInput介绍');
  const bytes = readBytes(file),
    sourceName = path.basename(file),
    name =
      typeName === 'fullInput' && /\.html?$/i.test(sourceName) ? sourceName.replace(/\.html?$/i, '.txt') : sourceName,
    preview = {
      preview: true,
      shId: String(session.shId),
      typeName,
      fileName: name,
      bytes: bytes.length,
      sha256: hash(bytes),
    };
  if (!submit) {
    if (out) save(out, preview);
    return preview;
  }
  if (!out || fs.existsSync(out) || fs.existsSync(out + '.pending')) throw Error('需要新的--out；已存在记录时先回查');
  if (session.expired) throw Error('会话已过期');
  let COS;
  try {
    COS = COSClass || require('cos-nodejs-sdk-v5');
  } catch {
    throw Error('缺少插件上传依赖');
  }
  save(out + '.pending', { ...preview, preview: false, stage: 'authorizing' });
  const progress = { ...preview, preview: false, stage: 'authorizing' };
  function checkpoint() {
    fs.writeFileSync(out, JSON.stringify(progress, null, 2));
  }
  try {
    const { data: d } = await authorize({ typeName, fileName: name }),
      c = d?.credentials;
    if (!d?.key?.startsWith('shy/' + session.shId + '/') || !c?.tmpSecretId || !c.tmpSecretKey || !c.sessionToken)
      throw failure('authorization-invalid');
    progress.key = d.key;
    progress.url = 'https://console.shanghuiyidisk.com/' + d.key.split('/').map(encodeURIComponent).join('/');
    progress.stage = 'uploading';
    checkpoint();
    const cos = new COS({
      SecretId: c.tmpSecretId,
      SecretKey: c.tmpSecretKey,
      SecurityToken: c.sessionToken,
      FileParallelLimit: 1,
      ChunkRetryTimes: 0,
      Timeout: 30000,
      AutoSwitchHost: false,
    });
    const r = await new Promise((resolve, reject) =>
      cos.putObject(
        {
          Bucket: 'shy-prod-1-1256800999',
          Region: 'ap-shanghai',
          Key: d.key,
          Body: Readable.from([bytes]),
          ContentLength: bytes.length,
          ContentType:
            typeName === 'fullInput'
              ? 'text/html; charset=utf-8'
              : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
        (err, value) => (err ? reject(Error('上传结果未知，先按报告key回查，不重复上传')) : resolve(value)),
      ),
    );
    if (r?.statusCode !== 200 || String(r.ETag || r.headers?.etag || '').replaceAll('"', '') !== hash(bytes, 'md5'))
      throw failure('integrity-mismatch');
    progress.stage = 'uploaded';
    checkpoint();
    const download = await fetcher(progress.url, {
      headers: { Referer: 'https://www.shanghuiyi.com/console/', 'User-Agent': session.userAgent || 'Mozilla/5.0' },
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    if (!download.ok || hash(Buffer.from(await download.arrayBuffer())) !== preview.sha256)
      throw failure('integrity-mismatch');
    progress.stage = 'hash-verified';
    checkpoint();
    if (typeName !== 'fullInput') {
      progress.stage = 'registering';
      checkpoint();
      await call(session, 'json', '/CosInfo/insertCosInfo', { url: d.key, storageSize: bytes.length, fileName: name });
    }
    progress.stage = 'complete';
    checkpoint();
    return progress;
  } catch (e) {
    progress.diagnostic = diagnostic(e, progress.stage);
    progress.error = '此阶段失败或结果未知；检查stage/key/url，禁止自动重放';
    checkpoint();
    // C2: surface session expiry or console version rejection instead of masking it as unknown upload failure.
    if (e?.code === 'SESSION_EXPIRED' || e?.code === 'VERSION_REQUIRED') {
      throw Object.assign(Error(e.message + ' ' + progress.error + '，报告：' + out), { code: e.code });
    }
    throw Error(progress.error + '，报告：' + out);
  }
}
module.exports = { upload };
