'use strict';
const ID_KEYS = ['shId', 'userId', 'memberId', 'offerId', 'companyId', 'level'];
function id(value, key, { optional = false } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return '0';
  if (typeof value === 'number' && !Number.isSafeInteger(value))
    throw Error(`MMS ${key} 数字已丢失精度，必须使用字符串。`);
  const text = String(value);
  if (!/^\d+$/.test(text) || (!optional && /^0+$/.test(text))) throw Error(`MMS ${key} 必须为有效数字ID。`);
  return text.replace(/^0+(?=\d)/, '');
}
function normalizeSelector(input = {}, requireAssociation = true) {
  const result = {};
  for (const key of ID_KEYS)
    if (input[key] !== undefined) result[key] = id(input[key], key, { optional: !['shId', 'userId'].includes(key) });
  if (requireAssociation && !result.shId) throw Error('MMS 会话操作需要指定 shId。');
  return result;
}
function identity(s) {
  return normalizeSelector(s);
}
module.exports = { id, identity, normalizeSelector, ID_KEYS };
