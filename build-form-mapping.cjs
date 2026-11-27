#!/usr/bin/env node
'use strict';
// 生成 fill-docx-field-ids 的 mapping：按人工核对的“文档标签 -> 表单字段”对照表，
// 把指定表单的字段 ID 写入 DOCX 对应位置，并显式授权替换已过期的旧 ID。
// 用法: node build-form-mapping.cjs <manifest.json> <mapping.json> [--only-label 推荐表上传位置说明]
const fs = require('node:fs');
const [manifestPath, outPath] = process.argv.slice(2);
if (!manifestPath || !outPath) {
  console.error('用法: node build-form-mapping.cjs <manifest.json> <mapping.json>');
  process.exit(1);
}
const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const byName = new Map();
for (const f of m.fields) {
  byName.set(f.fieldName, f);
  if (f.normalizedFieldName) byName.set(f.normalizedFieldName, f);
}

// 文档标签 -> 表单字段名（两个推荐表模板结构相同，仅字段 ID 不同）
const PAIRS = [
  ['姓名', '姓名'], ['性别', '性别'], ['出生年月', '出生年月'], ['民族', '民族'],
  ['籍贯', '籍贯'], ['党派', '政治面貌'], ['现任职务', '现任职务'], ['技术职称', '技术职称'],
  ['单位名称', '单位名称'], ['所在科室', '所在科室'], ['单位地址', '单位地址'], ['邮政编码', '邮编'],
  ['单位电话', '单位电话'], ['手机电话', '手机号码'], ['传真号', '传真'], ['E-mail', 'Email'],
  ['曾在协会任职情况', '曾在协会任职情况 （何年、何届、任何职）'],
  ['主要学历、经历', '主要学历、经历'], ['主要事迹、论文、技术等', '主要事迹、论文、技术等'],
];

// 表格位置（t0 = 第一个表格）
const CANDIDATE = {
  '姓名': 'cand-t0-r1-c0-p0', '性别': 'cand-t0-r1-c1-p0', '出生年月': 'cand-t0-r1-c2-p0',
  '民族': 'cand-t0-r1-c3-p0', '籍贯': 'cand-t0-r1-c4-p0', '党派': 'cand-t0-r1-c5-p0',
  '现任职务': 'cand-t0-r1-c6-p0', '技术职称': 'cand-t0-r1-c7-p0',
  '单位名称': 'cand-t0-r2-c1-p0', '所在科室': 'cand-t0-r2-c3-p0',
  '单位地址': 'cand-t0-r3-c1-p0', '邮政编码': 'cand-t0-r3-c3-p0',
  '单位电话': 'cand-t0-r4-c1-p0', '手机电话': 'cand-t0-r4-c3-p0',
  '传真号': 'cand-t0-r5-c1-p0', 'E-mail': 'cand-t0-r5-c3-p0',
  '曾在协会任职情况': 'cand-t0-r6-c1-p0', '主要学历、经历': 'cand-t0-r7-c1-p0',
  '主要事迹、论文、技术等': 'cand-t0-r8-c1-p0',
};

const EVIDENCE = {
  '姓名': '表格首行首个标签“姓名”，其下一行同列单元格是唯一姓名值位',
  '性别': '首行“性别”标签下方同列值单元格',
  '出生年月': '首行“出生年月”标签下方同列值单元格',
  '民族': '首行“民族”标签下方同列值单元格',
  '籍贯': '首行“籍贯”标签下方同列值单元格',
  '党派': '“党派”与表单字段“政治面貌”为同一语义，值单元格唯一',
  '现任职务': '首行“现任职务”标签下方同列值单元格',
  '技术职称': '首行“技术职称”标签下方同列值单元格',
  '单位名称': '“单位名称”标签右侧相邻值单元格',
  '所在科室': '“所在科室”标签右侧相邻值单元格',
  '单位地址': '“单位地址”标签右侧相邻值单元格',
  '邮政编码': '“邮政编码”与表单字段“邮编”同一语义，值单元格唯一',
  '单位电话': '“单位电话”标签右侧相邻值单元格',
  '手机电话': '“手机电话”与表单字段“手机号码”同一语义，值单元格唯一',
  '传真号': '“传真号”与表单字段“传真”同一语义，值单元格唯一',
  'E-mail': '“E-mail”与表单字段“Email”同一语义，值单元格唯一',
  '曾在协会任职情况': '“曾在协会任职情况（何年、何届、任何职）”标签右侧值单元格，语义一致',
  '主要学历、经历': '竖排标签“主要学历、经历”右侧值单元格',
  '主要事迹、论文、技术等': '竖排标签“主要事迹、论文、技术等”右侧值单元格',
};

const candIndex = new Map(m.candidates.map(c => [c.candidateId, c]));
const decisions = [];
const usedFields = new Set();
const usedCands = new Set();

for (const [docLabel, fieldName] of PAIRS) {
  const f = byName.get(fieldName);
  if (!f) throw new Error('manifest 中找不到字段：' + fieldName);
  const cid = CANDIDATE[docLabel];
  const cand = candIndex.get(cid);
  if (!cand) throw new Error('manifest 中找不到候选：' + cid);
  if (usedFields.has(f.id)) throw new Error('字段被重复决策：' + f.id);
  if (usedCands.has(cid)) throw new Error('候选被重复占用：' + cid);
  usedFields.add(f.id);
  usedCands.add(cid);
  const d = {
    id: f.id,
    fieldName: f.fieldName,
    paramType: f.paramType,
    decision: 'matched',
    confidence: 'high',
    candidateIds: [cid],
    documentLabel: docLabel,
    evidence: EVIDENCE[docLabel],
    reason: '该标签的值单元格唯一，类型兼容，且旧 ID 已确认过期，需要替换为本表单字段 ID',
  };
  if (cand.currentState === 'has_placeholder') d.replaceExistingPlaceholderCandidateIds = [cid];
  decisions.push(d);
}

for (const f of m.fields) {
  if (usedFields.has(f.id)) continue;
  decisions.push({
    id: f.id,
    fieldName: f.fieldName,
    paramType: f.paramType,
    decision: 'unmatched',
    confidence: 'low',
    candidateId: null,
    evidence: '仅有的空缺候选是“单位意见（盖章）”和“省协会意见”两个盖章意见单元格',
    reason: 'paramType=fileUpload 属上传类字段，文档中没有对应的上传/附件位置，按协议不得映射到盖章意见区',
  });
}

if (decisions.length !== m.fields.length) throw new Error('决策数量与字段数量不一致');

fs.writeFileSync(outPath, JSON.stringify({
  protocolVersion: '1.0',
  sourceDocxSha256: m.source.sha256,
  decisions,
}, null, 2));
console.log('决策数=' + decisions.length +
  ' 替换过期ID=' + decisions.filter(d => d.replaceExistingPlaceholderCandidateIds).length +
  ' 未匹配=' + decisions.filter(d => d.decision === 'unmatched').length);
