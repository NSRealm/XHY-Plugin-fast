import fs from 'node:fs';
import path from 'node:path';
import { withDefaultAssociation } from './workbench-sessions.mjs';
import { webServices } from './platform/index.mjs';
import { findMiniappPages } from './miniapp-pages.mjs';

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

export function isCodePreview(args, value) {
  return value?.generated === true && ['workflow.miniapp.generate_qrcode', 'miniapp.generate_qrcode'].includes(args?.name);
}

// C6, C16: attach only the image stored by this code generation, in the plugin's own directory.
export function workflowImages(args, value, stateDir) {
  if (isLocalPreview(args, value)) return localPreviewImageFiles(value, stateDir).map(file => ({ file, mediaType: 'image/png' }));
  if (!isCodePreview(args, value) || !value.imageFile || !/^w_[a-z0-9_]+$/.test(value.writeId)) return [];
  const ext = path.extname(value.imageFile);
  const file = path.join(stateDir, 'miniapp-codes', value.writeId + ext);
  if (!['.jpg', '.png'].includes(ext) || file !== value.imageFile || !fs.existsSync(file)
    || fs.realpathSync(file) !== path.join(fs.realpathSync(stateDir), 'miniapp-codes', path.basename(file))) return [];
  return [{ file, mediaType: ext === '.jpg' ? 'image/jpeg' : 'image/png' }];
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

function findCatalog(catalog, requestIndex, { mode, domain, query, service, effect, page, entity, action, channel, limit, offset, entryMode, entryGroup, ops, catalogRev, includeDetails }, exec) {
  // C1: PTC 不支持 minItems 和 minLength，入口仍校验非空的操作 ID。
  if (ops !== undefined && (!Array.isArray(ops) || !ops.length || ops.some(id => typeof id !== 'string' || !id.trim()))) {
    return '用法：详情请求传非空 ops 数组，可附 catalogRev。';
  }
  if (mode === 'miniapp') return JSON.stringify(findMiniappPages({ query: query || page, limit, offset, entryMode, entryGroup }));
  if (entryMode || entryGroup) return 'entryMode 和 entryGroup 仅用于 mode="miniapp" 筛选小程序页面。';
  if (offset !== undefined) return 'offset 仅用于 mode="miniapp" 分页浏览小程序页面。';
  const keyword = query?.trim() || '';
  const hasFilters = service !== undefined || effect !== undefined || page !== undefined || entity !== undefined || action !== undefined || channel !== undefined || limit !== undefined;
  const hasSearch = (mode ? query !== undefined : Boolean(keyword)) || hasFilters;
  const hasDomain = domain !== undefined;
  const hasOps = ops !== undefined;

  if (mode === 'pages') {
    if (hasDomain || hasOps || query !== undefined || service !== undefined || effect !== undefined || entity !== undefined || action !== undefined || channel !== undefined || limit !== undefined || catalogRev !== undefined || includeDetails !== undefined) {
      return '用法：按后台菜单/页面浏览传 mode="pages"，可选附 page 筛选页面名称。';
    }
    return catalog.pagesTable(page || '');
  }

  if (includeDetails === true) {
    if (mode !== undefined || hasOps) return '用法：includeDetails 只用于按任务原话或筛选条件取紧凑候选；已知 ID 请用 ops 取详情，全库兜底请显式传 mode="index"。';
    if (!keyword && !hasDomain && service === undefined && effect === undefined && page === undefined && entity === undefined && action === undefined && channel === undefined) return '用法：includeDetails 需要配合业务原话 query，或至少一个 domain/page/entity/action/channel/service/effect 条件。';
    return catalog.compactCandidates({ query: keyword, domain, service, effect, page, entity, action, channel, limit: limit ?? 3 });
  }

  if (mode === 'details' || (!mode && hasOps)) {
    if (hasSearch || hasDomain || !hasOps) {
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
  if (mode) return '用法：单传 domain 取全表，mode="pages" 按后台菜单页浏览，传 query/page/entity/action 补查，传 ops 取详情，或显式传 mode="index"。';
  if (hasSearch) return catalog.candidates({ query: keyword, domain, service, effect, page, entity, action, channel, limit });
  return catalog.overview();
}

// C1: self-contained 5-tool surface with compact outputs and zero dependency on host source files or external docs.
export function createXhyTools({ linuxWeb = false, catalog, credStore, authService, http, workflows, ledger, workbenchSessions, requestApproval, askUser, requestIndex, getAttachments, dialogWindowFor, allowSuperPrompt = true, mcpSchema = false }) {
  // C1: Harness 的 PTC 只识别部分 JSON Schema。两种入口都在执行前检查范围，MCP 仍声明上下限。
  function integerOption(name, minimum, maximum, description) {
    const range = maximum === undefined ? `不小于 ${minimum}` : `${minimum} 至 ${maximum}`;
    return {
      schema: {
        type: 'integer', description: `${description}，取值为${range}的整数。`,
        ...(mcpSchema && { minimum, ...(maximum !== undefined && { maximum }) }),
      },
      check(args) {
        const value = args?.[name];
        if (value !== undefined && (!Number.isInteger(value) || value < minimum || (maximum !== undefined && value > maximum))) {
          throw new RangeError(`${name} 必须是${range}的整数。`);
        }
      },
    };
  }
  const findOffset = integerOption('offset', 0, undefined, '仅供 mode="miniapp" 按 nextOffset 继续浏览');
  const findLimit = integerOption('limit', 1, 15, '候选条数，默认 12（includeDetails 时默认 3，小程序页面默认 8）');
  const readMaxItems = integerOption('maxItems', 0, 200, '返回样本条数，分页与本地步骤传 0 表示不返回样本');
  const authLimit = integerOption('limit', 1, 50, 'status 最多返回条数，默认 10');
  const outSpec = { schema: { type: 'object', additionalProperties: true }, render: (_a, v) => compactText(v) };
  // C1, C10: only attach the two locally captured page images as DSH attachment references.
  function renderWorkflow(args, value) {
    if (!isLocalPreview(args, value) && !isCodePreview(args, value)) return compactText(value);
    const { previewImageAttachments = [], ...summary } = value;
    const blocks = compactText(summary);
    for (const attachment of previewImageAttachments) {
      if (attachment?.attachmentId) blocks.push({ type: 'image', attachment });
    }
    return blocks;
  }
  const textSpec = { schema: { type: 'string' }, render: (_a, v) => compactText(v) };
  // C26, C29: a read or workflow may need to renew the super session deep inside a request.
  const wrapObj = fn => async (args, exec) => {
    const run = () => fn(args, exec);
    return toLosslessJson(await (authService?.withDialog && dialogWindowFor
      ? authService.withDialog({ windowId: dialogWindowFor(exec?.agent), signal: exec?.signal }, run)
      : run()));
  };
  const defaultAssociation = exec => workbenchSessions?.get(exec?.agent?.id);

  async function withPreviewAttachments(args, value) {
    if (!getAttachments || (!isLocalPreview(args, value) && !isCodePreview(args, value))) return value;
    const fallback = { ...value, previewImageWarning: isCodePreview(args, value) ? '请通过图片文件或链接查看小程序码。' : '截图未能附加到会话。请用 read_image 查看 screenshots 中的桌面和手机全页截图，确认效果后再写入。' };
    try {
      const store = getAttachments();
      if (!store?.saveImages) return fallback;
      const files = workflowImages(args, value, ledger.stateDir);
      if (!files.length) return fallback;
      const refs = await store.saveImages(files.map(({ file, mediaType }) => ({ data: fs.readFileSync(file), mediaType, name: path.basename(file) })));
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

  const services = linuxWeb ? [...webServices] : ['admin', 'resource', 'inner-admin', 'external', 'cert-auto-node', 'super', 'super-admin-path', 'mms'];
  const actions = ['status', 'verify', ...(allowSuperPrompt ? ['prompt_super'] : []),
    ...(linuxWeb ? ['login_admin'] : ['open_admin', 'login_admin', 'login_mms']), 'save_mobile'];
  return [
    {
      name: 'xhy_find',
      description: '选协会易接口或工作流。参数齐全的已知工作流直接执行；不知道操作时用任务原话 query 并传 includeDetails=true 取紧凑用法，需要时再用 ops 批量取详情；仍缺项按 domain 取全表，最后才显式传 mode="index"。无参看域概览。字段池按 fieldGuide 区分源字段与业务表单引用，删除前先只读核对影响范围。后端未匹配入口按 frontendUsage 与 alternative 核对，不套用其他业务同名接口。仅供发现的接口待核实，已迁移接口按替代 ID 取详情。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          domain: { type: 'string', description: '单独传一个概览中的准确域名取该域全表，例如 activity、member、expert、training、exam、approval、message。与关键词或筛选参数同用时只限定候选范围。' },
          mode: { type: 'string', enum: ['domain', 'pages', 'miniapp', 'details', 'index'], description: 'miniapp 离线查询小程序页面路径与参数，可传 query 名称、编号或路径。pages 浏览后台菜单，domain 取域全表，details 等价于 ops，index 显式请求全库兜底。' },
          offset: findOffset.schema,
          entryGroup: { type: 'string', enum: ['observed', 'unobserved', 'added'], description: 'miniapp 复核批次，observed 为原有参数的 193 页，unobserved 为原空表的 95 页，added 为新增的会议议事和证书申请记录页。' },
          entryMode: { type: 'string', enum: ['reviewed', 'no_params', 'optional', 'required', 'context', 'special', 'relay', 'placeholder'],
            description: 'miniapp 按入口筛选。依次为全部核对页、无需参数、有可选参数、需要参数、依赖前序流程、专用扫码、中转、占位。默认检索 290 页。' },
          ops: {
            type: 'array', ...(mcpSchema && { minItems: 1 }),
            items: { type: 'string', ...(mcpSchema && { minLength: 1 }) },
            description: '至少一个非空的操作 ID，可从域表、页面树或候选中选择，也可直接填写已知 ID。',
          },
          catalogRev: { type: 'string', description: '选出 ops 时的目录版本，直接查已知 ID 可省略。' },
          query: { type: 'string', description: '补查用的业务原话、口语描述、关键词或接口路径。仅传空白 query 等同无参。' },
          page: { type: 'string', description: '可选：按协会后台真实菜单/页面名称定位（如「会员管理/会员列表」「项目申报记录」「管理账号」），把候选范围直接收窄到该页面实际调用的接口。' },
          entity: { type: 'string', description: '可选：按规范业务对象筛选（如 company_admin、assoc_admin、approval_group、activity_signup_fee、miniapp_carousel、web_carousel、member_cert、declaration_expert 等，或传中文对象名）。' },
          action: { type: 'string', enum: ['read', 'create', 'update', 'delete', 'status', 'audit', 'import', 'export', 'notify', 'sort', 'template', 'submit'], description: '可选：按经核实的操作方向硬过滤。' },
          channel: { type: 'string', enum: ['miniapp', 'web'], description: '可选：按投放/展示渠道硬过滤（miniapp=小程序，web=官网）。' },
          includeDetails: { type: 'boolean', description: '与任务原话 query 或结构化筛选条件同用时返回紧凑候选契约（含 ID、用途、必要参数、易混区分 distinguishFrom、writeCheck 与执行限制），默认展示 3 项。' },
          service: { type: 'string', enum: ['all', ...catalog.services], description: '候选服务过滤，默认 all。' },
          effect: { type: 'string', enum: ['all', 'read', 'write'], description: '候选读写过滤，默认 all。' },
          limit: findLimit.schema,
        },
      },
      output: textSpec,
      isParallelSafe: () => true,
      timeoutMs: 10000,
      async execute(args, exec) {
        exec?.signal?.throwIfAborted?.();
        findOffset.check(args);
        findLimit.check(args);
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
          service: { type: 'string', enum: services, description: '可选，默认由目录自动匹配或 admin' },
          method: { type: 'string', enum: ['GET', 'POST'] },
          encoding: { type: 'string', enum: ['query', 'form', 'json'] },
          chamber: { type: 'string', description: '目标协会名称（自动匹配本机有效会话；若有多分会/多管理员会返回候选消歧）' },
          shId: { type: 'string', description: '目标协会数字 ID。普通后台同时收到不一致的协会名称与编号时，由用户选择目标协会。超管全局接口可省略。' },
          branchId: { type: 'string', description: '可选分会 ID（多身份消歧时指定）' },
          adminId: { type: 'string', description: '可选管理员 ID（多身份消歧时指定）' },
          ...(!linuxWeb && { userId: { type: 'string', description: '可选 MMS 申请人 userId' } }),
          params: { type: 'object', additionalProperties: true, description: '接口请求参数对象' },
          pickFields: { type: 'array', items: { type: 'string' }, description: '可选：仅保留指定字段以保持上下文干净（只影响返回样本，不影响后续步骤与导出）' },
          maxItems: readMaxItems.schema,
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
        readMaxItems.check(args);
        return http.executeRead(args || {}, associationPicker(exec), defaultAssociation(exec), exec?.signal);
      }),
    },
    {
      name: 'xhy_write',
      description: (linuxWeb ? '执行协会易后台/超管' : '执行协会易后台/超管/MMS') + ' 写操作（含任意已发现的冷门前端接口）。所有写操作执行前均自动落盘留存改前快照（可查到改前数据时存原始数据，否则存元数据快照），内置防重入账本防止重复脏数据。删除、颁发证书及修改已有审批组须按 xhy_find 的 writeCheck 提供原始任务和相应查询回执，核对影响后由宿主确认。新增、编辑文章时传入正文 HTML 和封面，params.sourceUrl 传源站文章完整地址用于解析相对路径。自动转存媒体到目标协会 COS，失败保留原链接，返回 media.uploaded、media.retained。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          op: { type: 'string', description: 'xhy_find 返回的操作 ID（与 path 二选一；传入 op 时不得与目录定义的路径/方法/编码冲突）' },
          path: { type: 'string', description: '接口路径（模板路径可传展开后的具体路径）' },
          service: { type: 'string', enum: services },
          method: { type: 'string', enum: ['GET', 'POST'] },
          encoding: { type: 'string', enum: ['query', 'form', 'json', 'multipart'] },
          chamber: { type: 'string', description: '目标协会名称' },
          shId: { type: 'string', description: '目标协会数字 ID。普通后台的协会名称与编号不一致时，由用户选择目标协会。' },
          branchId: { type: 'string' },
          adminId: { type: 'string' },
          userId: { type: 'string' },
          params: {
            oneOf: [{ type: 'object', additionalProperties: true }, { type: 'array', items: { type: 'object', additionalProperties: true } }],
            description: '按接口详情传参数对象，批量请求体可传对象数组。',
          },
          query: { type: 'object', additionalProperties: true, description: '仅在详情列出 queryFields 时提供这些 URL 参数。' },
          files: { type: 'object', additionalProperties: true, description: '需要文件的 multipart 接口使用本地文件映射，例如 { file: "D:/data.xlsx" }（禁止传凭证或私钥路径）。' },
          idempotencyKey: { type: 'string', description: '可选业务幂等键，防止重复提交' },
          snapshot: { type: 'object', additionalProperties: true, description: '可选改前只读查询定义 { op/path, method, encoding, params }，宿主在写入前实时读取并留底' },
          task: { type: 'string', description: '删除、颁发证书或修改已有审批组时传本次业务任务原话，检查影响时不得执行。' },
          configReadId: { type: 'string', description: '按 ID 删除表单字段时必传同身份 chamberConfig.formConfig 回执。' },
          formSourceReadId: { type: 'string', description: '删除动态业务表单（入会申请、活动报名、项目申报等）字段时必传对应来源接口（如 user_apply_config.applyTypes、activity._id_.detailV3）的同身份查询回执，用于核验 formId 归属。' },
          poolReadId: { type: 'string', description: '删除业务表单中指定来源字段池的引用字段时必传该源池的 form.pageWithAnswer 回执，用于核验目标字段 refId 归属。' },
          personReadId: { type: 'string', description: '更换单位管理员（user.manage.changeCompanyAdmin）时必传同身份人员查询回执（user.findMemberUsers(type!=2) / user.getMemberUsers / user.manage.getPersonList / user.memberList），用于核验真实 userId。' },
          targetHandle: { type: 'string', description: '可选：xhy_read 返回的带类型对象句柄（h:rr_...:<kind>:<key>），用于强类型绑定目标对象并自动校验类型、编号与跨实例版本。' },
          personHandle: { type: 'string', description: '可选：更换单位管理员时传 xhy_read 返回的 person_user / assoc_admin 句柄（拒绝 member 句柄）。' },
          intentSpec: { type: 'object', additionalProperties: true, description: '可选结构化操作声明：{ scope:"single_form"|"global_pool", channel:"miniapp_home"|"miniapp_activity"|"web_home"|"web_view_carousel", direction:"online"|"offline"|"delete"|"grant"|"revoke_partial"|"revoke_all", keepBranches, removeBranches, applyType:"expert"|"offer" }，与底层参数和线上状态做确定性交叉核对。' },
          poolKey: { type: 'string', enum: ['memberPool','userPool','companyPool'], description: '删除源池字段时必传。' },
          formId: { type: 'string', description: '仅删除业务表单引用时传目标业务表单 ID。' },
          beforeReadId: { type: 'string', description: '按 writeCheck 要求提供。刚才 xhy_read 返回的宿主只读回执 ID（rr_...），同身份可逆修改可直接复用为改前快照' },
          restoreHint: { type: 'string', description: '可选还原方式说明' },
          reason: { type: 'string', description: '向技术支持展示的一句话业务说明' },
        },
      },
      output: outSpec,
      isParallelSafe: () => false,
      timeoutMs: 180000,
      execute: wrapObj(async (args, exec) => {
        exec?.signal?.throwIfAborted?.();
        // C1, C5: 单条和批量请求只接收声明的对象或对象数组。
        const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
        const params = args?.params;
        if (params !== undefined && !(Array.isArray(params) ? params.every(isObject) : isObject(params))) {
          throw new TypeError('params 必须是参数对象或对象数组。');
        }
        const approve = requestApproval && exec?.agent
          ? ({ reason, signal }) => requestApproval({ agent: exec.agent, toolName: 'xhy_write', callId: exec.callId, reason, signal })
          : undefined;
        return http.executeWrite({ ...(args || {}), requestApproval: approve, signal: exec?.signal }, associationPicker(exec), defaultAssociation(exec));
      }),
    },
    {
      name: 'xhy_auth',
      description: linuxWeb ? '管理服务器上本人的协会和超管凭证。status 查询，verify 核验，prompt_super 在原网页更新超管凭证，login_admin 登录指定协会。登录自动尝试一次滑块验证，仍未通过或需要人工验证时停止，不重复尝试，不在对话索取密码或凭证。' : '管理本机协会后台、超管与 MMS 申请人会话凭证（绝不输出令牌或密码）。支持按关键词过滤会话(status)、在线核验(verify)、' + (allowSuperPrompt ? '在 Harness 弹窗登录超管账号或粘贴凭证(prompt_super，账号登录自动尝试滑块验证，未通过时在 Chrome 窗口人工完成，禁止在对话中索取密码或凭证)、' : '') + '用已保存会话打开或切回协会后台(open_admin)、协会/MMS 可见窗口重登(login_admin/login_mms；login_admin 自动尝试滑块，未通过时人工完成，通过后自动超管取码并保存)。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { type: 'string', enum: actions },
          query: { type: 'string', description: 'status 时按协会名或 shId 模糊过滤，避免上下文灌水' },
          shId: { type: 'string' },
          chamber: { type: 'string', description: 'login_admin 时必填协会全称' },
          branchId: { type: 'string' },
          adminId: { type: 'string' },
          mobile: { type: 'string', description: '可选 11 位登录手机号（不同协会可传不同手机号）' },
          kind: { type: 'string', enum: linuxWeb ? ['all', 'admin', 'super'] : ['all', 'admin', 'super', 'mms'], description: 'status 范围，默认 all' },
          includeExpired: { type: 'boolean', description: 'status 是否包含已过期会话，默认 false' },
          limit: authLimit.schema,
        },
      },
      output: outSpec,
      isParallelSafe: args => args?.action === 'status' || args?.action === 'verify',
      timeoutMs: 660000,
      execute: wrapObj(async (args, exec) => {
        exec?.signal?.throwIfAborted?.();
        authLimit.check(args);
        const a = args || {};
        if (linuxWeb && (!actions.includes(a.action) || a.kind === 'mms')) throw new Error('Linux Web 不支持该认证操作。');
        if (a.action === 'status') {
          const kind = a.kind || 'all';
          const shId = a.shId || (!a.query && kind !== 'super' ? defaultAssociation(exec)?.shId : undefined);
          const out = {};
          if (kind === 'all' || kind === 'admin') {
            out.admin = credStore.listAdmin({ query: a.query, shId, includeExpired: a.includeExpired === true, limit: a.limit || 10 });
          }
          if (kind === 'all' || kind === 'super') out.super = credStore.superStatus();
          if (!linuxWeb && (kind === 'all' || kind === 'mms')) out.mms = credStore.listMms({ shId, includeExpired: a.includeExpired === true, limit: a.limit || 10 });
          return out;
        }
        if (a.action === 'verify') {
          const ctx = await http.resolveConfirmedContext({ service: 'admin', chamber: a.chamber, shId: a.shId, branchId: a.branchId, adminId: a.adminId }, associationPicker(exec), defaultAssociation(exec));
          await http.verifyAdminOnline(ctx.session, { onExpired: ctx.onExpired, target: ctx.target, signal: exec?.signal });
          return { ok: true, valid: true, identity: ctx.target };
        }
        // C26: keep the initiating page through phone selection, login and any subsequent credential renewal.
        const dialog = { signal: exec?.signal, windowId: dialogWindowFor?.(exec?.agent) };
        if (allowSuperPrompt && a.action === 'prompt_super') {
          if (credStore.superStatus().expired) {
            const renewed = await authService.renewSuperSession?.(dialog);
            if (renewed) return { ok: true, message: '超管凭证已自动更新。', savedAt: renewed.savedAt, expired: false };
          }
          const saved = await authService.updateSuperSession(dialog);
          return { ok: true, message: '超管凭证已加密保存。', ...saved };
        }
        if (a.action === 'save_mobile') {
          if (a.shId) return { ok: true, shId: a.shId, maskedMobile: credStore.saveChamberMobile(a.shId, a.mobile) };
          return { ok: true, maskedMobile: credStore.saveDefaultMobile(a.mobile) };
        }
        if (a.action === 'open_admin') {
          return authService.openAdmin(withDefaultAssociation(a, defaultAssociation(exec), 'admin'), dialog);
        }
        if (a.action === 'login_admin') {
          const { chamber, shId, branchId, adminId, mobile } = withDefaultAssociation(a, defaultAssociation(exec), 'admin');
          return authService.loginAdmin({ chamber, shId, branchId, adminId, mobile }, dialog);
        }
        if (a.action === 'login_mms') {
          return authService.loginMms({ shId: a.shId || defaultAssociation(exec)?.shId, mobile: a.mobile }, dialog);
        }
        throw new Error(`不支持的认证动作：${a.action}`);
      }),
    },
    {
      name: 'xhy_workflow',
      description: linuxWeb ? '按 xhy_find 返回的工作流 ID 操作协会或超管后台，包括会员核对、项目申报配置、小程序路径与出码、官网和改前快照。' : '小程序路径查询 workflow.miniapp.resolve_page、生成二维码并下载 workflow.miniapp.generate_qrcode。传 query 页面名、pageId 或 path，指定 chamber/shId 或用当前协会，具体内容传 itemName 或 pageParams，分类传 categoryName，方形码用 codeType=qrcode。投票评选按 voteName、题目按 questionName、选项按 optionName，可单传或组合，无需 query 或编号。题目打开所属评选页，选项直达详情，路径不加 .html。批量任职导入 workflow.offer.import、按证书编号更新图片 workflow.cert.update_images、创建项目申报 workflow.declaration.project、MMS 虚构测试答卷 workflow.declaration.test、申报表 Word 导出验收 workflow.declaration.export。这些流程可用 stage=help 查看业务计划，先 preview，再用 runId 继续。其他组合工作流包括字段删除（workflow.field.remove_from_business_form / remove_apply_field / delete_from_source_pool）、管理员与单位管理员（workflow.admin.grant_branches / revoke_branches / revoke_all、workflow.company_admin.transfer）、审批组增量维护（workflow.approval_group.add_members / remove_members / create，区分个人组与单位组并做提交前防漂移核对）、轮播渠道操作（workflow.carousel.publish / set_status / delete）、线下支付单义审核（workflow.offline_pay.confirm / reject_for_edit / terminate）、会员统计与核对（workflow.member.reconcile / stats）、官网搭建闭环（workflow.site.inspect / local_preview / compose_apply / public_update / custom_module_save / preview）、SSL/COS/微信文章（workflow.ssl.deploy / cos.upload / article.convert / wechat.crawl）、改前快照（workflow.snapshot.list / restore）。单义安全工作流支持 xhy_read 返回的带类型对象句柄（handles）与线上状态 Diff 确认。',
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
      isParallelSafe: args => ['workflow.miniapp.resolve_page', 'miniapp.resolve_page', 'workflow.member.stats', 'member.stats', 'workflow.member.reconcile', 'member.reconcile', 'workflow.snapshot.list', 'snapshot.list', 'workflow.article.convert', 'article.convert', 'workflow.site.inspect', 'site.inspect', 'workflow.site.preview', 'site.preview'].includes(args?.name),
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
