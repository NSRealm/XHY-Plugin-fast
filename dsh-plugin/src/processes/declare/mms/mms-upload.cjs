'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  { Readable } = require('node:stream'),
  { createHash } = require('node:crypto');
const { diagnostic, failure } = require('./upload-diagnostics.cjs');

const hash = (b, a = 'sha256') => createHash(a).update(b).digest('hex');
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
  if (!['activity', 'fullInput'].includes(typeName)) throw Error('MMS上传仅支持activity附件和fullInput文本。');
  const name = path.basename(file),
    bytes = readBytes(file);
  if ((typeName === 'activity' && !/\.pdf$/i.test(name)) || (typeName === 'fullInput' && !/\.txt$/i.test(name)))
    throw Error('当前模块仅支持PDF测试附件及txt富文本。');
  const p = {
    shId: session.shId,
    typeName,
    fileName: name,
    bytes: bytes.length,
    sha256: hash(bytes),
    stage: 'preview',
  };
  if (!submit) return p;
  if (!out || fs.existsSync(out) || fs.existsSync(out + '.pending')) throw Error('需要新报告路径；已有写入先回查。');
  if (session.expired) throw Error('MMS会话已过期。');
  let COS;
  try {
    COS = COSClass || require('cos-nodejs-sdk-v5');
  } catch {
    throw failure('local-dependency');
  }
  fs.writeFileSync(out + '.pending', JSON.stringify(p), { flag: 'wx' });
  const checkpoint = () => fs.writeFileSync(out, JSON.stringify(p, null, 2));
  try {
    p.stage = 'authorizing';
    checkpoint();
    const params = { shId: session.shId, typeName, fileName: name };
    const { data: d } = await authorize({ typeName, fileName: name }),
      c = d?.credentials;
    if (!d?.key?.startsWith('shy/' + session.shId + '/') || !c?.tmpSecretId || !c.tmpSecretKey || !c.sessionToken)
      throw failure('authorization-invalid');
    p.key = d.key;
    p.url = 'https://mms.shanghuiyidisk.com/' + d.key.split('/').map(encodeURIComponent).join('/');
    p.stage = 'uploading';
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
          ContentType: typeName === 'activity' ? 'application/pdf' : 'text/html; charset=utf-8',
        },
        (e, v) => (e ? reject(Error('COS结果未知')) : resolve(v)),
      ),
    );
    if (r?.statusCode !== 200 || String(r.ETag || r.headers?.etag || '').replaceAll('"', '') !== hash(bytes, 'md5'))
      throw failure('integrity-mismatch');
    p.stage = 'uploaded';
    checkpoint();
    const read = await fetcher(p.url, {
      headers: { Referer: 'https://mms.xiehuiyi.com/', 'User-Agent': session.userAgent || 'Mozilla/5.0' },
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    if (!read.ok || hash(Buffer.from(await read.arrayBuffer())) !== p.sha256) throw failure('integrity-mismatch');
    p.stage = 'hash-verified';
    checkpoint();
    if (typeName === 'activity') {
      p.stage = 'registering';
      checkpoint();
      await call(session, 'json', '/mms/CosInfo/insertCosInfo', {
        url: d.key,
        storageSize: bytes.length,
        fileName: name,
      });
    }
    p.stage = 'complete';
    checkpoint();
    return p;
  } catch (e) {
    p.diagnostic = diagnostic(e, p.stage);
    p.error = '失败或结果未知，先回查，禁止自动重放。';
    checkpoint();
    // C2: surface session expiry or version rejection instead of masking it as unknown upload failure.
    if (e?.code === 'SESSION_EXPIRED' || e?.code === 'VERSION_REQUIRED') {
      throw Object.assign(Error(e.message + ' ' + p.error + ' 报告：' + out), { code: e.code });
    }
    throw Error(p.error + ' 报告：' + out);
  }
}
module.exports = { upload, hash };
