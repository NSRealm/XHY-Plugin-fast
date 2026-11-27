#!/usr/bin/env node
'use strict';
/**
 * 电子会刊（信息发布 > 电子会刊）批量上传工具。
 * 默认只读/预览；--submit 才做 COS 上传、文件登记与新增会刊。未知结果不重放。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const api = require('./shy-api.cjs');

const ORIGIN = 'https://www.shanghuiyi.com';
const RESOURCE_URL = ORIGIN + '/resource';
const BUCKET = 'shy-prod-1-1256800999';
const REGION = 'ap-shanghai';
const CDN = 'https://console.shanghuiyidisk.com';
const PDF_TYPE = 'application/pdf';
const COVER_TYPE = 'image/jpeg';
const HELP = `电子会刊批量上传（中国协会易后台：信息发布 > 电子会刊）
  node journal-cli.cjs list --sh-id 870 [--out 报告.json]
  node journal-cli.cjs prepare --zip 会刊.zip --sh-id 870 --run-dir 新目录
         [--tag-id 19053] [--role-code 3] [--publish-status 1]
         [--publish-time mtime|now] [--python python]
  node journal-cli.cjs apply --run-dir 目录 [--submit]
  node journal-cli.cjs verify --run-dir 目录 [--out 报告.json]

约定：
  * list/verify 只读；prepare 只解压、渲染封面并读取线上列表（不写入）。
  * apply 默认预览，打印将新增/将跳过的条目；--submit 才上传并新增。
  * 按 PDF 文件名去重：线上已有同名资源文件时跳过，不重复上传。
  * 发布时间默认取压缩包/文件修改时间（mtime），保持按期号的时间顺序。
  * 每个条目写入收据；已有收据但不是 added/verified 时停止，不自动重放。`;

function md5(buf) { return crypto.createHash('md5').update(buf).digest('hex'); }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function pad(n) { return String(n).padStart(2, '0'); }
function fmtLocal(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
function writeJson(file, value) { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, JSON.stringify(value, null, 2)); }

function parseArgs(argv) {
  const command = argv.shift() || 'help';
  if (command === 'help' || command === '--help') return {command: 'help', o: {}};
  if (!['list', 'prepare', 'apply', 'verify'].includes(command)) throw Error('未知命令：' + command);
  const o = {};
  const allowedByCommand = {
    list: ['--sh-id', '--admin-id', '--branch-id', '--out'],
    prepare: ['--sh-id', '--admin-id', '--branch-id', '--zip', '--dir', '--run-dir', '--tag-id', '--role-code', '--publish-status', '--publish-time', '--python'],
    apply: ['--sh-id', '--admin-id', '--branch-id', '--run-dir'],
    verify: ['--sh-id', '--admin-id', '--branch-id', '--run-dir', '--out'],
  };
  const allowed = allowedByCommand[command];
  while (argv.length) {
    const key = argv.shift();
    if (key === '--submit') { if (command !== 'apply') throw Error('--submit 仅用于 apply。'); if (o.submit) throw Error('--submit 只能出现一次。'); o.submit = true; continue; }
    if (!allowed.includes(key)) throw Error('无效参数：' + key);
    if (!argv.length) throw Error(key + ' 缺少取值。');
    if (Object.hasOwn(o, key.slice(2))) throw Error(key + ' 只能出现一次。');
    o[key.slice(2)] = argv.shift();
  }
  return {command, o};
}

function loadIdentitySession(o) {
  if (!o['sh-id']) throw Error('需要 --sh-id 指定目标协会。');
  const selector = {shId: String(o['sh-id'])};
  if (o['branch-id'] !== undefined) selector.branchId = String(o['branch-id']);
  if (o['admin-id'] !== undefined) selector.adminId = String(o['admin-id']);
  const session = api.loadSession(selector);
  if (!session) throw Error('没有匹配会话，请先登录：' + JSON.stringify(selector));
  if (String(session.shId) !== String(o['sh-id'])) throw Error('缓存会话与目标协会不匹配。');
  if (session.expired) throw Error('会话已过期，请重新登录后再试（未发送请求）。');
  return session;
}

async function readJournals(session, request = api.apiRequest) {
  const res = await request(session, 'get', '/periodical/getList', {shId: String(session.shId), page: 1, limit: 200}, {timeout: 60000});
  const data = res.data || {};
  return {list: data.list || [], count: Number(data.count || 0), hasUnKnownTag: !!data.hasUnKnownTag};
}

function pdfNameOf(item) {
  if (!item || !item.resourcePath) return '';
  try {
    const url = new URL(String(item.resourcePath));
    return decodeURIComponent(url.pathname.split('/').pop() || '');
  } catch {
    return String(item.resourcePath).split('/').pop();
  }
}

function summarize(item) {
  return {
    id: String(item.id), title: item.title, publishTime: item.publishTime, publishStatus: item.publishStatus,
    tagId: item.tagId === undefined ? null : String(item.tagId), tagName: item.tagName || '',
    roleCode: item.roleCode, permission: item.permission || '',
    resourcePath: item.resourcePath, thumbImg: item.thumbImg, pdfImg: !!item.pdfImg,
  };
}

/** 上传一个文件到 COS 并登记；返回线上地址。任何不确定阶段都抛错，不自动重试。 */
async function uploadAsset(session, file, {typeName = 'journal', contentType, checkpoint = async () => {}, request = api.apiRequest, deps = {}} = {}) {
  const bytes = fs.readFileSync(file);
  const name = path.basename(file);
  const digest = sha256(bytes), localMd5 = md5(bytes);
  const receipt = {fileName: name, bytes: bytes.length, sha256: digest, typeName};
  const stage = async s => { receipt.stage = s; await checkpoint(structuredClone(receipt)); };
  const fetcher = deps.fetch || fetch;
  const COS = deps.COSClass || require('cos-nodejs-sdk-v5');
  await stage('authorizing');
  const authReq = api.buildRequest(session, 'form', '/cos/authV2', {shId: String(session.shId), typeName, fileName: name});
  let authRes;
  try { authRes = await fetcher(RESOURCE_URL + '/cos/authV2', {...authReq.init, signal: AbortSignal.timeout(30000)}); }
  catch { throw Object.assign(Error('获取 COS 上传凭证超时，结果未知，未重试。'), {uncertain: true}); }
  const auth = await authRes.json().catch(() => ({}));
  if (!authRes.ok || Number(auth.errno) !== 0) throw Error('COS 授权失败：' + String(auth.errmsg || authRes.status));
  const data = auth.data || {}, creds = data.credentials || {};
  if (!data.key || !String(data.key).startsWith('shy/' + session.shId + '/') || !creds.tmpSecretId || !creds.tmpSecretKey || !creds.sessionToken)
    throw Error('COS 授权返回无效（key 前缀或临时凭证不完整）。');
  const key = data.key;
  const url = CDN + '/' + key.split('/').map(encodeURIComponent).join('/');
  Object.assign(receipt, {key, url});
  await stage('authorized');
  const cos = new COS({SecretId: creds.tmpSecretId, SecretKey: creds.tmpSecretKey, SecurityToken: creds.sessionToken, FileParallelLimit: 1, ChunkRetryTimes: 0, Timeout: 180000, AutoSwitchHost: false});
  await stage('uploading');
  let put;
  try {
    put = await new Promise((resolve, reject) => cos.putObject({
      Bucket: BUCKET, Region: REGION, Key: key, Body: require('node:stream').Readable.from([bytes]),
      ContentLength: bytes.length, ContentType: contentType,
    }, (err, value) => err ? reject(Error('COS 上传失败：' + err.message)) : resolve(value)));
  } catch (error) { throw Object.assign(error, {uncertain: true}); }
  if (put?.statusCode !== 200) throw Object.assign(Error('COS 上传返回异常（HTTP ' + (put?.statusCode || '未知') + '），结果未知。'), {uncertain: true});
  const etag = String(put.etag || put.ETag || '').replace(/"/g, '').toLowerCase();
  receipt.etag = etag;
  if (etag && etag !== localMd5) throw Object.assign(Error('COS 返回 ETag 与本地 MD5 不一致，结果未知。'), {uncertain: true});
  await stage('uploaded');
  let headStatus = null, headLength = null;
  try {
    const head = await fetcher(url, {method: 'HEAD', headers: {Referer: ORIGIN + '/console/', 'User-Agent': session.userAgent || 'Mozilla/5.0'}, redirect: 'error', signal: AbortSignal.timeout(30000)});
    headStatus = head.status;
    headLength = head.headers.get('content-length');
  } catch { /* HEAD 失败不阻断：以 ETag 与后续线上地址为准 */ }
  receipt.head = {status: headStatus, contentLength: headLength ? Number(headLength) : null};
  if (headStatus && headStatus !== 200) throw Object.assign(Error('上传后线上地址不可访问（HTTP ' + headStatus + '）。'), {uncertain: true});
  await stage('registered');
  const reg = await request(session, 'json', '/CosInfo/insertCosInfo', {shId: String(session.shId), url: key, storageSize: bytes.length, fileName: name}, {timeout: 60000});
  receipt.registered = true;
  await stage('file-registered');
  return {url, key, bytes: bytes.length, sha256: digest, etag, receipt};
}

async function addJournal(session, {title, publishTime, thumbImg, resourcePath, publishStatus, tagId, roleCode}, request = api.apiRequest) {
  const params = {shId: String(session.shId), title, publishTime, thumbImg, resourcePath, publishStatus: Number(publishStatus), roleCode: Number(roleCode)};
  if (tagId !== undefined && tagId !== null && String(tagId) !== '') params.tagId = String(tagId);
  return request(session, 'form', '/periodical/addPeriodical', params, {timeout: 120000});
}

function titleOfPdf(file) {
  return path.basename(file, path.extname(file)).replace(/^\d+[_-]/, '').trim();
}

function extractZip(zipFile, outDir) {
  const candidates = [path.join(process.env['ProgramFiles'] || 'C:\\Program Files', '7-Zip', '7z.exe'), '7z'];
  const exe = candidates.find(c => c === '7z' || fs.existsSync(c));
  if (!exe) throw Error('未找到 7-Zip；请先解压后改用 --dir。');
  fs.mkdirSync(outDir, {recursive: true});
  const r = spawnSync(exe, ['x', zipFile, '-o' + outDir, '-sccUTF-8', '-y'], {encoding: 'utf8', windowsHide: true});
  if (r.error) throw Error('解压失败：' + r.error.message);
  if (r.status !== 0) throw Error('解压失败：' + String(r.stderr || r.stdout).slice(0, 400));
}

function renderCover(pdf, out, python, scale = 3) {
  const script = path.join(__dirname, 'scripts', 'journal_cover.py');
  const r = spawnSync(python, [script, pdf, out, String(scale)], {encoding: 'utf8', windowsHide: true});
  if (r.error) throw Error('无法运行 Python：' + r.error.message + '（用 --python 指定解释器）');
  if (r.status !== 0) throw Error('封面渲染失败：' + String(r.stderr || r.stdout).slice(0, 400));
  let info = {};
  try { info = JSON.parse(String(r.stdout).trim().split(/\r?\n/).pop()); } catch { info = {}; }
  if (!info.ok) throw Error('封面渲染失败：' + String(info.error || '未知'));
  return info;
}

async function prepare(o) {
  const session = loadIdentitySession(o);
  const runDir = o['run-dir'];
  if (!runDir) throw Error('prepare 需要 --run-dir 指定新的运行目录。');
  if (fs.existsSync(runDir)) throw Error('运行目录已存在，请使用新目录：' + runDir);
  if (!o.zip && !o['dir']) throw Error('prepare 需要 --zip 或 --dir 指定 PDF 来源。');
  if (o.zip && o['dir']) throw Error('--zip 与 --dir 只能二选一。');
  const tagId = o['tag-id'] === undefined ? '19053' : o['tag-id'];
  const roleCode = o['role-code'] === undefined ? '3' : o['role-code'];
  const publishStatus = o['publish-status'] === undefined ? '1' : o['publish-status'];
  const publishTimeMode = o['publish-time'] || 'mtime';
  if (!['mtime', 'now'].includes(publishTimeMode)) throw Error('--publish-time 只支持 mtime 或 now。');
  if (!['0', '1'].includes(String(publishStatus))) throw Error('--publish-status 只支持 0（保存/下线）或 1（发布/上线）。');
  const python = o.python || process.env.JOURNAL_PYTHON || 'python';

  fs.mkdirSync(runDir, {recursive: true});
  const filesDir = path.join(runDir, 'files'), coversDir = path.join(runDir, 'covers');
  let sourceFiles;
  if (o.zip) {
    const zipFile = path.resolve(o.zip);
    if (!fs.existsSync(zipFile)) throw Error('压缩包不存在：' + zipFile);
    console.error('解压 ' + path.basename(zipFile) + ' ...');
    extractZip(zipFile, filesDir);
    sourceFiles = fs.readdirSync(filesDir).filter(n => /\.pdf$/i.test(n)).map(n => path.join(filesDir, n));
  } else {
    const dir = path.resolve(o['dir']);
    if (!fs.existsSync(dir)) throw Error('目录不存在：' + dir);
    sourceFiles = fs.readdirSync(dir).filter(n => /\.pdf$/i.test(n)).map(n => path.join(dir, n));
  }
  sourceFiles.sort((a, b) => {
    const na = parseInt(path.basename(a), 10) || 0, nb = parseInt(path.basename(b), 10) || 0;
    return na - nb || a.localeCompare(b, 'zh');
  });
  if (!sourceFiles.length) throw Error('没有找到 PDF 文件。');
  fs.mkdirSync(coversDir, {recursive: true});

  const current = await readJournals(session);
  const existingByFile = new Map();
  for (const item of current.list) {
    const name = pdfNameOf(item);
    if (name) existingByFile.set(name, item);
  }

  const entries = [];
  for (let i = 0; i < sourceFiles.length; i++) {
    const file = sourceFiles[i], base = path.basename(file), name = pdfNameOf({resourcePath: base});
    const stat = fs.statSync(file);
    const title = titleOfPdf(file);
    if (!title) throw Error('无法从文件名得到标题：' + base);
    const coverPath = path.join(coversDir, base.replace(/\.pdf$/i, '') + '.jpg');
    console.error(`[${i + 1}/${sourceFiles.length}] 渲染封面 ${base}`);
    const info = renderCover(file, coverPath, python);
    const existing = existingByFile.get(base) || null;
    entries.push({
      seq: i + 1, title, sourceFile: path.resolve(file), fileName: base, bytes: stat.size, sha256: sha256(fs.readFileSync(file)),
      publishTime: publishTimeMode === 'now' ? fmtLocal(new Date()) : fmtLocal(stat.mtime),
      cover: {file: path.resolve(coverPath), bytes: fs.statSync(coverPath).size, sha256: sha256(fs.readFileSync(coverPath)), width: info.width, height: info.height, pages: info.pages},
      existing: existing ? summarize(existing) : null,
      action: existing ? 'skip' : 'create',
    });
  }

  const plan = {
    format: 'journal-upload-plan/v1', createdAt: new Date().toISOString(),
    identity: {shId: String(session.shId), chamberName: session.chamberName, adminId: session.adminId, branchId: session.branchId},
    defaults: {tagId: tagId === '' ? null : String(tagId), roleCode: String(roleCode), publishStatus: String(publishStatus), publishTimeMode},
    existingCount: current.count,
    entries,
  };
  writeJson(path.join(runDir, 'plan.json'), plan);
  return {
    runDir: path.resolve(runDir), identity: plan.identity, defaults: plan.defaults, existingCount: current.count,
    total: entries.length, create: entries.filter(e => e.action === 'create').length, skip: entries.filter(e => e.action === 'skip').length,
    entries: entries.map(e => ({seq: e.seq, title: e.title, fileName: e.fileName, bytes: e.bytes, publishTime: e.publishTime, action: e.action, existingTitle: e.existing?.title || null, cover: {width: e.cover.width, height: e.cover.height, bytes: e.cover.bytes}})),
  };
}

function loadPlan(runDir) {
  const file = path.join(runDir, 'plan.json');
  if (!fs.existsSync(file)) throw Error('运行目录缺少 plan.json：' + runDir);
  const plan = readJson(file);
  if (plan.format !== 'journal-upload-plan/v1') throw Error('计划格式不受支持。');
  return plan;
}

function receiptFile(runDir, seq) { return path.join(runDir, 'receipts', String(seq).padStart(3, '0') + '.json'); }

async function apply(o) {
  const runDir = o['run-dir'];
  if (!runDir) throw Error('apply 需要 --run-dir。');
  const plan = loadPlan(runDir);
  const session = loadIdentitySession({...o, 'sh-id': plan.identity.shId, 'branch-id': plan.identity.branchId, 'admin-id': plan.identity.adminId});
  if (String(session.adminId) !== String(plan.identity.adminId) || String(session.branchId ?? 0) !== String(plan.identity.branchId ?? 0))
    throw Error('当前会话与计划身份不一致，未执行。');

  const current = await readJournals(session);
  const existingByFile = new Map();
  for (const item of current.list) { const n = pdfNameOf(item); if (n) existingByFile.set(n, item); }

  const todo = [];
  const skipped = [];
  for (const entry of plan.entries) {
    const existing = existingByFile.get(entry.fileName) || null;
    if (existing) { skipped.push({seq: entry.seq, title: entry.title, reason: '线上已存在同名资源文件', existing: summarize(existing)}); continue; }
    const receipt = receiptFile(runDir, entry.seq);
    if (fs.existsSync(receipt)) {
      const rec = readJson(receipt);
      if (rec.stage === 'added' || rec.stage === 'verified') {
        if (rec.verified) { skipped.push({seq: entry.seq, title: entry.title, reason: '收据显示已新增并核验', existing: rec.journal || null}); continue; }
      }
      throw Object.assign(Error(`第 ${entry.seq} 条存在未完成收据（stage=${rec.stage}），请先按收据核对线上数据，不自动重放。`), {exitCode: 4});
    }
    todo.push(entry);
  }

  const preview = {
    runDir: path.resolve(runDir), identity: plan.identity, defaults: plan.defaults,
    todo: todo.map(e => ({seq: e.seq, title: e.title, publishTime: e.publishTime, bytes: e.bytes, coverBytes: e.cover.bytes, tagId: plan.defaults.tagId, roleCode: plan.defaults.roleCode, publishStatus: plan.defaults.publishStatus})),
    skipped: skipped.map(s => ({seq: s.seq, title: s.title, reason: s.reason, existingId: s.existing?.id || null})),
    submit: !!o.submit,
  };
  if (!o.submit) {
    if (!todo.length) preview.note = '没有待新增条目（线上均已存在）。';
    return preview;
  }

  const results = [];
  for (const [index, entry] of todo.entries()) {
    console.error(`[${index + 1}/${todo.length}] ${entry.title}（PDF ${(entry.bytes / 1048576).toFixed(1)}MB，封面 ${(entry.cover.bytes / 1048576).toFixed(1)}MB）`);
    const receipt = receiptFile(runDir, entry.seq);
    const record = {seq: entry.seq, title: entry.title, fileName: entry.fileName, sha256: entry.sha256, startedAt: new Date().toISOString(), stage: 'starting'};
    const save = () => writeJson(receipt, record);
    save();
    try {
      const pdf = await uploadAsset(session, entry.sourceFile, {contentType: PDF_TYPE, checkpoint: async r => { record.pdf = r; save(); }});
      record.pdf = pdf.receipt;
      const cover = await uploadAsset(session, entry.cover.file, {contentType: COVER_TYPE, checkpoint: async r => { record.cover = r; save(); }});
      record.cover = cover.receipt;
      record.stage = 'adding'; save();
      const res = await addJournal(session, {
        title: entry.title, publishTime: entry.publishTime, thumbImg: cover.url, resourcePath: pdf.url,
        publishStatus: plan.defaults.publishStatus, tagId: plan.defaults.tagId, roleCode: plan.defaults.roleCode,
      });
      record.response = res;
      record.stage = 'added'; record.addedAt = new Date().toISOString(); save();
      const after = await readJournals(session);
      const match = after.list.find(it => pdfNameOf(it) === entry.fileName || (it.title === entry.title && it.resourcePath === pdf.url));
      if (match) {
        record.verified = true; record.stage = 'verified';
        record.journal = summarize(match);
        save();
        results.push({seq: entry.seq, title: entry.title, status: 'created-and-verified', journal: record.journal});
        console.error(`  -> 已新增并回查：id=${record.journal.id}，状态=${record.journal.publishStatus === 1 ? '上线' : '下线'}`);
      } else {
        record.verified = false; save();
        results.push({seq: entry.seq, title: entry.title, status: 'created-but-not-found-in-list'});
      }
    } catch (error) {
      record.stage = error.uncertain ? 'uncertain' : 'failed';
      record.error = String(error.message || error).slice(0, 500);
      save();
      const failure = {seq: entry.seq, title: entry.title, status: error.uncertain ? 'uncertain' : 'failed', error: record.error, completed: results.length, total: todo.length};
      throw Object.assign(Error('第 ' + entry.seq + ' 条中止：' + record.error + '\n已完成 ' + results.length + '/' + todo.length + ' 条；收据：' + receipt), {exitCode: error.uncertain ? 4 : 1, partial: {...preview, results, failure}});
    }
  }
  const final = await readJournals(session);
  return {...preview, results, finalCount: final.count};
}

async function verify(o) {
  const runDir = o['run-dir'];
  if (!runDir) throw Error('verify 需要 --run-dir。');
  const plan = loadPlan(runDir);
  const session = loadIdentitySession({...o, 'sh-id': plan.identity.shId, 'branch-id': plan.identity.branchId, 'admin-id': plan.identity.adminId});
  const current = await readJournals(session);
  const byFile = new Map();
  for (const item of current.list) { const n = pdfNameOf(item); if (n) byFile.set(n, item); }
  const checks = plan.entries.map(entry => {
    const hit = byFile.get(entry.fileName) || null;
    const receiptPath = receiptFile(runDir, entry.seq);
    const receipt = fs.existsSync(receiptPath) ? readJson(receiptPath) : null;
    return {
      seq: entry.seq, title: entry.title, fileName: entry.fileName,
      expectedAction: entry.action,
      present: !!hit,
      journal: hit ? summarize(hit) : null,
      matchesPlan: !(hit && entry.action === 'create') ? null : (!!hit && String(hit.publishStatus) === String(plan.defaults.publishStatus) && (plan.defaults.tagId ? String(hit.tagId) === String(plan.defaults.tagId) : true) && String(hit.roleCode) === String(plan.defaults.roleCode)),
      receiptStage: receipt?.stage || null,
    };
  });
  const missing = checks.filter(c => !c.present);
  const mismatched = checks.filter(c => c.present && c.matchesPlan === false);
  const result = {runDir: path.resolve(runDir), identity: plan.identity, defaults: plan.defaults, currentCount: current.count, checks, missing: missing.map(c => ({seq: c.seq, title: c.title})), mismatched: mismatched.map(c => ({seq: c.seq, title: c.title, journal: c.journal})), ok: !missing.length && !mismatched.length};
  if (o.out) { if (fs.existsSync(o.out)) throw Error('输出文件已存在：' + o.out); writeJson(path.resolve(o.out), result); }
  return result;
}

async function main(argv) {
  const {command, o} = parseArgs([...argv]);
  if (command === 'help') { console.log(HELP); return; }
  if (command === 'list') {
    const session = loadIdentitySession(o);
    const current = await readJournals(session);
    const result = {identity: api.identity(session), count: current.count, hasUnKnownTag: current.hasUnKnownTag, list: current.list.map(summarize)};
    if (o.out) { if (fs.existsSync(o.out)) throw Error('输出文件已存在：' + o.out); writeJson(path.resolve(o.out), result); console.log(JSON.stringify({count: result.count, out: path.resolve(o.out)}, null, 2)); }
    else console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (command === 'prepare') { console.log(JSON.stringify(await prepare(o), null, 2)); console.error('已生成计划；未上传、未新增。下一步：apply 预览，确认后 --submit。'); return; }
  if (command === 'apply') {
    try {
      const result = await apply(o);
      console.log(JSON.stringify(result, null, 2));
      if (!o.submit) console.error('预览完成：未上传、未新增。确认目标与参数后执行 --submit。');
      else console.error('已完成新增；请用 verify 或 journal list 回查。');
    } catch (error) {
      if (error.partial) console.log(JSON.stringify(error.partial, null, 2));
      throw error;
    }
    return;
  }
  if (command === 'verify') {
    const result = await verify(o);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exitCode = e.exitCode || 1; });
module.exports = {readJournals, uploadAsset, addJournal, pdfNameOf, titleOfPdf, summarize, prepare, apply, verify, parseArgs};
