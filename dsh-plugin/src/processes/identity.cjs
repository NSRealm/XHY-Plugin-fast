'use strict';
function id(value, name = 'ID') {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw Error(name + '长ID必须使用字符串');
  const s = String(value ?? '');
  if (!/^\d+$/.test(s)) throw Error(name + '需要数字ID');
  return s;
}
function identity(s) {
  return { shId: id(s.shId), branchId: id(s.branchId ?? 0), adminId: id(s.adminId), chamberName: s.chamberName };
}
module.exports = { id, identity };
