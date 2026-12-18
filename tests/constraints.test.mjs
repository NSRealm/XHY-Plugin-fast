import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { apply, createApiHandler, createRuntime, createXhyTools } from '../dsh-plugin/index.mjs';
import { isHostApproved } from '../dsh-plugin/src/approval.mjs';
import { createCatalogIndex } from '../dsh-plugin/src/catalog.mjs';
import { buildPublicUpdatePayload, PUBLIC_DEFAULTS } from '../dsh-plugin/src/site-workflows.mjs';
import { buildRecords, readWorkbook, writeXlsxTable } from '../dsh-plugin/src/table-io.mjs';
import { installCatalogDelivery } from '../dsh-plugin/src/catalog-delivery.mjs';
import { redact } from '../dsh-plugin/src/dpapi.mjs';
import { createWriteLedger } from '../dsh-plugin/src/ledger.mjs';
import { buildSignedRequest, signParams } from '../dsh-plugin/src/sign.mjs';
import { createMcpServer } from '../mcp/server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-wish-test-'));
  const credRoot = path.join(dir, 'creds');
  const stateDir = path.join(dir, 'state');
  fs.mkdirSync(credRoot, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  const fakeProtect = (action, input) => {
    if (action === 'acl') return 'OK';
    if (action === 'protect') return 'ENC:' + input;
    if (action === 'unprotect') {
      if (!String(input).startsWith('ENC:')) throw new Error('bad cipher');
      return String(input).slice(4);
    }
    throw new Error('unsupported');
  };
  return { dir, credRoot, stateDir, fakeProtect };
}

function assertLosslessJson(v, trail = '$') {
  assert.notEqual(v, undefined, `undefined at ${trail}`);
  assert.notEqual(typeof v, 'bigint', `bigint at ${trail}`);
  if (typeof v === 'number') assert.ok(Number.isFinite(v), `non-finite number at ${trail}`);
  if (Array.isArray(v)) {
    v.forEach((item, idx) => assertLosslessJson(item, `${trail}[${idx}]`));
  } else if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v)) {
      assert.notEqual(val, undefined, `undefined property ${trail}.${k}`);
      assertLosslessJson(val, `${trail}.${k}`);
    }
  }
}

async function workbenchRequest(handler, route, body) {
  const req = {
    method: body === undefined ? 'GET' : 'POST',
    url: `/api/xhy-admin${route}`,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body));
    },
  };
  const response = { setHeader() {}, end(payload) { this.payload = payload; } };
  await handler(req, response);
  return { status: response.statusCode, data: JSON.parse(response.payload) };
}

test('C1, C4: packaged MCP preserves tool content and confirms the target association', { timeout: 5000 }, async t => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const dispatched = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      dispatched.push([new URL(url).pathname, init.method]);
      return Response.json({ errno: 0, data: [] });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '11', chamberName: '甲测试协会', token: 'fixture-a' });
  runtime.credStore.saveAdminSession({ shId: '202', branchId: '0', adminId: '22', chamberName: '乙测试协会', token: 'fixture-b' });

  const input = new PassThrough();
  const output = new PassThrough();
  const server = createMcpServer({ runtime, desktopApproval: false });
  const transport = server.attachStreams({ input, output });
  const lines = readline.createInterface({ input: output });
  const replies = lines[Symbol.asyncIterator]();
  t.after(() => {
    transport.close();
    lines.close();
  });
  const send = frame => input.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
  const receive = async () => JSON.parse((await replies.next()).value);
  const call = (id, name, args) => send({ id, method: 'tools/call', params: { name, arguments: args } });
  const body = reply => JSON.parse(reply.result.content[0].text);

  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: { elicitation: { form: {} } } } });
  assert.equal((await receive()).result.protocolVersion, '2025-11-25');
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list' });
  const { tools } = (await receive()).result;
  assert.deepEqual(tools.map(tool => tool.name), ['xhy_find', 'xhy_read', 'xhy_write', 'xhy_auth', 'xhy_workflow']);
  assert.equal(tools[1].annotations.readOnlyHint, true);
  assert.equal(tools[2].annotations.destructiveHint, true);
  call(3, 'xhy_read', []);
  assert.equal((await receive()).error.code, -32602);

  call(4, 'xhy_auth', { action: 'set_default', chamber: '甲测试协会', shId: '202' });
  const associationQuestion = await receive();
  assert.equal(associationQuestion.method, 'elicitation/create');
  assert.equal(dispatched.length, 0);
  send({ id: associationQuestion.id, result: { action: 'accept', content: { association: '甲测试协会（编号 101）' } } });
  assert.equal(body(await receive()).defaultAssociation.shId, '101');
  call(5, 'xhy_read', { op: 'job.listV2' });
  assert.equal(body(await receive()).identity.shId, '101');

  const content = [
    { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' },
    { type: 'text', text: '首页预览', annotations: { audience: ['assistant'] } },
  ];
  runtime.workflows.run = async () => content;
  call(6, 'xhy_workflow', { name: 'workflow.site.preview' });
  assert.deepEqual((await receive()).result, { content, isError: false });
  call(7, 'xhy_auth', { action: 'clear_default' });
  assert.equal(body(await receive()).defaultAssociation, null);
});

test('C1: packaged Chinese descriptions lead discovery to the requested endpoint', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect });
  const find = createXhyTools(runtime).find(tool => tool.name === 'xhy_find');
  const cases = [
    ['活动发布审核列表', 'activity.auditList'],
    ['查询文章审核列表', 'infoApp.article.auditList'],
    ['删除流程表单', 'process.deleteForm'],
    ['编辑流程表单', 'process.updateForm'],
    ['图片资源列表', 'CosInfo.getFileListByShId'],
    ['查询 COS 视频文件', 'CosInfo.getVideoList'],
    ['校验会员编号', 'memberNo.judgeMemberNo'],
    ['导出会员名单', 'user.getUserListForExport'],
    ['修改活动报名人员的排序号', 'signUp.updateSort'],
    ['查这场活动设置了哪些报名收费项目。', 'signUp.feeList'],
    ['查询分会会员人数统计', 'dashboard.memberCount'],
    ['按参会者列表的单位筛选条件导出报名统计', 'activity_user.exportCompanySignStat'],
    ['查看文章智能审校任务详情', 'infoApp.article.proofread.taskDetail'],
    ['查询活动报名时必须选择的日程', 'activity.needChosenAgenda'],
    ['按报名事项查询活动专家名单', 'signUp.signUpExpertList'],
    ['保存专家抽签事项', 'expertExtract.save'],
    ['保存抽签事项并执行专家抽签', 'expertExtract.saveAndExtract'],
    ['创建继续教育考试', 'continueEducation.createExamination'],
    ['创建在线考试', 'examination.create'],
    ['预检批量导入的问卷题目', 'questionnaire.preBatchAdd'],
    ['查询表单统计报表配置列表', 'form.formStatList'],
    ['查询表单统计数据', 'form.getFormStat'],
    ['这场活动一共多少人报名', 'activity_user.number'],
    ['查询一场活动各单位的报名人数统计', 'activity_user.companySignStat'],
    ['设置表单字段校验唯一开关', 'form.setCheckUnique'],
    ['初始化会员诚信评审模板指标', 'honesty.initIndicators'],
    ['按总会职务同步活动身份标签', 'activityTag.syncJob'],
    ['查询异步导出任务列表', 'home.exportTaskList'],
    ['查看导出任务的进度', 'home.exportTaskList'],
    ['提交专家评分导出任务', 'declaration.expert.expertScoreExport'],
    ['查询微信支付流水', 'pay_notify.wxPayRecordList'],
    ['获取信息查询项目的排序字段', 'infoApp.infoQuery.sortFields'],
    ['查询官网全局配置', 'infoApp.web.globalSetting'],
    ['更新官网全局配置', 'infoApp.web.updateGlobalSetting'],
    ['批量修改相册发布终端', 'album.updateTerm'],
    ['在小程序首页展示视频相册', 'album.ToMinaHome'],
    ['查询管理端首页待办事项数量', 'home.remind'],
    ['查询商会入驻审核列表', 'chamber_audit.GetChamberAuditList'],
    ['查询商会入驻企业列表', 'chamber_audit.userList'],
    ['查询短信发送记录', 'sms.record_list'],
    ['查询会员证书变更审核详情', 'cert.auditDetail'],
    ['在后台调整证书编号规则排序', 'noRule.move'],
    ['查询其他协会公开文章', 'infoApp.article.recentNews'],
    ['复制其他协会公开文章', 'infoApp.article.copyNews'],
    ['引用友商文章到本协会栏目', 'infoApp.article.copyNews'],
    ['查看企业微信绑定信息', 'wechatWork.getWechatWork'],
    ['绑定企业微信通讯录密钥', 'wechatWork.updateContactSecret'],
    ['查询对公转账记录', 'pay_notify.offlinePayRecords'],
    ['审核对公转账（线下支付）记录', 'pay_notify.updateOfflinePay'],
    ['批量复核对公转账或现场支付', 'pay_notify.batchAuditOfflinePay'],
    ['查询支付订单的发票草稿信息', 'pay_notify.invoice.getDetailByPayId'],
    ['查询微信支付对账列表', 'pay_notify.wxReconcile.list'],
    ['查询微信支付对账详情', 'pay_notify.wxReconcile.detail'],
    ['检查指定账单日期是否已导入微信支付对账', 'pay_notify.wxReconcile.checkDate'],
    ['查询培训报名人员', 'training.trainingUsers'],
    ['查询回执通知对象列表', 'receiptMessage.userList'],
    ['查询当前协会管理员列表', 'chamber_admin.adminList'],
    ['调整同一桌位内的宴会宾客排序', 'banquet.user.move'],
    ['导出项目申报专家评语', 'declaration.expertCommentExport'],
    ['为申报记录分配专家评审工作组', 'declaration.expert.assignGroup'],
    ['为项目申报评审轮次分配专家评审组', 'declaration.expert.assignRoundGroup'],
    ['查询指定申报记录已分配的评审专家', 'declaration.expert.getRoundsByRecordId'],
    ['查询项目申报终评表决票数', 'declaration.finalVote.page'],
    ['查询问卷题目', 'questionnaire.questionsList'],
    ['问卷设为私密', 'questionnaire.publish'],
    ['查询表单已删除的标签页', 'form.getDefaultPagesDeleted'],
    ['修改单个表单字段答案', 'form.updateSingleFieldAns'],
    ['只改答卷单个字段答案', 'form.updateSingleFieldAnsWithoutBiz'],
    ['开始现场表决', 'vote.updateProceed'],
    ['获取议事表决分组码', 'vote.freshVoteCode'],
    ['给活动报名人员签退', 'activity_user.updateCheckStatus'],
    ['查询活动抽奖中奖名单', 'prize_user.resultList'],
    ['设置活动照片墙的照片时间范围', 'activity.live.updatePhotoTime'],
    ['上移活动日程', 'activity.agenda_move_type_'],
    ['查询报名请求及缴费金额', 'signUp.requestOrder'],
    ['查询活动看板报名缴费统计', 'activity.board.pay'],
    ['查询活动看板报名缴费订单明细', 'activity.board.payOrders'],
    ['查询该报名事项的环节码可选环节', 'signUp.getCheckAgendas'],
    ['获取活动直播弹幕', 'activityLive.getDataByType_2'],
    ['审核企业入驻申请', 'apply_user.audit'],
    ['审核商会入驻申请', 'chamber_audit.audit'],
    ['忽略入会申请', 'apply_user.audit'],
    ['启用会员职务', 'job.forbid'],
    ['按手机号核验报名会员身份', 'activity_user.isMember'],
    ['搜索会员风采可选会员', 'member_guide.getJobList'],
    ['提交劳务代开申请', 'invoiceAgency.applyAgency'],
    ['查询会费缴纳记录列表', 'memberShip.list'],
    ['查询会员可补录的会费套餐', 'memberShip.paymentOptions'],
    ['查询退会可退款的会费订单', 'user.departRefund.orderList'],
    ['直接切换总会届次', 'organization.changeSession'],
    ['批量逻辑删除会员学时明细', 'classHour.delete'],
    ['查询指定公众号关联的小程序列表', 'api.getMiniApp'],
    ['查询离任专家列表', 'expert.list_2'],
    ['查询流程模板列表', 'process.template.list'],
    ['预览同步未走到阶段的阶段配置差异', 'stage.instance.syncPreview'],
    ['执行阶段配置同步', 'stage.instance.sync'],
    ['查询阶段实例操作流水', 'stage.instance.log'],
    ['导出会员活动参与次数统计', 'stat.memberActivityStatExport'],
  ];
  for (const [query, id] of cases) {
    const result = await find.execute({ query, limit: 1 });
    assert.equal(result.split('\n')[1]?.split('\t')[0], id, query);
  }
});

test('C1: xhy_find delivers complete, same-version domain tables and separate candidates and details', async () => {
  const catalog = createCatalogIndex();
  const find = createXhyTools({ catalog }).find(tool => tool.name === 'xhy_find');
  const bytes = fs.readFileSync(path.join(ROOT, 'data', 'catalog.json'));
  const { entries } = JSON.parse(bytes);
  const revision = createHash('sha256').update(bytes).digest('hex');
  const strip = value => value.replace(/\r\n|[\r\n\t]/g, ' ');
  const domains = [...new Set(entries.map(entry => entry.domain))].sort();
  const overview = await find.execute({});
  const [heading, ...rows] = overview.split('\n');
  assert.equal(heading, `mode=overview catalogRev=${revision} total=${entries.length} domains=${domains.length}`);
  assert.deepEqual(rows.map(row => row.split('\t')[0]), domains);
  assert.equal(await find.execute({ query: '  ' }), overview);
  assert.match(await find.execute({ mode: 'domain', domain: 'not-a-domain' }), /mode=overview/);
  assert.match(await find.execute({ mode: 'domain' }), /mode=overview/);
  for (const args of [
    { mode: 'domain', domain: 'activity', limit: 6 }, { mode: 'domain', domain: 'activity', query: '' },
    { mode: 'index', service: 'admin' }, { mode: 'index', ops: ['activity.list'] },
    { mode: 'details', ops: ['activity.list'], domain: 'activity' }, { ops: [] },
  ]) {
    assert.match(await find.execute(args), /^用法/);
  }

  const seen = new Set();
  await Promise.all(domains.map(async (domain, i) => {
    const expected = entries.filter(entry => entry.domain === domain);
    const result = await find.execute({ domain, query: ' ' });
    const [header, ...lines] = result.split('\n');
    assert.equal(header, `mode=domain domain=${domain} catalogRev=${revision} count=${expected.length}`);
    assert.deepEqual(lines, expected.map(e => `${strip(e.id)}:${strip(e.summary)}`));
    assert.equal(rows[i].split('\t')[1], String(expected.length));
    assert.equal(result, await find.execute({ mode: 'domain', domain }));
    assert.ok(!result.endsWith('\n'));
    for (const entry of expected) seen.add(entry.id);
  }));
  assert.equal(seen.size, entries.length);
  const query = '会员名单 会员等级';
  const candidate = await find.execute({ query });
  assert.match(candidate, /mode=candidates.*showing=12/);
  assert.equal(candidate.split('\n').length, 13);
  assert.equal((await find.execute({ query, limit: 15 })).split('\n').length, 16);
  assert.match(await find.execute({ domain: 'member', service: 'admin', effect: 'read', limit: 1 }),
    /scope=\{"domain":"member","service":"admin","effect":"read"\}.*showing=1/);

  const ops = ['signUp.feeList', 'missing', 'activity._id_.detailV3', 'signUp.feeList', 'requestOptionUrl',
    'expert.exportExpert', 'cert.classificationFields.post', 'workflow.member.stats'];
  const details = JSON.parse(await find.execute({ mode: 'details', ops, catalogRev: revision }));
  assert.equal(details.catalogRev, revision);
  assert.deepEqual(details.items.map(item => item.id), [...new Set(ops)]);
  const [fee, missing, template, dynamic, migrated, gated, workflow] = details.items;
  assert.deepEqual([fee.kind, fee.domain, fee.method, fee.encoding, fee.path], ['endpoint','member','GET','query','/signUp/feeList']);
  assert.match(fee.sig, /suId/);
  assert.match(missing.error, /未找到/);
  assert.deepEqual(template.placeholders, ['id']);
  assert.equal(dynamic.pathKind, 'dynamic');
  assert.match(dynamic.hints.join(' '), /请提供前端配置中的具体 path/);
  assert.equal(dynamic.frontendRequest.path, null);
  assert.deepEqual(dynamic.frontendRequest.observedCalls[0].fields, ['shId']);
  assert.equal(migrated.supersededBy, 'expert.exportExpert.post');
  assert.equal(gated.discoveryOnly, true);
  assert.ok(gated.discoveryReason);
  assert.match(gated.hints.join(' '), /目录尚未列明具体参数/);
  assert.equal(workflow.kind, 'workflow');
  assert.match(workflow.hints.join(' '), /传 name/);
  assert.match(await find.execute({ ops, catalogRev: 'old-revision' }), new RegExp(`当前 catalogRev=${revision}`));
  assert.match(await find.execute({ mode: 'index' }), /全文注入或核验不可用/);

  const withFrontendRequest = entries.filter(entry => entry.frontendRequest);
  const requests = JSON.parse(await find.execute({ ops: withFrontendRequest.map(entry => entry.id) })).items;
  assert.equal(requests.length, withFrontendRequest.length);
  assert.ok(requests.every(item => item.frontendRequest.method === item.method));
  assert.deepEqual(requests.filter(item => item.discoveryOnly).map(item => item.id).sort(),
    ['declaration.getExpertsByRecordId', 'declaration.removeExpertToRecord',
      'practitioner.addRegistrationType', 'practitioner.deleteRegistrationType', 'practitioner.updateRegistrationType']);
  const byId = new Map(requests.map(item => [item.id, item]));
  const frontendRequest = id => byId.get(id).frontendRequest;
  assert.equal(frontendRequest('roleResource.resources').evidence, 'callSite');
  assert.equal(frontendRequest('roleResource.resources').path, '/admin/roleResource/resources');
  assert.equal(frontendRequest('user.getBeforeGuestUserList').evidence, 'apiDefinition');
  assert.equal(frontendRequest('cert-auto-node.cert.certDetail').path, '/server/cert/certDetail');
  assert.deepEqual(frontendRequest('adminBenefit.publishProvider').queryFields, ['shId']);
  assert.equal(frontendRequest('adminBenefit.publishProvider').encoding, 'json');
  assert.deepEqual(frontendRequest('addrelease').pathVariants.map(variant => variant.path),
    ['/admin/infoApp/homeSlide/add', '/admin/infoApp/homeSlide/update']);
  assert.deepEqual(frontendRequest('activity.agenda_move_type_').pathVariants.map(variant => variant.path),
    ['/admin/activity/agenda_moveUp', '/admin/activity/agenda_moveDown']);

  const executors = byId.get('activityVote.executors');
  assert.equal(executors.backendRequest.path, '/admin/activityVote/executors');
  assert.ok(executors.backendRequest.inputs.some(input => input.in === 'query' && input.name === 'taskId' && input.clientRequired));
  assert.ok(executors.backendRequest.inputs.some(input => input.in === 'context' && input.name === 'shId' && !input.clientRequired));
  assert.doesNotMatch(executors.hints.join(' '), /目录尚未列明具体参数/);
  const launch = byId.get('activityVote.launch');
  assert.equal(launch.encoding, 'json');
  assert.ok(launch.backendRequest.inputs.find(input => input.in === 'body').wireSchema.properties.endTime);
  const seal = byId.get('document.seal.upload');
  assert.equal(seal.encoding, 'multipart');
  assert.deepEqual(seal.frontendRequest.observedCalls[0].fields, ['file', 'sealName']);
  assert.ok(seal.backendRequest.inputs.some(input => input.in === 'part' && input.name === 'file' && input.clientRequired));
  const message = byId.get('message._id_.detail');
  assert.deepEqual(message.placeholders, ['id']);
  assert.ok(message.backendRequest.inputs.some(input => input.in === 'path' && input.name === 'id' && input.clientRequired));
  assert.equal(executors.effect, 'read');
  assert.equal(launch.effect, 'unknown');
  assert.ok(requests.filter(item => item.backendRequest).every(item => item.backendRequest.method === item.method));

  const full = catalog.getFullIndex();
  assert.equal(full.count, entries.length);
  assert.equal(full.indexHash, createHash('sha256').update(full.body).digest('hex'));
  assert.deepEqual(full.body.split('\n'), entries.map(e => [strip(e.id), strip(e.summary),
    ...(e.keywords?.length ? [e.keywords.map(strip).join('、')] : [])].join('\t')));
});

test('C1, C6: only the registered Agent step sends one complete index, including after compaction and retry', async () => {
  const catalog = createCatalogIndex();
  const index = catalog.getFullIndex();
  const listeners = new Map();
  const agentRequests = new WeakSet();
  let sequence = 0;
  let measured = 100;
  const api = {
    createUserMessage: message => ({ role: 'user', id: `user-${++sequence}`, ...message }),
    isAgentLoopRequest: request => agentRequests.has(request),
  };
  const host = {
    loader: { entries: () => [{ options: { name: '@deepseek-ai/dsh-llm' }, fiber: {}, moduleNamespace: api }] },
    tokenMeter: { measure: () => ({ totalTokens: measured }) },
    inject(_deps, callback) { callback(this); },
    on(event, callback) { listeners.set(event, callback); },
    effect(callback) { callback(); },
  };
  const requestIndex = installCatalogDelivery(host, catalog);
  const find = createXhyTools({ catalog, requestIndex })[0];
  const emit = (session, type, data) => listeners.get('session/event')(session, { type, data });
  const task = text => api.createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });

  function sessionFor(id, original) {
    const history = [];
    const queue = [];
    const session = {
      id, deriveMessages: () => [...history],
      requestContext: () => ({ contextWindow: 200_000 }),
      append(type, message) {
        history.push(message);
        emit(session, type, message);
      },
    };
    const agent = {
      id, session,
      inbox: { nextStep: queue, remove: id => { const at = queue.findIndex(item => item.id === id); if (at >= 0) queue.splice(at, 1); } },
      inject: message => queue.push(message),
    };
    const signal = new AbortController().signal;
    const start = step => emit(session, 'step/start', { turn: 1, step });
    const end = step => emit(session, 'step/end', { turn: 1, step });
    emit(session, 'turn/start', { turn: 1 });
    start(1);
    session.append('user/message', original);
    async function prepare(step, compact) {
      const messages = queue.splice(0);
      const decision = await listeners.get('agent/pre-step')({ agent, turn: 1, step, signal }, async () => {
        if (compact) history.length = 0;
        return { kind: 'enter', messages };
      });
      start(step);
      for (const message of decision.messages) session.append('user/message', message);
      return decision;
    }
    function request(messages = history) {
      const options = { sessionId: id, signal, messages, maxTokens: 10 };
      agentRequests.add(options);
      return options;
    }
    return { agent, session, history, queue, signal, start, end, prepare, request };
  }

  const original = task('核对一个合成的活动查询任务');
  const left = sessionFor('left', original);
  const right = sessionFor('right', task('核对另一个合成任务'));
  const submit = peer => find.execute({ mode: 'index' }, { agent: peer.agent, signal: peer.signal });
  const receipts = await Promise.all([submit(left), submit(left), submit(right)]);
  assert.equal(new Set(receipts).size, 1);
  assert.match(receipts[0], new RegExp(`indexHash=${index.indexHash} count=${index.count} status=prepared`));
  assert.equal(left.queue.length, 1);
  assert.equal(right.queue.length, 1);

  const verify = listeners.get('llm/stream');
  let sends = 0;
  async function* stream() { yield { type: 'finish', reason: { kind: 'completed' } }; }
  const send = () => { sends++; return stream(); };
  const title = { sessionId: 'left', messages: [], signal: left.signal };
  verify(title, send);
  const otherRequest = { sessionId: 'other', messages: [], signal: left.signal };
  agentRequests.add(otherRequest);
  verify(otherRequest, send);
  assert.equal(sends, 2);

  left.end(1);
  right.end(1);
  await left.prepare(2, true);
  await right.prepare(2, false);
  const assertIndex = peer => {
    const documents = peer.history.filter(message => message.source.kind === 'xhy-catalog');
    assert.equal(documents.length, 1);
    const text = documents[0].content[0].text;
    assert.equal(text.slice(text.indexOf('\n') + 1), index.body);
  };
  assertIndex(left);
  assertIndex(right);
  assert.ok(left.history.some(message => message.content[0].text === original.content[0].text));
  await Array.fromAsync(verify(left.request(), send));
  await Array.fromAsync(verify(right.request(), send));

  const corrupted = left.history.map(message => message.source.kind === 'xhy-catalog'
    ? { ...message, content: [{ type: 'text', text: message.content[0].text.replace('activity.online', 'activity.removed') }] }
    : message);
  assert.throws(() => verify(left.request(corrupted), send), /哈希不一致/);
  assert.equal(sends, 4);
  const retry = listeners.get('agent/request-error');
  left.history.length = 0;
  await retry({ agent: left.agent, turn: 1, step: 2, signal: left.signal }, async () => ({ kind: 'retry' }));
  assertIndex(left);
  await Array.fromAsync(verify(left.request(), send));
  measured = 200_001;
  const exceeded = await Array.fromAsync(verify(left.request(), send));
  assert.match(exceeded[0].reason.failure.message, /窗口/);
  assert.equal(sends, 5);
  measured = 100;

  assert.equal(await submit(right), receipts[0]);
  assert.equal(right.queue.length, 0);
  right.end(2);
  await right.prepare(3, false);
  assertIndex(right);
  await Array.fromAsync(verify(right.request(), send));
  right.history.length = 0;
  assert.equal(await submit(right), receipts[0]);
  assert.equal(right.queue.length, 1);
  emit(right.session, 'turn/end', { turn: 1 });
  assert.equal(right.queue.length, 0);
  verify(right.request(), send);
  assert.equal(sends, 7);
  assert.match(await find.execute({ domain: 'activity' }), /^mode=domain/);
});

test('C1: self-contained catalog, lossless tool contracts, multipart upload, single-level stats, and workflow signature alignment', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect });
  assert.ok(runtime.catalog.total >= 1900);
  const source = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'catalog.json'), 'utf8')).interfaceSource;
  assert.equal(runtime.catalog.catalogRelease, source.release);
  assert.equal(runtime.catalog.observedAt, source.frozenAt.slice(0, 10));

  const t0 = performance.now();
  const hit = runtime.catalog.find({ query: '山东省卒中学会有多少高级会员' });
  const elapsedMs = performance.now() - t0;
  const formatted = runtime.catalog.formatCompact(hit);
  assert.ok(elapsedMs < 50, `discovery took ${elapsedMs}ms`);
  assert.ok(formatted.length < 2500, `discovery output bloated: ${formatted.length} chars`);
  assert.ok(hit.items.some(i => i.id === 'workflow.member.stats'));
  assert.ok(!formatted.includes('node_modules') && !formatted.includes(':\\'));

  const registeredTools = [];
  const registeredRoutes = [];
  apply({
    inject(deps, fn) {
      if (deps.includes('tools')) fn({ tools: { register: t => registeredTools.push(t) } });
      if (deps.includes('webServer')) fn({ effect: f => f(), webServer: { register: r => registeredRoutes.push(r) } });
      if (deps.includes('systemPrompt')) fn({ systemPrompt: { section: () => {} } });
    },
  }, { credRoot, stateDir });
  assert.deepEqual(registeredTools.map(t => t.name), ['xhy_find', 'xhy_read', 'xhy_write', 'xhy_auth', 'xhy_workflow']);
  assert.equal(registeredRoutes.length, 1);

  const calls = [];
  const mockFetcher = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    if (url.includes('/job/listV2')) {
      return new Response(JSON.stringify({ errno: 0, data: [
        { id: '1', name: '普通会员' }, { id: '2', name: '高级会员' }, { id: '3', name: '理事' },
        { id: '4', name: '常务理事' }, { id: '5', name: '副会长' }, { id: '6', name: '会长' },
      ] }), { status: 200 });
    }
    if (url.includes('/chamber_branch/listWithOutSettledChamber')) {
      return new Response(JSON.stringify({ errno: 0, data: [{ id: '10', name: '青委会' }] }), { status: 200 });
    }
    if (url.includes('/user/memberList')) {
      const parsed = JSON.parse(init.body);
      const count = parsed.jobId === '2' ? 3358 : parsed.jobId ? 100 : 4128;
      return new Response(JSON.stringify({ errno: 0, data: { count, list: [{ id: '1', username: '张三' }] } }), { status: 200 });
    }
    return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
  };
  const rt2 = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: mockFetcher });
  rt2.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'tok-a', version: '5.10.0' });
  const tools = createXhyTools({ ...rt2, requestApproval: async () => 'allowed-once' });

  const findTool = tools.find(t => t.name === 'xhy_find');
  const findOut = await findTool.execute({ query: '高级会员' });
  assert.equal(findTool.output.schema.type, 'string');
  assert.equal(typeof findOut, 'string');

  const readTool = tools.find(t => t.name === 'xhy_read');
  const readPick = await readTool.execute({ op: 'user.memberList', chamber: '山东省卒中学会', params: { page: 1, size: 1 }, pickFields: ['id', 'username', 'nonExistentField'] });
  assert.equal(readTool.output.schema.type, 'object');
  assertLosslessJson(readPick);
  assert.deepEqual(readPick.data.list[0], { id: '1', username: '张三' });

  const readNoData = await readTool.execute({ op: 'activity.list', chamber: '山东省卒中学会', params: {} });
  assertLosslessJson(readNoData);
  assert.equal(readNoData.data, null);

  // R12: single-level query makes ONLY 2 HTTP calls; full distribution makes all calls.
  calls.length = 0;
  const wfTool = tools.find(t => t.name === 'xhy_workflow');
  const singleRes = await wfTool.execute({ name: 'workflow.member.stats', params: { chamber: '山东省卒中学会', jobName: '高级会员' } });
  assertLosslessJson(singleRes);
  assert.equal(calls.length, 2);
  assert.equal(singleRes.matched.length, 1);
  assert.equal(singleRes.matched[0].count, 3358);
  assert.equal(singleRes.byLevel, undefined);

  calls.length = 0;
  const fullRes = await wfTool.execute({ name: 'workflow.member.stats', params: { chamber: '山东省卒中学会', includeAllLevels: true } });
  assertLosslessJson(fullRes);
  assert.equal(calls.length, 9);
  assert.equal(fullRes.total, 4128);
  assert.equal(fullRes.byLevel.length, 6);

  // R11: workflow.article.convert signature includes shId & categoryIds and executes cleanly offline.
  const acFind = await findTool.execute({ query: '离线转换微信文章' });
  assert.match(acFind, /workflow\.article\.convert\t/);
  const acDetail = JSON.parse(await findTool.execute({ ops: ['workflow.article.convert'] }));
  assert.ok(acDetail.items[0].sig.includes('shId') && acDetail.items[0].sig.includes('categoryIds'));
  const sampleJson = path.join(dir, 'in.json');
  const outArtDir = path.join(dir, 'art-out');
  fs.writeFileSync(sampleJson, JSON.stringify([{ url: 'https://mp.weixin.qq.com/s/abc', title: '测试文章', content: '<p>正文</p>' }]), 'utf8');
  const acRes = await wfTool.execute({ name: 'workflow.article.convert', params: { inputFile: sampleJson, outputDir: outArtDir, shId: '806', categoryIds: ['123'] } });
  assert.equal(acRes.ok, true);
  assert.equal(acRes.count, 1);
  assert.ok(fs.existsSync(acRes.manifestPath));

  // R09: multipart endpoint sends proper multipart/form-data body with file bytes.
  const mpEntry = rt2.catalog.find({ query: 'import', effect: 'write', limit: 15 }).items.find(e => e.encoding === 'multipart');
  assert.ok(mpEntry && mpEntry.sig.includes('files:'));
  const uploadSample = path.join(dir, 'roster.csv');
  fs.writeFileSync(uploadSample, 'name,phone\nAlice,13800138000\n', 'utf8');
  calls.length = 0;
  const writeTool = tools.find(t => t.name === 'xhy_write');
  const mpRes = await writeTool.execute({
    op: mpEntry.id,
    chamber: '山东省卒中学会',
    params: { note: 'batch1' },
    files: { file: uploadSample },
  }, { agent: 'test', callId: 'c1' });
  assert.equal(mpRes.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.match(calls[0].headers['Content-Type'], /^multipart\/form-data; boundary=/);
  assert.ok(Buffer.isBuffer(calls[0].body));
  const bodyStr = calls[0].body.toString('utf8');
  assert.ok(bodyStr.includes('name="file"; filename="roster.csv"'));
  assert.ok(bodyStr.includes('Alice,13800138000'));

  let loadedClient = null;
  globalThis.window = { __ModuleLoader__: { load(def) { loadedClient = def; } } };
  const mountedStyles = new Set();
  globalThis.document = {
    createElement: tag => ({ tag, remove() { mountedStyles.delete(this); } }),
    head: { appendChild: style => mountedStyles.add(style) },
  };
  try {
    const src = fs.readFileSync(path.join(ROOT, 'dsh-plugin/client.js'), 'utf8');
    new Function(src)();
    assert.equal(loadedClient?.id, 'shanghuiyi-admin-tools');

    const client = loadedClient.factory(() => ({}));
    const types = [];
    const bodies = [];
    const slots = [];
    const cleanups = [];
    assert.deepEqual(client.inject, ['slots', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace']);
    client.apply({
      effect(register) {
        const dispose = register();
        if (typeof dispose === 'function') cleanups.push(dispose);
      },
      sidebarRightTabs: { register: type => types.push(type) },
      slots: {
        inject(name, register) {
          slots.push(name);
          return register();
        },
        register(slot, Body) { bodies.push({ slot, Body }); },
      },
    });
    assert.equal(types.length, 1);
    assert.equal(types[0].title(), '协会易工作台');
    assert.deepEqual(types[0].guide.map(entry => entry.title()), ['协会易工作台']);
    assert.deepEqual(slots, ['sidebar.right.pane.tab', 'settings.general.item', 'shell.overlay', 'conversation.input.dock']);
    assert.deepEqual(bodies.map(({ slot }) => slot), [
      { name: 'sidebar.right.pane.tab', key: types[0].id },
      { name: 'settings.general.item', id: 'xhy-workbench-keep-open', order: 36 },
      { name: 'shell.overlay', id: 'xhy-workbench-auto-open' },
      { name: 'conversation.input.dock', id: 'xhy-workbench-association', order: 20 },
    ]);
    assert.ok(bodies.every(({ Body }) => typeof Body === 'function'));
    const [style] = mountedStyles;
    assert.equal(style?.tag, 'style');
    assert.match(style.textContent, /\.xhy-workbench/);
    for (const dispose of cleanups) dispose();
    assert.equal(mountedStyles.size, 0);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});

test('C1: remembers the workbench preference across local Harness runtime restarts', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const open = () => createApiHandler(createRuntime({ credRoot, stateDir, protectFn: fakeProtect }));
  const route = '/workbench-settings';
  const handler = open();
  assert.deepEqual(await workbenchRequest(handler, route), { status: 200, data: { keepOpen: false } });
  assert.deepEqual(await workbenchRequest(handler, route, { keepOpen: true }), { status: 200, data: { keepOpen: true } });

  const reopened = open();
  assert.equal((await workbenchRequest(reopened, route, { keepOpen: 'false' })).status, 400);
  assert.deepEqual(await workbenchRequest(reopened, route), { status: 200, data: { keepOpen: true } });
  assert.deepEqual(await workbenchRequest(reopened, route, { keepOpen: false }), { status: 200, data: { keepOpen: false } });
  assert.deepEqual(await workbenchRequest(open(), route), { status: 200, data: { keepOpen: false } });
});

test('C1, C4, C6: an effective card starts an isolated session in its workspace with only its exact identity as the default', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [];
  const config = {
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const request = new URL(url);
      calls.push(init.body ? JSON.parse(init.body) : Object.fromEntries(request.searchParams));
      const data = request.pathname.endsWith('/job/listV2') ? [{ id: '1', name: '高级会员' }] : { count: 1, list: [] };
      return new Response(JSON.stringify({ errno: 0, data }));
    },
  };
  const runtime = createRuntime(config);
  const shId = '9007199254741117';
  const credentials = { token: 'fixture-token' };
  runtime.credStore.saveAdminSession({ ...credentials, shId, branchId: '0', adminId: '11', chamberName: '测试甲协会' });
  runtime.credStore.saveAdminSession({ ...credentials, shId, branchId: '7', adminId: '12', chamberName: '测试甲协会' });
  runtime.credStore.saveAdminSession({ ...credentials, shId: '202', branchId: '0', adminId: '20', chamberName: '测试乙协会' });
  const expired = runtime.credStore.saveAdminSession({ ...credentials, shId: '303', branchId: '0', adminId: '30', chamberName: '过期测试协会' });
  runtime.credStore.expireAdminSession(expired);

  const cwd = path.join(dir, '当前工作目录');
  const sourceSessionId = 'session-source';
  const sessionIdFromHarness = 'session-445ff7c8-8899-4199-9840-ae9284b6efc2';
  const legacySessionId = 'session-xhy-97f7eb77-c232-457c-a655-1f87615cad08';
  const ordinaryDraftId = 'session-a70f15ee-1a9a-4ac3-8236-d86928407ef5';
  const created = [];
  const listed = [];
  const workspace = { id: 'ws-current', path: cwd, sessionIds: [sourceSessionId] };
  const harness = {
    sessions: new Map([[sourceSessionId, { header: { cwd } }]]),
    workspaceRegistry: { list: () => [
      workspace,
      { id: 'ws-other', path: path.join(dir, '另一个目录'), sessionIds: [] },
    ], get: id => id === workspace.id ? workspace : undefined, archivedSessionIds: [] },
    sessionController: {
      async create(request) {
        created.push(request);
        return { sessionId: request.sessionId || sessionIdFromHarness };
      },
      async list() { return { items: listed }; },
    },
  };
  const route = '/workbench-session';
  const handler = createApiHandler({ ...runtime, openWorkbenchSession: request => runtime.workbenchSessions.open(request, harness) });
  const card = { sourceSessionId, shId, branchId: '7', adminId: '12' };
  assert.equal((await workbenchRequest(handler, route, { ...card, sourceSessionId: 'missing' })).status, 400);
  assert.equal((await workbenchRequest(handler, route, { ...card, shId: '303', branchId: '0', adminId: '30' })).data.code, 'SESSION_EXPIRED');
  assert.equal((await workbenchRequest(handler, route, { ...card, adminId: '909' })).data.code, 'SESSION_NOT_FOUND');
  assert.equal(created.length, 0);
  const opened = await workbenchRequest(handler, route, card);
  assert.equal(opened.status, 200);
  const { sessionId } = opened.data;
  assert.equal(sessionId, sessionIdFromHarness);
  assert.deepEqual(created, [{ workspaceId: 'ws-current' }]);
  assert.equal(calls.length, 0);

  const reopened = createRuntime(config);
  assert.deepEqual((await workbenchRequest(createApiHandler(reopened), `${route}?sessionId=${sessionId}`)).data, {
    association: { shId, chamberName: '测试甲协会' },
  });
  assert.deepEqual((await workbenchRequest(createApiHandler(reopened), `${route}?sessionId=${sourceSessionId}`)).data, { association: null });

  const bindings = path.join(stateDir, 'workbench-sessions');
  fs.copyFileSync(path.join(bindings, `${sessionId}.json`), path.join(bindings, `${legacySessionId}.json`));
  workspace.sessionIds.push(sessionId, legacySessionId, ordinaryDraftId);
  listed.push(...[sessionId, legacySessionId, ordinaryDraftId].map(id => ({ sessionId: id, blank: true })));
  const nativeCreate = harness.sessionController.create;
  const restore = reopened.workbenchSessions.protectOrdinaryDrafts(harness);
  const fromWorkspacePlus = id => harness.sessionController.create({ workspaceId: workspace.id, sessionId: id });
  try {
    assert.equal((await fromWorkspacePlus(sessionId)).sessionId, ordinaryDraftId);
    assert.equal((await fromWorkspacePlus(legacySessionId)).sessionId, ordinaryDraftId);
    assert.equal((await fromWorkspacePlus(ordinaryDraftId)).sessionId, ordinaryDraftId);
    harness.workspaceRegistry.archivedSessionIds.push(ordinaryDraftId);
    await fromWorkspacePlus(legacySessionId);
    assert.deepEqual(created.at(-1), { workspaceId: workspace.id });
    assert.equal(reopened.workbenchSessions.get(sessionId).shId, shId);
    assert.equal(reopened.workbenchSessions.get(legacySessionId).shId, shId);
    assert.equal(reopened.workbenchSessions.get(ordinaryDraftId), undefined);
  } finally {
    restore();
  }
  assert.equal(harness.sessionController.create, nativeCreate);

  let confirmations = 0;
  let approvalCalls = 0;
  const tools = createXhyTools({
    ...reopened,
    askUser: async ({ questions }) => {
      confirmations++;
      return { answers: [{ id: 'association', selected: [questions[0].options.find(option => option.label.includes('测试乙协会')).label] }] };
    },
    requestApproval: async () => { approvalCalls++; return 'allowed-once'; },
  });
  const read = tools.find(tool => tool.name === 'xhy_read');
  const write = tools.find(tool => tool.name === 'xhy_write');
  const workflow = tools.find(tool => tool.name === 'xhy_workflow');
  const exec = { agent: { id: sessionId } };
  const op = 'user.memberList';
  await assert.rejects(read.execute({ op }, { agent: { id: sourceSessionId } }), { code: 'TARGET_REQUIRED' });
  const result = await read.execute({ op }, exec);
  assert.deepEqual([result.identity.shId, result.identity.branchId, result.identity.adminId], [shId, '7', '12']);
  assert.deepEqual(calls.at(-1), { shId, branchId: 7 });
  await read.execute({ steps: [{ op }, { op, chamber: '测试乙协会' }] }, exec);
  assert.deepEqual(calls.slice(-2).map(params => params.shId), [shId, '202']);
  const conflict = await read.execute({ op, chamber: '测试甲协会', shId: '202' }, exec);
  assert.equal(conflict.identity.shId, '202');
  assert.equal(confirmations, 1);
  const stats = await workflow.execute({ name: 'workflow.member.stats', params: { jobName: '高级会员' } }, exec);
  assert.equal(stats.identity.adminId, '12');

  const writeArgs = { service: 'admin', path: '/test/boundWrite', method: 'POST', encoding: 'json' };
  const callCount = calls.length;
  await assert.rejects(write.execute({ ...writeArgs, params: { shId: '202' } }, exec), /不一致/);
  assert.equal(calls.length, callCount);
  assert.equal(approvalCalls, 0);
  const boundWriteRes = await write.execute(writeArgs, exec);
  assert.equal(boundWriteRes.ok, true);
  assert.ok(boundWriteRes.snapshotId);
  assert.equal(approvalCalls, 0);
  assert.deepEqual(calls.at(-1), { shId, branchId: 7 });
});

test('C2, C4, C6: shares canonical ordinary and super credentials, blocks retired identities, and keeps MMS separate', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  let fetchCalls = 0;
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: async () => { fetchCalls++; } });
  const store = runtime.credStore;
  const chamberDir = path.join(credRoot, 'chamber-sessions');
  const records = path.join(chamberDir, 'sessions');
  fs.mkdirSync(records, { recursive: true });
  const writeFixture = (file, value) => {
    const cipher = fakeProtect('protect', Buffer.from(JSON.stringify(value)).toString('base64'));
    fs.writeFileSync(file, cipher);
    return cipher;
  };
  const main = { schema: 1, shId: '900', branchId: '0', adminId: '7777', chamberName: '合成协会', token: 'current-token', version: '5.11.0' };
  const flat = path.join(chamberDir, '900_0_7777.dpapi');
  const canonical = path.join(records, '900_0_7777.dpapi');
  const flatCipher = writeFixture(flat, { ...main, token: 'flat-token', zToken: '' });
  const flatSession = store.resolveAdminSession({ shId: '900' }).session;
  assert.equal(flatSession.token, 'flat-token');
  assert.equal(Object.hasOwn(flatSession, 'zToken'), false);

  writeFixture(canonical, { ...main, usageCount: 4, lastUsedAt: '2026-12-03T00:00:00Z' });
  assert.equal(store.listWorkbenchAdmin().savedTotal, 1);
  assert.equal(store.resolveAdminSession({ shId: '900' }).session.token, 'current-token');
  const saved = store.saveAdminSession({ ...main, token: 'refreshed-token', savedAt: '2026-12-04T00:00:00Z' });
  assert.equal(saved.usageCount, 5);
  assert.equal(saved.lastUsedAt, '2026-12-04T00:00:00Z');
  assert.equal(store.expireAdminSession(main), false);
  assert.equal(fs.readFileSync(flat, 'utf8'), flatCipher);

  const old = { ...main, shId: '901', token: 'old-authorization', zToken: 'old-secondary', cookies: [{ value: 'old-cookie' }] };
  const oldFile = path.join(records, '901_0_7777.dpapi');
  const oldCipher = writeFixture(oldFile, old);
  const singleton = path.join(chamberDir, 'session.dpapi');
  const singletonCipher = writeFixture(singleton, { ...old, shId: '902' });
  assert.equal(store.listAdmin({ shId: '902', includeExpired: true }).total, 0);
  assert.equal(fs.readFileSync(singleton, 'utf8'), singletonCipher);
  const oldIdentity = store.listWorkbenchAdmin().items.find(item => item.shId === '901');
  assert.equal(oldIdentity.reauthRequired, true);
  assert.doesNotMatch(JSON.stringify(oldIdentity), /old-(?:authorization|secondary|cookie)/);
  const reauthError = { code: 'SESSION_REAUTH_REQUIRED' };
  assert.throws(() => store.resolveAdminSession({ shId: '901' }), reauthError);
  assert.throws(() => store.saveAdminSession(old), reauthError);
  assert.throws(() => buildSignedRequest({ service: 'admin', routePath: '/test', session: old }), reauthError);
  const auth = createXhyTools(runtime).find(tool => tool.name === 'xhy_auth');
  await assert.rejects(() => auth.execute({ action: 'verify', shId: '901' }), reauthError);
  assert.equal(fetchCalls, 0);
  assert.equal(fs.readFileSync(oldFile, 'utf8'), oldCipher);

  writeFixture(path.join(chamberDir, 'imported-identities.dpapi'), { schema: 1, keys: ['900_0_7777'] });
  fs.unlinkSync(canonical);
  assert.equal(store.expireAdminSession(saved), false);
  assert.equal(fs.existsSync(canonical), false);
  assert.equal(store.listAdmin({ shId: '900' }).total, 0);
  assert.equal(fs.readFileSync(flat, 'utf8'), flatCipher);

  const first = store.saveAdminSession({ ...main, shId: '806', loginMobile: '13800138001' });
  const second = store.saveAdminSession({ ...main, shId: '225', loginMobile: '13900139002' });
  assert.equal(store.resolveMobileForChamber({ shId: '806' }).mobile, '13800138001');
  assert.equal(store.resolveMobileForChamber({ shId: '225' }).mobile, '13900139002');
  assert.equal(store.expireAdminSession(second), true);
  assert.equal(store.resolveAdminSession({ shId: '806' }).session.token, first.token);
  assert.throws(() => store.resolveAdminSession({ shId: '225' }), { code: 'SESSION_EXPIRED' });

  writeFixture(path.join(credRoot, 'super-session.dpapi'), { schema: 1, token: 'older-super', zToken: 'retired-super-field' });
  assert.equal(Object.hasOwn(store.loadSuperSession(), 'zToken'), false);
  store.saveSuperSession({ token: 'Bearer new-super' });
  const superSession = store.loadSuperSession();
  assert.equal(superSession.token, 'new-super');
  assert.equal(store.expireSuperSession({ token: 'older-super' }), false);
  for (const [service, session] of [['admin', first], ['super', superSession], ['super-admin-path', superSession]]) {
    const { init } = buildSignedRequest({ service, routePath: '/test', session, expectedShId: first.shId });
    assert.ok(init.headers.Authorization.startsWith('Bearer '));
    assert.equal(Object.keys(init.headers).some(name => name.toLowerCase() === 'z-token'), false);
  }

  const mms = { shId: '806', userId: '999999999999999999', token: 'mms-primary', zToken: 'mms-secondary', version: '5.10.0' };
  store.saveMmsSession(mms);
  const mmsSession = store.resolveMmsSession({ shId: '806' }).session;
  assert.equal(mmsSession.userId, mms.userId);
  const mmsRequest = buildSignedRequest({ service: 'mms', routePath: '/mms/my/userInfo', session: mmsSession });
  assert.equal(mmsRequest.init.headers['Z-TOKEN'], mms.zToken);
});

test('C3: repository contains zero slider CAPTCHA solving or bypass code', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'captcha-slider.cjs')), false);
  const authCode = fs.readFileSync(path.join(ROOT, 'dsh-plugin/src/auth-login.mjs'), 'utf8');
  assert.ok(!/attemptSlider|captcha-slider|autoSlider|dragAndDrop/i.test(authCode));
});

test('C2, C4, C6: saved-session search finds legacy and expired identities by association name before limiting results', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect });
  const chamberDir = path.join(credRoot, 'chamber-sessions', 'sessions');
  fs.mkdirSync(chamberDir, { recursive: true });
  const legacy = {
    schema: 1, shId: '900', branchId: '0', adminId: '1001', chamberName: '海州 ＡＢＣ 数字产业协会',
    adminName: '值班管理员', savedAt: '2026-01-01T00:00:00Z', expired: true,
    token: 'search-fixture-token', zToken: 'search-fixture-ztoken', loginMobile: '19900000000',
  };
  const saveFixture = (filename, session) => {
    fs.writeFileSync(path.join(chamberDir, filename), fakeProtect('protect', Buffer.from(JSON.stringify(session)).toString('base64')));
  };
  const { zToken, ...singleAuthorization } = legacy;
  saveFixture('900_0_1001.dpapi', legacy);
  saveFixture('900_55_1002.dpapi', { ...singleAuthorization, branchId: '55', adminId: '1002' });
  for (let index = 0; index < 51; index++) {
    const shId = String(1000 + index);
    saveFixture(`${shId}_0_1001.dpapi`, {
      ...singleAuthorization, shId, chamberName: `示例协会 ${index}`, adminName: '海州 ABC 联络员', expired: false,
    });
  }
  assert.equal(runtime.credStore.listAdmin({ includeExpired: true, limit: 50 }).items.some(session => session.shId === '900'), false);

  const handler = createApiHandler(runtime);
  const res = { setHeader() {}, end(body) { this.body = body; } };
  const query = new URLSearchParams({ q: '  abc 海州  ' });
  await handler({ method: 'GET', url: `/api/xhy-admin/admin-sessions?${query}` }, res);
  assert.equal(res.statusCode, 200);
  assert.doesNotMatch(res.body, /search-fixture-(?:token|ztoken)|19900000000/);
  const { total, items } = JSON.parse(res.body);
  assert.equal(total, 2);
  const identities = items.map(({ shId, branchId, adminId, expired, reauthRequired }) => [shId, branchId, adminId, expired, Boolean(reauthRequired)]);
  assert.deepEqual(identities.sort((a, b) => a[1].localeCompare(b[1])), [
    ['900', '0', '1001', true, true],
    ['900', '55', '1002', true, false],
  ]);
});

test('C4: blocks wrong association, super-admin shId mismatch (0 approvals / 0 network), and ambiguous multi-identity', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  let approvals = 0;
  let network = 0;
  const runtime = createRuntime({
    credRoot,
    stateDir,
    protectFn: fakeProtect,
    fetcher: async () => { network++; return new Response(JSON.stringify({ errno: 0, data: {} }), { status: 200 }); },
  });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'tok-a', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '5054', adminId: '1002', chamberName: '山东省卒中学会', adminName: '乙', token: 'tok-b', version: '5.10.0' });
  runtime.credStore.saveSuperSession({ token: 'super-tok' });

  await assert.rejects(() => runtime.http.executeRead({ op: 'job.listV2', chamber: '山东省卒中学会' }), /多个有效管理\/分会身份/);
  await assert.rejects(() => runtime.http.executeRead({ op: 'user.memberList', shId: '806', branchId: '0', adminId: '1001', params: { shId: '999' } }), /不一致/);

  // R03: super-admin field request with conflicting outer shId and params.shId fails with 0 approvals and 0 network calls.
  await assert.rejects(() => runtime.http.executeWrite({
    op: 'super.field.delete',
    shId: '806',
    params: { shId: '999', id: '12' },
    requestApproval: async () => { approvals++; return 'allowed-once'; },
  }), /不一致/);
  assert.equal(approvals, 0);
  assert.equal(network, 0);

  const selected = { chamber: '山东省卒中学会', shId: '806', branchId: '5054', adminId: '1002' };
  let loginTarget;
  const handler = createApiHandler({ authService: {
    async loginAdmin(target) {
      loginTarget = target;
      return { status: 'logged_in' };
    },
  } });
  const res = { setHeader() {}, end() {} };
  await handler({
    method: 'POST', url: '/api/xhy-admin/auth/login-admin',
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(selected)); },
  }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(loginTarget, { ...selected, mobile: undefined });
});

test('C2, C4, C6: super credential updates sync a paged directory in the background and preserve existing sessions on failure', async () => {
  const temp = makeTempEnv();
  const remotePages = [];
  let failSecondPage = false;
  let releaseFirstPage;
  const firstPage = new Promise(resolve => { releaseFirstPage = resolve; });
  const directoryRows = Array.from({ length: 30 }, (_, index) => ({ id: String(500 + index), name: `示例协会 ${index}` }));
  const remoteOnly = '9223372036854775806';
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    promptSuper: () => ({ token: 'fixture-directory-token' }),
    fetcher: async (url, init) => {
      const request = new URL(url);
      assert.equal(request.pathname, '/superAdmin/chamber/list');
      assert.equal(init.method, 'GET');
      assert.equal(init.headers.Authorization, 'Bearer fixture-directory-token');
      const page = Number(request.searchParams.get('page'));
      remotePages.push(page);
      if (page === 1) {
        await firstPage;
        return Response.json({ errno: 0, data: { total: 31, list: directoryRows } });
      }
      if (failSecondPage) return Response.json({ errno: 0, data: { total: 31, list: [directoryRows[0]] } });
      return new Response(`{"errno":0,"data":{"total":"31","list":[{"id":${remoteOnly},"name":"北港数字产业协会","token":"fixture-row-private","mobile":"19900000000"}]}}`);
    },
  });
  const local = { shId: '500', branchId: '0', adminId: '77', chamberName: '示例协会 0', token: 'fixture-admin-token' };
  runtime.credStore.saveAdminSession(local);
  runtime.credStore.saveAdminSession({ ...local, branchId: '55', adminId: '78' });
  const handler = createApiHandler(runtime);

  const updated = await workbenchRequest(handler, '/auth/prompt-super', {});
  assert.equal(updated.status, 200);
  assert.equal((await workbenchRequest(handler, '/chamber-directory')).data.state, 'syncing');
  assert.equal((await workbenchRequest(handler, '/overview')).data.admin.total, 2);
  const sync = runtime.chamberDirectory.sync();
  releaseFirstPage();
  assert.equal(await sync, true);
  assert.deepEqual(remotePages, [1, 2]);

  const overview = (await workbenchRequest(handler, '/overview')).data;
  assert.equal(overview.directory.count, 31);
  assert.equal(overview.admin.savedTotal, 2);
  assert.equal(overview.admin.total, 32);
  assert.equal(overview.admin.items.filter(row => row.shId === '500').length, 2);
  assert.ok(overview.admin.items.filter(row => row.shId === '500').every(row => !row.unlogged));
  const found = { shId: remoteOnly, chamberName: '北港数字产业协会', unlogged: true };
  assert.deepEqual((await workbenchRequest(handler, '/admin-sessions?offset=30')).data.items.at(-1), found);
  const query = new URLSearchParams({ q: '北港 数字' });
  assert.deepEqual((await workbenchRequest(handler, `/admin-sessions?${query}`)).data.items, [found]);
  assert.doesNotMatch(JSON.stringify([updated, overview]), /fixture-(?:directory|admin)-|fixture-row-private|19900000000|"scope"/);

  failSecondPage = true;
  assert.equal(await runtime.chamberDirectory.sync(), false);
  assert.equal((await workbenchRequest(handler, '/chamber-directory')).data.state, 'failed');
  assert.deepEqual((await workbenchRequest(handler, `/admin-sessions?${query}`)).data.items, [found]);
  const reopened = createRuntime({ ...temp, protectFn: temp.fakeProtect, fetcher: async () => assert.fail('cache read must stay local') });
  assert.deepEqual((await workbenchRequest(createApiHandler(reopened), `/admin-sessions?${query}`)).data.items, [found]);

  const beforeMismatch = remotePages.length;
  const wrong = await workbenchRequest(handler, '/auth/login-directory', { chamber: '另一个协会', shId: remoteOnly });
  assert.equal(wrong.data.code, 'ASSOCIATION_CONFIRMATION_REQUIRED');
  assert.equal(remotePages.length, beforeMismatch);
});

test('C2, C4: a superseded directory response cannot replace the current super administrator directory', async () => {
  const temp = makeTempEnv();
  let releaseOld;
  const delayedResponse = new Promise(resolve => { releaseOld = resolve; });
  let nextToken = 'fixture-first-super';
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    promptSuper: () => ({ token: nextToken }),
    fetcher: async (_url, { headers }) => {
      if (headers.Authorization === 'Bearer fixture-first-super') {
        await delayedResponse;
        return Response.json({ errno: 0, data: { total: 1, list: [{ id: 100, name: '旧名单协会' }] } });
      }
      return Response.json({ errno: 0, data: { total: 1, list: [{ id: 200, name: '当前名单协会' }] } });
    },
  });
  runtime.authService.updateSuperSession();
  const oldSync = runtime.chamberDirectory.sync();
  nextToken = 'fixture-second-super';
  runtime.authService.updateSuperSession();
  assert.equal(await runtime.chamberDirectory.sync(), true);
  releaseOld();
  assert.equal(await oldSync, false);
  assert.deepEqual((await workbenchRequest(createApiHandler(runtime), '/admin-sessions')).data.items, [
    { shId: '200', chamberName: '当前名单协会', unlogged: true },
  ]);
});

test('C2, C3, C4, C6: login from the directory confirms a masked default, waits for a human, and saves the exact identity', { timeout: 10000 }, async () => {
  const temp = makeTempEnv();
  const defaultMobile = '19900001001';
  const boundMobile = '19900001002';
  const otherMobile = '19900001003';
  const associations = [
    { id: '701', name: '确认默认号协会' },
    { id: '702', name: '已有号码协会' },
    { id: '703', name: '输入号码协会' },
    { id: '704', name: '取消登录协会' },
  ];
  let target = associations[0];
  let smsRequested;
  let markSliderDone;
  let smsLookups = 0;
  const gotToSlider = new Promise(resolve => { smsRequested = resolve; });
  const sliderDone = new Promise(resolve => { markSliderDone = resolve; });
  const selections = [];
  const phonePrompts = [];
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    promptMobile(chamber, options) {
      phonePrompts.push({ chamber, ...options });
      if (target.id === '704') throw Object.assign(new Error('已取消输入登录手机号。'), { code: 'USER_CANCELLED' });
      return target.id === '701' ? { useDefault: true } : otherMobile;
    },
    fetcher: async url => {
      const pathname = new URL(url).pathname;
      if (pathname === '/superAdmin/chamber/list') return Response.json({ errno: 0, data: { total: associations.length, list: associations } });
      if (pathname === '/superAdmin/smsCode') {
        smsLookups++;
        return Response.json({ errno: 0, data: '123456' });
      }
      assert.ok(pathname.endsWith('/chamber_admin/getAdminByUserId'));
      return Response.json({ errno: 0, data: {} });
    },
    async launchBrowser() {
      const selected = target;
      const inputs = new Map();
      let submitted = false;
      const form = {
        filter() { return this; },
        async waitFor() {},
        getByPlaceholder(placeholder) {
          return {
            async fill(value) {
              inputs.set(placeholder, value);
              if (placeholder !== '请输入手机号') return;
              selections.push([selected.id, value]);
              if (selected.id !== '701') throw new Error(`synthetic browser error with ${value}`);
            },
            async inputValue() { return inputs.get(placeholder); },
          };
        },
        getByText: () => ({ async click() { smsRequested(); } }),
        getByRole: () => ({ async click() { submitted = true; } }),
      };
      const page = {
        async goto() {},
        locator: () => form,
        getByPlaceholder: () => ({ filter() { return this; }, async count() { return 1; } }),
        getByText: () => ({ waitFor: () => sliderDone }),
        url: () => `https://www.shanghuiyi.com/console/#/${submitted ? 'home' : 'login'}`,
        isClosed: () => false,
        async evaluate(readPage) {
          const storage = {
            _XHY_AUTHORIZATION_: 'fixture-login-token', shId: selected.id,
            _XHY_ADMIN_ID_: '8123', shortName: selected.name,
            currentIdentity: JSON.stringify({ branchId: '0' }),
          };
          return runInNewContext('(' + readPage + ')()', {
            localStorage: { getItem: key => storage[key] ?? null },
            document: { scripts: [{ src: '/console-vue/5.11.0.1202.2331/app.js' }] },
            navigator: { userAgent: 'fixture-agent' },
          });
        },
      };
      return {
        async newContext() { return { async newPage() { return page; }, async cookies() { return []; } }; },
        isConnected: () => true,
        async close() {},
      };
    },
  });
  runtime.credStore.saveSuperSession({ token: 'fixture-super' });
  runtime.credStore.saveDefaultMobile(defaultMobile);
  runtime.credStore.saveChamberMobile('702', boundMobile);
  assert.equal(await runtime.chamberDirectory.sync(), true);
  const handler = createApiHandler(runtime);
  const login = () => workbenchRequest(handler, '/auth/login-directory', { shId: target.id, chamber: target.name });

  const pending = login();
  await gotToSlider;
  assert.equal(smsLookups, 0);
  assert.deepEqual(phonePrompts, [{ chamber: target.name, shId: target.id, defaultMobileHint: '199****1001' }]);
  markSliderDone();
  const loggedIn = await pending;
  assert.equal(loggedIn.status, 200);
  assert.equal(loggedIn.data.identity.shId, '701');
  assert.equal(loggedIn.data.maskedMobile, '199****1001');
  assert.equal(runtime.credStore.resolveMobileForChamber({ shId: '701' }).mobile, defaultMobile);
  assert.equal(runtime.credStore.listWorkbenchAdmin({ directory: runtime.credStore.loadChamberDirectory().entries }).items[0].unlogged, undefined);
  assert.doesNotMatch(JSON.stringify(loggedIn), /fixture-login-|123456|19900001001/);

  target = associations[1];
  assert.doesNotMatch(JSON.stringify(await login()), /19900001002/);
  assert.equal(phonePrompts.length, 1);
  target = associations[2];
  assert.doesNotMatch(JSON.stringify(await login()), /19900001003/);
  assert.equal(phonePrompts.length, 2);
  assert.deepEqual(selections, [['701', defaultMobile], ['702', boundMobile], ['703', otherMobile]]);
  target = associations[3];
  assert.equal((await login()).data.code, 'USER_CANCELLED');
  assert.equal(selections.length, 3);
  assert.equal(smsLookups, 1);
});

test('C4: conflicting association name and ID wait for a human choice before reads or writes', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const dispatched = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const params = init.body ? new URLSearchParams(init.body) : new URL(url).searchParams;
      dispatched.push(params.get('shId'));
      return Response.json({ errno: 0, data: {} });
    },
  });
  const base = { branchId: '0', token: 'fixture-token' };
  runtime.credStore.saveAdminSession({ ...base, shId: '101', adminId: '11', chamberName: '甲协会' });
  runtime.credStore.saveAdminSession({ ...base, shId: '202', adminId: '22', chamberName: '乙甲协会' });
  const conflict = { chamber: '甲协会', shId: '202' };
  assert.throws(() => runtime.credStore.resolveAdminSession(conflict), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
  assert.equal(runtime.credStore.resolveAdminSession({ chamber: ' 乙甲 ', shId: '202' }).session.adminId, '22');

  const exec = { agent: {}, signal: new AbortController().signal, callId: 'scope-choice' };
  const opened = Promise.withResolvers();
  const submitted = Promise.withResolvers();
  let questions = 0;
  let approvals = 0;
  let askUser = request => { opened.resolve(request); return submitted.promise; };
  let approve = () => 'denied';
  const tools = createXhyTools({
    ...runtime,
    askUser: request => { questions++; return askUser(request); },
    requestApproval: request => { approvals++; return approve(request); },
  });
  const read = tools.find(t => t.name === 'xhy_read');
  const write = tools.find(t => t.name === 'xhy_write');
  const job = { op: 'job.listV2' };
  const edit = { ...conflict, op: 'activity.online', params: { id: '1' } };
  const pick = label => ({ answers: [{ id: 'association', selected: [label] }] });
  const pipeline = read.execute({ ...conflict, steps: [job, job] }, exec);
  const request = await opened.promise;
  assert.equal(request.agent, exec.agent);
  assert.equal(request.signal, exec.signal);
  const [question] = request.questions;
  assert.match(question.question, /甲协会.*202.*乙甲协会/);
  assert.deepEqual(question.options.map(option => option.label), ['甲协会（编号 101）', '乙甲协会（编号 202）', '取消本次操作']);
  assert.doesNotMatch(JSON.stringify(question), /fixture-token|fixture-ztoken/);
  assert.deepEqual(dispatched, []);
  submitted.resolve(pick(question.options[0].label));
  await pipeline;
  assert.equal(questions, 1);
  assert.deepEqual(dispatched, ['101', '101']);

  dispatched.length = 0;
  askUser = () => pick(question.options[2].label);
  await assert.rejects(() => write.execute(edit, exec), /未确认目标协会/);
  assert.equal(questions, 2);
  assert.equal(approvals, 0);
  assert.deepEqual(dispatched, []);
  assert.deepEqual(runtime.ledger.listWrites(), []);
  askUser = () => pick(question.options[1].label);
  const done = await write.execute(edit, exec);
  assert.equal(done.identity.shId, '202');
  assert.ok(done.snapshotId);
  assert.deepEqual(dispatched, ['202']);
  assert.equal(approvals, 0);

  dispatched.length = 0;
  askUser = () => pick(question.options[0].label);
  await assert.rejects(() => read.execute({ ...job, ...conflict, adminId: '22' }, exec), { code: 'SESSION_NOT_FOUND' });
  await assert.rejects(() => read.execute({ ...job, ...conflict, params: { shId: '202' } }, exec), /不一致/);
  await assert.rejects(() => write.execute({
    ...conflict, op: 'activity_user.updateNote', params: { shId: '202', id: '1', note: '示例' },
    snapshot: { op: 'activity_user.report', params: { id: '1' } },
  }, exec), /不一致/);
  for (const reply of [pick('取消本次操作'), { answers: [] }, pick('其他协会')]) {
    askUser = () => reply;
    await assert.rejects(() => write.execute(edit, exec), { code: 'USER_CANCELLED' });
  }
  const controller = new AbortController();
  askUser = () => { controller.abort(); return pick(question.options[1].label); };
  await assert.rejects(() => write.execute(edit, { ...exec, signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(() => runtime.http.executeRead({ ...job, ...conflict }), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
  await assert.rejects(() => write.execute(edit), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
  assert.equal(approvals, 0);
  assert.deepEqual(dispatched, []);
  assert.equal(runtime.ledger.listWrites().length, 1);

  askUser = () => { throw Object.assign(new Error('No provider'), { code: 'NO_PROVIDER' }); };
  await assert.rejects(() => read.execute({ ...job, ...conflict }, exec), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
  assert.deepEqual(dispatched, []);
  await read.execute({ ...job, chamber: '乙甲', shId: '202' }, exec);
  askUser = () => ({ answers: [{ id: 'association', selected: [], custom: '甲协会' }] });
  await read.execute({ ...job, ...conflict }, exec);
  assert.deepEqual(dispatched, ['202', '101']);
});

test('C5: write ledger blocks duplicates and retains pending, unknown, and explicit idempotency keys past 500 entries across restart', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  let calls = 0;
  const fetcher = async (url) => {
    calls++;
    if (url.includes('/activity_user/report')) return new Response(JSON.stringify({ errno: 0, data: { id: '42', remark: '旧备注' } }), { status: 200 });
    return new Response(JSON.stringify({ errno: 0, data: { ok: true } }), { status: 200 });
  };
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'tok-a', version: '5.10.0' });

  const first = await runtime.http.executeWrite({
    op: 'activity_user.updateNote',
    chamber: '山东省卒中学会',
    params: { id: '42', remark: '新备注' },
    snapshot: { op: 'activity_user.report', params: { id: '42' } },
    idempotencyKey: 'remark-42-v1',
  });
  assert.equal(first.ok, true);
  assert.equal(calls, 2);

  await assert.rejects(() => runtime.http.executeWrite({
    op: 'activity_user.updateNote',
    chamber: '山东省卒中学会',
    params: { id: '42', remark: '新备注' },
    snapshot: { op: 'activity_user.report', params: { id: '42' } },
    idempotencyKey: 'remark-42-v1',
  }), /检测到重复写入/);

  // R05: >500 ledger entries + restart MUST still keep pending, unknown, and explicit user keys.
  const ledgerFile = path.join(stateDir, 'write-ledger.json');
  const seeded = { entries: {} };
  const oldTime = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  seeded.entries['auto:unknown-old'] = { writeId: 'w_unk', key: 'auto:unknown-old', status: 'unknown', path: '/x', createdAt: oldTime };
  seeded.entries['auto:pending-old'] = { writeId: 'w_pend', key: 'auto:pending-old', status: 'pending', path: '/y', createdAt: oldTime };
  seeded.entries['user:explicit-old'] = { writeId: 'w_exp', key: 'user:explicit-old', status: 'completed', path: '/z', createdAt: oldTime };
  for (let i = 0; i < 520; i++) {
    seeded.entries[`auto:done-${i}`] = { writeId: `w_${i}`, key: `auto:done-${i}`, status: 'completed', path: '/done', createdAt: oldTime };
  }
  fs.writeFileSync(ledgerFile, JSON.stringify(seeded), 'utf8');

  const restartedLedger = createWriteLedger({ stateDir });
  restartedLedger.beginWrite({ key: 'auto:new-521', isExplicitKey: false, summary: 'new', target: { shId: '806' }, routePath: '/n' });
  assert.throws(() => restartedLedger.beginWrite({ key: 'auto:unknown-old', isExplicitKey: false, summary: 'retry', target: { shId: '806' }, routePath: '/x' }), /检测到重复写入/);
  assert.throws(() => restartedLedger.beginWrite({ key: 'auto:pending-old', isExplicitKey: false, summary: 'retry', target: { shId: '806' }, routePath: '/y' }), /检测到重复写入/);
  assert.throws(() => restartedLedger.beginWrite({ key: 'user:explicit-old', isExplicitKey: true, summary: 'retry', target: { shId: '806' }, routePath: '/z' }), /检测到重复写入/);
});

test('C6: never leaks secrets/SMS codes, blocks sensitive multipart paths, and routes COS upload to /resource/cos/authV2', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const seenUrls = [];
  let cosCredsSeen = null;
  class FakeCOS {
    constructor(opts) { cosCredsSeen = opts; }
    putObject(req, cb) { cb(null, { statusCode: 200 }); }
  }
  const runtime = createRuntime({
    credRoot,
    stateDir,
    protectFn: fakeProtect,
    COS: FakeCOS,
    fetcher: async (url) => {
      seenUrls.push(url);
      if (url.includes('/resource/cos/authV2')) {
        return new Response(JSON.stringify({
          errno: 0,
          data: { key: 'uploads/test.png', credentials: { tmpSecretId: 'TMP_ID_123', tmpSecretKey: 'TMP_KEY_456', sessionToken: 'TMP_TOK_789' } },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ errno: 0, data: '889900' }), { status: 200 });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'SECRET_TOKEN_987654', version: '5.10.0', loginMobile: '13800138001' });
  runtime.credStore.saveSuperSession({ token: 'SUPER_SECRET_TOKEN' });
  const tools = createXhyTools({ ...runtime, requestApproval: async () => 'allowed-once' });

  const authTool = tools.find(t => t.name === 'xhy_auth');
  const statusRes = await authTool.execute({ action: 'status', query: '卒中' });
  const dumped = JSON.stringify(statusRes);
  assert.ok(!dumped.includes('SECRET_TOKEN_987654') && !dumped.includes('SECRET_ZTOKEN_987654') && !dumped.includes('13800138001'));

  const findRes = await tools.find(t => t.name === 'xhy_find').execute({ query: '/superAdmin/smsCode' });
  assert.ok(!findRes.includes('super.smsCode') && !findRes.includes('/superAdmin/smsCode'));

  const readTool = tools.find(t => t.name === 'xhy_read');
  const writeTool = tools.find(t => t.name === 'xhy_write');
  await assert.rejects(() => readTool.execute({ service: 'super', method: 'POST', encoding: 'form', path: '/superAdmin/smsCode', params: { mobile: '13800138001' } }), /禁止通过普通读写工具直调/);
  await assert.rejects(() => writeTool.execute({ service: 'super', method: 'POST', encoding: 'form', path: '/superAdmin/smsCode', params: { mobile: '13800138001' } }), /禁止通过普通读写工具直调/);
  await assert.rejects(() => writeTool.execute({ service: 'resource', method: 'POST', encoding: 'form', path: '/cos/authV2', params: {} }), /禁止通过普通读写工具直调/);

  // R09 + C6: block multipart upload of sensitive .key / .dpapi files.
  const secretKeyFile = path.join(dir, 'prod.key');
  fs.writeFileSync(secretKeyFile, 'PRIVATE KEY DATA', 'utf8');
  const mpEntry = runtime.catalog.find({ query: 'import', effect: 'write', limit: 15 }).items.find(e => e.encoding === 'multipart');
  await assert.rejects(() => writeTool.execute({ op: mpEntry.id, chamber: '山东省卒中学会', params: {}, files: { file: secretKeyFile } }, { agent: 't', callId: 'c2' }), /禁止上传凭证目录或私钥/);
  assert.equal(seenUrls.length, 0);

  // R08 + R06: workflow.cos.upload uses /resource/cos/authV2 (NOT /admin/resource/cos/authV2), passes real STS creds to COS, and never leaks them.
  const imgFile = path.join(dir, 'photo.png');
  fs.writeFileSync(imgFile, Buffer.from([137, 80, 78, 71]));
  const wfTool = tools.find(t => t.name === 'xhy_workflow');
  const uploadRes = await wfTool.execute({ name: 'workflow.cos.upload', params: { chamber: '山东省卒中学会', filePath: imgFile } }, { agent: 't', callId: 'c3' });
  assert.equal(uploadRes.ok, true);
  assert.equal(seenUrls.length, 1);
  assert.ok(seenUrls[0].startsWith('https://www.shanghuiyi.com/resource/cos/authV2'));
  assert.ok(!seenUrls[0].includes('/admin/resource/'));
  assert.equal(cosCredsSeen?.SecretKey, 'TMP_KEY_456');
  const uploadStr = JSON.stringify(uploadRes);
  assert.ok(!uploadStr.includes('TMP_KEY_456') && !uploadStr.includes('TMP_TOK_789'));

  const scrubbed = redact({ token: 'abc123456', zToken: 'SECRET_ZTOKEN_987654', nested: 'leak SECRET_TOKEN_987654 here', privateKey: 'PEM' }, ['SECRET_TOKEN_987654']);
  assert.equal(scrubbed.token, '[REDACTED]');
  assert.equal(scrubbed.zToken, '[REDACTED]');
  assert.equal(scrubbed.privateKey, '[REDACTED]');
  assert.ok(!scrubbed.nested.includes('SECRET_TOKEN_987654'));
  assert.deepEqual(redact({ contactSecret: null, permanentCode: '' }), { contactSecret: null, permanentCode: '' });
});

test('C4: snapshots only use read receipts from the selected association and identity', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  let currentRemark = '原始备注';
  const fetcher = async (url, init) => {
    if (url.includes('/activity_user/report')) {
      return new Response(JSON.stringify({ errno: 0, data: { id: '55', remark: currentRemark } }), { status: 200 });
    }
    if (url.includes('/activity_user/updateNote')) {
      const sp = new URLSearchParams(init.body);
      currentRemark = sp.get('remark') || currentRemark;
      return new Response(JSON.stringify({ errno: 0, data: { updated: true } }), { status: 200 });
    }
    return new Response(JSON.stringify({ errno: 0, data: {} }), { status: 200 });
  };
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'tok-a', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '225', branchId: '0', adminId: '2002', chamberName: '协会易内部测试', adminName: '乙', token: 'tok-b', version: '5.10.0' });

  let approvalAsked = false;
  const forgedRes = await runtime.http.executeWrite({
    op: 'activity_user.updateNote',
    chamber: '山东省卒中学会',
    params: { id: '55', remark: '偷改' },
    beforeSnapshot: { id: '55', remark: '伪造原值' },
    requestApproval: async () => { approvalAsked = true; return 'denied'; },
  });
  assert.equal(approvalAsked, false);
  assert.equal(forgedRes.ok, true);
  assert.equal(forgedRes.autonomous, true);
  const forgedSnap = runtime.ledger.getSnapshot(forgedRes.snapshotId);
  assert.equal(forgedSnap.beforeData, null);
  assert.equal(forgedSnap.snapshotSource, 'metadata-only');

  // C4: a read receipt from another association must not supply the snapshot.
  const otherRead = await runtime.http.executeRead({ op: 'activity_user.report', chamber: '协会易内部测试', params: { id: '55' } });
  const crossRes = await runtime.http.executeWrite({
    op: 'activity_user.updateNote',
    chamber: '山东省卒中学会',
    params: { id: '55', remark: '跨协会偷改' },
    beforeReadId: otherRead.readReceiptId,
    requestApproval: async () => { approvalAsked = true; return 'denied'; },
  });
  assert.equal(approvalAsked, false);
  assert.equal(crossRes.ok, true);
  const crossSnap = runtime.ledger.getSnapshot(crossRes.snapshotId);
  assert.equal(crossSnap.beforeData, null);
  assert.equal(crossSnap.snapshotSource, 'metadata-only');
  currentRemark = '原始备注';

  // R04: host-verified readReceiptId allows autonomous reversible write & persists real pre-change value.
  approvalAsked = false;
  const readBefore = await runtime.http.executeRead({ op: 'activity_user.report', chamber: '山东省卒中学会', params: { id: '55' } });
  const editRes = await runtime.http.executeWrite({
    op: 'activity_user.updateNote',
    chamber: '山东省卒中学会',
    params: { id: '55', remark: '修改后备注' },
    beforeReadId: readBefore.readReceiptId,
    requestApproval: async () => { approvalAsked = true; return 'allowed-once'; },
  });
  assert.equal(editRes.ok, true);
  assert.equal(editRes.autonomous, true);
  assert.equal(approvalAsked, false);
  assert.equal(currentRemark, '修改后备注');
  assert.equal(runtime.ledger.getSnapshot(editRes.snapshotId).beforeData.remark, '原始备注');

  // R04: restoreSnapshot reads live current value ("修改后备注") before restoring ("原始备注") so the restore itself has a real snapshot!
  const restoreRes = await runtime.workflows.run({
    name: 'workflow.snapshot.restore',
    params: { snapshotId: editRes.snapshotId },
    requestApproval: async () => { approvalAsked = true; return 'allowed-once'; },
  });
  assert.equal(restoreRes.ok, true);
  assert.equal(restoreRes.autonomous, true);
  assert.equal(approvalAsked, false);
  assert.equal(currentRemark, '原始备注');
  assert.equal(runtime.ledger.getSnapshot(restoreRes.snapshotId).beforeData.remark, '修改后备注');
});

test('C5: conflicting read paths cannot dispatch writes and unknown writes still block duplicates', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  let dispatched = 0;
  const fetcher = async () => {
    dispatched++;
    return new Response(JSON.stringify({ errno: 0, data: { done: true } }), { status: 200 });
  };
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '山东省卒中学会', adminName: '甲', token: 'tok-a', version: '5.10.0' });

  // C5: a conflicting read cannot bypass the write ledger.
  await assert.rejects(() => runtime.http.executeRead({ op: 'job.listV2', path: '/activity/delete', method: 'POST', chamber: '山东省卒中学会' }), /冲突/);
  assert.equal(dispatched, 0);

  const rareUnknown = runtime.catalog.find({ query: '/activity/online' }).items[0];
  assert.ok(rareUnknown && rareUnknown.effect === 'unknown');

  let unknownApprovalCalls = 0;
  const writeRequest = {
    op: rareUnknown.id,
    chamber: '山东省卒中学会',
    params: { id: '1' },
    requestApproval: async () => { unknownApprovalCalls++; return 'denied'; },
  };
  const allowed = await runtime.http.executeWrite(writeRequest);
  assert.equal(allowed.ok, true);
  assert.equal(allowed.autonomous, true);
  assert.equal(unknownApprovalCalls, 0);
  assert.equal(dispatched, 1);
  const unknownSnap = runtime.ledger.getSnapshot(allowed.snapshotId);
  assert.equal(unknownSnap.beforeData, null);
  assert.equal(unknownSnap.snapshotSource, 'metadata-only');
  await assert.rejects(() => runtime.http.executeWrite(writeRequest), { code: 'DUPLICATE_WRITE_BLOCKED' });
  assert.equal(dispatched, 1);

  assert.equal(signParams({ shId: '216', page: 1, size: 100, keyword: '', memberType: 2, searchCondition: [] }, 1789881252901, 'KKFSn7jU').sign, '80716e67124acf6d9aec7710b7967194');
});

test('C4: imported candidates cannot dispatch and reviewed reads use the confirmed association scope', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const requests = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      requests.push({ url: new URL(url), method: init.method });
      return Response.json({ errno: 0, data: { list: [] } });
    },
  });
  runtime.credStore.saveAdminSession({
    shId: '806', branchId: '0', adminId: '1001', chamberName: '协会易内部测试', token: 'tok-demo-admin',
  });
  runtime.credStore.saveAdminSession({
    shId: '806', branchId: '10', adminId: '1002', chamberName: '协会易内部测试', token: 'tok-demo-branch',
  });
  let approvals = 0;
  const tools = createXhyTools({
    ...runtime, requestApproval: async () => { approvals++; return 'allowed-once'; },
  });
  const find = tools.find(tool => tool.name === 'xhy_find');
  const read = tools.find(tool => tool.name === 'xhy_read');
  const write = tools.find(tool => tool.name === 'xhy_write');
  const candidate = runtime.catalog.find({ query: 'POST /admin/cert/classificationFields' }).items[0];
  assert.ok(candidate?.discoveryOnly);
  const discovered = await find.execute({ query: 'POST /admin/cert/classificationFields' });
  assert.equal(discovered.split('\n')[1]?.split('\t')[0], candidate.id);
  assert.match(await find.execute({ ops: [candidate.id] }), /仅供发现/);
  const target = { shId: '806', branchId: '0', adminId: '1001' };
  const branchTarget = { shId: '806', branchId: '10', adminId: '1002' };

  await assert.rejects(() => write.execute({ op: candidate.id, ...target }), { code: 'CATALOG_DISCOVERY_ONLY' });
  for (const path of ['/cert/classificationFields', '/admin/cert/classificationFields/']) {
    await assert.rejects(() => write.execute({ path, method: 'POST', ...target }),
      { code: 'CATALOG_DISCOVERY_ONLY' });
  }
  for (const [op, path, method] of [
    ['declaration.getHistoryRelationList', '/admin/declaration/getHistoryRelationList', 'POST'],
    ['declaration.getExpertsByRecordId', '/admin/declaration/getExpertsByRecordId', 'GET'],
    ['declaration.removeExpertToRecord', '/admin/declaration/removeExpertToRecord', 'POST'],
    ['practitioner.addRegistrationType', '/admin/practitioner/addRegistrationType', 'POST'],
    ['practitioner.updateRegistrationType', '/admin/practitioner/updateRegistrationType', 'POST'],
    ['practitioner.deleteRegistrationType', '/admin/practitioner/deleteRegistrationType', 'POST'],
    ['practitioner.modifyRecords', '/admin/practitioner/modifyRecords', 'GET'],
  ]) {
    await assert.rejects(() => read.execute({ op, ...target }), { code: 'CATALOG_DISCOVERY_ONLY' });
    await assert.rejects(() => write.execute({ path, method, ...target }), { code: 'CATALOG_DISCOVERY_ONLY' });
  }
  await assert.rejects(() => write.execute({
    service: 'super', path: '/admin/cert/classificationFields', method: 'POST', ...target,
  }), { code: 'CATALOG_DISCOVERY_ONLY' });
  await assert.rejects(() => read.execute({
    op: 'requestOptionUrl', path: '/admin/activity_checkImg/getcollectcode_preserve', ...target,
  }), { code: 'NOT_READ_OPERATION' });
  await assert.rejects(() => read.execute({
    op: 'activityVote.list', shId: '806', branchId: '10', adminId: '1002', params: { activityId: '88' },
  }), { code: 'ASSOCIATION_SCOPE_REQUIRED' });
  await assert.rejects(() => read.execute({
    op: 'cert.auditDetail', shId: '806', branchId: '10', adminId: '1002', params: { changeId: '42' },
  }), { code: 'ASSOCIATION_SCOPE_REQUIRED' });
  await assert.rejects(() => read.execute({
    path: '/admin/pay_notify/wxReconcile/detail', params: { reconcileId: '42' }, ...branchTarget,
  }), { code: 'ASSOCIATION_SCOPE_REQUIRED' });
  await assert.rejects(() => read.execute({
    op: 'training.trainingUsers', params: { courseId: '42' }, ...branchTarget,
  }), { code: 'ASSOCIATION_SCOPE_REQUIRED' });
  await assert.rejects(() => read.execute({
    op: 'stage.instance.syncPreview', params: { instanceId: '42' }, ...branchTarget,
  }), { code: 'ASSOCIATION_SCOPE_REQUIRED' });
  assert.equal(approvals, 0);
  assert.deepEqual(requests, []);

  const result = await read.execute({
    path: '/admin/cert/classificationFields', method: 'GET', params: { classificationId: '15' }, ...target,
  });
  assert.equal(result.ok, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'GET');
  assert.equal(requests[0].url.pathname, '/admin/cert/classificationFields');
  assert.equal(requests[0].url.searchParams.get('classificationId'), '15');
  assert.equal(requests[0].url.searchParams.get('shId'), '806');

  const audit = await read.execute({ op: 'cert.auditDetail', params: { changeId: '42' }, ...target });
  assert.equal(audit.ok, true);
  assert.equal(requests.at(-1).method, 'GET');
  assert.equal(requests.at(-1).url.pathname, '/admin/cert/auditDetail');
  assert.equal(requests.at(-1).url.searchParams.get('changeId'), '42');
  assert.equal(requests.at(-1).url.searchParams.get('shId'), '806');

  const offlinePay = await read.execute({
    op: 'pay_notify.offlinePayRecords', params: { page: 2, limit: 10 }, ...branchTarget,
  });
  assert.equal(offlinePay.ok, true);
  assert.equal(requests.at(-1).method, 'GET');
  assert.equal(requests.at(-1).url.pathname, '/admin/pay_notify/offlinePayRecords');
  assert.equal(requests.at(-1).url.searchParams.get('shId'), '806');
  assert.equal(requests.at(-1).url.searchParams.get('branchId'), '10');

  const membership = await read.execute({ op: 'memberShip.list', params: { page: 1 }, ...branchTarget });
  assert.equal(membership.ok, true);
  assert.equal(requests.at(-1).method, 'GET');
  assert.equal(requests.at(-1).url.pathname, '/admin/memberShip/list');
  assert.equal(requests.at(-1).url.searchParams.get('shId'), '806');
  assert.equal(requests.at(-1).url.searchParams.get('branchId'), '10');
  assert.equal(approvals, 0);
});

test('C4, C5: catalog migrations and backend writes are enforced by operation ID and concrete path', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const requested = [];
  let approvals = 0;
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      requested.push([new URL(url).pathname, init.method]);
      return Response.json({ errno: 0, data: [] });
    },
  });
  runtime.credStore.saveAdminSession({
    shId: '806', branchId: '0', adminId: '1001', chamberName: '协会易内部测试', token: 'tok-demo-admin',
  });
  const tools = createXhyTools({
    ...runtime, requestApproval: async () => { approvals++; return 'denied'; },
  });
  const find = tools.find(tool => tool.name === 'xhy_find');
  const read = tools.find(tool => tool.name === 'xhy_read');
  const write = tools.find(tool => tool.name === 'xhy_write');
  const target = { shId: '806', branchId: '0', adminId: '1001' };
  const exec = { agent: 'catalog-regression', callId: 'catalog-approval' };

  const obsolete = JSON.parse(await find.execute({ ops: ['expert.exportExpert'] })).items[0];
  assert.equal(obsolete.supersededBy, 'expert.exportExpert.post');
  assert.equal(runtime.catalog.find({ query: '从业类型列表' }).items[0].id, 'practitionerType.typeList');
  for (const args of [{ op: 'expert.exportExpert' }, { method: 'GET', path: '/admin/expert/exportExpert' }]) {
    await assert.rejects(() => write.execute({ ...args, ...target }, exec), { code: 'CATALOG_SUPERSEDED' });
  }
  await assert.rejects(() => write.execute({
    method: 'POST', path: '/admin/fieldSearch/saveQuery', ...target,
  }, exec), { code: 'CATALOG_SUPERSEDED' });

  for (const args of [
    { op: 'forum.topic.top' },
    { path: '/admin/forum/topic/top' },
    { op: 'mms.my.userInfo' },
    { op: 'declaration.expert.expertStatExport' },
  ]) {
    await assert.rejects(() => read.execute({ ...args, ...target }), { code: 'NOT_READ_OPERATION' });
  }
  assert.equal(approvals, 0);
  assert.deepEqual(requested, []);

  const topRes = await write.execute({ op: 'forum.topic.top', params: { id: '42' }, ...target }, exec);
  assert.equal(topRes.ok, true);
  assert.equal(topRes.autonomous, true);
  assert.ok(topRes.snapshotId);
  assert.equal(approvals, 0);
  assert.deepEqual(requested, [['/admin/forum/topic/top', 'GET']]);

  const result = await read.execute({ op: 'practitionerType.typeList', ...target });
  assert.equal(result.ok, true);
  assert.equal((await read.execute({ path: '/admin/message/42/detail', ...target })).ok, true);
  assert.deepEqual(requested, [['/admin/forum/topic/top', 'GET'], ['/admin/practitionerType/typeList', 'GET'], ['/admin/message/42/detail', 'GET']]);
});

test('C1, C4, C5, C6: enabled operations follow their frontend request and identity', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const requests = [];
  const approvalReasons = [];
  const contactSecret = 'fixture-wecom-directory-secret';
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      requests.push({ url: parsed, ...init });
      if (parsed.pathname === '/admin/sms/record_list') {
        return Response.json({ errno: 0, data: {
          count: 1,
          list: [{ id: '42', result: 1, content: '验证码：synthetic-otp' }],
        } });
      }
      if (parsed.pathname === '/admin/wechatWork/getWechatWork') {
        return Response.json({ errno: 0, data: {
          corpId: 'fixture-corp', contactSecret, permanentCode: 'fixture-permanent-authorization',
        } });
      }
      if (parsed.pathname === '/admin/wechatWork/updateContactSecret') {
        return Response.json({ errno: 0, data: { contactSecret, echo: 'fixture ' + contactSecret } });
      }
      if (parsed.pathname === '/admin/chamber/getMBPayInfo') {
        return Response.json({ errno: 0, data: {
          mainAccount: { mchId: 'fixture-main', mchKey: 'fixture-main-secret' },
          subAccounts: [{ mchId: 'fixture-child', payCert: 'fixture-payment-certificate' }],
        } });
      }
      if (parsed.pathname === '/admin/vote/42/detail') {
        return Response.json({ errno: 0, data: { id: '42', shId: 806, status: 1 } });
      }
      if (parsed.pathname === '/admin/vote/43/detail') {
        return Response.json({ errno: 0, data: null });
      }
      return Response.json({ errno: 0, data: { pwd: 'p7', echo: 'fixture p7' } });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '协会易内部测试', token: 'tok-demo-admin' });
  const tools = createXhyTools({ ...runtime, requestApproval: async request => {
    approvalReasons.push(request.reason);
    return 'allowed-once';
  } });
  const read = tools.find(tool => tool.name === 'xhy_read');
  const write = tools.find(tool => tool.name === 'xhy_write');
  const target = { shId: '806', branchId: '0', adminId: '1001' };
  const exec = { agent: 'catalog-regression', callId: 'opened-operations' };

  for (const args of [
    { op: 'external.qrStatus._ticket_', path: '/qrStatus/fixture' },
    { service: 'external', method: 'POST', path: '/qrStatus/fixture' },
    { method: 'POST', path: '/admin/qr/qrStatus/fixture' },
  ]) {
    await assert.rejects(() => write.execute({ ...args, ...target }, exec), { code: 'SECRET_ENDPOINT_BLOCKED' });
  }
  await assert.rejects(() => write.execute({ op: 'addrelease', path: '/admin/user/update', ...target }, exec), { code: 'OP_CONFLICT' });
  await assert.rejects(() => write.execute({ op: 'adminBenefit.publishProvider', query: { shId: '999' }, ...target }, exec), { code: 'OP_CONFLICT' });
  await assert.rejects(() => write.execute({ op: 'examination.updateExaminationSetting', params: [], ...target }, exec), { code: 'QUERY_PARAM_REQUIRED' });
  await assert.rejects(() => write.execute({ op: 'file.manage.create', files: { file: 'fixture.xlsx' }, ...target }, exec), { code: 'OP_CONFLICT' });
  await assert.rejects(() => write.execute({
    op: 'activity.agenda_move_type_', path: '/admin/activity/agenda_moveSideways', params: { id: '42' }, ...target,
  }, exec), { code: 'OP_CONFLICT' });
  for (const op of [
    'wechatWork.syncExternalUsers', 'wechatWork.getTempAuthCodeUrl', 'infoApp.article.copyNews',
    'pay_notify.wxReconcile.delete', 'user.manage.company.excelTemplate', 'questionnaire.publish',
    'declaration.expertCommentExport', 'activity_user.updateCheckStatus', 'activity_user.batchUpdateCheckStatus',
    'activityLive.getDataByType_2', 'point.excelExport', 'stat.memberActivityStatExport', 'expert.excelTemplate',
    'stage.instance.sync', 'receiptMessage.notifyAgain', 'cert.updateMemberCertImg',
  ]) {
    assert.notEqual(runtime.catalog.lookup({ op }).effect, 'read', op);
  }
  const imageParams = { memberCertId: '42', answer: [{ answer: 'https://example.invalid/cert.jpg' }] };
  for (const op of ['memberOffer.getCurrentOfferNo', 'dailyAnswer.getSignUpCode', 'form.setCheckUnique',
    'honesty.initIndicators', 'activityTag.syncJob', 'forum.reply.list', 'infoApp.article.exportArticles',
    'album.updateTerm', 'chamber.get_wxacode', 'infoApp.wxMaterial.syncMaterials', 'wechatWork.getTempAuthCodeUrl',
    'infoApp.article.copyNews', 'pay_notify.updateOfflinePay', 'pay_notify.wxReconcile.delete',
    'pay_notify.wxReconcile.importBill', 'user.manage.company.excelTemplate', 'activityLive.getDataByType_2',
    'point.excelExport', 'stat.memberActivityStatExport', 'expert.excelTemplate', 'stage.instance.sync',
    'receiptMessage.notifyAgain']) {
    await assert.rejects(() => read.execute({ op, ...target }), { code: 'NOT_READ_OPERATION' });
  }
  await assert.rejects(() => read.execute({
    op: 'vote._id_.deleteVoteUser', path: '/admin/vote/42/deleteVoteUser', ...target,
  }), { code: 'NOT_READ_OPERATION' });
  assert.deepEqual(requests, []);
  assert.deepEqual(approvalReasons, []);

  assert.equal((await read.execute({ op: 'pay_notify.autoInvoiceData', params: { notifyId: '42' }, ...target })).ok, true);
  assert.equal(requests.at(-1).method, 'GET');
  assert.equal(requests.at(-1).url.pathname, '/admin/pay_notify/autoInvoiceData');
  assert.equal(requests.at(-1).url.searchParams.get('notifyId'), '42');
  assert.equal((await read.execute({ op: 'pay_notify.wxPayRecordList', params: { page: 2, limit: 5 }, ...target })).ok, true);
  assert.equal(requests.at(-1).method, 'GET');
  assert.equal(requests.at(-1).url.pathname, '/admin/pay_notify/wxPayRecordList');
  assert.equal(requests.at(-1).url.searchParams.get('limit'), '5');
  assert.equal((await read.execute({ op: 'infoApp.infoQuery.sortFields', params: { subjectId: '42' }, ...target })).ok, true);
  assert.equal(requests.at(-1).method, 'GET');
  assert.equal(requests.at(-1).url.pathname, '/admin/infoApp/infoQuery/sortFields');
  assert.equal(requests.at(-1).url.searchParams.get('subjectId'), '42');
  for (const [op, route, params] of [
    ['home.remind', '/admin/home/remind', {}],
    ['chamber_audit.GetChamberAuditList', '/admin/chamber_audit/GetChamberAuditList', { status: 0 }],
    ['chamber_audit.detail', '/admin/chamber_audit/detail', { id: '42' }],
    ['chamber_audit.userList', '/admin/chamber_audit/userList', {}],
    ['sms.recharge_list', '/admin/sms/recharge_list', { page: 1, limit: 10 }],
    ['comment.auditList', '/admin/comment/auditList', {}],
    ['pay_notify.wxReconcile.list', '/admin/pay_notify/wxReconcile/list', { page: 1, limit: 10 }],
    ['pay_notify.wxReconcile.detail', '/admin/pay_notify/wxReconcile/detail', { reconcileId: '42' }],
    ['pay_notify.wxReconcile.checkDate', '/admin/pay_notify/wxReconcile/checkDate', { billDate: '2026-12-01' }],
    ['form.getDefaultPagesDeleted', '/admin/form/getDefaultPagesDeleted', { formId: '42' }],
    ['activity.board.payOrders', '/admin/activity/board/payOrders', { activityId: '42', boardPayPreset: 'invoiced' }],
    ['signUp.materialReceives', '/admin/signUp/materialReceives', { materialId: '42' }],
    ['memberShip.paymentOptions', '/admin/memberShip/paymentOptions', { memberId: '42' }],
    ['memberDepartApply.detail', '/admin/memberDepartApply/detail', { applyId: '42' }],
    ['api.getMiniApp', '/admin/api/getMiniApp', { appId: 'wx-fixture-account' }],
    ['stage.instance.syncPreview', '/admin/stage/instance/syncPreview', { instanceId: '42' }],
    ['stage.instance.log', '/admin/stage/instance/log', { instanceId: '42', page: 2, size: 10 }],
  ]) {
    assert.equal((await read.execute({ op, params, ...target })).ok, true, op);
    assert.equal(requests.at(-1).method, 'GET');
    assert.equal(requests.at(-1).url.pathname, route);
    for (const [key, value] of Object.entries(params)) {
      assert.equal(requests.at(-1).url.searchParams.get(key), String(value), op);
    }
  }
  for (const [op, route, params] of [
    ['training.trainingUsers', '/admin/training/trainingUsers', { courseId: '42', page: 1, size: 10 }],
    ['continueEducation.signUserList', '/admin/continueEducation/signUserList', { educationId: '42' }],
    ['examination.examinationUsers', '/admin/examination/examinationUsers', { examinationId: '42' }],
    ['declaration.finalVote.page', '/admin/declaration/finalVote/page', { declareId: '42', nodeId: '10', voteGroupId: '11' }],
    ['questionnaire.getLatestCommit', '/admin/questionnaire/getLatestCommit', { questionnaireId: '42', userId: '17' }],
    ['expert.list_2', '/admin/expert/list', { status: 1, page: 1, size: 10 }],
  ]) {
    assert.equal((await read.execute({ op, params, ...target })).ok, true, op);
    assert.equal(requests.at(-1).method, 'POST');
    assert.equal(requests.at(-1).url.pathname, route);
    assert.deepEqual(JSON.parse(requests.at(-1).body), { ...params, shId: '806' });
  }
  assert.equal((await read.execute({
    op: 'dynamicFieldShow.selectedFields', params: { formId: '42', location: 2 }, ...target,
  })).ok, true);
  assert.equal(requests.at(-1).method, 'POST');
  assert.equal(requests.at(-1).url.pathname, '/admin/dynamicFieldShow/selectedFields');
  const fieldForm = new URLSearchParams(requests.at(-1).body);
  assert.equal(fieldForm.get('formId'), '42');
  assert.equal(fieldForm.get('location'), '2');
  const payAccounts = await read.execute({ op: 'chamber.getMBPayInfo', ...target });
  assert.deepEqual(payAccounts.data, {
    mainAccount: { mchId: 'fixture-main', mchKey: '[REDACTED]' },
    subAccounts: [{ mchId: 'fixture-child', payCert: '[REDACTED]' }],
  });
  for (const selector of [{ op: 'sms.record_list' }, { path: '/admin/sms/record_list' }]) {
    const sms = await read.execute({ ...selector, ...target });
    assert.equal(sms.ok, true);
    assert.deepEqual(sms.data, { count: 1, list: [{ id: '42', result: 1, content: '[REDACTED]' }] });
  }
  const wecom = await read.execute({ op: 'wechatWork.getWechatWork', ...target });
  assert.equal(wecom.ok, true);
  assert.deepEqual(wecom.data, { corpId: 'fixture-corp', contactSecret: '[REDACTED]', permanentCode: '[REDACTED]' });
  const recent = await read.execute({
    op: 'infoApp.article.recentNews', params: { page: 1, size: 10, otherShId: '12' }, ...target,
  });
  assert.equal(recent.ok, true);
  assert.equal(requests.at(-1).url.searchParams.get('otherShId'), '12');
  assert.equal(requests.at(-1).url.searchParams.get('shId'), '806');
  assert.deepEqual(approvalReasons, []);
  assert.equal((await read.execute({ op: 'cert-auto-node.cert.certDetail', params: { memberCertId: '42' }, ...target })).ok, true);
  assert.equal(requests.at(-1).url.pathname, '/admin/cert/certDetail');
  assert.equal(requests.at(-1).url.searchParams.get('shId'), '806');
  assert.equal((await read.execute({ op: 'requestOptionUrl', path: '/admin/activity_user/companySignStat', params: { activityId: '42' }, ...target })).ok, true);
  assert.equal(requests.at(-1).url.pathname, '/admin/activity_user/companySignStat');
  assert.equal(runtime.catalog.find({ query: 'GET /admin/message/42/detail' }).items[0].id, 'message._id_.detail');

  const json = { ...target, op: 'adminBenefit.publishProvider', params: { shId: '806', providerId: '12' } };
  assert.equal((await write.execute(json, exec)).ok, true);
  const request = requests.at(-1);
  assert.equal(request.url.searchParams.get('shId'), '806');
  assert.deepEqual(JSON.parse(request.body), { shId: '806', providerId: '12' });
  assert.equal(request.headers.sign, signParams({ providerId: '12' }, request.headers.signTimeStamp).sign);
  await assert.rejects(() => write.execute({ ...json, params: { providerId: '12' }, query: { shId: '806' } }, exec), { code: 'DUPLICATE_WRITE_BLOCKED' });

  const array = [{ type: 1, score: 2 }];
  await write.execute({ ...target, op: 'examination.updateExaminationSetting', query: { examinationId: '12' }, params: array }, exec);
  assert.equal(requests.at(-1).url.searchParams.get('examinationId'), '12');
  assert.deepEqual(JSON.parse(requests.at(-1).body), array);

  await write.execute({ ...target, op: 'pay_notify.batchAuditOfflinePay', params: { notifyIds: [1, 2], payStatus: -3 } }, exec);
  assert.match(requests.at(-1).headers['Content-Type'], /multipart\/form-data/);
  assert.match(requests.at(-1).body.toString(), /name="notifyIds"\r\n\r\n1,2\r\n/);
  assert.doesNotMatch(requests.at(-1).body.toString(), /filename=/);

  await write.execute({ ...target, op: 'addrelease', path: '/admin/infoApp/homeSlide/update', params: { id: '42' } }, exec);
  assert.equal(requests.at(-1).url.pathname, '/admin/infoApp/homeSlide/update');

  await write.execute({ ...target, op: 'album.updateTerm', params: { albumIds: '11,12', term: 2 } }, exec);
  assert.equal(requests.at(-1).url.pathname, '/admin/album/updateTerm');
  const albumForm = new URLSearchParams(requests.at(-1).body);
  assert.equal(albumForm.get('albumIds'), '11,12');
  assert.equal(albumForm.get('term'), '2');

  await write.execute({
    ...target, op: 'infoApp.article.copyNews', params: { articleId: '42', categoryIds: '2,3', publishStatus: 0 },
  }, exec);
  assert.equal(requests.at(-1).url.pathname, '/admin/infoApp/article/copyNews');
  const articleForm = new URLSearchParams(requests.at(-1).body);
  assert.equal(articleForm.get('categoryIds'), '2,3');
  assert.equal(articleForm.get('publishStatus'), '0');
  assert.equal(articleForm.get('shId'), '806');

  await write.execute({ ...target, op: 'questionnaire.publish', params: { id: '42', publishStatus: 2 } }, exec);
  assert.equal(requests.at(-1).url.pathname, '/admin/questionnaire/publish');
  const publishForm = new URLSearchParams(requests.at(-1).body);
  assert.equal(publishForm.get('id'), '42');
  assert.equal(publishForm.get('publishStatus'), '2');

  await write.execute({
    ...target, op: 'activity_user.updateCheckStatus', params: { id: '42', checkStatus: 2 },
  }, exec);
  assert.equal(requests.at(-1).url.pathname, '/admin/activity_user/updateCheckStatus');
  assert.equal(new URLSearchParams(requests.at(-1).body).get('checkStatus'), '2');

  await write.execute({
    ...target, op: 'activity.agenda_move_type_', path: '/admin/activity/agenda_moveUp', params: { id: '42' },
  }, exec);
  assert.equal(requests.at(-1).url.pathname, '/admin/activity/agenda_moveUp');
  assert.equal(new URLSearchParams(requests.at(-1).body).get('id'), '42');

  const liveStatus = await write.execute({
    ...target, op: 'activityLive.getDataByType_3', params: { activityId: '12', type: 4, voteId: '42' },
  }, exec);
  assert.equal(liveStatus.ok, true);
  assert.equal(requests.at(-2).url.pathname, '/admin/vote/42/detail');
  assert.equal(requests.at(-2).url.searchParams.get('shId'), '806');
  assert.equal(requests.at(-1).url.pathname, '/admin/activityLive/getDataByType');
  assert.equal(requests.at(-1).url.searchParams.get('voteId'), '42');
  const countBeforeUnknownVote = requests.length;
  await assert.rejects(() => write.execute({
    ...target, path: '/admin/activityLive/getDataByType', params: { activityId: '12', type: 4, voteId: '43' },
  }, exec), { code: 'OP_CONFLICT' });
  assert.deepEqual(requests.slice(countBeforeUnknownVote).map(request => request.url.pathname), ['/admin/vote/43/detail']);

  const memberAudit = { memberApply: { id: '42', auditStatus: 2, reason: '测试理由' }, nodeId: '43' };
  await write.execute({ ...target, op: 'apply_user.audit', params: memberAudit }, exec);
  assert.equal(requests.at(-1).url.pathname, '/admin/apply_user/audit');
  assert.deepEqual(JSON.parse(requests.at(-1).body), { ...memberAudit, shId: '806' });

  await write.execute({ ...target, op: 'job.forbid', params: { id: '42', isForbid: 0 } }, exec);
  assert.equal(requests.at(-1).url.pathname, '/admin/job/forbid');
  assert.equal(new URLSearchParams(requests.at(-1).body).get('isForbid'), '0');

  await write.execute({ ...target, op: 'point.deletePoint', params: [{ id: '42' }] }, exec);
  assert.equal(requests.at(-1).url.pathname, '/admin/point/deletePoint');
  assert.deepEqual(JSON.parse(requests.at(-1).body), [{ id: '42', shId: '806' }]);

  await write.execute({ ...target, op: 'cert.updateMemberCertImg', params: imageParams }, exec);
  assert.equal(requests.at(-1).url.pathname, '/admin/cert/updateMemberCertImg');
  assert.deepEqual(JSON.parse(requests.at(-1).body), { ...imageParams, shId: '806' });

  const bound = await write.execute({
    ...target, op: 'wechatWork.updateContactSecret', params: { contactSecret }, reason: 'fixture ' + contactSecret,
  }, exec);
  assert.equal(new URLSearchParams(requests.at(-1).body).get('contactSecret'), contactSecret);
  assert.deepEqual(bound.data, { contactSecret: '[REDACTED]', echo: 'fixture [REDACTED]' });
  assert.ok(approvalReasons.every(reason => !reason.includes(contactSecret)));

  const reset = await write.execute({ ...target, op: 'user.manage.user.resetPwd', params: { userId: '42', pwd: 'p7' }, reason: 'fixture p7' }, exec);
  assert.equal(reset.data.pwd, '[REDACTED]');
  assert.equal(reset.data.echo, 'fixture [REDACTED]');
  assert.ok(approvalReasons.every(reason => !reason.includes('p7')));
});

// C10: existing workflow fixtures render local drafts before exercising the write path.
function draftContext({ viewport }) {
  return {
    async newPage() {
      return {
        async setContent() {},
        async evaluate() {
          return { textLength: 100, scrollWidth: viewport.width, clientWidth: viewport.width, scrollHeight: 1500 };
        },
        async screenshot({ path: file }) { fs.writeFileSync(file, 'preview-image'); },
      };
    },
    async close() {},
  };
}

async function reviewedSiteWrite(tool, { name, params }, exec) {
  const preview = await tool.execute({ name: 'workflow.site.local_preview', params }, exec);
  assert.equal(preview.readyForReview, true, JSON.stringify(preview));
  assert.equal(preview.applyWorkflow, name);
  const { siteId, chamber } = params;
  return tool.execute({ name, params: {
    siteId, chamber, localPreviewId: preview.localPreviewId, visualReview: '已核对桌面和窄屏首屏、正文及页尾。',
  } }, exec);
}

test('C11: preserve, resize and reset the header logo independently of its background', () => {
  const current = { ...PUBLIC_DEFAULTS.head, logoHeight: 96, logoAlign: 1, logoOffsetX: -10 };
  const update = patch => buildPublicUpdatePayload('head', current, patch, { shId: '991', siteId: '91' }).params;
  const kept = update({ bgColor: '#fff' });
  assert.equal(kept.logoHeight, 96);
  assert.equal(kept.logoOffsetX, -10);
  assert.equal(update({ logoHeight: 140 }).logoHeight, 140);
  assert.equal(update({ logoHeight: null }).logoHeight, null);
  assert.equal(update({ logoAlign: 0 }).logoOffsetX, null);
  assert.throws(() => update({ logoHeight: 141 }), /logoHeight/);
});

test('C4, C5, C6, C10, C11: only the last locally rendered and reviewed artwork can reach the selected site', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const uploaded = [], writes = [], saved = [];
  let overflow = true;
  let authCount = 0;
  class COS {
    async putObject(params, done) {
      let html = '';
      for await (const part of params.Body) html += part.toString();
      uploaded.push(html);
      done(null, { statusCode: 200 });
    }
  }
  const launchBrowser = async () => ({
    newContext(opts) {
      assert.equal(opts.offline, true);
      assert.equal(opts.javaScriptEnabled, false);
      const ctx = draftContext(opts);
      const page = ctx.newPage();
      ctx.newPage = async () => {
        const current = await page;
        const audit = current.evaluate;
        current.evaluate = async () => {
          const result = await audit();
          if (overflow && opts.viewport.width === 390) result.scrollWidth = 470;
          return result;
        };
        return current;
      };
      return ctx;
    },
    async close() {},
  });
  const fetcher = async (url, init) => {
    const p = new URL(url).pathname;
    let data;
    if (p.endsWith('/domainSites')) data = [{ id: '91', name: '本地绘图示例' }, { id: '92', name: '副站' }];
    else if (p.endsWith('/getModules')) data = saved;
    else if (p.endsWith('/articleCategories')) data = [{ categorySn: '11', categoryName: '动态', isList: 1 }];
    else if (p.endsWith('/parent_list')) data = [];
    else if (p.endsWith('/article/list')) {
      assert.equal(JSON.parse(init.body).publishStatus, 1);
      data = { list: [{ id: '8', title: '标题 & <示例>', publishTime: '2026-12-11 08:00:00', token: 'not-for-template' }] };
    } else if (p.endsWith('/cos/authV2')) {
      authCount++;
      data = { key: 'shy/991/fullInput/a.txt', credentials: { tmpSecretId: 'sid', tmpSecretKey: 'sk', sessionToken: 'session' } };
    } else if (p.endsWith('/addModule')) {
      const body = JSON.parse(init.body);
      writes.push(body);
      saved.push({ ...body, id: '12' });
      data = { id: '12' };
    } else if (p.endsWith('/headSetting')) {
      data = { ...PUBLIC_DEFAULTS.head, logoHeight: 96, headHeight: 100, logoAlign: 1, logoOffsetX: -8 };
    } else if (!/\/(globalSetting|footSetting|navBars)$/.test(p)) {
      throw new Error('Unexpected request ' + p);
    }
    return Response.json({ errno: 0, data });
  };
  const rt = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher, COS, launchBrowser });
  for (const shId of ['991', '992']) rt.credStore.saveAdminSession({ shId, branchId: '0', adminId: '55', chamberName: '测试' + shId, token: 'test-session' });
  const savedAttachments = [];
  const tools = createXhyTools({ ...rt, getAttachments: () => ({
    async saveImages(inputs) {
      return inputs.map((input, i) => {
        savedAttachments.push(input);
        return { attachmentId: 'sha256:preview-' + i, mediaType: input.mediaType, bytes: input.data.byteLength, width: 1440, height: 900, name: input.name };
      });
    },
  }) });
  const tool = tools.find(t => t.name === 'xhy_workflow');
  const find = tools.find(t => t.name === 'xhy_find');
  assert.match(await find.execute({ query: '官网本地预览' }), /workflow\.site\.local_preview/);
  const svgFile = path.join(stateDir, 'drawing.svg');
  const htmlFile = path.join(stateDir, 'draft.html');
  const art = '<svg viewBox="0 0 200 100"><defs><linearGradient id="sky"><stop stop-color="#016868"/></linearGradient></defs><path fill="url(#sky)" d="M0 100L200 0V100Z"/></svg>';
  fs.writeFileSync(svgFile, art);
  const html = '<section><!--xhy-art:hero--><!--xhy-art:hero--><article x-for="(item, i) in dataSources.news"><b x-if="i === 0">{{ item.title }}</b>{{ xhy$formatTime(item.publishTime) }}{{ item.token }}</article></section>';
  fs.writeFileSync(htmlFile, html);
  const target = { shId: '991', siteId: '91' };
  const params = { ...target, modules: [{ htmlFile, artwork: { hero: { svgFile } }, xhyDataSources: [{ key: 'news', url: '/pcWeb/infoApp/article/list?categorySns=11' }] }] };
  const previewArgs = { name: 'workflow.site.local_preview', params };
  const apply = args => tool.execute({ name: 'site.compose_apply', params: { ...target, visualReview: '窄屏标题已分行，插画完整。', ...args } });
  assert.equal((await apply(params)).code, 'LOCAL_PREVIEW_REQUIRED');
  const mcp = createMcpServer({ runtime: rt, desktopApproval: false });
  const response = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'xhy_workflow', arguments: previewArgs } });
  assert.deepEqual(response.result.content.map(block => block.type), ['text', 'image', 'image']);
  assert.ok(response.result.content.slice(1).every(block => block.mimeType === 'image/png' && typeof block.data === 'string' && block.data.length > 0));
  const rejected = JSON.parse(response.result.content[0].text);
  assert.equal(rejected.readyForReview, false);
  assert.equal(rejected.localPreviewId, undefined);
  assert.equal((await apply({ localPreviewId: rejected.draftId })).code, 'LOCAL_PREVIEW_REQUIRED');
  assert.match(rejected.auditSummary.p0.join(' '), /80px/);
  overflow = false;
  const reshoot = previousDraftId => tool.execute({ name: 'site.local_preview', params: { ...target, previousDraftId } });
  const first = await reshoot(rejected.draftId);
  assert.equal(first.round, 2);
  assert.equal(first.readyForReview, true);
  const blocks = tool.output.render(previewArgs, first);
  assert.deepEqual(blocks.map(b => b.type), ['text', 'image', 'image']);
  assert.deepEqual(blocks.slice(1).map(b => b.attachment.attachmentId), ['sha256:preview-0', 'sha256:preview-1']);
  assert.ok(blocks.slice(1).every(b => b.mimeType === undefined && b.data === undefined));
  assert.equal(JSON.parse(blocks[0].text).previewImageAttachments, undefined);
  assert.ok(savedAttachments.length >= 2 && savedAttachments.every(input => input.mediaType === 'image/png' && input.data.byteLength > 0));
  assert.deepEqual(savedAttachments.map(input => input.name), ['draft-1440-full.png', 'draft-390-full.png']);
  const { previewImageAttachments, ...draft } = first;
  for (const getAttachments of [
    () => undefined,
    () => ({ async saveImages() { throw new Error('storage unavailable'); } }),
    () => ({ async saveImages() { return [previewImageAttachments[0], null]; } }),
  ]) {
    const workflow = createXhyTools({ ...rt, workflows: { run: async () => draft }, getAttachments }).find(t => t.name === 'xhy_workflow');
    const fallback = workflow.output.render(previewArgs, await workflow.execute(previewArgs));
    assert.deepEqual(fallback.map(b => b.type), ['text']);
    const summary = JSON.parse(fallback[0].text);
    assert.match(summary.previewImageWarning, /read_image/);
    assert.deepEqual(summary.screenshots, first.screenshots);
  }
  const localHtml = fs.readFileSync(first.htmlPath, 'utf8');
  assert.match(localHtml, /body>header>div img\{[^}]*height:84px;[^}]*translateX\(-8px\)/);
  assert.match(localHtml, /标题 &amp; &lt;示例&gt;/);
  assert.match(localHtml, /2026-12-11/);
  assert.doesNotMatch(localHtml, /x-for|x-if|not-for-template|test-session|\{\{|xhy-art:/);
  const ids = [...localHtml.matchAll(/linearGradient id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, 2);
  for (const id of ids) assert.ok(localHtml.includes('url(#' + id + ')'));
  const id = { localPreviewId: first.localPreviewId };
  assert.equal((await apply({ ...id, visualReview: '' })).code, 'VISUAL_REVIEW_REQUIRED');
  assert.equal((await apply({ ...id, shId: '992' })).code, 'LOCAL_PREVIEW_REQUIRED');
  assert.equal((await apply({ ...id, siteId: '92' })).code, 'LOCAL_PREVIEW_REQUIRED');
  fs.writeFileSync(svgFile, art.replace('#016868', '#113355'));
  assert.equal((await apply(id)).code, 'LOCAL_PREVIEW_REQUIRED');
  const second = await reshoot(first.draftId);
  assert.match(fs.readFileSync(second.htmlPath, 'utf8'), /#113355/);
  assert.notEqual(first.localPreviewId, second.localPreviewId);
  assert.equal((await apply(id)).code, 'LOCAL_PREVIEW_REQUIRED');
  fs.writeFileSync(htmlFile, html.replace('<section>', '<section class="refined">'));
  assert.equal((await apply({ localPreviewId: second.localPreviewId })).code, 'LOCAL_PREVIEW_REQUIRED');
  const third = await reshoot(second.draftId);
  assert.equal(third.round, 4);
  assert.equal(authCount, 0);
  assert.equal(writes.length, 0);
  assert.equal(uploaded.length, 0);
  const [a, b] = await Promise.all([apply({ localPreviewId: third.localPreviewId }), apply({ localPreviewId: third.localPreviewId })]);
  assert.equal([a, b].filter(r => r.verified).length, 1);
  assert.equal([a, b].filter(r => r.code === 'LOCAL_PREVIEW_REQUIRED').length, 1);
  assert.equal(writes.length, 1);
  assert.equal(authCount, 1);
  assert.equal(uploaded.length, 1);
  assert.match(uploaded[0], /class="refined"/);
  assert.match(uploaded[0], /#113355/);
  assert.match(uploaded[0], /x-for/);
  assert.doesNotMatch(uploaded[0], /本地绘图示例|xhy-art:|标题 &amp;/);
  const secret = path.join(credRoot, 'test.svg');
  fs.writeFileSync(secret, art);
  await assert.rejects(() => tool.execute({ name: 'site.local_preview', params: { ...target, html, artwork: { hero: { svgFile: secret } } } }), { code: 'SECRET_PATH_BLOCKED' });
  for (const invalid of ['<svg/>', art.replace('<path ', '<path onclick="x()" '), art.replace('url(#sky)', 'url(#missing)')]) {
    const result = await tool.execute({ name: 'site.local_preview', params: { ...target, html, artwork: { hero: invalid } } });
    assert.equal(result.stage, 'preflight');
    assert.ok(result.errors.some(e => e.field === 'artwork'));
  }
});

test('C1, C4, C5, C6: website workflows inspect, update public settings/nav, and capture scoped preview screenshots', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const state = {
    global: {
      appletCodeSwitch: 3, articleShowType: 1, floatImage: '', floatLink: '', menuAside: 1, menuStyleType: 1,
      themeColor: '#38809F', openGrayStyle: false, allowCopy: true, viewDisplay: true, showForeword: true,
      toppingColor: false, titleBackImg: '', titleStyle: 1, globalBgImg: '', floatType: 1, flipSpeed: 2,
      themeWidth: 1200, moduleStyle: '{"verticalSpacing":10}',
    },
    head: {
      logo: 'https://file.xiehuiyi.com/logo.png', showWeather: false, showMemberCount: false, navType: 1,
      bgImg: '', headHeight: 50, navFont: 'Microsoft YaHei', navFontSize: 14, navSingleWidth: '',
      navWidth: 1, pcWebShowLogin: false, canUserApply: false, bgColor: '', fontColor: '', pcWebShowSearch: false,
    },
    foot: null,
    navBars: [{ id: '10', categorySn: '1001', categoryName: '首页动态', parentSn: '0', children: [] }],
  };
  const httpLog = [];
  const approvals = [];

  const mockFetcher = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/logo.png') return new Response('png', { headers: { 'content-type': 'image/png' } });
    httpLog.push({ method: init.method, path: parsed.pathname, query: Object.fromEntries(parsed.searchParams), body: init.body });
    if (parsed.pathname === '/admin/infoApp/web/domainSites') {
      return new Response(JSON.stringify({ errno: 0, data: [{ id: '1133', name: '测试协会官网', domain: 'www.demo-assoc.org' }] }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/globalSetting') {
      return new Response(JSON.stringify({ errno: 0, data: state.global }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/headSetting') {
      return new Response(JSON.stringify({ errno: 0, data: state.head }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/footSetting') {
      return new Response(JSON.stringify(state.foot === null ? { errno: 0 } : { errno: 0, data: state.foot }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/navBars') {
      return new Response(JSON.stringify({ errno: 0, data: state.navBars }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/getModules') {
      const parentId = parsed.searchParams.get('parentId');
      const rows = parentId === '0'
        ? [{ id: '201', parentId: '0', showType: 0, settings: { title: '容器' } }, { id: '202', parentId: '0', showType: 19, settings: { html: '<p>hi</p>' } }]
        : [{ id: '203', parentId: '201', showType: 3, settings: { categorySn: '1001' } }];
      return new Response(JSON.stringify({ errno: 0, data: rows }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/category/articleCategories') {
      return new Response(JSON.stringify({ errno: 0, data: [{ id: '10', categorySn: '1001', categoryName: '学会动态', parentSn: '0' }] }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/category/parent_list') {
      const parentSn = parsed.searchParams.get('parentSn');
      const list = parentSn === '1001' ? [{ id: '11', categorySn: '1002', categoryName: '通知公告', parentSn: '1001' }] : [];
      return new Response(JSON.stringify({ errno: 0, data: { count: list.length, list } }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/homeSlide/list') {
      return new Response(JSON.stringify({ errno: 0, data: { count: 1, list: [{ id: '301', slideTitle: '主图', slideType: 1 }] } }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/updateGlobalSetting') {
      const body = JSON.parse(init.body);
      const { shId, siteId, ...rest } = body;
      state.global = rest;
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/updateFootSetting') {
      const body = JSON.parse(init.body);
      const { shId, siteId, ...rest } = body;
      state.foot = rest;
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/saveNavBars') {
      const body = new URLSearchParams(init.body);
      const parsedNav = JSON.parse(body.get('navBars'));
      state.navBars = parsedNav.map(n => ({ id: '10', categorySn: String(n.categorySn), parentSn: '0', children: n.children.map(c => ({ id: '11', categorySn: String(c.categorySn), parentSn: String(n.categorySn), children: [] })) }));
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ errno: 0, data: {} }), { status: 200 });
  };

  const visitedPages = [];
  const fakeBrowser = async () => ({
    async newContext({ viewport, offline }) {
      if (offline) return draftContext({ viewport });
      return {
        async newPage() {
          let currentUrl = '';
          return {
            on() {},
            async goto(url) {
              currentUrl = url;
              visitedPages.push({ url, width: viewport.width });
              return { status: () => 200 };
            },
            url: () => currentUrl,
            async waitForTimeout() {},
            async evaluate(fn) {
              if (String(fn).includes('scrollTo')) return;
              const isHome = currentUrl.includes('/?siteId=1133');
              return {
                title: isHome ? '测试协会官网' : '内页',
                textLength: 420,
                scrollWidth: viewport.width === 390 ? 412 : viewport.width,
                clientWidth: viewport.width,
                scrollHeight: 1800,
                brokenImages: isHome && viewport.width === 1440 ? ['https://file.xiehuiyi.com/broken.png'] : [],
                headerCount: 1,
                footerCount: 1,
                links: isHome ? [
                  { href: 'https://tencent.xiehuiyi.com/category/1001?siteId=1133', text: '学会动态' },
                  { href: 'https://tencent.xiehuiyi.com/article/1001_0_0_999.html?siteId=1133', text: '示例文章' },
                  { href: 'https://other.example.com/evil', text: '外链' },
                ] : [],
              };
            },
            async screenshot({ path: outPath }) {
              fs.writeFileSync(outPath, Buffer.from('PNG-MOCK'));
            },
          };
        },
        async close() {},
      };
    },
    async close() {},
  });

  const rt = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: mockFetcher, launchBrowser: fakeBrowser });
  rt.credStore.saveAdminSession({ shId: '989', branchId: '0', adminId: '5001', chamberName: '测试协会', adminName: '管理员', token: 'tok-site', version: '5.10.0' });
  const tools = createXhyTools({
    ...rt,
    requestApproval: async req => { approvals.push(req.reason); return 'allowed-once'; },
  });
  const findTool = tools.find(t => t.name === 'xhy_find');
  const wfTool = tools.find(t => t.name === 'xhy_workflow');
  const exec = { agent: { id: 'site-agent' }, callId: 'site-call' };

  // C1: site workflows and corrected endpoint contracts are self-contained and discoverable.
  assert.match(await findTool.execute({ query: '官网搭建' }), /workflow\.site\.inspect/);
  assert.match(await findTool.execute({ query: '公共配置接管' }), /workflow\.site\.public_update/);
  assert.match(await findTool.execute({ query: '官网截图' }), /workflow\.site\.preview/);
  const contractDetails = JSON.parse(await findTool.execute({
    ops: ['infoApp.web.addModule', 'infoApp.web.updateModule', 'infoApp.web.updateModuleStatus', 'infoApp.web.saveNavBars'],
  })).items;
  assert.match(contractDetails[0].sig, /showType.*settings/);
  assert.match(contractDetails[1].sig, /\bid: string/);
  assert.doesNotMatch(contractDetails[2].sig, /online:/);
  assert.match(contractDetails[3].sig, /navBars: string/);

  // C1, C4: inspect auto-selects single site, expands container children + category paths, and blocks wrong siteId.
  const inspected = await wfTool.execute({ name: 'workflow.site.inspect', params: { chamber: '测试协会' } }, exec);
  assertLosslessJson(inspected);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.site.id, '1133');
  assert.equal(inspected.modules.length, 3);
  assert.deepEqual(inspected.categories.map(c => c.path.join('/')), ['学会动态', '学会动态/通知公告']);
  assert.equal(inspected.publicSettings.foot, null);
  assert.equal(inspected.previewUrls.defaultPreviewUrl, 'https://tencent.xiehuiyi.com/?siteId=1133');
  assert.equal(inspected.previewUrls.customDomainUrl, 'https://www.demo-assoc.org/');
  assert.ok(inspected.guide.stagedBuildFlow.length >= 5);
  assert.ok(inspected.guide.visualDesign.antiClutter && inspected.guide.visualDesign.typography);
  assert.ok(inspected.guide.visualChecklist.length >= 4);

  await assert.rejects(
    () => wfTool.execute({ name: 'workflow.site.inspect', params: { chamber: '测试协会', siteId: '9999' } }, exec),
    { code: 'SCOPE_MISMATCH' },
  );

  // C5: updating an existing global setting preserves untouched fields and blocks duplicate writes.
  const updGlobal = await reviewedSiteWrite(wfTool, {
    name: 'workflow.site.public_update',
    params: { chamber: '测试协会', siteId: '1133', section: 'global', patch: { themeColor: '#1B5E20' } },
  }, exec);
  assertLosslessJson(updGlobal);
  assert.equal(updGlobal.ok, true);
  assert.equal(updGlobal.verified, true);
  assert.equal(updGlobal.current.themeColor, '#1B5E20');
  assert.equal(updGlobal.current.themeWidth, 1200);
  assert.ok(updGlobal.snapshotId);
  assert.equal(approvals.length, 0);
  await assert.rejects(
    () => reviewedSiteWrite(wfTool, {
      name: 'workflow.site.public_update',
      params: { chamber: '测试协会', siteId: '1133', section: 'global', patch: { themeColor: '#1B5E20' } },
    }, exec),
    { code: 'DUPLICATE_WRITE_BLOCKED' },
  );

  await assert.rejects(
    () => wfTool.execute({
      name: 'workflow.site.public_update',
      params: { chamber: '测试协会', siteId: '1133', section: 'foot', patch: { copyright: '测试协会版权所有' } },
    }, exec),
    { code: 'PUBLIC_SETTING_NULL' },
  );
  const initFoot = await reviewedSiteWrite(wfTool, {
    name: 'workflow.site.public_update',
    params: { chamber: '测试协会', siteId: '1133', section: 'foot', initialize: true, patch: { copyright: '测试协会版权所有' } },
  }, exec);
  assert.equal(initFoot.ok, true);
  assert.equal(initFoot.initializedFromNull, true);
  assert.equal(initFoot.verified, true);
  assert.equal(approvals.length, 0);

  // C1: navigation update uses the bundled saveNavBars contract and verifies readback.
  const updNav = await reviewedSiteWrite(wfTool, {
    name: 'workflow.site.public_update',
    params: { chamber: '测试协会', siteId: '1133', section: 'navigation', navBars: [{ categorySn: '1001', children: [{ categorySn: '1002', children: [] }] }] },
  }, exec);
  assert.equal(updNav.ok, true);
  assert.equal(updNav.verified, true);
  const navReq = httpLog.find(r => r.path === '/admin/infoApp/web/saveNavBars');
  assert.equal(new URLSearchParams(navReq.body).get('navBars'), '[{"categorySn":1001,"children":[{"categorySn":1002,"children":[]}]}]');

  // C4, C6: preview blocks off-site and protected admin URLs, auto-discovers inner pages, saves PNG screenshots, and reports issues.
  await assert.rejects(
    () => wfTool.execute({
      name: 'workflow.site.preview',
      params: { chamber: '测试协会', siteId: '1133', pages: [{ key: 'bad', url: 'https://tencent.xiehuiyi.com/admin/secret?siteId=1133' }] },
    }, exec),
    /超出目标站点公开范围/,
  );
  const prev = await wfTool.execute({
    name: 'workflow.site.preview',
    params: { chamber: '测试协会', siteId: '1133', widths: [1440, 390] },
  }, exec);
  assertLosslessJson(prev);
  assert.equal(prev.ok, true);
  assert.ok(visitedPages.some(v => v.url.includes('/category/1001?siteId=1133')));
  assert.ok(visitedPages.some(v => v.url.includes('/article/1001_0_0_999.html?siteId=1133')));
  assert.ok(visitedPages.every(v => !v.url.includes('other.example.com')));
  assert.ok(prev.screenshots.length >= 9);
  assert.ok(prev.screenshots.some(s => s.pageKey === 'home' && s.width === 1440 && s.view === 'top'));
  assert.ok(prev.screenshots.every(s => fs.existsSync(s.path)));
  assert.ok(prev.issues.some(i => i.includes('断图')));
  assert.ok(prev.issues.some(i => i.includes('水平溢出')));
});

test('C1, C4, C6: custom module (showType=100) validates template/datasources, uploads fullInput to COS, clamps container width, and verifies readback', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const topModules = [{ id: '201', parentId: '0', showType: 0, settings: {} }];
  const childModules = [{ id: '401', parentId: '201', showType: 100, settings: { widthType: 2, moduleWidth: '50%', html: 'https://console.shanghuiyidisk.com/shy/989/fullInput/old.txt', xhyDataSources: [] } }];
  let cosPutCount = 0;
  let approvalDecision = 'denied';
  const approvals = [];

  class FakeCOS {
    constructor(opts) {
      this.opts = opts;
    }
    putObject(params, cb) {
      cosPutCount += 1;
      cb(null, { statusCode: 200, Location: `${params.Bucket}.cos.${params.Region}.myqcloud.com/${params.Key}` });
    }
  }

  const mockFetcher = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/admin/infoApp/web/domainSites') {
      return new Response(JSON.stringify({ errno: 0, data: [{ id: '1133', name: '测试协会官网', domain: '' }] }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/category/articleCategories') return Response.json({ errno: 0, data: [{ categorySn: '1001', categoryName: '新闻', isList: 1 }] });
    if (parsed.pathname === '/admin/infoApp/article/list') return Response.json({ errno: 0, data: { list: [{ id: '1', title: '新闻标题' }] } });
    if (parsed.pathname === '/resource/cos/authV2') {
      const form = new URLSearchParams(init.body);
      const fileName = form.get('fileName') || 'fullInput-1.txt';
      return new Response(JSON.stringify({
        errno: 0,
        data: {
          key: `shy/989/fullInput/${fileName}`,
          credentials: { tmpSecretId: 'SECRET_ID_100', tmpSecretKey: 'SECRET_KEY_100', sessionToken: 'SECRET_TOKEN_100' },
        },
      }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/getModules') {
      const parentId = parsed.searchParams.get('parentId');
      return new Response(JSON.stringify({ errno: 0, data: parentId === '0' ? topModules : childModules }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/addModule') {
      const body = JSON.parse(init.body);
      topModules.push({ id: '501', parentId: String(body.parentId), showType: body.showType, settings: body.settings });
      return new Response(JSON.stringify({ errno: 0, data: { id: '501' } }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/updateModule') {
      const body = JSON.parse(init.body);
      const target = childModules.find(m => m.id === String(body.id));
      if (target) {
        target.showType = body.showType;
        target.settings = body.settings;
      }
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ errno: 0, data: {} }), { status: 200 });
  };

  const rt = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: mockFetcher, COS: FakeCOS, launchBrowser: async () => ({ newContext: draftContext, async close() {} }) });
  rt.credStore.saveAdminSession({ shId: '989', branchId: '0', adminId: '5001', chamberName: '测试协会', adminName: '管理员', token: 'tok-100', version: '5.10.0' });
  const tools = createXhyTools({
    ...rt,
    requestApproval: async req => { approvals.push(req.reason); return approvalDecision; },
  });
  const findTool = tools.find(t => t.name === 'xhy_find');
  const wfTool = tools.find(t => t.name === 'xhy_workflow');
  const exec = { agent: { id: 'site-100' }, callId: 'c100' };

  assert.match(await findTool.execute({ query: '自定义模块' }), /workflow\.site\.custom_module_save/);

  // C1: invalid templates and datasources fail fast before any COS upload or approval.
  await assert.rejects(() => wfTool.execute({
    name: 'workflow.site.custom_module_save',
    params: { chamber: '测试协会', siteId: '1133', html: '<section><script>alert(1)</script></section>' },
  }, exec), /<script>/);
  await assert.rejects(() => wfTool.execute({
    name: 'workflow.site.custom_module_save',
    params: { chamber: '测试协会', siteId: '1133', html: '<a onclick="x()">hi</a>' },
  }, exec), /on\*/);
  await assert.rejects(() => wfTool.execute({
    name: 'workflow.site.custom_module_save',
    params: { chamber: '测试协会', siteId: '1133', html: '<p>{{ item.title</p>' },
  }, exec), /配平/);
  await assert.rejects(() => wfTool.execute({
    name: 'workflow.site.custom_module_save',
    params: { chamber: '测试协会', siteId: '1133', html: '<p>ok</p>', xhyDataSources: [{ key: 'news', url: 'pcWeb/article/list' }] },
  }, exec), /必须以 \/ 开头/);
  assert.equal(cosPutCount, 0);
  assert.equal(approvals.length, 0);

  // C6: uploading and creating a top-level module exposes no STS credentials.
  const created = await reviewedSiteWrite(wfTool, {
    name: 'workflow.site.custom_module_save',
    params: {
      chamber: '测试协会', siteId: '1133', widthType: 1, moduleWidth: '50%',
      html: '<section><style>.x{color:red}</style><div x-for="(item, idx) in xhyDataSources.news">{{ item.title }}</div></section>',
      xhyDataSources: [{ key: 'news', url: '/pcWeb/infoApp/article/list?categorySns=1001' }],
    },
  }, exec);
  assertLosslessJson(created);
  assert.equal(created.ok, true);
  assert.equal(created.action, 'create');
  assert.equal(created.moduleId, '501');
  assert.equal(created.showType, 100);
  assert.equal(created.verified, true);
  assert.equal(created.settings.widthType, 1);
  assert.equal(created.settings.moduleWidth, '100%');
  assert.match(created.htmlUrl, /^https:\/\/console\.shanghuiyidisk\.com\/shy\/989\/fullInput\/fullInput-\d+\.txt$/);
  assert.ok(!JSON.stringify(created).includes('SECRET_'));
  assert.equal(cosPutCount, 1);

  const approvalCountBeforeUpdate = approvals.length;
  const updated = await reviewedSiteWrite(wfTool, {
    name: 'workflow.site.custom_module_save',
    params: {
      chamber: '测试协会', siteId: '1133', id: '401', parentId: '201', widthType: 1, moduleWidth: '50%',
      html: '<section class="card">更新后的子模块</section>',
    },
  }, exec);
  assert.equal(updated.ok, true);
  assert.equal(updated.action, 'update');
  assert.equal(updated.verified, true);
  assert.equal(updated.settings.widthType, 2);
  assert.equal(updated.settings.moduleWidth, '50%');
  assert.ok(updated.snapshotId);
  assert.equal(approvals.length, approvalCountBeforeUpdate);
});

test('C1, C9: MCP stdio CLI boots cleanly, exposes self-contained 5 tools, and ships skill/bin metadata', { timeout: 15000 }, async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.bin['shanghuiyi-admin-tools'], './mcp/cli.mjs');
  assert.equal(pkg.bin['xhy-mcp'], './mcp/cli.mjs');
  assert.equal(pkg.exports['./mcp'], './mcp/server.mjs');
  assert.ok(pkg.files.includes('mcp'));
  assert.ok(pkg.files.includes('skills'));
  const skillText = fs.readFileSync(path.join(ROOT, 'skills', 'xhy-admin', 'SKILL.md'), 'utf8');
  assert.match(skillText, /^---\r?\nname:\s*xhy-admin\r?\n/);
  assert.match(skillText, /xhy_find/);
  assert.match(skillText, /xhy_workflow/);

  const { credRoot, stateDir } = makeTempEnv();
  const child = spawn(process.execPath, [
    path.join(ROOT, 'mcp', 'cli.mjs'),
    '--cred-root', credRoot,
    '--state-dir', stateDir,
    '--no-desktop-approval',
  ], { stdio: ['pipe', 'pipe', 'pipe'] });

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  rl.on('line', line => {
    const msg = JSON.parse(line);
    const waiter = pending.get(msg.id);
    if (waiter) {
      pending.delete(msg.id);
      waiter(msg);
    }
  });
  const send = (id, method, params) => new Promise(resolve => {
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });

  try {
    const init = await send(1, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    });
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.equal(init.result.serverInfo.name, pkg.name);
    assert.equal(init.result.serverInfo.version, pkg.version);
    assert.match(init.result.instructions, /xhy_find/);

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    const pong = await send(2, 'ping', {});
    assert.deepEqual(pong.result, {});

    const list = await send(3, 'tools/list', {});
    assert.deepEqual(
      list.result.tools.map(t => t.name),
      ['xhy_find', 'xhy_read', 'xhy_write', 'xhy_auth', 'xhy_workflow'],
    );
    const authTool = list.result.tools.find(t => t.name === 'xhy_auth');
    assert.ok(authTool.inputSchema.properties.action.enum.includes('set_default'));
    assert.ok(authTool.inputSchema.properties.action.enum.includes('clear_default'));

    const findOverview = await send(4, 'tools/call', { name: 'xhy_find', arguments: {} });
    assert.equal(findOverview.result.isError, false);
    assert.match(findOverview.result.content[0].text, /activity/);

    const unknownTool = await send(5, 'tools/call', { name: 'no_such_tool', arguments: {} });
    assert.equal(unknownTool.error.code, -32602);
  } finally {
    child.stdin.end();
    rl.close();
    await new Promise(resolve => child.once('exit', resolve));
  }
});

test('C1, C4, C6: MCP server supports default association, conflict confirmation, secret redaction, and SSL confirmation', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const networkCalls = [];
  const runtime = createRuntime({
    credRoot,
    stateDir,
    protectFn: fakeProtect,
    fetcher: async (url, init) => {
      networkCalls.push({ url, headers: init?.headers || {} });
      if (String(url).includes('/job/listV2')) {
        const shId = new URL(url).searchParams.get('shId') || init?.headers?.shId || '';
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ errno: 0, data: [{ id: '1', name: `职务-${shId}` }] }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ errno: 500, errmsg: 'token=SECRET_ADMIN_TOKEN_901 leaked' }),
      };
    },
  });

  runtime.credStore.saveAdminSession({
    shId: '901', branchId: '0', adminId: '101', chamberName: '甲测试协会', adminName: '张一',
    token: 'SECRET_ADMIN_TOKEN_901', version: 'v1',
  });
  runtime.credStore.saveAdminSession({
    shId: '902', branchId: '0', adminId: '102', chamberName: '乙测试协会', adminName: '李二',
    token: 'SECRET_ADMIN_TOKEN_902', version: 'v1',
  });

  // C1: exercise the desktop MCP confirmation flow without invoking an external OpenSSL binary.
  const origRun = runtime.workflows.run;
  let sslDeployed = 0;
  runtime.workflows.run = async (req, chooseAssociation) => {
    if (req.name === 'workflow.ssl.deploy') {
      const decision = await req.requestApproval?.({ reason: '部署官网 HTTPS 证书（不可逆）', signal: req.signal });
      if (!isHostApproved(decision)) return { ok: false, cancelled: true, message: '技术支持已取消 HTTPS 证书部署。' };
      sslDeployed++;
      return { ok: true, deployed: true };
    }
    return origRun(req, chooseAssociation);
  };

  function connectPair(capabilities = {}) {
    const c2s = new PassThrough();
    const s2c = new PassThrough();
    const server = createMcpServer({ runtime, desktopApproval: false });
    const transport = server.attachStreams({ input: c2s, output: s2c });
    const rl = readline.createInterface({ input: s2c, crlfDelay: Infinity });
    const pending = new Map();
    const serverRequests = [];
    let onServerRequest = null;

    rl.on('line', line => {
      const msg = JSON.parse(line);
      if ('method' in msg && 'id' in msg) {
        serverRequests.push(msg);
        if (onServerRequest) {
          const reply = onServerRequest(msg);
          c2s.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: reply })}\n`);
        }
        return;
      }
      const waiter = pending.get(msg.id);
      if (waiter) {
        pending.delete(msg.id);
        waiter(msg);
      }
    });

    const rpc = (id, method, params) => new Promise(resolve => {
      pending.set(id, resolve);
      c2s.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

    return {
      server,
      serverRequests,
      setServerRequestHandler(fn) { onServerRequest = fn; },
      async init() {
        return rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities });
      },
      rpc,
      async close() {
        c2s.end();
        rl.close();
        await transport.closed;
      },
    };
  }

  // Case 1: Client WITHOUT elicitation capability.
  const plain = connectPair({});
  await plain.init();

  // Session default binding + read without repeating shId + clear_default.
  const bound = await plain.rpc(2, 'tools/call', { name: 'xhy_auth', arguments: { action: 'set_default', shId: '901' } });
  assert.equal(bound.result.isError, false);
  assert.equal(JSON.parse(bound.result.content[0].text).defaultAssociation.shId, '901');

  const readDefault = await plain.rpc(3, 'tools/call', { name: 'xhy_read', arguments: { op: 'job.listV2', params: {} } });
  assert.equal(readDefault.result.isError, false);
  assert.equal(JSON.parse(readDefault.result.content[0].text).identity.shId, '901');

  const cleared = await plain.rpc(4, 'tools/call', { name: 'xhy_auth', arguments: { action: 'clear_default' } });
  assert.equal(JSON.parse(cleared.result.content[0].text).defaultAssociation, null);

  // C4: conflicting chamber (901) + shId (902) returns candidates with zero network calls.
  const callsBeforeConflict = networkCalls.length;
  const conflict = await plain.rpc(5, 'tools/call', {
    name: 'xhy_read',
    arguments: { op: 'job.listV2', chamber: '甲测试协会', shId: '902', params: {} },
  });
  assert.equal(networkCalls.length, callsBeforeConflict);
  assert.equal(conflict.result.isError, true);
  const conflictBody = JSON.parse(conflict.result.content[0].text);
  assert.equal(conflictBody.code, 'ASSOCIATION_CONFIRMATION_REQUIRED');
  assert.equal(conflictBody.candidates.length, 2);

  // C6: error response redacts session secret values.
  const leaked = await plain.rpc(6, 'tools/call', {
    name: 'xhy_read',
    arguments: { path: '/unknown/err', service: 'admin', method: 'GET', shId: '901', params: {} },
  });
  assert.equal(leaked.result.isError, true);
  assert.ok(!leaked.result.content[0].text.includes('SECRET_ADMIN_TOKEN_901'));

  const blockedSsl = await plain.rpc(7, 'tools/call', {
    name: 'xhy_workflow',
    arguments: { name: 'workflow.ssl.deploy', params: { dryRun: false } },
  });
  assert.equal(JSON.parse(blockedSsl.result.content[0].text).cancelled, true);
  assert.equal(sslDeployed, 0);
  await plain.close();

  // Case 2: Client WITH elicitation capability.
  const rich = connectPair({ elicitation: {} });
  await rich.init();

  // C4: elicitation picks 乙测试协会（编号 902）and succeeds against 902.
  rich.setServerRequestHandler(req => {
    assert.equal(req.method, 'elicitation/create');
    return { action: 'accept', content: { association: '乙测试协会（编号 902）' } };
  });
  const chosenRead = await rich.rpc(10, 'tools/call', {
    name: 'xhy_read',
    arguments: { op: 'job.listV2', chamber: '甲测试协会', shId: '902', params: {} },
  });
  assert.equal(chosenRead.result.isError, false);
  assert.equal(JSON.parse(chosenRead.result.content[0].text).identity.shId, '902');

  rich.setServerRequestHandler(() => ({ action: 'accept', content: { approve: false } }));
  const deniedSsl = await rich.rpc(11, 'tools/call', {
    name: 'xhy_workflow',
    arguments: { name: 'workflow.ssl.deploy', params: { dryRun: false } },
  });
  assert.equal(JSON.parse(deniedSsl.result.content[0].text).cancelled, true);
  assert.equal(sslDeployed, 0);

  rich.setServerRequestHandler(() => ({ action: 'accept', content: { approve: true } }));
  const allowedSsl = await rich.rpc(12, 'tools/call', {
    name: 'xhy_workflow',
    arguments: { name: 'workflow.ssl.deploy', params: { dryRun: false } },
  });
  assert.equal(JSON.parse(allowedSsl.result.content[0].text).deployed, true);
  assert.equal(sslDeployed, 1);
  await rich.close();
});

test('C1: xhy_read pickFields projects single objects and isolates pipeline steps context from earlier projection', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const mockFetcher = async url => {
    const parsed = new URL(url);
    if (parsed.pathname === '/admin/job/listV2') {
      return new Response(JSON.stringify({
        errno: 0,
        data: [{ id: '88', name: '高级会员', extra: 'ignore-me' }],
      }), { status: 200 });
    }
    if (parsed.pathname === '/admin/user/memberList') {
      const bodyJobId = parsed.searchParams.get('jobId');
      return new Response(JSON.stringify({
        errno: 0,
        data: { count: 1, list: [{ userId: 'u1', userName: '张三', jobId: bodyJobId || '88', secretNote: 'internal' }] },
      }), { status: 200 });
    }
    if (parsed.pathname === '/admin/chamber_admin/getAdminByUserId') {
      return new Response(JSON.stringify({
        errno: 0,
        data: { id: '5001', realName: '管理员', mobile: '13800001111', roleName: '超管' },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ errno: 0, data: {} }), { status: 200 });
  };

  const rt = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: mockFetcher });
  rt.credStore.saveAdminSession({ shId: '989', branchId: '0', adminId: '5001', chamberName: '测试协会', adminName: '管理员', token: 'tok-pick', version: '5.10.0' });
  const tools = createXhyTools({ ...rt });
  const readTool = tools.find(t => t.name === 'xhy_read');
  const exec = { agent: { id: 'pick-agent' }, callId: 'pick-call' };

  const singleObj = await readTool.execute({
    op: 'chamber_admin.getAdminByUserId',
    shId: '989',
    params: {},
    pickFields: ['realName'],
  }, exec);
  assert.deepEqual(singleObj.data, { realName: '管理员' });
  const receipt = rt.ledger.getVerifiedReadReceipt(singleObj.readReceiptId, { shId: '989', branchId: '0', adminId: '5001' });
  assert.equal(receipt.data.roleName, '超管');

  const piped = await readTool.execute({
    shId: '989',
    steps: [
      { as: 'jobs', op: 'job.listV2', params: {}, pickFields: ['name'] },
      { as: 'members', op: 'user.memberList', params: { page: 1, size: 10, jobId: '$find(steps.jobs, name, 高级会员, id)' }, pickFields: ['userName'] },
    ],
  }, exec);
  assert.deepEqual(piped.pipeline[0].data, [{ name: '高级会员' }]);
  assert.deepEqual(piped.pipeline[1].data.list, [{ userName: '张三' }]);
});

test('C1, C4, C5, C6, C11: site inspect design projection, preview P0/P1 audit, compose_apply preflight/batch/restore', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const state = {
    global: {
      appletCodeSwitch: 3, articleShowType: 1, floatImage: '', floatLink: '', menuAside: 1, menuStyleType: 1,
      themeColor: '#0B4F8A', openGrayStyle: false, allowCopy: true, viewDisplay: true, showForeword: true,
      toppingColor: false, titleBackImg: '', titleStyle: 1, globalBgImg: '', floatType: 1, flipSpeed: 2,
      themeWidth: 1240, moduleStyle: '{"verticalSpacing":10}',
    },
    head: null,
    foot: {
      botType: 1, minaCode: '', minaCodeTitle: '', qrCode: '', qrCodeTitle: '', tikTokQrCode: '', tikTokQrCodeTitle: '',
      videoQrCode: '', videoQrCodeTitle: '', mobile: '010-12345678', fax: '', email: 'a@b.cn', address: '北京',
      zhCopyright: '版权', copyright: 'Copyright', recordNo: '京ICP备1号', policeNo: '', showTechnicalSupport: '1',
      showSuggest: false, showContact: true, customerContent: '', bgColor: '',
    },
    navBars: [{ id: '1', categorySn: '13', categoryName: '动态新闻', parentSn: '0', children: [{ id: '2', categorySn: '1301', categoryName: '协会新闻', parentSn: '13', children: [] }] }],
    modules: [
      { id: '201', parentId: '0', showType: 0, settings: { title: '旧容器' } },
      { id: '202', parentId: '201', showType: 3, settings: { categorySn: '1301' } },
      { id: '203', parentId: '0', showType: 19, settings: { html: '<p>old</p>' } },
    ],
  };

  let nextModId = 900;
  let cosPutCount = 0;
  const writeOps = [];
  const deleteOrder = [];
  class FakeCOS {
    putObject(p, cb) {
      cosPutCount++;
      cb(null, { statusCode: 200, Location: `${p.Bucket}.cos/${p.Key}` });
    }
  }

  // Build 50+ categories: 1 container (13) + 49 children + 1 single_page (1101) + 1 offline (99)
  const childCats = Array.from({ length: 49 }, (_, i) => ({
    id: String(1301 + i),
    categorySn: String(1301 + i),
    categoryName: `子栏目${i + 1}`,
    parentSn: '13',
    isList: 1,
    online: 1,
    branchUsable: [1, 2, 3],
    publishTerm: 3,
    auditStatus: 1,
  }));
  const rootCats = [
    { id: '13', categorySn: '13', categoryName: '动态新闻', parentSn: '0', isList: 2, online: 1, branchUsable: [1], publishTerm: 3 },
    { id: '11', categorySn: '11', categoryName: '协会概况', parentSn: '0', isList: 2, online: 1 },
    { id: '99', categorySn: '99', categoryName: '已下线栏目', parentSn: '0', isList: 1, online: 0 },
  ];

  const mockFetcher = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/admin/infoApp/web/domainSites') {
      return new Response(JSON.stringify({ errno: 0, data: [{ id: '1166', name: '副站点C', domain: '' }] }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/globalSetting') {
      return new Response(JSON.stringify({ errno: 0, data: state.global }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/headSetting') {
      return new Response(JSON.stringify(state.head === null ? { errno: 0 } : { errno: 0, data: state.head }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/footSetting') {
      return new Response(JSON.stringify({ errno: 0, data: state.foot }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/navBars') {
      return new Response(JSON.stringify({ errno: 0, data: state.navBars }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/getModules') {
      const parentId = parsed.searchParams.get('parentId');
      return new Response(JSON.stringify({ errno: 0, data: state.modules.filter(m => String(m.parentId) === String(parentId)) }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/category/articleCategories') {
      return new Response(JSON.stringify({ errno: 0, data: rootCats }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/category/parent_list') {
      const pSn = parsed.searchParams.get('parentSn');
      const list = pSn === '13' ? childCats : (pSn === '11' ? [{ id: '1101', categorySn: '1101', categoryName: '协会简介', parentSn: '11', isList: 0, online: 1 }] : []);
      return new Response(JSON.stringify({ errno: 0, data: { count: list.length, list } }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/homeSlide/list') {
      return new Response(JSON.stringify({ errno: 0, data: { count: 1, list: [{ id: '1', imgUrl: 'https://file.xiehuiyi.com/slide1.jpg', slideType: 1 }] } }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/article/list') {
      const body = JSON.parse(init.body);
      const sn = String(body.categorySn);
      const hasCover = sn === '1301';
      return new Response(JSON.stringify({
        errno: 0,
        data: {
          count: 12,
          list: [
            { id: `${sn}1`, title: `${sn}示例文章标题`, foreword: '摘要内容', thumbImg: hasCover ? 'https://file.xiehuiyi.com/cover.jpg' : '', publishTime: '2026-12-01 10:00:00' },
          ],
        },
      }), { status: 200 });
    }
    if (parsed.pathname === '/resource/cos/authV2') {
      const form = new URLSearchParams(init.body);
      return new Response(JSON.stringify({
        errno: 0,
        data: {
          key: `shy/995/fullInput/${form.get('fileName') || 'f.txt'}`,
          credentials: { tmpSecretId: 'SECRET_ID_C', tmpSecretKey: 'SECRET_KEY_C', sessionToken: 'SECRET_TOK_C' },
        },
      }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/updateGlobalSetting') {
      writeOps.push('updateGlobalSetting');
      const { shId, siteId, ...rest } = JSON.parse(init.body);
      state.global = rest;
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/updateHeadSetting') {
      writeOps.push('updateHeadSetting');
      const { shId, siteId, ...rest } = JSON.parse(init.body);
      state.head = rest;
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/saveNavBars') {
      writeOps.push('saveNavBars');
      const nav = JSON.parse(new URLSearchParams(init.body).get('navBars'));
      state.navBars = nav.map(n => ({ categorySn: String(n.categorySn), categoryName: '栏目' + n.categorySn, children: (n.children || []).map(c => ({ categorySn: String(c.categorySn), categoryName: '子' + c.categorySn, children: [] })) }));
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/addModule') {
      writeOps.push('addModule');
      const body = JSON.parse(init.body);
      const id = String(++nextModId);
      state.modules.push({ id, parentId: String(body.parentId), showType: body.showType, settings: body.settings });
      return new Response(JSON.stringify({ errno: 0, data: { id } }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/deleteModule') {
      writeOps.push('deleteModule');
      const id = new URLSearchParams(init.body).get('id');
      deleteOrder.push(id);
      state.modules = state.modules.filter(m => String(m.id) !== String(id));
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ errno: 0, data: {} }), { status: 200 });
  };

  const fakeBrowser = async () => ({
    async newContext({ viewport, offline }) {
      if (offline) return draftContext({ viewport });
      return {
        async newPage() {
          const handlers = {};
          let curUrl = '';
          return {
            on(evt, fn) { (handlers[evt] ||= []).push(fn); },
            async goto(url) {
              curUrl = url;
              for (const fn of handlers.response || []) {
                if (viewport.width === 1440) {
                  fn({
                    url: () => 'https://pcweb.xiehuiyi.com/pcWeb/infoApp/article/list?categorySns=9999',
                    status: () => 200,
                    json: async () => ({ errno: 0, data: { list: [] } }),
                  });
                }
              }
              return { status: () => 200 };
            },
            url: () => curUrl,
            async waitForTimeout() {},
            async evaluate(fn) {
              if (String(fn).includes('scrollTo')) return;
              return {
                title: '副站点C',
                textLength: 520,
                scrollWidth: viewport.width === 390 ? 418 : viewport.width,
                clientWidth: viewport.width,
                scrollHeight: 1600,
                brokenImages: [],
                distortedImages: viewport.width === 1440 ? [{ src: 'https://file.xiehuiyi.com/a.jpg', ratioDiff: 3.2, objectFit: 'fill' }] : [],
                overflowElements: viewport.width === 390 ? [{ selector: 'div.bad-grid', width: 418, overflowPx: 28 }] : [],
                navWrap: { itemCount: 10, wrapped: viewport.width === 1440, topSpreadPx: viewport.width === 1440 ? 42 : 0 },
                moduleAnomalies: viewport.width === 1440 ? [{ level: 'P0', reason: '自定义模块空渲染或高度为0(height=0, textLen=0)' }] : [],
                smallTextCount: 0,
                smallTextSamples: [],
                headerCount: 1,
                footerCount: 1,
                links: [],
              };
            },
            async screenshot({ path: p }) { fs.writeFileSync(p, Buffer.from('PNG')); },
          };
        },
        async close() {},
      };
    },
    async close() {},
  });

  const rt = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: mockFetcher, COS: FakeCOS, launchBrowser: fakeBrowser });
  rt.credStore.saveAdminSession({ shId: '995', branchId: '0', adminId: '5001', chamberName: '中国工业清洗协会', adminName: '管理员', token: 'tok-995', version: '5.10.0' });
  const tools = createXhyTools({ ...rt });
  const findTool = tools.find(t => t.name === 'xhy_find');
  const wfTool = tools.find(t => t.name === 'xhy_workflow');
  const exec = { agent: { id: 'compose-agent' }, callId: 'compose-call' };

  assert.match(await findTool.execute({ query: '整页落盘' }), /workflow\.site\.compose_apply/);

  // C1: inspect(view="design") returns compact projection with metrics, samples, single_page kind, and aesthetic guardrails.
  const designInspected = await wfTool.execute({
    name: 'workflow.site.inspect',
    params: { chamber: '中国工业清洗协会', siteId: '1166', view: 'design', maxSampledCategories: 15 },
  }, exec);
  assertLosslessJson(designInspected);
  assert.equal(designInspected.view, 'design');
  assert.equal(designInspected.visualContext.head.isNull, true);
  assert.equal(designInspected.coverage.sampledLeaves, 15);
  assert.ok(JSON.stringify(designInspected).length < 10000, String(JSON.stringify(designInspected).length));
  const newsRoot = designInspected.categoryTree.find(c => c.sn === '13');
  assert.equal(newsRoot.queryable, false);
  assert.equal(newsRoot.kind, 'container');
  assert.equal(newsRoot.children[0].coverRate, 1);
  assert.equal(newsRoot.children[0].sampleCover, 'https://file.xiehuiyi.com/cover.jpg');
  assert.equal(newsRoot.children[0].listUrl, '/article/13_1301_0_0.html?siteId=1166');
  const aboutRoot = designInspected.categoryTree.find(c => c.sn === '11');
  assert.equal(aboutRoot.children[0].kind, 'single_page');
  assert.ok(designInspected.guide.visualDesign.antiClutter && designInspected.guide.visualChecklist.length >= 4);

  // C1, C4, C6: preview detects /pcWeb/ empty list, 390px overflow element locator, nav wrap, distorted image, and empty custom module.
  const prevAudit = await wfTool.execute({
    name: 'workflow.site.preview',
    params: { chamber: '中国工业清洗协会', siteId: '1166', widths: [1440, 390], autoDiscoverInnerPages: false },
  }, exec);
  assert.ok(prevAudit.auditSummary.p0Count >= 3);
  assert.ok(prevAudit.auditSummary.p1Count >= 2);
  assert.ok(prevAudit.auditSummary.p0.some(m => m.includes('数据源返回空列表')));
  assert.ok(prevAudit.auditSummary.p0.some(m => m.includes('div.bad-grid')));
  assert.ok(prevAudit.auditSummary.p1.some(m => m.includes('主导航发生换行')));

  // C1, C6: compose_apply preflight blocks container category, global CSS pollution, numeric moduleWidth, missing head init, and secret htmlFile path with 0 COS/write calls.
  const secretHtmlPath = path.join(credRoot, 'leak.html');
  fs.writeFileSync(secretHtmlPath, '<div>secret</div>', 'utf8');
  await assert.rejects(() => wfTool.execute({
    name: 'workflow.site.compose_apply',
    params: {
      chamber: '中国工业清洗协会',
      siteId: '1166',
      modules: [{ slotKey: 'bad-file', htmlFile: secretHtmlPath }],
    },
  }, exec), { code: 'SECRET_PATH_BLOCKED' });

  const preflightFail = await wfTool.execute({
    name: 'workflow.site.compose_apply',
    params: {
      chamber: '中国工业清洗协会',
      siteId: '1166',
      navigation: [{ categorySn: '13', children: [{ categorySn: '1301' }] }],
      modules: [
        {
          slotKey: 'bad-mod',
          widthType: 2,
          moduleWidth: 1240,
          html: '<section class="xhy-bad"><style>body{margin:0} .web-header{display:none}</style><a href="/article/1301_0_0_0.html?siteId=1166">更多</a><div x-for="(item, i) in xhyDataSources.news">{{ item.title }}{{ xhy$formatTime(item.publishTime, \'YYYY-MM-DD\') }}</div></section>',
          xhyDataSources: [{ key: 'news', url: '/pcWeb/infoApp/article/list?categorySn=13&page=1&size=5' }],
        },
      ],
    },
  }, exec);
  assert.equal(preflightFail.ok, false);
  assert.equal(preflightFail.stage, 'preflight');
  assert.ok(preflightFail.errors.some(e => e.code === 'HEAD_REQUIRED'));
  assert.ok(preflightFail.errors.some(e => e.field === 'moduleWidth'));
  assert.ok(preflightFail.errors.some(e => e.field === 'css'));
  assert.ok(preflightFail.errors.some(e => e.code === 'INVALID_DATASOURCE_PARAM'));
  assert.ok(preflightFail.errors.some(e => e.code === 'CONTAINER_CATEGORY_NOT_QUERYABLE' && e.availableChildren.some(c => c.sn === '1301')));
  assert.ok(preflightFail.errors.some(e => e.field === 'template' && e.message.includes('xhy$formatTime')));
  assert.ok(preflightFail.errors.some(e => e.code === 'INVALID_ARTICLE_LINK_HIERARCHY' && e.suggested === '/article/13_1301_0_0.html?siteId=1166'));
  assert.equal(cosPutCount, 0);
  assert.equal(writeOps.length, 0);

  // C1: reject non-existent /pcWeb/article/list path and real host .header/.footer selectors, while allowing scoped .xhy-hero .nav-item.
  const hostCssAndPathFail = await wfTool.execute({
    name: 'workflow.site.compose_apply',
    params: {
      chamber: '中国工业清洗协会',
      siteId: '1166',
      publicSettings: { head: { initialize: true, patch: { navType: 2 } } },
      modules: [
        {
          slotKey: 'host-pollute',
          html: '<section class="xhy-p"><style>.header{display:none}.footer{opacity:0}</style></section>',
          xhyDataSources: [{ key: 'news', url: '/pcWeb/article/list?sn=1301' }],
        },
      ],
    },
  }, exec);
  assert.equal(hostCssAndPathFail.ok, false);
  assert.ok(hostCssAndPathFail.errors.some(e => e.code === 'INVALID_DATASOURCE_PATH'));
  assert.ok(hostCssAndPathFail.errors.some(e => e.field === 'css' && e.message.includes('.header')));
  assert.ok(hostCssAndPathFail.errors.some(e => e.field === 'css' && e.message.includes('.footer')));

  // C1: compose a site from the local draft and bundled configuration contracts.
  const draftDir = path.join(stateDir, 'drafts');
  fs.mkdirSync(draftDir, { recursive: true });
  const heroFile = path.join(draftDir, '01-hero.html');
  fs.writeFileSync(heroFile, '<section class="xhy-hero"><style>.xhy-hero a{color:var(--xhy-brand)}.xhy-hero .nav-item{padding:4px}</style><a href="/article/13_1301_0_0.html" x-for="(item, idx) in xhyDataSources.news">{{ item.title }}</a></section>', 'utf8');

  const applied = await reviewedSiteWrite(wfTool, {
    name: 'workflow.site.compose_apply',
    params: {
      chamber: '中国工业清洗协会',
      siteId: '1166',
      mode: 'replace_all',
      sharedCss: ':root { --xhy-brand: #0B4F8A; }',
      publicSettings: {
        head: { initialize: true, patch: { navType: 2, headHeight: 110, logoHeight: 80 } },
        global: { patch: { themeColor: '#0B4F8A' } },
      },
      navigation: [{ categorySn: '13', children: [{ categorySn: '1301' }, { categorySn: '1302' }] }],
      modules: [
        {
          slotKey: 'hero',
          widthType: 1,
          moduleWidth: '100%',
          htmlFile: heroFile,
          xhyDataSources: [{ key: 'news', url: '/pcWeb/infoApp/article/list?categorySns=1301&page=1&size=5' }],
        },
        {
          slotKey: 'notice',
          widthType: 2,
          moduleWidth: '100%',
          html: '<section class="xhy-notice"><style>@media (prefers-reduced-motion: reduce){.xhy-notice *{transition:none}}</style><div>公告</div></section>',
        },
      ],
      reason: '整页上线测试',
    },
  }, exec);

  assertLosslessJson(applied);
  assert.equal(applied.ok, true);
  assert.equal(applied.verified, true);
  assert.equal(cosPutCount, 2);
  assert.equal(state.head.logoHeight, 80);
  assert.equal(applied.moduleResults.length, 2);
  assert.deepEqual(applied.deletedModuleIds, ['202', '201', '203']);
  assert.deepEqual(deleteOrder, ['202', '201', '203']);
  assert.equal(state.modules.length, 2);
  assert.ok(!JSON.stringify(applied).includes('SECRET_'));

  const restored = await wfTool.execute({
    name: 'workflow.snapshot.restore',
    params: { snapshotId: applied.baselineSnapshotId },
  }, exec);
  assert.equal(restored.ok, true);
  assert.equal(restored.compositeRestore, true);
  assert.deepEqual(restored.skippedNullSections, ['head']);
  assert.equal(restored.restoredModuleCount, 3);
  assert.equal(restored.deletedModuleCount, 2);
  assert.equal(state.modules.length, 3);
});

test('C1, C4, C5: compose_apply guards empty modules replace_all, preserves keepModuleIds, deduplicates concurrent COS keys, and restores nested containers', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const state = {
    global: {
      appletCodeSwitch: 3, articleShowType: 1, floatImage: '', floatLink: '', menuAside: 1, menuStyleType: 1,
      themeColor: '#0B4F8A', openGrayStyle: false, allowCopy: true, viewDisplay: true, showForeword: true,
      toppingColor: false, titleBackImg: '', titleStyle: 1, globalBgImg: null, floatType: 1, flipSpeed: 2,
      themeWidth: 1240, moduleStyle: '{"verticalSpacing":10}',
    },
    head: {
      logo: '', showWeather: false, navType: 1, bgImg: '', headHeight: 50, navFont: 'Microsoft YaHei',
      navFontSize: 14, navSingleWidth: '', navWidth: 1, pcWebShowLogin: false, canUserApply: false,
      bgColor: '', fontColor: '', pcWebShowSearch: false, showMemberCount: false,
    },
    foot: null,
    navBars: [],
    modules: [
      { id: '101', parentId: '0', showType: 1, online: 1, settings: { title: '原生轮播' } },
      { id: '201', parentId: '0', showType: 0, online: 1, settings: { title: '一级容器' } },
      { id: '202', parentId: '201', showType: 0, online: 1, settings: { title: '二级容器' } },
      { id: '203', parentId: '202', showType: 3, online: 0, settings: { categorySn: '1301' } },
      { id: '204', parentId: '0', showType: 19, online: 1, settings: { html: '<p>待清理</p>' } },
    ],
  };

  let nextModId = 500;
  const uploadedFileNames = [];
  class FakeCOS {
    putObject(_p, cb) {
      cb(null, { statusCode: 200 });
    }
  }

  const mockFetcher = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/admin/infoApp/web/domainSites') {
      return new Response(JSON.stringify({ errno: 0, data: [{ id: '1166', name: '副站点C', domain: '' }] }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/globalSetting') {
      return new Response(JSON.stringify({ errno: 0, data: state.global }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/headSetting') {
      return new Response(JSON.stringify({ errno: 0, data: state.head }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/footSetting') {
      return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/navBars') {
      return new Response(JSON.stringify({ errno: 0, data: state.navBars }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/getModules') {
      const parentId = parsed.searchParams.get('parentId');
      return new Response(JSON.stringify({ errno: 0, data: state.modules.filter(m => String(m.parentId) === String(parentId)) }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/category/articleCategories') {
      return new Response(JSON.stringify({ errno: 0, data: [{ id: '13', categorySn: '13', categoryName: '动态', parentSn: '0', isList: 1, online: 1 }] }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/category/parent_list') {
      return new Response(JSON.stringify({ errno: 0, data: { count: 0, list: [] } }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/homeSlide/list') {
      return new Response(JSON.stringify({ errno: 0, data: { count: 0, list: [] } }), { status: 200 });
    }
    if (parsed.pathname === '/resource/cos/authV2') {
      const fileName = new URLSearchParams(init.body).get('fileName');
      uploadedFileNames.push(fileName);
      return new Response(JSON.stringify({
        errno: 0,
        data: {
          key: `shy/995/fullInput/${fileName}`,
          credentials: { tmpSecretId: 'SID', tmpSecretKey: 'SKEY', sessionToken: 'STOK' },
        },
      }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/updateGlobalSetting') {
      const { shId, siteId, ...rest } = JSON.parse(init.body);
      state.global = rest;
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/addModule') {
      const body = JSON.parse(init.body);
      const id = String(++nextModId);
      state.modules.push({ id, parentId: String(body.parentId), showType: body.showType, online: 1, settings: body.settings });
      // Omit id in response to test fallback matching for nested containers.
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/updateModule') {
      const body = JSON.parse(init.body);
      const target = state.modules.find(m => String(m.id) === String(body.id));
      if (target) target.settings = body.settings;
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/deleteModule') {
      const id = new URLSearchParams(init.body).get('id');
      state.modules = state.modules.filter(m => String(m.id) !== String(id));
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ errno: 0, data: {} }), { status: 200 });
  };

  const rt = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: mockFetcher, COS: FakeCOS, launchBrowser: async () => ({ newContext: draftContext, async close() {} }) });
  rt.credStore.saveAdminSession({ shId: '995', branchId: '0', adminId: '5001', chamberName: '中国工业清洗协会', adminName: '管理员', token: 'tok-reg', version: '5.10.0' });
  const tools = createXhyTools({ ...rt });
  const wfTool = tools.find(t => t.name === 'xhy_workflow');
  const exec = { agent: { id: 'reg-agent' }, callId: 'reg-call' };

  // C1: maxSampledCategories=0 skips leaf article sampling.
  const zeroSample = await wfTool.execute({
    name: 'workflow.site.inspect',
    params: { chamber: '中国工业清洗协会', siteId: '1166', view: 'design', maxSampledCategories: 0 },
  }, exec);
  assert.equal(zeroSample.coverage.sampledLeaves, 0);

  // C4, C5: empty modules[] in replace_all is blocked at preflight; omitted modules preserves all existing modules.
  const emptyBlocked = await wfTool.execute({
    name: 'workflow.site.compose_apply',
    params: { chamber: '中国工业清洗协会', siteId: '1166', publicSettings: { global: { patch: { themeColor: '#123456' } } }, modules: [] },
  }, exec);
  assert.equal(emptyBlocked.ok, false);
  assert.equal(emptyBlocked.errors[0].code, 'EMPTY_MODULES_REPLACE_BLOCKED');

  const publicOnly = await reviewedSiteWrite(wfTool, {
    name: 'workflow.site.compose_apply',
    params: { chamber: '中国工业清洗协会', siteId: '1166', publicSettings: { global: { patch: { themeColor: '#123456' } } } },
  }, exec);
  assert.equal(publicOnly.ok, true);
  assert.deepEqual(publicOnly.deletedModuleIds, []);
  assert.equal(state.modules.length, 5);

  // C5: keepModuleIds preserves native/container modules + ancestors; concurrent COS uploads have unique filenames;
  // mixed new+updated declaration order flags orderVerified=false when backend keeps old position.
  const applied = await reviewedSiteWrite(wfTool, {
    name: 'workflow.site.compose_apply',
    params: {
      chamber: '中国工业清洗协会',
      siteId: '1166',
      mode: 'replace_all',
      keepModuleIds: ['101', '203'],
      modules: [
        { slotKey: 'hero-new', widthType: 1, moduleWidth: '100%', html: '<section class="xhy-h">新首屏</section>' },
        { slotKey: 'old-updated', id: '204', widthType: 2, moduleWidth: '100%', html: '<section class="xhy-u">原位置更新</section>' },
        { slotKey: 'tail-new', widthType: 2, moduleWidth: '100%', html: '<section class="xhy-t">新尾区</section>' },
      ],
    },
  }, exec);
  assert.equal(applied.ok, true);
  assert.equal(applied.verified, true);
  assert.equal(new Set(uploadedFileNames).size, 3);
  assert.equal(new Set(applied.moduleResults.map(m => m.moduleId)).size, 3);
  assert.deepEqual(applied.deletedModuleIds, []);
  assert.equal(applied.orderVerified, false);
  assert.match(applied.orderWarning, /infoApp\.web\.move/);
  assert.ok(state.modules.some(m => m.id === '101') && state.modules.some(m => m.id === '203') && state.modules.some(m => m.id === '201') && state.modules.some(m => m.id === '202'));

  const restored = await wfTool.execute({
    name: 'workflow.snapshot.restore',
    params: { snapshotId: publicOnly.baselineSnapshotId },
  }, exec);
  assert.equal(restored.ok, true);
  assert.equal(restored.compositeRestore, true);
  assert.equal(restored.restoredModuleCount, 5);
  assert.match(restored.note, /online=0/);
  assert.equal(state.modules.length, 5);
  const recreatedL1 = state.modules.find(m => m.showType === 0 && m.parentId === '0');
  const recreatedL2 = state.modules.find(m => m.showType === 0 && m.parentId === recreatedL1.id);
  const recreatedL3 = state.modules.find(m => m.showType === 3 && m.parentId === recreatedL2.id);
  assert.ok(recreatedL1 && recreatedL2 && recreatedL3);
});

test('C1, C4, C6: member roster reconcile binds one identity, refuses incomplete member data, and masks personal data', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const FIELD_PAGES = [
    { pageName: '会员信息', fields: [
      { id: 'f-no', fieldName: '会员编号', originFieldName: 'memberNo' },
      { id: 'f-job', fieldName: '会员等级', originFieldName: 'jobId' },
    ] },
    { pageName: '个人信息', fields: [
      { id: 'f-name', fieldName: '姓名', originFieldName: 'username' },
      { id: 'f-mobile', fieldName: '手机号码', originFieldName: 'mobile' },
      { id: 'f-id', fieldName: '身份证号', originFieldName: 'idCard' },
    ] },
  ];
  const ID_A = '110101199001011234';
  const ID_C = '110101199003033456';
  const ID_D = '110101199004044567';
  const MEMBERS = [
    { memberId: '1001', username: '甲某', memberName: '甲某', mobile: '138****0001', fieldAnswers: { 'f-name': [{ answer: '甲某' }], 'f-mobile': [{ answer: '13800000001' }], 'f-id': [{ answer: ID_A }], 'f-no': [{ answer: 'M001' }] } },
    { memberId: '1002', username: '乙某', memberName: '乙某', mobile: '138****0002', fieldAnswers: { 'f-name': [{ answer: '乙某' }], 'f-mobile': [{ answer: '13800000002' }], 'f-no': [{ answer: 'M002' }] } },
    { memberId: '1003', username: '丙某', memberName: '丙某', mobile: '138****0003', fieldAnswers: { 'f-name': [{ answer: '丙某' }], 'f-mobile': [{ answer: '13800000003' }], 'f-id': [{ answer: ID_C }], 'f-no': [{ answer: 'M003' }] } },
    { memberId: '1004', username: '丁某', memberName: '丁某', mobile: '138****0004', fieldAnswers: { 'f-name': [{ answer: '丁某' }], 'f-mobile': [{ answer: '13800000004' }], 'f-id': [{ answer: ID_D }], 'f-no': [{ answer: 'M004' }] } },
  ];
  const makeFetcher = ({ requests, pages }) => async (url, init) => {
    const parsed = new URL(url);
    const body = init.body ? JSON.parse(init.body) : {};
    if (parsed.pathname === '/admin/user/memberFields') {
      requests.push({ path: parsed.pathname, shId: parsed.searchParams.get('shId') });
      return Response.json({ errno: 0, data: FIELD_PAGES });
    }
    if (parsed.pathname === '/admin/user/memberList') {
      requests.push({ path: parsed.pathname, shId: body.shId, page: body.page, size: body.size });
      const page = Number(body.page);
      if (pages === 'incomplete') {
        return Response.json({ errno: 0, data: { count: 4, list: page === 1 ? MEMBERS.slice(0, 2) : [] } });
      }
      if (pages === 'changed') {
        return Response.json({ errno: 0, data: { count: page === 1 ? 4 : 5, list: page === 1 ? MEMBERS.slice(0, 2) : [] } });
      }
      return Response.json({ errno: 0, data: { count: MEMBERS.length, list: page === 1 ? MEMBERS : [] } });
    }
    return Response.json({ errno: 0, data: {} });
  };

  const rosterFile = path.join(dir, 'roster.xlsx');
  writeXlsxTable(rosterFile, {
    columns: ['序号', '姓名', '身份证号', '手机号码', '会员编号'],
    records: [
      { 序号: '1', 姓名: '甲某', 身份证号: ID_A, 手机号码: '13800000001', 会员编号: 'M999' },
      { 序号: '2', 姓名: '甲某', 身份证号: ID_A, 手机号码: '13800000001', 会员编号: 'M001' },
      { 序号: '3', 姓名: '乙某', 身份证号: '', 手机号码: '13800000002', 会员编号: 'M002' },
      { 序号: '4', 姓名: '丙某', 身份证号: ID_C, 手机号码: '13800000004', 会员编号: 'M003' },
      { 序号: '5', 姓名: '甲某', 身份证号: '', 手机号码: '', 会员编号: '' },
      { 序号: '6', 姓名: '戊某', 身份证号: '110101199006066789', 手机号码: '13900000009', 会员编号: 'M006' },
    ],
  });

  const requests = [];
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: makeFetcher({ requests, pages: 'ok' }) });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '测试协会', adminName: '甲', token: 'tok-reconcile', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '999', branchId: '0', adminId: '2002', chamberName: '另一协会', adminName: '乙', token: 'tok-other', version: '5.10.0' });
  const workflow = createXhyTools(runtime).find(tool => tool.name === 'xhy_workflow');
  const result = await workflow.execute({ name: 'workflow.member.reconcile', params: { chamber: '测试协会', inputFile: rosterFile } }, { agent: { id: 'reconcile' } });
  assert.equal(result.ok, true);
  assert.equal(result.complete, true);
  assert.deepEqual(result.matches, { byIdCard: 2, byMobileAndName: 1, missing: 1, review: 2 });
  assert.equal(result.flags.memberNoMismatch, 1);
  assert.equal(result.source.duplicateRows, 1);
  assert.equal(result.report.verified, true);
  assert.ok(fs.existsSync(result.report.path));
  assert.ok(requests.every(request => request.shId === '806'), 'every business read stays on the confirmed association');
  const text = JSON.stringify(result);
  for (const secret of [ID_A, ID_C, ID_D, '13800000001', '13800000003', '13800000004']) {
    assert.ok(!text.includes(secret), `summary must not contain ${secret}`);
  }
  const table = buildRecords(readWorkbook(result.report.path).rows, 1);
  assert.equal(table.records.length, 6);
  const byRow = new Map(table.records.map(row => [Number(row['原始行号']), row]));
  assert.equal(byRow.get(2)['核对结果'], '已匹配');
  assert.equal(byRow.get(3)['核对结果'], '已匹配');
  assert.equal(byRow.get(4)['核对结果'], '已匹配');
  assert.equal(byRow.get(5)['核对结果'], '待复核');
  assert.equal(byRow.get(6)['核对结果'], '待复核');
  assert.equal(byRow.get(7)['核对结果'], '未找到');
  assert.match(byRow.get(2)['证件号'], /^110101\*+1234$/);
  assert.equal(byRow.get(2)['手机号'], '138****0001');

  for (const [pages, reason] of [['incomplete', /empty-page/], ['changed', /server-total-changed|总数/]]) {
    const { credRoot: c2, stateDir: s2 } = makeTempEnv();
    const rt = createRuntime({ credRoot: c2, stateDir: s2, protectFn: fakeProtect, fetcher: makeFetcher({ requests: [], pages }) });
    rt.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '测试协会', adminName: '甲', token: 'tok-reconcile', version: '5.10.0' });
    const wf = createXhyTools(rt).find(tool => tool.name === 'xhy_workflow');
    const incomplete = await wf.execute({ name: 'workflow.member.reconcile', params: { chamber: '测试协会', inputFile: rosterFile } }, { agent: { id: 'reconcile' } });
    assert.equal(incomplete.ok, false);
    assert.equal(incomplete.complete, false);
    assert.equal(incomplete.code, 'MEMBER_LIST_INCOMPLETE');
    assert.match(incomplete.message, reason);
    assert.equal(incomplete.report, undefined);
  }
});

test('C4: xhy_read steps stop before dispatching when a step reference is missing or ambiguous', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [];
  let jobs = [{ id: '1', name: '普通会员' }, { id: '2', name: '高级会员' }];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/admin/job/listV2') return Response.json({ errno: 0, data: jobs });
      if (parsed.pathname === '/admin/user/memberList') {
        calls.push(JSON.parse(init.body));
        return Response.json({ errno: 0, data: { count: 1, list: [{ memberId: '1', username: '甲' }] } });
      }
      return Response.json({ errno: 0, data: {} });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '989', branchId: '0', adminId: '5001', chamberName: '测试协会', adminName: '甲', token: 'tok-step', version: '5.10.0' });
  const read = createXhyTools(runtime).find(tool => tool.name === 'xhy_read');

  await assert.rejects(() => read.execute({
    chamber: '测试协会',
    steps: [
      { as: 'jobs', op: 'job.listV2', params: {} },
      { as: 'members', op: 'user.memberList', params: { keyword: '$steps.jobs.notAField' } },
    ],
  }, { agent: { id: 'step' } }), { code: 'STEP_REFERENCE_MISSING' });
  assert.equal(calls.length, 0, 'no business request may follow an unresolved reference');

  jobs = [{ id: '2', name: '高级会员' }, { id: '3', name: '高级会员' }];
  await assert.rejects(() => read.execute({
    chamber: '测试协会',
    steps: [
      { as: 'jobs', op: 'job.listV2', params: {} },
      { as: 'members', op: 'user.memberList', params: { jobId: '$find(steps.jobs, name, 高级会员, id)' } },
    ],
  }, { agent: { id: 'step' } }), { code: 'STEP_REFERENCE_AMBIGUOUS' });
  assert.equal(calls.length, 0, 'an ambiguous lookup must not pick the first row and dispatch');

  await assert.rejects(() => read.execute({
    steps: [{ as: 'mixed', action: 'readTable', inputFile: path.join(credRoot, 'missing.xlsx'), op: 'job.listV2' }],
  }, { agent: { id: 'step' } }), { code: 'STEP_PLAN_INVALID' });
  await assert.rejects(() => read.execute({
    steps: [{ as: 'x', action: 'readTable', inputFile: path.join(credRoot, 'missing.xlsx') }, { as: 'y', action: 'dropTable' }],
  }, { agent: { id: 'step' } }), { code: 'STEP_ACTION_UNSUPPORTED' });
});

test('C2, C4: paginated reads stay on the confirmed session and never return a partial set as complete', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const sizes = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      const body = init.body ? JSON.parse(init.body) : {};
      if (parsed.pathname === '/admin/user/memberList') {
        sizes.push(Number(body.size));
        if (Number(body.page) === 3) return new Response(JSON.stringify({ errno: 401, errmsg: 'expired' }), { status: 401 });
        const page = Number(body.page);
        const size = Number(body.size);
        const list = Array.from({ length: page <= 2 ? size : 0 }, (_, index) => ({ memberId: String(page * 1000 + index) }));
        return Response.json({ errno: 0, data: { count: 400, list } });
      }
      return Response.json({ errno: 0, data: {} });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '测试协会', adminName: '甲', token: 'tok-page', version: '5.10.0' });
  const read = createXhyTools(runtime).find(tool => tool.name === 'xhy_read');

  const limited = await read.execute({
    chamber: '测试协会',
    op: 'user.memberList',
    params: { keyword: '', memberType: 1 },
    paginate: { size: 500, maxPages: 1, listPath: 'list', totalPath: 'count' },
    maxItems: 0,
  }, { agent: { id: 'page' } });
  assert.equal(sizes[0], 200, 'member page size follows the catalog contract');
  assert.equal(limited.complete, false);
  assert.equal(limited.stopReason, 'page-limit');

  let expired = false;
  const runtime2 = createRuntime({
    credRoot: path.join(credRoot, 'expired'), stateDir: path.join(stateDir, 'expired'), protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      const body = init.body ? JSON.parse(init.body) : {};
      if (parsed.pathname === '/admin/user/memberList') {
        if (Number(body.page) === 2) return Response.json({ errno: 401, errmsg: 'expired' });
        return Response.json({ errno: 0, data: { count: 400, list: Array.from({ length: 200 }, (_, index) => ({ memberId: String(index) })) } });
      }
      return Response.json({ errno: 0, data: {} });
    },
  });
  runtime2.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '测试协会', adminName: '甲', token: 'tok-page', version: '5.10.0' });
  const read2 = createXhyTools(runtime2).find(tool => tool.name === 'xhy_read');
  await assert.rejects(() => read2.execute({
    chamber: '测试协会',
    op: 'user.memberList',
    params: { keyword: '', memberType: 1 },
    paginate: { size: 200, maxPages: 10, listPath: 'list', totalPath: 'count' },
  }, { agent: { id: 'page' } }), err => { expired = err.code === 'SESSION_EXPIRED'; return expired; });
  assert.equal(expired, true);
});

test('C4: steps inherit the confirmed association and stop before cross-identity data use', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      const body = init.body ? JSON.parse(init.body) : {};
      if (parsed.pathname === '/admin/user/memberList') {
        calls.push({ shId: body.shId, jobId: body.jobId });
        return Response.json({ errno: 0, data: { count: 1, list: [{ memberId: '1001', username: '会员' }] } });
      }
      return Response.json({ errno: 0, data: {} });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '甲协会', adminName: '甲', token: 'tok-a', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '202', branchId: '0', adminId: '2002', chamberName: '乙协会', adminName: '乙', token: 'tok-b', version: '5.10.0' });
  const askUser = async ({ questions }) => ({
    answers: [{ id: 'association', selected: [questions[0].options.find(option => option.label.includes('甲协会')).label] }],
  });
  const read = createXhyTools({ ...runtime, askUser }).find(tool => tool.name === 'xhy_read');
  const paged = { size: 200, maxPages: 1, listPath: 'list', totalPath: 'count' };
  const pipeline = await read.execute({
    chamber: '甲协会', shId: '202',
    steps: [
      { as: 'first', op: 'user.memberList', params: { page: 1, size: 200 }, paginate: paged, returnData: false },
      { as: 'second', op: 'user.memberList', params: { jobId: '$steps.first.totalFetched' } },
    ],
  }, { agent: { id: 'step-scope' } });
  assert.deepEqual(calls.map(call => call.shId), ['806', '806']);
  assert.equal(calls[1].jobId, 1);
  assert.deepEqual(pipeline.pipeline.map(step => step.identity.shId), ['806', '806']);

  calls.length = 0;
  await assert.rejects(() => read.execute({
    chamber: '甲协会',
    steps: [
      { as: 'first', op: 'user.memberList', params: { page: 1, size: 200 }, paginate: paged, returnData: false },
      { as: 'second', op: 'user.memberList', chamber: '乙协会', params: { jobId: '$steps.first.totalFetched' } },
    ],
  }, { agent: { id: 'step-scope' } }), err => err.code === 'STEP_IDENTITY_MISMATCH' && err.step === 'second');
  assert.ok(!calls.some(call => call.shId === '202'), 'cross-identity consumption must stop before dispatch');
  assert.equal(calls.length, 1);
});

test('C6: local table steps redact credential-like columns in samples, hidden results and exports', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: async () => Response.json({ errno: 0, data: {} }) });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '甲协会', adminName: '甲', token: 'tok-local', version: '5.10.0' });
  const read = createXhyTools(runtime).find(tool => tool.name === 'xhy_read');
  const table = path.join(dir, 'secrets.xlsx');
  writeXlsxTable(table, {
    columns: ['姓名', 'password', 'token', '手机号码'],
    records: [
      { 姓名: '甲某', password: 'PWD-MARK-1', token: 'TOK-MARK-2', 手机号码: '13800000001' },
      { 姓名: '乙某', password: 'PWD-MARK-3', token: 'TOK-MARK-4', 手机号码: '13800000002' },
    ],
  });
  const shown = await read.execute({ chamber: '甲协会', steps: [{ as: 't', action: 'readTable', inputFile: table, maxItems: 5 }] }, { agent: { id: 'redact' } });
  assert.deepEqual(shown.pipeline[0].sensitiveColumns.sort(), ['password', 'token']);
  assert.deepEqual(shown.pipeline[0].data.sample.map(row => row.password), ['[REDACTED]', '[REDACTED]']);
  for (const marker of ['PWD-MARK', 'TOK-MARK']) assert.ok(!JSON.stringify(shown).includes(marker));

  const hidden = await read.execute({
    chamber: '甲协会',
    steps: [
      { as: 't', action: 'readTable', inputFile: table, returnData: false },
      { as: 'cards', action: 'deduplicate', source: '$steps.t.rows', key: '姓名', maxItems: 20, returnData: false },
    ],
  }, { agent: { id: 'redact' } });
  assert.equal(hidden.pipeline[1].saved, true);
  assert.equal(hidden.pipeline[1].data, undefined);
  for (const marker of ['PWD-MARK', 'TOK-MARK']) assert.ok(!JSON.stringify(hidden).includes(marker));

  await assert.rejects(() => read.execute({
    chamber: '甲协会',
    steps: [
      { as: 't', action: 'readTable', inputFile: table, returnData: false },
      { as: 'cards', action: 'deduplicate', source: '$steps.t.rows', key: 'password' },
    ],
  }, { agent: { id: 'redact' } }), { code: 'STEP_SENSITIVE_KEY' });

  const exported = await read.execute({
    chamber: '甲协会',
    steps: [
      { as: 't', action: 'readTable', inputFile: table, returnData: false },
      { as: 'out', action: 'export', source: '$steps.t.rows', columns: ['姓名', 'password', 'token'], fileName: 'secrets-export.xlsx', maxItems: 0 },
    ],
  }, { agent: { id: 'redact' } });
  const fileText = JSON.stringify(readWorkbook(exported.pipeline[1].filePath).rows);
  for (const marker of ['PWD-MARK', 'TOK-MARK']) assert.ok(!fileText.includes(marker));
});
test('C4: layered chamber/shId selectors ask once and stay on the confirmed association', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      const body = init.body ? JSON.parse(init.body) : {};
      if (parsed.pathname === '/admin/user/memberList') {
        calls.push(body.shId);
        return Response.json({ errno: 0, data: { count: 1, list: [{ memberId: '1001' }] } });
      }
      return Response.json({ errno: 0, data: {} });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '甲协会', adminName: '甲', token: 'tok-a', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '202', branchId: '0', adminId: '2002', chamberName: '乙协会', adminName: '乙', token: 'tok-b', version: '5.10.0' });
  const deferred = Promise.withResolvers();
  let asked = null;
  const read = createXhyTools({ ...runtime, askUser: request => { asked = request; return deferred.promise; } }).find(tool => tool.name === 'xhy_read');
  const running = read.execute({
    chamber: '甲协会',
    steps: [
      { as: 'first', op: 'user.memberList', shId: '202' },
      { as: 'second', op: 'user.memberList' },
    ],
  }, { agent: { id: 'layered' } });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(asked, 'outer chamber and first-step shId conflict must be confirmed');
  assert.deepEqual(calls, [], 'no business request before the layered confirmation');
  const label = asked.questions[0].options.find(option => option.label.includes('甲协会')).label;
  deferred.resolve({ answers: [{ id: 'association', selected: [label] }] });
  const result = await running;
  assert.deepEqual(calls, ['806', '806']);
  assert.deepEqual(result.pipeline.map(step => step.identity.shId), ['806', '806']);
});

test('C6: Cookie, Authorization and sms/verify code columns never reach samples or exports', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: async () => Response.json({ errno: 0, data: {} }) });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '甲协会', adminName: '甲', token: 'tok-local', version: '5.10.0' });
  const read = createXhyTools(runtime).find(tool => tool.name === 'xhy_read');
  const table = path.join(dir, 'credentials.xlsx');
  writeXlsxTable(table, {
    columns: ['姓名', 'Cookie', 'Authorization', 'sms_code', 'verify_code', '手机号码'],
    records: [
      { 姓名: '甲某', Cookie: 'COOKIE-MARK-1', Authorization: 'AUTH-MARK-1', sms_code: 'SMS-MARK-1', verify_code: 'VERIFY-MARK-1', 手机号码: '13800000001' },
      { 姓名: '乙某', Cookie: 'COOKIE-MARK-2', Authorization: 'AUTH-MARK-2', sms_code: 'SMS-MARK-2', verify_code: 'VERIFY-MARK-2', 手机号码: '13800000002' },
    ],
  });
  const markers = ['COOKIE-MARK', 'AUTH-MARK', 'SMS-MARK', 'VERIFY-MARK'];
  const shown = await read.execute({ chamber: '甲协会', steps: [{ as: 't', action: 'readTable', inputFile: table, maxItems: 2 }] }, { agent: { id: 'c6b' } });
  assert.deepEqual(shown.pipeline[0].sensitiveColumns.sort(), ['Authorization', 'Cookie', 'sms_code', 'verify_code'].sort());
  for (const marker of markers) assert.ok(!JSON.stringify(shown).includes(marker));

  const exported = await read.execute({
    chamber: '甲协会',
    steps: [
      { as: 't', action: 'readTable', inputFile: table, returnData: false },
      { as: 'out', action: 'export', source: '$steps.t.rows', fileName: 'credentials-export.xlsx', maxItems: 0 },
    ],
  }, { agent: { id: 'c6b' } });
  const fileText = JSON.stringify(readWorkbook(exported.pipeline[1].filePath).rows);
  for (const marker of markers) assert.ok(!fileText.includes(marker));
});

test('C4: MCP returns the ambiguous identity candidates without credentials', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: async () => Response.json({ errno: 0, data: {} }) });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '甲协会', adminName: '甲', token: 'tok-amb-a', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1002', chamberName: '甲协会', adminName: '甲二', token: 'tok-amb-b', version: '5.10.0' });
  const server = createMcpServer({ runtime, desktopApproval: false });
  await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } });
  const reply = await server.handleMessage({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'xhy_read', arguments: { chamber: '甲协会', op: 'user.memberList', params: {} } },
  });
  assert.equal(reply.result.isError, true);
  const payload = JSON.parse(reply.result.content[0].text);
  assert.equal(payload.code, 'AMBIGUOUS_IDENTITY');
  assert.equal(payload.candidates.length, 2);
  assert.ok(payload.candidates.every(candidate => candidate.shId === '806' && candidate.adminId));
  assert.match(payload.nextStep, /分会与管理员/);
  assert.ok(!JSON.stringify(payload).includes('tok-amb'));
});
test('C4: repeating the same association number inherits the confirmed branch and administrator', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      const body = init.body ? JSON.parse(init.body) : {};
      if (parsed.pathname === '/admin/user/memberList') {
        calls.push({ branchId: body.branchId === undefined ? '' : String(body.branchId) });
        return Response.json({ errno: 0, data: { count: 1, list: [{ memberId: '1001' }] } });
      }
      return Response.json({ errno: 0, data: {} });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '6', adminId: '1002', chamberName: '甲协会', adminName: '甲分会', token: 'tok-branch', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '甲协会', adminName: '甲总会', token: 'tok-main', version: '5.10.0' });
  const defaultAssociation = { shId: '806', branchId: '0', adminId: '1001', chamberName: '甲协会' };
  const read = createXhyTools({ ...runtime, workbenchSessions: { get: () => defaultAssociation } }).find(tool => tool.name === 'xhy_read');
  const paged = { size: 200, maxPages: 1, listPath: 'list', totalPath: 'count' };
  const result = await read.execute({
    shId: '806', branchId: '6', adminId: '1002',
    steps: [
      { as: 'first', op: 'user.memberList', params: { page: 1, size: 200 }, paginate: paged, returnData: false },
      { as: 'repeat-id', op: 'user.memberList', shId: '806', params: { page: 1, size: 1 } },
      { as: 'repeat-name', op: 'user.memberList', chamber: '甲协会', params: { page: 1, size: 1 } },
      { as: 'with-ref', op: 'user.memberList', shId: '806', params: { jobId: '$steps.first.totalFetched' } },
    ],
  }, { agent: { id: 'repeat' } });
  assert.deepEqual(calls.map(call => call.branchId), ['6', '6', '6', '6']);
  assert.deepEqual(result.pipeline.map(step => step.identity.adminId), ['1002', '1002', '1002', '1002']);
  assert.deepEqual(result.pipeline.map(step => step.identity.branchId), ['6', '6', '6', '6']);
});

test('C6: spaced and permanently encoded credential column names are redacted and rejected as keys', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: async () => Response.json({ errno: 0, data: {} }) });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '甲协会', adminName: '甲', token: 'tok-local', version: '5.10.0' });
  const read = createXhyTools(runtime).find(tool => tool.name === 'xhy_read');
  const table = path.join(dir, 'spaced.xlsx');
  const columns = ['姓名', 'permanent_code', 'keyBytes', '密 码', '验 证 码', '私 钥', '验_证_码', '密-码'];
  writeXlsxTable(table, {
    columns,
    records: [{
      姓名: '甲某', permanent_code: 'PERM-MARK-1', keyBytes: 'KEY-MARK-1', '密 码': 'CN-PWD-MARK-1',
      '验 证 码': 'CN-SMS-MARK-1', '私 钥': 'CN-KEY-MARK-1', '验_证_码': 'CN-UNDER-MARK-1', '密-码': 'CN-DASH-MARK-1',
    }],
  });
  const markers = ['PERM-MARK', 'KEY-MARK', 'CN-PWD-MARK', 'CN-SMS-MARK', 'CN-KEY-MARK', 'CN-UNDER-MARK', 'CN-DASH-MARK'];
  const shown = await read.execute({ chamber: '甲协会', steps: [{ as: 't', action: 'readTable', inputFile: table, maxItems: 1 }] }, { agent: { id: 'c6c' } });
  const sensitive = shown.pipeline[0].sensitiveColumns;
  for (const column of ['permanent_code', 'keyBytes', '密 码', '验 证 码', '私 钥', '验_证_码', '密-码']) {
    assert.ok(sensitive.includes(column), `${column} must be treated as sensitive`);
  }
  for (const marker of markers) assert.ok(!JSON.stringify(shown).includes(marker), `summary leaked ${marker}`);
  const exported = await read.execute({
    chamber: '甲协会',
    steps: [
      { as: 't', action: 'readTable', inputFile: table, returnData: false },
      { as: 'out', action: 'export', source: '$steps.t.rows', fileName: 'spaced-export.xlsx', maxItems: 0 },
    ],
  }, { agent: { id: 'c6c' } });
  const fileText = JSON.stringify(readWorkbook(exported.pipeline[1].filePath).rows);
  for (const marker of markers) assert.ok(!fileText.includes(marker), `export leaked ${marker}`);
  await assert.rejects(() => read.execute({
    chamber: '甲协会',
    steps: [
      { as: 't', action: 'readTable', inputFile: table, returnData: false },
      { as: 'd', action: 'groupBy', source: '$steps.t.rows', key: '密 码' },
    ],
  }, { agent: { id: 'c6c' } }), { code: 'STEP_SENSITIVE_KEY' });
  const normalKey = await read.execute({
    chamber: '甲协会',
    steps: [
      { as: 't', action: 'readTable', inputFile: table, returnData: false },
      { as: 'd', action: 'groupBy', source: '$steps.t.rows', key: '姓名', returnData: false },
    ],
  }, { agent: { id: 'c6c' } });
  assert.equal(normalKey.pipeline[1].totalGroups, 1);
});
test('C4: switching service inside steps keeps the confirmed association and restores the admin branch', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const requests = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      const body = init.body ? JSON.parse(init.body) : {};
      if (parsed.pathname === '/admin/user/memberList') {
        requests.push({ kind: 'admin', shId: String(body.shId), branchId: String(body.branchId ?? '') });
        return Response.json({ errno: 0, data: { count: 1, list: [{ memberId: '1' }] } });
      }
      if (/\/chamberConfig\/formConfig$/.test(parsed.pathname)) {
        requests.push({ kind: 'super-field', shId: String(parsed.searchParams.get('shId') || '') });
        return Response.json({ errno: 0, data: { fields: [] } });
      }
      return Response.json({ errno: 0, data: {} });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '6', adminId: '124', chamberName: '甲协会', adminName: '甲分会', token: 'tok-branch', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '11', chamberName: '甲协会', adminName: '甲总会', token: 'tok-main', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '202', branchId: '0', adminId: '22', chamberName: '乙协会', adminName: '乙', token: 'tok-other', version: '5.10.0' });
  runtime.credStore.saveSuperSession({ token: 'super-token-fixture' });
  const workbench = { get: () => ({ shId: '101', branchId: '0', adminId: '11', chamberName: '甲协会' }) };
  const read = createXhyTools({ ...runtime, workbenchSessions: workbench }).find(tool => tool.name === 'xhy_read');
  const page = { size: 200, maxPages: 1, listPath: 'list', totalPath: 'count' };

  const branch = await read.execute({ shId: '101', branchId: '6', adminId: '124', steps: [
    { as: 'a', op: 'user.memberList', params: { page: 1, size: 200 }, paginate: page, returnData: false },
    { as: 'b', op: 'super.field.formConfig' },
    { as: 'c', op: 'user.memberList', params: { page: 1, size: 200 }, paginate: page, returnData: false },
  ] }, { agent: { id: 'service-switch' } });
  assert.deepEqual(requests.map(item => `${item.kind}:${item.shId}`), ['admin:101', 'super-field:101', 'admin:101']);
  assert.deepEqual(requests.filter(item => item.kind === 'admin').map(item => item.branchId), ['6', '6']);
  assert.deepEqual(branch.pipeline.map(step => step.identity?.branchId), ['6', undefined, '6']);
  assert.deepEqual(branch.pipeline.map(step => step.identity?.adminId), ['124', undefined, '124']);

  requests.length = 0;
  const other = await read.execute({ shId: '202', steps: [
    { as: 'a', op: 'user.memberList', params: { page: 1, size: 200 }, paginate: page, returnData: false },
    { as: 'b', op: 'super.field.formConfig' },
  ] }, { agent: { id: 'service-switch' } });
  assert.deepEqual(requests.map(item => item.shId), ['202', '202']);
  assert.ok(!requests.some(item => item.shId === '101'));
  assert.deepEqual(other.pipeline.map(step => step.identity?.shId), ['202', '202']);

  const config = { op: 'super.field.formConfig' };
  const members = { op: 'user.memberList' };
  const sub = { branchId: '6', adminId: '124' };
  for (const args of [
    { ...sub, steps: [config, members] },
    { steps: [config, { ...members, ...sub }] },
    { ...sub, steps: [config, { ...members, chamber: '甲协会' }] },
    { ...sub, steps: [config, { ...members, shId: '202' }, { ...members, shId: '101' }] },
  ]) {
    requests.length = 0;
    const result = await read.execute({ shId: '101', ...args });
    assert.equal(result.pipeline.at(-1).identity.adminId, '124');
    assert.equal(requests.at(-1).branchId, '6');
  }
  requests.length = 0;
  await assert.rejects(read.execute({ shId: '101', steps: [config, { ...members, adminId: '999' }] }), { code: 'SESSION_NOT_FOUND' });
  assert.deepEqual(requests.map(r => r.kind), ['super-field']);
});

test('C4: conflicting association name and id are confirmed before MMS applicant resolution', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const requests = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async url => {
      const parsed = new URL(url);
      if (/\/mms\/declaration\/projectType\/projectTypes$/.test(parsed.pathname)) {
        requests.push(String(parsed.searchParams.get('shId') || ''));
        return Response.json({ errno: 0, data: [] });
      }
      return Response.json({ errno: 0, data: {} });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '11', chamberName: '甲协会', adminName: '甲', token: 'tok-a', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '202', branchId: '0', adminId: '22', chamberName: '乙协会', adminName: '乙', token: 'tok-b', version: '5.10.0' });
  runtime.credStore.saveMmsSession({ shId: '101', userId: '1001', memberId: '0', offerId: '0', companyId: '0', level: '0', token: 'mms-a-token', zToken: 'z-mms-a' });
  runtime.credStore.saveMmsSession({ shId: '202', userId: '2002', memberId: '0', offerId: '0', companyId: '0', level: '0', token: 'mms-b-token', zToken: 'z-mms-b' });
  const deferred = Promise.withResolvers();
  let asked = null;
  const read = createXhyTools({ ...runtime, askUser: request => { asked = request; return deferred.promise; } }).find(tool => tool.name === 'xhy_read');
  const running = read.execute({ chamber: '甲协会', steps: [{ as: 'types', op: 'mms.declaration.projectTypes', shId: '202' }] }, { agent: { id: 'mms-conflict' } });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(asked);
  assert.deepEqual(requests, []);
  const label = asked.questions[0].options.find(option => option.label.includes('甲协会')).label;
  deferred.resolve({ answers: [{ id: 'association', selected: [label] }] });
  const result = await running;
  assert.deepEqual(requests, ['101']);
  assert.equal(result.pipeline[0].identity.shId, '101');

  const server = createMcpServer({ runtime, desktopApproval: false });
  await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {} } });
  requests.length = 0;
  const reply = await server.handleMessage({
    jsonrpc: '2.0', id: 2, method: 'tools/call',
    params: { name: 'xhy_read', arguments: { chamber: '甲协会', shId: '202', steps: [{ as: 'types', op: 'mms.declaration.projectTypes' }] } },
  });
  const payload = JSON.parse(reply.result.content[0].text);
  assert.equal(payload.code, 'ASSOCIATION_CONFIRMATION_REQUIRED');
  assert.equal(payload.candidates.length, 2);
  assert.deepEqual(requests, []);
});

test('C6: certKey columns are redacted while pinyin and shipping columns stay ordinary', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: async () => Response.json({ errno: 0, data: {} }) });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '甲协会', adminName: '甲', token: 'tok-local', version: '5.10.0' });
  const read = createXhyTools(runtime).find(tool => tool.name === 'xhy_read');
  const table = path.join(dir, 'cert-keys.xlsx');
  const sensitive = ['certKey', 'cert_key', 'cert-key', 'privateKey', 'keyBytes', 'permanent_code', '密 码', '验 证 码', 'PIN', 'PIN码', 'login_pin', 'loginPIN', '登录PIN'];
  const ordinary = ['pinyin', 'memberPinYin', 'shippingAddress', 'shippingNo'];
  const markers = {
    certKey: 'CERT1-MARK', cert_key: 'CERT2-MARK', 'cert-key': 'CERT3-MARK', privateKey: 'PRIV-MARK', keyBytes: 'KEYB-MARK',
    permanent_code: 'PERM-MARK', '密 码': 'CN-PWD-MARK', '验 证 码': 'CN-SMS-MARK',
    PIN: 'PIN-MARK', PIN码: 'CN-PIN-MARK', login_pin: 'LOGIN-MARK', loginPIN: 'CAMEL-MARK', 登录PIN: 'ZH-MARK',
    pinyin: 'PINYIN-VALUE', memberPinYin: 'MEMBER-PINYIN', shippingAddress: 'ADDRESS-VALUE', shippingNo: 'SHIPNO-VALUE',
  };
  writeXlsxTable(table, { columns: ['姓名', ...sensitive, ...ordinary], records: [{ 姓名: '甲某', ...markers }] });
  const shown = await read.execute({ chamber: '甲协会', steps: [{ as: 't', action: 'readTable', inputFile: table, maxItems: 1 }] }, { agent: { id: 'c6-cert' } });
  for (const column of sensitive) assert.ok(shown.pipeline[0].sensitiveColumns.includes(column), `${column} must be sensitive`);
  for (const column of ordinary) assert.ok(!shown.pipeline[0].sensitiveColumns.includes(column), `${column} must stay ordinary`);
  const summaryText = JSON.stringify(shown);
  for (const column of sensitive) assert.ok(!summaryText.includes(markers[column]));
  for (const column of ordinary) assert.ok(summaryText.includes(markers[column]));
  await assert.rejects(() => read.execute({
    chamber: '甲协会',
    steps: [
      { as: 't', action: 'readTable', inputFile: table, returnData: false },
      { as: 'g', action: 'groupBy', source: '$steps.t.rows', key: 'cert_key' },
    ],
  }, { agent: { id: 'c6-cert' } }), { code: 'STEP_SENSITIVE_KEY' });
  const ordinaryKey = await read.execute({
    chamber: '甲协会',
    steps: [
      { as: 't', action: 'readTable', inputFile: table, returnData: false },
      { as: 'g', action: 'groupBy', source: '$steps.t.rows', key: 'memberPinYin', returnData: false },
    ],
  }, { agent: { id: 'c6-cert' } });
  assert.equal(ordinaryKey.pipeline[1].totalGroups, 1);
  const exported = await read.execute({ steps: [
    { action: 'readTable', inputFile: table, returnData: false },
    { action: 'export', source: '$prev.rows' },
  ] });
  const rows = JSON.stringify(readWorkbook(exported.pipeline[1].filePath).rows);
  for (const key of sensitive) assert.ok(!rows.includes(markers[key]), key);
  for (const key of ordinary) assert.ok(rows.includes(markers[key]), key);
  await assert.rejects(read.execute({ steps: [
    { action: 'readTable', inputFile: table },
    { action: 'groupBy', source: '$prev.rows', key: 'loginPIN' },
  ] }), { code: 'STEP_SENSITIVE_KEY' });
});

test('C2, C4: applicant selection is independent of administrator count and honors the requested user on first use', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [];
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: async url => {
    calls.push(new URL(url).pathname);
    return Response.json({ errno: 0, data: [] });
  } });
  const store = runtime.credStore;
  for (const adminId of ['1', '2']) {
    store.saveAdminSession({ shId: '101', branchId: '0', adminId, chamberName: '甲协会', token: 'fixture-admin' });
  }
  for (const [shId, chamberName] of [['101', '甲协会'], ['303', '丙协会']]) {
    store.saveMmsSession({ shId, chamberName, userId: '321', token: 'fixture-mms', zToken: 'fixture-z' });
  }
  const read = createXhyTools(runtime).find(t => t.name === 'xhy_read');
  const applicant = { op: 'mms.declaration.projectTypes' };
  for (const [shId, chamber] of [['101', '甲协会'], ['303', '丙协会']]) {
    const result = await read.execute({ ...applicant, chamber, shId });
    assert.equal(result.identity.userId, '321');
    assert.equal(result.identity.shId, shId);
  }
  calls.length = 0;
  await assert.rejects(read.execute({ ...applicant, chamber: '甲协会', shId: '303' }), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
  assert.deepEqual(calls, []);
  for (const outer of [true, false]) {
    calls.length = 0;
    const selector = { userId: '999' };
    await assert.rejects(read.execute({
      shId: '101', adminId: '1', ...(outer ? selector : {}),
      steps: [{ op: 'user.memberList' }, { ...applicant, ...(outer ? {} : selector) }],
    }), { code: 'MMS_NOT_FOUND' });
    assert.deepEqual(calls, ['/admin/user/memberList']);
  }
});

test('C4: roster review keeps all possible names regardless of field order and distinguishes a confirmed empty association', async () => {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  const name = { id: 'n', fieldName: '姓名', fieldProperty: 'username' };
  const fields = [name, { id: 'i', fieldName: '身份证号', fieldProperty: 'idCard' }, { id: 'p', fieldName: '手机号', fieldProperty: 'mobile' }];
  const answers = { n: [{ answer: '甲' }, { answer: '丙' }] };
  const members = [
    { memberId: '1', fieldAnswers: answers },
    { memberId: '2', fieldAnswers: { n: [{ answer: '乙' }], i: [{ answer: '2'.repeat(18) }], p: [{ answer: '12222222222' }] } },
  ];
  const runtime = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: async url => {
    const data = new URL(url).pathname.endsWith('memberFields') ? [{ fields }] : { list: members, count: members.length };
    return Response.json({ errno: 0, data });
  } });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '1', chamberName: '甲协会', token: 'fixture' });
  const inputFile = path.join(dir, 'candidates.xlsx');
  writeXlsxTable(inputFile, { columns: ['姓名', '证件号码', '手机号'], records: [
    { 姓名: '甲', 证件号码: '1'.repeat(18) }, { 姓名: '甲', 手机号: '11111111111' },
  ] });
  const wf = createXhyTools(runtime).find(t => t.name === 'xhy_workflow');
  const run = () => wf.execute({ name: 'workflow.member.reconcile', params: { inputFile, shId: '101', reverseCompare: true } });
  const checkReview = async () => {
    const r = await run();
    assert.equal(r.matches.review, 2);
    assert.equal(r.matches.missing, 0);
    assert.equal(r.reverse.extra, 1);
    assert.equal(r.report.verified, true);
  };
  await checkReview();
  answers.n.reverse();
  await checkReview();
  fields.push({ ...name, id: 'other' });
  answers.n = [{ answer: '甲' }];
  answers.other = [{ answer: '甲' }];
  await checkReview();
  members.length = 0;
  const empty = await run();
  assert.equal(empty.matches.missing, 2);
  assert.equal(empty.matches.review, 0);
  assert.match(empty.notes.join(' '), /0 名会员.*2 行未找到/);
  assert.doesNotMatch(empty.notes.join(' '), /未按未找到处理|进入待复核|没有可比对答案/);
});

test('C4, C5: compact discovery distinguishes an import request from checking existing results', () => {
  const catalog = createCatalogIndex();
  const find = query => JSON.parse(catalog.compactCandidates({ query }));
  for (const query of ['会员名单导入成功了吗', '查询会员导入结果', '核对会员编号', '比对个人会员', '找不到会员',
    '哪些会员被禁用了', '审核通过的会员有谁', '官网设置是什么', '查看会员更新记录', '查询已发布的文章列表']) {
    const r = find(query);
    assert.equal(r.scope.intent, 'read', query);
    assert.ok(r.items.length, query);
    for (const item of r.items) {
      assert.ok(!['reversible', 'irreversible'].includes(item.effect), query);
      assert.doesNotMatch(JSON.stringify([item.usage, item.limits]), /xhy_write/, query);
    }
  }
  for (const query of ['导入会员名单', '批量导入会员', '个人会员导入']) {
    assert.equal(find(query).items[0].id, 'import_exl.import', query);
  }
  assert.equal(find('会员列表').items[0].id, 'user.memberList');
  assert.equal(find('这份名单里哪些人在会员列表里查不到').items[0].id, 'workflow.member.reconcile');
});

test('C1, C4, C5, C10: design view exposes native moduleSelection and compose_apply mixes native modules, containers, and custom 100', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const state = {
    global: {
      appletCodeSwitch: 3, articleShowType: 1, floatImage: '', floatLink: '', menuAside: 1, menuStyleType: 1,
      themeColor: '#0B4F8A', openGrayStyle: false, allowCopy: true, viewDisplay: true, showForeword: true,
      toppingColor: false, titleBackImg: '', titleStyle: 1, globalBgImg: null, floatType: 1, flipSpeed: 2,
      themeWidth: 1240, moduleStyle: '{"verticalSpacing":10}',
    },
    head: {
      logo: '', showWeather: false, navType: 1, bgImg: '', headHeight: 50, navFont: 'Microsoft YaHei',
      navFontSize: 14, navSingleWidth: '', navWidth: 1, pcWebShowLogin: false, canUserApply: false,
      bgColor: '', fontColor: '', pcWebShowSearch: false, showMemberCount: false,
    },
    foot: null,
    navBars: [],
    modules: [
      { id: '901', parentId: '0', showType: 19, online: 1, settings: { html: '<p>旧富文本</p>' } },
    ],
  };

  let nextModId = 700;
  let cosUploadCount = 0;
  const addCalls = [];
  class FakeCOS {
    putObject(_p, cb) {
      cosUploadCount++;
      cb(null, { statusCode: 200 });
    }
  }

  const mockFetcher = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/admin/infoApp/web/domainSites') {
      return new Response(JSON.stringify({ errno: 0, data: [{ id: '1170', name: '副站点D', domain: '' }] }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/globalSetting') return new Response(JSON.stringify({ errno: 0, data: state.global }), { status: 200 });
    if (parsed.pathname === '/admin/infoApp/web/headSetting') return new Response(JSON.stringify({ errno: 0, data: state.head }), { status: 200 });
    if (parsed.pathname === '/admin/infoApp/web/footSetting') return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
    if (parsed.pathname === '/admin/infoApp/web/navBars') return new Response(JSON.stringify({ errno: 0, data: state.navBars }), { status: 200 });
    if (parsed.pathname === '/admin/infoApp/web/getModules') {
      const parentId = parsed.searchParams.get('parentId');
      return new Response(JSON.stringify({ errno: 0, data: state.modules.filter(m => String(m.parentId) === String(parentId)) }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/category/articleCategories') {
      return new Response(JSON.stringify({
        errno: 0,
        data: [{ id: '13', categorySn: '13', categoryName: '新闻中心', parentSn: '0', isList: 2, online: 1 }],
      }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/category/parent_list') {
      const parentSn = parsed.searchParams.get('parentSn');
      const list = parentSn === '13'
        ? [
          { id: '1301', categorySn: '1301', categoryName: '行业动态', parentSn: '13', isList: 1, online: 1 },
          { id: '1302', categorySn: '1302', categoryName: '风采专栏', parentSn: '13', isList: 1, online: 1 },
        ]
        : [];
      return new Response(JSON.stringify({ errno: 0, data: { count: list.length, list } }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/article/list') {
      return new Response(JSON.stringify({
        errno: 0,
        data: { count: 1, list: [{ id: '8801', title: '清洗行业年度简报', publishTime: '2026-12-01' }] },
      }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/homeSlide/list') return new Response(JSON.stringify({ errno: 0, data: { count: 0, list: [] } }), { status: 200 });
    if (parsed.pathname === '/resource/cos/authV2') {
      const fileName = new URLSearchParams(init.body).get('fileName');
      return new Response(JSON.stringify({
        errno: 0,
        data: { key: `shy/995/fullInput/${fileName}`, credentials: { tmpSecretId: 'SID', tmpSecretKey: 'SKEY', sessionToken: 'STOK' } },
      }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/addModule') {
      const body = JSON.parse(init.body);
      const id = String(++nextModId);
      addCalls.push(body);
      state.modules.push({ id, parentId: String(body.parentId), showType: body.showType, online: 1, settings: body.settings });
      return new Response(JSON.stringify({ errno: 0, data: { id } }), { status: 200 });
    }
    if (parsed.pathname === '/admin/infoApp/web/deleteModule') {
      const id = new URLSearchParams(init.body).get('id');
      state.modules = state.modules.filter(m => String(m.id) !== String(id));
      return new Response(JSON.stringify({ errno: 0, data: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ errno: 0, data: {} }), { status: 200 });
  };

  const rt = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: mockFetcher, COS: FakeCOS, launchBrowser: async () => ({ newContext: draftContext, async close() {} }) });
  rt.credStore.saveAdminSession({ shId: '995', branchId: '0', adminId: '5001', chamberName: '中国工业清洗协会', adminName: '管理员', token: 'tok-mix', version: '5.10.0' });
  const tools = createXhyTools({ ...rt });
  const wfTool = tools.find(t => t.name === 'xhy_workflow');
  const exec = { agent: { id: 'mix-agent' }, callId: 'mix-call' };

  // C1: inspect(view="design") surfaces native/custom moduleSelection guidance.
  const design = await wfTool.execute({
    name: 'workflow.site.inspect',
    params: { chamber: '中国工业清洗协会', siteId: '1170', view: 'design', maxSampledCategories: 5 },
  }, exec);
  assert.ok(design.guide?.moduleSelection?.nativeFirst);
  assert.match(design.guide.moduleSelection.nativeFirst, /会刊\(8\).*风采轮播\(10/);
  assert.match(design.guide.moduleSelection.showTypes, /parentSlotKey/);

  // C1: preflight catches native module container category, html misuse, undeclared parentSlotKey, and numeric width with 0 COS/write calls.
  const badNative = await wfTool.execute({
    name: 'workflow.site.local_preview',
    params: {
      chamber: '中国工业清洗协会',
      siteId: '1170',
      modules: [
        { slotKey: 'bad-cat', showType: 4, settings: { title: '动态', categorySn: '13', moduleWidth: 50 } },
        { slotKey: 'bad-html', showType: 1, html: '<div>nope</div>', settings: {} },
        { slotKey: 'bad-parent', showType: 3, parentSlotKey: 'missing-box', settings: { categorySn: '1301' } },
      ],
    },
  }, exec);
  assert.equal(badNative.ok, false);
  assert.equal(badNative.stage, 'preflight');
  assert.ok(badNative.errors.some(e => e.slotKey === 'bad-cat' && e.code === 'CONTAINER_CATEGORY_NOT_QUERYABLE'));
  assert.ok(badNative.errors.some(e => e.slotKey === 'bad-cat' && e.field === 'moduleWidth'));
  assert.ok(badNative.errors.some(e => e.slotKey === 'bad-cat' && e.code === 'NATIVE_MODULE_HEIGHT_REQUIRED'));
  assert.ok(badNative.errors.some(e => e.slotKey === 'bad-html' && e.field === 'settings'));
  assert.ok(badNative.errors.some(e => e.slotKey === 'bad-parent' && e.field === 'parentSlotKey'));
  assert.equal(cosUploadCount, 0);
  assert.equal(addCalls.length, 0);

  // C5, C10: mixed native + container/child + custom 100 passes local_preview and compose_apply cleanly.
  const mixed = await reviewedSiteWrite(wfTool, {
    name: 'workflow.site.compose_apply',
    params: {
      chamber: '中国工业清洗协会',
      siteId: '1170',
      mode: 'replace_all',
      modules: [
        { slotKey: 'banner', showType: 1, settings: { title: '首页轮播', widthType: 1 } },
        { slotKey: 'row-box', showType: 0, settings: { title: '双栏容器' } },
        { slotKey: 'left-news', showType: 4, parentSlotKey: 'row-box', settings: { title: '行业动态', categorySn: '1301', widthType: 1, moduleWidth: '60%', moduleHeight: 360 } },
        { slotKey: 'right-style', showType: 10, parentSlotKey: 'row-box', settings: { title: '风采展示', selectType: 2, categorySn: '1302', showColumnsNum: 10, moduleWidth: '40%' } },
        { slotKey: 'journal', showType: 8, settings: { title: '协会会刊', showTitle: 1, journalStyle: 2, branchShowType: 1, hasMore: 1, moreTag: '', moduleWidth: '100%' } },
        { slotKey: 'custom-cta', widthType: 2, moduleWidth: '100%', html: '<section class="xhy-cta"><h2>协会服务</h2></section>' },
      ],
    },
  }, exec);
  assert.equal(mixed.ok, true);
  assert.equal(mixed.verified, true);
  assert.equal(mixed.orderVerified, true);
  assert.equal(cosUploadCount, 1);
  assert.deepEqual(mixed.deletedModuleIds, ['901']);
  assert.equal(addCalls.length, 6);
  assert.equal(addCalls[0].showType, 1);
  assert.equal(addCalls[1].showType, 0);
  const boxId = mixed.moduleResults.find(m => m.slotKey === 'row-box').moduleId;
  assert.equal(addCalls[2].parentId, boxId);
  assert.equal(addCalls[2].showType, 4);
  assert.equal(addCalls[2].settings.widthType, 2);
  assert.equal(addCalls[3].parentId, boxId);
  assert.equal(addCalls[3].showType, 10);
  assert.equal(addCalls[4].showType, 8);
  assert.equal(addCalls[5].showType, 100);
});

test('C4 C5 C6 C12: migrate article media with the selected session and retain only failed links', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const downloads = [], writes = [], uploads = [];
  class COS {
    putObject(req, done) {
      uploads.push(req.Key);
      done(null, { statusCode: req.Key.endsWith('2') ? 500 : 200 });
    }
  }
  const runtime = createRuntime({
    credRoot, stateDir, COS, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      if (url.startsWith('https://source.test/')) {
        assert.equal(init.headers, undefined);
        downloads.push(url);
        return new Response('media', { status: url.endsWith('bad') ? 404 : 200 });
      }
      if (url.includes('/cos/authV2')) {
        return Response.json({ errno: 0, data: { key: 'a/' + (uploads.length + 1),
          credentials: { tmpSecretId: 'id', tmpSecretKey: 'key', sessionToken: 'sts' } } });
      }
      writes.push(JSON.parse(init.body));
      return Response.json({ errno: 0, data: 'ok' });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '806', branchId: '0', adminId: '1001', chamberName: '甲会', adminName: '甲', token: 'SECRET_TOKEN_987654', version: '5.10.0' });
  const params = {
    title: '迁移', sourceUrl: 'https://source.test/news/1', thumbImg: 'a.png',
    content: '<img data-src="a.png"><video poster="/bad" src="//source.test/v.mp4"></video>' +
      '<a href="/a.pdf">文件</a><a href="/news/">新闻</a><p style="background:url(a.png)">a.png</p>',
  };
  const request = { op: 'infoApp.article.add', shId: '806', params, idempotencyKey: 'C12-test' };
  const res = await runtime.http.executeWrite(request);
  assert.deepEqual(res.media, { uploaded: 2, retained: 2 });
  assert.equal(writes[0].sourceUrl, undefined);
  assert.equal(writes[0].thumbImg, 'https://file.xiehuiyi.com/a/1');
  assert.equal(writes[0].content, params.content.replaceAll('a.png"', writes[0].thumbImg + '"')
    .replace('url(a.png)', 'url(' + writes[0].thumbImg + ')').replace('/a.pdf', 'https://file.xiehuiyi.com/a/3'));
  assert.equal(downloads[0], 'https://source.test/news/a.png');
  await assert.rejects(runtime.http.executeWrite(request));
  assert.equal(downloads.length, 4);
  assert.equal(writes.length, 1);
  const contentUrl = '<img src="https://source.test/bad"><img src="https://file.xiehuiyi.com/a/1">';
  const update = await runtime.http.executeWrite({ op: 'infoApp.article.update', shId: '806', params: { contentUrl } });
  assert.deepEqual(update.media, { uploaded: 0, retained: 1 });
  assert.equal(writes[1].contentUrl, contentUrl);
});

test('C6 C12: transfer resources inside a linked body and leave local addresses untouched', async () => {
  const { migrateArticleMedia } = await import('../dsh-plugin/src/article-media.mjs');
  const input = { contentUrl: 'https://source.test/news/body.txt' };
  const resources = {
    [input.contentUrl]: '<img srcset="a.jpg 1x, b.jpg 2x"><img src="http://127.0.0.1/private">',
    'https://source.test/news/a.jpg': 'a',
    'https://source.test/news/b.jpg': 'b',
  };
  const uploaded = [];
  const { params, media } = await migrateArticleMedia(input, async url => new Response(resources[url]),
    async (fileName, bytes, typeName) => {
      uploaded.push([typeName, bytes.toString()]);
      return { url: 'https://file.xiehuiyi.com/' + (typeName || fileName) };
    });
  assert.equal(params.contentUrl, 'https://file.xiehuiyi.com/fullInput');
  assert.deepEqual(media, { uploaded: 2, retained: 1 });
  assert.deepEqual(uploaded.at(-1), ['fullInput', '<img srcset="https://file.xiehuiyi.com/a.jpg 1x, https://file.xiehuiyi.com/b.jpg 2x"><img src="http://127.0.0.1/private">']);
});
