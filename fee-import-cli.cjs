#!/usr/bin/env node
'use strict';
/**
 * 会员缴费记录导入（一次性写入）与回查。
 *
 *   node fee-import-cli.cjs import --file 缴费导入.xlsx [--sh-id 995] [--branch-id 0] --out 结果.json
 *   node fee-import-cli.cjs import --file 缴费导入.xlsx [--sh-id 995] --submit --out 结果.json
 *   node fee-import-cli.cjs verify [--sh-id 995] [--member-id 会员ID]
 *
 * 该接口（POST /memberShip/importRecordList）是“选择文件即导入”，没有单独的确认步骤；
 * 因此默认只打印将上传文件的摘要，追加 --submit 才真正上传。上传结果未知时不自动重试。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const api = require('./shy-api.cjs');
const {buildRequest} = require('./packages/core/transport/admin-request.cjs');

const IMPORT_PATH = '/memberShip/importRecordList';
const LIST_PATH = '/memberShip/list';
const MEMBER_RECORDS_PATH = '/memberShip/getRecordByMemberId';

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
    if (!['--file', '--out', '--sh-id', '--branch-id', '--admin-id', '--member-id'].includes(key)) throw Error('未知参数：' + key);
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
  if (session.expired) throw Error('会话已过期，请先重新登录或核验。');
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
  const built = buildRequest(session, 'form', IMPORT_PATH, params);
  const headers = {...built.init.headers};
  delete headers.sign;
  delete headers.signTimeStamp;
  delete headers['Content-Type'];
  return {url: built.url, headers};
}

async function importFile(session, options) {
  if (!options.file) throw Error('缺少 --file');
  const file = path.resolve(options.file);
  if (!fs.existsSync(file)) throw Error('文件不存在：' + file);
  if (!/\.(xlsx|xls)$/i.test(file)) throw Error('只接受 .xlsx / .xls');
  const bytes = fs.readFileSync(file);
  const branchId = String(options['branch-id'] || '0');
  if (branchId !== String(session.branchId ?? '0')) throw Error('--branch-id 与会话身份不一致');
  const summary = {
    identity: identity(session),
    file: {
      name: path.basename(file),
      bytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    },
    endpoint: IMPORT_PATH,
    note: '该接口上传即导入，没有单独的确认步骤',
  };
  if (!options.submit) {
    console.log(JSON.stringify({dryRun: true, ...summary}, null, 2));
    console.error('默认只显示摘要，未上传；核对文件后追加 --submit 才会导入。');
    return null;
  }
  const out = ensureNewFile(options.out, '--out');
  const form = new FormData();
  form.append('shId', String(session.shId));
  form.append('file', new File([bytes], path.basename(file), {type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  form.append('branchId', branchId);
  const {url, headers} = uploadHeaders(session, {shId: String(session.shId), branchId});
  let response;
  try {
    response = await fetch(url, {method: 'POST', headers, body: form, redirect: 'error', signal: AbortSignal.timeout(300000)});
  } catch {
    throw Error('导入请求超时或连接失败，结果未知；请先用 verify 回查，不要直接重试。');
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw Error('导入接口未返回 JSON（HTTP ' + response.status + '），结果未知；请先回查。');
  }
  fs.writeFileSync(out, JSON.stringify(body, null, 2), {flag: 'wx', mode: 0o600});
  const data = body.data || {};
  console.log(JSON.stringify({
    dryRun: false,
    ...summary,
    httpStatus: response.status,
    errno: body.errno,
    errmsg: body.errmsg,
    out,
    totalError: data.totalError,
    successCount: data.successCount ?? data.successNum,
    errorCount: Array.isArray(data.errorList) ? data.errorList.length : undefined,
    errorSample: Array.isArray(data.errorList) ? data.errorList.slice(0, 5) : undefined,
  }, null, 2));
  console.error('导入请求已返回；请用 verify 按总数/会员明细回查，不自动重试。');
  return body;
}

async function verify(session, options) {
  if (options['member-id']) {
    const result = await api.apiRequest(session, 'get', MEMBER_RECORDS_PATH, {memberId: String(options['member-id'])}, {timeout: 60000});
    console.log(JSON.stringify({identity: identity(session), memberId: String(options['member-id']), data: result.data}, null, 2));
    return;
  }
  const result = await api.apiRequest(session, 'get', LIST_PATH, {page: 1, limit: 1, branchId: ''}, {timeout: 60000});
  const data = result.data || {};
  console.log(JSON.stringify({
    identity: identity(session),
    count: data.count,
    memberFeeSum: data.memberFeeSum,
    isMemFeeStatusCount: data.isMemFeeStatusCount,
    sample: (data.list || []).map(row => ({
      memberName: row.memberName || row.companyName,
      jobName: row.jobName,
      payment: row.payment ?? row.totalFee,
      payType: row.payType,
      startTime: row.startTime,
      endTime: row.endTime,
      createTime: row.createTime,
    })),
  }, null, 2));
}

async function main(argv) {
  const {command, options} = parse([...argv]);
  if (!['import', 'verify'].includes(command)) throw Error('用法：node fee-import-cli.cjs import --file 缴费.xlsx [--submit] 或 verify');
  const session = sessionFor(options);
  if (command === 'import') return importFile(session, options);
  return verify(session, options);
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = error.exitCode || 1; });
module.exports = {main, importFile, verify};
