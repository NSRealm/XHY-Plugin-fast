'use strict';
const { id } = require('./mms-session.cjs');
const { serializeFields } = require('./mms-answers.cjs');

function buildUploadNodePayload({ session, record, pages, url }) {
  const s = session,
    bo = record?.processUserBo;
  if (String(record?.shId) !== s.shId || String(record?.userId) !== s.userId) throw Error('节点申报记录身份不一致。');
  if (
    !bo ||
    bo.nodeType !== 'uploadDeclareApplyDoc' ||
    String(bo.subjectId) !== String(record.id) ||
    String(bo.processId) !== String(record.processId)
  )
    throw Error('不是该记录的当前上传节点。');
  if (!bo.userIds?.map(String).includes(s.userId)) throw Error('当前节点不属于该申请人。');
  const formid = id(bo.formId, 'formId'),
    curNodeId = id(bo.nodeId, 'nodeId'),
    processId = id(bo.processId, 'processId');
  if (!Array.isArray(pages) || pages.length !== 1 || String(pages[0].formId) !== formid)
    throw Error('节点实时表单不匹配。');
  const p = pages[0],
    defs = (p.pageFieldAnswers?.[0]?.fields || []).filter((f) => !f.deleted && Number(f.onShow) !== 0);
  if (
    defs.length !== 1 ||
    defs[0].fieldProperty !== 'applyDoc' ||
    defs[0].paramType !== 'fileUpload' ||
    String(defs[0].formId) !== formid ||
    String(defs[0].pageId) !== String(p.id)
  )
    throw Error('节点附件字段归属或类型不匹配。');
  const answer = serializeFields(defs, { [defs[0].fieldName]: url });
  if (answer[0].answerItems.length !== 1) throw Error('节点必须有一个已上传的测试PDF URL。');
  return { shId: s.shId, userId: s.userId, processId, formid, curNodeId, auditStatus: 1, auditRemark: '', answer };
}
module.exports = { buildUploadNodePayload };
