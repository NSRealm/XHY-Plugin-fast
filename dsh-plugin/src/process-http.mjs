import { isHostApproved } from './approval.mjs';
import { randomUUID } from 'node:crypto';
import core from './processes/declare/core.cjs';
import { readSafeUploadFile } from './sign.mjs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import adminUpload from './processes/declare/upload.cjs';
import mmsUpload from './processes/declare/mms/mms-upload.cjs';

// C13, C14: 同一份请求定义用于流程派发和前后端源码核验。
const operations = new Map([
  ...Object.entries(core.catalog),
  ...[
    '/chamber_admin/getAdminByUserId',
    '/user/manage/getUserInfo',
    '/user/manage/userFields',
    '/chamberConfig/formConfig',
    '/job/listV2',
    '/chamber_branch/listWithOutSettledChamber',
    '/memberOffer/offerDetail',
    '/cert/certDetail',
    '/cert/templateDetail',
    '/declaration/recordDetail',
    '/mms/my/userInfo',
    '/mms/declaration/detail',
    '/mms/declaration/projectType/projectTypes',
    '/mms/form/pageWithAnswer',
    '/mms/declaration/recordDetail',
    '/mms/form/subFormAnswers',
    '/mms/declaration/getUploadApplyProcess',
  ].map((route) => [route, { method: 'get', mode: 'read' }]),
  ...['/user/manage/getPersonList', '/user/memberList', '/memberOffer/offerList', '/cert/searchMemberCerts'].map(
    (route) => [route, { method: 'json', mode: 'read' }],
  ),
  ['/mms/declaration/form/pageWithAnswer', { method: 'form', mode: 'read' }],
  ['/memberOffer/updateOfferLink', { method: 'form', mode: 'write' }],
  ...[
    '/memberOffer/addOffer',
    '/cert/updateMemberCertImg',
    '/cert/updateMemberCert',
    '/form/updateSingleFieldAns',
    '/CosInfo/insertCosInfo',
    '/mms/CosInfo/insertCosInfo',
    '/mms/declaration/commitDraft',
    '/mms/declaration/commit',
    '/mms/process/audit',
  ].map((route) => [route, { method: 'json', mode: 'write' }]),
]);
const cosAuthPath = '/resource/cos/authV2';

export function processContracts() {
  return Object.fromEntries([
    ...Array.from(operations, ([route, { method }]) => [route.startsWith('/mms/') ? route : '/admin' + route, method]),
    [cosAuthPath, 'form'],
  ]);
}

// C4, C5, C6
export async function processHttp(
  { http, ledger, fetcher, injectedCOS },
  ctx,
  { name, runDir, signal, requestApproval, summary },
) {
  const { service, session, onExpired, target } = ctx;
  const mms = service === 'mms';
  const identity = mms
    ? Object.fromEntries(
        ['shId', 'userId', 'memberId', 'offerId', 'companyId', 'level'].map((k) => [k, String(session[k] ?? 0)]),
      )
    : {
        shId: String(session.shId),
        branchId: String(session.branchId ?? 0),
        adminId: String(session.adminId),
        chamberName: session.chamberName,
      };
  const dispatch = (spec) => {
    signal?.throwIfAborted();
    return http.dispatchRaw({ service, authKind: service, session, onExpired, signal, ...spec });
  };
  const impact = mms
    ? '申请人 ' +
      identity.userId +
      '，会籍 ' +
      identity.memberId +
      '，任职 ' +
      identity.offerId +
      '，单位 ' +
      identity.companyId
    : '分会 ' + identity.branchId + '，管理员 ' + identity.adminId;
  if (summary) {
    const reason = [(target.chamberName || '协会') + '（' + identity.shId + '）', impact, summary].join('\n');
    if (!requestApproval || !isHostApproved(await requestApproval({ reason, signal })))
      throw Error('未确认本次任务，未执行写入。');
  }

  async function request(codec, routePath, params, beforeData) {
    const op = operations.get(routePath);
    if (!op || mms !== routePath.startsWith('/mms/')) throw Error('流程与接口身份不匹配。');
    if (op.method !== codec) throw Error('流程请求方式与接口不匹配。');
    const method = codec === 'get' ? 'GET' : 'POST',
      encoding = codec === 'get' ? 'query' : codec;
    const spec = { method, encoding, routePath, params };
    try {
      if (op.mode === 'read') return await dispatch(spec);
      if (!summary) throw Error('当前阶段只允许查询。');
      const key = ledger.computeKey({
        ...identity,
        service,
        adminId: mms ? identity.userId : identity.adminId,
        method,
        path: routePath,
        params,
      });
      const scopeKey = 'process:' + key,
        ownerToken = randomUUID();
      if (!ledger.reserveWriteReceipt({ scopeKey, ownerToken }).ok) throw Error('相同的请求正在处理。');
      try {
        ledger.beginWrite({ key, summary, target, opId: name, routePath, allowRetryFailed: true });
        const epochs = ['admin:' + identity.shId + ':form'];
        try {
          const snapshot = ledger.saveSnapshot({
            target,
            opId: name,
            routePath,
            method,
            encoding,
            writeParams: params,
            beforeData,
            snapshotSource: runDir,
            restoreHint: '请根据任务目录中的原始记录和逐步回执核对，不能整批重放。',
            requestParams: params,
          });
          ledger.bumpMutationEpoch(epochs);
          const response = await dispatch(spec);
          ledger.finishWrite(key, { status: 'completed', snapshotId: snapshot.snapshotId });
          return response;
        } catch (error) {
          const definiteReject = ['API_ERROR', 'SESSION_EXPIRED', 'VERSION_REQUIRED', 'CONSOLE_VERSION_FETCH_FAILED',
            'SESSION_CHANGED', 'ASSOCIATION_MISMATCH'].includes(error.code);
          ledger.finishWrite(key, { status: definiteReject ? 'failed' : 'unknown' });
          throw error;
        } finally {
          ledger.bumpMutationEpoch(epochs);
        }
      } finally {
        ledger.releaseWriteReceipt({ scopeKey, ownerToken });
      }
    } catch (error) {
      error.remote = true;
      throw error;
    }
  }
  if (mms) {
    const { shId, userId, memberId, offerId } = identity;
    const { data } = await request('get', '/mms/my/userInfo', {
      shId,
      userId,
      memberId: memberId === '0' ? '' : memberId,
      offerId: offerId === '0' ? '' : offerId,
    });
    // C4, C14: MMS 从登录人和所选会籍分别返回 memberUser、member。
    if (
      String(data?.memberUser?.id) !== userId ||
      String(data.memberUser.shId) !== shId ||
      String(data.member?.id ?? 0) !== memberId ||
      (data.member && String(data.member.shId) !== shId)
    )
      throw Error('申请人会话核验失败。');
  } else {
    const { data } = await request('get', '/chamber_admin/getAdminByUserId', { userId: identity.adminId });
    // C2, C4, C14: 平台管理员本人返回 shId=0，登录协会由当前令牌对应的表单配置核实。
    if (
      !/^[1-9]\d*$/.test(identity.shId) ||
      !/^[1-9]\d*$/.test(identity.adminId) ||
      String(data?.userId) !== identity.adminId ||
      (data.id != null && String(data.id) !== identity.adminId) ||
      !Array.isArray(data.identityList) ||
      !data.identityList.some((item) => String(item?.branchId) === identity.branchId)
    )
      throw Error('管理员会话核验失败。');
    const shId =
      String(data.shId) === '0' ? (await request('get', '/chamberConfig/formConfig', {})).data?.id : data.shId;
    if (String(shId) !== identity.shId) throw Error('登录协会与任务目标不一致，已停止。');
  }
  const call = (_, codec, route, params) => request(codec, route, params);
  const authorize = (params) => {
    if (!summary) throw Error('预览不上传文件。');
    return dispatch({
      service: mms ? 'mms' : 'resource',
      routePath: mms ? cosAuthPath : cosAuthPath.slice('/resource'.length),
      method: 'POST',
      encoding: 'form',
      params,
      internalUnredacted: true,
    });
  };
  function readBytes(file) {
    const local = path.relative(runDir, file).split(path.sep).join('/');
    if (/^stages\/[\w-]+\/artifacts\/[\w-]+\.docx$/.test(local)) return readFileSync(file);
    const asset = path.relative(path.join(ledger.stateDir, 'processes'), file).split(path.sep).join('/');
    if (mms && /^[a-f0-9-]{36}\/scaffold\.json\.assets\/rich-\d+\.txt$/.test(asset)) return readFileSync(file);
    return readSafeUploadFile(file).bytes;
  }
  return {
    session: identity,
    request,
    call,
    fetcher,
    run: (options) => core.run({ ...options, call }),
    upload: (opts) =>
      (mms ? mmsUpload : adminUpload).upload({ ...opts, authorize, call, fetcher, COSClass: injectedCOS, readBytes }),
  };
}
