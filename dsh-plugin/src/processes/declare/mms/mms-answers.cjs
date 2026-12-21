'use strict';

const SUPPORTED_TYPES = Object.freeze([
  'input',
  'textarea',
  'date',
  'radio',
  'select',
  'selectMore',
  'subForm',
  'imgUpload',
  'multiFileUpload',
  'fileUpload',
  'fullInput',
]);
function fieldsOf(page) {
  return page.pageFieldAnswers?.[0]?.fields || [];
}
function visible(fields) {
  return fields.filter((f) => !f.deleted && Number(f.onShow) !== 0);
}
function serializeField(f, value, subforms = {}) {
  if (!SUPPORTED_TYPES.includes(f.paramType))
    throw Error('本地尚未编码控件：' + f.paramType + '（' + f.fieldName + '）');
  const result = {
    id: f.id,
    refId: f.refId,
    formId: f.formId,
    pageId: f.pageId,
    questionTitle: f.fieldName,
    fieldName: f.fieldName,
    paramType: f.paramType,
    fieldProperty: f.fieldProperty,
    fix: f.fixed || f.dynamicFieldId,
    answerItems: [],
    bzType: f.bzType,
    option: f.option || [],
  };
  if (f.paramType === 'subForm') {
    if (!Array.isArray(value)) throw Error('子表需要行数组：' + f.fieldName);
    const defs = subforms[f.id];
    if (!defs) throw Error('缺少当前子表定义：' + f.fieldName);
    result.subFieldAnswers = value.map((row, i) => ({ idx: i + 1, fields: serializeFields(defs, row, subforms) }));
  } else if (f.paramType === 'selectMore') {
    const selected = value === undefined || value === '' ? [] : value;
    if (
      !Array.isArray(selected) ||
      selected.some((x) => typeof x !== 'string') ||
      new Set(selected).size !== selected.length
    )
      throw Error('多选需要不重复的选项文字数组：' + f.fieldName);
    if (selected.some((x) => !(f.option || []).some((o) => o.t === x))) throw Error('当前选项不存在：' + f.fieldName);

    result.answerItems = (f.option || [])
      .filter((o) => selected.includes(o.t))
      .map((o) => ({
        answer: o.t,
        bizValue: o.bizValue || '',
        otherOption: o.otherOption || '',
        selectNum: o.selectNum || 1,
      }));
  } else if (['radio', 'select'].includes(f.paramType) && value !== undefined && value !== '') {
    const o = (f.option || []).find((o) => o.t === value);
    if (!o) throw Error('当前选项不存在：' + f.fieldName);
    const bizValue =
      f.fieldProperty === 'gender' ? (value === '男' ? '1' : value === '女' ? '2' : '') : o.bizValue || '';
    result.answerItems = [{ answer: o.t, bizValue, otherOption: o.otherOption || '' }];
  } else if (['imgUpload', 'multiFileUpload', 'fileUpload', 'fullInput'].includes(f.paramType)) {
    const list = value === undefined || value === '' ? [] : Array.isArray(value) ? value : [value];
    if (list.some((v) => typeof v !== 'string' || !/^https:\/\//.test(v)))
      throw Error('附件及富文本必须为已上传的 HTTPS URL：' + f.fieldName);
    result.answerItems = list.map((answer) => ({ answer }));
  } else if (value !== undefined && value !== null && value !== '') {
    if (typeof value === 'object') throw Error('未支持的值结构：' + f.fieldName);
    result.answerItems = [{ answer: String(value) }];
  }
  return result;
}
function serializeFields(defs, row, subforms) {
  const fields = visible(defs);
  const names = fields.map((f) => f.fieldName);
  if (new Set(names).size !== names.length) throw Error('字段同名，请使用实例ID适配，不可按名称猜测。');
  for (const k of Object.keys(row)) if (!names.includes(k)) throw Error('输入字段已不在当前表单：' + k);
  return fields.map((f) => serializeField(f, row[f.fieldName], subforms));
}
function serializePages(pages, rowsByPage, subforms = {}) {
  return pages.map((p) => {
    const rows = rowsByPage[p.id];
    if (!Array.isArray(rows) || !rows.length) throw Error('缺少页面数据：' + p.pageName);
    if (!p.multiAble && rows.length > 1) throw Error('单组页面不能填写多组：' + p.pageName);
    return {
      id: p.id,
      flag: p.flag,
      formId: p.formId || '',
      showType: p.showType,
      multiAble: p.multiAble,
      pageFieldAnswers: rows.map((row, i) => ({ idx: i + 1, fields: serializeFields(fieldsOf(p), row, subforms) })),
    };
  });
}
module.exports = { SUPPORTED_TYPES, fieldsOf, serializeField, serializeFields, serializePages };
