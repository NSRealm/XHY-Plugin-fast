'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {Readable} = require('node:stream');
const {apiRequest, buildRequest} = require('./shy-api.cjs');

function id(value, label = 'ID') {
  if (!((typeof value === 'string' && /^\d+$/.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0))) throw Error(label + ' 缺失或精度不安全');
  return BigInt(value).toString();
}
const sharedList = require('./packages/domain/person/list.cjs');
function listPersons(session, options, request = apiRequest) { return sharedList.listPersons(session, options, request); }
function allPersons(session, options, request = apiRequest) { return sharedList.allPersons(session, options, request); }
async function getPerson(session, userId, request = apiRequest) {
  userId = id(userId, 'userId');
  const {data} = await request(session, 'get', '/user/manage/getUserInfo', {userId});
  if (id(data?.id, '详情 id') !== userId || id(data?.shId, '详情 shId') !== id(session.shId)) throw Error('个人详情归属不符');
  return data;
}
function photoField(data, session, userId) {
  const found = [];
  function walk(v) {
    if (!v || typeof v !== 'object') return;
    if (v.fieldProperty === 'idPhoto') found.push(v);
    for (const child of Object.values(v)) walk(child);
  }
  walk(data);
  if (found.length !== 1) throw Error('免冠寸照字段不唯一或不存在');
  const f = found[0];
  if (id(f.shId) !== id(session.shId) || id(f.recordId) !== id(userId) || f.paramType !== 'imgUpload') throw Error('免冠寸照字段归属或类型不符');
  id(f.id, 'fieldId'); id(f.answerId, 'answerId');
  return f;
}
async function getPhotoField(session, userId, request = apiRequest) {
  const {data} = await request(session, 'get', '/user/manage/userFields', {userId: id(userId)});
  return photoField(data, session, userId);
}
function imageInfo(bytes) {
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return {ext: '.jpg', contentType: 'image/jpeg'};
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return {ext: '.png', contentType: 'image/png'};
  throw Error('仅支持实际内容为 JPEG 或 PNG 的照片');
}
function hash(bytes, algorithm = 'sha256') { return crypto.createHash(algorithm).update(bytes).digest('hex'); }
function scanPhotos(directory) {
  const phones = new Set(), records = [], issues = [];
  for (const file of fs.readdirSync(directory, {withFileTypes: true}).sort((a,b) => a.name.localeCompare(b.name))) {
    if (!file.isFile()) { issues.push({file: file.name, error: '非普通文件，未递归读取'}); continue; }
    const parsed = path.parse(file.name), phone = parsed.name;
    if (!/^1\d{10}$/.test(phone) || !/^\.(jpg|jpeg|png)$/i.test(parsed.ext)) { issues.push({file: file.name, error: '文件名应为11位手机号.jpg/jpeg/png'}); continue; }
    if (phones.has(phone)) { issues.push({file: file.name, error: '同一手机号有多张照片'}); continue; }
    phones.add(phone);
    try {
      const bytes = fs.readFileSync(path.join(directory, file.name));
      records.push({phone, file: file.name, sha256: hash(bytes), bytes: bytes.length, ...imageInfo(bytes)});
    } catch (error) { issues.push({file: file.name, error: error.message}); }
  }
  if (!records.length) issues.push({error: '没有可处理照片'});
  return {records, issues};
}
async function preparePhotos(session, directory, request = apiRequest) {
  const scan = scanPhotos(directory), plan = {directory: path.resolve(directory), records: [], issues: scan.issues};
  for (const photo of scan.records) {
    const {list} = await allPersons(session, {keyword: photo.phone}, request);
    const hits = list.filter(row => String(row.mobile) === photo.phone);
    if (hits.length !== 1) {
      plan.issues.push({file: photo.file, phone: photo.phone, error: hits.length ? '精确匹配多个个人' : (list.length ? '搜索有结果但手机号无法精确验证' : '个人列表未找到')});
      continue;
    }
    const userId = id(hits[0].userId, 'userId');
    const detail = await getPerson(session, userId, request);
    if (String(detail.mobile) !== photo.phone) throw Error('详情手机号与照片不符');
    const field = await getPhotoField(session, userId, request);
    plan.records.push({...photo, userId, fieldId: id(field.id), stage: 'planned'});
  }
  plan.ready = plan.issues.length === 0;
  return plan;
}

// Fixed resource endpoint; ordinary association credentials stay on shanghuiyi.com.
// Temporary COS credentials are only passed to the official SDK, never returned or logged.
async function uploadPhoto(session, bytes, fileName, {fetcher = fetch, COS = require('cos-nodejs-sdk-v5'), checkpoint = () => {}} = {}) {
  const type = imageInfo(bytes);
  const req = buildRequest(session, 'form', '/cos/authV2', {typeName: 'form', fileName});
  const res = await fetcher('https://www.shanghuiyi.com/resource/cos/authV2', {...req.init, signal: AbortSignal.timeout(60000)});
  const auth = await res.json();
  if (!res.ok || Number(auth.errno) !== 0) throw Error('图片上传授权失败，HTTP=' + res.status + ' errno=' + auth.errno + '；未重试，请核对会话');
  const d = auth.data, c = d?.credentials;
  if (!d?.key || typeof d.key !== 'string' || !d.key.startsWith('shy/') || !c?.tmpSecretId || !c.tmpSecretKey || !c.sessionToken) throw Error('上传授权响应不完整');
  const url = 'https://console.shanghuiyidisk.com/' + d.key.split('/').map(encodeURIComponent).join('/');
  checkpoint({stage: 'uploading', key: d.key, url});
  const cos = new COS({SecretId: c.tmpSecretId, SecretKey: c.tmpSecretKey, SecurityToken: c.sessionToken,
    FileParallelLimit: 1, ChunkRetryTimes: 0, Timeout: 60000, AutoSwitchHost: false});
  const etag = await new Promise((resolve, reject) => cos.putObject({Bucket: 'shy-prod-1-1256800999', Region: 'ap-shanghai',
    Key: d.key, Body: Readable.from([bytes]), ContentLength: bytes.length, ContentType: type.contentType}, (error, result) => {
    if (error || result?.statusCode !== 200) return reject(Error('COS 上传未确认成功；未重试'));
    const value = String(result.ETag || result.headers?.etag || '').replace(/"/g, '');
    if (value !== hash(bytes, 'md5')) return reject(Error('上传图片校验值不符'));
    resolve(value);
  }));
  return {url, key: d.key, etag};
}
async function verifyPhoto(session, record, request = apiRequest) {
  const detail = await getPerson(session, record.userId, request);
  const field = await getPhotoField(session, record.userId, request);
  if (String(detail.mobile) !== record.phone || detail.idPhoto !== record.url || id(field.id) !== record.fieldId ||
    field.answerItems?.length !== 1 || field.answerItems[0].answer !== record.url) throw Error('免冠寸照回查不一致');
}
async function executePhotos(session, plan, {request = apiRequest, upload = uploadPhoto, checkpoint = () => {}} = {}) {
  if (!plan.ready || plan.issues.length) throw Error('预检未通过，未上传');
  for (const record of plan.records) {
    if (record.stage !== 'planned') throw Error('不能重放已有执行记录；请先只读核验');
    const bytes = fs.readFileSync(path.join(plan.directory, record.file));
    if (hash(bytes) !== record.sha256) throw Error('预检后照片内容发生变化');
    const detail = await getPerson(session, record.userId, request);
    if (String(detail.mobile) !== record.phone) throw Error('手机号发生变化，停止上传');
    const field = await getPhotoField(session, record.userId, request);
    if (id(field.id) !== record.fieldId) throw Error('免冠寸照字段发生变化');
    const set = patch => { Object.assign(record, patch); checkpoint(); };
    const fileName = record.phone + imageInfo(bytes).ext;
    set({stage: 'authorizing'});
    const uploaded = await upload(session, bytes, fileName, {checkpoint: set});
    set({...uploaded, stage: 'uploaded'});
    set({stage: 'registering'});
    await request(session, 'json', '/CosInfo/insertCosInfo', {url: uploaded.key, storageSize: bytes.length, fileName});
    set({stage: 'saving'});
    await request(session, 'json', '/form/updateSingleFieldAns', {fieldId: record.fieldId, recordId: record.userId,
      answers: [{answer: uploaded.url}], answerId: id(field.answerId)});
    set({stage: 'saved'});
    await verifyPhoto(session, record, request);
    set({stage: 'verified', verifiedAt: new Date().toISOString()});
  }
}
module.exports = {id, listPersons, allPersons, getPerson, getPhotoField, imageInfo, scanPhotos, preparePhotos, uploadPhoto, executePhotos, verifyPhoto};
