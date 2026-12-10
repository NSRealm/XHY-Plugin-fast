import fs from 'node:fs';
import path from 'node:path';
import { isHostApproved } from './approval.mjs';
import { parseLosslessJson, redact } from './dpapi.mjs';
import { buildSignedRequest, safePath, scopeAdminParams } from './sign.mjs';
import { DEFAULT_CONSOLE_VERSION, publicAdminIdentity, publicMmsIdentity } from './credentials.mjs';
import { withDefaultAssociation } from './workbench-sessions.mjs';
import { catalogRequestPath, pathMatchesEntry } from './catalog.mjs';

function getByPath(obj, dotPath) {
  if (!dotPath) return obj;
  return String(dotPath).split('.').reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);
}

function projectRow(row, pickFields) {
  if (!pickFields?.length || !row || typeof row !== 'object') return row;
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

function resolveTemplateValue(val, ctx) {
  if (typeof val === 'string' && val.startsWith('$')) {
    const expr = val.slice(1);
    const findMatch = expr.match(/^find\(([^,]+),([^,]+),([^,]+),([^)]+)\)$/);
    if (findMatch) {
      const [, arrPath, matchField, matchVal, extractField] = findMatch.map(s => s.trim());
      const arr = getByPath(ctx, arrPath);
      if (!Array.isArray(arr)) return undefined;
      const hit = arr.find(item => String(getByPath(item, matchField) ?? '') === matchVal) ||
        arr.find(item => String(getByPath(item, matchField) ?? '').includes(matchVal));
      return hit ? getByPath(hit, extractField) : undefined;
    }
    return getByPath(ctx, expr);
  }
  if (Array.isArray(val)) return val.map(v => resolveTemplateValue(v, ctx));
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      const rv = resolveTemplateValue(v, ctx);
      if (rv !== undefined) out[k] = rv;
    }
    return out;
  }
  return val;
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

// C8: keep discovery candidates outside the execution and approval path.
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

export function createHttpExecutor({ credStore, catalog, ledger, fetcher = fetch, onEvent = () => {} }) {
  // C4: unify outer target association with params.shId for super-admin endpoints before approval and network dispatch.
  function resolveExecutionContext({ service, chamber, shId, branchId, adminId, userId, memberId, offerId, companyId, level, params }) {
    if (service === 'super' || service === 'super-admin-path') {
      const session = credStore.loadSuperSession();
      let outerShId = shId !== undefined && shId !== null && String(shId).trim() !== '' ? String(shId).trim() : '';
      let chamberName = '';
      if (chamber) {
        const resolved = credStore.resolveAdminSession({ chamber, allowExpired: true });
        if (outerShId && outerShId !== resolved.session.shId) {
          throw Object.assign(new Error(`外层 chamber(${chamber}, shId=${resolved.session.shId}) 与 shId(${outerShId}) 不一致，已拦截。`), { code: 'ASSOCIATION_MISMATCH' });
        }
        outerShId = resolved.session.shId;
        chamberName = resolved.session.chamberName || '';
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
      const { session } = credStore.resolveMmsSession({ shId, userId, memberId, offerId, companyId, level });
      return {
        service,
        authKind: 'mms',
        session,
        target: { service: 'mms', ...publicMmsIdentity(session) },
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
      if (err.code !== 'ASSOCIATION_CONFIRMATION_REQUIRED' || typeof chooseAssociation !== 'function') throw err;
      const shId = await chooseAssociation(err);
      const selected = err.candidates.find(candidate => candidate.shId === shId);
      if (!selected) throw Object.assign(new Error('未确认目标协会，本次操作已停止。'), { code: 'USER_CANCELLED' });
      const context = resolveExecutionContext({ ...target, chamber: selected.chamberName, shId: selected.shId });
      // C4: reject conflicting business parameters before snapshot reads, write approval or registration.
      if (target.params) scopeAdminParams(target.params, context.session);
      return context;
    }
  }

  async function dispatchRaw({ service, authKind, method, encoding, routePath, params, urlParams, files, multipartFieldsOnly, session, consoleVersion, expectedShId, onExpired, timeoutMs = 45000, signal, internalUnredacted = false, associationOnly }) {
    // C4: a contract with association-wide scope must not answer a branch-scoped request.
    if (associationOnly && String(session.branchId) !== '0') {
      throw Object.assign(new Error('该接口只核实了总会查询范围，请选择总会会话。'), { code: 'ASSOCIATION_SCOPE_REQUIRED' });
    }
    const req = buildSignedRequest({ service, authKind, method, encoding, routePath, params, urlParams, files, multipartFieldsOnly, session, consoleVersion, expectedShId });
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
    if (Number(data.errno) === 496) {
      throw Object.assign(new Error('服务端要求更新前端版本号，请重新登录目标协会刷新凭证。'), { code: 'VERSION_REQUIRED' });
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

  // C4, C8: on carriers that can address /admin, also check its catalog before falling back to a raw request.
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
      pathEntry?.effect === 'read' && pathEntry.verified;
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

  // C4, C8: bind the operation's effect and request to its resolved path before network or approval.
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

  async function executeSingleRead({ op, path: routePath, service, method, encoding, params = {}, chamber, shId, branchId, adminId, userId, memberId, offerId, companyId, level, pickFields, maxItems, paginate, exportName }, chooseAssociation, defaultAssociation) {
    const spec = resolveOperationSpec({ op, path: routePath, service, method, encoding });
    // C6: never allow SMS code or credential-issuing endpoints via xhy_read.
    assertNotInternalSecretPath(spec.routePath);
    // C8: block non-read endpoints from executing via xhy_read.
    if (spec.effect !== 'read') {
      throw Object.assign(new Error(`操作「${spec.opId || spec.routePath}」属性为 ${spec.effect}，不属于已确认只读接口，请通过 xhy_write 执行。`), { code: 'NOT_READ_OPERATION' });
    }
    const ctx = await resolveConfirmedContext({ service: spec.service, chamber, shId, branchId, adminId, userId, memberId, offerId, companyId, level, params }, chooseAssociation, defaultAssociation);
    params = normalizeParams(spec.entry, params);

    if (!paginate) {
      const res = await dispatchRaw({ ...spec, params, ...ctx });
      let data = res.data ?? null;
      const readReceiptId = ledger.recordReadReceipt({
        target: ctx.target,
        opId: spec.opId,
        routePath: spec.routePath,
        method: spec.method,
        encoding: spec.encoding,
        params,
        data,
      });
      if (pickFields?.length) {
        if (Array.isArray(data)) data = data.map(r => projectRow(r, pickFields));
        else if (Array.isArray(data?.list)) data = { ...data, list: data.list.map(r => projectRow(r, pickFields)) };
      }
      if (maxItems && Array.isArray(data?.list) && data.list.length > maxItems) {
        data = { ...data, list: data.list.slice(0, maxItems), truncated: true, totalReturned: maxItems };
      } else if (maxItems && Array.isArray(data) && data.length > maxItems) {
        data = { items: data.slice(0, maxItems), total: data.length, truncated: true };
      }
      return { ok: true, op: spec.opId || spec.routePath, readReceiptId, identity: ctx.target, data };
    }

    const pageParam = paginate.pageParam || 'page';
    const sizeParam = paginate.sizeParam || 'size';
    const size = Math.max(1, Math.min(500, Number(paginate.size) || 200));
    const maxPages = Math.max(1, Math.min(200, Number(paginate.maxPages) || 100));
    const listPath = paginate.listPath || 'list';
    const totalPath = paginate.totalPath || 'count';
    const collected = [];
    let total = null;
    let pagesFetched = 0;

    for (let page = 1; page <= maxPages; page++) {
      const pageParams = { ...params, [pageParam]: page, [sizeParam]: size };
      const res = await dispatchRaw({ ...spec, params: pageParams, ...ctx });
      pagesFetched++;
      const rows = getByPath(res.data, listPath);
      if (total === null) {
        const t = getByPath(res.data, totalPath) ?? getByPath(res.data, 'total');
        if (Number.isFinite(Number(t))) total = Number(t);
      }
      if (!Array.isArray(rows) || !rows.length) break;
      collected.push(...rows);
      if (rows.length < size) break;
      if (total !== null && collected.length >= total) break;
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
    if (exportName) {
      const safeName = path.basename(String(exportName)).replace(/[^a-zA-Z0-9._\u4e00-\u9fa5-]/g, '_');
      const exportDir = path.join(ledger.stateDir, 'exports');
      fs.mkdirSync(exportDir, { recursive: true });
      exportedFile = path.join(exportDir, safeName.endsWith('.json') ? safeName : `${safeName}.json`);
      fs.writeFileSync(exportedFile, JSON.stringify({ identity: ctx.target, total: filtered.length, counts, rows: filtered }, null, 2), 'utf8');
    }

    const sampleLimit = Number(maxItems ?? 10);
    const sample = sampleLimit > 0 ? filtered.slice(0, sampleLimit).map(r => projectRow(r, pickFields)) : [];
    return {
      ok: true,
      op: spec.opId || spec.routePath,
      identity: ctx.target,
      pagesFetched,
      totalFetched: collected.length,
      totalMatched: filtered.length,
      serverTotal: total,
      ...(counts ? { counts } : {}),
      ...(exportedFile ? { exportedFile } : {}),
      sample,
    };
  }

  async function executeRead(args, chooseAssociation, defaultAssociation) {
    if (Array.isArray(args.steps) && args.steps.length) {
      const ctxBag = { steps: {}, prev: null };
      const summaries = [];
      for (let i = 0; i < args.steps.length; i++) {
        const st = args.steps[i];
        const id = st.as || `s${i + 1}`;
        const resolvedParams = resolveTemplateValue(st.params || {}, ctxBag);
        const res = await executeSingleRead({
          chamber: args.chamber,
          shId: args.shId,
          branchId: args.branchId,
          adminId: args.adminId,
          ...st,
          params: resolvedParams,
        }, chooseAssociation, defaultAssociation);
        ctxBag.steps[id] = res.data;
        ctxBag.prev = res.data;
        summaries.push({ step: id, op: res.op, readReceiptId: res.readReceiptId, ...(st.returnData === false ? { saved: true } : { data: res.data }) });
      }
      return { ok: true, pipeline: summaries };
    }
    return executeSingleRead(args, chooseAssociation, defaultAssociation);
  }

  // C4, C5, C6, C7, C8: unified write engine enforcing op binding, target consistency, idempotency, redaction, host-verified snapshot, and real DSH approval.
  async function executeWrite({
    op,
    path: routePath,
    service,
    method,
    encoding,
    params = {},
    query,
    files,
    chamber,
    shId,
    branchId,
    adminId,
    userId,
    memberId,
    offerId,
    companyId,
    level,
    idempotencyKey,
    snapshot,
    beforeReadId,
    restoreHint,
    reason,
    requestApproval,
    signal,
  }, chooseAssociation, defaultAssociation) {
    const spec = resolveOperationSpec({ op, path: routePath, service, method, encoding });
    // C6: never allow SMS code or credential-issuing endpoints via xhy_write.
    assertNotInternalSecretPath(spec.routePath);
    const ctx = await resolveConfirmedContext({ service: spec.service, chamber, shId, branchId, adminId, userId, memberId, offerId, companyId, level, params }, chooseAssociation, defaultAssociation);
    // C4: a business parameter conflicting with the session selection must stop before snapshot reads or approval.
    if (ctx.authKind === 'admin') scopeAdminParams(params, ctx.session);
    params = normalizeParams(spec.entry, params);
    const urlParams = resolveUrlParams(spec, query, params, ctx);
    const secrets = sessionSecrets(ctx.session);
    const requestParams = urlParams ? { query: urlParams, body: params } : params;
    if (spec.multipartFieldsOnly && Object.keys(files || {}).length) {
      throw Object.assign(new Error('此接口通过 params 接收文本字段。请先上传文件，再传文件地址。'), { code: 'OP_CONFLICT' });
    }

    let isReversible = spec.effect === 'reversible';
    let capturedSnapshot = null;

    if (isReversible) {
      // C7: autonomous reversible writes MUST obtain host-verified pre-change data (via live host read or host-issued readReceiptId bound to same identity).
      let beforeData = undefined;
      let snapshotSource = null;
      let snapshotRequest = null;

      if (beforeReadId) {
        const receipt = ledger.getVerifiedReadReceipt(beforeReadId, ctx.target);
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
          } catch {
            beforeData = undefined;
          }
        }
      }

      if (beforeData === undefined) {
        // C7, C8: without host-verified pre-change data, downgrade to requiring explicit human confirmation.
        isReversible = false;
      } else {
        capturedSnapshot = ledger.saveSnapshot({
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
        });
      }
    }

    // C8: irreversible or unconfirmed/unknown-reversibility writes MUST wait for explicit human confirmation.
    if (!isReversible) {
      const targetLabel = ctx.target.chamberName
        ? `${ctx.target.chamberName} (shId=${ctx.target.shId}, branchId=${ctx.target.branchId ?? '0'}, adminId=${ctx.target.adminId ?? ''})`
        : `shId=${ctx.target.shId || '超管'}`;
      const promptReason = [
        `操作类型: ${spec.effect === 'irreversible' ? '不可逆操作' : '未确认可逆性/无宿主核验改前快照'}`,
        `目标协会: ${targetLabel}`,
        `接口: ${spec.service} ${spec.method}(${spec.encoding}) ${spec.routePath}`,
        reason ? `业务说明: ${redact(reason, secrets, requestParams)}` : '',
        `参数摘要: ${JSON.stringify(redact(requestParams, secrets, requestParams)).slice(0, 600)}`,
      ].filter(Boolean).join('\n');

      if (typeof requestApproval !== 'function') {
        return {
          ok: false,
          approvalRequired: true,
          effect: spec.effect,
          message: '此操作属于不可逆或未确认可逆性操作，当前入口没有人工审批通道，已阻断，未发送请求。',
          summary: promptReason,
        };
      }
      const decision = await requestApproval({ reason: promptReason, signal });
      if (!isHostApproved(decision)) {
        return {
          ok: false,
          cancelled: true,
          effect: spec.effect,
          message: '技术支持未批准此次不可逆/未确认操作，已中止，未发送请求。',
        };
      }
    }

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

    try {
      const res = await dispatchRaw({ ...spec, params, urlParams, files, ...ctx });
      ledger.finishWrite(key, { status: 'completed', snapshotId: capturedSnapshot?.snapshotId || null });
      onEvent({ type: 'write:done', writeId: entry.writeId, status: 'completed' });
      return {
        ok: true,
        writeId: entry.writeId,
        op: spec.opId || spec.routePath,
        autonomous: isReversible,
        ...(capturedSnapshot ? { snapshotId: capturedSnapshot.snapshotId, restoreHint: capturedSnapshot.restoreHint } : {}),
        identity: ctx.target,
        data: res.data ?? null,
      };
    } catch (err) {
      const status = err.code === 'TRANSPORT_UNKNOWN' ? 'unknown' : 'failed';
      ledger.finishWrite(key, { status, error: err.message });
      onEvent({ type: 'write:done', writeId: entry.writeId, status });
      throw err;
    }
  }

  return { executeRead, executeWrite, dispatchRaw, resolveExecutionContext, resolveConfirmedContext };
}
