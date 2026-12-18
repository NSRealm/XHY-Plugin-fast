import { createRequire } from 'node:module';
import { Readable } from 'node:stream';

const require = createRequire(import.meta.url);

export async function uploadBytes({ ctx, fileName, bytes, stream, size = bytes?.length, typeName = '', bucketType = '', dispatchRaw, injectedCOS }) {
  // C6: request resource service directly with admin identity; consume STS credentials strictly in memory.
  const authRes = await dispatchRaw({
    service: 'resource',
    authKind: 'admin',
    method: 'POST',
    encoding: 'form',
    routePath: '/cos/authV2',
    params: { typeName, fileName, ...(bucketType ? { bucketType } : {}) },
    session: ctx.session,
    consoleVersion: ctx.consoleVersion,
    onExpired: ctx.onExpired,
    internalUnredacted: true,
  });
  const d = authRes.data;
  const c = d?.credentials;
  if (!c?.tmpSecretId || !c?.tmpSecretKey || !c?.sessionToken || !d?.key) {
    throw new Error('COS 临时上传授权返回不完整。');
  }
  // C4: do not upload under another association's returned directory.
  const owner = /^\/?shy\/(\d+)\//.exec(d.key)?.[1];
  if (owner && owner !== String(ctx.target.shId)) throw new Error('COS 上传目录与目标协会不一致。');
  const COS = injectedCOS || require('cos-nodejs-sdk-v5');
  const cos = new COS({ SecretId: c.tmpSecretId, SecretKey: c.tmpSecretKey, SecurityToken: c.sessionToken, FileParallelLimit: 1, ChunkRetryTimes: 0, Timeout: 30000, AutoSwitchHost: false });
  await new Promise((resolve, reject) => {
    cos.putObject({ Bucket: 'shy-prod-1-1256800999', Region: 'ap-shanghai', Key: d.key, Body: stream || Readable.from([bytes]), ContentLength: size }, (err, result) => {
      if (err || result?.statusCode !== 200) reject(new Error('COS 上传失败。'));
      else resolve();
    });
  });
  const url = 'https://file.xiehuiyi.com/' + String(d.key).split('/').map(encodeURIComponent).join('/');
  return { ok: true, url, key: d.key, size, identity: ctx.target };
}
