import fs from 'node:fs';
import path from 'node:path';
import { withDefaultAssociation } from './workbench-sessions.mjs';

// C1, C4: guarantee every tool return value is strictly lossless JSON (no undefined/NaN/Infinity/BigInt) and matches output.schema.
export function toLosslessJson(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map(v => (v === undefined ? null : toLosslessJson(v)));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      out[k] = toLosslessJson(v);
    }
    return out;
  }
  return String(value);
}

function compactText(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(toLosslessJson(value)) }];
}

export function isLocalPreview(args, value) {
  return value?.stage === 'local_preview' && ['workflow.site.local_preview', 'site.local_preview'].includes(args?.name);
}

// C6, C10: only read the full desktop and mobile screenshots inside the local draft.
export function localPreviewImageFiles(value, stateDir) {
  const root = path.join(stateDir, 'site-drafts');
  if (path.dirname(value.screenshotDir) !== root) return [];
  const files = [];
  for (const shot of value.screenshots || []) {
    if (shot.view !== 'full' || ![1440, 390].includes(shot.width)) continue;
    const file = path.join(value.screenshotDir, 'draft-' + shot.width + '-full.png');
    if (file === shot.path && fs.existsSync(file) && fs.realpathSync(file) === path.join(fs.realpathSync(root), path.basename(value.screenshotDir), path.basename(file))) files.push(file);
  }
  return files;
}

function findCatalog(catalog, requestIndex, { mode, domain, query, service, effect, limit, ops, catalogRev, includeDetails }, exec) {
  const keyword = query?.trim() || '';
  const hasFilters = service !== undefined || effect !== undefined || limit !== undefined;
  const hasSearch = (mode ? query !== undefined : Boolean(keyword)) || hasFilters;
  const hasDomain = domain !== undefined;
  const hasOps = ops !== undefined;

  if (includeDetails === true) {
    if (mode !== undefined || hasOps) return '用法：includeDetails 只用于按任务原话或筛选条件取紧凑候选；已知 ID 请用 ops 取详情，全库兜底请显式传 mode="index"。';
    if (!keyword && !hasDomain && service === undefined && effect === undefined) return '用法：includeDetails 需要配合业务原话 query，或至少一个 domain/service/effect 条件。';
    return catalog.compactCandidates({ query: keyword, domain, service, effect, limit: limit ?? 3 });
  }

  if (mode === 'details' || (!mode && hasOps)) {
    if (hasSearch || hasDomain || !Array.isArray(ops) || !ops.length || ops.some(id => typeof id !== 'string' || !id.trim())) {
      return '用法：详情请求传非空 ops 数组，可附 catalogRev。';
    }
    if (catalogRev !== undefined && catalogRev !== catalog.catalogRev) {
      return `目录版本已变更，当前 catalogRev=${catalog.catalogRev}。请重新读取所选域或重做原查询后核对操作 ID。`;
    }
    return catalog.details(ops);
  }

  if (mode === 'index') {
    if (hasSearch || hasDomain || hasOps || catalogRev !== undefined) return '用法：全库兜底单独传 mode="index"。';
    return requestIndex?.(exec) ?? `当前上下文未能完整载入协会易操作目录（${catalog.total} 项）。宿主的全文注入或核验不可用，可按域取表或跨域补查。`;
  }

  if (catalogRev !== undefined) return '用法：catalogRev 用于附带 ops 的详情请求。';
  if (mode === 'domain' || (!mode && hasDomain && !hasSearch)) {
    if (hasSearch || hasOps) return '用法：按域取全表只传 domain，可附 mode="domain"。筛选请省略 mode 并使用关键词或旧筛选参数。';
    return catalog.domainTable(domain) ?? `请选择一个实际域名。\n${catalog.overview()}`;
  }
  if (mode) return '用法：单传 domain 取全表，传 query 补查，传 ops 取详情，或显式传 mode="index"。';
  if (hasSearch) return catalog.candidates({ query: keyword, domain, service, effect, limit });
  return catalog.overview();
}

// C1: self-contained 5-tool surface with compact outputs and zero dependency on host source files or external docs.
export function createXhyTools({ catalog, credStore, authService, http, workflows, ledger, workbenchSessions, requestApproval, askUser, requestIndex, getAttachments }) {
  const outSpec = { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => compactText(v) };
  // C1, C10: only attach the two locally captured page images as DSH attachment references.
  function renderWorkflow(args, value) {
    if (!isLocalPreview(args, value)) return compactText(value);
    const { previewImageAttachments = [], ...summary } = value;
    const blocks = compactText(summary);
    for (const attachment of previewImageAttachments) {
      if (attachment?.attachmentId) blocks.push({ type: 'image', attachment });
    }
    return blocks;
  }
  const textSpec = { schema: { type: 'string' }, render: (_a, v) => compactText(v) };
  const wrapObj = fn => async (args, exec) => toLosslessJson(await fn(args, exec));
  const defaultAssociation = exec => workbenchSessions?.get(exec?.agent?.id);

  async function withPreviewAttachments(args, value) {
    if (!getAttachments || !isLocalPreview(args, value)) return value;
    const fallback = { ...value, previewImageWarning: '截图未能附加到会话。请用 read_image 查看 screenshots 中的桌面和手机全页截图，确认效果后再写入。' };
    try {
      const store = getAttachments();
      if (!store?.saveImages) return fallback;
      const files = localPreviewImageFiles(value, ledger.stateDir);
      if (!files.length) return fallback;
      const refs = await store.saveImages(files.map(file => ({ data: fs.readFileSync(file), mediaType: 'image/png', name: path.basename(file) })));
      if (refs.length !== files.length || refs.some(ref => !ref?.attachmentId)) return fallback;
      return { ...value, previewImageAttachments: refs };
    } catch {
      return fallback;
    }
  }

  // C4: reuse a human choice only for the same conflicting selectors within this tool call.
  function associationPicker(exec) {
    if (!askUser || !exec?.agent) return undefined;
    const choices = new Map();
    return async conflict => {
      exec.signal?.throwIfAborted?.();
      const { candidates } = conflict;
      const key = JSON.stringify([conflict.chamber, conflict.shId, candidates]);
      if (choices.has(key)) return choices.get(key);
      const options = candidates.map(({ chamberName, shId }) => ({ label: `${chamberName || '协会'}（编号 ${shId}）` }));
      const request = {
        agent: exec.agent,
        signal: exec.signal,
        questions: [{
          id: 'association', header: '确认目标协会', question: conflict.message,
          options: [...options, { label: '取消本次操作' }],
        }],
      };
      let result;
      try { result = await askUser(request); }
      catch (err) {
        if (err?.code === 'NO_PROVIDER') throw conflict;
        throw err;
      }
      exec.signal?.throwIfAborted?.();
      if (!result) throw conflict;
      const answer = result.answers?.find(item => item.id === 'association');
      const custom = answer?.custom?.trim();
      const label = answer?.selected?.length === 1 ? answer.selected[0] : '';
      const matching = candidates.filter((candidate, index) => custom
        ? [candidate.chamberName, candidate.shId, options[index].label].includes(custom)
        : options[index].label === label);
      if (matching.length !== 1) return undefined;
      choices.set(key, matching[0].shId);
      return matching[0].shId;
    };
  }

  return [
    {
      name: 'xhy_find',
      description: '选协会易接口或工作流。参数齐全的已知工作流直接执行；不知道操作时用任务原话 query 并传 includeDetails=true 取紧凑用法，需要时再用 ops 批量取详情；仍缺项按 domain 取全表，最后才显式传 mode="index"。无参看域概览。仅供发现的接口待核实，已迁移接口按替代 ID 取详情。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          domain: { type: 'string', description: '单独传一个概览中的准确域名取该域全表，例如 activity、member。与关键词或旧筛选参数同用时只限定候选范围。' },
          mode: { type: 'string', enum: ['domain', 'details', 'index'], description: 'domain 等价于单传 domain，details 等价于传 ops，index 显式请求全库兜底。' },
          ops: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 }, description: '从域表或候选中选出的准确操作 ID，也可直接填写已知 ID。' },
          catalogRev: { type: 'string', description: '选出 ops 时的目录版本，直接查已知 ID 可省略。' },
          query: { type: 'string', description: '补查用的业务原话、关键词或接口路径。仅传空白 query 等同无参。' },
          includeDetails: { type: 'boolean', description: '与任务原话 query 同用时返回紧凑候选契约（ID、用途、必要参数、用法、执行限制），默认展示 3 项。' },
          service: { type: 'string', enum: ['all', ...catalog.services], description: '候选服务过滤，默认 all。' },
          effect: { type: 'string', enum: ['all', 'read', 'write'], description: '候选读写过滤，默认 all。' },
          limit: { type: 'integer', minimum: 1, maximum: 15, description: '仅用于候选条数，默认 12（includeDetails 时默认 3）。' },
        },
      },
      output: textSpec,
      isParallelSafe: () => true,
      timeoutMs: 10000,
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        return findCatalog(catalog, requestIndex, args ?? {}, exec);
      },
    },
    {
      name: 'xhy_read',
      description: '执行协会易只读查询（支持传 chamber 协会名或 shId 自动绑定本机有效会话，无需先查会话列表）。支持单次查询、自动分页聚合(paginate，返回 complete/stopReason 证明是否取全)或多步只读串联(steps，远程步骤与本地表格步骤 readTable/diff/deduplicate/groupBy/export 可混合)。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          op: { type: 'string', description: 'xhy_find 返回的操作 ID（与 path 二选一）' },
          path: { type: 'string', description: '直接指定接口路径（如 /job/listV2 或 /user/memberList）' },
          service: { type: 'string', enum: ['admin', 'resource', 'inner-admin', 'external', 'cert-auto-node', 'super', 'super-admin-path', 'mms'], description: '可选，默认由目录自动匹配或 admin' },
          method: { type: 'string', enum: ['GET', 'POST'] },
          encoding: { type: 'string', enum: ['query', 'form', 'json'] },
          chamber: { type: 'string', description: '目标协会名称（自动匹配本机有效会话；若有多分会/多管理员会返回候选消歧）' },
          shId: { type: 'string', description: '目标协会数字 ID。普通后台同时收到不一致的协会名称与编号时，由用户选择目标协会。超管全局接口可省略。' },
          branchId: { type: 'string', description: '可选分会 ID（多身份消歧时指定）' },
          adminId: { type: 'string', description: '可选管理员 ID（多身份消歧时指定）' },
          userId: { type: 'string', description: '可选 MMS 申请人 userId' },
          params: { type: 'object', additionalProperties: true, description: '接口请求参数对象' },
          pickFields: { type: 'array', items: { type: 'string' }, description: '可选：仅保留指定字段以保持上下文干净（只影响返回样本，不影响后续步骤与导出）' },
          maxItems: { type: 'integer', minimum: 0, maximum: 200, description: '可选：限制返回样本条数；分页与本地步骤传 0 表示不返回样本' },
          paginate: {
            type: 'object',
            additionalProperties: true,
            description: '可选自动分页汇总：{ pageParam:"page", sizeParam:"size", size:200, maxPages:100, listPath:"list", totalPath:"count", countBy:"jobName", filter:{...} }。分页会按接口契约限制每页条数，并返回 complete(true/false/null) 与 stopReason。',
          },
          exportName: { type: 'string', description: '可选相对文件名（自动保存到本机 exports 目录，无需路径）' },
          steps: {
            type: 'array',
            items: { type: 'object', additionalProperties: true },
            description: '可选多步只读管道：远程步骤 { as, op/path, params, pickFields, maxItems, returnData } 或本地步骤 { as, action, ... }，action 支持 readTable(inputFile/sheet/headerRow)、diff(left/right/key/direction)、deduplicate(source/key)、groupBy(source/key)、export(source/columns/fileName)。后续步骤省略协会时继承已确认身份，引用其他身份的数据会在发请求前停止；diff/deduplicate/groupBy/export 只接受已证明完整的数据（分页 complete:true 或 readTable 整表），本地步骤默认不返回样本，可用 maxItems 打开。params 支持 "$steps.s1.xxx"、$find(steps.s1, name, 高级会员, id) 和 "$prev"。',
          },
        },
      },
      output: outSpec,
      isParallelSafe: () => true,
      timeoutMs: 120000,
      execute: wrapObj(async (args, exec) => {
        exec?.signal?.throwIfAborted?.();
        return http.executeRead(args || {}, associationPicker(exec), defaultAssociation(exec), exec?.signal);
      }),
    },
    {
      name: 'xhy_write',
      description: '执行协会易后台/超管/MMS 写操作（含任意已发现的冷门前端接口）。所有写操作执行前均自动落盘留存改前快照（可查到改前数据时存原始数据，否则存元数据快照），无需人工确认；内置防重入账本防止重复脏数据。新增、编辑文章时传入正文 HTML 和封面，params.sourceUrl 传源站文章完整地址用于解析相对路径。自动转存媒体到目标协会 COS，失败保留原链接，返回 media.uploaded、media.retained。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          op: { type: 'string', description: 'xhy_find 返回的操作 ID（与 path 二选一；传入 op 时不得与目录定义的路径/方法/编码冲突）' },
          path: { type: 'string', description: '接口路径（模板路径可传展开后的具体路径）' },
          service: { type: 'string', enum: ['admin', 'resource', 'inner-admin', 'external', 'cert-auto-node', 'super', 'super-admin-path', 'mms'] },
          method: { type: 'string', enum: ['GET', 'POST'] },
          encoding: { type: 'string', enum: ['query', 'form', 'json', 'multipart'] },
          chamber: { type: 'string', description: '目标协会名称' },
          shId: { type: 'string', description: '目标协会数字 ID。普通后台的协会名称与编号不一致时，由用户选择目标协会。' },
          branchId: { type: 'string' },
          adminId: { type: 'string' },
          userId: { type: 'string' },
          params: {
            anyOf: [{ type: 'object', additionalProperties: true }, { type: 'array', items: { type: 'object', additionalProperties: true } }],
            description: '按详情传文本字段或 JSON 请求体。',
          },
          query: { type: 'object', additionalProperties: true, description: '仅在详情列出 queryFields 时提供这些 URL 参数。' },
          files: { type: 'object', additionalProperties: true, description: '需要文件的 multipart 接口使用本地文件映射，例如 { file: "D:/data.xlsx" }（禁止传凭证或私钥路径）。' },
          idempotencyKey: { type: 'string', description: '可选业务幂等键，防止重复提交' },
          snapshot: { type: 'object', additionalProperties: true, description: '可选改前只读查询定义 { op/path, method, encoding, params }，宿主在写入前实时读取并留底' },
          beforeReadId: { type: 'string', description: '可选：刚才 xhy_read 返回的宿主只读回执 ID（rr_...），同身份可逆修改可直接复用为改前快照' },
          restoreHint: { type: 'string', description: '可选还原方式说明' },
          reason: { type: 'string', description: '向技术支持展示的一句话业务说明' },
        },
      },
      output: outSpec,
      isParallelSafe: () => false,
      timeoutMs: 180000,
      execute: wrapObj(async (args, exec) => {
        exec?.signal?.throwIfAborted?.();
        const approve = requestApproval && exec?.agent
          ? ({ reason, signal }) => requestApproval({ agent: exec.agent, toolName: 'xhy_write', callId: exec.callId, reason, signal })
          : undefined;
        return http.executeWrite({ ...(args || {}), requestApproval: approve, signal: exec?.signal }, associationPicker(exec), defaultAssociation(exec));
      }),
    },
    {
      name: 'xhy_auth',
      description: '管理本机协会后台、超管与 MMS 申请人会话凭证（绝不输出令牌或密码）。支持按关键词过滤会话(status)、在线核验(verify)、超管弹窗更新(prompt_super)、协会/MMS 可见窗口重登(login_admin/login_mms，滑块由人工亲手完成，通过后自动超管取码并保存)。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['status', 'verify', 'prompt_super', 'login_admin', 'login_mms', 'save_mobile'] },
          query: { type: 'string', description: 'status 时按协会名或 shId 模糊过滤，避免上下文灌水' },
          shId: { type: 'string' },
          chamber: { type: 'string', description: 'login_admin 时必填协会全称' },
          branchId: { type: 'string' },
          adminId: { type: 'string' },
          mobile: { type: 'string', description: '可选 11 位登录手机号（不同协会可传不同手机号）' },
          kind: { type: 'string', enum: ['all', 'admin', 'super', 'mms'], description: 'status 范围，默认 all' },
          includeExpired: { type: 'boolean', description: 'status 是否包含已过期会话，默认 false' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'status 最多返回条数，默认 10' },
        },
      },
      output: outSpec,
      isParallelSafe: args => args?.action === 'status' || args?.action === 'verify',
      timeoutMs: 660000,
      execute: wrapObj(async (args, exec) => {
        exec?.signal?.throwIfAborted?.();
        const a = args || {};
        if (a.action === 'status') {
          const kind = a.kind || 'all';
          const shId = a.shId || (!a.query && kind !== 'super' ? defaultAssociation(exec)?.shId : undefined);
          const out = {};
          if (kind === 'all' || kind === 'admin') {
            out.admin = credStore.listAdmin({ query: a.query, shId, includeExpired: a.includeExpired === true, limit: a.limit || 10 });
          }
          if (kind === 'all' || kind === 'super') out.super = credStore.superStatus();
          if (kind === 'all' || kind === 'mms') out.mms = credStore.listMms({ shId, includeExpired: a.includeExpired === true, limit: a.limit || 10 });
          return out;
        }
        if (a.action === 'verify') {
          const res = await http.executeRead({ op: 'chamber_admin.getAdminByUserId', chamber: a.chamber, shId: a.shId, branchId: a.branchId, adminId: a.adminId, params: {} }, associationPicker(exec), defaultAssociation(exec));
          return { ok: true, valid: true, identity: res.identity };
        }
        if (a.action === 'prompt_super') {
          const saved = authService.updateSuperSession();
          return { ok: true, message: '超管凭证已加密保存。', ...saved };
        }
        if (a.action === 'save_mobile') {
          if (a.shId) return { ok: true, shId: a.shId, maskedMobile: credStore.saveChamberMobile(a.shId, a.mobile) };
          return { ok: true, maskedMobile: credStore.saveDefaultMobile(a.mobile) };
        }
        if (a.action === 'login_admin') {
          const { chamber, shId, branchId, adminId, mobile } = withDefaultAssociation(a, defaultAssociation(exec), 'admin');
          return authService.loginAdmin({ chamber, shId, branchId, adminId, mobile });
        }
        if (a.action === 'login_mms') {
          return authService.loginMms({ shId: a.shId || defaultAssociation(exec)?.shId, mobile: a.mobile });
        }
        throw new Error(`不支持的认证动作：${a.action}`);
      }),
    },
    {
      name: 'xhy_workflow',
      description: '执行高频多步组合工作流：workflow.member.reconcile（会员名单核对：读本地名单表，按协会字段定义与全量在册会员一次比对出已匹配/未找到/待复核，并生成遮盖证件号与手机号的本地明细表；当前仅个人会员）、workflow.member.stats（一键按等级/分支统计会员人数）、workflow.site.inspect（官网搭建盘点与 view="design" 紧凑设计投影）、workflow.site.local_preview（建站必先用，原参数传 modules 或单模块 html / 公共 section，自绘 SVG、只读本地预览、看图精修复拍），workflow.site.compose_apply（整页写入，须提供最新 localPreviewId 和 visualReview，单模块和公共配置同样适用）、workflow.site.public_update（官网公共配置/导航安全更新与回查）、workflow.site.custom_module_save（官网单个自定义动态模块 showType=100 模板校验、正文上传与保存回查）、workflow.site.preview（官网首页/内页多视口截图与 P0/P1 体检）、workflow.ssl.deploy（官网SSL校验与部署）、workflow.cos.upload（COS文件上传）、workflow.article.convert（微信文章离线转换）、workflow.wechat.crawl（公众号文章抓取，--push-articles 自动转存媒体，失败保留原链接）、workflow.snapshot.list / workflow.snapshot.restore（查看与还原改前快照，含整页基线复合还原）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: { type: 'string', description: '工作流 ID（如 workflow.member.stats、workflow.ssl.deploy、workflow.snapshot.list、workflow.snapshot.restore）' },
          params: { type: 'object', additionalProperties: true, description: '工作流参数对象' },
        },
      },
      output: { ...outSpec, render: renderWorkflow },
      isParallelSafe: args => ['workflow.member.stats', 'member.stats', 'workflow.member.reconcile', 'member.reconcile', 'workflow.snapshot.list', 'snapshot.list', 'workflow.article.convert', 'article.convert', 'workflow.site.inspect', 'site.inspect', 'workflow.site.preview', 'site.preview'].includes(args?.name),
      timeoutMs: 300000,
      execute: wrapObj(async (args, exec) => {
        exec?.signal?.throwIfAborted?.();
        const approve = requestApproval && exec?.agent
          ? ({ reason, signal }) => requestApproval({ agent: exec.agent, toolName: 'xhy_workflow', callId: exec.callId, reason, signal })
          : undefined;
        const value = await workflows.run({ name: args.name, params: args.params || {}, requestApproval: approve, signal: exec?.signal, defaultAssociation: defaultAssociation(exec) }, associationPicker(exec));
        return withPreviewAttachments(args, value);
      }),
    },
  ];
}
