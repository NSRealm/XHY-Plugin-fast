'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const journal = require('../journal-cli.cjs');

const session = {shId: '870', branchId: '0', adminId: '100', token: 't', zToken: 'z', version: '5.10.0.1110.1820'};
const CDN = 'https://console.shanghuiyidisk.com';

test('parseArgs 拒绝未知参数、重复 --submit 与错误用法', () => {
  assert.equal(journal.parseArgs(['list', '--sh-id', '870']).command, 'list');
  assert.equal(journal.parseArgs(['apply', '--run-dir', 'r', '--submit']).o.submit, true);
  assert.throws(() => journal.parseArgs(['list', '--zip', 'a.zip']), /无效参数/);
  assert.throws(() => journal.parseArgs(['apply', '--submit', '--submit']), /只能出现一次/);
  assert.throws(() => journal.parseArgs(['list', '--submit']), /仅用于 apply/);
  assert.throws(() => journal.parseArgs(['nope']), /未知命令/);
});

test('pdfNameOf 解码线上 PDF 文件名，titleOfPdf 去掉期号前缀', () => {
  const item = {resourcePath: CDN + '/shy/870/journal/resource/20260324/abc/12_2025%E5%B9%B4%E7%AC%AC12%E6%9C%9F%E6%80%BB%E7%AC%AC216%E6%9C%9F.pdf'};
  assert.equal(journal.pdfNameOf(item), '12_2025年第12期总第216期.pdf');
  assert.equal(journal.pdfNameOf({resourcePath: ''}), '');
  assert.equal(journal.titleOfPdf('7_2025年第7期总第211期.pdf'), '2025年第7期总第211期');
  assert.equal(journal.titleOfPdf('2026年第1期总第217期.pdf'), '2026年第1期总第217期');
});

test('uploadAsset 完成授权、上传、ETag 校验与登记，并记录阶段', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-test-'));
  const file = path.join(dir, '1_2025年第1期.pdf');
  const bytes = crypto.randomBytes(1024);
  fs.writeFileSync(file, bytes);
  const md5 = crypto.createHash('md5').update(bytes).digest('hex');
  const key = 'shy/870/journal/v1/abc/1_2025年第1期.pdf';
  const stages = [], regCalls = [];
  class FakeCOS {
    putObject(params, cb) {
      const chunks = [];
      params.Body.on('data', c => chunks.push(c));
      params.Body.on('end', () => {
        assert.equal(Buffer.concat(chunks).length, params.ContentLength);
        assert.equal(params.ContentType, 'application/pdf');
        cb(null, {statusCode: 200, etag: '"' + md5 + '"'});
      });
    }
  }
  const fetchStub = async (url, init = {}) => {
    if (String(url).endsWith('/resource/cos/authV2')) {
      return {ok: true, json: async () => ({errno: 0, data: {key, credentials: {tmpSecretId: 'a', tmpSecretKey: 'b', sessionToken: 'c'}}})};
    }
    if (init.method === 'HEAD') return {status: 200, headers: {get: n => n === 'content-length' ? String(bytes.length) : null}};
    throw new Error('unexpected fetch ' + url);
  };
  const request = async (s, method, p, params) => { regCalls.push({method, p, params}); return {errno: 0}; };
  const result = await journal.uploadAsset(session, file, {
    contentType: 'application/pdf',
    checkpoint: async r => stages.push(r.stage),
    request,
    deps: {fetch: fetchStub, COSClass: FakeCOS},
  });
  assert.equal(result.url, CDN + '/' + key.split('/').map(encodeURIComponent).join('/'));
  assert.equal(result.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(stages, ['authorizing', 'authorized', 'uploading', 'uploaded', 'registered', 'file-registered']);
  assert.equal(regCalls.length, 1);
  assert.equal(regCalls[0].p, '/CosInfo/insertCosInfo');
  assert.equal(regCalls[0].params.url, key);
  assert.equal(regCalls[0].params.storageSize, bytes.length);
  assert.equal(regCalls[0].params.fileName, '1_2025年第1期.pdf');
  fs.rmSync(dir, {recursive: true, force: true});
});

test('addJournal 使用 form 编码并带发布状态、阅读权限与分类', async () => {
  const calls = [];
  const request = async (s, method, p, params) => { calls.push({s, method, p, params}); return {errno: 0, data: {id: '1'}}; };
  await journal.addJournal(session, {
    title: '2025年第1期总第205期', publishTime: '2025-01-17 11:42:47',
    thumbImg: CDN + '/c.jpg', resourcePath: CDN + '/a.pdf',
    publishStatus: '1', tagId: '19053', roleCode: '3',
  }, request);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'form');
  assert.equal(calls[0].p, '/periodical/addPeriodical');
  assert.equal(calls[0].params.shId, '870');
  assert.equal(calls[0].params.publishStatus, 1);
  assert.equal(calls[0].params.roleCode, 3);
  assert.equal(calls[0].params.tagId, '19053');

  await journal.addJournal(session, {
    title: 'x', publishTime: '2025-01-01 00:00:00', thumbImg: 'a', resourcePath: 'b',
    publishStatus: 0, tagId: '', roleCode: 5,
  }, request);
  assert.equal(calls[1].params.tagId, undefined);
  assert.equal(calls[1].params.publishStatus, 0);
});
