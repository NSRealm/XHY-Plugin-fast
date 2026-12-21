'use strict';
const { SUPPORTED_TYPES } = require('./mms/mms-answers.cjs');
const CREATE_TYPES = Object.freeze([
  'input',
  'textarea',
  'fullInput',
  'radio',
  'select',
  'selectMore',
  'date',
  'imgUpload',
  'fileUpload',
  'multiFileUpload',
  'subForm',
]);
function matrix() {
  return {
    version: '1.4.0',
    controls: CREATE_TYPES.map((type) => ({
      type,
      create: true,
      fill: SUPPORTED_TYPES.includes(type),
      templateDefault: !['fileUpload', 'multiFileUpload'].includes(type),
      exportVerification: 'per-record',
      visualLayoutVerified: false,
    })),
    subjects: [
      { id: 1, create: true, fill: true, liveSubmit: true },
      { id: 2, create: true, fill: true, liveSubmit: true },
      { id: 3, create: true, fill: true, liveSubmit: true },
    ],
    draftLiveVerified: false,
    pdfVerified: false,
    scope: '本地编码范围；不是服务端权限限制。请按当前任务回查',
  };
}
module.exports = { CREATE_TYPES, matrix };
