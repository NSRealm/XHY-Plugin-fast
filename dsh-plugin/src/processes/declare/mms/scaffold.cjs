'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { fieldsOf } = require('./mms-answers.cjs');

function generate({ job, session, snap, out }) {
  if (!out) throw Error('scaffold需要新--out文件');
  out = path.resolve(out);
  if (fs.existsSync(out) || fs.existsSync(out + '.assets') || fs.existsSync(out + '.coverage.json'))
    throw Error('scaffold输出已存在');
  const uploads = {},
    assets = [],
    coverage = [],
    warnings = [
      '仅虚构样例；提交前核对姓名一览与个人详情、单位唯一性及业务关联。',
      '必填、长度、正则和数量为前端提示，不代表服务端禁止。',
    ];
  const visible = (fields) => {
    const live = fields.filter((f) => !f.deleted && Number(f.onShow) !== 0);
    if (new Set(live.map((f) => f.fieldName)).size !== live.length) throw Error('同名字段无法生成名称映射，需按ID适配');
    return live;
  };
  function value(f, index) {
    const type = f.paramType,
      label = f.fieldName;
    let v,
      covered = true;
    if (type === 'selectMore' || type === 'select' || type === 'radio') {
      const opts = (f.option || []).map((o) => o.t).filter((x) => typeof x === 'string');
      v = type === 'selectMore' ? opts.slice(0, 2) : opts[0] || '';
      covered = opts.length > 0;
    } else if (type === 'date') v = '2026-01-01';
    else if (type === 'input' || type === 'textarea') v = '虚构测试' + index + '（' + label + '）';
    else if (type === 'fullInput') {
      const key = 'rich-' + assets.length,
        file = key + '.txt';
      assets.push({
        file,
        text: '<p>仅用于内部测试的虚构资料：' + label.replace(/[<>&]/g, '') + '，第' + index + '组。</p>',
      });
      uploads[key] = { file: path.basename(out) + '.assets/' + file, typeName: 'fullInput' };
      v = { $upload: key };
    } else if (['fileUpload', 'multiFileUpload', 'imgUpload'].includes(type)) {
      v = [];
      covered = false;
    } else if (type === 'subForm') {
      const count = Math.max(1, Math.min(2, Number(f.formParamLimit?.submitLimit) || 2));
      v = Array.from({ length: count }, (_, i) =>
        Object.fromEntries(visible(snap.subforms[f.id] || []).map((c) => [c.fieldName, value(c, i + 1)])),
      );
    } else {
      v = '';
      covered = false;
    }
    coverage.push({
      fieldId: String(f.id),
      name: label,
      type,
      covered,
      limits: f.formParamLimit || null,
      required: !!f.required,
    });
    return v;
  }
  const rowsByPage = Object.fromEntries(
    snap.pages.map((p) => [
      p.id,
      Array.from({ length: p.multiAble ? Math.max(1, Math.min(2, Number(p.multiLimit) || 2)) : 1 }, (_, i) =>
        Object.fromEntries(visible(fieldsOf(p)).map((f) => [f.fieldName, value(f, i + 1)])),
      ),
    ]),
  );
  const input = {
    target: { ...job.selector, declarationId: job.declarationId, projectTypeId: String(snap.category.id) },
    testOnly: true,
    mode: 'draft',
    rowsByPage,
    uploads,
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (assets.length) {
    fs.mkdirSync(out + '.assets');
    for (const a of assets) fs.writeFileSync(path.join(out + '.assets', a.file), a.text, { flag: 'wx' });
  }
  fs.writeFileSync(out, JSON.stringify(input, null, 2), { flag: 'wx', mode: 0o600 });
  const report = {
    writing: false,
    generatedMode: 'draft',
    dateSample: '2026-01-01',
    coverage,
    warnings,
    attachmentsGenerated: false,
    signoffGenerated: false,
  };
  fs.writeFileSync(out + '.coverage.json', JSON.stringify(report, null, 2), { flag: 'wx' });
  return {
    mode: 'scaffold',
    writing: false,
    out,
    coverage: out + '.coverage.json',
    fields: coverage.length,
    uncovered: coverage.filter((x) => !x.covered).length,
  };
}
module.exports = { generate };
