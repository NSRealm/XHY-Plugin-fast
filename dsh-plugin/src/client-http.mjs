import { requireWebService } from './platform/index.mjs';
import { migrateArticleMedia } from './article-media.mjs';
import { uploadBytes } from './cos.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { parseLosslessJson, redact } from './dpapi.mjs';
import { buildSignedRequest, safePath, scopeAdminParams, scopeMmsParams, signRequestParams } from './sign.mjs';
import { createConsoleVersionLookup } from './console-version.mjs';
import { DEFAULT_CONSOLE_VERSION, adminSessionKey, publicAdminIdentity, publicMmsIdentity } from './credentials.mjs';
import { withDefaultAssociation } from './workbench-sessions.mjs';
import { catalogRequestPath, pathMatchesEntry } from './catalog.mjs';
import { verifyTarget } from './verify-target.mjs';
import { executeLocalStep } from './local-steps.mjs';
import { bindMiniappCode } from './miniapp-workflows.mjs';

function getByPath(obj, dotPath) {
  if (!dotPath) return obj;
  return String(dotPath).split('.').reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);
}

function projectRow(row, pickFields) {
  if (!pickFields?.length || !row || typeof row !== 'object') return row;
  if (Array.isArray(row)) return row.map(item => projectRow(item, pickFields));
  const out = {};
  for (const f of pickFields) {
    const v = getByPath(row, f);
    if (v !== undefined) out[f] = v;
  }
  return out;
}

function matchesFilter(row, filter) {
  if (!filter || typeof filter !== 'object') return true;
  for (const [k, expected] of Object.entries(filter)) {
    const actual = getByPath(row, k);
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
      if (expected.contains !== undefined && !String(actual ?? '').includes(String(expected.contains))) return false;
      if (expected.eq !== undefined && String(actual ?? '') !== String(expected.eq)) return false;
      if (expected.ne !== undefined && String(actual ?? '') === String(expected.ne)) return false;
      if (expected.in !== undefined && !expected.in.map(String).includes(String(actual ?? ''))) return false;
    } else if (String(actual ?? '') !== String(expected)) {
      return false;
    }
  }
  return true;
}

function resolveTemplateValue(val, ctx, reference = '') {
  if (typeof val === 'string' && /^\$(?:steps\.|prev\b|find\()/.test(val)) {
    const expr = val.slice(1).trim();
    const findMatch = expr.match(/^find\(([^,]+),([^,]+),([^,]+),([^)]+)\)$/);
    if (findMatch) {
      const [, arrPath, matchField, matchVal, extractField] = findMatch.map(s => s.trim());
      const arr = getByPath(ctx, arrPath);
      if (!Array.isArray(arr)) throw stepReferenceError(`步骤引用 ${val} 指向的数组不存在（${arrPath}）。`, 'STEP_REFERENCE_MISSING', val);
      const readField = item => String(getByPath(item, matchField) ?? '');
      let hits = arr.filter(item => readField(item) === matchVal);
      if (!hits.length) hits = arr.filter(item => readField(item).includes(matchVal));
      if (!hits.length) throw stepReferenceError(`步骤引用 ${val} 未匹配到「${matchVal}」。`, 'STEP_REFERENCE_MISSING', val);
      if (hits.length > 1) {
        const values = new Set(hits.map(item => JSON.stringify(getByPath(item, extractField))));
        if (values.size > 1) {
          throw stepReferenceError(`步骤引用 ${val} 匹配到 ${hits.length} 条不同记录，已在发出请求前停止。请用更精确的条件筛选。`, 'STEP_REFERENCE_AMBIGUOUS', val);
        }
      }
      const value = getByPath(hits[0], extractField);
      if (value === undefined) throw stepReferenceError(`步骤引用 ${val} 的字段 ${extractField} 不存在。`, 'STEP_REFERENCE_MISSING', val);
      return value;
    }
    const value = getByPath(ctx, expr);
    if (value === undefined) throw stepReferenceError(`步骤引用 ${val} 未解析到值，已在发出请求前停止。`, 'STEP_REFERENCE_MISSING', val);
    return value;
  }
  if (Array.isArray(val)) return val.map(v => resolveTemplateValue(v, ctx, reference));
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = resolveTemplateValue(v, ctx, reference ? `${reference}.${k}` : k);
    }
    return out;
  }
  return val;
}

function stepReferenceError(message, code, reference) {
  return Object.assign(new Error(message), { code, reference });
}

function templateReferences(value, references = []) {
  if (typeof value === 'string' && /^\$(?:steps\.|prev\b|find\()/.test(value)) {
    const expr = value.slice(1).trim();
    const findMatch = expr.match(/^find\(([^,]+),/);
    const match = findMatch ? /^steps\.([^.]+)/.exec(findMatch[1].trim()) : /^steps\.([^.]+)/.exec(expr);
    references.push({ raw: value, step: match ? match[1].trim() : undefined, prev: /^prev\b/.test(expr) });
  } else if (Array.isArray(value)) {
    for (const item of value) templateReferences(item, references);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) templateReferences(item, references);
  }
  return references;
}

function sessionSecrets(session) {
  return [session?.token, session?.zToken, ...(session?.cookies || []).map(c => c?.value)];
}

// C6: block raw tool access to SMS code, login token, and STS credential endpoints; consume only inside xhy_auth / xhy_workflow.
const INTERNAL_SECRET_PATH_RE = /(?:^|\/)(?:superAdmin\/smsCode|smsCode|verifyCode|chamber_admin\/login(?:ByVerifyCode)?|cos\/authV2|qr\/(?:qrCode|minaCode|qrStatus|v2\/(?:ticket|status)))(?:$|\/)/i;

function assertNotInternalSecretPath(routePath) {
  if (INTERNAL_SECRET_PATH_RE.test(String(routePath || ''))) {
    throw Object.assign(new Error('该接口涉及短信验证码、登录令牌或临时密钥，禁止通过普通读写工具直调；登录请使用 xhy_auth，上传请使用 xhy_workflow(workflow.cos.upload)。'), { code: 'SECRET_ENDPOINT_BLOCKED' });
  }
}

function assertCatalogExecutable(entry) {
  if (entry?.supersededBy) {
    throw Object.assign(new Error('此接口已迁移，请查看操作「' + entry.supersededBy + '」。'), { code: 'CATALOG_SUPERSEDED' });
  }
  if (entry?.discoveryOnly) {
    const reason = entry.discoveryReason || '需核实请求契约和副作用后开放执行';
    throw Object.assign(new Error('此接口仅供发现，' + reason + '。'), { code: 'CATALOG_DISCOVERY_ONLY' });
  }
  // C6: keep login tickets and session issuance inside the authentication flow.
  if (entry?.authOnly) {
    throw Object.assign(new Error('此接口由 xhy_auth 的后台登录流程处理。'), { code: 'SECRET_ENDPOINT_BLOCKED' });
  }
}

function normalizeParams(entry, params) {
  const fields = entry?.frontendRequest?.commaSeparatedFields;
  if (!fields?.length) return params;
  const normalized = { ...params };
  for (const field of fields) {
    if (Array.isArray(normalized[field])) normalized[field] = normalized[field].join(',');
  }
  return normalized;
}

// C1, C4: separate declared URL fields from JSON and bind identity before requesting approval.
function resolveUrlParams(spec, query, params, ctx) {
  const fields = spec.entry?.frontendRequest?.queryFields;
  if (query !== undefined && (!query || typeof query !== 'object' || Array.isArray(query) ||
    Object.keys(query).some(name => !fields?.includes(name)))) {
    throw Object.assign(new Error('query 只能传此接口详情中列出的 URL 参数。'), { code: 'OP_CONFLICT' });
  }
  if (!fields?.length) return undefined;
  const result = {};
  for (const name of fields) {
    const bodyValue = Array.isArray(params) ? undefined : params[name];
    const queryValue = query?.[name];
    const identityValue = name === 'shId' ? ctx.target.shId : undefined;
    const provided = [queryValue, bodyValue, identityValue].filter(value => value !== undefined);
    if (provided.some(value => value === null || typeof value === 'object' || String(value) !== String(provided[0]))) {
      throw Object.assign(new Error(`URL 参数 ${name} 与请求体或当前协会身份不一致。`), { code: 'OP_CONFLICT' });
    }
    if (!provided.length || String(provided[0]).trim() === '') {
      throw Object.assign(new Error(`请在 query 中提供接口所需的 ${name}。`), { code: 'QUERY_PARAM_REQUIRED' });
    }
    result[name] = String(provided[0]);
  }
  return result;
}

export function createHttpExecutor({ credStore, catalog, ledger, COS, fetcher = fetch, onEvent = () => {}, renewSuperSession, linuxWeb, renewAdminSession }) {
  const lookupVersion = createConsoleVersionLookup(fetcher);
  let superVersion;

  // C4: unify outer target association with params.shId for super-admin endpoints before approval and network dispatch.
  function resolveExecutionContext({ service, chamber, shId, branchId, adminId, userId, memberId, offerId, companyId, level, params }) {
    if (linuxWeb) requireWebService(service);
    if (service === 'super' || service === 'super-admin-path') {
      const session = credStore.loadSuperSession();
      let outerShId = shId !== undefined && shId !== null && String(shId).trim() !== '' ? String(shId).trim() : '';
      let chamberName = '';
      if (chamber) {
        const association = credStore.resolveAssociation({ chamber, shId: outerShId });
        outerShId = association.shId;
        chamberName = association.chamberName;
      }
      const paramShId = params && !Array.isArray(params) && params.shId !== undefined && params.shId !== null && String(params.shId).trim() !== ''
        ? String(params.shId).trim()
        : '';
      if (outerShId && paramShId && outerShId !== paramShId) {
        throw Object.assign(new Error(`目标协会 shId(${outerShId}) 与业务参数 params.shId(${paramShId}) 不一致，已拦截。`), { code: 'ASSOCIATION_MISMATCH' });
      }
      const unifiedShId = outerShId || paramShId;
      if (service === 'super-admin-path' && (!unifiedShId || !/^\d+$/.test(unifiedShId))) {
        throw Object.assign(new Error('超管字段接口必须明确指定唯一数字 shId（或 chamber）。'), { code: 'TARGET_REQUIRED' });
      }
      const consoleVersion = unifiedShId ? credStore.resolveConsoleVersion(unifiedShId) : DEFAULT_CONSOLE_VERSION;
      return {
        service,
        authKind: service,
        session,
        consoleVersion,
        expectedShId: unifiedShId || undefined,
        target: { service, shId: unifiedShId, ...(chamberName ? { chamberName } : {}) },
        onExpired: () => credStore.expireSuperSession(session),
      };
    }
    if (service === 'mms') {
      const { session, chamberName } = credStore.resolveMmsSession({ chamber, shId, userId, memberId, offerId, companyId, level });
      return {
        service,
        authKind: 'mms',
        session,
        target: { service: 'mms', ...publicMmsIdentity(session), ...(chamberName ? { chamberName } : {}) },
        onExpired: () => credStore.expireMmsSession(session),
      };
    }
    const { session } = credStore.resolveAdminSession({ chamber, shId, branchId, adminId });
    return {
      service,
      authKind: 'admin',
      session,
      target: { service, ...publicAdminIdentity(session) },
      onExpired: () => credStore.expireAdminSession(session),
    };
  }

  async function resolveConfirmedContext(target, chooseAssociation, defaultAssociation) {
    target = withDefaultAssociation(target, defaultAssociation);
    try {
      return resolveExecutionContext(target);
    } catch (err) {
      if (err.code === 'SUPER_EXPIRED' && await renewSuperSession?.()) return resolveExecutionContext(target);
      if ((err.code === 'SESSION_EXPIRED' || err.code === 'SESSION_REAUTH_REQUIRED') && await renewAdminSession?.(target)) {
        return resolveExecutionContext(target);
      }
      if (err.code !== 'ASSOCIATION_CONFIRMATION_REQUIRED' || typeof chooseAssociation !== 'function') throw err;
      const shId = await chooseAssociation(err);
      const selected = err.candidates.find(candidate => candidate.shId === shId);
      if (!selected) throw Object.assign(new Error('未确认目标协会，本次操作已停止。'), { code: 'USER_CANCELLED' });
      const context = resolveExecutionContext({ ...target, chamber: selected.chamberName, shId: selected.shId });
      // C4: reject conflicting business parameters before snapshot reads, write approval or registration.
      if (target.params && context.authKind === 'mms') scopeMmsParams(target.params, context.session);
      else if (target.params && context.authKind === 'admin') scopeAdminParams(target.params, context.session);
      return context;
    }
  }

  function adminProbe(session) {
    return {
      service: 'admin', method: 'GET', encoding: 'query', routePath: '/chamber_admin/getAdminByUserId',
      params: { userId: session.adminId }, session,
    };
  }

  // C4, C13, C35: Linux must confirm the administrator and branch before saving a login.
  // A platform administrator's own record has shId 0 even in an association.
  function checkAdminIdentity(session, admin) {
    if (linuxWeb && (admin?.userId == null || admin.shId == null || !Array.isArray(admin.identityList))) {
      throw Object.assign(new Error('后台未返回完整的管理员身份，无法核对协会和分会，已停止。'), { code: 'ASSOCIATION_MISMATCH' });
    }
    if ((admin?.userId != null && String(admin.userId) !== String(session.adminId)) ||
        (admin?.shId != null && !['0', String(session.shId)].includes(String(admin.shId))) ||
        (Array.isArray(admin?.identityList) && !admin.identityList.some(item => String(item?.branchId) === String(session.branchId)))) {
      throw Object.assign(new Error(linuxWeb ? '返回的协会、分会或管理员身份与所选目标不一致，已停止。'
        : '更新版本时管理员身份与所选协会或分会不一致，已停止。'), { code: 'ASSOCIATION_MISMATCH' });
    }
  }

  async function verifyAdminOnline(session, { onExpired = () => {}, persistVersion = true, signal, target } = {}) {
    const response = await dispatchRaw({ ...adminProbe(session), effect: 'read', onExpired, persistVersion, signal, target });
    if (linuxWeb) checkAdminIdentity(session, response.data);
    return response;
  }

  async function dispatchRaw(options) {
    if (linuxWeb) {
      // C6, C12, C33: upload authorization is internal to a scoped admin or super operation.
      const upload = options.service === 'resource' && options.routePath === '/cos/authV2' &&
        options.method === 'POST' && options.internalUnredacted === true && ['admin', 'super'].includes(options.authKind);
      if (!upload) requireWebService(options.service);
      requireWebService(options.authKind);
      if (options.service === 'super' && !options.routePath?.startsWith('/superAdmin/')) {
        throw new Error('Linux Web 的超管请求必须使用超管后台接口。');
      }
    }
    try {
      return await dispatchRequest(options);
    } catch (error) {
      // C4, C5, C29: only a confirmed read may be replayed once. Directory pagination restarts with its own scope.
      const admin = error.code === 'SESSION_EXPIRED' && renewAdminSession && options.target?.adminId && options.service === 'admin';
      if (!admin && (error.code !== 'SUPER_EXPIRED' || !renewSuperSession || options.directorySync)) throw error;
      options.signal?.throwIfAborted();
      const session = admin ? await renewAdminSession(options.target) : await renewSuperSession();
      if (!session) throw error;
      if (options.effect !== 'read') {
        if (admin) throw Object.assign(new Error('协会凭证已更新，原操作未自动重发，请先核对结果。'), { code: 'SESSION_EXPIRED' });
        throw Object.assign(new Error('超管凭证已更新，原操作未自动重发，请核对结果后再操作。'), { code: 'SUPER_RENEWED' });
      }
      options.signal?.throwIfAborted();
      // C4, C5: recheck the full identity before replaying any authenticated read.
      if (admin) {
        const key = adminSessionKey(session);
        if (!key || key !== adminSessionKey(options.target) || key !== adminSessionKey(options.session)) {
          throw Object.assign(new Error('重新登录后的协会、分会或管理员与原请求不一致，已停止查询。'), { code: 'ASSOCIATION_MISMATCH' });
        }
      }
      Object.assign(options.session, session);
      return dispatchRequest(options);
    }
  }

  async function dispatchRequest(options) {
    const { service, authKind, session, params, consoleVersion, expectedShId, onExpired, timeoutMs, signal, associationOnly } = options;
    // C4: a contract with association-wide scope must not answer a branch-scoped request.
    if (associationOnly && String(session.branchId) !== '0') {
      throw Object.assign(new Error('该接口只核实了总会查询范围，请选择总会会话。'), { code: 'ASSOCIATION_SCOPE_REQUIRED' });
    }
    const superPath = (authKind || service) === 'super-admin-path';
    const req = buildSignedRequest(superPath && superVersion && superVersion.from === consoleVersion
      ? { ...options, consoleVersion: superVersion.to } : options);
    const requestUrl = new URL(req.url);
    if (req.init.method === 'GET' && /^\/admin\/+activityLive\/+getDataByType\/*$/i.test(requestUrl.pathname)) {
      const type = requestUrl.searchParams.get('type');
      if (!/^[1-4]$/.test(type ?? '')) {
        throw Object.assign(new Error('活动直播数据的 type 必须是 1、2、3 或 4。'), { code: 'OP_CONFLICT' });
      }
      const voteId = requestUrl.searchParams.get('voteId');
      const unsafeNumber = typeof params?.voteId === 'number' && !Number.isSafeInteger(params.voteId);
      if ((type === '3' || type === '4') && (!/^[1-9]\d*$/.test(voteId ?? '') || unsafeNumber)) {
        throw Object.assign(new Error('查询直播表决结果或状态需要有效的 voteId。长编号请用字符串。'), { code: 'OP_CONFLICT' });
      }
      // C4: the live status branch lacks a tenant check. Verify the vote through scoped admin detail first.
      if (type === '4') {
        if ((authKind || service) !== 'admin') {
          throw Object.assign(new Error('请使用普通后台总会会话查询直播表决状态。'), { code: 'ASSOCIATION_SCOPE_REQUIRED' });
        }
        const { data: vote } = await dispatchRaw({
          service: 'admin', authKind, method: 'GET', encoding: 'query', routePath: `/vote/${voteId}/detail`,
          params: {}, session, consoleVersion, expectedShId, onExpired, timeoutMs, signal, associationOnly: true,
        });
        if (String(vote?.id) !== voteId || String(vote?.shId) !== String(session.shId)) {
          throw Object.assign(new Error('无法确认该表决属于当前协会。'), { code: 'OP_CONFLICT' });
        }
      }
    }
    try {
      return await sendOnce(req, options);
    } catch (error) {
      if (error.code !== 'VERSION_REQUIRED' || error.httpStatus !== 200 ||
          !req.init.headers['X-CONSOLE-VERSION'] || !requestUrl.pathname.startsWith('/admin/')) throw error;
    }

    // C2, C5, C13: only the /admin filter's explicit rejection precedes business execution.
    // Keep the same signed payload, write reservation, snapshot and approval across the single retry.
    signal?.throwIfAborted();
    const version = await lookupVersion();
    signal?.throwIfAborted();
    const retry = () => {
      const headers = { ...req.init.headers, ...signRequestParams(req.scopedParams, options.urlParams), 'X-CONSOLE-VERSION': version };
      return sendOnce({ ...req, init: { ...req.init, headers } }, options);
    };
    if (superPath) {
      const response = await retry();
      superVersion = { from: consoleVersion, to: version };
      return response;
    }

    // C2, C4: check the original tenant, branch and admin before continuing with a business request.
    const probe = adminProbe({ ...session, version });
    const verifyingSelf = req.init.method === 'GET' && requestUrl.pathname === '/admin' + probe.routePath &&
      requestUrl.searchParams.get('userId') === String(session.adminId);
    const verified = verifyingSelf ? await retry()
      : await sendOnce(buildSignedRequest(probe), { ...probe, onExpired, timeoutMs, signal });
    checkAdminIdentity(session, verified.data);
    signal?.throwIfAborted();
    if (options.persistVersion !== false && !credStore.updateAdminVersion(session, version)) {
      throw Object.assign(new Error('本机登录状态已变化，请刷新会话后重试。'), { code: 'SESSION_CHANGED' });
    }
    session.version = version;
    if (options.target) options.target.version = version;
    return verifyingSelf ? verified : retry();
  }

  async function sendOnce(req, { service, authKind, session, routePath, params, onExpired, timeoutMs = 45000, signal, internalUnredacted }) {
    const secrets = sessionSecrets(session);
    let res;
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      res = await fetcher(req.url, { ...req.init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    } catch {
      const err = new Error('请求超时或网络异常，服务端状态未知，未自动重试。');
      err.code = 'TRANSPORT_UNKNOWN';
      throw err;
    }
    if ([401, 556].includes(res.status)) {
      onExpired();
      const err = new Error(String(authKind || service).startsWith('super') ? '超管凭证已过期，请调用 xhy_auth(action="prompt_super") 更新。' : '会话凭证已过期，请调用 xhy_auth 重新登录。');
      err.code = String(authKind || service).startsWith('super') ? 'SUPER_EXPIRED' : 'SESSION_EXPIRED';
      throw err;
    }
    let data;
    try { data = parseLosslessJson(await res.text()); }
    catch {
      const err = new Error(`服务端未返回 JSON（HTTP ${res.status}），结果未知，未自动重试。`);
      err.code = 'TRANSPORT_UNKNOWN';
      throw err;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      const err = new Error(`服务端返回非对象响应（HTTP ${res.status}）。`);
      err.code = 'TRANSPORT_UNKNOWN';
      throw err;
    }
    if ([401, 556].includes(Number(data.errno))) {
      onExpired();
      const err = new Error(String(authKind || service).startsWith('super') ? '超管凭证已过期，请调用 xhy_auth(action="prompt_super") 更新。' : '会话凭证已过期，请调用 xhy_auth 重新登录。');
      err.code = String(authKind || service).startsWith('super') ? 'SUPER_EXPIRED' : 'SESSION_EXPIRED';
      throw err;
    }
    if (data.errno === 496 || data.errno === '496') {
      throw Object.assign(new Error('后台版本不兼容，已停止请求并保留原登录凭证。请稍后重试。'), {
        code: 'VERSION_REQUIRED', httpStatus: res.status,
      });
    }
    if (!res.ok || !Object.hasOwn(data, 'errno') || Number(data.errno) !== 0) {
      const msg = redact(String(data.errmsg || data.message || '接口返回错误'), secrets, params);
      throw Object.assign(new Error(`接口失败（HTTP ${res.status}，errno=${data.errno}）：${msg}`), { code: 'API_ERROR', errno: data.errno });
    }
    // C6: SMS history stores rendered content, including password and verification messages.
    if (/^\/(?:admin\/+)?sms\/+record_list\/*$/.test(routePath) && Array.isArray(data.data?.list)) {
      for (const record of data.data.list) {
        if (record?.content != null) record.content = '[REDACTED]';
      }
    }
    return internalUnredacted ? data : redact(data, secrets, params);
  }

  // C4: on carriers that can address /admin, also check its catalog before falling back to a raw request.
  function findPathEntry(service, method, routePath) {
    const entry = catalog.lookup({ path: routePath, service, method });
    if (entry) return entry;
    const reachesAdmin = service === 'super-admin-path' ||
      (['super', 'mms'].includes(service) && routePath.startsWith('/admin/'));
    if (reachesAdmin) {
      const adminEntry = catalog.lookup({ path: routePath, service: 'admin', method });
      assertCatalogExecutable(adminEntry);
      if (adminEntry?.associationOnly) {
        throw Object.assign(new Error('此接口要求普通后台总会会话。'), { code: 'ASSOCIATION_SCOPE_REQUIRED' });
      }
    }
    return null;
  }

  function boundOperation(entry, routePath, pathEntry = entry) {
    const fixedPath = pathEntry?.path;
    const service = entry.executionService || entry.service;
    const canonical = service === 'admin' ? catalogRequestPath(service, routePath).slice('/admin'.length) || routePath : routePath;
    const dynamicRead = entry.pathKind === 'dynamic' && !entry.frontendRequest?.pathVariants?.length &&
      pathEntry?.effect === 'read' && (pathEntry.verified || pathEntry.evidence?.effectProof?.kind === 'reviewed-query');
    return {
      entry,
      opId: entry.id,
      service,
      method: entry.method,
      encoding: entry.encoding,
      routePath: fixedPath && !fixedPath.includes('{') ? fixedPath : canonical,
      effect: dynamicRead ? 'read' : entry.effect,
      associationOnly: entry.associationOnly || pathEntry?.associationOnly,
      multipartFieldsOnly: entry.multipartFieldsOnly,
    };
  }

  // C4, C5: bind the request and its effect to the resolved path before dispatch.
  function resolveOperationSpec({ op, path: routePath, service, method, encoding }) {
    if (op) {
      const entry = catalog.lookup({ op });
      if (!entry) throw Object.assign(new Error(`未找到操作「${op}」，请先用 xhy_find 搜索。`), { code: 'OP_NOT_FOUND' });
      assertCatalogExecutable(entry);
      if (entry.kind === 'workflow') {
        throw Object.assign(new Error(`「${op}」是组合工作流，请改用 xhy_workflow(name="${op}") 执行。`), { code: 'USE_WORKFLOW' });
      }
      const mismatches = [];
      if (service && service !== entry.service) mismatches.push(`service(${service} != ${entry.service})`);
      if (method && String(method).toUpperCase() !== entry.method) mismatches.push(`method(${method} != ${entry.method})`);
      if (encoding && encoding !== entry.encoding) mismatches.push(`encoding(${encoding} != ${entry.encoding})`);
      if (routePath && !pathMatchesEntry(entry, routePath)) mismatches.push(`path(${routePath} != ${entry.path})`);
      if (mismatches.length) {
        throw Object.assign(
          new Error(`操作「${op}」与传入请求参数冲突：${mismatches.join('、')}。目录权威定义为 ${entry.service} ${entry.method}(${entry.encoding}) ${entry.path}，已拦截。`),
          { code: 'OP_CONFLICT' }
        );
      }
      const variants = entry.frontendRequest?.pathVariants;
      const finalPath = routePath || entry.path || (variants?.length === 1 ? variants[0].path : undefined);
      if (!finalPath || /[{}]/.test(finalPath)) {
        throw Object.assign(new Error(`操作「${op}」为动态/模板路径（${entry.path || 'dynamic'}），请传入展开后的具体 path。`), { code: 'PATH_REQUIRED' });
      }
      safePath(finalPath);
      const pathEntry = findPathEntry(entry.executionService || entry.service, entry.method, finalPath);
      assertCatalogExecutable(pathEntry);
      return boundOperation(entry, finalPath, pathEntry);
    }

    if (!routePath) throw new Error('必须提供 op 或 path。');
    safePath(routePath);
    if (/[{}]/.test(routePath)) throw Object.assign(new Error('请传入替换了占位符的具体 path。'), { code: 'PATH_REQUIRED' });
    const resolvedMethod = String(method || 'GET').toUpperCase();
    const resolvedService = service || 'admin';
    if (linuxWeb) requireWebService(resolvedService);
    const entry = findPathEntry(resolvedService, resolvedMethod, routePath);
    if (entry && entry.service === resolvedService && entry.method === resolvedMethod) {
      assertCatalogExecutable(entry);
      if (encoding && encoding !== entry.encoding) {
        throw Object.assign(
          new Error(`路径「${routePath}」的编码(${encoding})与目录定义(${entry.encoding})冲突，已拦截。`),
          { code: 'OP_CONFLICT' }
        );
      }
      const carrierEntry = entry.executionService && findPathEntry(entry.executionService, entry.method, routePath);
      assertCatalogExecutable(carrierEntry);
      return boundOperation(entry, routePath, carrierEntry || entry);
    }
    return {
      entry: null,
      opId: null,
      service: resolvedService,
      method: resolvedMethod,
      encoding: encoding || (resolvedMethod === 'GET' ? 'query' : 'json'),
      routePath,
      effect: 'unknown',
    };
  }

  // C1: the catalog contract caps a few list endpoints below the generic 500-row ceiling.
  function pageSizeLimit(spec) {
    return isMemberList(spec) ? 200 : 500;
  }

  function isMemberList(spec) {
    const requestPath = catalogRequestPath(spec.service || 'admin', spec.routePath || '');
    return spec.opId === 'user.memberList' || /\/user\/memberList$/.test(String(requestPath).replace(/\/+$/, ''));
  }

  function pageDigest(rows) {
    return JSON.stringify([rows.length, rows[0] ?? null, rows[rows.length - 1] ?? null]);
  }

  // C4, C5: map reads and writes on the same association-level business object to shared mutation-epoch keys so out-of-order stale reads can never overwrite newer writes.
  function objectEpochKeys({ opId, routePath, target, params }) {
    if (!target?.shId) return [];
    const prefix = `${target?.service || 'admin'}:${target.shId}`;
    const p = String(routePath || '').replace(/^\/admin\//, '/').replace(/\/+$/, '');
    if (opId === 'process.groupDetail' || p === '/process/groupDetail') {
      const gid = params?.id !== undefined && String(params.id).trim() !== '' ? String(params.id).trim() : '';
      return gid ? [`${prefix}:group:${gid}`] : [`${prefix}:group`];
    }
    if (opId === 'process.saveGroupUser' || p === '/process/saveGroupUser') {
      const gid = params?.groupId !== undefined && String(params.groupId).trim() !== '' ? String(params.groupId).trim() : '';
      return gid ? [`${prefix}:group:${gid}`, `${prefix}:group`] : [`${prefix}:group`];
    }
    if (opId === 'form.pageWithAnswer' || p === '/form/pageWithAnswer'
        || opId === 'form.delete' || p === '/form/delete'
        || opId === 'form.deleteByFieldName' || p === '/form/deleteByFieldName'
        || opId === 'form.deleteApplyField' || p === '/form/deleteApplyField'
        || opId === 'expertApply.getExpertApplyFields' || p === '/expertApply/getExpertApplyFields'
        || opId === 'memberOffer.getApplyFields' || p === '/memberOffer/getApplyFields') {
      return [`${prefix}:form`];
    }
    if (opId === 'chamber_admin.adminList' || p === '/chamber_admin/adminList'
        || opId === 'chamber_admin.updateAdmin' || p === '/chamber_admin/updateAdmin') {
      return [`${prefix}:adminList`];
    }
    if (opId === 'user.manage.getCompanyList' || p === '/user/manage/getCompanyList'
        || opId === 'user.manage.changeCompanyAdmin' || p === '/user/manage/changeCompanyAdmin') {
      return [`${prefix}:companyAdmin`];
    }
    if (opId === 'infoApp.homeSlide.list' || p === '/infoApp/homeSlide/list'
        || opId === 'infoApp.homeSlide.detail' || p === '/infoApp/homeSlide/detail'
        || opId === 'infoApp.homeSlide.online' || p === '/infoApp/homeSlide/online'
        || opId === 'infoApp.homeSlide.add' || p === '/infoApp/homeSlide/add'
        || opId === 'infoApp.homeSlide.update' || p === '/infoApp/homeSlide/update'
        || /^\/infoApp\/homeSlide\/[^/]+\/delete$/.test(p)) {
      return [`${prefix}:homeSlide`];
    }
    return [];
  }

  // C1: a paged read yields both the model-facing summary and the private complete dataset
  // used by later steps, so a short page or a changed total can never pass as a full set.
  async function readSingle({ op, path: routePath, service, method, encoding, params = {}, chamber, shId, branchId, adminId, userId, memberId, offerId, companyId, level, pickFields, maxItems, paginate, exportName, _selectors, _checkIdentity }, chooseAssociation, defaultAssociation, signal) {
    const spec = resolveOperationSpec({ op, path: routePath, service, method, encoding });
    // C6: never allow SMS code or credential-issuing endpoints via xhy_read.
    assertNotInternalSecretPath(spec.routePath);
    // C5: route mutations through xhy_write so the ledger can prevent duplicate submissions.
    if (spec.effect !== 'read') {
      throw Object.assign(new Error(`操作「${spec.opId || spec.routePath}」属性为 ${spec.effect}，不属于已确认只读接口，请通过 xhy_write 执行。`), { code: 'NOT_READ_OPERATION' });
    }
    const directSelectors = {};
    for (const [key, value] of Object.entries({ chamber, shId, branchId, adminId, userId, memberId, offerId, companyId, level })) {
      if (value !== undefined) directSelectors[key] = value;
    }
    const extraSelectors = typeof _selectors === 'function' ? _selectors(spec.service) : (_selectors || {});
    const ctx = await resolveConfirmedContext({ service: spec.service, ...extraSelectors, ...directSelectors, params }, chooseAssociation, defaultAssociation);
    if (typeof _checkIdentity === 'function') _checkIdentity(ctx.target);
    params = normalizeParams(spec.entry, params);

    if (!paginate) {
      signal?.throwIfAborted?.();
      const objKeys = objectEpochKeys({ opId: spec.opId || spec.entry?.id, routePath: spec.routePath, target: ctx.target, params });
      const startEpochs = ledger.snapshotEpochs(objKeys);
      const res = await dispatchRaw({ ...spec, params, ...ctx, signal });
      const rawData = res.data ?? null;
      let data = rawData;
      const readReceiptId = ledger.recordReadReceipt({
        target: ctx.target,
        opId: spec.opId,
        routePath: spec.routePath,
        method: spec.method,
        encoding: spec.encoding,
        params,
        data: rawData,
        objectKeys: objKeys,
        startEpochs,
      });
      if (pickFields?.length) {
        if (Array.isArray(data)) data = data.map(r => projectRow(r, pickFields));
        else if (Array.isArray(data?.list)) data = { ...data, list: data.list.map(r => projectRow(r, pickFields)) };
        else if (data && typeof data === 'object') data = projectRow(data, pickFields);
      }
      if (maxItems !== undefined) {
        const limit = Math.max(0, Number(maxItems) || 0);
        if (Array.isArray(data?.list) && data.list.length > limit) {
          data = { ...data, list: data.list.slice(0, limit), truncated: true, totalReturned: limit };
        } else if (Array.isArray(data) && data.length > limit) {
          data = { items: data.slice(0, limit), total: data.length, truncated: true };
        }
      }
      const allHandles = ledger.getReceiptHandles(readReceiptId);
      const handleLimit = maxItems !== undefined ? Math.min(40, Math.max(0, Number(maxItems) || 0)) : 40;
      const handles = handleLimit > 0 && allHandles.length ? allHandles.slice(0, handleLimit) : undefined;
      const handlesTruncated = handles && allHandles.length > handles.length ? true : undefined;
      const result = {
        ok: true,
        op: spec.opId || spec.routePath,
        readReceiptId,
        ...(handles ? { handles } : {}),
        ...(handlesTruncated ? { handlesTruncated, totalHandles: allHandles.length } : {}),
        identity: ctx.target,
        data,
      };
      return { result, dataset: rawData };
    }

    const pageParam = paginate.pageParam || 'page';
    const sizeParam = paginate.sizeParam || 'size';
    const size = Math.max(1, Math.min(pageSizeLimit(spec), Number(paginate.size) || 200));
    const maxPages = Math.max(1, Math.min(200, Number(paginate.maxPages) || 100));
    const listPath = paginate.listPath || 'list';
    const totalPath = paginate.totalPath || 'count';
    const collected = [];
    const digests = new Set();
    let total = null;
    let pagesFetched = 0;
    let complete = null;
    let stopReason = 'unknown';

    for (let page = 1; page <= maxPages; page++) {
      signal?.throwIfAborted?.();
      const pageParams = { ...params, [pageParam]: page, [sizeParam]: size };
      const res = await dispatchRaw({ ...spec, params: pageParams, ...ctx, signal });
      pagesFetched++;
      const rows = getByPath(res.data, listPath);
      if (!Array.isArray(rows)) {
        complete = false;
        stopReason = 'list-path-invalid';
        break;
      }
      const reported = getByPath(res.data, totalPath) ?? getByPath(res.data, 'total');
      const reportedText = reported === null || reported === undefined ? '' : String(reported).trim();
      if (reportedText !== '' && Number.isFinite(Number(reportedText))) {
        const value = Number(reportedText);
        if (total === null) total = value;
        else if (value !== total) {
          complete = false;
          stopReason = 'server-total-changed';
          break;
        }
      }
      if (!rows.length) {
        if (total === 0) {
          complete = true;
          stopReason = 'total-reached';
        } else if (total !== null && collected.length === total) {
          complete = true;
          stopReason = 'total-reached';
        } else if (total !== null && collected.length > total) {
          complete = false;
          stopReason = 'total-mismatch';
        } else if (total !== null) {
          complete = false;
          stopReason = 'empty-page';
        } else {
          complete = null;
          stopReason = 'no-server-total';
        }
        break;
      }
      const digest = pageDigest(rows);
      if (digests.has(digest)) {
        complete = false;
        stopReason = 'duplicate-page';
        break;
      }
      digests.add(digest);
      collected.push(...rows);
      if (total !== null) {
        if (collected.length === total) {
          complete = true;
          stopReason = 'total-reached';
          break;
        }
        if (collected.length > total) {
          complete = false;
          stopReason = 'total-mismatch';
          break;
        }
        if (page === maxPages) {
          complete = false;
          stopReason = 'page-limit';
        }
        continue;
      }
      if (rows.length < size) {
        complete = null;
        stopReason = 'no-server-total';
        break;
      }
      if (page === maxPages) {
        complete = null;
        stopReason = 'page-limit-unverified';
      }
    }

    if (complete === true && total !== null && collected.length !== total) {
      complete = false;
      stopReason = 'total-mismatch';
    }

    let keyCheck = null;
    if (isMemberList(spec)) {
      // C4: verify the real primary key, and say so when the contract fields differ from memberId.
      const hasMemberId = collected.some(row => row && typeof row === 'object' && Object.hasOwn(row, 'memberId'));
      const hasId = collected.some(row => row && typeof row === 'object' && Object.hasOwn(row, 'id'));
      const field = hasMemberId ? 'memberId' : hasId ? 'id' : null;
      const keys = field ? collected.map(row => String(getByPath(row, field) ?? '').trim()) : [];
      const missing = field ? keys.filter(key => !key).length : collected.length;
      const distinct = field ? new Set(keys.filter(Boolean)).size : 0;
      const duplicates = field ? collected.length - missing - distinct : 0;
      keyCheck = {
        field,
        rows: collected.length,
        distinct,
        missing,
        duplicates,
        ...(field && field !== 'memberId' ? { alternativeField: true } : {}),
      };
      // C4: a server-confirmed empty list stays complete; non-empty rows still need a real primary key.
      if (complete === true && collected.length > 0 && field === null) {
        complete = false;
        stopReason = 'member-key-missing';
      } else if (complete === true && collected.length > 0 && (missing > 0 || duplicates > 0)) {
        complete = false;
        stopReason = missing > 0 ? 'member-id-missing' : 'member-id-duplicated';
      }
    }

    const filtered = paginate.filter ? collected.filter(r => matchesFilter(r, paginate.filter)) : collected;
    let counts = null;
    if (paginate.countBy) {
      counts = {};
      for (const r of filtered) {
        const k = String(getByPath(r, paginate.countBy) ?? '(空)');
        counts[k] = (counts[k] || 0) + 1;
      }
    }

    let exportedFile = null;
    let exportSkipped = null;
    if (exportName) {
      if (complete !== true) {
        // C4: a partial or unproven page set must not be delivered as a complete list.
        exportSkipped = { reason: `数据未证明完整（${stopReason}），未导出文件，避免被当作完整名单。` };
      } else {
        const safeName = path.basename(String(exportName)).replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g, '_');
        const exportDir = path.join(ledger.stateDir, 'exports');
        fs.mkdirSync(exportDir, { recursive: true });
        exportedFile = path.join(exportDir, safeName.endsWith('.json') ? safeName : `${safeName}.json`);
        fs.writeFileSync(exportedFile, JSON.stringify({ identity: ctx.target, total: filtered.length, counts, complete, stopReason, rows: filtered }, null, 2), 'utf8');
      }
    }

    const sampleLimit = Number(maxItems ?? 10);
    const sample = sampleLimit > 0 ? filtered.slice(0, sampleLimit).map(r => projectRow(r, pickFields)) : [];
    const result = {
      ok: true,
      op: spec.opId || spec.routePath,
      identity: ctx.target,
      pageSize: size,
      pagesFetched,
      totalFetched: collected.length,
      totalMatched: filtered.length,
      serverTotal: total,
      complete,
      stopReason,
      ...(keyCheck ? { keyCheck } : {}),
      ...(counts ? { counts } : {}),
      ...(exportedFile ? { exportedFile } : {}),
      ...(exportSkipped ? { exportSkipped } : {}),
      sample,
    };
    if (complete === true) result.readReceiptId = ledger.recordReadReceipt({
      target: ctx.target, opId: spec.opId, routePath: spec.routePath, method: spec.method,
      encoding: spec.encoding, params, data: filtered,
    });
    const dataset = {
      rows: filtered,
      totalFetched: collected.length,
      totalMatched: filtered.length,
      pagesFetched,
      serverTotal: total,
      complete,
      stopReason,
      ...(keyCheck ? { keyCheck } : {}),
    };
    return { result, dataset };
  }

  const LOCAL_ACTIONS = new Set(['readTable', 'diff', 'deduplicate', 'groupBy', 'export']);
  // C1: plan/reference errors already name the failing step; everything else keeps its original code and payload.
  const STEP_REFERENCE_CODES = new Set([
    'STEP_REFERENCE_MISSING', 'STEP_REFERENCE_AMBIGUOUS', 'STEP_REFERENCE_ORDER', 'STEP_REFERENCE_INVALID',
    'STEP_ACTION_UNSUPPORTED', 'STEP_PLAN_INVALID',
  ]);
  const ADMIN_FIELDS = ['branchId', 'adminId'];
  const MMS_FIELDS = ['userId', 'memberId', 'offerId', 'companyId', 'level'];
  const IDENTITY_FIELDS = ['shId', ...ADMIN_FIELDS, ...MMS_FIELDS];

  function pickIdentityFields(source, fields = IDENTITY_FIELDS) {
    const out = {};
    if (!source) return out;
    for (const key of fields) {
      const value = source[key];
      if (value !== undefined && value !== null && String(value) !== '') out[key] = String(value);
    }
    return out;
  }

  function identityKey(target) {
    if (!target) return '';
    return JSON.stringify({ service: String(target.service || ''), ...pickIdentityFields(target) });
  }

  function describeIdentity(target) {
    if (!target) return '未确定身份';
    const parts = [`service=${target.service || 'admin'}`, `shId=${target.shId || '?'}`];
    if (target.chamberName) parts.push(`协会=${target.chamberName}`);
    if (target.branchId !== undefined) parts.push(`分会=${target.branchId}`);
    if (target.adminId) parts.push(`管理员=${target.adminId}`);
    if (target.userId) parts.push(`申请人=${target.userId}`);
    return parts.join(', ');
  }

  function identitySummary(target) {
    if (!target) return undefined;
    const out = { service: String(target.service || 'admin'), shId: String(target.shId || '') };
    for (const key of ['branchId', 'adminId', 'userId', 'chamberName']) {
      if (target[key] !== undefined && target[key] !== null && String(target[key]) !== '') out[key] = String(target[key]);
    }
    return out;
  }

  // C4: use only this service's selectors. First use inherits the original scope; explicit step fields win.
  function stepSelectors(service, memory, outer, step) {
    const first = !memory.shId;
    const scope = pickIdentityFields(first ? { ...outer, ...step } : step, ['shId', 'chamber']);
    if (scope.shId) scope.shId = scope.shId.trim();
    if (!first && !scope.shId && service !== 'super') {
      scope.shId = scope.chamber
        ? credStore.resolveAssociation({ chamber: scope.chamber, includeMms: service === 'mms' }).shId
        : memory.shId;
    }
    if (service === 'super' || service === 'super-admin-path') return scope;
    const role = service === 'mms' ? 'mms' : 'admin';
    const fields = role === 'mms' ? MMS_FIELDS : ADMIN_FIELDS;
    const sameOuter = memory.outerShId ? scope.shId === memory.outerShId
      : first && !(outer.chamber && step.chamber && outer.chamber !== step.chamber);
    const inherited = memory[role].get(scope.shId) ?? (sameOuter ? outer : null);
    return { ...scope, ...pickIdentityFields(inherited, fields), ...pickIdentityFields(step, fields) };
  }

  function provenanceForValue(value, meta, prevId) {
    const refs = templateReferences(value)
      .map(reference => ({ step: reference.prev ? prevId : reference.step }))
      .filter(reference => reference.step);
    if (!refs.length) {
      return { complete: null, identities: [], columns: [], steps: [], reason: '内联数据没有可核对的完整度来源' };
    }
    const sources = [...new Map(refs.map(reference => [reference.step, reference])).values()]
      .map(reference => ({ step: reference.step, meta: meta.get(reference.step) }))
      .filter(item => item.meta);
    if (!sources.length) return { complete: null, identities: [], columns: [], steps: [], reason: '引用的步骤没有完整度记录' };
    const complete = sources.every(item => item.meta.complete === true)
      ? true
      : sources.some(item => item.meta.complete === false) ? false : null;
    const identities = [];
    for (const item of sources) {
      if (!item.meta.identity) continue;
      const summary = identitySummary(item.meta.identity);
      if (!identities.some(existing => identityKey(existing) === identityKey(summary))) identities.push(summary);
    }
    const columns = [...new Set(sources.flatMap(item => item.meta.columns || []))];
    return {
      complete,
      identities,
      columns,
      steps: sources.map(item => item.step),
      reason: sources.map(item => `${item.step}:${item.meta.reason || (item.meta.complete === true ? '完整' : item.meta.complete === false ? '不完整' : '未知')}`).join('；'),
    };
  }

  // C1: dataset column names let a later export accept a header-only result without guessing.
  function datasetColumns(dataset) {
    const rows = Array.isArray(dataset) ? dataset
      : Array.isArray(dataset?.rows) ? dataset.rows
      : Array.isArray(dataset?.list) ? dataset.list
      : dataset && typeof dataset === 'object' ? [dataset] : [];
    const columns = new Set();
    for (const row of rows.slice(0, 20)) {
      if (!row || typeof row !== 'object') continue;
      for (const key of Object.keys(row)) if (!key.startsWith('__')) columns.add(key);
    }
    return [...columns];
  }

  function assertStepPlan(steps) {
    if (!Array.isArray(steps) || !steps.length) throw new Error('steps 必须是非空数组。');
    const names = new Set();
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (!step || typeof step !== 'object' || Array.isArray(step)) {
        throw Object.assign(new Error(`第 ${i + 1} 步必须是对象。`), { code: 'STEP_PLAN_INVALID' });
      }
      const id = step.as === undefined ? `s${i + 1}` : step.as;
      if (typeof id !== 'string' || !id.trim() || /[.\s]/.test(id)) {
        throw Object.assign(new Error(`第 ${i + 1} 步的 as 必须是不含句点和空白的非空名称。`), { code: 'STEP_PLAN_INVALID' });
      }
      if (names.has(id)) throw Object.assign(new Error(`步骤名「${id}」重复。`), { code: 'STEP_PLAN_INVALID' });
      const isLocal = step.action !== undefined;
      if (isLocal) {
        if (!LOCAL_ACTIONS.has(step.action)) throw Object.assign(new Error(`不支持本地步骤 action「${step.action}」。可用：${[...LOCAL_ACTIONS].join('、')}`), { code: 'STEP_ACTION_UNSUPPORTED' });
        if (step.op !== undefined || step.path !== undefined) throw Object.assign(new Error(`步骤「${id}」不能同时使用 action 与 op/path。`), { code: 'STEP_PLAN_INVALID' });
      } else if (!step.op && !step.path) {
        throw Object.assign(new Error(`步骤「${id}」需要 op、path 或 action。`), { code: 'STEP_PLAN_INVALID' });
      }
      for (const reference of templateReferences(step)) {
        if (reference.prev) continue;
        if (!reference.step) throw Object.assign(new Error(`步骤「${id}」的引用 ${reference.raw} 无法识别，只支持 $steps.<步骤名>、$find(steps.<步骤名>, …) 和 $prev。`), { code: 'STEP_REFERENCE_INVALID' });
        if (!names.has(reference.step)) throw Object.assign(new Error(`步骤「${id}」引用了未在它之前定义的步骤「${reference.step}」。`), { code: 'STEP_REFERENCE_ORDER' });
      }
      names.add(id);
    }
  }

  async function executeRead(args, chooseAssociation, defaultAssociation, signal) {
    if (Array.isArray(args.steps) && args.steps.length) {
      assertStepPlan(args.steps);
      const ctxBag = { steps: {}, prev: null };
      const meta = new Map();
      const summaries = [];
      const outerSelectors = { ...pickIdentityFields(args), ...(args.chamber ? { chamber: String(args.chamber) } : {}) };
      // C4: remember the confirmed association separately from each service identity.
      const memory = { shId: null, outerShId: outerSelectors.shId?.trim(), admin: new Map(), mms: new Map() };
      let prevId = null;
      for (let i = 0; i < args.steps.length; i++) {
        const st = args.steps[i];
        const id = st.as || `s${i + 1}`;
        signal?.throwIfAborted?.();
        try {
          const referenced = [...new Map(templateReferences(st)
            .map(reference => ({ step: reference.prev ? prevId : reference.step }))
            .filter(reference => reference.step)
            .map(reference => [reference.step, reference])).values()];
          if (st.action !== undefined) {
            const inputs = {};
            for (const argument of ['left', 'right', 'source']) {
              if (st[argument] !== undefined) inputs[argument] = provenanceForValue(st[argument], meta, prevId);
            }
            const resolved = resolveTemplateValue(st, ctxBag);
            const local = executeLocalStep(resolved, { stateDir: ledger.stateDir, signal, inputs });
            ctxBag.steps[id] = local.dataset;
            ctxBag.prev = local.dataset;
            const localMeta = local.meta || { complete: null, identities: [] };
            meta.set(id, {
              complete: localMeta.complete,
              identities: localMeta.identities || [],
              identity: localMeta.identities?.length === 1 ? localMeta.identities[0] : null,
              columns: localMeta.columns || [],
              reason: localMeta.complete === true ? '本地步骤已核对' : (localMeta.reason || '本地步骤完整度未知'),
              steps: [id],
            });
            prevId = id;
            const summary = { step: id, action: st.action, ...local.result };
            if (st.returnData === false) {
              delete summary.data;
              summary.saved = true;
            }
            summaries.push(summary);
            continue;
          }
          const explicitSelectors = { ...pickIdentityFields(st), ...(st.chamber ? { chamber: String(st.chamber) } : {}) };
          const checkIdentity = target => {
            for (const reference of referenced) {
              const source = meta.get(reference.step);
              if (!source?.identity) continue;
              if (identityKey(source.identity) !== identityKey(target)) {
                throw Object.assign(new Error(`步骤「${id}」引用了步骤「${reference.step}」的数据（${describeIdentity(source.identity)}），但本次请求目标是 ${describeIdentity(target)}。已在发出请求前停止，未跨身份发送数据。`), {
                  code: 'STEP_IDENTITY_MISMATCH',
                  referenceStep: reference.step,
                  sourceIdentity: identitySummary(source.identity),
                  targetIdentity: identitySummary(target),
                });
              }
            }
          };
          const resolvedParams = resolveTemplateValue(st.params || {}, ctxBag);
          const { chamber: _chamber, shId: _shId, branchId: _branchId, adminId: _adminId, userId: _userId,
            memberId: _memberId, offerId: _offerId, companyId: _companyId, level: _level, ...rest } = st;
          const { result: res, dataset } = await readSingle({
            ...rest,
            params: resolvedParams,
            _selectors: service => stepSelectors(service, memory, outerSelectors, explicitSelectors),
            _checkIdentity: checkIdentity,
          }, chooseAssociation, defaultAssociation, signal);
          // C4: record the confirmed association and the identity of the service that answered.
          const identity = res.identity || {};
          const identityService = String(identity.service || '');
          const identityShId = String(identity.shId ?? '').trim();
          if (identityShId) {
            memory.shId = identityShId;
            memory.outerShId ??= identityShId;
            if (identityService === 'mms') memory.mms.set(identityShId, identity);
            else if (identity.adminId !== undefined) memory.admin.set(identityShId, identity);
          }
          // C1: keep the full dataset in the pipeline context so pickFields on an earlier step never breaks downstream $steps references.
          ctxBag.steps[id] = dataset;
          ctxBag.prev = dataset;
          meta.set(id, {
            identity: res.identity,
            complete: st.paginate ? res.complete : null,
            columns: datasetColumns(dataset),
            reason: st.paginate
              ? `分页${res.complete === true ? '已取全' : res.complete === false ? '不完整' : '完整度未知'}（${res.stopReason}）`
              : '单次查询未分页，未证明全量',
            steps: [id],
          });
          prevId = id;
          const summary = { step: id, op: res.op, readReceiptId: res.readReceiptId, identity: identitySummary(res.identity) };
          if ('data' in res) {
            if (st.returnData === false) summary.saved = true;
            else summary.data = res.data;
          } else {
            Object.assign(summary, {
              complete: res.complete,
              stopReason: res.stopReason,
              pageSize: res.pageSize,
              pagesFetched: res.pagesFetched,
              serverTotal: res.serverTotal,
              totalFetched: res.totalFetched,
              totalMatched: res.totalMatched,
              ...(res.keyCheck ? { keyCheck: res.keyCheck } : {}),
            });
            if (st.returnData === false) summary.saved = true;
            else summary.sample = res.sample;
          }
          summaries.push(summary);
        } catch (err) {
          if (STEP_REFERENCE_CODES.has(err?.code)) throw err;
          if (err && typeof err === 'object') {
            err.step = id;
            err.message = `步骤「${id}」失败：${err.message || err}`;
            throw err;
          }
          throw err;
        }
      }
      return { ok: true, pipeline: summaries };
    }
    return (await readSingle(args, chooseAssociation, defaultAssociation, signal)).result;
  }

  // C1: workflows reuse the same private dataset path as steps without exposing raw rows to the model.
  async function executeReadDataset(args, chooseAssociation, defaultAssociation, signal) {
    if (Array.isArray(args?.steps) && args.steps.length) {
      throw Object.assign(new Error('executeReadDataset 只接受单次查询参数。'), { code: 'STEP_PLAN_INVALID' });
    }
    return readSingle(args || {}, chooseAssociation, defaultAssociation, signal);
  }

  // C4, C5, C6: write with the resolved identity, redact output, and block duplicate dispatch.
  async function executeWrite(request, chooseAssociation, defaultAssociation) {
    const {
      op, path: routePath, service, method, encoding, params: input = {}, query, files,
      chamber, shId, branchId, adminId, userId, memberId, offerId, companyId, level,
      idempotencyKey, snapshot, beforeReadId, restoreHint, reason, signal,
    } = request;
    const spec = resolveOperationSpec({ op, path: routePath, service, method, encoding });
    // C6: never allow SMS code or credential-issuing endpoints via xhy_write.
    assertNotInternalSecretPath(spec.routePath);
    const ctx = await resolveConfirmedContext({ service: spec.service, chamber, shId, branchId, adminId, userId, memberId, offerId, companyId, level, params: input }, chooseAssociation, defaultAssociation);
    // C4: a business parameter conflicting with the session selection must stop before snapshot reads or approval.
    if (ctx.authKind === 'admin') scopeAdminParams(input, ctx.session);
    let params = normalizeParams(spec.entry, structuredClone(input));
    if (/^\/superAdmin\/chamber\/getWxCode$/i.test(spec.routePath.replace(/\/+/g, '/').replace(/\/$/, ''))) {
      if (spec.opId !== 'super.chamber.getWxCode' || files) throw new Error('请用超管操作 super.chamber.getWxCode 生成页面二维码。');
      params = await bindMiniappCode({ executeRead, executeReadDataset }, request, params, ctx.target);
    }
    const fetchLive = async (liveOp, liveParams = {}) => {
      const liveSpec = resolveOperationSpec({ op: liveOp });
      assertNotInternalSecretPath(liveSpec.routePath);
      const liveUrlParams = resolveUrlParams(liveSpec, undefined, liveParams, ctx);
      return dispatchRaw({ ...liveSpec, params: liveParams, urlParams: liveUrlParams, ...ctx, signal });
    };
    const reservation = await verifyTarget({ spec, params, ctx, ledger, catalog, request, fetchLive });
    let dispatched = false;
    try {
      const urlParams = resolveUrlParams(spec, query, params, ctx);
      const secrets = sessionSecrets(ctx.session);
      const requestParams = urlParams ? { query: urlParams, body: params } : params;
      if (spec.multipartFieldsOnly && Object.keys(files || {}).length) {
        throw Object.assign(new Error('此接口通过 params 接收文本字段。请先上传文件，再传文件地址。'), { code: 'OP_CONFLICT' });
      }

      let beforeData = undefined;
      let snapshotSource = null;
      let snapshotRequest = null;

      const snapshotReceiptId = beforeReadId || reservation?.readReceiptId;
      if (snapshotReceiptId) {
        const receipt = ledger.getVerifiedReadReceipt(snapshotReceiptId, ctx.target);
        if (receipt) {
          beforeData = receipt.data;
          snapshotSource = `readReceipt:${receipt.readReceiptId}(${receipt.routePath})`;
          snapshotRequest = {
            service: receipt.target.service,
            method: receipt.method,
            encoding: receipt.encoding,
            path: receipt.routePath,
            params: receipt.params,
          };
        }
      }

      if (beforeData === undefined && snapshot) {
        const snapSpec = resolveOperationSpec({
          op: snapshot.op,
          path: snapshot.path || (!snapshot.op ? spec.entry?.snapshotPath : undefined),
          service: snapshot.service || (!snapshot.op ? spec.service : undefined),
          method: snapshot.method,
          encoding: snapshot.encoding,
        });
        if (snapSpec.effect === 'read' && snapSpec.routePath) {
          assertNotInternalSecretPath(snapSpec.routePath);
          const snapParams = snapshot?.params || {};
          try {
            const snapRes = await dispatchRaw({
              service: snapSpec.service,
              authKind: ctx.authKind,
              method: snapSpec.method,
              encoding: snapSpec.encoding,
              routePath: snapSpec.routePath,
              params: snapParams,
              session: ctx.session,
              consoleVersion: ctx.consoleVersion,
              expectedShId: ctx.expectedShId,
              onExpired: ctx.onExpired,
              target: ctx.target,
              signal,
              associationOnly: snapSpec.associationOnly,
            });
            beforeData = snapRes.data ?? null;
            snapshotSource = snapSpec.opId || snapSpec.routePath;
            snapshotRequest = {
              service: snapSpec.service,
              method: snapSpec.method,
              encoding: snapSpec.encoding,
              path: snapSpec.routePath,
              params: snapParams,
            };
          } catch (error) {
            if (['VERSION_REQUIRED', 'CONSOLE_VERSION_FETCH_FAILED', 'SESSION_CHANGED', 'ASSOCIATION_MISMATCH',
              'SESSION_EXPIRED', 'SUPER_EXPIRED'].includes(error.code) || signal?.aborted) throw error;
            beforeData = undefined;
          }
        }
      }

      if (beforeData === undefined) {
        beforeData = null;
        snapshotSource = 'metadata-only';
      }

      const capturedSnapshot = ledger.saveSnapshot({
        target: ctx.target,
        opId: spec.opId,
        routePath: spec.routePath,
        method: spec.method,
        encoding: spec.encoding,
        writeParams: params,
        snapshotSource,
        snapshotRequest,
        beforeData,
        restoreHint: restoreHint || spec.entry?.restoreHint,
        secrets,
        requestParams,
      });

      // C5: record write in persistent idempotency ledger BEFORE dispatch; block duplicates.
      const keyParams = urlParams ? {
        query: urlParams,
        body: Array.isArray(params) ? params : Object.fromEntries(Object.entries(params).filter(([name]) => !Object.hasOwn(urlParams, name))),
      } : params;
      const key = ledger.computeKey({
        idempotencyKey,
        service: spec.service,
        shId: ctx.target.shId,
        branchId: ctx.target.branchId,
        adminId: ctx.target.adminId,
        method: spec.method,
        path: spec.routePath,
        params: files ? { ...keyParams, _files: files } : keyParams,
      });
      const entry = ledger.beginWrite({
        key,
        isExplicitKey: Boolean(idempotencyKey),
        summary: redact(reason || spec.entry?.summary || spec.routePath, secrets, requestParams),
        target: ctx.target,
        opId: spec.opId,
        routePath: spec.routePath,
      });
      onEvent({ type: 'write:start', writeId: entry.writeId, op: spec.opId || spec.routePath, target: ctx.target });

      // C4, C5: invalidate stale read receipts and bump association-level mutation epoch across all admins/branches on dispatch, completion, and TRANSPORT_UNKNOWN.
      const assocTarget = { service: ctx.target.service, shId: ctx.target.shId };
      const effOpId = spec.opId || spec.entry?.id || '';
      const writeObjKeys = objectEpochKeys({ opId: effOpId, routePath: spec.routePath, target: ctx.target, params });
      const invalidate = effOpId === 'process.saveGroupUser' && params?.groupId !== undefined && String(params.groupId).trim() !== ''
        ? { target: assocTarget, routePath: '/process/groupDetail', matchParams: { id: String(params.groupId) } }
        : (effOpId === 'form.delete' || effOpId === 'form.deleteByFieldName')
          ? { target: assocTarget, routePath: '/form/pageWithAnswer' }
          : effOpId === 'user.manage.changeCompanyAdmin'
            ? { target: assocTarget, routePath: '/user/manage/getCompanyList' }
            : effOpId === 'chamber_admin.updateAdmin'
              ? { target: assocTarget, routePath: '/chamber_admin/adminList' }
              : (effOpId === 'infoApp.homeSlide.online' || effOpId === 'infoApp.homeSlide._id_.delete' || effOpId === 'infoApp.homeSlide.add' || effOpId === 'infoApp.homeSlide.update')
                ? { target: assocTarget, routePath: '/infoApp/homeSlide/list' }
                : null;

      try {
        // C4, C5, C12: resolve identity and reserve the original request before generating COS URLs.
        let media;
        if (spec.service === 'admin' && /^\/infoApp\/article\/(add|update)\/?$/.test(spec.routePath)) {
          ({ params, media } = await migrateArticleMedia(params, fetcher, (fileName, bytes, typeName) =>
            uploadBytes({ ctx, fileName, bytes, typeName, dispatchRaw, injectedCOS: COS }), signal));
        }
        if (writeObjKeys.length) ledger.bumpMutationEpoch(writeObjKeys);
        dispatched = true;
        const res = await dispatchRaw({ ...spec, params, urlParams, files, ...ctx, signal });
        ledger.finishWrite(key, { status: 'completed', snapshotId: capturedSnapshot?.snapshotId || null });
        if (writeObjKeys.length) ledger.bumpMutationEpoch(writeObjKeys);
        if (reservation) ledger.commitWriteReceipt({ ...reservation, invalidate });
        else {
          if (beforeReadId) ledger.consumeReadReceipt(beforeReadId);
          if (invalidate) ledger.invalidateReadReceipts(invalidate);
        }
        // C4: memberDepartApplyType.applyTypes is irreversible (may lazy-init defaults) yet returns authoritative depart-apply formIds; issue a verified receipt for formSourceReadId.
        const sourceReadReceiptId = effOpId === 'memberDepartApplyType.applyTypes'
          ? ledger.recordReadReceipt({
            target: ctx.target,
            opId: effOpId,
            routePath: spec.routePath,
            method: spec.method,
            encoding: spec.encoding,
            params,
            data: res.data ?? null,
          })
          : null;
        const sourceHandles = sourceReadReceiptId ? ledger.getReceiptHandles(sourceReadReceiptId).slice(0, 40) : [];
        onEvent({ type: 'write:done', writeId: entry.writeId, status: 'completed' });
        return {
          ok: true,
          writeId: entry.writeId,
          ...(media ? { media } : {}),
          ...(sourceReadReceiptId ? { readReceiptId: sourceReadReceiptId } : {}),
          ...(sourceHandles.length ? { handles: sourceHandles } : {}),
          op: spec.opId || spec.routePath,
          autonomous: true,
          ...(capturedSnapshot ? { snapshotId: capturedSnapshot.snapshotId, restoreHint: capturedSnapshot.restoreHint } : {}),
          identity: ctx.target,
          data: res.data ?? null,
        };
      } catch (err) {
        const status = err.code === 'TRANSPORT_UNKNOWN' ? 'unknown' : 'failed';
        ledger.finishWrite(key, { status, error: err.message });
        if (status === 'unknown' && writeObjKeys.length) ledger.bumpMutationEpoch(writeObjKeys);
        if (reservation) {
          if (status === 'unknown') ledger.commitWriteReceipt({ ...reservation, invalidate });
          else ledger.releaseWriteReceipt(reservation);
        } else if (status === 'unknown') {
          if (beforeReadId) ledger.consumeReadReceipt(beforeReadId);
          if (invalidate) ledger.invalidateReadReceipts(invalidate);
        }
        onEvent({ type: 'write:done', writeId: entry.writeId, status });
        throw err;
      }
    } catch (err) {
      if (!dispatched && reservation) ledger.releaseWriteReceipt(reservation);
      throw err;
    }
  }

  return { executeRead, executeReadDataset, executeWrite, dispatchRaw, verifyAdminOnline, resolveExecutionContext, resolveConfirmedContext };
}
