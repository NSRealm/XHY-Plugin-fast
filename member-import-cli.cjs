#!/usr/bin/env node
'use strict';
/**
 * 会员 Excel 导入（预览 / 确认 / 回查）。
 *
 *   node member-import-cli.cjs preview --file 导入.xlsx [--sh-id 995] [--branch-id 0] [--member-type 2] --out 预览.json
 *   node member-import-cli.cjs apply --preview 预览.json [--sh-id 995] [--branch-id 0] [--submit]
 *   node member-import-cli.cjs verify [--sh-id 995] [--member-type 2] [--keyword 单位名称]
 *
 * preview 上传文件到预检接口，只解析和校验，不创建会员；apply 默认只打印将要提交的参数，
 * 追加 --submit 才调用确认导入；verify 只读分页统计并抽查。上传与确认都不自动重试。
 */
const fs = require('node:fs');
const path = require('node:path');
const api = require('./shy-api.cjs');
const {safePath, buildRequest} = require('./packages/core/transport/admin-request.cjs');

const ORIGIN = 'https://www.shanghuiyi.com';
const PREVIEW_PATH = '/import_exl/import_preview';
const IMPORT_PATH = '/import_exl/import';

function parse(argv) {
  const command = argv.shift();
  const options = {};
  while (argv.length) {
    const key = argv.shift();
    if (key === '--submit') {
      if (options.submit) throw Error('--submit 只能出现一次');
      options.submit = true;
      continue;
    }
    if (!['--file', '--out', '--preview', '--sh-id', '--branch-id', '--admin-id', '--member-type', '--keyword'].includes(key)) {
      throw Error('未知参数：' + key);
    }
    if (!argv.length) throw Error('缺少参数值：' + key);
    options[key.slice(2)] = argv.shift();
  }
  return {command, options};
}

function selector(options) {
  const value = {};
  if (options['sh-id']) value.shId = String(options['sh-id']);
  if (options['branch-id']) value.branchId = String(options['branch-id']);
  if (options['admin-id']) value.adminId = String(options['admin-id']);
  return value;
}

function sessionFor(options) {
  const session = api.loadSession(selector(options));
  if (!session) throw Error('没有匹配会话，请先登录目标协会或选择身份。');
  return session;
}

function identity(session) {
  return {
    shId: String(session.shId),
    chamberName: session.chamberName,
    adminId: String(session.adminId),
    adminName: session.adminName,
    branchId: String(session.branchId ?? '0'),
    version: session.version,
    expired: !!session.expired,
    lastCheckStatus: session.lastCheckStatus,
  };
}

function ensureNewFile(file, label) {
  if (!file) throw Error('缺少 ' + label);
  const resolved = path.resolve(file);
  if (!fs.existsSync(path.dirname(resolved))) throw Error('输出目录不存在：' + path.dirname(resolved));
  if (fs.existsSync(resolved)) throw Error(label + ' 已存在，请使用新文件名：' + resolved);
  return resolved;
}

function uploadHeaders(session, params) {
  const built = buildRequest(session, 'form', PREVIEW_PATH, params);
  const headers = {...built.init.headers};
  delete headers.sign;
  delete headers.signTimeStamp;
  delete headers['Content-Type'];
  return {url: built.url, headers};
}

async function preview(session, options) {
  if (!options.file) throw Error('缺少 --file');
  const file = path.resolve(options.file);
  if (!fs.existsSync(file)) throw Error('文件不存在：' + file);
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size === 0) throw Error('不是有效文件：' + file);
  if (!/\.(xlsx|xls)$/i.test(file)) throw Error('只接受 .xlsx / .xls');
  const out = ensureNewFile(options.out, '--out');
  const memberType = String(options['member-type'] || '2');
  const branchId = String(options['branch-id'] || '0');
  if (branchId !== String(session.branchId ?? '0')) throw Error('--branch-id 与会话身份不一致');
  if (!['1', '2'].includes(memberType)) throw Error('--member-type 只能为 1 或 2');

  const bytes = fs.readFileSync(file);
  const form = new FormData();
  form.append('shId', String(session.shId));
  form.append('file', new File([bytes], path.basename(file), {type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  form.append('branchId', branchId);
  form.append('memberType', memberType);

  const {url, headers} = uploadHeaders(session, {shId: String(session.shId), branchId, memberType});
  let response;
  try {
    response = await fetch(url, {method: 'POST', headers, body: form, redirect: 'error', signal: AbortSignal.timeout(180000)});
  } catch {
    throw Error('预检请求超时或连接失败，结果未知；请重新上传预检，不要直接确认导入。');
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw Error('预检接口未返回 JSON（HTTP ' + response.status + '），未继续。');
  }
  if (Number(body.errno) !== 0) throw Error('预检失败：HTTP ' + response.status + '，errno=' + String(body.errno) + '，' + String(body.errmsg || '未知响应'));
  fs.writeFileSync(out, JSON.stringify(body, null, 2), {flag: 'wx', mode: 0o600});
  const data = body.data || {};
  const summary = {
    identity: identity(session),
    file: {name: path.basename(file), bytes: stat.size, sha256: require('node:crypto').createHash('sha256').update(bytes).digest('hex')},
    out,
    allRowCount: data.allRowCount,
    saveFilePath: data.saveFilePath,
    lists: {
      nullRows: (data.nullRowsList || []).length,
      columnName: (data.columnNameList || []).length,
      rowIsIncorrect: (data.rowIsIncorrectList || []).length,
      otherJobName: (data.otherJobNameList || []).length,
      mergedRows: (data.mergedRows || []).length,
      noJobRows: (data.noJobRows || []).length,
    },
  };
  console.log(JSON.stringify(summary, null, 2));
  if (data.allRowCount === 0) console.error('预检有效数据为 0，未进入确认步骤。');
  return body;
}

async function apply(session, options) {
  if (!options.preview) throw Error('缺少 --preview');
  const file = path.resolve(options.preview);
  if (!fs.existsSync(file)) throw Error('预览文件不存在：' + file);
  const previewBody = JSON.parse(fs.readFileSync(file, 'utf8'));
  const data = previewBody.data || {};
  if (!data.saveFilePath) throw Error('预览结果缺少 saveFilePath，不能确认导入。');
  const branchId = String(options['branch-id'] || '0');
  if (branchId !== String(session.branchId ?? '0')) throw Error('--branch-id 与会话身份不一致');
  const params = {shId: String(session.shId), filePath: data.saveFilePath, branchId};
  if (!options.submit) {
    console.log(JSON.stringify({dryRun: true, identity: identity(session), path: IMPORT_PATH, params}, null, 2));
    console.error('默认预览：未提交确认导入；核对后追加 --submit。');
    return null;
  }
  const result = await api.apiRequest(session, 'form', IMPORT_PATH, params, {timeout: 180000});
  console.log(JSON.stringify({identity: identity(session), result}, null, 2));
  console.error('确认请求已返回；请用 verify 按单位名称/总数回查，不自动重试。');
  return result;
}

async function verify(session, options) {
  const memberType = String(options['member-type'] || '2');
  const query = {page: 1, size: 1, keyword: options.keyword || '', memberType: Number(memberType), searchCondition: []};
  const result = await api.apiRequest(session, 'json', '/user/memberList', query, {timeout: 60000});
  console.log(JSON.stringify({identity: identity(session), count: result.data?.count, keyword: options.keyword || '', sample: (result.data?.list || []).map(row => ({
    memberId: row.memberId, memberName: row.memberName || row.username, jobName: row.jobName, memberNo: row.memberNo, mobile: row.mobile,
  }))}, null, 2));
}

async function main(argv) {
  const {command, options} = parse([...argv]);
  if (!['preview', 'apply', 'verify'].includes(command)) {
    throw Error('用法：node member-import-cli.cjs preview|apply|verify [参数]；preview 需要 --file 和 --out，apply 需要 --preview 且 --submit 才写入。');
  }
  const session = sessionFor(options);
  if (command === 'preview') return preview(session, options);
  if (command === 'apply') return apply(session, options);
  return verify(session, options);
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = {main, preview, apply, verify};
