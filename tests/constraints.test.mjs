import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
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
import { createCredentialStore } from '../dsh-plugin/src/credentials.mjs';
import { createAdminWindows } from '../dsh-plugin/src/admin-windows.mjs';
import { launchChrome } from '../dsh-plugin/src/chrome.mjs';
import { buildPublicUpdatePayload, PUBLIC_DEFAULTS } from '../dsh-plugin/src/site-workflows.mjs';
import { buildRecords, readWorkbook, writeXlsxTable } from '../dsh-plugin/src/table-io.mjs';
import { installCatalogDelivery } from '../dsh-plugin/src/catalog-delivery.mjs';
import { redact } from '../dsh-plugin/src/dpapi.mjs';
import { createWriteLedger } from '../dsh-plugin/src/ledger.mjs';
import { createWorkbenchSessions } from '../dsh-plugin/src/workbench-sessions.mjs';
import { createWorkflowService } from '../dsh-plugin/src/workflows.mjs';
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

test('C1 C13 C16: all registered native routes are searchable without a session, separately from the console', async () => {
  const catalog = createCatalogIndex();
  const find = createXhyTools({ catalog }).find(tool => tool.name === 'xhy_find');
  const lookup = async (query, offset) => JSON.parse(await find.execute({ mode: 'miniapp', query, offset, limit: 15 }));
  let offset = 0;
  const all = [];
  do {
    const page = await lookup('', offset);
    all.push(...page.items);
    offset = page.nextOffset;
  } while (offset);
  assert.equal(all.length, 290);
  assert.equal(new Set(all.map(p => p.route)).size, 290);
  assert.deepEqual(['page', 'relay', 'placeholder'].map(kind => all.filter(p => p.kind === kind).length), [274, 14, 2]);
  const original = all.slice(0, 289).map(({ id, route }) => [id, route]);
  assert.equal(createHash('sha256').update(JSON.stringify(original)).digest('hex'),
    '48c32617adb9910673084bf3eafc9d74cc5c224bb7bf949e90ed1a6d3d3b50ca');
  for (const row of all) {
    const exact = (await lookup(row.route)).items;
    assert.equal(exact.length, 1);
    assert.equal(exact[0].id, row.id);
    assert.deepEqual(Object.keys(exact[0].paramSources), row.params);
    if (row.target) assert.ok(all.some(p => p.route === row.target && p.kind === 'page'));
  }
  const activity = (await lookup('P005')).items[0];
  assert.deepEqual(activity.required, ['id']);
  assert.ok(activity.paramSources.id.some(ref => /^homeIconOtherParams\.js:[1-9]\d*$/.test(ref)));
  assert.deepEqual((await lookup('P149')).items[0].params, ['tagId', 'title']);
  assert.deepEqual((await lookup('P150')).items[0].required, ['id']);
  assert.ok((await lookup('tagId')).items.some(item => item.id === 'P149'));
  for (const [query, expected] of [
    ['查电子会刊列表页的小程序路径', 'workflow.miniapp.resolve_page'],
    ['查询会议议事的小程序路径', 'workflow.miniapp.resolve_page'],
    ['查询证书申请记录的小程序页面路径', 'workflow.miniapp.resolve_page'],
    ['给证书申请记录页面生成小程序码', 'workflow.miniapp.generate_qrcode'],
    ['找投票评选中指定题目的页面路径', 'workflow.miniapp.resolve_page'],
    ['查投票选项路径，不生成二维码', 'workflow.miniapp.resolve_page'],
    ['查询投票评选下的题目和选项', 'questionnaire.questionsWithOptions'],
    ['查询投票评选', 'questionnaire.questionnaireList'],
    ['给投票里的题目选项出码', 'workflow.miniapp.generate_qrcode'],
    ['查询投票评选题目页的路径，先不要生成二维码', 'workflow.miniapp.resolve_page'],
    ['根据投票评选名称、题目名称和选项名称自动查询对应的小程序页面路径并生成二维码', 'workflow.miniapp.generate_qrcode'],
    ['给投票评选出码', 'workflow.miniapp.generate_qrcode'],
    ['给参评选项生成二维码', 'workflow.miniapp.generate_qrcode'],
    ['只查小程序页面路径，不生成二维码', 'workflow.miniapp.resolve_page'],
    ['给电子会刊列表页生成二维码', 'workflow.miniapp.generate_qrcode'],
    ['超管生成小程序页面二维码', 'workflow.miniapp.generate_qrcode'],
    ['给活动详情页生成方形二维码', 'workflow.miniapp.generate_qrcode'],
    ['帮我把电子会刊列表页做成小程序码', 'workflow.miniapp.generate_qrcode'],
    ['生成带指定场景参数的小程序码', 'sms.getWxCode'],
    ['重新生成协会首页和报名页的小程序码', 'chamber.createNewWxacode'],
    ['生成证书相关的小程序二维码并返回图片地址', 'cert.getCertQrCode'],
    ['getWxCode', 'super.chamber.getWxCode'],
    ['给这次年会生成报名二维码', 'activity.getSignUpCode'],
  ]) assert.equal(catalog.find({ query }).items[0].id, expected, query);
  const entry = catalog.lookup({ service: 'super', path: '/superAdmin/chamber/getWxCode', method: 'GET' });
  assert.equal(entry.effect, 'write');
  assert.ok(entry.evidence.sideEffects.includes('file_upload'));
});

// C4 C5 C6 C16: exercise the actual tool, identity, HTTP, ledger and attachment paths, with only the network simulated.
function miniappFixture(t, handler) {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const calls = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const target = new URL(url);
      const request = { path: target.pathname, params: Object.fromEntries(target.searchParams), init };
      calls.push(request);
      const data = await handler(request);
      return data instanceof Response ? data : Response.json({ errno: 0, data });
    },
  });
  runtime.credStore.saveAdminSession({ chamberName: '甲协会', shId: '101', branchId: '0', adminId: '11', token: 'admin-a' });
  runtime.credStore.saveAdminSession({ chamberName: '乙协会', shId: '202', branchId: '0', adminId: '12', token: 'admin-b' });
  runtime.credStore.saveSuperSession({ token: 'super-xhy' });
  const run = (args, name = 'resolve_page') =>
    runtime.workflows.run({ name: 'workflow.miniapp.' + name, params: { shId: '101', ...args } });
  return { runtime, calls, run, generate: args => run(args, 'generate_qrcode') };
}

test('C1 C4 C5 C6 C16: renamed journal icon, generation receipt and image attachments in Harness and MCP', async t => {
  const pagePath = 'package-chamber/pages/journal/journal?tagId=';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const { runtime, calls, run, generate } = miniappFixture(t, ({ path }) => {
    if (path === '/admin/homeIcon/list') return [
      { shId: 101, typeName: 'journal', iconName: '协会简报', online: true, pagePath },
      { shId: 101, typeName: 'journal', iconName: '旧会刊', online: false, pagePath: pagePath + '27' },
    ];
    if (path === '/superAdmin/chamber/getWxCode') return 'https://pcweb.shanghuiyidisk.com/shy/101/qrCode/result.jpg';
    if (path === '/shy/101/qrCode/result.jpg') return new Response(png);
    throw new Error('unexpected request');
  });
  const offline = await run({ query: '电子会刊', offline: true });
  assert.equal(offline.page.id, 'P149');
  assert.equal(calls.length, 0);
  const result = await run({ query: '协会简报' });
  assert.equal(result.path, pagePath);
  assert.equal(result.source, 'homeIcon.list');
  assert.equal(calls.length, 1);
  const tool = createXhyTools({
    ...runtime, workbenchSessions: { get: () => ({ shId: '101', chamberName: '甲协会', adminId: '11', branchId: '0' }) },
    getAttachments: () => ({ saveImages: async images => images.map(im => ({ attachmentId: 'preview', mediaType: im.mediaType })) }),
  }).find(t => t.name === 'xhy_workflow');
  const args = { name: 'workflow.miniapp.generate_qrcode', params: { query: '电子会刊列表页', task: '帮我生成甲协会电子会刊列表页的二维码' } };
  const output = await tool.execute(args);
  assert.equal(output.generated, true);
  assert.equal(output.path, pagePath);
  assert.equal(runtime.ledger.getSnapshot(output.snapshotId).writeParams.path, pagePath);
  assert.deepEqual(fs.readFileSync(output.imageFile), png);
  assert.equal(tool.output.render(args, output)[1].attachment.mediaType, 'image/png');
  const write = calls.find(call => call.path === '/superAdmin/chamber/getWxCode');
  assert.deepEqual(write.params, { shId: '101', path: pagePath, codeType: 'wxacode' });
  assert.equal(write.init.method, 'GET');
  assert.equal(write.init.headers.Authorization, 'Bearer super-xhy');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer admin-a');
  assert.equal(calls.at(-1).init.headers, undefined);
  assert.doesNotMatch(JSON.stringify(output), /admin-a|super-xhy/);
  await assert.rejects(generate({ query: '协会简报' }), { code: 'DUPLICATE_WRITE_BLOCKED' });
  assert.equal(calls.filter(c => c.path.startsWith('/superAdmin')).length, 1);
  const mcp = createMcpServer({ runtime });
  const response = await mcp.handleMessage({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: {
    name: 'xhy_workflow', arguments: { name: args.name, params: { shId: '101', query: '协会简报', codeType: 'qrcode' } },
  } });
  assert.equal(response.result.isError, false);
  assert.equal(response.result.content[1].mimeType, 'image/png');
  assert.equal(calls.at(-2).params.codeType, 'qrcode');
});

test('C4 C13 C16: distinguish named content and categories, never substitute a list or silently choose a duplicate', async t => {
  const { run, generate, calls } = miniappFixture(t, ({ path }) => {
    if (path === '/admin/homeIcon/list') return [];
    if (path === '/admin/homeIcon/activityList') return [{ id: 8, title: '年会' }, { id: 9, title: '年会' }, { id: 10, title: '论坛' }];
    if (path === '/admin/classification/tagTree') return [{ id: 21, tagName: '协会期刊', childTags: [{ id: 22, tagName: '简报' }] }];
    if (path === '/admin/periodical/getDetail') return { id: '9900000000000001', shId: 101, title: '秋季刊', publishStatus: 1 };
    if (path === '/admin/infoApp/article/getDistinctList') return { list: [{ id: 18, title: '协会公告' }], total: 1 };
    if (path === '/admin/questionnaire/questionnaireDetail') return { id: 19, type: 0, publishStatus: 1, shId: 101 };
    throw new Error('unexpected operation');
  });
  const byName = await run({ query: '活动详情', itemName: '论坛' });
  assert.equal(byName.path, 'pages/activity/detail/activityDetail?id=10');
  const multiple = await generate({ query: '活动详情', itemName: '年会' });
  assert.equal(multiple.generated, false);
  assert.deepEqual(multiple.candidates.map(c => c.id), ['8', '9']);
  const tag = await run({ query: '电子会刊', categoryName: '简报' });
  assert.equal(calls.at(-1).params.type, '4');
  assert.equal(tag.path, 'package-chamber/pages/journal/journal?tagId=22');
  assert.equal((await run({ pageId: 'P150', pageParams: { id: '9900000000000001' } })).path,
    'package-chamber/pages/journalDetail/journalDetail?id=9900000000000001');
  assert.equal((await run({ query: '文章详情', itemName: '协会公告' })).path, 'pages/news/article/article?id=18');
  assert.equal((await run({ query: '问卷填写前言', pageParams: { id: 19 } })).path, 'pages/question/questStart/questStart?id=19');
  assert.equal((await run({ query: '问卷填写', pageParams: { id: 19 } })).path, 'package-question/pages/questionAll/questionAll?id=19&type=7');
  for (const pageId of ['P017', 'P117']) {
    assert.equal((await run({ pageId, pageParams: { id: 19, type: 7 } })).ready, true);
    await assert.rejects(generate({ pageId, pageParams: { id: 19, type: 9 } }), /问卷类型/);
  }
  assert.equal((await generate({ pageId: 'P150' })).generated, false);
  assert.equal((await generate({ query: '会刊' })).generated, false);
  assert.equal((await generate({ pageId: 'P018' })).generated, false);
  assert.equal((await generate({ pageId: 'P288' })).generated, false);
  assert.equal((await generate({ pageId: 'P252' })).generated, false);
  assert.ok(calls.every(req => req.path.startsWith('/admin/') && req.params.shId === '101' && !req.path.includes('periodical/getList')));
});

test('C4 C5 C6 C16: no QR writes on conflicting selectors, invalid paths, unknown parameters, read intent or overlong QR', async t => {
  const { runtime, generate, calls } = miniappFixture(t, () => []);
  await assert.rejects(generate({ chamber: '乙协会', query: '首页' }), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
  await assert.rejects(generate({ query: '首页', task: '只查路径，不生成二维码' }));
  await assert.rejects(generate({ pageId: 'P149', path: 'pages/home/home' }));
  await assert.rejects(generate({ query: '会刊详情', path: 'pages/home/home' }));
  await assert.rejects(generate({ query: '电子会刊', pageId: 'P150', pageParams: { id: 20 } }));
  await assert.rejects(generate({ query: 'pages/news/article/article?id=1', path: 'pages/news/article/article?id=2' }));
  await assert.rejects(generate({ query: '电子会刊', tagId: 1 }), /pageParams/);
  await assert.rejects(generate({ path: 'pages/news/article/article?id=2&id=3' }));
  await assert.rejects(generate({ path: 'pages/news/article/article?id=2', pageParams: { id: 1 } }));
  await assert.rejects(generate({ path: 'pages/home/home?shId=202' }));
  await assert.rejects(generate({ query: '会刊详情', pageParams: { id: 9007199254741117 } }));
  await assert.rejects(generate({ query: '电子会刊', codeType: 'qrcode', pageParams: { title: '测试'.repeat(40) } }), /128/);
  await assert.rejects(generate({ query: '首页', codeType: 'wrong' }));
  const op = 'super.chamber.getWxCode';
  await assert.rejects(runtime.http.executeRead({ op, shId: '101' }), { code: 'NOT_READ_OPERATION' });
  await assert.rejects(runtime.http.executeWrite({ op, shId: '101', params: { shId: '202', path: 'pages/home/home' } }), /不一致/);
  await assert.rejects(runtime.http.executeWrite({ op, shId: '101', params: { path: 'https://example.org/' } }));
  await assert.rejects(runtime.http.executeWrite({ op, shId: '101', params: { path: 'pages/home/home?token=foo' } }));
  assert.ok(calls.every(req => req.path === '/admin/homeIcon/list'));
});

test('C4 C16: distinguish fixed query variants, duplicate icon names and conflicting association data', async t => {
  const path = 'package-question/pages/questionList/questionList';
  const journal = 'package-chamber/pages/journal/journal?tagId=';
  const { calls, run, generate } = miniappFixture(t, req => {
    if (req.path === '/admin/homeIcon/list') return [
      { typeName: 'collectInfo', iconName: '信息收集', pagePath: path + '?type=4' },
      ...[10, 11].map(id => ({ typeName: 'journal', iconName: '协会简报', pagePath: journal + id })),
    ];
    if (req.path === '/admin/periodical/getDetail') return { id: 16, title: '同名刊物', shId: 202 };
    if (req.path === '/admin/classification/tagTree') return [{ id: 11, tagName: '已选分类' }];
    throw new Error('unexpected operation');
  });
  assert.equal((await run({ query: '问卷列表' })).path, path);
  assert.equal((await run({ pageId: 'P119' })).path, path);
  assert.equal((await run({ pageId: 'P119', pageParams: { type: 4 } })).path, path + '?type=4');
  assert.equal((await run({ query: '信息收集' })).path, path + '?type=4');
  assert.equal((await run({ query: '数据上报列表' })).path, path + '?type=7');
  assert.equal((await run({ query: '作品投稿列表', offline: true })).path, path + '?type=6');
  assert.match((await run({ query: '单位会员名录' })).path, /\?memberType=2$/);
  assert.equal((await run({ query: '个人会员名录', pageParams: { groupType: 'industry' } })).ready, false);
  await assert.rejects(generate({ query: '数据上报列表', pageParams: { type: 4 } }), /不一致/);
  assert.equal((await generate({ pageId: 'P119', pageParams: { type: 0 } })).generated, false);
  const ambiguous = await generate({ query: '协会简报' });
  assert.deepEqual(ambiguous.candidates.map(o => o.path), [journal + '10', journal + '11']);
  const chosen = await run({ query: '协会简报', path: ambiguous.candidates[1].path });
  assert.equal(chosen.business.title, '已选分类');
  await assert.rejects(generate({ query: '会刊详情', pageParams: { id: 16 } }), /不属于目标协会/);
  assert.ok(calls.every(req => req.path.startsWith('/admin/')));
});

test('C4 C5 C6 C16: a failed download keeps the receipt and direct and workflow calls share one reservation', async t => {
  const route = '/superAdmin/chamber/getWxCode';
  const { runtime, calls, generate } = miniappFixture(t, ({ path }) => {
    if (path === '/admin/homeIcon/list') return [];
    if (path === route) return 'https://pcweb.shanghuiyidisk.com/shy/101/qrCode/test.jpg';
    if (path === '/shy/101/qrCode/test.jpg') return new Response('not an image');
    throw new Error('unexpected operation');
  });
  const result = await generate({ query: '首页' });
  assert.equal(result.generated, true);
  assert.ok(result.imageUrl && result.writeId && !result.imageFile);
  assert.match(result.warning, /勿重复出码/);
  const direct = { service: 'super', path: route, method: 'GET', encoding: 'query', params: { shId: 101, path: '/pages/home/home' } };
  await assert.rejects(runtime.http.executeWrite(direct), { code: 'DUPLICATE_WRITE_BLOCKED' });
  assert.equal(calls.filter(req => req.path === route).length, 1);
  const square = await runtime.http.executeWrite({ ...direct, params: { ...direct.params, codeType: 'qrcode' } });
  assert.ok(square.ok && square.writeId);
  await assert.rejects(generate({ query: '首页', codeType: 'qrcode' }), { code: 'DUPLICATE_WRITE_BLOCKED' });
  assert.equal(calls.filter(req => req.path === route).length, 2);
});

test('C1 C13 C16: all 95 reviewed pages expose the native evidence and their independent entry conditions', async () => {
  const find = createXhyTools({ catalog: createCatalogIndex() }).find(t => t.name === 'xhy_find');
  const lookup = async options => JSON.parse(await find.execute({ mode: 'miniapp', entryGroup: 'unobserved', limit: 15, ...options }));
  const counts = { no_params: 35, optional: 9, required: 42, context: 5, relay: 2, placeholder: 2 };
  const ids = new Set();
  for (const [entryMode, total] of Object.entries(counts)) {
    let offset;
    do {
      const batch = await lookup({ entryMode, offset });
      assert.equal(batch.total, total);
      for (const row of batch.items) {
        assert.equal(row.entryReview.mode, entryMode);
        assert.ok(row.entryReview.reason && row.paramStatus);
        assert.notEqual(row.paramStatus, '未观察到参数');
        const detail = (await lookup({ query: row.id })).items[0];
        assert.ok(detail.entryReview.evidence.some(file => file.startsWith('mina/' + row.route + '.js:')));
        if (entryMode === 'no_params') assert.deepEqual(row.params, []);
        if (entryMode === 'required') assert.ok(row.required?.length || row.entryReview.alternatives?.length);
        if (entryMode === 'context' || entryMode === 'relay') assert.ok(row.entryReview.via?.route);
        ids.add(row.id);
      }
      offset = batch.nextOffset;
    } while (offset);
  }
  assert.equal(ids.size, 95);
  assert.equal((await lookup({ entryMode: 'reviewed' })).total, 95);
  const page = async query => (await lookup({ query })).items[0];
  assert.ok((await page('P008')).params.includes('active'));
  assert.ok((await page('P104')).params.includes('memberType'));
  assert.deepEqual((await page('P118')).params, ['id', 'subjectType']);
  assert.ok((await page('P222')).paramSources.sectionId[0].includes('contentSection.js:'));
  assert.ok((await page('P082')).entryReview.incoming.some(ref => ref.includes('activityEntries.js')));
  assert.ok((await page('P081')).paramSources.checkOut[0].includes('behaviors/activityCore.js'));
  assert.deepEqual((await page('P128')).entryReview.callerOnly, ['title', 'applyId']);
  assert.ok((await page('P095')).params.includes('prefillSelf'));
  assert.equal((await page('P094')).params.includes('$pageData'), false);
  assert.deepEqual((await page('P278')).entryReview.callerOnly, ['formId']);
  assert.equal((await page('P001')).params.includes('ticket'), true);
});

test('C1 C13 C16: separate the original 193 pages, actual reads, conditions, forwarded and caller-only keys', async () => {
  const find = createXhyTools({ catalog: createCatalogIndex() }).find(tool => tool.name === 'xhy_find');
  const lookup = async args => JSON.parse(await find.execute({ mode: 'miniapp', ...args }));
  assert.equal((await lookup({ entryMode: 'reviewed' })).total, 290);
  const group = { entryGroup: 'observed' };
  const batch = await lookup(group);
  assert.equal(batch.total, 193);
  assert.deepEqual(batch.counts, { no_params: 1, optional: 69, required: 100, context: 9, special: 2, relay: 12 });
  for (const [entryMode, n] of Object.entries(batch.counts)) {
    assert.equal((await lookup({ ...group, entryMode })).total, n);
  }
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/miniapp-pages.json'), 'utf8'));
  const stats = data.nativeReview.groups.observed;
  assert.deepEqual([stats.addedPages, stats.addedFields, stats.forwardedPages, stats.forwardedFields], [35, 122, 3, 4]);
  for (const { id, route, entryReview, kind, params, required, optional } of data.pages) {
    assert.ok(entryReview.evidence.some(loc => loc.startsWith('mina/' + route + '.js:')), id);
    const keys = [...new Set([...(required || []), ...optional, ...(entryReview.conditional || []), ...(entryReview.scanOnly || [])])];
    assert.deepEqual(keys.sort(), Object.keys(params).sort(), id);
    if (kind === 'page') for (const refs of Object.values(params)) {
      assert.ok(refs.some(r => r.startsWith('mina/' + route + '.js:') || id === 'P081' && r.startsWith('mina/behaviors/activityCore.js:')), id);
    }
    if (kind === 'relay') assert.deepEqual(Object.keys(params), Object.keys(data.pages.find(x => x.id === entryReview.via.id).params));
  }
  const page = async query => (await lookup({ ...group, query })).items[0];
  assert.deepEqual((await page('P004')).entryReview.callerOnly, ['categorySn']);
  assert.deepEqual((await page('P057')).optional, ['messageId']);
  const exams = await page('P218');
  for (const key of ['signUserId', 'examinationType']) assert.ok(exams.optional.includes(key));
  for (const source of ['examBefore.js', 'activity-btn.js']) {
    const links = exams.links.filter(link => link.source.includes(source) && link.params.includes('examinationType'));
    assert.deepEqual(links.map(link => link.params), [['id', 'examinationType'], ['id', 'examinationType', 'signUserId']]);
    assert.ok(links.every(link => link.fixed.examinationType === '1'));
  }
  assert.deepEqual((await page('P077')).required, ['refForm', 'recordId']);
  assert.ok((await page('P167')).params.includes('receiverId'));
  assert.ok((await page('P238')).params.includes('executorId'));
  assert.ok((await page('P016')).params.includes('photoId'));
  assert.deepEqual((await page('P274')).params, ['showType']);
  assert.deepEqual((await page('P274')).entryReview.callerOnly, ['subjectId']);
  for (const query of ['P088', 'P090', 'P105', 'P234', 'P256', 'P266']) {
    assert.match((await page(query)).sourceNotice, /未找到直接跳转/);
  }
  assert.equal((await page('P113')).sourceNotice, undefined);
});

test('C4 C13 C16 C17: P290 opens the signed-in user’s certificate applications without a record ID', async t => {
  const route = 'package-home/pages/certApplyList/certApplyList';
  const { runtime, run, generate, calls } = miniappFixture(t, ({ path }) => {
    if (path === '/admin/homeIcon/list') return [];
    if (path === '/superAdmin/chamber/getWxCode') return 'https://pcweb.shanghuiyidisk.com/shy/101/qrCode/applies.jpg';
    if (path.endsWith('/applies.jpg')) return new Response(null, { status: 404 });
    throw new Error('unexpected request');
  });
  const find = createXhyTools(runtime).find(t => t.name === 'xhy_find');
  const lookup = async query => JSON.parse(await find.execute({ mode: 'miniapp', query }));
  const [page] = (await lookup('P290')).items;
  assert.equal(page.route, route);
  assert.equal(page.entryReview.mode, 'no_params');
  assert.equal(page.lookup.mode, 'direct');
  assert.deepEqual(page.params, []);
  assert.deepEqual(page.entryReview.callerOnly, ['id']);
  assert.ok(page.entryReview.incoming.some(file => file.includes('/certificate/certificate.js:')));
  assert.ok(page.entryReview.incoming.every(file => !file.includes('/tests/')));
  assert.equal((await lookup('证书申请记录')).items[0].id, 'P290');
  assert.equal((await lookup('证书申领记录')).items[0].id, 'P202');
  assert.equal((await run({ query: '我的证书申请记录' })).path, route);
  assert.equal((await run({ query: '申请记录' })).ready, false);
  for (const key of ['id', 'userId', 'mcId', 'shId']) {
    await assert.rejects(generate({ pageId: 'P290', pageParams: { [key]: '502' } }),
      key === 'id' ? /上游附带字段/ : /不属于已核实的普通页面跳转参数/);
  }
  const result = await generate({ query: '证书申请记录' });
  assert.equal(result.generated, true);
  assert.equal(result.path, route);
  assert.deepEqual(calls.filter(c => c.path.endsWith('/getWxCode')).map(c => c.params.path), [route]);
});

test('C1 C4 C13 C16 C17: meeting entry preserves the scanner, separates identifiers and checks the association before issuing codes', async t => {
  const route = 'package-meeting/pages/entry/entry';
  const { runtime, calls, run, generate } = miniappFixture(t, ({ path }) => {
    if (path === '/admin/homeIcon/list') return [];
    if (path === '/superAdmin/chamber/getWxCode') return 'https://pcweb.shanghuiyidisk.com/shy/101/qrCode/meeting.jpg';
    if (path.endsWith('/meeting.jpg')) return new Response(null, { status: 404 });
    throw new Error('unexpected request');
  });
  const find = createXhyTools(runtime).find(tool => tool.name === 'xhy_find');
  const lookup = async args => JSON.parse(await find.execute({ mode: 'miniapp', ...args }));
  const added = await lookup({ entryGroup: 'added' });
  assert.deepEqual(added.items.map(p => p.id), ['P289', 'P290']);
  const [page] = added.items;
  assert.equal(page.id, 'P289');
  assert.equal(page.label, '会议议事');
  assert.equal(page.route, route);
  assert.equal((await lookup({ query: '会议议事' })).items[0].id, page.id);
  assert.deepEqual(page.entryReview.scanOnly, ['q', 'scene']);
  assert.deepEqual(page.optional.slice().sort(), ['code', 'id', 'meetingCode', 'meetingId', 'meeting_code', 'meeting_id']);
  for (const key of page.optional) {
    const value = /code/i.test(key) ? 'M-52' : '52';
    const result = await run({ pageId: page.id, pageParams: { [key]: value }, offline: true });
    assert.equal(result.path, route + '?' + key + '=' + value);
    assert.equal(result.ready, false);
  }
  assert.equal(calls.length, 0);
  for (const key of page.entryReview.scanOnly) {
    await assert.rejects(run({ pageId: page.id, pageParams: { [key]: '52' } }), /普通页面/);
  }
  const mixed = await generate({ pageId: page.id, pageParams: { meetingId: 52, meetingCode: 'M-53' } });
  assert.equal(mixed.generated, false);
  assert.match(mixed.message, /仅提供一个/);
  for (const pageParams of [{ meetingCode: 'M-52' }, { meetingId: 52 }]) {
    const unverified = await generate({ pageId: page.id, pageParams });
    assert.equal(unverified.generated, false);
    assert.match(unverified.message, /尚未在该协会核实/);
    await assert.rejects(runtime.http.executeWrite({ op: 'super.chamber.getWxCode', shId: '101', params: { path: unverified.path } }));
  }
  assert.ok(calls.every(c => c.path === '/admin/homeIcon/list'));
  assert.equal((await run({ query: '会议议事' })).ready, true);
  const result = await generate({ path: route + '.html' });
  assert.equal(result.generated, true);
  assert.equal(result.path, route);
  assert.deepEqual(calls.filter(c => c.path.endsWith('/getWxCode')).map(c => c.params.path), [route]);
});

test('C4 C5 C6 C16: validate conditional parameters, scan-only, handoff and association icon entries', async t => {
  const { runtime, generate, run, calls } = miniappFixture(t, ({ path }) => {
    if (path === '/admin/homeIcon/list') return [
      { typeName: 'minaBox', iconName: '协会购物', id: 14 },
      { typeName: 'utilBox', iconName: '协会专栏', id: 15, pagePath: 'package-home/pages/storageList/storageList?showType=2' },
      { typeName: 'wxStoreHome', iconName: '协会小店', id: 16, otherSet: '{"wxStoreAppId":"wxabc123"}' },
    ];
    if (path === '/superAdmin/chamber/getWxCode') return 'https://pcweb.shanghuiyidisk.com/shy/101/qrCode/store.jpg';
    if (path.endsWith('/store.jpg')) return new Response(null, { status: 503 });
    throw new Error('unexpected operation');
  });
  assert.deepEqual((await run({ query: '协会购物' })).pageParams, { iconId: '14' });
  assert.deepEqual((await run({ query: '协会专栏' })).pageParams, { id: '15', showType: '2' });
  assert.deepEqual((await run({ query: '协会小店' })).pageParams, { wxStoreAppId: 'wxabc123' });
  assert.equal((await run({ pageId: 'P180', pageParams: { id: 14 } })).ready, false);
  assert.equal((await run({ pageId: 'P186', pageParams: { type: 2, groupType: 'industry' } })).ready, true);
  await assert.rejects(run({ pageId: 'P274', pageParams: { subjectId: 8 } }), /不会读取/);
  await assert.rejects(run({ pageId: 'P004', pageParams: { categorySn: 8 } }), /不会读取/);
  for (const [pageId, pageParams] of [
    ['P073', { practitionerId: 1, recordId: 2 }], ['P117', { type: 12, id: 8 }],
    ['P127', { activeScoreboardVis: true }], ['P138', { ruleId: 2, hasResubmit: 1 }],
    ['P148', { type: 2, tagName: '分类' }], ['P186', { type: 2, memberType: 1 }],
    ['P238', { id: 1, ids: '2,3' }], ['P112', {}], ['P252', {}],
  ]) {
    const result = await generate({ pageId, pageParams });
    assert.equal(result.generated, false, pageId);
    await assert.rejects(runtime.http.executeWrite({ op: 'super.chamber.getWxCode', shId: '101', params: { path: result.path } }));
  }
  assert.ok(calls.every(c => c.path === '/admin/homeIcon/list'));
  const result = await generate({ query: '协会购物' });
  assert.equal(result.generated, true);
  assert.match(calls.at(-2).params.path, /shopMall\?iconId=14$/);
});

test('C4 C6 C16: classify all bare entries, reject cache and handoff pages and never put login arguments in a code', async t => {
  const { runtime, generate, run, calls } = miniappFixture(t, ({ path }) => {
    if (path === '/admin/homeIcon/list') return [];
    if (path === '/superAdmin/chamber/getWxCode') return 'https://pcweb.shanghuiyidisk.com/shy/101/qrCode/help.jpg';
    if (path.endsWith('/help.jpg')) return new Response(null, { status: 404 });
    throw new Error('unexpected operation');
  });
  const rows = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/miniapp-pages.json'), 'utf8')).pages;
  for (const row of rows.filter(p => p.entryReview)) {
    const result = await run({ pageId: row.id });
    assert.equal(result.ready, ['no_params', 'optional'].includes(row.entryReview.mode), row.id);
    assert.equal(result.page.id, row.id);
    if (row.entryReview.mode === 'context') {
      const fields = Object.fromEntries(Object.keys(row.params).filter(k => k.endsWith('Id') || k === 'id').map(k => [k, '32']));
      const blocked = await generate({ pageId: row.id, pageParams: fields });
      assert.equal(blocked.generated, false);
      assert.ok(blocked.message.includes(row.entryReview.via.label));
      await assert.rejects(runtime.http.executeWrite({ op: 'super.chamber.getWxCode', shId: '101', params: { path: blocked.path } }), /不能独立出码/);
    }
  }
  assert.equal((await run({ query: '变更会员等级' })).pageParams.changeType, '3');
  assert.equal((await run({ query: '变更分支机构' })).pageParams.changeType, '2');
  assert.equal((await run({ pageId: 'P129', pageParams: { changeType: '4' } })).ready, false);
  assert.match((await run({ query: '错题集' })).message, /examinationId/);
  assert.equal((await run({ query: '专家名录' })).candidates.length, 2);
  for (const [pageId, key] of [['P001', 'ticket'], ['P001', 'clientId'], ['P050', 'wxOpenid'], ['P094', '$dataKey'], ['P240', 'scene'], ['P284', 'url']]) {
    await assert.rejects(generate({ pageId, pageParams: { [key]: 'private-value' } }), error => !error.message.includes('private-value'));
  }
  assert.ok(calls.every(req => req.path === '/admin/homeIcon/list'));
  const result = await generate({ query: '使用帮助' });
  assert.equal(result.generated, true);
  assert.equal(calls.at(-2).params.path, rows[54].route);
});

test('C4 C5 C13 C16: verify activity pages and distinguish an activity, registration configuration and attendee', async t => {
  const { run, generate, calls } = miniappFixture(t, ({ path }) => {
    if (path === '/admin/homeIcon/list') return [];
    if (path === '/admin/homeIcon/activityList') return [{ id: 17, title: '秋季年会', shId: 101 }];
    const reg = { id: 305, subjectId: 17, type: 1, shId: 101 };
    if (path === '/admin/activity/17/detailV3') return { activity: { id: 17, shId: 101 }, signUpInfo: reg };
    if (path === '/admin/signUp/signUpInfoBySuId') return reg;
    if (path === '/superAdmin/chamber/getWxCode') return 'https://pcweb.shanghuiyidisk.com/shy/101/qrCode/agenda.jpg';
    if (path.endsWith('/agenda.jpg')) return new Response(null, { status: 503 });
    throw new Error('unexpected request');
  });
  for (const pageId of ['P081', 'P082', 'P083']) {
    const entry = await run({ pageId, itemName: '秋季年会' });
    assert.equal(entry.ready, true);
    assert.deepEqual(entry.pageParams, { id: '17' });
  }
  const material = await run({ query: '物料码领取', itemName: '秋季年会' });
  assert.equal(material.path, 'package-activity/pages/materialReceive/materialReceive?id=305');
  assert.equal((await run({ pageId: 'P109', pageParams: { id: '305' } })).ready, true);
  assert.equal((await run({ pageId: 'P108', pageParams: { id: '305' } })).ready, false);
  assert.equal((await run({ pageId: 'P106', itemName: '秋季年会' })).pageParams.suId, '305');
  assert.deepEqual((await run({ pageId: 'P086', itemName: '秋季年会' })).pageParams, { suId: '305' });
  assert.deepEqual((await run({ pageId: 'P084', itemName: '秋季年会' })).pageParams, { id: '17', suId: '305' });
  assert.equal((await run({ pageId: 'P092', pageParams: { id: 17, requestId: 308 } })).ready, false);
  assert.equal((await run({ pageId: 'P092', pageParams: { id: 17, type: 2 } })).ready, false);
  assert.equal((await generate({ pageId: 'P005', pageParams: { id: 17, checkIn: 1, checkOut: 1 } })).generated, false);
  await assert.rejects(generate({ query: '会议日程', pageParams: { id: 17, suId: 306 } }), /不匹配/);
  const ok = await generate({ query: '会议日程', itemName: '秋季年会', pageParams: { suId: '305' } });
  assert.equal(ok.path, 'package-activity/pages/activityAgenda/activityAgenda?id=17&suId=305');
  assert.equal(calls.at(-2).params.path, ok.path);
  assert.equal(calls.filter(c => c.path.includes('/superAdmin/')).length, 1);
});

test('C4 C13 C16: verify native entry identifiers and keep unrelated record IDs and private layouts out of codes', async t => {
  const { run, calls } = miniappFixture(t, ({ path, params }) => {
    if (path === '/admin/homeIcon/list') return [{ iconName: '入会指引', typeName: 'customLayout',
      pagePath: 'package-utils/pages/richTextDisplay/richTextDisplay', otherSet: JSON.stringify({ val: '<p>申请说明</p>' }) }];
    if (path === '/admin/product/detail') return { id: params.id, productName: '软件', audit: 1, online: params.id === '8', shId: 101 };
    if (path === '/admin/declaration/detail') return { id: 43, title: '项目', publishStatus: true };
    if (path === '/admin/knowledgeRace/getKnowledgeRaceDetail') return { id: 52, rankRule: 0, publishStatus: 1 };
    if (path === '/admin/expert/list') return { total: 1, list: [{ id: 88, username: '刘老师', userId: 91 }] };
    throw new Error('unexpected request');
  });
  assert.equal((await run({ query: '产品详情', pageParams: { id: 8 } })).ready, true);
  assert.equal((await run({ query: '产品详情', pageParams: { id: 9 } })).ready, false);
  const expert = await run({ query: '专家主页', itemName: '刘老师' });
  assert.deepEqual(expert.pageParams, { expertId: '88' });
  assert.equal(expert.ready, true);
  const ranking = await run({ pageId: 'P027', pageParams: { raceId: 52 } });
  assert.deepEqual(ranking.pageParams, { raceId: '52', rankRule: '0' });
  assert.equal((await run({ pageId: 'P270', pageParams: { declarationId: 43 } })).ready, true);
  assert.equal((await run({ pageId: 'P270', pageParams: { declarationId: 43, recordId: 42 } })).ready, false);
  const layout = await run({ query: '入会指引' });
  assert.equal(layout.ready, true);
  assert.equal(layout.pageParams.val, '<p>申请说明</p>');
  assert.equal((await run({ pageId: 'P261', pageParams: { val: '其他内容' } })).ready, false);
  assert.ok(calls.every(c => !c.path.includes('expertDetail') && !c.path.startsWith('/superAdmin/')));
});

// C4 C13 C16 C17: match the admin list and the nested questionsWithOptions response.
function voteFixture(t) {
  const votes = [{ shId: 101, id: 8816, type: 2, publishStatus: 1, title: '年度评选' }];
  const questions = {
    8816: [
      { id: 71, questionnaireId: 8816, questionTitle: '优秀团队', list: [{ id: 301, shId: 101, questionId: 71, option: '春风队' }] },
      { id: 72, questionnaireId: 8816, questionTitle: '最佳创意', list: [{ id: 302, shId: 101, questionId: 72, option: '秋实队' }] },
    ],
  };
  const fixture = miniappFixture(t, ({ path, params }) => {
    if (path === '/admin/homeIcon/list') return [{ iconName: '投票评选', typeName: 'voting', pagePath: 'package-vote/pages/voteList/voteList' }];
    if (path === '/admin/questionnaire/questionnaireList') {
      assert.equal(params.type, '2');
      assert.equal(params.publishStatus, '1');
      assert.equal(params.shId, '101');
      const list = votes.filter(v => v.title.includes(params.title || ''));
      return { list, count: fixture.total ?? list.length };
    }
    if (path === '/admin/questionnaire/questionnaireDetail') return votes.find(v => String(v.id) === params.id) ?? null;
    if (path === '/admin/questionnaire/questionsWithOptions') {
      assert.equal(params.sortType, '1');
      assert.equal(params.shId, '101');
      return questions[params.questionnaireId];
    }
    if (path === '/superAdmin/chamber/getWxCode') return 'https://pcweb.shanghuiyidisk.com/shy/101/qrCode/vote.jpg';
    if (path.endsWith('/vote.jpg')) return new Response(Buffer.from([255, 216, 255, 217]));
    throw new Error('unexpected operation ' + path);
  });
  return Object.assign(fixture, { votes, questions, writes: () => fixture.calls.filter(req => req.path.startsWith('/superAdmin/')) });
}

test('C4 C5 C13 C16 C17: resolve all vote levels by name, canonicalize links and send only native IDs to getWxCode', async t => {
  const { run, generate, calls, writes, runtime, questions } = voteFixture(t);
  const path = 'package-vote/pages/voteDetail/voteDetail?id=8816';
  const html = path.replace('?', '.html?');
  const option = 'package-vote/pages/optionDetail/optionDetail?id=301&qId=8816';
  const triple = { voteName: '年度评选', questionName: '优秀团队', optionName: '春风队' };
  const vote = await run({ voteName: triple.voteName });
  assert.equal(vote.path, path);
  assert.equal(vote.ready, true);
  assert.equal(calls.at(-1).params.title, triple.voteName);
  assert.equal((await run({ query: '投票评选', itemName: triple.voteName })).path, path);
  assert.equal((await run({ path: '/' + html })).path, path);
  const question = await run({ questionName: triple.questionName });
  assert.equal(question.path, path);
  assert.equal(question.business.questionId, '71');
  assert.equal(question.business.questionnaireId, '8816');
  assert.match(question.notice, /多道题.*优秀团队/);
  assert.equal((await run({ query: '投票题目页', itemName: '优秀团队' })).path, path);
  assert.equal((await run({ optionName: triple.optionName })).path, option);
  assert.equal((await run({ path: option })).business.questionName, '优秀团队');
  assert.equal((await run({ query: '投票评选', ...triple })).path, option);
  assert.equal((await run({ query: '参评选项详情', itemName: triple.optionName })).path, option);
  assert.equal(writes().length, 0);
  const result = await generate({ ...triple, codeType: 'qrcode', task: '查询投票评选中优秀团队春风队的小程序页面路径并生成二维码' });
  assert.equal(result.generated, true);
  assert.ok(result.imageFile);
  assert.equal(result.path, option);
  assert.deepEqual(result.pageParams, { id: '301', qId: '8816' });
  assert.equal(writes()[0].params.path, option);
  assert.equal(writes()[0].params.codeType, 'qrcode');
  assert.equal(runtime.ledger.getSnapshot(result.snapshotId).writeParams.path, option);
  questions[8816].pop();
  const one = await generate({ questionName: '优秀团队', questionnaireId: '8816' });
  assert.match(one.notice, /默认展开/);
  assert.equal(writes()[1].params.path, path);
  await assert.rejects(generate({ path: html }), { code: 'DUPLICATE_WRITE_BLOCKED' });
  await runtime.http.executeWrite({ op: 'super.chamber.getWxCode', shId: '101', params: { shId: '101', path: html, codeType: 'qrcode' } });
  assert.equal(writes()[2].params.path, path);
  assert.equal(writes().length, 3);
});

test('C4 C5 C16: distinguish identical votes, questions and options and supply full candidate names for retries', async t => {
  const { votes, questions, generate, run, writes } = voteFixture(t);
  votes.push({ ...votes[0], id: 8817 });
  questions[8817] = [{ id: 73, questionnaireId: 8817, questionTitle: '优秀团队', list: [{ id: 303, questionId: 73, option: '春风队' }] }];
  for (const selector of [{ voteName: '年度评选' }, { questionName: '优秀团队' }, { optionName: '春风队' }]) {
    const choice = await generate(selector);
    assert.equal(choice.generated, false);
    assert.deepEqual(choice.candidates.map(v => v.questionnaireId), ['8816', '8817']);
  }
  const narrowed = await run({ voteName: '年度评选', optionName: '秋实队' });
  const sameTitle = await run({ voteName: '年度评选', questionName: '优秀团队' });
  assert.equal((await run(sameTitle.candidates[1])).pageParams.id, '8817');
  assert.equal(narrowed.business.questionId, '72');
  questions[8816][1].list[0].option = '春风队';
  const options = await generate({ questionnaireId: '8816', optionName: '春风队' });
  assert.deepEqual(options.candidates.map(v => [v.questionName, v.optionId]), [['优秀团队', '301'], ['最佳创意', '302']]);
  assert.equal((await run(options.candidates[1])).path, 'package-vote/pages/optionDetail/optionDetail?id=302&qId=8816');
  const partial = await generate({ questionnaireId: '8816', questionName: '优秀', optionName: '春风' });
  assert.equal(partial.generated, false);
  assert.equal(partial.candidates[0].questionName, '优秀团队');
  assert.equal((await generate({ optionName: '不存在' })).total, 0);
  assert.equal(writes().length, 0);
});

test('C4 C5 C13 C16: block mismatched vote parents, incomplete lists, unverified names and non-vote pages', async t => {
  const fixture = voteFixture(t);
  const { votes, questions, generate, writes } = fixture;
  const input = { questionName: '优秀团队', optionName: '春风队' };
  for (const bad of [{ ...input, pageId: 'P230' }, { ...input, pageId: 'P017' }, { ...input, questionId: 0 },
    { ...input, pageParams: { qId: 8817 }, questionnaireId: '8816' }, { ...input, categoryName: '年度' },
    { ...input, pageParams: { id: 302 }, optionId: '301' }, { ...input, task: '只查询投票评选路径，不生成二维码' }]) {
    await assert.rejects(generate(bad), { code: 'MINIAPP_TARGET_UNVERIFIED' });
  }
  for (const bad of [{ ...input, voteName: '其他评选' }, { ...input, questionId: 72 }, { ...input, optionId: 302 },
    { pageId: 'P231', pageParams: { id: 302, qId: 8817 } }, { pageId: 'P231', voteName: '年度评选' }]) {
    assert.equal((await generate(bad)).generated, false);
  }
  fixture.total = 2;
  assert.match((await generate(input)).message, /不完整/);
  fixture.total = 1;
  votes[0].type = 0;
  assert.equal((await generate(input)).generated, false);
  votes[0].type = 2;
  votes[0].publishStatus = 0;
  assert.equal((await generate({ questionnaireId: '8816' })).generated, false);
  votes[0].publishStatus = 1;
  const question = questions[8816][0];
  question.questionnaireId = 8817;
  await assert.rejects(generate(input), /题目与所属/);
  question.questionnaireId = 8816;
  question.list[0].questionId = 72;
  await assert.rejects(generate(input), /选项与所属/);
  question.list[0].questionId = 71;
  question.list[0].shId = 202;
  await assert.rejects(generate(input), /不属于目标协会/);
  assert.equal(writes().length, 0);
});

test('C4 C5 C13 C16 C17: distinguish introduction, survey, collection and submission by name and never mix the two type systems', async t => {
  const { run, generate, calls } = miniappFixture(t, ({ path, params }) => {
    if (path === '/admin/homeIcon/list') return [];
    if (path === '/admin/questionnaire/questionnaireList') {
      const type = Number(params.type);
      assert.equal(params.publishStatus, '1');
      assert.equal(params.title, '满意度');
      assert.equal(params.limit, '100');
      return { count: 2, list: [0, 4].includes(type)
        ? [{ id: 90 + type, type, title: '满意度', publishStatus: 1, shId: 101 }, { id: 99, type: 7, title: '满意度', publishStatus: 1 }]
        : [{ id: 96, type: 6, title: '满意度', publishStatus: 1 }, { id: 100, type: 6, title: '满意度', publishStatus: 0 }] };
    }
    if (path === '/superAdmin/chamber/getWxCode') return 'https://pcweb.shanghuiyidisk.com/shy/101/qrCode/form.jpg';
    if (path.endsWith('/form.jpg')) return new Response(null, { status: 404 });
    throw new Error(path);
  });
  const byName = query => run({ query, itemName: '满意度' });
  for (const query of ['问卷填写', '问卷调查填写页', '填写问卷', '问卷调查']) {
    assert.equal((await byName(query)).path, 'package-question/pages/questionAll/questionAll?id=90&type=7');
  }
  assert.equal((await byName('问卷前言')).path, 'pages/question/questStart/questStart?id=90');
  assert.equal((await byName('信息搜集前言')).path, 'pages/question/questStart/questStart?id=94&type=9');
  for (const query of ['信息搜集填写页', '信息收集', '信息采集填写页']) {
    assert.equal((await byName(query)).path, 'package-question/pages/questionAll/questionAll?id=94&type=9');
  }
  assert.deepEqual((await byName('投稿填写')).pageParams, { id: '96', type: '13' });
  assert.deepEqual((await byName('信息收集提交记录')).pageParams, { id: '94', subjectType: '9' });
  await assert.rejects(generate({ query: '信息收集填写页', itemName: '满意度', pageParams: { type: 7 } }), /不一致/);
  assert.ok(calls.every(c => c.path.startsWith('/admin/')));
  const result = await generate({ query: '信息搜集填写页', itemName: '满意度', codeType: 'qrcode', task: '查询信息搜集填写页的小程序路径并生成二维码' });
  assert.equal(result.generated, true);
  assert.equal(calls.at(-2).params.path, 'package-question/pages/questionAll/questionAll?id=94&type=9');
  assert.equal(calls.at(-2).params.codeType, 'qrcode');
});

test('C4 C13 C16: resolve typed children from their owning race, course, vote, collection and education package', async t => {
  const { run, generate, calls } = miniappFixture(t, ({ path, params }) => {
    const parent = { id: 17, title: '年度培训', shId: 101, publishStatus: 1 };
    const child = { id: 26, title: '第一期', shId: 101, publishStatus: true };
    const list = row => ({ list: [row], total: 1 });
    switch (path) {
      case '/admin/homeIcon/list': return [];
      case '/admin/knowledgeRace/getKnowledgeRaceList':
      case '/admin/training/courseList':
      case '/admin/continueEducation/list': return list(parent);
      case '/admin/knowledgeRace/getRaceExamList': return list({ ...child, raceId: +params.raceId, examinationId: 800 });
      case '/admin/knowledgeRace/getKnowledgeRaceDetail': return { ...parent, rankRule: 3 };
      case '/admin/training/sections': return [{ ...child, courseId: +params.courseId }];
      case '/admin/onlineClassroom/list': return list({ ...child, sectionId: 4, courseId: +params.courseId });
      case '/admin/continueEducation/packageList': return [{ ...child, educationId: +params.educationId, feeId: 501 }];
      case '/admin/questionnaire/questionnaireList': return list({ ...parent, type: 6 });
      case '/admin/worksCommission/list': return list({ ...child, questionnaireId: +params.questionnaireId, auditStatus: 1 });
      case '/admin/vote/groupList': return list({ id: 17, groupName: '年度培训' });
      case '/admin/vote/list': return list({ ...child, groupId: +params.groupId, online: true });
      default: throw new Error(path);
    }
  });
  for (const [query, expected] of [
    ['竞赛轮次', { raceId: '17', id: '800' }], ['课程章节', { id: '17', sectionId: '26' }],
    ['培训课时', { id: '26', sectionId: '4', courseId: '17' }], ['继续教育报名', { eduId: '17', pkgId: '26', feeId: '501' }],
    ['投稿作品详情', { id: '26' }], ['表决详情', { id: '26' }],
  ]) {
    const result = await run({ query, itemName: '第一期', parentName: '年度培训' });
    assert.equal(result.ready, true, query + JSON.stringify(result.message));
    assert.deepEqual(result.pageParams, expected);
    assert.equal(result.business.parentId, '17');
  }
  assert.deepEqual((await run({ query: '竞赛排行榜', itemName: '年度培训' })).pageParams, { rankRule: '3', raceId: '17' });
  assert.equal((await generate({ query: '课程章节', itemName: '第一期', parentName: '年度' })).generated, false);
  assert.equal((await generate({ query: '课程章节', itemName: '第一期', pageParams: { id: 999 } })).generated, false);
  await assert.rejects(generate({ query: '继续教育报名', itemName: '第一期', pageParams: { feeId: 7 } }), /不一致/);
  assert.ok(calls.every(c => c.path.startsWith('/admin/')));
});

test('C4 C5 C13 C16: refuse mismatched, ambiguous and incomplete named targets, including across parent records', async t => {
  let invalid = false;
  const { run, generate, calls } = miniappFixture(t, ({ path, params }) => {
    if (path === '/admin/homeIcon/list') return [];
    if (path === '/admin/training/courseList') return { list: [{ id: 2, title: '甲课程' }, { id: 3, title: '乙课程' }], total: 2 };
    if (path === '/admin/training/sections') return [{ id: Number(params.courseId) + 1, title: '第一章', courseId: invalid ? 6 : params.courseId }];
    if (path === '/admin/exhibition/list') return { count: 2, list: [{ id: 1, title: '年展' }] };
    if (path === '/admin/infoApp/infoQuery/list') return { total: 1, list: [{ id: 13, title: '荣誉', shId: 202 }] };
    if (path === '/admin/user/manage/getCompanyList') return { total: 1, list: [{ companyId: 6, companyName: '乙单位' }] };
    throw new Error(path);
  });
  const request = { query: '课程章节', itemName: '第一章' };
  const duplicate = await generate(request);
  assert.equal(duplicate.generated, false);
  assert.deepEqual(duplicate.candidates.map(x => x.parentName), ['甲课程', '乙课程']);
  assert.equal((await run({ ...request, pageParams: duplicate.candidates[1].pageParams })).business.parentId, '3');
  invalid = true;
  await assert.rejects(generate(request), /所属培训课程/);
  await assert.rejects(generate({ query: '展会详情', itemName: '年展' }), /完整/);
  await assert.rejects(generate({ query: '信息查询', itemName: '荣誉' }), /目标协会/);
  assert.equal((await generate({ query: '单位主页', itemName: '甲单位' })).generated, false);
  assert.equal((await generate({ query: '签到记录', itemName: '年会' })).generated, false);
  assert.ok(calls.every(c => c.path.startsWith('/admin/')));
});

test('C4 C5 C13 C16: lists with writes are never used in read-only resolution or without host approval', async t => {
  const { runtime, run, calls } = miniappFixture(t, ({ path }) => {
    if (path === '/admin/homeIcon/list') return [];
    if (path === '/admin/periodical/getList') return { list: [{ id: 422, title: '夏季刊', publishStatus: 1 }], count: 1 };
    if (path === '/admin/supplyDemand/list') return { list: [{ id: 412, title: '采购', audit: 1, online: true, type: 0 }], total: 1 };
    if (path === '/admin/specialFile/list') return { list: [{ id: 88, fileName: '章程.pdf', publishStatus: true }], total: 1 };
    if (path === '/superAdmin/chamber/getWxCode') return 'https://pcweb.shanghuiyidisk.com/shy/101/qrCode/journal.jpg';
    if (path.endsWith('/journal.jpg')) return new Response(null, { status: 404 });
    throw new Error(path);
  });
  const code = (params, answer) => runtime.workflows.run({ name: 'workflow.miniapp.generate_qrcode', params: { shId: '101', ...params },
    requestApproval: async ({ reason }) => { assert.match(reason, /甲协会/); return answer; } });
  for (const [query, itemName, expected] of [['电子会刊详情', '夏季刊', { id: '422' }], ['供求详情', '采购', { id: '412', type: '0' }], ['专项文件查看', '章程.pdf', { id: '88' }]]) {
    const params = { query, itemName };
    const initial = calls.length;
    assert.equal((await run(params)).ready, false);
    assert.equal((await code(params, 'denied')).generated, false);
    assert.ok(calls.slice(initial).every(c => c.path === '/admin/homeIcon/list'));
    const result = await code(params, 'allowed-once');
    assert.equal(result.generated, true, query + JSON.stringify(result.message));
    assert.deepEqual(result.pageParams, expected);
    assert.ok(result.business.lookupWriteIds[0]);
  }
  assert.equal(calls.filter(c => c.path.startsWith('/superAdmin/')).length, 3);
});

test('C4 C5 C13 C16: resolve banquet tables and resource groups with ownership checks and generate codes', async t => {
  let badActivity = false;
  let badResource = false;
  let incomplete = false;
  let duplicate = false;
  let wrongShId = false;
  let hidden = false;
  const { run, generate, calls } = miniappFixture(t, ({ path, params }) => {
    if (path === '/admin/homeIcon/list') return [];
    if (path === '/admin/homeIcon/activityList') return [{ id: 17, title: '秋季年会', shId: 101 }];
    if (path === '/admin/banquet/resourceList') {
      assert.equal(params.shId, '101');
      assert.equal(params.activityId, '17');
      const base = { id: 5, shId: 101, activityId: 17, resourceName: '答谢晚宴', onShow: !hidden, resourceLink: 90 };
      return duplicate ? [base, { id: 6, shId: 101, activityId: 17, resourceName: '嘉宾分会场', onShow: true }] : [base];
    }
    if (path === '/admin/banquet/tableList') {
      if (incomplete) return { total: 2, list: [{ id: 901, shId: 101, activityId: 17, resourceId: 5, sortOrder: 1, tableName: 'VIP桌' }] };
      const resId = Number(params.resourceId);
      const id = resId === 5 ? 901 : 902;
      return { total: 1, list: [{
        id, shId: wrongShId ? 202 : 101, activityId: badActivity ? 99 : 17,
        resourceId: badResource ? 88 : resId, sortOrder: resId === 5 ? 2 : 1,
        tableName: resId === 5 ? 'VIP桌' : '',
      }] };
    }
    if (path === '/superAdmin/chamber/getWxCode') return 'https://pcweb.shanghuiyidisk.com/shy/101/qrCode/table.jpg';
    if (path.endsWith('/table.jpg')) return new Response(null, { status: 404 });
    throw new Error(path);
  });
  const missingParent = await run({ query: '同组列表', itemName: 'VIP桌' });
  assert.equal(missingParent.ready, false);
  const p088 = await run({ query: '同组列表', parentName: '秋季年会', itemName: 'VIP桌' });
  assert.equal(p088.ready, true, p088.message);
  assert.equal(p088.path, 'package-activity/pages/banquet/banquet?banquetId=901&banquetNo=2');
  const p100 = await run({ query: '活动资源分组', parentName: '秋季年会', itemName: 'VIP桌' });
  assert.equal(p100.ready, true, p100.message);
  assert.equal(p100.path, 'package-activity/pages/resourceGroup/resourceGroup?aId=17&id=5&tId=901');
  const p100Direct = await run({ pageId: 'P100', pageParams: { id: '5', aId: '17', tId: '901', resourceLink: '90' } });
  assert.equal(p100Direct.ready, true, p100Direct.message);
  assert.deepEqual(p100Direct.pageParams, { id: '5', aId: '17', tId: '901', resourceLink: '90' });
  await assert.rejects(generate({ query: '同组列表', parentName: '秋季年会', itemName: 'VIP桌', pageParams: { banquetNo: '9' } }), /不一致/);
  duplicate = true;
  const fallback = await run({ query: '活动资源分组', parentName: '秋季年会', itemName: '1号' });
  assert.equal(fallback.ready, true, fallback.message);
  assert.equal(fallback.business.resourceName, '嘉宾分会场');
  assert.deepEqual(fallback.pageParams, { id: '6', aId: '17', tId: '902' });
  duplicate = false;
  hidden = true;
  assert.equal((await generate({ query: '同组列表', parentName: '秋季年会', itemName: 'VIP桌' })).generated, false);
  hidden = false;
  badActivity = true;
  await assert.rejects(generate({ query: '同组列表', parentName: '秋季年会', itemName: 'VIP桌' }), /所属活动/);
  badActivity = false;
  badResource = true;
  await assert.rejects(generate({ query: '活动资源分组', parentName: '秋季年会', itemName: 'VIP桌' }), /所属活动资源/);
  badResource = false;
  wrongShId = true;
  await assert.rejects(generate({ query: '同组列表', parentName: '秋季年会', itemName: 'VIP桌' }), /目标协会/);
  wrongShId = false;
  incomplete = true;
  await assert.rejects(generate({ query: '同组列表', parentName: '秋季年会', itemName: 'VIP桌' }), /完整/);
  incomplete = false;
  const qr = await generate({ query: '活动资源分组', parentName: '秋季年会', itemName: 'VIP桌', codeType: 'qrcode' });
  assert.equal(qr.generated, true);
  assert.equal(calls.at(-2).params.path, 'package-activity/pages/resourceGroup/resourceGroup?aId=17&id=5&tId=901');
  assert.equal(calls.at(-2).params.codeType, 'qrcode');
});

test('C4 C13 C16: verify non-activity registrations and newly wired business lookup pages', async t => {
  let badSignInfo = false;
  const { run, generate, calls } = miniappFixture(t, ({ path, params }) => {
    const list = row => ({ list: [row], total: 1 });
    switch (path) {
      case '/admin/homeIcon/list': return [];
      case '/admin/homeIcon/activityList': return [{ id: 17, title: '年度大会', shId: 101 }];
      case '/admin/activity/17/detailV3': return { activity: { id: 17, shId: 101, activityType: 2, albumId: 88 }, signUpInfo: { id: 305, subjectId: 17, type: 1, shId: 101 } };
      case '/admin/training/courseList': return list({ id: 21, title: '年度培训', publishStatus: 1, shId: 101 });
      case '/admin/examination/list': return list({ id: 31, title: '年度考试', publishStatus: 1, type: 1, shId: 101 });
      case '/admin/examination/detail': return { id: 31, publishStatus: 1, openExercise: true, exerciseId: 707, shId: 101 };
      case '/admin/exhibition/list': return list({ id: 41, title: '行业展会', publishStatus: 1, shId: 101 });
      case '/admin/continueEducation/list': return list({ id: 51, title: '继续教育', shId: 101 });
      case '/admin/signUp/signInfo': return { id: 400 + Number(params.type), subjectId: badSignInfo ? 999 : Number(params.subjectId), type: Number(params.type), shId: 101 };
      case '/admin/process/form/list': return { count: 1, list: [{ id: 61, title: '用章申请', online: true, processTemplateId: 601, formId: 602, shId: 101 }] };
      case '/admin/user_apply_config/applyTypes': return [{ id: 71, memberType: 2, typeName: '单位会员', enable: true, formId: 701, docTemplate: 'https://example.com/t.docx', shId: 101 }];
      case '/admin/apply/template/list': return { count: 1, list: [{ id: 81, title: '常规退会', online: true, processType: 15, shId: 101 }] };
      case '/admin/adSpace/list': return [{ id: 91, title: '首页广告', online: true, shId: 101 }];
      case '/admin/adSpace/detail': return { id: 91, online: true, article: { id: 910 }, shId: 101 };
      case '/admin/product/list': return list({ id: 102, productName: '检测仪', audit: 1, online: true, shId: 101 });
      case '/admin/album/list': return list({ id: 88, title: '现场直播', online: true, type: 1, shId: 101 });
      case '/admin/point/pointList': return list({ id: 112, userId: 212, memberId: 312, username: '张三', memberName: '甲单位', shId: 101 });
      case '/admin/practitionerType/typeList':
        assert.equal(params.subjectType, '2');
        return [{ id: 122, typeName: '检测机构', shId: 101 }];
      default: throw new Error(path);
    }
  });
  assert.deepEqual((await run({ query: '培训本人报名', itemName: '年度培训' })).pageParams, { id: '21', type: '2', suId: '402' });
  assert.deepEqual((await run({ query: '考试多人报名', itemName: '年度考试' })).pageParams, { id: '31', type: '3', suId: '403' });
  assert.deepEqual((await run({ query: '我的展会报名', itemName: '行业展会' })).pageParams, { id: '41', type: '4' });
  for (const [group, id, type, suId] of [['活动', '17', '1', '305'], ['培训', '21', '2', '402'], ['考试', '31', '3', '403']]) {
    const unit = await run({ query: group + '单位报名', itemName: group === '活动' ? '年度大会' : '年度' + group });
    assert.equal(unit.ready, true);
    assert.equal(unit.page.id, 'P111');
    assert.deepEqual(unit.pageParams, { id, type, suId });
  }
  assert.equal((await run({ pageId: 'P111', itemName: '行业展会', pageParams: { type: '4' } })).ready, false);
  await assert.rejects(generate({ query: '培训单位报名', itemName: '年度培训', pageParams: { type: '3' } }), /不一致/);
  await assert.rejects(generate({ query: '考试单位报名', itemName: '年度考试', pageParams: { suId: '402' } }), /不一致/);
  assert.deepEqual((await run({ query: '我的继续教育报名', itemName: '继续教育' })).pageParams, { id: '51', type: '5' });
  assert.equal((await run({ pageId: 'P084', itemName: '继续教育', pageParams: { type: '5' } })).ready, false);
  await assert.rejects(generate({ query: '培训本人报名', itemName: '年度培训', pageParams: { suId: '999' } }), /不一致/);
  badSignInfo = true;
  await assert.rejects(generate({ query: '培训本人报名', itemName: '年度培训' }), /不匹配/);
  badSignInfo = false;
  assert.deepEqual((await run({ query: '活动报名信息查询', itemName: '年度大会' })).pageParams, { subjectId: '17', subjectType: '2' });
  assert.deepEqual((await run({ query: '活动照片直播', itemName: '年度大会' })).pageParams, { activityId: '17', albumId: '88' });
  assert.deepEqual((await run({ query: '活动评论', itemName: '年度大会' })).pageParams, { id: '17', type: '1' });
  assert.deepEqual((await run({ query: '考试刷题', itemName: '年度考试' })).pageParams, { examinationId: '31', exerciseId: '707' });
  assert.deepEqual((await run({ query: '错题集', itemName: '年度考试' })).pageParams, { examinationId: '31', mode: 'wrong' });
  assert.deepEqual((await run({ query: '提交申请', itemName: '用章申请' })).pageParams, { id: '61', processTemplateId: '601', formId: '602' });
  assert.deepEqual((await run({ query: '入会申请填写', itemName: '单位会员' })).pageParams, { memberType: '2', formId: '701', hasDocTemplate: '1', customApplyName: '单位会员' });
  assert.deepEqual((await run({ query: '退会申请', itemName: '常规退会' })).pageParams, { applyTemplateId: '81' });
  assert.deepEqual((await run({ query: '广告位详情', itemName: '首页广告' })).pageParams, { id: '91' });
  assert.deepEqual((await run({ query: '编辑产品', itemName: '检测仪' })).pageParams, { id: '102' });
  assert.deepEqual((await run({ query: '会员积分明细', itemName: '甲单位', pageParams: { searchYear: '2026' } })).pageParams, { userId: '212', memberId: '312', type: '2', searchYear: '2026' });
  assert.deepEqual((await run({ pageId: 'P194', itemName: '检测机构' })).pageParams, { practitionerType: '122' });
  assert.deepEqual((await run({ pageId: 'P196', itemName: '检测机构' })).pageParams, { typeId: '122' });
  assert.ok(calls.every(c => c.path.startsWith('/admin/')));
});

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
    headers: { 'content-type': 'application/json' },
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
  const server = createMcpServer({ runtime });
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
  assert.match(gated.sig, /classificationId/);
  assert.match(gated.sig, /params: array/);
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
  assert.equal(launch.effect, 'write');
  assert.equal(launch.evidence.effectProof.kind, 'database');
  assert.ok(requests.filter(item => item.backendRequest).every(item => item.backendRequest.method === item.method));

  const full = catalog.getFullIndex();
  assert.equal(full.count, entries.length);
  assert.equal(full.indexHash, createHash('sha256').update(full.body).digest('hex'));
  assert.deepEqual(full.body.split('\n'), entries.map(e => [strip(e.id), strip(e.summary),
    ...(e.keywords?.length ? [e.keywords.map(strip).join('、')] : [])].join('\t')));
});

test('C1, C5, C6: only the registered Agent step sends one complete index, including after compaction and retry', async () => {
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

  const finish = listeners.get('agent/request-finish');
  const event = { agent: left.agent, turn: 1, step: 2, signal: left.signal };
  const error = { ...event, reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } } };
  const cutoff = { ...event, reason: { kind: 'max-tokens', maxTokens: 1024 } };
  const checkRestored = () => {
    assertIndex(left);
    assert.equal(left.history.filter(m => m.content[0].text === original.content[0].text).length, 1);
  };
  let decisions = 0;
  assert.equal(await finish({ ...event, reason: { kind: 'completed' } }, async () => { decisions++; }), undefined);
  assert.equal(decisions, 1);
  assert.equal(sends, 7);
  const immediate = await finish(error, async () => {
    left.history.length = 0;
    return { kind: 'retry' };
  });
  assert.equal(immediate.kind, 'retry');
  checkRestored();
  await finish(error, async () => ({ kind: 'retry' }));
  checkRestored();

  let compacted = 0;
  const deferred = await finish(cutoff, async () => ({
    kind: 'retry',
    async beforeResend() {
      compacted++;
      left.history.length = 0;
    },
  }));
  assert.equal(compacted, 0);
  assert.equal(deferred.kind, 'retry');
  await deferred.beforeResend();
  assert.equal(compacted, 1);
  checkRestored();
  measured = 190_000;
  const resized = left.request();
  resized.maxTokens = 16_000;
  await Array.fromAsync(verify(resized, send));
  assert.equal(sends, 8);
  const cancelled = new AbortController();
  const aborted = await finish({ ...cutoff, signal: cancelled.signal }, async () => ({
    kind: 'retry', async beforeResend() { left.history.length = 0; cancelled.abort(); },
  }));
  await assert.rejects(aborted.beforeResend(), { name: 'AbortError' });
  assert.equal(left.history.length, 0);
  const stale = await finish(cutoff, async () => ({ kind: 'retry', async beforeResend() { left.end(2); } }));
  await stale.beforeResend();
  assert.equal(left.history.length, 0);
  assert.equal(sends, 8);
});

test('C1, C5: all Harness inputs fit the PTC schema subset and enforce bounds before dispatch', async () => {
  const calls = [];
  const tools = createXhyTools({
    catalog: createCatalogIndex(),
    http: {
      executeRead: async args => { calls.push(args.maxItems); return {}; },
      executeWrite: async args => { calls.push(args.params); return {}; },
    },
    credStore: { listAdmin: args => { calls.push(args.limit); return {}; } },
  });
  const [find, read, write, auth] = tools;
  const checkSchema = schema => {
    for (const key of Object.keys(schema)) {
      assert.ok(['type', 'oneOf', 'description', 'properties', 'additionalProperties', 'required', 'enum', 'items'].includes(key), key);
    }
    for (const member of Object.values(schema.properties ?? {})) checkSchema(member);
    if (schema.items) checkSchema(schema.items);
    for (const variant of schema.oneOf ?? []) checkSchema(variant);
  };
  assert.equal(tools.length, 5);
  for (const tool of tools) {
    assert.equal(tool.parameters.type, 'object');
    assert.ok(Object.keys(tool.parameters.properties).length);
    checkSchema(tool.parameters);
  }
  assert.deepEqual(write.parameters.properties.params.oneOf.map(v => v.type), ['object', 'array']);
  for (const limit of [0, 16, 1.5, '1']) await assert.rejects(find.execute({ limit }), /limit/);
  await assert.rejects(find.execute({ mode: 'miniapp', offset: -1 }), /offset/);
  assert.match(await find.execute({ ops: [' '] }), /^用法/);
  for (const maxItems of [-1, 201, 0.5]) await assert.rejects(read.execute({ maxItems }), /maxItems/);
  for (const limit of [0, 51]) await assert.rejects(auth.execute({ action: 'status', kind: 'admin', limit }), /limit/);
  for (const params of [null, 'bad', [1], [{}, null], [[]]]) await assert.rejects(write.execute({ params }), /params/);
  assert.deepEqual(calls, []);
  await read.execute({ maxItems: 0 });
  await read.execute({ maxItems: 200 });
  await auth.execute({ action: 'status', kind: 'admin', limit: 50 });
  await write.execute({ params: { id: 1 } });
  await write.execute({ params: [{ id: 1 }, { id: 2 }] });
  assert.deepEqual(calls, [0, 200, 50, { id: 1 }, [{ id: 1 }, { id: 2 }]]);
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
    assert.deepEqual(client.inject, ['slots', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace', 'connection']);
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
    assert.deepEqual(slots, ['sidebar.right.pane.tab', 'settings.general.item', 'shell.overlay', 'shell.overlay', 'conversation.input.dock']);
    assert.deepEqual(bodies.map(({ slot }) => slot), [
      { name: 'sidebar.right.pane.tab', key: types[0].id },
      { name: 'settings.general.item', id: 'xhy-workbench-keep-open', order: 36 },
      { name: 'shell.overlay', id: 'xhy-workbench-auto-open' },
      { name: 'shell.overlay', id: 'xhy-auth-dialogs' },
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

test('C1 C6 C26: each Harness Web page marks only its own prompt requests and restores fetch on unload', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'dsh-plugin/client.js'), 'utf8');
  const original = async (_url, init) => init;
  function mount(origin) {
    const cleanups = [];
    const socket = new EventTarget();
    socket.close = () => socket.dispatchEvent(new Event('close'));
    const effect = register => {
      const dispose = register();
      if (typeof dispose === 'function') cleanups.push(dispose);
    };
    let client;
    const react = { createElement: (component, props) => component(props), useEffect: effect, useState: () => [null, () => {}] };
    const page = {
      location: new URL(origin), fetch: original,
      __ModuleLoader__: { load(def) { client = def.factory(() => react); } },
    };
    const document = { baseURI: origin, createElement: () => ({ remove() {} }), head: { appendChild() {} } };
    new Function('window', 'document', source)(page, document);
    client.apply({
      effect, sidebarRightTabs: { register() {} },
      connection: { openWebSocket(route) { assert.equal(route, '/api/xhy-admin/auth/dialogs'); return socket; } },
      slots: {
        inject: (_name, register) => register(),
        register(slot, Body) { if (slot.id === 'xhy-auth-dialogs' && page.location.protocol === 'https:') Body(); },
      },
    });
    return { page, document, connect: windowId => socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ windowId }) })),
      dispose: () => cleanups.reverse().forEach(dispose => dispose()) };
  }
  const a = mount('https://harness.test/');
  const b = mount('https://harness.test/');
  const desktop = mount('dsh-app://app/');
  const request = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };
  a.connect('tab-a');
  b.connect('tab-b');
  for (const route of ['api/session/prompt', '/api/session/updateQueue', 'api/subagents/prompt']) {
    const first = await a.page.fetch(route, request);
    assert.equal(first.headers.get('X-XHY-Window'), 'tab-a');
    assert.equal(first.headers.get('content-type'), 'application/json');
    assert.equal(first.body, request.body);
    assert.equal((await b.page.fetch(route, request)).headers.get('X-XHY-Window'), 'tab-b');
  }
  assert.equal(request.headers['X-XHY-Window'], undefined);
  assert.equal(await a.page.fetch('api/session/create', request), request);
  assert.equal(await a.page.fetch('https://other.test/api/session/prompt', request), request);
  a.document.baseURI = 'https://other.test/';
  assert.equal(await a.page.fetch('api/session/prompt', request), request);
  assert.equal(desktop.page.fetch, original);
  for (const tab of [a, b, desktop]) {
    tab.dispose();
    assert.equal(tab.page.fetch, original);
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

test('C4, C5, C15: workbench titles use the saved name and local YYMMDD-HHmmss, preserving the timestamp within Harness limits', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2007, 0, 2, 0, 1) });
  const { dir, stateDir } = makeTempEnv();
  const card = { sourceSessionId: 'source', shId: '101', adminId: '11', branchId: '0', chamberName: '其他协会' };
  const session = { chamberName: '甲协会' };
  const sessions = createWorkbenchSessions({ stateDir, credStore: { resolveAdminSession: () => ({ session }) } });
  const renamed = [];
  let created = 0;
  const host = {
    sessions: new Map([['source', { header: { cwd: dir } }]]),
    workspaceRegistry: { list: () => [] },
    sessionController: {
      async create() { return { sessionId: `session-445ff7c8-8899-4199-9840-ae9284b6efc${++created}` }; },
      async rename(request) { renamed.push(request); },
    },
  };
  const first = await sessions.open(card, host);
  t.mock.timers.tick(1000);
  const second = await sessions.open(card, host);
  assert.notEqual(first.sessionId, second.sessionId);
  assert.deepEqual(renamed, [
    { sessionId: first.sessionId, title: '甲协会070102-000100' },
    { sessionId: second.sessionId, title: '甲协会070102-000101' },
  ]);

  t.mock.timers.setTime(new Date(2026, 11, 21, 23, 59, 59).valueOf());
  session.chamberName = '示例协会'.repeat(8);
  await sessions.open(card, host);
  assert.equal(renamed.at(-1).title, session.chamberName.slice(0, 21) + '…261221-235959');
  assert.equal(sessions.get(first.sessionId).chamberName, '甲协会');
  t.mock.timers.tick(1000);
  session.chamberName = '';
  await sessions.open(card, host);
  assert.equal(renamed.at(-1).title, '协会 101 261222-000000');

  host.sessionController.rename = async () => { throw new Error('title service unavailable'); };
  const opened = await sessions.open(card, host);
  assert.equal(sessions.get(opened.sessionId).shId, card.shId);
  assert.equal(created, 5);
});

test('C1, C4: Harness 0.3 paths and 0.4 environments preserve workspace ownership and isolate blank drafts', async () => {
  const { dir, stateDir } = makeTempEnv();
  const sessions = createWorkbenchSessions({
    stateDir, credStore: { resolveAdminSession: () => ({ session: { chamberName: '测试协会' } }) },
  });
  const sourceSessionId = 'source';
  const card = { sourceSessionId, shId: '101', branchId: '0', adminId: '11' };
  const other = path.join(dir, '另一个目录');
  const primary = { id: 'main', defaultEnvironmentId: 'env-main', sessionIds: [] };
  const secondary = { id: 'other', defaultEnvironmentId: 'env-other', sessionIds: [] };
  const workspaces = [secondary, primary];
  const directories = new Map([['env-main', dir], ['env-other', other]]);
  const requests = [];
  const items = [];
  const host = {
    sessions: new Map([[sourceSessionId, { header: { cwd: dir } }]]),
    workspaceRegistry: {
      environments: { mainDirectory: id => directories.get(id) },
      list: () => workspaces, get: id => workspaces.find(ws => ws.id === id), archivedSessionIds: [],
    },
    sessionController: {
      async create(request) {
        requests.push(request);
        return { sessionId: request.sessionId ?? `session-245ff7c8-8899-4199-9840-ae9284b6efc${requests.length}` };
      },
      async rename() {},
      async list() { return { items }; },
    },
  };
  const { sessionId } = await sessions.open(card, host);
  assert.deepEqual(requests.at(-1), { workspaceId: 'main' });
  assert.equal(sessions.get(sessionId).shId, card.shId);
  directories.set('env-other', dir);
  primary.sessionIds.push(sourceSessionId);
  await sessions.open(card, host);
  assert.deepEqual(requests.at(-1), { workspaceId: 'main' });
  primary.sessionIds.pop();
  await sessions.open(card, host);
  assert.deepEqual(requests.at(-1), { cwd: dir });
  directories.set('env-main', other);
  directories.set('env-other', other);
  await sessions.open(card, host);
  assert.deepEqual(requests.at(-1), { cwd: dir });
  primary.sessionIds.push(sourceSessionId);
  await sessions.open(card, host);
  assert.deepEqual(requests.at(-1), { workspaceId: 'main' });

  const oldDraft = 'session-245ff7c8-8899-4199-9840-ae9284b6efca';
  const newDraft = 'session-245ff7c8-8899-4199-9840-ae9284b6efcb';
  primary.sessionIds.push(sessionId, oldDraft, newDraft);
  items.push({ sessionId, cwd: other, blank: true }, { sessionId: oldDraft, cwd: dir, blank: true },
    { sessionId: newDraft, cwd: other, blank: true });
  const restore = sessions.protectOrdinaryDrafts(host);
  try {
    const result = await host.sessionController.create({ workspaceId: primary.id, sessionId });
    assert.equal(result.sessionId, newDraft);
    assert.equal(sessions.get(result.sessionId), undefined);
  } finally {
    restore();
  }
  workspaces.splice(0, workspaces.length, { id: 'legacy', path: dir, sessionIds: [] });
  delete host.workspaceRegistry.environments;
  await sessions.open(card, host);
  assert.deepEqual(requests.at(-1), { workspaceId: 'legacy' });
});

test('C1, C4, C6, C15, C20: an effective card starts an isolated session in its workspace with only its exact identity as the default', async () => {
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
  runtime.credStore.saveAdminSession({ ...credentials, shId, branchId: '7', adminId: '12', chamberName: '甲会', fullChamberName: '测试甲协会' });
  runtime.credStore.saveAdminSession({ ...credentials, shId: '202', branchId: '0', adminId: '20', chamberName: '测试乙协会' });
  const expired = runtime.credStore.saveAdminSession({ ...credentials, shId: '303', branchId: '0', adminId: '30', chamberName: '过期测试协会' });
  runtime.credStore.expireAdminSession(expired);

  const cwd = path.join(dir, '当前工作目录');
  const sourceSessionId = 'session-source';
  const sessionIdFromHarness = 'session-445ff7c8-8899-4199-9840-ae9284b6efc2';
  const legacySessionId = 'session-xhy-97f7eb77-c232-457c-a655-1f87615cad08';
  const ordinaryDraftId = 'session-a70f15ee-1a9a-4ac3-8236-d86928407ef5';
  const created = [];
  const renamed = [];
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
      async rename(request) { renamed.push(request); },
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
  assert.equal(renamed[0].sessionId, sessionId);
  assert.match(renamed[0].title, /^测试甲协会\d{6}-\d{6}$/);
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
  assert.equal(renamed.length, 1);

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

test('C2, C4, C20: cards and identity lookup use full names from shared sessions or the matching directory entry', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  const runtime = createRuntime({ ...temp, protectFn: temp.fakeProtect });
  const store = runtime.credStore;
  const records = path.join(temp.credRoot, 'chamber-sessions', 'sessions');
  fs.mkdirSync(records, { recursive: true });
  const seed = (shId, fields) => {
    const raw = { schema: 1, shId, branchId: '0', adminId: '3', token: 'fixture', chamberName: '旧简称', ...fields };
    const file = path.join(records, shId + '_0_3.dpapi');
    fs.writeFileSync(file, temp.fakeProtect('protect', Buffer.from(JSON.stringify(raw)).toString('base64')));
    return file;
  };
  const file = seed('101', { fullChamberName: '东港物流行业协会', browserStorage: { shortName: '旧简称', logo: 'logo.png' } });
  seed('102', { expired: true, browserStorage: { name: '西港物流行业协会', shortName: '旧简称' } });
  seed('103', { fullChamberName: '', browserStorage: { shortName: '旧简称' } });
  const handler = createApiHandler(runtime);
  const search = async q => (await workbenchRequest(handler, '/admin-sessions?' + new URLSearchParams({ q }))).data.items;
  assert.equal((await search('')).find(item => item.shId === '103').chamberName, '');
  store.saveSuperSession({ token: 'fixture-super' });
  store.saveChamberDirectory({ schema: 1, entries: [
    { shId: '104', chamberName: '南港物流行业协会' }, { shId: '103', chamberName: '北港物流行业协会' },
  ] }, store.loadSuperSession());
  assert.deepEqual(await search('旧简称'), []);
  assert.equal((await search('东港 行业'))[0].chamberName, '东港物流行业协会');
  assert.equal((await search('西港'))[0].expired, true);
  assert.equal((await search('南港'))[0].unlogged, true);
  assert.equal((await search('北港'))[0].shId, '103');
  assert.equal(store.resolveAdminSession({ chamber: '北港物流行业协会', shId: '103' }).session.adminId, '3');
  const { session } = store.resolveAdminSession({ chamber: '东港物流行业协会', shId: '101' });
  assert.equal(store.updateAdminVersion(session, 'v2'), true);
  const saved = Buffer.from(temp.fakeProtect('unprotect', fs.readFileSync(file, 'utf8')), 'base64').toString();
  assert.doesNotMatch(saved, /shortName|旧简称/);
  assert.equal(JSON.parse(saved).chamberName, '东港物流行业协会');
  assert.equal(JSON.parse(saved).browserStorage.logo, 'logo.png');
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

// C2, C4, C6: run the login callbacks against a temporary MMS page with the current Vue storage format.
function mmsLoginFixture(t, onVerify) {
  const { dir, credRoot, stateDir, fakeProtect } = makeTempEnv();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const current = { shId: 806, userId: '999999999999999999', memberId: '', offerId: '', companyId: '', level: 3 };
  const events = [];
  let url;
  const vm = {
    xhId: '806', mmsLoginConfig: 2, mobileCountDown: 0,
    clickGetVerifyCode() { events.push('send'); },
    clickLoginByVerifyCode() {
      assert.equal(this.mobileCode, '123456');
      events.push('login');
      this.$store = { getters: { 'identity/currentIdentity': current } };
      url = 'https://mms.xiehuiyi.com/#/dashboard/home';
    },
  };
  const app = { __vue__: vm };
  const world = {
    document: { querySelectorAll: () => [app], querySelector: () => app, scripts: [{ src: '/mms-vue/5.11.0/js/app.js' }] },
    window: { Vue: { ls: { get: key => key === 'authorization' ? 'fixture-applicant' : null } } },
    navigator: { userAgent: 'fixture-browser' },
  };
  const run = (fn, arg) => runInNewContext(`(${fn})(arg)`, { ...world, arg });
  const page = {
    goto(value) { url = value; }, url: () => url, isClosed: () => false,
    evaluate(fn, arg, options, isolated) {
      assert.equal(isolated, false);
      return run(fn, arg);
    },
    async waitForFunction(fn, arg) {
      if (run(fn, arg)) return;
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(events, ['send']);
      events.push('sms-confirmed');
      vm.mobileCountDown = 60;
      assert.ok(run(fn, arg));
    },
  };
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    launchBrowser: async () => ({
      newContext: async () => ({ newPage: async () => page }),
      isConnected: () => true, close() { events.push('close'); },
    }),
    fetcher: async (address, init) => {
      const request = new URL(address);
      events.push(request.pathname);
      if (request.pathname === '/superAdmin/smsCode') return Response.json({ errno: 0, data: '123456' });
      assert.equal(request.pathname, '/mms/my/userInfo');
      assert.equal(init.headers.Authorization, 'Bearer fixture-applicant');
      assert.ok(!Object.hasOwn(init.headers, 'Z-TOKEN'));
      const memberUser = { shId: current.shId, id: current.userId };
      onVerify?.(current, memberUser);
      return Response.json({ errno: 0, data: { memberUser } });
    },
  });
  runtime.credStore.saveSuperSession({ token: 'fixture-super' });
  const login = () => runtime.authService.loginMms({ shId: '806', mobile: '13900000000', loginTimeoutMs: 4000 });
  return { runtime, events, login };
}

test('C2 C6: MMS login persists a single authorization after closing the temporary page, including empty role IDs', async t => {
  const { runtime, events, login } = mmsLoginFixture(t);
  const result = await login();
  assert.equal(result.status, 'logged_in');
  assert.deepEqual(events, ['send', 'sms-confirmed', '/superAdmin/smsCode', 'login', '/mms/my/userInfo', 'close']);
  const auth = createXhyTools(runtime).find(tool => tool.name === 'xhy_auth');
  const status = await auth.execute({ action: 'status', kind: 'mms', shId: '806' });
  assert.deepEqual(status.mms.items, [result.identity]);
  assert.doesNotMatch(JSON.stringify({ result, status }), /fixture-applicant|fixture-super|123456|13900000000/);
  const { session } = runtime.credStore.resolveMmsSession({ shId: '806', userId: '999999999999999999', memberId: '0', offerId: '0', companyId: '0', level: '3' });
  assert.equal(session.token, 'fixture-applicant');
  assert.equal(runtime.credStore.expireMmsSession(session), true);
  assert.throws(() => runtime.credStore.resolveMmsSession({ shId: '806' }), { code: 'MMS_EXPIRED' });
});

test('C4: MMS login does not save a different applicant or a role switched during verification', async t => {
  await Promise.all([
    [(page, user) => { user.id = '1002'; }, /在线核验/],
    [page => { page.memberId = '42'; }, /核验期间变化/],
  ].map(async ([change, reason]) => {
    const { runtime, login } = mmsLoginFixture(t, change);
    await assert.rejects(login, reason);
    assert.equal(runtime.credStore.listMms({ includeExpired: true }).total, 0);
  }));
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

test('C2, C6, C21: opening and refreshing reuse saved super credentials without prompting or looping after sync', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  let prompts = 0;
  const calls = [];
  let reply;
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    promptSuper() { prompts++; throw new Error('unexpected credential prompt'); },
    fetcher: async (url, init) => {
      const request = new URL(url);
      const page = Number(request.searchParams.get('page'));
      calls.push(page);
      assert.equal(request.pathname, '/superAdmin/chamber/list');
      assert.equal(init.headers.Authorization, 'Bearer fixture-existing-super');
      return reply(page);
    },
  });
  const handler = createApiHandler(runtime);
  const refresh = async () => (await workbenchRequest(handler, '/overview', {})).data;
  const read = async () => (await workbenchRequest(handler, '/overview')).data;
  const finish = async () => {
    for (let i = 0; i < 20 && runtime.chamberDirectory.status().state === 'syncing'; i++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    return read();
  };
  runtime.credStore.saveAdminSession({ shId: '1', adminId: '7', chamberName: '本地协会', token: 'fixture-admin' });
  assert.equal((await refresh()).directory.state, 'idle');
  assert.deepEqual(calls, []);
  runtime.credStore.saveSuperSession({ token: 'fixture-existing-super' });
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  reply = async page => {
    await pending;
    return Response.json({ errno: 0, data: { total: 2, list: [{ id: page, name: page === 1 ? '本地协会' : '新协会' }] } });
  };
  const first = await refresh();
  assert.equal(first.directory.state, 'syncing');
  assert.equal(first.admin.items[0].chamberName, '本地协会');
  assert.equal((await refresh()).directory.state, 'syncing');
  assert.deepEqual(calls, [1]);
  release();
  const synced = await finish();
  assert.equal(synced.directory.state, 'ready');
  assert.equal(synced.directory.count, 2);
  assert.deepEqual(synced.admin.items[1], { shId: '2', chamberName: '新协会', unlogged: true });
  assert.equal((await read()).directory.state, 'ready');
  assert.deepEqual(calls, [1, 2]);
  reply = () => Response.json({ errno: 0, data: { total: 1, list: [{ id: 3, name: '新增协会' }] } });
  await refresh();
  assert.equal((await finish()).admin.items[1].chamberName, '新增协会');
  reply = () => Response.json({ errno: 556 });
  await refresh();
  const expired = await finish();
  assert.equal(expired.super.expired, true);
  assert.equal(expired.directory.state, 'failed');
  assert.equal((await refresh()).admin.items[1].chamberName, '新增协会');
  assert.deepEqual(calls, [1, 2, 1, 1]);
  assert.equal(prompts, 0);
  assert.doesNotMatch(JSON.stringify([first, synced, expired]), /fixture-existing-super|fixture-admin/);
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

test('C2 C4 C5 C6 C21 C26 C29: expiry restarts directory and reads once, never replays a write', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  const calls = [];
  let expired = false;
  let renewals = 0;
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    promptSuper: async () => assert.fail('unexpected manual login'),
    fetcher: async (url, { headers }) => {
      const { pathname, searchParams } = new URL(url);
      const page = Number(searchParams.get('page'));
      calls.push({ pathname, page });
      if (expired) return new Response('', { status: 401 });
      assert.equal(headers.Authorization, 'Bearer fixture-' + renewals);
      if (pathname === '/superAdmin/chamber/list') {
        if (renewals === 0 && page === 2) return Response.json({ errno: 556 });
        return Response.json({ errno: 0, data: { total: 2, list: [{ id: page, name: '协会' + renewals + '-' + page }] } });
      }
      return Response.json({ errno: 0, data: { fields: [] } });
    },
  });
  const { credStore, http, chamberDirectory, authService } = runtime;
  const remember = { username: 'fixture-account', mobile: '13900000001', password: 'fixture-private' };
  credStore.saveSuperSession({ token: 'fixture-0' }, { remember });
  const id = credStore.superLoginStatus().id;
  const handler = createApiHandler(runtime);
  const overview = await workbenchRequest(handler, '/overview');
  assert.doesNotMatch(JSON.stringify(overview), /fixture-|13900000001/);
  assert.equal(overview.data.superLogin.mobileHint, '139****0001');
  authService.renewSuperSession = async dialog => {
    assert.equal(credStore.superStatus().expired, true);
    if (renewals === 0) assert.equal(dialog.windowId, 'original');
    expired = false;
    credStore.saveSuperSession({ token: 'fixture-' + ++renewals }, { renewId: id });
    return credStore.loadSuperSession();
  };
  assert.equal(await chamberDirectory.sync({ windowId: 'original' }), true);
  assert.deepEqual(calls.map(row => row.page), [1, 2, 1, 2]);
  assert.deepEqual(credStore.loadChamberDirectory().entries.map(row => row.chamberName), ['协会1-1', '协会1-2']);
  const read = createXhyTools({ ...runtime, dialogWindowFor: () => 'original' }).find(tool => tool.name === 'xhy_read');
  const input = { op: 'super.field.formConfig', shId: '101' };
  expired = true;
  calls.length = 0;
  await read.execute(input, { agent: {} });
  assert.equal(renewals, 2);
  assert.equal(calls.length, 2);
  credStore.expireSuperSession(credStore.loadSuperSession());
  await read.execute(input, { agent: {} });
  assert.equal(renewals, 3);
  assert.equal(calls.length, 3);
  expired = true;
  const ctx = http.resolveExecutionContext({ service: 'super', shId: '101' });
  await assert.rejects(http.dispatchRaw({ ...ctx, method: 'GET', encoding: 'query', effect: 'write',
    routePath: '/superAdmin/chamber/getWxCode', params: { shId: '101' } }), { code: 'SUPER_RENEWED' });
  assert.equal(renewals, 4);
  assert.equal(calls.length, 4);
  assert.equal(credStore.superStatus().expired, false);
  const change = action => workbenchRequest(handler, '/auth/super-settings', { id, action });
  assert.equal((await change('reject')).status, 400);
  assert.equal((await change('disable')).data.account.enabled, false);
  assert.equal((await change('enable')).data.account.enabled, true);
  assert.equal((await change('forget')).data.account, null);
  assert.equal(credStore.loadSuperSession().token, 'fixture-4');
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
  await runtime.authService.updateSuperSession();
  const oldSync = runtime.chamberDirectory.sync();
  nextToken = 'fixture-second-super';
  await runtime.authService.updateSuperSession();
  assert.equal(await runtime.chamberDirectory.sync(), true);
  releaseOld();
  assert.equal(await oldSync, false);
  assert.deepEqual((await workbenchRequest(createApiHandler(runtime), '/admin-sessions')).data.items, [
    { shId: '200', chamberName: '当前名单协会', unlogged: true },
  ]);
});

test('C1 C6 C23: Chrome is the only browser and missing installations have an actionable, private error', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  const attempts = [];
  const missing = async options => {
    attempts.push(options);
    throw new Error("browserType.launch: Chromium distribution 'chrome' is not found at private-path");
  };
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect, launchBrowser: missing,
    fetcher: async () => Response.json({ errno: 0, data: {} }),
  });
  const target = { shId: '812', adminId: '7', branchId: '0', chamber: '窗口协会' };
  runtime.credStore.saveAdminSession({
    ...target, chamberName: target.chamber, token: 'fixture-admin', currentIdentity: { branchId: '0' },
  });
  runtime.credStore.saveSuperSession({ token: 'fixture-super' });
  const card = await workbenchRequest(createApiHandler(runtime), '/auth/open-admin', target);
  assert.equal(card.status, 400);
  assert.equal(card.data.code, 'CHROME_NOT_FOUND');
  assert.match(card.data.error, /未找到 Google Chrome.*安装.*重试/);
  assert.doesNotMatch(card.data.error, /private-path/);
  const login = { ...target, mobile: '19900001001' };
  await assert.rejects(runtime.authService.loginAdmin(login), { code: 'CHROME_NOT_FOUND' });
  await assert.rejects(runtime.authService.loginMms(login), { code: 'CHROME_NOT_FOUND' });
  await assert.rejects(launchChrome({ headless: true }, missing), { code: 'CHROME_NOT_FOUND' });
  assert.deepEqual(attempts, [false, false, false, true].map(headless => ({ channel: 'chrome', headless })));
  assert.equal(runtime.credStore.resolveAdminSession(target).session.adminId, '7');
  await assert.rejects(launchChrome({ headless: false }, async () => { throw new Error('private-path'); }),
    err => err.code === 'CHROME_LAUNCH_FAILED' && !err.message.includes('private-path'));
});

test('C2 C4 C6 C19 C20 C23: saved windows reopen without SMS and never focus another branch or a changed login', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  const windows = [];
  let verifies = 0;
  let serverExpired = false;
  let upgraded = false;
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    promptMobile() { throw new Error('fixture login requested'); },
    async fetcher(url, init) {
      if (url.endsWith('/console/')) return new Response('<script src="/console-vue/new/app.js"></script>');
      assert.match(url, /chamber_admin\/getAdminByUserId/);
      verifies++;
      if (upgraded && init.headers['X-CONSOLE-VERSION'] !== 'new') return Response.json({ errno: 496 });
      return Response.json({ errno: serverExpired ? 556 : 0, data: {} });
    },
    async launchBrowser(options) {
      assert.deepEqual(options, { channel: 'chrome', headless: false });
      const browser = new EventEmitter();
      const page = new EventEmitter();
      const context = new EventEmitter();
      const win = { page, closed: false, focused: 0, minimized: true };
      windows.push(win);
      browser.isConnected = () => !win.closed;
      browser.close = async () => { win.closed = true; browser.emit('disconnected'); };
      const markers = new Map();
      const sessionStorage = {
        getItem: key => markers.get(key) ?? null,
        setItem: (key, value) => markers.set(key, value),
        removeItem: key => markers.delete(key),
      };
      win.storage = {};
      const localStorage = {
        getItem: key => win.storage[key] ?? null,
        setItem: (key, value) => { win.storage[key] = value; },
      };
      browser.newContext = async options => {
        assert.deepEqual(options, { viewport: null });
        return context;
      };
      context.newPage = async () => {
        assert.ok(!win.created);
        win.created = true;
        return page;
      };
      context.addCookies = async cookies => { win.cookies = cookies.map(c => c.name); };
      context.pages = () => page.isClosed() ? [] : [page];
      context.newCDPSession = async () => ({
        async send(method, params) {
          if (method === 'Page.enable') return {};
          if (method === 'Page.addScriptToEvaluateOnNewDocument') {
            win.init = params.source;
            return { identifier: 'restore' };
          }
          if (method === 'Page.removeScriptToEvaluateOnNewDocument') {
            assert.equal(params.identifier, 'restore');
            delete win.init;
            return {};
          }
          if (method === 'Browser.getWindowForTarget') return { windowId: 7, bounds: { windowState: 'minimized' } };
          assert.equal(method, 'Browser.setWindowBounds');
          assert.deepEqual(params, { windowId: 7, bounds: { windowState: 'normal' } });
          win.minimized = false;
        },
        async detach() {},
      });
      page.goto = async url => {
        win.url = url;
        assert.deepEqual(win.cookies, ['console']);
        const inject = (href, frame = false) => {
          const window = {};
          window.top = frame ? {} : window;
          runInNewContext(win.init, { window, location: new URL(href), sessionStorage, localStorage });
        };
        inject('https://unrelated.invalid/console/');
        inject('https://www.shanghuiyi.com/super/');
        inject(url, true);
        assert.deepEqual(win.storage, {});
        inject(url);
        assert.equal(win.storage.superForConsoleAuthorization, undefined);
        assert.equal(win.storage.name, '窗口协会');
        assert.equal(win.storage.shortName, undefined);
        assert.equal(win.storage.logo, 'logo.png');
        win.storage.logo = 'updated.png';
        inject(url);
        assert.equal(win.storage.logo, 'updated.png');
      };
      page.url = () => win.url;
      page.isClosed = () => win.closed || win.tabClosed;
      page.locator = () => ({ first() { return this; }, async waitFor() {} });
      page.bringToFront = async () => { assert.equal(win.minimized, false); win.focused++; };
      page.evaluate = async (fn, keys) => runInNewContext('(' + fn + ')(keys)', {
        keys, localStorage, sessionStorage, location: new URL(win.url),
        document: { scripts: [{ src: '/console-vue/5.11.0/app.js' }] }, navigator: { userAgent: 'test' },
      });
      return browser;
    },
  });
  const target = { chamber: '窗口协会', shId: '812', branchId: '0', adminId: '7' };
  for (const branchId of ['0', '8']) {
    runtime.credStore.saveAdminSession({
      shId: '812', branchId, adminId: '7', chamberName: target.chamber, token: 'private-' + branchId,
      currentIdentity: { branchId }, browserStorage: { logo: 'logo.png', superForConsoleAuthorization: 'private-super' },
      cookies: [
        { name: 'console', domain: '.shanghuiyi.com', expires: -1, path: '/', value: 'private-cookie' },
        { name: 'expired', domain: '.shanghuiyi.com', expires: 1, path: '/' },
        { name: 'other', domain: 'other.invalid', expires: -1, path: '/' },
      ],
    });
  }
  const open = runtime.authService.openAdmin;
  await assert.rejects(open({ shId: '812' }), { code: 'AMBIGUOUS_IDENTITY' });
  await assert.rejects(open({ ...target, chamber: '另一协会' }), { code: 'ASSOCIATION_CONFIRMATION_REQUIRED' });
  assert.equal(verifies, 0);
  const [first, second] = await Promise.all([open(target), open(target)]);
  assert.equal(first.status, 'opened');
  assert.deepEqual(first, second);
  assert.doesNotMatch(JSON.stringify(first), /private-/);
  assert.equal(windows.length, 1);
  const original = windows[0];
  assert.equal(original.url, 'https://www.shanghuiyi.com/console/#/dashboard/home');
  assert.equal(original.init, undefined);
  original.url = 'https://www.shanghuiyi.com/console/#/editor';
  await open({ ...target, branchId: '8' });
  assert.equal(windows[1].storage.branchId, '8');
  const auth = createXhyTools({ ...runtime, workbenchSessions: { get: () => target } }).find(tool => tool.name === 'xhy_auth');
  assert.equal((await auth.execute({ action: 'open_admin' })).status, 'focused');
  assert.equal(original.focused, 1);
  assert.equal(windows[1].focused, 0);
  assert.equal(verifies, 3);
  assert.match(original.url, /editor$/);
  upgraded = true;
  const before = runtime.credStore.resolveAdminSession(target).session;
  const card = await workbenchRequest(createApiHandler(runtime), '/auth/open-admin', target);
  assert.equal(card.data.status, 'focused');
  assert.equal(card.data.identity.version, 'new');
  assert.equal(verifies, 5);
  assert.equal(windows.length, 2);
  assert.match(original.url, /editor$/);
  const reopened = createCredentialStore({ credRoot: temp.credRoot, protectFn: temp.fakeProtect });
  assert.deepEqual(reopened.resolveAdminSession(target).session, { ...before, version: 'new' });
  assert.equal(reopened.resolveAdminSession({ ...target, branchId: '8' }).session.version, before.version);
  original.storage.branchId = '8';
  original.storage.currentIdentity = '{"branchId":8}';
  assert.equal((await open(target)).status, 'opened');
  assert.equal(original.focused, 2);
  assert.equal(original.closed, false);
  windows[2].tabClosed = true;
  windows[2].page.emit('close');
  assert.equal((await open(target)).status, 'opened');
  assert.equal(windows[2].closed, true);
  assert.equal(windows.length, 4);
  serverExpired = true;
  await assert.rejects(open(target), /fixture login requested/);
  assert.equal(windows[3].focused, 0);
  assert.throws(() => runtime.credStore.resolveAdminSession(target), { code: 'SESSION_EXPIRED' });
  assert.equal(runtime.credStore.resolveAdminSession({ ...target, branchId: '8' }).session.branchId, '8');
  await runtime.authService.closeAdminWindows();
  assert.ok(windows.every(w => w.closed));
});

test('C2 C6 C19: failed one-time restore closes the only window and keeps credentials out of errors', async () => {
  for (const failure of ['install', 'navigate', 'remove', 'incomplete']) {
    const calls = [];
    const page = Object.assign(new EventEmitter(), {
      async goto() {
        calls.push('navigate');
        if (failure === 'navigate') throw Error('private-navigation');
      },
      locator: () => ({ first() { return this; }, async waitFor() {} }),
      evaluate: async () => false,
    });
    const context = Object.assign(new EventEmitter(), {
      async newPage() { calls.push('page'); return page; },
      async newCDPSession() {
        return {
          async send(method, params) {
            if (method === 'Page.enable') return {};
            if (method === 'Page.addScriptToEvaluateOnNewDocument') {
              calls.push('install');
              if (failure === 'install') throw Error(params.source);
              return { identifier: 'one' };
            }
            assert.equal(method, 'Page.removeScriptToEvaluateOnNewDocument');
            calls.push('remove');
            if (failure === 'remove') throw Error('private-protocol');
          },
          async detach() { calls.push('detach'); },
        };
      },
    });
    const windows = createAdminWindows(async () => Object.assign(new EventEmitter(), {
      newContext: async () => context, close: async () => { calls.push('close'); },
    }));
    await assert.rejects(windows.restore({ token: 'private-token', shId: '123', adminId: '10', branchId: '0',
      currentIdentity: { branchId: 0 } }), error => !error.message.includes('private-'));
    assert.deepEqual(calls, ['page', 'install', ...(failure === 'install' ? [] : ['navigate', 'remove']), 'detach', 'close']);
  }
});

test('C2 C4 C6: Harness and MCP share public version discovery while verifying their own identities', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  const seen = [];
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    async fetcher(url, init) {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/console/') {
        assert.equal(url, 'https://www.shanghuiyi.com/console/');
        assert.equal(init.credentials, 'omit');
        assert.equal(init.redirect, 'error');
        assert.deepEqual(init.headers, { Accept: 'text/html', 'Cache-Control': 'no-cache' });
        seen.push('public');
        return new Response('<!--<script src="/console-vue/ignore/a.js"></script>-->' +
          '<script src="https://cdn.example/console-vue/6.0/js/app.js?v=123"></script><script src="/console-vue/6.0/b.js"></script>');
      }
      const shId = searchParams.get('shId');
      const version = init.headers['X-CONSOLE-VERSION'];
      assert.equal(init.headers.Authorization, 'Bearer secret-' + shId);
      seen.push(pathname + ':' + shId + ':' + version);
      if (version === 'old') return Response.json({ errno: 496 });
      assert.equal(version, '6.0');
      if (pathname.endsWith('/getAdminByUserId')) {
        assert.equal(searchParams.get('userId'), shId + '7');
        return Response.json({ errno: 0, data: { shId, userId: shId + '7', identityList: [{ branchId: 0 }] } });
      }
      return Response.json({ errno: 0, data: [{ name: '职务' }] });
    },
  });
  for (const shId of ['721', '722']) runtime.credStore.saveAdminSession({
    shId, adminId: shId + '7', branchId: '0', token: 'secret-' + shId, version: 'old',
  });
  const tools = createXhyTools(runtime);
  const read = tools.find(tool => tool.name === 'xhy_read');
  const auth = tools.find(tool => tool.name === 'xhy_auth');
  const mcp = createMcpServer({ runtime });
  const call = (id, name, args) => mcp.handleMessage({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  const [jobs, verify] = await Promise.all([
    read.execute({ op: 'job.listV2', shId: '721', params: {} }),
    call(1, 'xhy_auth', { action: 'verify', shId: '722' }),
  ]);
  assert.equal(jobs.identity.version, '6.0');
  assert.equal(jobs.data[0].name, '职务');
  assert.equal(verify.result.isError, false);
  assert.equal(JSON.parse(verify.result.content[0].text).identity.version, '6.0');
  assert.doesNotMatch(JSON.stringify([jobs, verify]), /secret-/);
  assert.equal(seen.filter(s => s === 'public').length, 1);
  assert.equal(seen.length, 6);
  assert.equal((await auth.execute({ action: 'verify', shId: '721' })).valid, true);
  assert.equal((await call(2, 'xhy_read', { op: 'job.listV2', shId: '722', params: {} })).result.isError, false);
  assert.equal(seen.length, 8);
});

test('C2 C4 C6: failed version discovery and repeated 496 preserve login and never ask for SMS', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  const target = { shId: '723', adminId: '17', branchId: '0' };
  const page = '<script src="/console-vue/v2/app.js"></script>';
  let html, next = 496, prompts = 0, calls;
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    promptMobile() { prompts++; throw new Error('unexpected login'); },
    async fetcher(url, init) {
      calls++;
      if (url.endsWith('/console/')) {
        if (html == null) throw new Error('private network detail');
        return new Response(html);
      }
      if (init.headers['X-CONSOLE-VERSION'] === 'v1') return Response.json({ errno: 496 });
      return Response.json({ errno: next, data: { userId: '18' } });
    },
  });
  const original = runtime.credStore.saveAdminSession({ ...target, chamberName: '版本协会', token: 'private', version: 'v1' });
  const click = () => runtime.authService.openAdmin(target);
  for (html of [null, '<p>missing</p>', page + '<script src="/console-vue/v3/app.js"></script>']) {
    calls = 0;
    await assert.rejects(click(), e => e.code === 'CONSOLE_VERSION_FETCH_FAILED' && !e.message.includes('private'));
    assert.equal(calls, 2);
  }
  html = page;
  for (const [errno, code] of [[496, 'VERSION_REQUIRED'], [403, 'API_ERROR'], [0, 'ASSOCIATION_MISMATCH']]) {
    next = errno;
    calls = 0;
    await assert.rejects(click(), { code });
    assert.equal(calls, 3);
    assert.deepEqual(runtime.credStore.resolveAdminSession(target).session, original);
  }
  assert.equal(prompts, 0);
  next = 556;
  await assert.rejects(click(), /unexpected login/);
  assert.equal(prompts, 1);
  assert.throws(() => runtime.credStore.resolveAdminSession(target), { code: 'SESSION_EXPIRED' });
});

test('C2 C4 C5 C13: a rejected write resumes once after verification with one snapshot and unchanged payload', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  const original = { shId: '724', adminId: '17', branchId: '0', token: 'initial-token', version: 'v1' };
  const requests = [];
  let mode = 'success', accepted = 0;
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    async fetcher(url, init) {
      if (url.endsWith('/console/')) return new Response('<script src="/console-vue/v2/a.js"></script>');
      if (url.includes('/activity_user/report')) return Response.json({ errno: 0, data: { remark: '旧' } });
      if (url.includes('/getAdminByUserId')) {
        if (mode === 'replaced') runtime.credStore.saveAdminSession({ ...original, token: 'replacement', version: 'v3' });
        return Response.json({ errno: 0, data: { userId: '17', shId: '724' } });
      }
      requests.push([url, init.method, init.body, init.headers.Authorization]);
      if (mode === 'network') throw new Error('unavailable');
      if (init.headers['X-CONSOLE-VERSION'] === 'v1') return Response.json({ errno: 496 });
      accepted++;
      return Response.json({ errno: 0, data: { ok: true } });
    },
  });
  runtime.credStore.saveAdminSession(original);
  const write = () => runtime.http.executeWrite({
    op: 'activity_user.updateNote', shId: '724', params: { id: '42', remark: '新' },
    snapshot: { op: 'activity_user.report', params: { id: '42' } }, idempotencyKey: mode,
  });
  const result = await write();
  assert.equal(result.ok, true);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(accepted, 1);
  assert.equal(runtime.ledger.listSnapshots().length, 1);
  assert.equal(runtime.ledger.getSnapshot(result.snapshotId).beforeData.remark, '旧');
  await assert.rejects(write(), { code: 'DUPLICATE_WRITE_BLOCKED' });
  mode = 'network';
  await assert.rejects(write(), { code: 'TRANSPORT_UNKNOWN' });
  assert.equal(requests.length, 3);
  mode = 'replaced';
  runtime.credStore.saveAdminSession(original);
  await assert.rejects(write(), { code: 'SESSION_CHANGED' });
  assert.equal(requests.length, 4);
  assert.equal(accepted, 1);
  assert.equal(runtime.credStore.resolveAdminSession({ shId: '724' }).session.version, 'v3');
});

test('C2 C4 C5 C6: only console requests with a confirmed filter rejection can resume', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  const seen = [];
  let status = 200;
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    async fetcher(url, init) {
      const pathname = new URL(url).pathname;
      const version = init.headers['X-CONSOLE-VERSION'];
      seen.push([pathname, version]);
      if (pathname === '/console/') return new Response('<script src="/console-vue/6.1/app.js"></script>');
      if (version === '6.1') {
        assert.equal(init.headers.Authorization, 'Bearer fake-super');
        return Response.json({ errno: 0, data: {} });
      }
      return Response.json({ errno: 496 }, { status });
    },
  });
  const dispatch = (service, routePath) => runtime.http.dispatchRaw({
    service, routePath, method: 'GET', params: { shId: '725' },
    session: { token: 'fake-super', shId: '725' }, consoleVersion: 'old',
  });
  await assert.rejects(dispatch('mms', '/mms/my/userInfo'), { code: 'VERSION_REQUIRED' });
  await assert.rejects(dispatch('super', '/superAdmin/chamber/list'), { code: 'VERSION_REQUIRED' });
  status = 503;
  await assert.rejects(dispatch('super-admin-path', '/field/list'), { code: 'VERSION_REQUIRED' });
  assert.equal(seen.length, 3);
  status = 200;
  await dispatch('super-admin-path', '/field/list');
  await dispatch('super-admin-path', '/field/list');
  assert.deepEqual(seen.slice(3), [
    ['/admin/field/list', 'old'], ['/console/', undefined],
    ['/admin/field/list', '6.1'], ['/admin/field/list', '6.1'],
  ]);
});

test('C2 C6: only confirmed expiration starts login, without sending SMS on a network failure', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  let expired = false;
  let prompts = 0;
  const runtime = createRuntime({
    ...temp, protectFn: temp.fakeProtect,
    async fetcher() {
      if (!expired) throw new Error('network unavailable');
      return Response.json({ errno: 556 });
    },
    promptSuper() { prompts++; throw new Error('cancelled'); },
  });
  const target = { shId: '812', branchId: '0', adminId: '7' };
  runtime.credStore.saveAdminSession({ ...target, chamberName: '窗口协会', token: 'fixture', loginMobile: '13900000000', currentIdentity: { branchId: 0 } });
  await assert.rejects(runtime.authService.openAdmin(target), { code: 'TRANSPORT_UNKNOWN' });
  assert.equal(prompts, 0);
  expired = true;
  await assert.rejects(runtime.authService.openAdmin(target), /cancelled/);
  assert.equal(prompts, 1);
  assert.throws(() => runtime.credStore.resolveAdminSession(target), { code: 'SESSION_EXPIRED' });
});

test('C2 C4 C6 C21: workbench mobile settings cover saved and directory cards without login or credential changes', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  let requests = 0;
  const options = { ...temp, protectFn: temp.fakeProtect, fetcher: async () => { requests++; throw new Error('unexpected network'); } };
  const runtime = createRuntime(options);
  const store = runtime.credStore;
  const handler = createApiHandler(runtime);
  const replies = [];
  const request = async (route, body) => {
    const response = await workbenchRequest(handler, route, body);
    replies.push(response);
    return response;
  };
  const set = body => request('/workbench-mobile', body);
  const overview = async () => (await request('/overview')).data;
  const setDefault = mobile => set({ action: 'set_default', mobile });
  const custom = (target, mobile) => set({ action: 'set_chamber', ...target, mobile });
  const reset = target => set({ action: 'use_default', ...target });
  const saved = { shId: '701', chamber: '东港产业协会' };
  const pending = { shId: '9087654321098765432', chamber: '北港产业协会' };
  const account = { shId: saved.shId, chamberName: saved.chamber, branchId: '0', adminId: '55', token: 'fixture-private', loginMobile: '13900001111' };
  assert.equal((await overview()).maskedDefaultMobile, '');
  assert.equal((await setDefault('123')).status, 400);
  assert.equal((await setDefault('13800002222')).data.maskedMobile, '138****2222');
  assert.equal((await overview()).maskedDefaultMobile, '138****2222');
  assert.equal(store.superStatus().present, false);
  store.saveAdminSession(account);
  store.saveSuperSession({ token: 'fixture-super' });
  const entries = Array.from({ length: 31 }, (_, i) => ({ shId: String(800 + i), chamberName: '示例协会 ' + i }));
  entries.push({ shId: pending.shId, chamberName: pending.chamber });
  store.saveChamberDirectory({ schema: 1, entries }, store.loadSuperSession());
  const paths = ['chamber-sessions/sessions/701_0_55.dpapi', 'super-session.dpapi', 'workbench-association-directory.dpapi'];
  const snapshot = () => paths.map(file => fs.readFileSync(path.join(temp.credRoot, file), 'utf8'));
  const before = snapshot();
  const firstCard = async () => (await overview()).admin.items[0];
  const lookup = async () => (await request('/admin-sessions?q=北港')).data.items[0];
  assert.equal((await firstCard()).maskedMobile, '139****1111');
  assert.equal((await firstCard()).usesDefaultMobile, false);
  assert.equal((await lookup()).unlogged, true);
  assert.equal((await lookup()).maskedMobile, '138****2222');
  assert.equal((await lookup()).usesDefaultMobile, true);
  assert.equal((await custom({ ...saved, chamber: pending.chamber }, '13700003333')).data.code, 'ASSOCIATION_CONFIRMATION_REQUIRED');
  assert.equal((await custom({ shId: '999', chamber: pending.chamber }, '13700003333')).status, 400);
  assert.equal((await set({ action: 'set_default', ...saved, mobile: '13700003333' })).status, 400);
  assert.equal((await custom(saved, 'not-a-number')).status, 400);
  assert.equal((await firstCard()).maskedMobile, '139****1111');
  assert.equal((await custom(saved, '13700003333')).status, 200);
  assert.equal((await firstCard()).maskedMobile, '137****3333');
  assert.equal(store.resolveMobileForChamber(saved).mobile, '13700003333');
  assert.equal(store.resolveMobileForChamber({ ...saved, explicitMobile: '13100006666' }).mobile, '13100006666');
  assert.equal((await custom(pending, '13800002222')).status, 200);
  assert.equal((await lookup()).usesDefaultMobile, false);
  assert.equal((await setDefault('13600004444')).status, 200);
  const byName = store.resolveMobileForChamber({ chamber: pending.chamber });
  assert.equal(byName.mobile, '13800002222');
  assert.equal(byName.shId, pending.shId);
  assert.equal((await lookup()).maskedMobile, '138****2222');
  assert.equal((await firstCard()).maskedMobile, '137****3333');
  assert.equal((await reset(saved)).data.maskedMobile, '136****4444');
  assert.equal((await reset(pending)).status, 200);
  await setDefault('13500005555');
  assert.equal((await firstCard()).usesDefaultMobile, true);
  assert.equal((await firstCard()).maskedMobile, '135****5555');
  const fromSearch = await lookup();
  assert.equal(fromSearch.maskedMobile, '135****5555');
  assert.deepEqual((await request('/admin-sessions?offset=30')).data.items.at(-1), fromSearch);
  const reopened = createRuntime(options).credStore;
  assert.equal(reopened.resolveMobileForChamber(saved).mobile, '13500005555');
  assert.equal(reopened.resolveMobileForChamber(pending).mobile, '13500005555');
  assert.equal(reopened.resolveAdminSession(saved).session.loginMobile, account.loginMobile);
  assert.deepEqual(snapshot(), before);
  assert.equal(requests, 0);
  assert.doesNotMatch(JSON.stringify(replies), /13\d0000\d{4}|fixture-private|fixture-super|not-a-number/);
});

test('C2 C4 C6: mobile edits preserve legacy identities, reject a missing default and hide failures', async t => {
  const temp = makeTempEnv();
  t.after(() => fs.rmSync(temp.dir, { recursive: true, force: true }));
  let fail = false;
  const store = createCredentialStore({ credRoot: temp.credRoot, protectFn(action, input) {
    if (fail && action === 'protect') throw new Error('fixture-private 13900001111');
    return temp.fakeProtect(action, input);
  } });
  const handler = createApiHandler({ credStore: store });
  const main = { shId: '600', adminId: '40', branchId: '0', chamberName: '东港协会', token: 'fixture', loginMobile: '13900001111' };
  const second = { ...main, branchId: '77', loginMobile: '13900002222' };
  store.saveAdminSession(main);
  store.saveAdminSession(second);
  store.expireAdminSession(second);
  const target = { shId: main.shId, chamber: main.chamberName };
  const edit = (action, mobile) => workbenchRequest(handler, '/workbench-mobile', { ...target, action, mobile });
  assert.equal((await edit('use_default')).data.code, 'DEFAULT_MOBILE_REQUIRED');
  assert.equal(store.resolveMobileForChamber(main).mobile, main.loginMobile);
  assert.equal(store.resolveMobileForChamber(second).mobile, second.loginMobile);
  assert.equal((await edit('set_chamber', '13900003333')).status, 200);
  assert.ok(store.listWorkbenchAdmin().items.every(s => s.maskedMobile === '139****3333'));
  fail = true;
  const response = await edit('set_chamber', '13900004444');
  assert.equal(response.status, 400);
  assert.doesNotMatch(JSON.stringify(response), /1390000|fixture-private/);
  assert.equal(store.resolveMobileForChamber(second).mobile, '13900003333');
  assert.equal(store.resolveAdminSession(main).session.token, main.token);
  assert.throws(() => store.resolveAdminSession(second), { code: 'SESSION_EXPIRED' });
});

test('C2 C6: repeat login leaves the mobile file alone and merges intervening desktop writes under lock', async t => {
  const { dir, credRoot, fakeProtect } = makeTempEnv();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const store = createCredentialStore({ credRoot, protectFn(action, ...args) {
    calls.push(action);
    return fakeProtect(action, ...args);
  } });
  const desktop = createCredentialStore({ credRoot, protectFn: fakeProtect });
  const target = { shId: '751', branchId: '8', adminId: '22' };
  const session = { ...target, loginMobile: '13900000011', token: 'fixture-first', currentIdentity: { branchId: '8' } };
  const mobileFile = path.join(credRoot, 'chamber-mobiles.dpapi');
  store.saveAdminSession(session);
  const before = fs.statSync(mobileFile, { bigint: true });
  const sameNumber = await store.prepareAdminSave(target);
  calls.length = 0;
  const saved = store.saveAdminSession({ ...structuredClone(session), token: 'fixture-second' }, sameNumber);
  saved.currentIdentity.branchId = '0';
  assert.equal(store.resolveAdminSession(target).session.token, 'fixture-second');
  assert.deepEqual(calls, ['protect']);
  const after = fs.statSync(mobileFile, { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);

  const prepared = await store.prepareAdminSave(target);
  desktop.saveAdminSession({ ...session, token: 'fixture-desktop' });
  desktop.saveChamberMobile('752', '13900000022');
  const latest = store.saveAdminSession({ ...session, token: 'fixture-third', loginMobile: '13900000033' }, prepared);
  assert.equal(latest.usageCount, 4);
  assert.equal(desktop.resolveMobileForChamber({ shId: '752' }).mobile, '13900000022');
  assert.equal(desktop.resolveAdminSession(target).session.loginMobile, '13900000033');
  assert.equal(store.expireAdminSession(session), false);
  assert.equal(store.resolveAdminSession(target).session.token, 'fixture-third');
});

test('C2 C6: if the changed mobile cannot be encrypted neither file is replaced', async t => {
  const { dir, credRoot, fakeProtect } = makeTempEnv();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const session = { shId: '751', branchId: '8', adminId: '22', loginMobile: '13900000011', token: 'fixture-first' };
  const primary = createCredentialStore({ credRoot, protectFn: fakeProtect });
  primary.saveAdminSession(session);
  let writes = 0;
  const failing = createCredentialStore({ credRoot, protectFn(action, ...args) {
    if (action === 'protect' && ++writes === 2) throw new Error('fixture encryption failure');
    return fakeProtect(action, ...args);
  } });
  const prepared = await failing.prepareAdminSave(session);
  assert.throws(() => failing.saveAdminSession({ ...session, token: 'fixture-replacement', loginMobile: '13900000022' }, prepared), /encryption failure/);
  assert.equal(primary.resolveAdminSession(session).session.token, session.token);
  assert.equal(primary.resolveMobileForChamber({ shId: session.shId }).mobile, session.loginMobile);
  assert.equal(primary.saveAdminSession(session).usageCount, 2);
});

test('C2, C4, C6, C20: login from the directory confirms a masked default, attempts the slider, falls back to manual, and saves the exact identity', { timeout: 10000 }, async () => {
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
  let switchDuringVerify = false;
  let currentBranch = '0';
  let captures = 0;
  let closed = 0;
  let focused = 0;
  let sliderAttempts = 0;
  let autoSliderPass = false;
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
      if (switchDuringVerify) currentBranch = '5';
      return Response.json({ errno: 0, data: {} });
    },
    sliderAttempt: async () => {
      sliderAttempts++;
      if (!autoSliderPass) throw new Error('fixture slider failure');
      markSliderDone();
      return { status: 'sms-sent' };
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
      const page = Object.assign(new EventEmitter(), {
        async goto() {},
        async bringToFront() { focused++; },
        locator: () => form,
        getByPlaceholder: () => ({ filter() { return this; }, async count() { return 1; } }),
        getByText: () => ({ waitFor: () => sliderDone }),
        url: () => `https://www.shanghuiyi.com/console/#/${submitted ? 'home' : 'login'}`,
        isClosed: () => false,
        async evaluate(readPage, keys) {
          captures++;
          const storage = {
            _XHY_AUTHORIZATION_: 'fixture-login-token', shId: selected.id,
            _XHY_ADMIN_ID_: '8123', name: selected.name, shortName: '旧简称',
            currentIdentity: JSON.stringify({ branchId: captures === 1 ? '9' : currentBranch }),
          };
          return runInNewContext('(' + readPage + ')(keys)', {
            keys,
            localStorage: { getItem: key => storage[key] ?? null },
            document: { scripts: [{ src: '/console-vue/5.11.0.1202.2331/app.js' }] },
            navigator: { userAgent: 'fixture-agent' },
          });
        },
      });
      return Object.assign(new EventEmitter(), {
        async newContext() {
          return Object.assign(new EventEmitter(), {
            async newPage() { return page; }, pages: () => [page], async cookies() { return []; },
            async newCDPSession() { return { async send() { return { bounds: {} }; }, async detach() {} }; },
          });
        },
        isConnected: () => true,
        async close() { closed++; },
      });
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
  assert.equal(loggedIn.data.identity.chamberName, target.name);
  assert.doesNotMatch(JSON.stringify(runtime.credStore.resolveAdminSession({ shId: '701' }).session), /shortName|旧简称/);
  assert.equal(loggedIn.data.identity.branchId, '0');
  assert.ok(captures >= 5);
  assert.equal(loggedIn.data.maskedMobile, '199****1001');
  assert.equal(sliderAttempts, 1);
  assert.equal(loggedIn.data.slider.status, 'failed');
  assert.equal(runtime.credStore.resolveMobileForChamber({ shId: '701' }).mobile, defaultMobile);
  assert.equal(runtime.credStore.listWorkbenchAdmin({ directory: runtime.credStore.loadChamberDirectory().entries }).items[0].unlogged, undefined);
  assert.doesNotMatch(JSON.stringify(loggedIn), /fixture-login-|123456|19900001001/);
  assert.equal(closed, 0);
  assert.equal((await workbenchRequest(handler, '/auth/open-admin', loggedIn.data.identity)).data.status, 'focused');
  assert.equal(focused, 1);

  autoSliderPass = true;
  const autoLoggedIn = await login();
  assert.equal(autoLoggedIn.status, 200, JSON.stringify(autoLoggedIn));
  assert.equal(autoLoggedIn.data.slider?.status, 'sms-sent', JSON.stringify(autoLoggedIn));
  assert.equal(sliderAttempts, 2);
  assert.equal(phonePrompts.length, 1);
  autoSliderPass = false;
  target = associations[1];
  assert.doesNotMatch(JSON.stringify(await login()), /19900001002/);
  target = associations[2];
  assert.doesNotMatch(JSON.stringify(await login()), /19900001003/);
  assert.equal(phonePrompts.length, 2);
  assert.deepEqual(selections, [['701', defaultMobile], ['701', defaultMobile], ['702', boundMobile], ['703', otherMobile]]);
  target = associations[3];
  assert.equal((await login()).data.code, 'USER_CANCELLED');
  assert.equal(selections.length, 4);
  assert.equal(smsLookups, 2);
  assert.equal(closed, 2);
  target = associations[0];
  const card = { chamber: target.name, ...loggedIn.data.identity };
  const changePhone = (action, mobile) => workbenchRequest(handler, '/workbench-mobile', {
    action, chamber: card.chamber, shId: card.shId, mobile,
  });
  assert.equal((await changePhone('set_chamber', otherMobile)).status, 200);
  const focusedCard = (await workbenchRequest(handler, '/auth/open-admin', card)).data;
  assert.equal(focusedCard.status, 'focused');
  assert.equal(focusedCard.identity.maskedMobile, '199****1003');
  assert.equal(runtime.credStore.expireAdminSession(runtime.credStore.resolveAdminSession(card).session), true);
  const clickCard = () => workbenchRequest(handler, '/auth/open-admin', card);
  const [renewed, repeated] = await Promise.all([clickCard(), clickCard()]);
  assert.equal(renewed.status, 200);
  assert.equal(renewed.data.status, 'logged_in');
  assert.equal(renewed.data.identity.expired, false);
  assert.equal(renewed.data.identity.adminId, card.adminId);
  assert.equal(renewed.data.identity.branchId, card.branchId);
  assert.deepEqual(repeated, renewed);
  assert.equal((await clickCard()).data.status, 'focused');
  assert.equal(smsLookups, 3);
  assert.deepEqual(selections.at(-1), ['701', otherMobile]);
  assert.equal((await changePhone('use_default')).status, 200);
  runtime.credStore.saveDefaultMobile('19900001005');
  assert.equal(runtime.credStore.expireAdminSession(runtime.credStore.resolveAdminSession(card).session), true);
  const onDefault = await clickCard();
  assert.equal(onDefault.data.identity.usesDefaultMobile, true);
  assert.deepEqual(selections.at(-1), ['701', '19900001005']);
  runtime.credStore.saveDefaultMobile('19900001006');
  assert.equal(runtime.credStore.resolveMobileForChamber(card).mobile, '19900001006');
  switchDuringVerify = true;
  const switched = await workbenchRequest(handler, '/auth/login-admin', card);
  assert.equal(switched.status, 400);
  assert.match(switched.data.error, /身份在核验期间变化/);
  assert.equal(runtime.credStore.resolveAdminSession({ shId: target.id }).session.usageCount, 4);
  await runtime.authService.closeAdminWindows();
  assert.equal(closed, 7);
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

  assert.equal(runtime.catalog.lookup({op:'activity.online'}).effect, 'write');
  const rareUnknown = runtime.catalog.lookup({op:'adminBenefit.publishProvider'});
  assert.ok(rareUnknown && rareUnknown.effect === 'unknown');

  let unknownApprovalCalls = 0;
  const writeRequest = {
    op: rareUnknown.id,
    query: { shId: '806' },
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

  await write.execute({ ...target, op: 'point.deletePoint', task: '批量删除会员积分明细', params: [{ id: '42' }] }, exec);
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
          return { textLength: 100, footerCredit: true, scrollWidth: viewport.width, clientWidth: viewport.width, scrollHeight: 1500 };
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

test('C4, C5, C6, C10, C11, C23: only the last locally rendered and reviewed artwork can reach the selected site', async () => {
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
  const launchBrowser = async options => ({
    newContext(opts) {
      assert.deepEqual(options, { channel: 'chrome', headless: true });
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
  const params = { ...target, keepFooter: true, modules: [{ htmlFile, artwork: { hero: { svgFile } }, xhyDataSources: [{ key: 'news', url: '/pcWeb/infoApp/article/list?categorySns=11' }] }] };
  const previewArgs = { name: 'workflow.site.local_preview', params };
  const apply = args => tool.execute({ name: 'site.compose_apply', params: { ...target, visualReview: '窄屏标题已分行，插画完整。', ...args } });
  assert.equal((await apply(params)).code, 'LOCAL_PREVIEW_REQUIRED');
  const mcp = createMcpServer({ runtime: rt });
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

test('C1, C4, C5, C6, C18: website workflows inspect, update public settings/nav, and capture scoped preview screenshots', async () => {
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

  // C18: use the same footer resource for the saved settings and subsequent previews.
  let savedFooter = '';
  class FooterCOS {
    async putObject({ Body }, done) {
      for await (const chunk of Body) savedFooter += chunk.toString();
      done(null, { statusCode: 200 });
    }
  }
  const mockFetcher = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/shy/989/fullInput/footer.txt') return new Response(savedFooter);
    if (parsed.pathname === '/resource/cos/authV2') return Response.json({ errno: 0, data: {
      key: 'shy/989/fullInput/footer.txt', credentials: { tmpSecretId: 'sid', tmpSecretKey: 'key', sessionToken: 'session' },
    } });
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
                footerCredit: isHome,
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

  const rt = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: mockFetcher, launchBrowser: fakeBrowser, COS: FooterCOS });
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
    params: { chamber: '测试协会', siteId: '1133', section: 'foot', initialize: true, patch: {
      html: '<div class="xhy-contact">测试协会 · <!--xhy-support--></div>', copyright: '测试协会版权所有',
    } },
  }, exec);
  assert.equal(initFoot.ok, true);
  assert.equal(initFoot.initializedFromNull, true);
  assert.equal(initFoot.verified, true);
  assert.equal(state.foot.botType, 5);
  assert.equal(state.foot.showTechnicalSupport, '0');
  assert.equal(state.foot.customerContent, 'https://console.shanghuiyidisk.com/shy/989/fullInput/footer.txt');
  assert.equal(state.foot.html, undefined);
  assert.match(savedFooter, /测试协会 · 本站由<a href="https:\/\/www\.xiehuiyi\.com\/"[^>]*>协会易<\/a>提供技术支持<\/div>$/);
  assert.equal(savedFooter.match(/提供技术支持/g).length, 1);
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
  assert.ok(prev.issues.some(i => i.includes('技术支持') && !i.includes('[home@')));
  assert.ok(!prev.issues.some(i => i.includes('技术支持') && i.includes('[home@')));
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
    assert.equal(authTool.inputSchema.properties.limit.maximum, 50);
    const findProps = list.result.tools.find(t => t.name === 'xhy_find').inputSchema.properties;
    assert.equal(findProps.offset.minimum, 0);
    assert.equal(findProps.ops.minItems, 1);
    assert.equal(findProps.ops.items.minLength, 1);
    assert.equal(list.result.tools.find(t => t.name === 'xhy_read').inputSchema.properties.maxItems.maximum, 200);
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

test('C1, C4, C6, C24: MCP server supports default association, conflict confirmation, secret redaction, and SSL confirmation', async () => {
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
    const server = createMcpServer({ runtime });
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
  assert.equal(blockedSsl.result.isError, true);
  assert.equal(JSON.parse(blockedSsl.result.content[0].text).code, 'APPROVAL_UNAVAILABLE');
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

test('C1, C4, C5, C6, C10, C11, C18: site inspect design projection, preview P0/P1 audit, compose_apply preflight/batch/restore', async () => {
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
    if (parsed.pathname === '/admin/infoApp/web/updateFootSetting') {
      writeOps.push('updateFootSetting');
      const { shId, siteId, ...rest } = JSON.parse(init.body);
      state.foot = rest;
      return Response.json({ errno: 0, data: true });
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
  // C18: the design pass uses the actual site footer, independently of home modules.
  assert.match(designInspected.guide.footer, /botType=5/);
  assert.equal(designInspected.visualContext.foot.address, '北京');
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
  // C10, C18: a full build needs its own design. Changed footer files require a fresh review.
  const footerFile = path.join(draftDir, 'foot.html');
  const footTarget = { chamber: '中国工业清洗协会', siteId: '1166' };
  const missingFooter = await wfTool.execute({ name: 'workflow.site.local_preview', params: {
    ...footTarget, modules: [{ html: '<div>首页</div>' }],
  } }, exec);
  assert.equal(missingFooter.errors[0].code, 'FOOTER_DESIGN_REQUIRED');
  fs.writeFileSync(footerFile, '<div class="xhy-base">北京</div>');
  const footPreview = await wfTool.execute({ name: 'workflow.site.local_preview', params: {
    ...footTarget, section: 'foot', patch: { htmlFile: footerFile },
  } }, exec);
  const footerPage = fs.readFileSync(footPreview.htmlPath, 'utf8');
  assert.match(footerPage, /本站由<a href="https:\/\/www\.xiehuiyi\.com\/"[^>]*>协会易<\/a>提供技术支持/);
  assert.match(footerPage, /京ICP备1号/);
  fs.writeFileSync(footerFile, '<div class="xhy-base" style="background:#0B4F8A;color:white">北京 · <!--xhy-support--></div>');
  const changedFoot = await wfTool.execute({ name: 'workflow.site.public_update', params: {
    ...footTarget, localPreviewId: footPreview.localPreviewId, visualReview: '已检查页脚',
  } }, exec);
  assert.equal(changedFoot.code, 'LOCAL_PREVIEW_REQUIRED');
  assert.equal(cosPutCount, 0);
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
        foot: { patch: { htmlFile: footerFile } },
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
  assert.equal(cosPutCount, 3);
  assert.equal(applied.publicResults.foot.verified, true);
  assert.equal(state.foot.botType, 5);
  assert.equal(state.foot.showTechnicalSupport, '0');
  assert.match(state.foot.customerContent, /^https:\/\/console\.shanghuiyidisk\.com\/shy\/995\/fullInput\/.+\.txt$/);
  assert.equal(state.foot.mobile, '010-12345678');
  assert.equal(state.foot.recordNo, '京ICP备1号');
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
  assert.equal(state.foot.botType, 1);
  assert.equal(state.foot.showTechnicalSupport, '1');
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
      keepFooter: true,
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
  assert.match(applied.orderWarning, /moduleOrder/);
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
  const server = createMcpServer({ runtime });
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

  const server = createMcpServer({ runtime });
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

test('C1, C4: field pool discovery selects the correct form in the same console identity', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const config = { memberPool: '9007199254740993', userPool: '25', companyPool: '62',
    userForm: '13', companyForm: '14', personalMemberForm: '15', companyMemberForm: '16' };
  const requests = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      const formId = searchParams.get('formId');
      requests.push([init.method, pathname, searchParams.get('shId'), formId, searchParams.has('recordId')]);
      if (pathname === '/admin/chamberConfig/formConfig') return Response.json({ errno: 0, data: config });
      const fields = [{ id: formId + '1', fieldName: '联系电话', formId, refId: formId === '15' ? '251' : '-1' }];
      return Response.json({ errno: 0, data: [{ pageFieldAnswers: [{ fields }] }] });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '甲协会', token: 'test-admin' });
  const [find, read] = createXhyTools(runtime);
  for (const [query, key] of [
    ['查询会员字段池', 'memberPool'], ['查询用户字段池', 'userPool'], ['超管字段池的个人字段', 'userPool'],
    ['查询单位字段池', 'companyPool'], ['个人字段设置', 'userForm'], ['单位字段设置', 'companyForm'],
    ['删除个人会员表单中从个人字段池引用的字段', 'personalMemberForm'], ['查询单位会员表单', 'companyMemberForm'],
  ]) {
    const { fieldGuide, items } = JSON.parse(await find.execute({ query, includeDetails: true }));
    assert.equal(fieldGuide.formKey, key, query);
    assert.ok(items.every(e => e.service === 'admin'));
    const { pipeline } = await read.execute({ shId: '101', ...fieldGuide.xhy_read });
    assert.deepEqual(requests.splice(0), [
      ['GET', '/admin/chamberConfig/formConfig', '101', null, false],
      ['GET', '/admin/form/pageWithAnswer', '101', config[key], false],
    ]);
    assert.equal(pipeline[1].data[0].pageFieldAnswers[0].fields[0].id, config[key] + '1');
  }
  await assert.rejects(read.execute({ shId: '101', op: 'form.delete', params: { id: '251' } }), /xhy_write/);
  assert.equal(requests.length, 0);
  await read.execute({ shId: '101', op: 'declaration.form.pageWithAnswer', params: { formId: '77', declareId: '33' } });
  assert.deepEqual(requests.map(([method, path]) => [method, path]), [['POST', '/admin/declaration/form/pageWithAnswer']]);
});

test('C1, C4, C5: field impact searches are read-only and describe the limits of reverse lookup', async () => {
  const [find] = createXhyTools({ catalog: createCatalogIndex() });
  const search = async (query, opts) => JSON.parse(await find.execute({ query, includeDetails: true, ...opts }));
  for (const query of ['字段池字段引用', '字段池字段使用情况', '删除字段池字段影响范围', '检查删除这个字段造成的影响',
    '检查删除个人字段池某个字段造成的影响', '删除单位字段池字段有什么影响', '会员字段池的电话被哪些表单使用']) {
    const { items, fieldGuide, scope } = await search(query, { limit: 15 });
    assert.equal(scope.intent, 'read', query);
    assert.deepEqual(items.slice(0, 3).map(e => e.id), ['chamberConfig.formConfig', 'form.pageWithAnswer', 'user_apply_config.applyTypes']);
    assert.ok(items.every(e => e.effect === 'read' && e.usage.startsWith('xhy_read(')));
    assert.match(fieldGuide.impact, /refId.*直接引用.*不递归.*fixed.*option\[\].j/);
    assert.match(fieldGuide.check, /pageFieldAnswers.*subPageFieldAnswers.*未查/);
    const plain = await find.execute({ query });
    assert.match(plain, /refId/);
    assert.doesNotMatch(plain, /form\.delete|super\.field|member\.reconcile|updateSingleFieldAns/);
  }
  assert.equal((await search('字段池删除影响', { effect: 'write' })).showing, 0);
  assert.equal((await search('查询超管字段池', { service: 'super-admin-path' })).showing, 0);
  assert.deepEqual((await search('会员字段池引用', { domain: 'member' })).items.map(e => e.id), ['user_apply_config.applyTypes']);
  assert.equal((await search('查询超管字段池', { limit: 1 })).showing, 1);
  assert.equal((await search('删除个人会员字段池字段')).fieldGuide.formKey, undefined);
  for (const [query, op] of [
    ['删除会员字段池字段', 'form.delete'], ['新增单位字段池字段', 'form.save'],
    ['去掉个人字段池字段的必填', 'form.isRequired'], ['删除单位字段池字段的一个选项', 'form.save'],
    ['查询会员字段', 'user.memberFields'], ['查询个人字段答案', 'user.manage.userFields'],
    ['会员表单可添加的字段', 'form.chosenAbleFields'], ['项目申报字段池映射选项', 'declaration.form.mappingOptions'],
    ['删除入会申请字段', 'form.delete'], ['删除任职申请字段', 'form.deleteApplyField'],
    ['取消勾选会员表单字段', 'form.deleteByFieldName'],
  ]) assert.equal((await search(query)).items[0].id, op, query);
  const [del, pages] = JSON.parse(await find.execute({ ops: ['form.delete', 'form.pageWithAnswer'] })).items;
  assert.equal(del.effect, 'irreversible');
  assert.match(del.sig, /\bid: string/);
  assert.doesNotMatch(del.sig, /fieldId|confirmFieldId/);
  assert.match(pages.sig, /recordId\?/);
});

test('C1, C4, C5, C13: distinguish source evidence, live queue effects, request locations and unmatched entries', () => {
  const catalog = createCatalogIndex();
  const lookup = op => catalog.lookup({op});
  const search = (query, effect) => JSON.parse(catalog.compactCandidates({query,effect}));
  assert.equal(lookup('home.exportTaskList').effect, 'read');
  assert.equal(lookup('activityLive.getDataByType_2').evidence.effectProof.kind, 'redis');
  assert.equal(lookup('declaration.expert.saveTeam').evidence.effectProof.via, '/server/process/saveTeam');
  assert.equal(lookup('point.excelExport').evidence.effectProof.kind, 'file');
  assert.equal(lookup('activity.agenda_move_type_').evidence.variants.length, 2);
  assert.equal(lookup('external.qrCode').authOnly, true);
  assert.match(lookup('external.qrCode').evidence.handler, /Controller.java/);
  assert.deepEqual(search('查询活动直播弹幕').items, []);
  const result = search('查询文章审核列表');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id,'infoApp.article.auditList');
  assert.doesNotMatch(result.items[0].usage,/xhy_(?:read|write)/);
  assert.deepEqual(search('adminBenefit.providerList','read').items, []);
  assert.deepEqual(search('adminBenefit.providerList','write').items, []);
  assert.equal(lookup('pay_notify.updateRolePayModel').evidence.routeStatus,'catalog-only');
  assert.deepEqual(search('signUp.importAdminRemark').items[0].files,['file']);
  assert.deepEqual(search('signUp.importAdminRemark').items[0].params,['suId']);
  assert.equal(search('fieldSearch.save').items[0].body, 'array');
  assert.deepEqual(search('fieldSearch.save').items[0].query, ['subjectId','subjectType']);
  assert.deepEqual(lookup('job.add').evidence.required,['jobName','roleCode','branchId']);
  assert.ok(lookup('classHour.add').evidence.required.includes('classHours'));
  assert.ok(!lookup('classHour.add').evidence.required.includes('id'));
  assert.ok(lookup('activity.update').evidence.required.includes('id'));
  assert.ok(lookup('activity_user.exportActivityUserList').evidence.bindingSources.some(f=>f.endsWith('/BaseSearchBo.java')));
});

test('C4, C5: destructive operations bind task, identity, source row, pool, state and scope before dispatch', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [], approvals = [];
  const fixtures = {
    '/admin/memberShip/list': { list: [{membershipId:'70',memberId:'42'}] },
    '/admin/declaration/list': { list: [{id:'75'}] },
    '/admin/user/memberList': { list: [{ id: '99', memberId: '42' }], count: 1 },
    '/admin/chamberConfig/formConfig': { userPool: '25', companyPool: '62', memberPool: '64' },
    '/admin/form/pageWithAnswer': [{ pageFieldAnswers: [{ fields: [
      { id: '51', formId: '25', fixed: false, refId: '11' }, { id: '52', formId: '25', fixed: true },
    ] }] }],
    '/admin/infoApp/article/list': { list: [{id:'10'}, {id:'12'}] },
    '/admin/cert/searchMemberCerts': { list: [{id:'55',state:0}, {id:'56',state:1}, {id:'57',state:2}] },
  };
  const rt = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: async url => {
    const route = new URL(url).pathname;
    calls.push(route);
    return Response.json({ errno:0, data:fixtures[route] ?? true });
  } });
  for (const shId of ['101','102']) rt.credStore.saveAdminSession({
    shId, branchId:'0', adminId:'88', chamberName:shId+'协会', token:'test-admin', version:'5.10.0',
  });
  let allow = false;
  const [,read,write] = createXhyTools({ ...rt, requestApproval: async ({reason}) => {
    approvals.push(reason);
    return allow ? 'allowed-once' : 'denied';
  } });
  const exec = {agent:'test',callId:'check-target'};
  const get = async (op,params={}) => (await read.execute({op,params,shId:'101'},exec)).readReceiptId;
  const run = args => write.execute({shId:'101',...args},exec);
  const blocked = async args => {
    const n = calls.length;
    await assert.rejects(() => run(args), { code:'WRITE_TARGET_UNVERIFIED' });
    assert.equal(calls.length,n);
  };
  const member = {op:'user.deleteMember', task:'删除会员',params:{memberId:'42'},beforeReadId:await get('user.memberList')};
  for (const patch of [{task:'删除会员字段池字段'}, {task:'查看删除会员的影响范围'}, {task:'删除会员会费记录'}, {task:'不要删除会员，只看一下'}, {params:{memberId:'99'}},
    {beforeReadId:undefined}, {shId:'102'}, {op:undefined,path:'/admin/user/deleteMember',method:'POST',params:{memberId:'99'}}])
    await blocked({...member,...patch});
  assert.equal(approvals.length,0);
  await blocked(member);
  assert.match(approvals[0], /会员资格.*42/);
  allow = true;
  await run(member);
  await assert.rejects(() => run(member));
  assert.equal(calls.filter(p=>p==='/admin/user/deleteMember').length,1);

  const fee = {op:'memberShip.delete',task:'删除会员会费记录',params:{membershipId:'70'},beforeReadId:await get('memberShip.list')};
  await blocked({...fee,params:{membershipId:'42'}});
  await blocked({...fee,beforeReadId:member.beforeReadId});
  await run(fee);
  assert.equal(calls.at(-1),'/admin/memberShip/delete');

  const project = {op:'declaration.update',params:{id:'75',deleted:true}};
  await blocked(project);
  await blocked({...project,task:'编辑项目申报',beforeReadId:await get('declaration.list')});
  const n = approvals.length;
  await run({...project,params:{id:'75',deleted:false,publishStatus:0}});
  assert.equal(approvals.length,n);
  await run({...project,task:'删除项目申报主题',beforeReadId:await get('declaration.list')});
  assert.equal(approvals.length,n+1);

  const field = {op:'form.delete',task:'删除个人字段池字段',params:{id:'51'},poolKey:'userPool',
    configReadId:await get('chamberConfig.formConfig'),beforeReadId:await get('form.pageWithAnswer',{formId:'25'})};
  for (const patch of [{poolKey:'companyPool'}, {task:'删除单位字段池字段'}, {task:'删除字段池字段'},
    {configReadId:member.beforeReadId}, {params:{id:'52'}}, {params:{id:'11'}}, {poolKey:undefined,formId:'25'}])
    await blocked({...field,...patch});
  await run(field);
  assert.equal(calls.at(-1),'/admin/form/delete');

  const article = {op:'infoApp.article.batchDelete',task:'批量删除文章',params:{articleIds:['10','12']},
    beforeReadId:await get('infoApp.article.list_2')};
  for (const patch of [{task:'删除文章'}, {params:{articleIds:['10','10']}}, {params:{articleIds:['10','42']}},
    {beforeReadId:member.beforeReadId}]) await blocked({...article,...patch});
  await run(article);
  assert.equal(calls.at(-1),'/admin/infoApp/article/batchDelete');

  const cert = {op:'cert.issueMemberCert',task:'颁发会员证书',params:{memberCertId:'55'},
    beforeReadId:await get('cert.searchMemberCerts',{page:1,size:10})};
  await blocked({...cert,params:{memberCertId:'56'}});
  await blocked({...cert,task:'批量颁发会员证书'});
  await blocked({...cert,op:'cert.deleteMemberCerts',task:'批量删除会员证书',params:{ids:'55,57'}});
  await run(cert);
  assert.equal(calls.at(-1),'/admin/cert/issueMemberCert');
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
      keepFooter: true,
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

test('C1 C5: WeChat selects one working Python 3 command on Windows and MacBook', async () => {
  for (const [platform, available, expected] of [
    ['win32', 'python', ['python']],
    ['win32', 'py', ['python', 'py']],
    ['win32', 'python3', ['python', 'py', 'python3']],
    ['darwin', 'python3', ['python3']],
    ['darwin', 'python', ['python3', 'python']],
    ['darwin', '/opt/homebrew/bin/python3', ['python3', 'python', '/opt/homebrew/bin/python3']],
    ['darwin', '/usr/local/bin/python3', ['python3', 'python', '/opt/homebrew/bin/python3', '/usr/local/bin/python3']],
  ]) {
    const calls = [];
    const runFile = async (cmd, args, options) => {
      calls.push({ cmd, args, options });
      if (cmd === available) return { stdout: args.includes('-c') ? 'python3-ready\r\n' : '已完成' };
      if (cmd === 'python') return { stdout: 'Python 2.7' };
      if (cmd === 'python3') return { stdout: 'missing-dependencies' };
      throw Object.assign(Error('unavailable'), { code: 'ENOENT' });
    };
    const wf = createWorkflowService({ ledger: {}, platform, runFile });
    const args = ['--use-existing-links', '--project-dir', '微信 文章 & 图片', '--cookie=fixture-cookie'];
    const result = await wf.run({ name: 'workflow.wechat.crawl', params: { args } });
    assert.deepEqual(result, { ok: true, output: '已完成' });
    const launch = calls.pop();
    assert.deepEqual(calls.map(c => c.cmd), expected);
    for (const probe of calls) {
      assert.ok(probe.args.includes('-c'));
      assert.equal(probe.args.includes('--cookie=fixture-cookie'), false);
      assert.equal(probe.options.env.XHY_MEDIA_TOKEN, undefined);
      assert.equal(probe.options.env.WECHAT_MP_COOKIE, undefined);
      assert.equal(probe.options.windowsHide, true);
      assert.ok(probe.options.timeout > 0 && probe.options.timeout < 300000);
    }
    assert.equal(launch.cmd, available);
    assert.deepEqual(launch.args, [...(available === 'py' ? ['-3'] : []), '-B', '-X', 'utf8',
      path.join(ROOT, 'wechat-article', 'scripts', 'run_wechat_mp_article_crawl.py'), ...args]);
    assert.deepEqual(calls.at(-1).args.slice(0, -2), launch.args.slice(0, -args.length - 1));
    assert.equal(launch.options.env.PYTHONUTF8, '1');
    assert.equal(launch.options.env.PYTHONIOENCODING, 'utf-8');
    assert.equal(launch.options.cwd, ROOT);
    assert.equal(launch.options.windowsHide, true);
    assert.equal(launch.options.timeout, 300000);
  }
});

test('C1 C4 C6: missing Python, missing packages and cancellation stop before association or COS access', async () => {
  let sessions = 0;
  const http = { resolveConfirmedContext() { sessions++; } };
  const request = { name: 'wechat.crawl', params: { args: ['--push-articles', '--token', 'fixture-secret'] } };
  for (const platform of ['win32', 'darwin']) {
    const runFile = async () => { throw Error('fixture-secret'); };
    const wf = createWorkflowService({ ledger: {}, platform, http, runFile });
    await assert.rejects(wf.run(request), err => {
      assert.match(err.message, /未找到可用的 Python 3.*安装.*重启/);
      assert.ok(err.message.includes(platform === 'win32' ? 'py -3' : 'python3'));
      assert.ok(!err.message.includes('fixture-secret'));
      return true;
    });
  }
  const missing = createWorkflowService({ ledger: {}, platform: 'win32', http,
    runFile: async cmd => ({ stdout: cmd === 'py' ? 'missing-dependencies' : '' }) });
  await assert.rejects(missing.run(request), /py -3 -m pip install -r .*requirements\.txt/);
  const controller = new AbortController();
  let probes = 0;
  const cancelled = createWorkflowService({ ledger: {}, http, runFile: async () => {
    probes++;
    controller.abort();
    throw controller.signal.reason;
  } });
  await assert.rejects(cancelled.run({ ...request, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(probes, 1);
  assert.equal(sessions, 0);
});

test('C4 C5 C6 C12: WeChat binds COS to the confirmed association and never relaunches after a script error', async () => {
  const target = { shId: '806', branchId: '0', adminId: '1001' };
  const session = { token: 'fixture-session' };
  const calls = [], uploads = [], auth = [];
  const http = {
    async resolveConfirmedContext(identity) {
      assert.deepEqual(identity, { ...target, service: 'admin' });
      return { target, session };
    },
    async dispatchRaw(request) {
      auth.push(request);
      return { data: { key: 'shy/' + (auth.length === 1 ? '806' : '807') + '/a.jpg',
        credentials: { tmpSecretId: 'id', tmpSecretKey: 'key', sessionToken: 'fixture-sts' } } };
    },
  };
  class COS {
    putObject(req, done) {
      uploads.push(req.Key);
      req.Body.resume();
      done(null, { statusCode: 200 });
    }
  }
  const runFile = async (cmd, args, { env }) => {
    calls.push(cmd);
    if (args.includes('-c')) return { stdout: 'python3-ready' };
    assert.deepEqual(args.slice(-2), ['--shid', '806']);
    const url = 'http://127.0.0.1:' + env.XHY_MEDIA_PORT + '/a.jpg';
    const post = authorization => fetch(url, { method: 'POST', headers: { authorization }, body: 'image' });
    assert.equal((await post('invalid')).status, 403);
    assert.equal(await (await post(env.XHY_MEDIA_TOKEN)).text(), 'https://file.xiehuiyi.com/shy/806/a.jpg');
    assert.equal((await post(env.XHY_MEDIA_TOKEN)).status, 502);
    throw Object.assign(Error('fixture-secret'), { stderr: '迁移中断 ' + env.XHY_MEDIA_TOKEN + ' fixture-secret' });
  };
  const wf = createWorkflowService({ ledger: {}, platform: 'win32', http, COS, runFile });
  await assert.rejects(wf.run({ name: 'wechat.crawl', params: { shId: '806', args: ['--upload-cos', '--shid=807'] } }), /协会编号不一致/);
  await assert.rejects(wf.run({ name: 'wechat.crawl', params: { args: ['--push-articles', '--shid', '806', '--shid=807'] } }), /唯一的目标协会/);
  assert.equal(calls.length, 0);
  await assert.rejects(wf.run({ name: 'wechat.crawl', defaultAssociation: target,
    params: { args: ['--push-articles', '--app-key=fixture-secret'] } }),
    { message: '微信文章抓取失败：迁移中断 [REDACTED] [REDACTED]' });
  assert.deepEqual(calls, ['python', 'python']);
  assert.deepEqual(uploads, ['shy/806/a.jpg']);
  assert.equal(auth.length, 2);
  assert.ok(auth.every(r => r.session === session && r.routePath === '/cos/authV2'));
});

test('C1: installed Python runs the bundled WeChat entry point on a local Chinese path with spaces', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '微信 文章-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'wechat_articles.json'), JSON.stringify([{ title: '测试', content: '正文' }]));
  const workflows = createWorkflowService({ ledger: {} });
  const tool = createXhyTools({ workflows, catalog: createCatalogIndex() }).find(t => t.name === 'xhy_workflow');
  const result = await tool.execute({ name: 'workflow.wechat.crawl', params: { args: ['--project-dir', dir, '--use-existing-articles'] } });
  assert.match(result.output, /微信 文章-/);
  assert.match(result.output, /article_records: 1/);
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

test('C1, C4, C5, C13: discovery surfaces frontendUsage status, current/related alternatives, and never substitutes unrelated operations', async () => {
  const catalog = createCatalogIndex();
  const [find] = createXhyTools({ catalog });
  const compact = async (query, opts = {}) => JSON.parse(await find.execute({ query, includeDetails: true, ...opts }));

  for (const [query, expected, notePattern] of [
    ['新增专家资料', 'expert.save', /formPages/],
    ['修改专家资料', 'expert.save', /formPages/],
    ['新增专家', 'expert.save', /formPages/],
    ['修改专家', 'expert.save', /formPages/],
    ['编辑专家信息', 'expert.save', /formPages/],
    ['调整商会指南排序', 'infoApp.category.move', /categoryId/],
    ['商会指南排序', 'infoApp.category.move', /categoryId/],
    ['查询专家分类列表', 'classification.getList', /type=1/],
    ['查询专家分类', 'classification.getList', /type=1/],
    ['查询问卷题目各答案的占比', 'form.answerStat', /subjectType=7/],
    ['问卷答案占比', 'form.answerStat', /subjectType=7/],
    ['新增或修改流程用户组', 'process.saveGroupUser', /遗漏成员会被移除/],
    ['向流程用户组添加成员', 'process.saveGroupUser', /process\.groupDetail/],
    ['从流程用户组移除成员', 'process.saveGroupUser', /遗漏成员会被移除/],
    ['删除审批组成员', 'process.saveGroupUser', /process\.groupDetail/],
    ['修改审批组成员', 'process.saveGroupUser', /process\.groupDetail/],
    ['审批组添加成员', 'process.saveGroupUser', /process\.groupDetail/],
    ['导出项目的专家评审记录', 'declaration.expertCommentExport', /异步任务/],
    ['导出专家评审记录', 'declaration.expertCommentExport', /异步任务/],
    ['按抽取记录继续执行专家抽取', 'expertExtract.saveAndExtract', /抽签/],
    ['新增协会后台管理员账号', 'chamber_admin.updateAdmin', /userId/],
    ['修改协会后台管理员账号', 'chamber_admin.updateAdmin', /userId/],
    ['添加管理员账号', 'chamber_admin.updateAdmin', /userId/],
  ]) {
    const res = await compact(query);
    assert.equal(res.items[0]?.id, expected, query);
    assert.match(res.note || '', notePattern, query);
  }
  assert.equal((await compact('按抽取记录继续执行专家抽取')).scope.intent, undefined);
  assert.equal((await compact('从流程用户组移除成员')).items[0].writeCheck?.source, 'process.groupDetail');

  const details = JSON.parse(await find.execute({ ops: ['expert.create', 'process.removeGroupUser', 'roleResource.resources', 'file.manage.list'] }));
  assert.deepEqual(details.items.map(i => i.id), ['expert.create', 'process.removeGroupUser', 'roleResource.resources', 'file.manage.list']);
  assert.equal(details.items[0].evidence.frontendUsage.status, 'definition-only');
  assert.ok(details.items[0].hints.some(h => h.includes('expert.save')));
  assert.ok(details.items[2].hints.some(h => h.includes('相近功能') && h.includes('role.resourceList')));
  assert.ok(details.items[3].hints.some(h => h.includes('reachable')));

  for (const [query, id, status, relatedOp] of [
    ['查询后台角色可分配的权限资源列表', 'roleResource.resources', 'reachable', 'role.resourceList'],
    ['修改会员资料', 'user.update', 'definition-only', 'user.manage.updatePersonInfo'],
    ['查询会员关联用户列表', 'user.memberUsers', 'detached', 'user.getMemberUsers'],
    ['批量提交从业人员的审核结果', 'practitioner.batchAuditPractitioner', 'untriggered', 'practitioner.auditPractitioner'],
  ]) {
    const res = await compact(query);
    assert.equal(res.items.length, 1, query);
    assert.equal(res.items[0].id, id, query);
    assert.equal(res.items[0].frontendUsage.status, status, query);
    assert.equal(res.items[0].frontendUsage.alternative.relation, 'related', query);
    assert.ok(res.items[0].frontendUsage.alternative.ops.includes(relatedOp), query);
    assert.doesNotMatch(res.items[0].usage, /xhy_(?:read|write)/, query);
  }

  for (const [query, id, status] of [
    ['查看重要文件列表', 'file.manage.list', 'reachable'],
    ['删除执业岗位', 'practitioner.deleteRegistrationType', 'reachable'],
    ['查询问卷题目的分值配置', 'questionnaire.scoreConfig', 'untriggered'],
    ['查看问卷题目分值', 'questionnaire.scoreConfig', 'untriggered'],
    ['修改题目分值', 'questionnaire.updateScoreConfig', 'untriggered'],
    ['发起分账账户提现', 'mallBook.withdrawals', 'detached'],
    ['查询生日祝福短信是否开启自动发送', 'sms.autoSendIsOnOrOff', 'import-only'],
    ['查询商家入驻申请列表', 'adminBenefit.providerApplyList', 'definition-only'],
  ]) {
    const res = await compact(query);
    assert.equal(res.items.length, 1, query);
    assert.equal(res.items[0].id, id, query);
    assert.equal(res.items[0].frontendUsage.status, status, query);
    assert.doesNotMatch(res.items[0].usage, /xhy_(?:read|write)/, query);
  }
  assert.ok((await compact('查看重要文件列表')).items[0].pages.includes('平台版块/重要文件'));
  assert.match(await find.execute({ query: '查询后台角色可分配的权限资源列表' }), /前端核对：reachable.*相近功能：role\.resourceList/);

  for (const query of ['查看修改专家的影响', '查看从流程用户组移除成员的影响', '检查查询问卷题目的分值配置的影响范围']) {
    const res = await compact(query);
    assert.equal(res.scope.intent, 'read', query);
    assert.ok(res.items.length > 0, query);
    assert.ok(res.items.every(item => item.effect === 'read' && !item.usage.includes('xhy_write')), query);
  }
});

test('C4, C5: process.saveGroupUser requires matching process.groupDetail receipt and confirmation when updating an existing group', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [], approvals = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async url => {
      const parsed = new URL(url);
      calls.push(parsed.pathname);
      if (parsed.pathname === '/admin/process/groupDetail') {
        const id = parsed.searchParams.get('id');
        return Response.json({
          errno: 0,
          data: { id, groupName: '初审组', groupUserList: [{ userId: '1' }, { userId: '2' }, { userId: '3' }] },
        });
      }
      if (parsed.pathname === '/admin/infoApp/homeSlide/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (Number(body.slideType) === 0 && !body.articleId) {
          return Response.json({ errno: 401, errmsg: '小程序轮播必须传 articleId' });
        }
        return Response.json({ errno: 0, data: 301 });
      }
      if (parsed.pathname === '/admin/declaration/expert/score/category/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.declarationId || !body.name) {
          return Response.json({ errno: 401, errmsg: 'declarationId 和 name 不能为空' });
        }
        return Response.json({ errno: 0, data: { id: '501' } });
      }
      return Response.json({ errno: 0, data: true });
    },
  });
  for (const shId of ['101', '102']) {
    runtime.credStore.saveAdminSession({ shId, branchId: '0', adminId: '88', chamberName: shId + '协会', token: 'test-admin', version: '5.10.0' });
  }
  let allow = false;
  const [, read, write] = createXhyTools({
    ...runtime,
    requestApproval: async ({ reason }) => {
      approvals.push(reason);
      return allow ? 'allowed-once' : 'denied';
    },
  });
  const exec = { agent: { id: 'group-guard' }, callId: 'group-check' };
  const get = async (op, params = {}, shId = '101') => (await read.execute({ op, params, shId }, exec)).readReceiptId;
  const run = args => write.execute({ shId: '101', op: 'process.saveGroupUser', ...args }, exec);
  const blocked = async args => {
    const n = calls.length;
    await assert.rejects(() => run(args), { code: 'WRITE_TARGET_UNVERIFIED' });
    assert.equal(calls.length, n);
  };

  await blocked({ task: '从审批组移除成员', params: { groupName: '新审批组', users: [{ userId: '1' }] } });
  await blocked({ task: '把李四加进初审流程组', params: { groupName: '初审流程组', users: [{ userId: '1' }] } });
  await blocked({ task: '新增流程用户组', params: { groupName: '新审批组', users: [{ id: '1' }] } });
  const created = await run({ task: '新增流程用户组', params: { groupName: '新审批组', users: [{ userId: '1' }] } });
  assert.equal(created.ok, true);
  assert.equal(approvals.length, 0);

  const detail12 = await get('process.groupDetail', { id: '12' }, '101');
  const detail99 = await get('process.groupDetail', { id: '99' }, '101');
  const detailOtherChamber = await get('process.groupDetail', { id: '12' }, '102');
  const wrongOpReceipt = await get('process.userGroupList', {}, '101');
  const update = {
    task: '从审批组移除成员',
    params: { groupId: '12', groupName: '初审组', users: [{ userId: '1' }] },
    beforeReadId: detail12,
  };
  for (const patch of [
    { beforeReadId: undefined },
    { beforeReadId: detail99 },
    { beforeReadId: detailOtherChamber },
    { beforeReadId: wrongOpReceipt },
    { task: undefined },
    { task: '查看从审批组移除成员的影响' },
    { task: '删除会员' },
    { params: { groupId: '12', groupName: '初审组', users: 'not-array' } },
    { params: { groupId: '12', groupName: '初审组', users: [{ id: '1' }] } },
  ]) {
    await blocked({ ...update, ...patch });
  }
  assert.equal(approvals.length, 0);

  await blocked(update);
  assert.match(approvals[0], /审批组 12（原组员 3 人，本次提交 1 人，将移除 2 名原组员）/);

  allow = true;
  const updated = await run(update);
  assert.equal(updated.ok, true);
  assert.equal(calls.filter(p => p === '/admin/process/saveGroupUser').length, 2);

  // C4, C5: stale groupDetail receipt is invalidated after write and cannot be reused for a second mutation.
  await blocked({ ...update, params: { groupId: '12', groupName: '初审组', users: [{ userId: '1' }, { userId: '4' }] }, idempotencyKey: 'reuse-stale-12' });

  // C4: colloquial "把李四加进初审流程组" shares intent verbs with discovery and succeeds with a fresh receipt + userId.
  const freshAdd = await get('process.groupDetail', { id: '12' }, '101');
  const added = await run({
    task: '把李四加进初审流程组',
    params: { groupId: '12', groupName: '初审流程组', users: [{ userId: '1' }, { userId: '2' }, { userId: '3' }, { userId: '4' }] },
    beforeReadId: freshAdd,
    idempotencyKey: 'add-lisi-12',
  });
  assert.equal(added.ok, true);

  const freshClear = await get('process.groupDetail', { id: '12' }, '101');
  await run({ ...update, beforeReadId: freshClear, params: { groupId: '12', groupName: '初审组', users: [] }, idempotencyKey: 'clear-group-12' });
  assert.match(approvals.at(-1), /将清空全部原组员/);
});

test('C13: catalog uses source-verified effects and summaries and ignores misleading Java comments in discovery', async () => {
  const catalog = createCatalogIndex();
  const find = createXhyTools({ catalog }).find(tool => tool.name === 'xhy_find');
  const compact = async query => JSON.parse(await find.execute({ query, includeDetails: true, limit: 3 }));

  for (const id of [
    'activity.auditList',
    'chamber.payInfo',
    'memberDepartApplyType.chosenAbleFields',
    'memberDepartApplyType.getDescribe',
    'paySetting.detail',
    'receiptMessage.getSendUserInfos',
    'form.getFormFieldAuditList',
  ]) {
    assert.equal(catalog.lookup({ op: id }).effect, 'read', id);
  }
  for (const id of ['declaration.getApplyDocByDeclarationRecordId', 'declaration.getExpertReviewApplyDoc']) {
    assert.equal(catalog.lookup({ op: id }).effect, 'write', id);
  }
  assert.match(catalog.lookup({ op: 'stat.memberFeeResults' }).summary, /人数.*非会费金额/);
  assert.match(catalog.lookup({ op: 'activity_user.increase' }).summary, /报名记录/);
  assert.match(catalog.lookup({ op: 'cert.getMemberCertsByCertId' }).summary, /待颁发/);
  assert.match(catalog.lookup({ op: 'form.answerStat' }).summary, /问卷/);
  assert.match(catalog.lookup({ op: 'chamberConfig.phoneListConfig' }).summary, /通讯录/);

  const voteList = await compact('现场表决列表');
  assert.equal(voteList.items[0]?.id, 'activity.live.voteList');
  assert.ok(!voteList.items.some(i => i.id === 'activity.live.voteCode'));

  const articleAudit = await compact('文章审核列表分页查询');
  assert.equal(articleAudit.items[0]?.id, 'infoApp.article.auditList');
  assert.ok(!articleAudit.items.some(i => i.id === 'activity.auditList'));

  const scoreRes = await compact('查看专家评审打分结果');
  assert.equal(scoreRes.items[0]?.id, 'declaration.expert.scoreAnswerList');
});

test('C1, C4, C5, C10, C13: colloquial support queries resolve accurate operations without filler or workflow hijack', async () => {
  const catalog = createCatalogIndex();
  const find = createXhyTools({ catalog }).find(tool => tool.name === 'xhy_find');
  const compact = async query => JSON.parse(await find.execute({ query, includeDetails: true, limit: 3 }));

  for (const [query, expectedId, forbiddenIds = []] of [
    ['查一下昨天发的短信内容', 'sms.record_list', ['sms.batch_resend']],
    ['查一下这个会员交过几次会费', 'memberShip.list', ['task.noticeSingle']],
    ['查看某个人提交的入会申请详情', 'user_apply_config.getAnswerDetail', ['memberDepartApply.detail']],
    ['看看有哪些证书还没发出去', 'cert.searchMemberCerts', ['declaration.form.mappingOptions']],
    ['统计一下这个问卷大家选了什么', 'form.answerStat', ['workflow.member.stats', 'workflow.member.reconcile']],
    ['查看专家评审打分结果', 'declaration.expert.scoreAnswerList', []],
    ['查询这个活动的签到记录', 'signUp.checkRecord', []],
  ]) {
    const res = await compact(query);
    assert.equal(res.scope.intent, 'read', query);
    assert.equal(res.items[0]?.id, expectedId, query);
    assert.ok(res.items.every(item => (item.effect === 'read' || item.frontendUsage) && !item.usage.includes('xhy_write')), query);
    for (const bad of forbiddenIds) assert.ok(!res.items.some(item => item.id === bad), `${query} should not return ${bad}`);
  }

  for (const [query, expectedId, forbiddenIds = []] of [
    ['帮我把这个人设为协会管理员', 'chamber_admin.updateAdmin', ['workflow.article.convert', 'user.manage.changeCompanyAdmin']],
    ['取消这个人的管理员权限', 'chamber_admin.updateAdmin', ['signUp.importAdminRemark', 'user.manage.changeCompanyAdmin']],
    ['帮我给某个活动取消报名', 'signUp.cancelRequest', []],
    ['怎么关闭活动报名', 'signUp.updateSignInfo', []],
    ['帮我删除一个活动收费项', 'signUp.updateFeeOnline', ['fee.deleteFee', 'form.deletePage', 'supplyDemand.delete']],
    ['帮我修改官网页头Logo大小', 'workflow.site.local_preview', ['infoApp.web.updateHeadSetting']],
    // C18: locate the public footer workflow rather than a home module.
    ['帮我设计官网自定义页脚', 'workflow.site.local_preview', ['infoApp.web.addModule', 'infoApp.web.updateFootSetting']],
    ['把这篇文章发到官网首页轮播', 'infoApp.web.addArticleToViewCarousel', ['infoApp.web.addModule']],
    ['把这篇文章从小程序首页轮播撤下来', 'infoApp.homeSlide.online', ['infoApp.web.addModule', 'infoApp.homeSlide.add']],
    ['帮我改一下这个专家的手机号', 'expert.updateSingleFieldAns', ['workflow.member.reconcile']],
    ['把李四加进初审流程组', 'process.saveGroupUser', []],
    ['给协会新录一个专家', 'expert.save', ['expertApplyType.saveDocTemplate']],
    ['给某个会员补录一笔会费', 'memberShip.add', ['task.noticeSingle']],
    ['帮我改一下某个会员的职务', 'user.batchTransferMember', ['task.noticeSingle', 'job._id_.update']],
    ['把某个会员从A分会转到B分会', 'user.batchTransferMember', ['task.noticeSingle']],
    ['帮我把会员名单按等级导出来', 'user.getUserListForExport', []],
    ['如何还原刚刚改坏的官网配置', 'workflow.snapshot.restore', []],
  ]) {
    const res = await compact(query);
    assert.equal(res.items[0]?.id, expectedId, query);
    for (const bad of forbiddenIds) assert.ok(!res.items.some(item => item.id === bad), `${query} should not return ${bad}`);
  }

  const exportJoin = await compact('帮我把待审核的入会申请导出来');
  assert.ok(exportJoin.items.some(item => item.id === 'apply_user.export'));
  assert.ok(!exportJoin.items.some(item => item.id === 'memberDepartApply.exportWord'));
});

test('C10: direct xhy_write to website public settings or modules is blocked while workflow.snapshot.restore remains allowed', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async url => {
      const parsed = new URL(url);
      calls.push(parsed.pathname);
      if (parsed.pathname === '/admin/infoApp/web/headSetting') {
        return Response.json({ errno: 0, data: { siteId: '1133', bgColor: '#ffffff', logoHeight: 40 } });
      }
      if (parsed.pathname === '/admin/infoApp/homeSlide/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (Number(body.slideType) === 0 && !body.articleId) {
          return Response.json({ errno: 401, errmsg: '小程序轮播必须传 articleId' });
        }
        return Response.json({ errno: 0, data: 301 });
      }
      if (parsed.pathname === '/admin/declaration/expert/score/category/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.declarationId || !body.name) {
          return Response.json({ errno: 401, errmsg: 'declarationId 和 name 不能为空' });
        }
        return Response.json({ errno: 0, data: { id: '501' } });
      }
      return Response.json({ errno: 0, data: true });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '测试协会', token: 'test-admin', version: '5.10.0' });
  const [find, , write, , workflow] = createXhyTools({
    ...runtime,
    requestApproval: async () => 'allowed-once',
  });
  const exec = { agent: { id: 'c10-guard' }, callId: 'c10-check' };

  const headDetail = JSON.parse(await find.execute({ ops: ['infoApp.web.updateHeadSetting'] })).items[0];
  assert.ok(headDetail.hints.some(h => h.includes('workflow.site.local_preview')));
  assert.equal(headDetail.writeCheck?.scope, 'site_preview');

  const headCompact = JSON.parse(await find.execute({ query: '更新官网全局配置', includeDetails: true, limit: 1 })).items[0];
  assert.equal(headCompact.id, 'infoApp.web.updateGlobalSetting');
  assert.match(headCompact.usage, /workflow\.site\.local_preview/);

  for (const op of [
    'infoApp.web.saveNavBars',
    'infoApp.web.updateGlobalSetting',
    'infoApp.web.updateHeadSetting',
    'infoApp.web.updateFootSetting',
    'infoApp.web.addModule',
    'infoApp.web.updateModule',
    'infoApp.web.deleteModule',
  ]) {
    await assert.rejects(
      () => write.execute({ shId: '101', op, params: { shId: '101', siteId: '1133' } }, exec),
      { code: 'LOCAL_PREVIEW_REQUIRED' },
      op,
    );
  }
  await assert.rejects(
    () => write.execute({
      shId: '101',
      path: '/infoApp/web/updateHeadSetting',
      method: 'POST',
      params: { shId: '101', siteId: '1133', logoHeight: 52 },
    }, exec),
    { code: 'LOCAL_PREVIEW_REQUIRED' },
  );
  assert.equal(calls.length, 0);

  const { snapshotId } = runtime.ledger.saveSnapshot({
    opId: 'infoApp.web.updateHeadSetting',
    method: 'POST',
    routePath: '/infoApp/web/updateHeadSetting',
    encoding: 'json',
    target: { service: 'admin', shId: '101', branchId: '0', adminId: '88' },
    beforeData: { shId: '101', siteId: '1133', bgColor: '#ffffff', logoHeight: 40 },
    snapshotRequest: { op: 'infoApp.web.headSetting', params: { shId: '101', siteId: '1133' } },
  });
  const restored = await workflow.execute({ name: 'workflow.snapshot.restore', params: { snapshotId } }, exec);
  assert.equal(restored.ok, true);
  assert.ok(calls.includes('/admin/infoApp/web/updateHeadSetting'));
});

test('C4, C5, C10, C13: adversarial execution guards protect field pool negation, admin identity, C10 snapshot restore, carousel channel, and periodical.getDetail read', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [], approvals = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async url => {
      const parsed = new URL(url);
      calls.push(parsed.pathname);
      if (parsed.pathname === '/admin/chamberConfig/formConfig') {
        return Response.json({
          errno: 0,
          data: { memberPool: '10', userPool: '20', companyPool: '30', personalMemberForm: '40', companyMemberForm: '50' },
        });
      }
      if (parsed.pathname === '/admin/form/pageWithAnswer') {
        const fid = parsed.searchParams.get('formId');
        const fields = fid === '10'
          ? [{ id: '101', formId: '10', name: '手机号', fixed: false }]
          : [{ id: '401', formId: '40', refId: '101', name: '手机号', fixed: false }];
        return Response.json({ errno: 0, data: [{ pageFieldAnswers: [{ fields }] }] });
      }
      if (parsed.pathname === '/admin/chamber_admin/adminList') {
        return Response.json({ errno: 0, data: [{ userId: '808', username: '张三', isAdmin: 1 }] });
      }
      if (parsed.pathname === '/admin/chamber_admin/adminList') {
        return Response.json({ errno: 0, data: { list: [{ userId: '809', username: '张三', isAdmin: 1 }] } });
      }
      if (parsed.pathname === '/admin/user/manage/getPersonList') {
        return Response.json({ errno: 0, data: { list: [{ userId: '809', username: '李四' }] } });
      }
      if (parsed.pathname === '/admin/periodical/getDetail') {
        return Response.json({ errno: 0, data: { id: '99', title: '2026会刊' } });
      }
      if (parsed.pathname === '/admin/infoApp/homeSlide/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (Number(body.slideType) === 0 && !body.articleId) {
          return Response.json({ errno: 401, errmsg: '小程序轮播必须传 articleId' });
        }
        return Response.json({ errno: 0, data: 301 });
      }
      if (parsed.pathname === '/admin/declaration/expert/score/category/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.declarationId || !body.name) {
          return Response.json({ errno: 401, errmsg: 'declarationId 和 name 不能为空' });
        }
        return Response.json({ errno: 0, data: { id: '501' } });
      }
      return Response.json({ errno: 0, data: true });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '测试协会', token: 'test-admin', version: '5.10.0' });
  const [find, read, write, , workflow] = createXhyTools({
    ...runtime,
    requestApproval: async ({ reason }) => {
      approvals.push(reason);
      return 'allowed-once';
    },
  });
  const exec = { agent: { id: 'adv-guard' }, callId: 'adv-check' };

  // 1. C4: post-noun negation ("会员字段池别动") selects personalMemberForm, blocks source pool delete, allows business form delete.
  const fieldFind = JSON.parse(await find.execute({ query: '删除个人会员表单中的手机号，会员字段池别动', includeDetails: true, limit: 3 }));
  assert.equal(fieldFind.items[0]?.id, 'form.delete');
  assert.equal(fieldFind.fieldGuide?.formKey, 'personalMemberForm');

  const cfg = (await read.execute({ shId: '101', op: 'chamberConfig.formConfig' }, exec)).readReceiptId;
  const poolRead = (await read.execute({ shId: '101', op: 'form.pageWithAnswer', params: { formId: '10' } }, exec)).readReceiptId;
  const bizRead = (await read.execute({ shId: '101', op: 'form.pageWithAnswer', params: { formId: '40' } }, exec)).readReceiptId;
  const n0 = calls.length;
  await assert.rejects(
    () => write.execute({
      shId: '101', op: 'form.delete', task: '删除个人会员表单中的手机号，会员字段池别动',
      params: { id: '101' }, poolKey: 'memberPool', configReadId: cfg, beforeReadId: poolRead,
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, n0);

  const bizDel = await write.execute({
    shId: '101', op: 'form.delete', task: '删除个人会员表单中的手机号，会员字段池别动',
    params: { id: '401' }, formId: '40', configReadId: cfg, beforeReadId: bizRead,
  }, exec);
  assert.equal(bizDel.ok, true);
  assert.match(approvals.at(-1), /业务表单 40（不删除源字段池，来源 refId=101）/);
  // Consumed form receipt cannot be reused for another delete.
  await assert.rejects(
    () => write.execute({
      shId: '101', op: 'form.delete', task: '删除个人会员表单中的手机号，会员字段池别动',
      params: { id: '401' }, formId: '40', configReadId: cfg, beforeReadId: bizRead, idempotencyKey: 'reuse-form-receipt',
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );

  // 2. C4: company/enterprise/ambiguous admin phrasing cannot escalate via chamber_admin.updateAdmin.
  const personReceipt = (await read.execute({ shId: '101', op: 'user.manage.getPersonList', params: { keyword: '李四' } }, exec)).readReceiptId;
  const nAdmin = calls.length;
  for (const badTask of ['把张三设为这个单位的管理员', '把他设为企业的管理员', '把张三设为管理员']) {
    await assert.rejects(
      () => write.execute({
        shId: '101', op: 'chamber_admin.updateAdmin', task: badTask,
        params: { userId: '809', isAdmin: 1 }, beforeReadId: personReceipt,
      }, exec),
      { code: 'WRITE_TARGET_UNVERIFIED' },
      badTask,
    );
  }
  assert.equal(calls.length, nAdmin);
  const assocAdminOk = await write.execute({
    shId: '101', op: 'chamber_admin.updateAdmin', task: '帮我把这个人设为协会管理员',
    params: { userId: '809', isAdmin: 1 }, beforeReadId: personReceipt,
  }, exec);
  assert.equal(assocAdminOk.ok, true);
  assert.match(approvals.at(-1), /协会后台管理员 userId=809/);

  // 3. C10: move & updateModuleStatus are blocked directly, and snapshot restore cannot bypass C10 via unrelated snapshot or injected params.
  const nSite = calls.length;
  for (const op of ['infoApp.web.move', 'infoApp.web.updateModuleStatus']) {
    await assert.rejects(
      () => write.execute({ shId: '101', op, params: { shId: '101', siteId: '1133', id: '5' } }, exec),
      { code: 'LOCAL_PREVIEW_REQUIRED' },
      op,
    );
  }
  const unrelatedSnap = runtime.ledger.saveSnapshot({
    opId: 'memberFollow.add',
    method: 'POST',
    routePath: '/memberFollow/add',
    encoding: 'json',
    target: { service: 'admin', shId: '101', branchId: '0', adminId: '88' },
    beforeData: { id: '55', note: '旧跟进' },
  });
  await assert.rejects(
    () => workflow.execute({
      name: 'workflow.snapshot.restore',
      params: {
        snapshotId: unrelatedSnap.snapshotId,
        restorePath: '/infoApp/web/updateHeadSetting',
        restoreMethod: 'POST',
        restoreParams: { shId: '101', siteId: '1133', logoHeight: 88 },
      },
    }, exec),
    { code: 'LOCAL_PREVIEW_REQUIRED' },
  );
  const realHeadSnap = runtime.ledger.saveSnapshot({
    opId: 'infoApp.web.updateHeadSetting',
    method: 'POST',
    routePath: '/infoApp/web/updateHeadSetting',
    encoding: 'json',
    target: { service: 'admin', shId: '101', branchId: '0', adminId: '88' },
    beforeData: { shId: '101', siteId: '1133', logoHeight: 40 },
  });
  await assert.rejects(
    () => workflow.execute({
      name: 'workflow.snapshot.restore',
      params: {
        snapshotId: realHeadSnap.snapshotId,
        restoreParams: { shId: '101', siteId: '1133', logoHeight: 99 },
      },
    }, exec),
    { code: 'LOCAL_PREVIEW_REQUIRED' },
  );
  assert.equal(calls.length, nSite);

  // 4. C4: miniapp vs website carousel channels stay strictly separated.
  assert.equal(JSON.parse(await find.execute({ query: '把这篇文章放到小程序首页轮播', includeDetails: true })).items[0]?.id, 'infoApp.homeSlide.add');
  assert.equal(JSON.parse(await find.execute({ query: '把这篇文章发到官网首页轮播', includeDetails: true })).items[0]?.id, 'infoApp.web.addArticleToViewCarousel');
  assert.equal(JSON.parse(await find.execute({ query: '把这篇文章发到首页轮播', includeDetails: true })).scope.intent, 'read');

  // 5. C13: periodical.getDetail is verified read via constant-early-return deadWriteProof and executable with xhy_read.
  const periodical = runtime.catalog.lookup({ op: 'periodical.getDetail' });
  assert.equal(periodical.effect, 'read');
  assert.equal(periodical.evidence?.effectProof?.deadWriteProof?.kind, 'constant-early-return');
  assert.equal(periodical.evidence?.effectProof?.deadWriteProof?.bindings?.userId, -1);
  const readPer = await read.execute({ shId: '101', op: 'periodical.getDetail', params: { id: '99' } }, exec);
  assert.equal(readPer.data?.title, '2026会刊');
});

test('C4, C5, C10, C13: execution-layer guards block dynamic-form pool delete, conflicting identityList, negation fallbacks, action-direction bypass, concurrent group receipts, slideType mismatch, and allow preview-gated site order/status', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [], approvals = [];
  let releaseFirstApproval;
  let holdFirstGroupApproval = false;
  let siteMods = [
    { id: '200', parentId: '0', showType: 19, online: 1, sortOrder: 1, settings: { customerContent: '<div>A</div>' } },
    { id: '201', parentId: '0', showType: 19, online: 1, sortOrder: 2, settings: { customerContent: '<div>B</div>' } },
  ];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    launchBrowser: async () => ({ newContext: draftContext, async close() {} }),
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      calls.push(parsed.pathname);
      if (parsed.pathname === '/admin/chamberConfig/formConfig') {
        return Response.json({
          errno: 0,
          data: { memberPool: '10', userPool: '20', companyPool: '30', personalMemberForm: '40', companyMemberForm: '50' },
        });
      }
      if (parsed.pathname === '/admin/form/pageWithAnswer') {
        const fid = parsed.searchParams.get('formId');
        const fields = fid === '10'
          ? [{ id: '101', formId: '10', name: '手机号', fixed: false }]
          : fid === '20'
            ? [{ id: '201', formId: '20', name: '手机号', fixed: false }]
            : [{ id: '881', formId: String(fid), refId: '101', name: '手机号', fixed: false }];
        return Response.json({ errno: 0, data: [{ pageFieldAnswers: [{ fields }] }] });
      }
      if (parsed.pathname === '/admin/process/groupDetail') {
        return Response.json({
          errno: 0,
          data: { id: '12', groupName: '初审组', groupUserList: [{ userId: '1' }, { userId: '2' }] },
        });
      }
      if (parsed.pathname === '/admin/chamber_admin/adminList') {
        return Response.json({ errno: 0, data: { list: [{ userId: '809', username: '张三', isAdmin: 1 }] } });
      }
      if (parsed.pathname === '/admin/user/manage/getPersonList') {
        return Response.json({ errno: 0, data: { list: [{ userId: '809', username: '张三' }] } });
      }
      if (parsed.pathname === '/admin/user/manage/getCompanyList') {
        return Response.json({ errno: 0, data: { list: [{ id: '601', companyName: '示例单位' }] } });
      }
      if (parsed.pathname === '/admin/user_apply_config/applyTypes') {
        return Response.json({ errno: 0, data: [{ id: '1', name: '个人入会', formId: '888' }] });
      }
      if (parsed.pathname === '/admin/infoApp/web/domainSites') {
        return Response.json({ errno: 0, data: [{ id: '1133', name: '测试官网' }] });
      }
      if (parsed.pathname === '/admin/infoApp/web/globalSetting') return Response.json({ errno: 0, data: { themeWidth: 1200 } });
      if (parsed.pathname === '/admin/infoApp/web/headSetting') return Response.json({ errno: 0, data: { headHeight: 60 } });
      if (parsed.pathname === '/admin/infoApp/web/footSetting') return Response.json({ errno: 0, data: {} });
      if (parsed.pathname === '/admin/infoApp/web/navBars') return Response.json({ errno: 0, data: [] });
      if (parsed.pathname === '/admin/infoApp/web/getModules') {
        const pid = parsed.searchParams.get('parentId') ?? '0';
        return Response.json({ errno: 0, data: pid === '0' ? siteMods.map(m => ({ ...m })) : [] });
      }
      if (parsed.pathname === '/admin/infoApp/web/move') {
        const form = new URLSearchParams(String(init?.body || ''));
        const idStr = String(form.get('id'));
        const reqPos = Number(form.get('sortOrder'));
        const idx = siteMods.findIndex(m => String(m.id) === idStr);
        if (idx !== -1) {
          const [self] = siteMods.splice(idx, 1);
          const total = siteMods.length + 1;
          const pos = reqPos > total || reqPos <= 0 ? 1 : reqPos;
          siteMods.splice(pos - 1, 0, self);
          siteMods.forEach((m, i) => { m.sortOrder = i + 1; });
        }
        if (parsed.pathname === '/admin/infoApp/homeSlide/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (Number(body.slideType) === 0 && !body.articleId) {
          return Response.json({ errno: 401, errmsg: '小程序轮播必须传 articleId' });
        }
        return Response.json({ errno: 0, data: 301 });
      }
      if (parsed.pathname === '/admin/declaration/expert/score/category/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.declarationId || !body.name) {
          return Response.json({ errno: 401, errmsg: 'declarationId 和 name 不能为空' });
        }
        return Response.json({ errno: 0, data: { id: '501' } });
      }
      return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/infoApp/web/updateModuleStatus') {
        const form = new URLSearchParams(String(init?.body || ''));
        const hit = siteMods.find(m => String(m.id) === String(form.get('id')));
        if (hit) hit.online = hit.online === 1 ? 0 : 1;
        if (parsed.pathname === '/admin/infoApp/homeSlide/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (Number(body.slideType) === 0 && !body.articleId) {
          return Response.json({ errno: 401, errmsg: '小程序轮播必须传 articleId' });
        }
        return Response.json({ errno: 0, data: 301 });
      }
      if (parsed.pathname === '/admin/declaration/expert/score/category/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.declarationId || !body.name) {
          return Response.json({ errno: 401, errmsg: 'declarationId 和 name 不能为空' });
        }
        return Response.json({ errno: 0, data: { id: '501' } });
      }
      return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/infoApp/homeSlide/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (Number(body.slideType) === 0 && !body.articleId) {
          return Response.json({ errno: 401, errmsg: '小程序轮播必须传 articleId' });
        }
        return Response.json({ errno: 0, data: 301 });
      }
      if (parsed.pathname === '/admin/declaration/expert/score/category/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.declarationId || !body.name) {
          return Response.json({ errno: 401, errmsg: 'declarationId 和 name 不能为空' });
        }
        return Response.json({ errno: 0, data: { id: '501' } });
      }
      return Response.json({ errno: 0, data: true });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '测试协会', token: 'test-admin', version: '5.10.0' });
  runtime.credStore.saveMmsSession({ shId: '101', userId: '1001', memberId: '0', offerId: '0', companyId: '0', level: '0', token: 'mms-test-token', zToken: 'z-mms-test' });
  const [find, read, write, , workflow] = createXhyTools({
    ...runtime,
    requestApproval: async ({ reason }) => {
      approvals.push(reason);
      if (holdFirstGroupApproval) {
        holdFirstGroupApproval = false;
        await new Promise(resolve => { releaseFirstApproval = resolve; });
      }
      return 'allowed-once';
    },
  });
  const exec = { agent: { id: 'r2-adv' }, callId: 'r2-check' };

  // P1-1 (C4): dynamic business forms (join-apply, activity-signup) never delete source pools, and allow deleting their own dynamic formId row.
  const cfg = (await read.execute({ shId: '101', op: 'chamberConfig.formConfig' }, exec)).readReceiptId;
  const memberPoolRead = (await read.execute({ shId: '101', op: 'form.pageWithAnswer', params: { formId: '10' } }, exec)).readReceiptId;
  const userPoolRead = (await read.execute({ shId: '101', op: 'form.pageWithAnswer', params: { formId: '20' } }, exec)).readReceiptId;
  const nField = calls.length;
  await assert.rejects(
    () => write.execute({
      shId: '101', op: 'form.delete', task: '删除入会申请表单里来自会员字段池的手机号',
      params: { id: '101' }, poolKey: 'memberPool', configReadId: cfg, beforeReadId: memberPoolRead,
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({
      shId: '101', op: 'form.delete', task: '只删活动报名表单里的个人字段池手机号',
      params: { id: '201' }, poolKey: 'userPool', configReadId: cfg, beforeReadId: userPoolRead,
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nField);
  const applyTypesRead = (await read.execute({ shId: '101', op: 'user_apply_config.applyTypes' }, exec)).readReceiptId;
  const dynamicFormRead = (await read.execute({ shId: '101', op: 'form.pageWithAnswer', params: { formId: '888' } }, exec)).readReceiptId;
  const dynDel = await write.execute({
    shId: '101', op: 'form.delete', task: '删除入会申请表单里来自会员字段池的手机号',
    params: { id: '881' }, formId: '888', configReadId: cfg, formSourceReadId: applyTypesRead, poolReadId: memberPoolRead, beforeReadId: dynamicFormRead,
  }, exec);
  assert.equal(dynDel.ok, true);
  assert.match(approvals.at(-1), /业务表单 888（不删除源字段池，来源 memberPool refId=101）/);

  // P1-2 (C4): conflicting identityList vs top-level branchIds/adminRoleIds is rejected; consistent identityList displays effective permissions.
  const personRead = (await read.execute({ shId: '101', op: 'user.manage.getPersonList', params: { keyword: '张三' } }, exec)).readReceiptId;
  const nId = calls.length;
  await assert.rejects(
    () => write.execute({
      shId: '101', op: 'chamber_admin.updateAdmin', task: '把张三设为协会管理员，单位管理员别动',
      params: { userId: '809', isAdmin: 1, branchIds: [7], adminRoleIds: [33], identityList: [{ branchId: 8, adminRoleIds: [34] }] },
      beforeReadId: personRead,
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nId);
  const adminOk = await write.execute({
    shId: '101', op: 'chamber_admin.updateAdmin', task: '把张三设为协会管理员，单位管理员别动',
    params: { userId: '809', isAdmin: 1, identityList: [{ branchId: 8, adminRoleIds: [34] }] },
    beforeReadId: personRead,
  }, exec);
  assert.equal(adminOk.ok, true);
  assert.match(approvals.at(-1), /生效身份=\[分支8:角色34\]/);

  // P1-3 (C4, C5): fully negated instructions and company-admin revocations are blocked at execution layer; valid company admin change prompts approval.
  const personRead2 = (await read.execute({ shId: '101', op: 'user.manage.getPersonList', params: { keyword: '张三' } }, exec)).readReceiptId;
  const companyRead = (await read.execute({ shId: '101', op: 'user.manage.getCompanyList', params: { keyword: '示例单位' } }, exec)).readReceiptId;
  const groupReadNeg = (await read.execute({ shId: '101', op: 'process.groupDetail', params: { id: '12' } }, exec)).readReceiptId;
  const nNeg = calls.length;
  await assert.rejects(
    () => write.execute({ shId: '101', op: 'chamber_admin.updateAdmin', task: '不要把张三设为协会管理员', params: { userId: '809', isAdmin: 1 }, beforeReadId: personRead2 }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ shId: '101', op: 'process.saveGroupUser', task: '不要清空审批组成员', params: { groupId: '12', users: [] }, beforeReadId: groupReadNeg }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ shId: '101', op: 'user.manage.changeCompanyAdmin', task: '取消单位管理员权限', params: { companyId: '601', userId: '809' }, beforeReadId: companyRead }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ shId: '101', op: 'user.manage.changeCompanyAdmin', task: '把张三设为协会管理员，单位管理员别动', params: { companyId: '601', userId: '809' }, beforeReadId: companyRead }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nNeg);
  const compOk = await write.execute({
    shId: '101', op: 'user.manage.changeCompanyAdmin', task: '把张三设为这个单位的管理员',
    params: { companyId: '601', userId: '809' }, beforeReadId: companyRead, personReadId: personRead2,
  }, exec);
  assert.equal(compOk.ok, true);
  assert.match(approvals.at(-1), /单位管理员变更（单位 601「示例单位」，接任人 userId=809「张三」）/);

  // P1-4 (C4, C5): execution layer independently rejects action-direction & unmatched-route bypasses on ordinary writes.
  const nDir = calls.length;
  for (const [op, task, params] of [
    ['examination.exportUsers', '导入在线考试的报名人员', { examId: '1' }],
    ['declaration.noticeExpertComment', '帮我提交评审结果', { roundId: '1' }],
    ['declaration.expert.expertStatExport', '提交专家评审意见', { declareId: '1' }],
    ['mms.declaration.commit', '帮我提交项目申报的评审结果和评审意见', { recordId: '1' }],
  ]) {
    await assert.rejects(
      () => write.execute({ shId: '101', op, task, params }, exec),
      { code: 'WRITE_TARGET_UNVERIFIED' },
      `${op} with ${task}`,
    );
  }
  assert.equal(calls.length, nDir);

  // P1-5 (C4, C5): concurrent approval-group writes sharing a receipt or groupId are blocked before approval, and "新增审批组成员张三" without groupId is rejected.
  const nGrp = calls.length;
  await assert.rejects(
    () => write.execute({ shId: '101', op: 'process.saveGroupUser', task: '新增审批组成员张三', params: { groupName: '初审组', users: [{ userId: '3' }] } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nGrp);

  const sharedGroupReceipt = (await read.execute({ shId: '101', op: 'process.groupDetail', params: { id: '12' } }, exec)).readReceiptId;
  holdFirstGroupApproval = true;
  const firstWritePromise = write.execute({
    shId: '101', op: 'process.saveGroupUser', task: '把李四加进初审流程组',
    params: { groupId: '12', groupName: '初审组', users: [{ userId: '1' }, { userId: '2' }, { userId: '3' }] },
    beforeReadId: sharedGroupReceipt, idempotencyKey: 'conc-c',
  }, exec);
  await new Promise(resolve => setTimeout(resolve, 15));
  await assert.rejects(
    () => write.execute({
      shId: '101', op: 'process.saveGroupUser', task: '把王五加进初审流程组',
      params: { groupId: '12', groupName: '初审组', users: [{ userId: '1' }, { userId: '2' }, { userId: '4' }] },
      beforeReadId: sharedGroupReceipt, idempotencyKey: 'conc-d',
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  releaseFirstApproval();
  assert.equal((await firstWritePromise).ok, true);

  // P1-6 (C4): infoApp.homeSlide.add enforces slideType vs channel (0=miniapp home, 1=website home, 2=miniapp activity).
  const nSlide = calls.length;
  for (const bad of [
    { task: '把这篇文章放到小程序首页轮播', slideType: 1 },
    { task: '把这篇文章放到小程序首页轮播', slideType: 2 },
    { task: '把这篇文章放到官网首页轮播', slideType: 0 },
  ]) {
    await assert.rejects(
      () => write.execute({
        shId: '101', op: 'infoApp.homeSlide.add', task: bad.task,
        params: { shId: '101', slideImg: 'https://x/a.png', slideTitle: 'T', slideType: bad.slideType, publishStatus: 1 },
      }, exec),
      { code: 'WRITE_TARGET_UNVERIFIED' },
    );
  }
  assert.equal(calls.length, nSlide);
  const slideOk = await write.execute({
    shId: '101', op: 'infoApp.homeSlide.add', task: '把这篇文章放到小程序首页轮播',
    params: { shId: '101', slideImg: 'https://x/a.png', slideTitle: 'T', slideType: 0, articleId: '9001', publishStatus: 1 },
  }, exec);
  assert.equal(slideOk.ok, true);
  assert.match(approvals.at(-1), /小程序首页（slideType=0，articleId=9001）/);

  // P2-1 (C10): moduleOrder & moduleStatusChanges work cleanly via workflow.site.local_preview -> workflow.site.compose_apply.
  const preview = await workflow.execute({
    name: 'workflow.site.local_preview',
    params: {
      shId: '101', siteId: '1133', mode: 'upsert',
      moduleOrder: [{ id: '201', sortOrder: 1 }, { id: '200', sortOrder: 2 }],
      moduleStatusChanges: [{ id: '200', online: false }],
    },
  }, exec);
  assert.equal(preview.readyForReview, true);
  const applied = await workflow.execute({
    name: 'workflow.site.compose_apply',
    params: {
      shId: '101', siteId: '1133',
      localPreviewId: preview.localPreviewId,
      visualReview: '已看桌面和窄屏本地截图，模块201置顶、模块200已隐藏，无遮挡和裁切。',
    },
  }, exec);
  assert.equal(applied.ok, true);
  assert.equal(applied.verified, true);
  assert.ok(calls.includes('/admin/infoApp/web/move'));
  assert.ok(calls.includes('/admin/infoApp/web/updateModuleStatus'));

  // P2-2 (C13): declaration.getExpertsByRecordId formally records current alternative declaration.expert.getRoundsByRecordId.
  const expDetails = JSON.parse(await find.execute({ ops: ['declaration.getExpertsByRecordId'] })).items[0];
  assert.equal(expDetails.evidence?.frontendUsage?.alternative?.relation, 'current');
  assert.equal(expDetails.evidence?.frontendUsage?.alternative?.operations?.[0]?.id, 'declaration.expert.getRoundsByRecordId');
});

test('C4, C5, C10: Round-3 execution guards enforce dynamic-form source/refId proof, admin isAdmin=0 revocation, dual company/person receipts, cross-admin group locks and TRANSPORT_UNKNOWN invalidation, carousel slot matching, SortDragEnable preview/verification, compound-word negation, and declaration assign-group discovery', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [], approvals = [];
  let holdGroupApproval = false;
  let releaseGroupApproval;
  let failGroupTransportUnknown = false;
  let ignoreSiteMove = false;
  let siteMods = [
    { id: '200', parentId: '0', showType: 19, online: 1, sortOrder: 1, settings: { customerContent: '<div>M200</div>' } },
    { id: '201', parentId: '0', showType: 19, online: 1, sortOrder: 2, settings: { customerContent: '<div>M201</div>' } },
    { id: '202', parentId: '0', showType: 19, online: 1, sortOrder: 3, settings: { customerContent: '<div>M202</div>' } },
  ];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    launchBrowser: async () => ({ newContext: draftContext, async close() {} }),
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      calls.push(parsed.pathname);
      if (parsed.pathname === '/admin/chamberConfig/formConfig') {
        return Response.json({
          errno: 0,
          data: { memberPool: '10', userPool: '20', companyPool: '30', personalMemberForm: '40', companyMemberForm: '50' },
        });
      }
      if (parsed.pathname === '/admin/user_apply_config/applyTypes') {
        return Response.json({ errno: 0, data: [{ id: '1', name: '个人入会', formId: '888' }] });
      }
      if (parsed.pathname === '/admin/activity/555/detailV3') {
        return Response.json({ errno: 0, data: { id: '555', title: '年会活动', signUpInfo: { formId: '999' } } });
      }
      if (parsed.pathname === '/admin/form/pageWithAnswer') {
        const fid = parsed.searchParams.get('formId');
        const fields = fid === '10'
          ? [{ id: '101', formId: '10', name: '手机号', fixed: false }]
          : fid === '20'
            ? [{ id: '201', formId: '20', name: '手机号', fixed: false }]
            : fid === '50'
              ? [{ id: '501', formId: '50', refId: '101', name: '单位字段', fixed: false }]
              : fid === '888'
                ? [{ id: '881', formId: '888', refId: '101', name: '手机号', fixed: false }]
                : [
                  { id: '991', formId: '999', refId: '101', name: '手机号(来自会员池)', fixed: false },
                  { id: '992', formId: '999', refId: '201', name: '手机号(来自个人池)', fixed: false },
                ];
        return Response.json({ errno: 0, data: [{ pageFieldAnswers: [{ fields }] }] });
      }
      if (parsed.pathname === '/admin/chamber_admin/adminList') {
        return Response.json({ errno: 0, data: { list: [{ userId: '809', username: '张三', isAdmin: 1 }] } });
      }
      if (parsed.pathname === '/admin/user/manage/getPersonList') {
        return Response.json({ errno: 0, data: { list: [{ userId: '809', username: '张三' }] } });
      }
      if (parsed.pathname === '/admin/user/manage/getCompanyList') {
        return Response.json({ errno: 0, data: { list: [{ id: '601', companyName: '示例单位' }] } });
      }
      if (parsed.pathname === '/admin/process/groupDetail') {
        return Response.json({
          errno: 0,
          data: { id: '12', groupName: '初审组', groupUserList: [{ userId: '1' }, { userId: '2' }] },
        });
      }
      if (parsed.pathname === '/admin/process/saveGroupUser' && failGroupTransportUnknown) {
        failGroupTransportUnknown = false;
        throw new Error('socket hang up after write');
      }
      if (parsed.pathname === '/admin/infoApp/web/domainSites') {
        return Response.json({ errno: 0, data: [{ id: '1133', name: '测试官网' }] });
      }
      if (parsed.pathname === '/admin/infoApp/web/globalSetting') return Response.json({ errno: 0, data: { themeWidth: 1200 } });
      if (parsed.pathname === '/admin/infoApp/web/headSetting') return Response.json({ errno: 0, data: { headHeight: 60 } });
      if (parsed.pathname === '/admin/infoApp/web/footSetting') return Response.json({ errno: 0, data: {} });
      if (parsed.pathname === '/admin/infoApp/web/navBars') return Response.json({ errno: 0, data: [] });
      if (parsed.pathname === '/admin/infoApp/web/getModules') {
        const pid = parsed.searchParams.get('parentId') ?? '0';
        return Response.json({ errno: 0, data: pid === '0' ? siteMods.map(m => ({ ...m })) : [] });
      }
      if (parsed.pathname === '/admin/infoApp/web/move') {
        if (!ignoreSiteMove) {
          const form = new URLSearchParams(String(init?.body || ''));
          const idStr = String(form.get('id'));
          const reqPos = Number(form.get('sortOrder'));
          const idx = siteMods.findIndex(m => String(m.id) === idStr);
          if (idx !== -1) {
            const [self] = siteMods.splice(idx, 1);
            const total = siteMods.length + 1;
            const pos = reqPos > total || reqPos <= 0 ? 1 : reqPos;
            siteMods.splice(pos - 1, 0, self);
            siteMods.forEach((m, i) => { m.sortOrder = i + 1; });
          }
        }
        if (parsed.pathname === '/admin/infoApp/homeSlide/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (Number(body.slideType) === 0 && !body.articleId) {
          return Response.json({ errno: 401, errmsg: '小程序轮播必须传 articleId' });
        }
        return Response.json({ errno: 0, data: 301 });
      }
      if (parsed.pathname === '/admin/declaration/expert/score/category/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.declarationId || !body.name) {
          return Response.json({ errno: 401, errmsg: 'declarationId 和 name 不能为空' });
        }
        return Response.json({ errno: 0, data: { id: '501' } });
      }
      return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/infoApp/homeSlide/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (Number(body.slideType) === 0 && !body.articleId) {
          return Response.json({ errno: 401, errmsg: '小程序轮播必须传 articleId' });
        }
        return Response.json({ errno: 0, data: 301 });
      }
      if (parsed.pathname === '/admin/declaration/expert/score/category/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.declarationId || !body.name) {
          return Response.json({ errno: 401, errmsg: 'declarationId 和 name 不能为空' });
        }
        return Response.json({ errno: 0, data: { id: '501' } });
      }
      return Response.json({ errno: 0, data: true });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '测试协会', token: 'admin-88', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '1', adminId: '89', chamberName: '测试协会', token: 'admin-89', version: '5.10.0' });
  const [find, read, write, , workflow] = createXhyTools({
    ...runtime,
    requestApproval: async ({ reason }) => {
      approvals.push(reason);
      if (holdGroupApproval) {
        holdGroupApproval = false;
        await new Promise(resolve => { releaseGroupApproval = resolve; });
      }
      return 'allowed-once';
    },
  });
  const exec = { agent: { id: 'r3-adv' }, callId: 'r3-check' };
  const adminA = { shId: '101', branchId: '0', adminId: '88' };
  const adminB = { shId: '101', branchId: '1', adminId: '89' };

  // P1-1 (C4): "活动报名表" / "入会申请表单" block source pools, fixed forms, missing/wrong formSourceReadId, and mismatched poolReadId/refId.
  const findActForm = JSON.parse(await find.execute({ query: '从活动报名表删除个人字段池的手机号', includeDetails: true }));
  assert.equal(findActForm.items[0]?.id, 'form.delete');
  assert.equal(findActForm.fieldGuide?.formKey, undefined);
  const cfg = (await read.execute({ ...adminA, op: 'chamberConfig.formConfig' }, exec)).readReceiptId;
  const userPoolRead = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '20' } }, exec)).readReceiptId;
  const compFormRead = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '50' } }, exec)).readReceiptId;
  const actDetailRead = (await read.execute({ ...adminA, op: 'activity._id_.detailV3', path: '/activity/555/detailV3' }, exec)).readReceiptId;
  const applyTypesRead = (await read.execute({ ...adminA, op: 'user_apply_config.applyTypes' }, exec)).readReceiptId;
  const actFormRead = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '999' } }, exec)).readReceiptId;
  const applyFormRead = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '888' } }, exec)).readReceiptId;
  const nField = calls.length;
  // Block deleting userPool directly when task targets 活动报名表.
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.delete', task: '从活动报名表删除个人字段池的手机号', params: { id: '201' }, poolKey: 'userPool', configReadId: cfg, beforeReadId: userPoolRead }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // Block submitting fixed companyMemberForm (50) when task targets 入会申请表单.
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.delete', task: '删除入会申请表单字段', params: { id: '501' }, formId: '50', configReadId: cfg, beforeReadId: compFormRead }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // Block dynamic form delete without formSourceReadId or with wrong formSourceReadId.
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.delete', task: '从活动报名表删除个人字段池的手机号', params: { id: '992' }, formId: '999', configReadId: cfg, poolReadId: userPoolRead, beforeReadId: actFormRead }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.delete', task: '从活动报名表删除个人字段池的手机号', params: { id: '992' }, formId: '999', configReadId: cfg, formSourceReadId: applyTypesRead, poolReadId: userPoolRead, beforeReadId: actFormRead }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // Block deleting field 991 whose refId=101 belongs to memberPool when task specifies 个人字段池 (userPool).
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.delete', task: '从活动报名表删除个人字段池的手机号', params: { id: '991' }, formId: '999', configReadId: cfg, formSourceReadId: actDetailRead, poolReadId: userPoolRead, beforeReadId: actFormRead }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nField);
  // Succeed with verified activity detail formSourceReadId + userPool poolReadId matching refId=201.
  const actDelOk = await write.execute({
    ...adminA, op: 'form.delete', task: '从活动报名表删除个人字段池的手机号',
    params: { id: '992' }, formId: '999', configReadId: cfg, formSourceReadId: actDetailRead, poolReadId: userPoolRead, beforeReadId: actFormRead,
  }, exec);
  assert.equal(actDelOk.ok, true);
  assert.match(approvals.at(-1), /业务表单 999（不删除源字段池，来源 userPool refId=201）/);
  // Succeed on 入会申请表单字段 with user_apply_config.applyTypes formSourceReadId.
  const applyFormRead2 = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '888' } }, exec)).readReceiptId;
  const applyDelOk = await write.execute({
    ...adminA, op: 'form.delete', task: '删除入会申请表单字段',
    params: { id: '881' }, formId: '888', configReadId: cfg, formSourceReadId: applyTypesRead, beforeReadId: applyFormRead2,
  }, exec);
  assert.equal(applyDelOk.ok, true);
  assert.equal(applyFormRead.startsWith('rr_'), true);

  // P1-2 (C4): chamber_admin.updateAdmin treats ONLY isAdmin=0 on an existing adminList member as revocation; blocks { isAdmin: 1, deleted: true }, personList revoke, role params on revoke, and task/param direction mismatches.
  const personReadA = (await read.execute({ ...adminA, op: 'user.manage.getPersonList', params: { keyword: '张三' } }, exec)).readReceiptId;
  const adminListReadA = (await read.execute({ ...adminA, op: 'chamber_admin.adminList', params: {} }, exec)).readReceiptId;
  const nAdm = calls.length;
  for (const [task, params, rid] of [
    ['取消张三的协会管理员权限', { userId: '809', isAdmin: 1, deleted: true }, adminListReadA],
    ['取消张三的协会管理员权限', { userId: '809', deleted: true }, adminListReadA],
    ['取消张三的协会管理员权限', { userId: '809', isAdmin: 1 }, adminListReadA],
    ['取消张三的协会管理员权限', { userId: '809', isAdmin: 0, deleted: false }, adminListReadA],
    ['取消张三的协会管理员权限', { userId: '809', isAdmin: 0 }, personReadA],
    ['取消张三的协会管理员权限', { userId: '809', isAdmin: 0, adminRoleIds: [34] }, adminListReadA],
    ['把张三设为协会管理员', { userId: '809', isAdmin: 0 }, adminListReadA],
  ]) {
    await assert.rejects(
      () => write.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task, params, beforeReadId: rid }, exec),
      { code: 'WRITE_TARGET_UNVERIFIED' },
      `${task} ${JSON.stringify(params)}`,
    );
  }
  assert.equal(calls.length, nAdm);
  const revokeOk = await write.execute({
    ...adminA, op: 'chamber_admin.updateAdmin', task: '取消张三的协会管理员权限',
    params: { userId: '809', isAdmin: 0 }, beforeReadId: adminListReadA,
  }, exec);
  assert.equal(revokeOk.ok, true);
  assert.match(approvals.at(-1), /撤销协会后台管理员身份（isAdmin=0）/);

  // P1-3 (C4): user.manage.changeCompanyAdmin verifies BOTH companyId in getCompanyList and userId in personReadId.
  const compRead = (await read.execute({ ...adminA, op: 'user.manage.getCompanyList', params: { keyword: '示例单位' } }, exec)).readReceiptId;
  const personReadA2 = (await read.execute({ ...adminA, op: 'user.manage.getPersonList', params: { keyword: '张三' } }, exec)).readReceiptId;
  const nComp = calls.length;
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'user.manage.changeCompanyAdmin', task: '把张三设为单位管理员', params: { companyId: '602', userId: '831' }, beforeReadId: compRead, personReadId: personReadA2 }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'user.manage.changeCompanyAdmin', task: '把张三设为单位管理员', params: { companyId: '601', userId: '831' }, beforeReadId: compRead, personReadId: personReadA2 }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'user.manage.changeCompanyAdmin', task: '把张三设为单位管理员', params: { companyId: '601', userId: '809' }, beforeReadId: compRead }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nComp);
  const compAdminOk = await write.execute({
    ...adminA, op: 'user.manage.changeCompanyAdmin', task: '把张三设为单位管理员',
    params: { companyId: '601', userId: '809' }, beforeReadId: compRead, personReadId: personReadA2,
  }, exec);
  assert.equal(compAdminOk.ok, true);
  assert.match(approvals.at(-1), /单位 601「示例单位」，接任人 userId=809「张三」/);

  // P1-4 (C4, C5): cross-admin concurrency lock & cross-admin receipt invalidation on both completion and TRANSPORT_UNKNOWN.
  const grpReadA1 = (await read.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec)).readReceiptId;
  const grpReadB1 = (await read.execute({ ...adminB, op: 'process.groupDetail', params: { id: '12' } }, exec)).readReceiptId;
  // Read receipts remain strictly per-identity (Admin B cannot use Admin A's receipt).
  await assert.rejects(
    () => write.execute({ ...adminB, op: 'process.saveGroupUser', task: '把李四加进初审流程组', params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '3' }] }, beforeReadId: grpReadA1 }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // While Admin A awaits approval on group 12, Admin B in the same shId=101 is blocked on group 12.
  holdGroupApproval = true;
  const adminAWrite = write.execute({
    ...adminA, op: 'process.saveGroupUser', task: '把李四加进初审流程组',
    params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '3' }] },
    beforeReadId: grpReadA1, idempotencyKey: 'cross-admin-1',
  }, exec);
  await new Promise(resolve => setTimeout(resolve, 15));
  await assert.rejects(
    () => write.execute({
      ...adminB, op: 'process.saveGroupUser', task: '把王五加进初审流程组',
      params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '4' }] },
      beforeReadId: grpReadB1, idempotencyKey: 'cross-admin-2',
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  releaseGroupApproval();
  assert.equal((await adminAWrite).ok, true);
  // After Admin A completes, Admin B's stale pre-fetched grpReadB1 is invalidated.
  await assert.rejects(
    () => write.execute({
      ...adminB, op: 'process.saveGroupUser', task: '把王五加进初审流程组',
      params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '4' }] },
      beforeReadId: grpReadB1, idempotencyKey: 'cross-admin-3',
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // On TRANSPORT_UNKNOWN, ALL other pre-fetched receipts for (shId=101, groupId=12) across admins are ALSO invalidated.
  const grpReadA2 = (await read.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec)).readReceiptId;
  const grpReadB2 = (await read.execute({ ...adminB, op: 'process.groupDetail', params: { id: '12' } }, exec)).readReceiptId;
  failGroupTransportUnknown = true;
  await assert.rejects(
    () => write.execute({
      ...adminA, op: 'process.saveGroupUser', task: '把赵六加进初审流程组',
      params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '5' }] },
      beforeReadId: grpReadA2, idempotencyKey: 'cross-admin-unknown',
    }, exec),
    { code: 'TRANSPORT_UNKNOWN' },
  );
  const nAfterUnknown = calls.length;
  await assert.rejects(
    () => write.execute({
      ...adminB, op: 'process.saveGroupUser', task: '把孙七加进初审流程组',
      params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '6' }] },
      beforeReadId: grpReadB2, idempotencyKey: 'cross-admin-after-unknown',
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nAfterUnknown);

  // P1-5 (C4): carousel destination slot matching rejects slideType=2 on "把这篇活动新闻放到小程序首页轮播" and allows slideType=0.
  const nSlide = calls.length;
  for (const [task, slideType] of [
    ['把这篇活动新闻放到小程序首页轮播', 2],
    ['把这篇活动新闻放到小程序首页轮播', 1],
    ['把这篇文章放到小程序活动轮播', 0],
    ['把这篇文章放到小程序轮播', 0],
  ]) {
    await assert.rejects(
      () => write.execute({
        ...adminA, op: 'infoApp.homeSlide.add', task,
        params: { shId: '101', slideImg: 'https://x/a.png', slideTitle: '活动新闻', slideType, publishStatus: 1 },
      }, exec),
      { code: 'WRITE_TARGET_UNVERIFIED' },
      `${task} slideType=${slideType}`,
    );
  }
  assert.equal(calls.length, nSlide);
  const slideMiniHomeOk = await write.execute({
    ...adminA, op: 'infoApp.homeSlide.add', task: '把这篇活动新闻放到小程序首页轮播',
    params: { shId: '101', slideImg: 'https://x/a.png', slideTitle: '活动新闻', slideType: 0, articleId: '9001', publishStatus: 1 },
  }, exec);
  assert.equal(slideMiniHomeOk.ok, true);
  assert.match(approvals.at(-1), /小程序首页（slideType=0，articleId=9001）/);

  // P2-1 (C10): SortDragEnable simulation renders [202, 200, 201] in draft preview HTML and detects unmoved backend modules as verified=false.
  const previewUnmoved = await workflow.execute({
    name: 'workflow.site.local_preview',
    params: { ...adminA, siteId: '1133', mode: 'upsert', moduleOrder: [{ id: '202', sortOrder: 1 }] },
  }, exec);
  assert.equal(previewUnmoved.readyForReview, true);
  const draftHtml = fs.readFileSync(previewUnmoved.htmlPath, 'utf8');
  const idx202 = draftHtml.indexOf('data-draft="模块 202"');
  const idx200 = draftHtml.indexOf('data-draft="模块 200"');
  const idx201 = draftHtml.indexOf('data-draft="模块 201"');
  assert.ok(idx202 > 0 && idx200 > idx202 && idx201 > idx200, `expected preview order [202,200,201], got indices ${idx202}, ${idx200}, ${idx201}`);
  ignoreSiteMove = true;
  const unmovedApply = await workflow.execute({
    name: 'workflow.site.compose_apply',
    params: { ...adminA, siteId: '1133', localPreviewId: previewUnmoved.localPreviewId, visualReview: '已核对202置顶预览截图。' },
  }, exec);
  assert.equal(unmovedApply.ok, true);
  assert.equal(unmovedApply.orderVerified, false);
  assert.equal(unmovedApply.verified, false);
  ignoreSiteMove = false;
  const previewMoved = await workflow.execute({
    name: 'workflow.site.local_preview',
    params: { ...adminA, siteId: '1133', mode: 'upsert', moduleOrder: [{ id: '202', sortOrder: 1 }] },
  }, exec);
  const movedApply = await workflow.execute({
    name: 'workflow.site.compose_apply',
    params: { ...adminA, siteId: '1133', localPreviewId: previewMoved.localPreviewId, visualReview: '已核对202置顶预览截图，重新提交移动。', idempotencyKey: 'move-202-real' },
  }, exec);
  assert.equal(movedApply.ok, true);
  assert.equal(movedApply.orderVerified, true);
  assert.equal(movedApply.verified, true);
  assert.deepEqual(siteMods.map(m => m.id), ['202', '200', '201']);

  // P2-2 (C4): compound words containing "别" (类别/性别/级别) are NOT negated and allow write discovery & execution.
  const catAddFind = JSON.parse(await find.execute({ query: '新增专家评审打分类别', includeDetails: true }));
  assert.equal(catAddFind.items[0]?.id, 'declaration.expert.score.category.add');
  assert.notEqual(catAddFind.scope?.intent, 'read');
  const catAddRes = await write.execute({
    ...adminA, op: 'declaration.expert.score.category.add', task: '新增专家评审打分类别',
    params: { declarationId: '1', name: '技术指标' },
  }, exec);
  assert.equal(catAddRes.ok, true);

  // P2-3 (C4): declaration review-group assignment query ranks declaration.expert.getDeclareRecordsForAssign #1 instead of generic process groups.
  const assignFind = JSON.parse(await find.execute({ query: '分页查询已分配工作组的申报记录及评审组分配情况', includeDetails: true }));
  assert.equal(assignFind.items[0]?.id, 'declaration.expert.getDeclareRecordsForAssign');
});

test('C4, C5, C10, C13: Round-4 structural guards block cascading pool delete, deleteByFieldName pool spoof, cross-type signUp receipts, negation prefixes, admin reverse-escalation, memberId-as-userId, out-of-order stale reads, carousel online/view bypass, and verify mixed site create+move+offline preview', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [], approvals = [];
  let groupMembers = [{ userId: '1' }, { userId: '2' }];
  let holdDelayedGroupRead = false;
  let releaseDelayedGroupRead;
  let ignoreSiteMove = false;
  let nextModId = 203;
  let siteMods = [
    { id: '200', parentId: '0', showType: 19, online: 1, sortOrder: 1, settings: { customerContent: '<div>EXISTING_200</div>' } },
  ];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    launchBrowser: async () => ({ newContext: draftContext, async close() {} }),
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      calls.push(parsed.pathname);
      if (parsed.pathname === '/admin/chamberConfig/formConfig') {
        return Response.json({
          errno: 0,
          data: { memberPool: '10', userPool: '20', companyPool: '30', personalMemberForm: '40', companyMemberForm: '50' },
        });
      }
      if (parsed.pathname === '/admin/signUp/signUpInfoBySuId') {
        const suId = parsed.searchParams.get('suId');
        // XhySignUpInfo.type: 1=活动, 2=培训, 3=考试
        return Response.json({ errno: 0, data: suId === '200' ? { id: '200', type: 2, formId: '777' } : { id: '100', type: 1, formId: '999' } });
      }
      if (parsed.pathname === '/admin/questionnaire/questionnaireDetail') {
        return Response.json({ errno: 0, data: { id: '61', title: '满意度问卷', formId: '610' } });
      }
      if (parsed.pathname === '/admin/memberDepartApplyType/applyTypes') {
        return Response.json({ errno: 0, data: [{ id: '1', typeName: '个人会员', formId: '620' }] });
      }
      if (parsed.pathname === '/admin/form/pageWithAnswer') {
        const fid = parsed.searchParams.get('formId');
        const fields = fid === '10'
          ? [{ id: '101', formId: '10', pageId: '1001', fieldName: 'mobile', name: '手机号', fixed: false }]
          : fid === '20'
            ? [{ id: '201', formId: '20', pageId: '2001', fieldName: 'mobile', name: '手机号', fixed: false }]
            : fid === '40'
              ? [{ id: '401', formId: '40', pageId: '4001', fieldName: 'mobile', name: '手机号', refId: '101', fixed: false }]
              : fid === '610'
                ? [{ id: '611', formId: '610', pageId: '6101', fieldName: 'q1', name: '题目1', fixed: false }]
                : fid === '620'
                  ? [{ id: '621', formId: '620', pageId: '6201', fieldName: 'reason', name: '退会原因', fixed: false }]
                  : fid === '777'
                    ? [{ id: '771', formId: '777', pageId: '7701', fieldName: 'mobile', name: '手机号', refId: '201', fixed: false }]
                    : [{ id: '992', formId: '999', pageId: '9901', fieldName: 'mobile', name: '手机号', refId: '201', fixed: false }];
        return Response.json({ errno: 0, data: [{ id: fields[0].pageId, pageFieldAnswers: [{ fields }] }] });
      }
      if (parsed.pathname === '/admin/chamber_admin/adminList') {
        return Response.json({ errno: 0, data: { list: [{ userId: '809', username: '张三', isAdmin: 1 }] } });
      }
      if (parsed.pathname === '/admin/user/manage/getPersonList') {
        return Response.json({ errno: 0, data: { list: [{ userId: '809', username: '张三' }, { userId: '810', username: '非管理员李四' }] } });
      }
      if (parsed.pathname === '/admin/user/manage/getCompanyList') {
        return Response.json({ errno: 0, data: { list: [{ companyId: '601', companyName: '示例单位' }] } });
      }
      if (parsed.pathname === '/admin/user/memberList') {
        // Mirror MemberListItem.java#L67: id === memberId, userId can be null!
        return Response.json({ errno: 0, data: { count: 1, list: [{ id: '9001', memberId: '9001', userId: null, username: '无用户ID会员' }] } });
      }
      if (parsed.pathname === '/admin/user/findMemberUsers') {
        const t = Number(parsed.searchParams.get('type'));
        if (t === 2) return Response.json({ errno: 0, data: [{ id: '601', companyName: '示例单位' }] });
        return Response.json({ errno: 0, data: [{ id: '809', username: '张三', mobile: '13800000000' }] });
      }
      if (parsed.pathname === '/admin/process/groupDetail') {
        const snapshot = groupMembers.map(u => ({ ...u }));
        if (holdDelayedGroupRead) {
          holdDelayedGroupRead = false;
          await new Promise(resolve => { releaseDelayedGroupRead = resolve; });
        }
        return Response.json({ errno: 0, data: { id: '12', groupName: '初审组', groupUserList: snapshot } });
      }
      if (parsed.pathname === '/admin/process/saveGroupUser') {
        const body = JSON.parse(String(init?.body || '{}'));
        groupMembers = (body.users || []).map(u => ({ userId: String(u.userId) }));
        return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/infoApp/homeSlide/list') {
        const st = Number(parsed.searchParams.get('slideType') ?? 0);
        return Response.json({
          errno: 0,
          data: { list: st === 1 ? [{ id: '401', slideTitle: '官网大图', slideType: 1, publishStatus: 1 }] : [{ id: '301', slideTitle: '活动新闻', slideType: 0, publishStatus: 1 }] },
        });
      }
      if (parsed.pathname === '/admin/infoApp/homeSlide/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (Number(body.slideType) === 0 && !body.articleId) {
          return Response.json({ errno: 401, errmsg: '小程序轮播必须传 articleId' });
        }
        return Response.json({ errno: 0, data: 302 });
      }
      if (parsed.pathname === '/admin/infoApp/homeSlide/online') {
        return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/declaration/expert/score/category/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.declarationId || !body.name) {
          return Response.json({ errno: 401, errmsg: 'declarationId 和 name 不能为空' });
        }
        return Response.json({ errno: 0, data: { id: '502' } });
      }
      if (parsed.pathname === '/admin/infoApp/web/domainSites') return Response.json({ errno: 0, data: [{ id: '1133', name: '测试官网' }] });
      if (parsed.pathname === '/admin/infoApp/web/globalSetting') return Response.json({ errno: 0, data: { themeWidth: 1200 } });
      if (parsed.pathname === '/admin/infoApp/web/headSetting') return Response.json({ errno: 0, data: { headHeight: 60 } });
      if (parsed.pathname === '/admin/infoApp/web/footSetting') return Response.json({ errno: 0, data: {} });
      if (parsed.pathname === '/admin/infoApp/web/navBars') return Response.json({ errno: 0, data: [] });
      if (parsed.pathname === '/admin/infoApp/web/getModules') {
        const pid = parsed.searchParams.get('parentId') ?? '0';
        return Response.json({ errno: 0, data: pid === '0' ? siteMods.map(m => ({ ...m })) : [] });
      }
      if (parsed.pathname === '/admin/infoApp/web/addModule') {
        const body = JSON.parse(String(init?.body || '{}'));
        const created = { id: String(nextModId++), parentId: String(body.parentId ?? '0'), showType: Number(body.showType), online: 1, sortOrder: siteMods.length + 1, settings: body.settings || {} };
        siteMods.push(created);
        return Response.json({ errno: 0, data: { id: created.id } });
      }
      if (parsed.pathname === '/admin/infoApp/web/updateModule') {
        const body = JSON.parse(String(init?.body || '{}'));
        const hit = siteMods.find(m => String(m.id) === String(body.id));
        if (hit) hit.settings = body.settings || hit.settings;
        return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/infoApp/web/move') {
        if (!ignoreSiteMove) {
          const form = new URLSearchParams(String(init?.body || ''));
          const idStr = String(form.get('id'));
          const reqPos = Number(form.get('sortOrder'));
          const idx = siteMods.findIndex(m => String(m.id) === idStr);
          if (idx !== -1) {
            const [self] = siteMods.splice(idx, 1);
            const total = siteMods.length + 1;
            const pos = reqPos > total || reqPos <= 0 ? 1 : reqPos;
            siteMods.splice(pos - 1, 0, self);
            siteMods.forEach((m, i) => { m.sortOrder = i + 1; });
          }
        }
        return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/infoApp/web/updateModuleStatus') {
        const form = new URLSearchParams(String(init?.body || ''));
        const hit = siteMods.find(m => String(m.id) === String(form.get('id')));
        if (hit) hit.online = hit.online === 1 ? 0 : 1;
        return Response.json({ errno: 0, data: true });
      }
      return Response.json({ errno: 0, data: true });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '测试协会', token: 'admin-88', version: '5.10.0' });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '1', adminId: '89', chamberName: '测试协会', token: 'admin-89', version: '5.10.0' });
  const [find, read, write, , workflow] = createXhyTools({
    ...runtime,
    requestApproval: async ({ reason }) => { approvals.push(reason); return 'allowed-once'; },
  });
  const exec = { agent: { id: 'r4-adv' }, callId: 'r4-check' };
  const adminA = { shId: '101', branchId: '0', adminId: '88' };
  const adminB = { shId: '101', branchId: '1', adminId: '89' };

  // P1-1 (C4): cascading source-pool delete conflict, "个人会员表", cross-type signUp receipt, and form.deleteByFieldName guard.
  const cfg = (await read.execute({ ...adminA, op: 'chamberConfig.formConfig' }, exec)).readReceiptId;
  const memPoolR = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '10' } }, exec)).readReceiptId;
  const userPoolR = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '20' } }, exec)).readReceiptId;
  const perFormR = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '40' } }, exec)).readReceiptId;
  const trainSignUpR = (await read.execute({ ...adminA, op: 'signUp.signUpInfoBySuId', params: { suId: '200' } }, exec)).readReceiptId;
  const actSignUpR = (await read.execute({ ...adminA, op: 'signUp.signUpInfoBySuId', params: { suId: '100' } }, exec)).readReceiptId;
  const trainFormR = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '777' } }, exec)).readReceiptId;
  const actFormR = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '999' } }, exec)).readReceiptId;
  const nField = calls.length;
  // 1a. "删除会员字段池中的手机号，个人会员表单的手机号别动" -> blocked!
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.delete', task: '删除会员字段池中的手机号，个人会员表单的手机号别动', params: { id: '101' }, poolKey: 'memberPool', configReadId: cfg, beforeReadId: memPoolR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // 1b. "删除个人会员表中的会员字段池手机号" -> blocks deleting memberPool!
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.delete', task: '删除个人会员表中的会员字段池手机号', params: { id: '101' }, poolKey: 'memberPool', configReadId: cfg, beforeReadId: memPoolR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // 1c. Activity signup form rejects training signup receipt (type=2)!
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.delete', task: '从活动报名表删除个人字段池的手机号', params: { id: '771' }, formId: '777', configReadId: cfg, formSourceReadId: trainSignUpR, poolReadId: userPoolR, beforeReadId: trainFormR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // 1d. form.deleteByFieldName blocks memberPool formId AND missing receipts!
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.deleteByFieldName', task: '取消勾选个人会员表单里的手机号字段，不要动会员字段池', params: { formId: '10', pageId: '1001', fieldName: 'mobile' } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.deleteByFieldName', task: '取消勾选个人会员表单里的手机号字段，不要动会员字段池', params: { formId: '10', pageId: '1001', fieldName: 'mobile' }, configReadId: cfg, beforeReadId: memPoolR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nField);
  // Valid activity signup (type=1) & valid form.deleteByFieldName on personalMemberForm (40) succeed!
  assert.equal((await write.execute({ ...adminA, op: 'form.delete', task: '从活动报名表删除个人字段池的手机号', params: { id: '992' }, formId: '999', configReadId: cfg, formSourceReadId: actSignUpR, poolReadId: userPoolR, beforeReadId: actFormR }, exec)).ok, true);
  const perFormR2 = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '40' } }, exec)).readReceiptId;
  const uncheckOk = await write.execute({ ...adminA, op: 'form.deleteByFieldName', task: '取消勾选个人会员表单里的手机号字段，不要动会员字段池', params: { formId: '40', pageId: '4001', fieldName: 'mobile' }, configReadId: cfg, beforeReadId: perFormR2 }, exec);
  assert.equal(uncheckOk.ok, true);
  assert.match(approvals.at(-1), /业务表单 40 第 4001 页按字段名「mobile」取消勾选 1 行/);
  assert.equal(perFormR.startsWith('rr_'), true);

  // P2-1 (C4): questionnaire.questionnaireDetail AND memberDepartApplyType.applyTypes (via xhy_write receipt) work end-to-end!
  const qDetailR = (await read.execute({ ...adminA, op: 'questionnaire.questionnaireDetail', params: { shId: '101', id: '61' } }, exec)).readReceiptId;
  const qFormR = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '610' } }, exec)).readReceiptId;
  assert.equal((await write.execute({ ...adminA, op: 'form.delete', task: '删除问卷表单里的字段', params: { id: '611' }, formId: '610', configReadId: cfg, formSourceReadId: qDetailR, beforeReadId: qFormR }, exec)).ok, true);
  const departTypesRes = await write.execute({ ...adminA, op: 'memberDepartApplyType.applyTypes', params: {} }, exec);
  assert.equal(departTypesRes.ok, true);
  assert.ok(departTypesRes.readReceiptId?.startsWith('rr_'));
  const depFormR = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '620' } }, exec)).readReceiptId;
  assert.equal((await write.execute({ ...adminA, op: 'form.delete', task: '删除退会申请表里的字段', params: { id: '621' }, formId: '620', configReadId: cfg, formSourceReadId: departTypesRes.readReceiptId, beforeReadId: depFormR }, exec)).ok, true);

  // P1-2 (C4): "先别新增..." and "请不要新增..." are globally blocked as fully negated (0 HTTP calls, 0 approvals).
  const nNeg = calls.length;
  const aNeg = approvals.length;
  for (const negTask of ['先别新增专家评审打分类别', '请不要新增专家评审打分类别']) {
    await assert.rejects(
      () => write.execute({ ...adminA, op: 'declaration.expert.score.category.add', task: negTask, params: { declarationId: '1', name: '技术指标' } }, exec),
      { code: 'WRITE_TARGET_UNVERIFIED' },
      negTask,
    );
  }
  assert.equal(calls.length, nNeg);
  assert.equal(approvals.length, aNeg);

  // P1-3 (C4): admin grant/revoke direction, anti-addAdmin reverse escalation, memberList memberId vs userId, and user.findMemberUsers(type=0).
  const adminListR = (await read.execute({ ...adminA, op: 'chamber_admin.adminList', params: {} }, exec)).readReceiptId;
  const personListR = (await read.execute({ ...adminA, op: 'user.manage.getPersonList', params: { keyword: '李四' } }, exec)).readReceiptId;
  const compListR = (await read.execute({ ...adminA, op: 'user.manage.getCompanyList', params: { keyword: '示例单位' } }, exec)).readReceiptId;
  const memberListNullUidR = (await read.execute({ ...adminA, op: 'user.memberList', params: { keyword: '无用户ID' } }, exec)).readReceiptId;
  const findUsersType2R = (await read.execute({ ...adminA, op: 'user.findMemberUsers', params: { type: 2, searchText: '示例单位' } }, exec)).readReceiptId;
  const findUsersType0R = (await read.execute({ ...adminA, op: 'user.findMemberUsers', params: { type: 0, searchText: '张三' } }, exec)).readReceiptId;
  const nAdm = calls.length;
  await assert.rejects(() => write.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '将张三变成协会管理员', params: { userId: '809', isAdmin: 0 }, beforeReadId: adminListR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '撤销张三的协会管理员授权', params: { userId: '809', isAdmin: 1 }, beforeReadId: adminListR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '撤销李四的协会管理员授权', params: { userId: '810', isAdmin: 0, adminRoleIds: [34] }, beforeReadId: personListR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write.execute({ ...adminA, op: 'user.manage.changeCompanyAdmin', task: '把会员设为单位管理员', params: { companyId: '601', userId: '9001' }, beforeReadId: compListR, personReadId: memberListNullUidR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write.execute({ ...adminA, op: 'user.manage.changeCompanyAdmin', task: '把张三设为单位管理员', params: { companyId: '601', userId: '601' }, beforeReadId: compListR, personReadId: findUsersType2R }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  assert.equal(calls.length, nAdm);
  // Valid companyList.vue flow using user.findMemberUsers(type=0) succeeds!
  assert.equal((await write.execute({ ...adminA, op: 'user.manage.changeCompanyAdmin', task: '把张三设为单位管理员', params: { companyId: '601', userId: '809' }, beforeReadId: compListR, personReadId: findUsersType0R }, exec)).ok, true);

  // P1-4 (C4, C5): out-of-order stale read race (T1 read starts -> T2 write saves [1,2,3] -> T3 read returns [1,2] -> T4 write with stale T1 receipt BLOCKED!).
  holdDelayedGroupRead = true;
  const t1DelayedReadPromise = read.execute({ ...adminB, op: 'process.groupDetail', params: { id: '12' } }, exec);
  await new Promise(resolve => setTimeout(resolve, 15));
  const t2AdminARead = (await read.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec)).readReceiptId;
  assert.equal((await write.execute({
    ...adminA, op: 'process.saveGroupUser', task: '把成员3加进初审流程组',
    params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '3' }] },
    beforeReadId: t2AdminARead, idempotencyKey: 'race-t2',
  }, exec)).ok, true);
  releaseDelayedGroupRead();
  const t3StaleRead = await t1DelayedReadPromise;
  assert.deepEqual(t3StaleRead.data.groupUserList.map(u => u.userId), ['1', '2']);
  await assert.rejects(
    () => write.execute({
      ...adminB, op: 'process.saveGroupUser', task: '把成员4加进初审流程组',
      params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '4' }] },
      beforeReadId: t3StaleRead.readReceiptId, idempotencyKey: 'race-t4-stale',
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.deepEqual(groupMembers.map(u => u.userId), ['1', '2', '3']);
  const t5FreshRead = (await read.execute({ ...adminB, op: 'process.groupDetail', params: { id: '12' } }, exec)).readReceiptId;
  assert.equal((await write.execute({
    ...adminB, op: 'process.saveGroupUser', task: '把成员4加进初审流程组',
    params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '3' }, { userId: '4' }] },
    beforeReadId: t5FreshRead, idempotencyKey: 'race-t5-fresh',
  }, exec)).ok, true);
  assert.deepEqual(groupMembers.map(u => u.userId), ['1', '2', '3', '4']);

  // P1-5 (C4): carousel view-carousel redirect guard, mandatory articleId on slideType=0, and homeSlide.online receipt + direction + channel guard.
  const miniSlideListR = (await read.execute({ ...adminA, op: 'infoApp.homeSlide.list', params: { shId: '101', slideType: 0 } }, exec)).readReceiptId;
  const webSlideListR = (await read.execute({ ...adminA, op: 'infoApp.homeSlide.list', params: { shId: '101', slideType: 1 } }, exec)).readReceiptId;
  const nSlide = calls.length;
  await assert.rejects(() => write.execute({ ...adminA, op: 'infoApp.homeSlide.add', task: '把这篇文章同步到官网视图轮播', params: { shId: '101', slideImg: 'https://x/a.png', slideTitle: 'T', slideType: 1, publishStatus: 1 } }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write.execute({ ...adminA, op: 'infoApp.homeSlide.add', task: '把这篇活动新闻放到小程序首页轮播', params: { shId: '101', slideImg: 'https://x/a.png', slideTitle: 'T', slideType: 0, publishStatus: 1 } }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write.execute({ ...adminA, op: 'infoApp.homeSlide.online', task: '从小程序首页轮播撤下这篇文章', params: { id: '301', publishStatus: 0 } }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write.execute({ ...adminA, op: 'infoApp.homeSlide.online', task: '从小程序首页轮播撤下这篇文章', params: { id: '301', publishStatus: 1 }, beforeReadId: miniSlideListR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write.execute({ ...adminA, op: 'infoApp.homeSlide.online', task: '从小程序首页轮播撤下这篇文章', params: { id: '401', publishStatus: 0 }, beforeReadId: webSlideListR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  assert.equal(calls.length, nSlide);
  const slideOffOk = await write.execute({ ...adminA, op: 'infoApp.homeSlide.online', task: '从小程序首页轮播撤下这篇文章', params: { id: '301', publishStatus: 0 }, beforeReadId: miniSlideListR }, exec);
  assert.equal(slideOffOk.ok, true);
  assert.match(approvals.at(-1), /轮播图 301「活动新闻」（渠道=小程序首页，操作=下线（publishStatus=0））/);

  // P2-2 (C10): mixed create new module (203) + move existing (200->2) previews [203, 200] and verifies post-move order; edit+offline hides module in preview.
  const mixPreview = await workflow.execute({
    name: 'workflow.site.local_preview',
    params: {
      ...adminA, siteId: '1133', mode: 'upsert',
      modules: [{ slotKey: 'new-203', showType: 1, settings: { title: 'NEW_203' } }],
      moduleOrder: [{ id: '200', sortOrder: 2 }],
    },
  }, exec);
  assert.equal(mixPreview.readyForReview, true);
  const mixHtml = fs.readFileSync(mixPreview.htmlPath, 'utf8');
  assert.ok(mixHtml.indexOf('data-draft="new-203"') > 0 && mixHtml.indexOf('data-draft="模块 200"') > mixHtml.indexOf('data-draft="new-203"'));
  ignoreSiteMove = true;
  const unmovedMix = await workflow.execute({
    name: 'workflow.site.compose_apply',
    params: { ...adminA, siteId: '1133', localPreviewId: mixPreview.localPreviewId, visualReview: '核对混排顺序预览。' },
  }, exec);
  assert.equal(unmovedMix.ok, true);
  assert.equal(unmovedMix.orderVerified, false);
  assert.equal(unmovedMix.verified, false);
  // Reset siteMods to [200] and apply with real backend arrangeSort -> [204, 200] verified!
  siteMods = [{ id: '200', parentId: '0', showType: 19, online: 1, sortOrder: 1, settings: { customerContent: '<div>EXISTING_200</div>' } }];
  ignoreSiteMove = false;
  const mixPreview2 = await workflow.execute({
    name: 'workflow.site.local_preview',
    params: {
      ...adminA, siteId: '1133', mode: 'upsert',
      modules: [{ slotKey: 'new-203', showType: 1, settings: { title: 'NEW_203' } }],
      moduleOrder: [{ id: '200', sortOrder: 2 }],
    },
  }, exec);
  const movedMix = await workflow.execute({
    name: 'workflow.site.compose_apply',
    params: { ...adminA, siteId: '1133', localPreviewId: mixPreview2.localPreviewId, visualReview: '核对混排顺序预览并应用。', idempotencyKey: 'mix-move-ok' },
  }, exec);
  assert.equal(movedMix.ok, true);
  assert.equal(movedMix.orderVerified, true);
  assert.equal(movedMix.verified, true);
  assert.equal(siteMods.at(-1).id, '200');
  // Simultaneously edit module 200 AND set online: false -> hidden in draft preview without false "未能展示" warning!
  const editOffPreview = await workflow.execute({
    name: 'workflow.site.local_preview',
    params: {
      ...adminA, siteId: '1133', mode: 'upsert',
      modules: [{ slotKey: 'edit-200', id: '200', showType: 1, settings: { title: 'EDITED_HIDDEN_200' } }],
      moduleStatusChanges: [{ id: '200', online: false }],
    },
  }, exec);
  assert.equal(editOffPreview.readyForReview, true);
  const editOffHtml = fs.readFileSync(editOffPreview.htmlPath, 'utf8');
  assert.equal(editOffHtml.includes('EDITED_HIDDEN_200'), false);
  assert.equal((editOffPreview.problems || []).some(p => String(p).includes('edit-200')), false);
});

test('C4, C5, C10: Round-5 invariants enforce path-vs-param target equality, domain-location field guards, exact apply-field FormPageBo binding, compound-masked negation, partial branch vs full admin revoke, cross-instance stateDir epochs/locks, nested container parentSlotKey ordering, and userId/XhyUser.id contracts', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [], approvals = [];
  let groupMembers = [{ userId: '1' }, { userId: '2' }];
  let holdInst1Approval = false;
  let releaseInst1Approval;
  let ignoreSiteMove = false;
  let nextModId = 203;
  let siteMods = [
    { id: '200', parentId: '0', showType: 0, online: 1, sortOrder: 1, settings: {} },
    { id: '201', parentId: '200', showType: 19, online: 1, sortOrder: 1, settings: { customerContent: '<div>CHILD_201</div>' } },
  ];
  const makeFetcher = () => async (url, init) => {
    const parsed = new URL(url);
    calls.push(parsed.pathname);
    if (parsed.pathname === '/admin/chamberConfig/formConfig') {
      return Response.json({ errno: 0, data: { memberPool: '10', userPool: '20', companyPool: '30', personalMemberForm: '40', companyMemberForm: '50' } });
    }
    if (parsed.pathname === '/admin/form/pageWithAnswer') {
      const fid = parsed.searchParams.get('formId');
      const fields = fid === '10'
        ? [{ id: '101', formId: '10', name: '紧急联系人', fixed: false }]
        : [{ id: '201', formId: '20', name: '紧急联系人', fixed: false }];
      return Response.json({ errno: 0, data: [{ id: '1', pageFieldAnswers: [{ fields }] }] });
    }
    if (parsed.pathname === '/admin/expertApply/getExpertApplyFields') {
      return Response.json({ errno: 0, data: [{ id: '7001', formId: '70', pageName: '专家信息', pageFieldAnswers: [{ fields: [{ id: '7101', fieldName: 'expertTitle', name: '职称', fixed: false }] }] }] });
    }
    if (parsed.pathname === '/admin/memberOffer/getApplyFields') {
      return Response.json({ errno: 0, data: [{ id: '8001', formId: '80', pageName: '任职信息', pageFieldAnswers: [{ fields: [{ id: '8101', fieldName: 'offerRole', name: '拟任职务', fixed: false }] }] }] });
    }
    if (parsed.pathname === '/admin/chamber_admin/adminList') {
      return Response.json({ errno: 0, data: { list: [{ userId: '809', username: '张三', isAdmin: 1, identityList: [{ branchId: 0, adminRoleIds: [1] }, { branchId: 7, adminRoleIds: [33] }] }] } });
    }
    if (parsed.pathname === '/admin/chamber_admin/updateAdmin') {
      const body = JSON.parse(String(init?.body || '{}'));
      if (!body.userId) return Response.json({ errno: 456, errmsg: '参数错误！' });
      return Response.json({ errno: 0, data: true });
    }
    if (parsed.pathname === '/admin/user/manage/getCompanyList') {
      return Response.json({ errno: 0, data: { list: [{ companyId: '601', companyName: '示例单位' }] } });
    }
    if (parsed.pathname === '/admin/user/getMemberUsers') {
      // XhyUser list per MemberUserService.java#L124: primary user identifier is id
      return Response.json({ errno: 0, data: [{ id: '809', username: '代表人张三' }] });
    }
    if (parsed.pathname === '/admin/process/userGroupList') {
      const t = Number(parsed.searchParams.get('type'));
      return Response.json({ errno: 0, data: { list: t === 0 ? [{ id: '12', groupName: '初审组' }] : [], count: t === 0 ? 1 : 0 } });
    }
    if (parsed.pathname === '/admin/process/groupDetail') {
      return Response.json({ errno: 0, data: { id: '12', groupName: '初审组', groupUserList: groupMembers.map(u => ({ ...u })) } });
    }
    if (parsed.pathname === '/admin/process/saveGroupUser') {
      const body = JSON.parse(String(init?.body || '{}'));
      groupMembers = (body.users || []).map(u => ({ userId: String(u.userId) }));
      return Response.json({ errno: 0, data: true });
    }
    if (parsed.pathname === '/admin/infoApp/homeSlide/list') {
      return Response.json({ errno: 0, data: { list: [{ id: '555', slideTitle: '小程序大图', slideType: 0, publishStatus: 1 }] } });
    }
    if (parsed.pathname === '/admin/infoApp/homeSlide/add') {
      const body = JSON.parse(String(init?.body || '{}'));
      if (Number(body.slideType) === 0 && !body.articleId) return Response.json({ errno: 401, errmsg: 'badArgument' });
      return Response.json({ errno: 0, data: 557 });
    }
    if (parsed.pathname === '/admin/declaration/expert/score/category/add') {
      const body = JSON.parse(String(init?.body || '{}'));
      if (!body.declarationId || !body.name) return Response.json({ errno: 401, errmsg: 'badArgument' });
      return Response.json({ errno: 0, data: { id: '503' } });
    }
    if (parsed.pathname === '/admin/infoApp/web/domainSites') return Response.json({ errno: 0, data: [{ id: '1133', name: '测试官网' }] });
    if (parsed.pathname === '/admin/infoApp/web/globalSetting') return Response.json({ errno: 0, data: { themeWidth: 1200 } });
    if (parsed.pathname === '/admin/infoApp/web/headSetting') return Response.json({ errno: 0, data: { headHeight: 60 } });
    if (parsed.pathname === '/admin/infoApp/web/footSetting') return Response.json({ errno: 0, data: {} });
    if (parsed.pathname === '/admin/infoApp/web/navBars') return Response.json({ errno: 0, data: [] });
    if (parsed.pathname === '/admin/infoApp/web/getModules') {
      const pid = String(parsed.searchParams.get('parentId') ?? '0');
      return Response.json({ errno: 0, data: siteMods.filter(m => String(m.parentId) === pid).map(m => ({ ...m })) });
    }
    if (parsed.pathname === '/admin/infoApp/web/addModule') {
      const body = JSON.parse(String(init?.body || '{}'));
      const pid = String(body.parentId ?? '0');
      const siblings = siteMods.filter(m => String(m.parentId) === pid);
      const created = { id: String(nextModId++), parentId: pid, showType: Number(body.showType), online: 1, sortOrder: siblings.length + 1, settings: body.settings || {} };
      siteMods.push(created);
      return Response.json({ errno: 0, data: { id: created.id } });
    }
    if (parsed.pathname === '/admin/infoApp/web/move') {
      if (!ignoreSiteMove) {
        const form = new URLSearchParams(String(init?.body || ''));
        const idStr = String(form.get('id'));
        const reqPos = Number(form.get('sortOrder'));
        const targetMod = siteMods.find(m => String(m.id) === idStr);
        if (targetMod) {
          const pid = String(targetMod.parentId);
          const others = siteMods.filter(m => String(m.parentId) !== pid);
          const sibs = siteMods.filter(m => String(m.parentId) === pid);
          const idx = sibs.findIndex(m => String(m.id) === idStr);
          const [self] = sibs.splice(idx, 1);
          const total = sibs.length + 1;
          const pos = reqPos > total || reqPos <= 0 ? 1 : reqPos;
          sibs.splice(pos - 1, 0, self);
          sibs.forEach((m, i) => { m.sortOrder = i + 1; });
          siteMods = [...others, ...sibs];
        }
      }
      return Response.json({ errno: 0, data: true });
    }
    return Response.json({ errno: 0, data: true });
  };

  // Two independent plugin runtime instances sharing the same stateDir (simulating DSH + MCP).
  const rt1 = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, launchBrowser: async () => ({ newContext: draftContext, async close() {} }), fetcher: makeFetcher() });
  const rt2 = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, launchBrowser: async () => ({ newContext: draftContext, async close() {} }), fetcher: makeFetcher() });
  rt1.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '测试协会', token: 'admin-88', version: '5.10.0' });
  const [, read1, write1, , workflow1] = createXhyTools({
    ...rt1,
    requestApproval: async ({ reason }) => {
      approvals.push(reason);
      if (holdInst1Approval) {
        holdInst1Approval = false;
        await new Promise(resolve => { releaseInst1Approval = resolve; });
      }
      return 'allowed-once';
    },
  });
  const [, read2, write2] = createXhyTools({
    ...rt2,
    requestApproval: async ({ reason }) => { approvals.push(reason); return 'allowed-once'; },
  });
  const exec = { agent: { id: 'r5-adv' }, callId: 'r5-check' };
  const adminA = { shId: '101', branchId: '0', adminId: '88' };

  // P1-1 (C4): carousel delete path-vs-param mismatch (556 vs 555), soft-offline vs permanent-delete, "取消展示" online block, and "官网新闻放到小程序首页轮播" slideType=1 block.
  const slideListR = (await read1.execute({ ...adminA, op: 'infoApp.homeSlide.list', params: { shId: '101', slideType: 0 } }, exec)).readReceiptId;
  const nSlide = calls.length;
  await assert.rejects(
    () => write1.execute({ ...adminA, op: 'infoApp.homeSlide._id_.delete', path: '/infoApp/homeSlide/556/delete', task: '删除小程序首页轮播图', params: { id: '555' }, beforeReadId: slideListR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write1.execute({ ...adminA, op: 'infoApp.homeSlide._id_.delete', path: '/infoApp/homeSlide/555/delete', task: '从小程序首页轮播撤下这篇文章', params: { id: '555' }, beforeReadId: slideListR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write1.execute({ ...adminA, op: 'infoApp.homeSlide.online', task: '取消展示小程序首页轮播文章', params: { id: '555', publishStatus: 1 }, beforeReadId: slideListR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write1.execute({ ...adminA, op: 'infoApp.homeSlide.add', task: '把这篇官网新闻放到小程序首页轮播', params: { shId: '101', slideImg: 'https://x/a.png', slideTitle: '官网新闻', slideType: 1, publishStatus: 1 } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nSlide);
  assert.equal((await write1.execute({ ...adminA, op: 'infoApp.homeSlide.add', task: '把这篇官网新闻放到小程序首页轮播', params: { shId: '101', slideImg: 'https://x/a.png', slideTitle: '官网新闻', slideType: 0, articleId: '9001', publishStatus: 1 } }, exec)).ok, true);
  const slideListR2 = (await read1.execute({ ...adminA, op: 'infoApp.homeSlide.list', params: { shId: '101', slideType: 0 } }, exec)).readReceiptId;
  assert.equal((await write1.execute({ ...adminA, op: 'infoApp.homeSlide.online', task: '取消展示小程序首页轮播文章', params: { id: '555', publishStatus: 0 }, beforeReadId: slideListR2 }, exec)).ok, true);
  const slideListR3 = (await read1.execute({ ...adminA, op: 'infoApp.homeSlide.list', params: { shId: '101', slideType: 0 } }, exec)).readReceiptId;
  assert.equal((await write1.execute({ ...adminA, op: 'infoApp.homeSlide._id_.delete', path: '/infoApp/homeSlide/555/delete', task: '删除小程序首页轮播图', params: { id: '555' }, beforeReadId: slideListR3 }, exec)).ok, true);
  assert.match(approvals.at(-1), /轮播图 555「小程序大图」.*操作=删除/);

  // P1-2 (C4): "只从活动报名里..." / "只从入会申请里..." block source pools; form.deleteApplyField blocks cross-business receipts and page.id.
  const cfg = (await read1.execute({ ...adminA, op: 'chamberConfig.formConfig' }, exec)).readReceiptId;
  const memPoolR = (await read1.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '10' } }, exec)).readReceiptId;
  const userPoolR = (await read1.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '20' } }, exec)).readReceiptId;
  const expFieldsR = (await read1.execute({ ...adminA, op: 'expertApply.getExpertApplyFields', params: {} }, exec)).readReceiptId;
  const offFieldsR = (await read1.execute({ ...adminA, op: 'memberOffer.getApplyFields', params: {} }, exec)).readReceiptId;
  const nFld = calls.length;
  await assert.rejects(() => write1.execute({ ...adminA, op: 'form.delete', task: '只从活动报名里移除个人字段池的紧急联系人', params: { id: '201' }, poolKey: 'userPool', configReadId: cfg, beforeReadId: userPoolR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write1.execute({ ...adminA, op: 'form.delete', task: '只从入会申请里删除会员字段池的紧急联系人', params: { id: '101' }, poolKey: 'memberPool', configReadId: cfg, beforeReadId: memPoolR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write1.execute({ ...adminA, op: 'form.deleteApplyField', task: '删除专家申请字段', params: { id: '8101' }, beforeReadId: offFieldsR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write1.execute({ ...adminA, op: 'form.deleteApplyField', task: '删除任职申请字段', params: { id: '7101' }, beforeReadId: expFieldsR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write1.execute({ ...adminA, op: 'form.deleteApplyField', task: '删除专家申请字段', params: { id: '7001' }, beforeReadId: expFieldsR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  assert.equal(calls.length, nFld);
  assert.equal((await write1.execute({ ...adminA, op: 'form.deleteApplyField', task: '删除专家申请字段', params: { id: '7101' }, beforeReadId: expFieldsR }, exec)).ok, true);

  // P1-3 (C4): time/context prefixes before "别" or "不要" ("这次别新增...", "今天别新增...", "今天不要新增...") are blocked without prefix blacklists.
  const nNeg = calls.length;
  const aNeg = approvals.length;
  for (const negTask of ['这次别新增专家评审打分类别', '今天别新增专家评审打分类别', '今天不要新增专家评审打分类别']) {
    await assert.rejects(
      () => write1.execute({ ...adminA, op: 'declaration.expert.score.category.add', task: negTask, params: { declarationId: '1', name: '技术指标' } }, exec),
      { code: 'WRITE_TARGET_UNVERIFIED' },
      negTask,
    );
  }
  assert.equal(calls.length, nNeg);
  assert.equal(approvals.length, aNeg);

  // P1-4 & P2-2 (C4): partial branch admin removal blocks isAdmin=0 and allows remaining identityList; updateAdmin requires userId (blocks id-only); user.getMemberUsers accepts XhyUser.id.
  const adminListR = (await read1.execute({ ...adminA, op: 'chamber_admin.adminList', params: {} }, exec)).readReceiptId;
  const compListR = (await read1.execute({ ...adminA, op: 'user.manage.getCompanyList', params: {} }, exec)).readReceiptId;
  const memberUsersR = (await read1.execute({ ...adminA, op: 'user.getMemberUsers', params: { memberId: '100' } }, exec)).readReceiptId;
  const nAdm = calls.length;
  await assert.rejects(() => write1.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '只撤销张三的分会管理员权限，总会管理员权限保留', params: { userId: '809', isAdmin: 0 }, beforeReadId: adminListR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  await assert.rejects(() => write1.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '把张三设为协会管理员', params: { id: '809', isAdmin: 1, identityList: [{ branchId: 0, adminRoleIds: [1] }] }, beforeReadId: adminListR }, exec), { code: 'WRITE_TARGET_UNVERIFIED' });
  assert.equal(calls.length, nAdm);
  const partialOk = await write1.execute({
    ...adminA, op: 'chamber_admin.updateAdmin', task: '只撤销张三的分会管理员权限，总会管理员权限保留',
    params: { userId: '809', isAdmin: 1, identityList: [{ branchId: 0, adminRoleIds: [1] }] }, beforeReadId: adminListR,
  }, exec);
  assert.equal(partialOk.ok, true);
  assert.match(approvals.at(-1), /移除部分身份后生效身份=\[分支0:角色1\]/);
  const getMemberUsersOk = await write1.execute({
    ...adminA, op: 'user.manage.changeCompanyAdmin', task: '把代表人张三设为单位管理员',
    params: { companyId: '601', userId: '809' }, beforeReadId: compListR, personReadId: memberUsersR,
  }, exec);
  assert.equal(getMemberUsersOk.ok, true);

  // P1-5 (C4, C5): cross-instance concurrency lock AND persisted mutation epochs prevent rt1 and rt2 sharing stateDir from overwriting group members.
  const grpR1 = (await read1.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec)).readReceiptId;
  const grpR2 = (await read2.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec)).readReceiptId;
  holdInst1Approval = true;
  const inst1Promise = write1.execute({
    ...adminA, op: 'process.saveGroupUser', task: '把成员3加进初审流程组',
    params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '3' }] },
    beforeReadId: grpR1, idempotencyKey: 'xinst-1',
  }, exec);
  await new Promise(resolve => setTimeout(resolve, 15));
  await assert.rejects(
    () => write2.execute({
      ...adminA, op: 'process.saveGroupUser', task: '把成员4加进初审流程组',
      params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '4' }] },
      beforeReadId: grpR2, idempotencyKey: 'xinst-2-conc',
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  releaseInst1Approval();
  assert.equal((await inst1Promise).ok, true);
  // After inst1 finishes, inst2's pre-fetched grpR2 is STILL blocked by persisted stateDir mutation epoch!
  await assert.rejects(
    () => write2.execute({
      ...adminA, op: 'process.saveGroupUser', task: '把成员4加进初审流程组',
      params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '4' }] },
      beforeReadId: grpR2, idempotencyKey: 'xinst-2-stale',
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.deepEqual(groupMembers.map(u => u.userId), ['1', '2', '3']);
  const grpR2Fresh = (await read2.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec)).readReceiptId;
  assert.equal((await write2.execute({
    ...adminA, op: 'process.saveGroupUser', task: '把成员4加进初审流程组',
    params: { groupId: '12', users: [{ userId: '1' }, { userId: '2' }, { userId: '3' }, { userId: '4' }] },
    beforeReadId: grpR2Fresh, idempotencyKey: 'xinst-2-fresh',
  }, exec)).ok, true);
  assert.deepEqual(groupMembers.map(u => u.userId), ['1', '2', '3', '4']);

  // P2-1 (C10): nested existing container (id=200, slotKey=row-200) + new child via parentSlotKey + move existing child 201->2 previews [new-203, 201] and verifies post-move order!
  const nestedPreview = await workflow1.execute({
    name: 'workflow.site.local_preview',
    params: {
      ...adminA, siteId: '1133', mode: 'upsert',
      modules: [
        { slotKey: 'row-200', id: '200', showType: 0, settings: {} },
        { slotKey: 'new-203', parentSlotKey: 'row-200', showType: 1, settings: { title: 'NEW_CHILD_203' } },
      ],
      moduleOrder: [{ id: '201', sortOrder: 2 }],
    },
  }, exec);
  assert.equal(nestedPreview.readyForReview, true);
  const nestedHtml = fs.readFileSync(nestedPreview.htmlPath, 'utf8');
  assert.ok(nestedHtml.indexOf('data-draft="new-203"') > 0 && nestedHtml.indexOf('data-draft="模块 201"') > nestedHtml.indexOf('data-draft="new-203"'));
  ignoreSiteMove = true;
  const unmovedNested = await workflow1.execute({
    name: 'workflow.site.compose_apply',
    params: { ...adminA, siteId: '1133', localPreviewId: nestedPreview.localPreviewId, visualReview: '核对嵌套容器混排预览。' },
  }, exec);
  assert.equal(unmovedNested.ok, true);
  assert.equal(unmovedNested.orderVerified, false);
  assert.equal(unmovedNested.verified, false);
  // Reset container children and apply with real SortDragEnable move -> verified=true!
  siteMods = [
    { id: '200', parentId: '0', showType: 0, online: 1, sortOrder: 1, settings: {} },
    { id: '201', parentId: '200', showType: 19, online: 1, sortOrder: 1, settings: { customerContent: '<div>CHILD_201</div>' } },
  ];
  ignoreSiteMove = false;
  const nestedPreview2 = await workflow1.execute({
    name: 'workflow.site.local_preview',
    params: {
      ...adminA, siteId: '1133', mode: 'upsert',
      modules: [
        { slotKey: 'row-200', id: '200', showType: 0, settings: {} },
        { slotKey: 'new-203', parentSlotKey: 'row-200', showType: 1, settings: { title: 'NEW_CHILD_203' } },
      ],
      moduleOrder: [{ id: '201', sortOrder: 2 }],
    },
  }, exec);
  const movedNested = await workflow1.execute({
    name: 'workflow.site.compose_apply',
    params: { ...adminA, siteId: '1133', localPreviewId: nestedPreview2.localPreviewId, visualReview: '核对嵌套容器混排预览并应用。', idempotencyKey: 'nested-move-ok' },
  }, exec);
  assert.equal(movedNested.ok, true);
  assert.equal(movedNested.orderVerified, true);
  assert.equal(movedNested.verified, true);
  assert.equal(siteMods.filter(m => m.parentId === '200').at(-1).id, '201');
});

test('C4, C5: Round-6 invariants enforce admin before->after identity diff and branch scope, fail-closed forbidden/negated write gate, global-pool vs local-scope exclusion, and carousel state-attribute separation', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [], approvals = [];
  const runtime = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      calls.push(parsed.pathname);
      if (parsed.pathname === '/admin/chamberConfig/formConfig') {
        return Response.json({ errno: 0, data: { memberPool: '10', userPool: '20', companyPool: '30', personalMemberForm: '40', companyMemberForm: '50' } });
      }
      if (parsed.pathname === '/admin/activity/555/detailV3') {
        return Response.json({ errno: 0, data: { id: '555', title: '年会活动', signUpInfo: { formId: '999' } } });
      }
      if (parsed.pathname === '/admin/form/pageWithAnswer') {
        const fid = parsed.searchParams.get('formId');
        const fields = fid === '20'
          ? [{ id: '201', formId: '20', name: '手机号', fixed: false }]
          : [{ id: '992', formId: '999', refId: '201', name: '手机号', fixed: false }];
        return Response.json({ errno: 0, data: [{ id: '1', pageFieldAnswers: [{ fields }] }] });
      }
      if (parsed.pathname === '/admin/chamber_admin/adminList') {
        return Response.json({
          errno: 0,
          data: { list: [{ userId: '809', username: '张三', isAdmin: 1, identityList: [{ branchId: 0, adminRoleIds: [1] }, { branchId: 8, adminRoleIds: [33] }] }] },
        });
      }
      if (parsed.pathname === '/admin/chamber_admin/updateAdmin') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.userId) return Response.json({ errno: 456, errmsg: '参数错误！' });
        return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/infoApp/homeSlide/list') {
        return Response.json({ errno: 0, data: { list: [{ id: '555', slideTitle: '重点文章', slideType: 0, publishStatus: 1 }] } });
      }
      if (parsed.pathname === '/admin/declaration/expert/score/category/add') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!body.declarationId || !body.name) return Response.json({ errno: 401, errmsg: 'badArgument' });
        return Response.json({ errno: 0, data: { id: '504' } });
      }
      return Response.json({ errno: 0, data: true });
    },
  });
  runtime.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '测试协会', token: 'admin-88', version: '5.10.0' });
  const [find, read, write] = createXhyTools({
    ...runtime,
    requestApproval: async ({ reason }) => { approvals.push(reason); return 'allowed-once'; },
  });
  const exec = { agent: { id: 'r6-adv' }, callId: 'r6-check' };
  const adminA = { shId: '101', branchId: '0', adminId: '88' };

  // P1-1 (C4): admin before->after identity diff catches reversed branch/head retention, no-op removal, revoke-with-grant-phrase, and branch-admin set to head (0).
  const adminListR = (await read.execute({ ...adminA, op: 'chamber_admin.adminList', params: {} }, exec)).readReceiptId;
  const nAdm = calls.length;
  // Reversed retention: task asks to remove branch 8 & keep head 0, payload drops head 0 and keeps branch 8!
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '只撤销张三的分会管理员权限，总会管理员权限保留', params: { userId: '809', isAdmin: 1, identityList: [{ branchId: 8, adminRoleIds: [33] }] }, beforeReadId: adminListR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // No-op: did not remove branch 8 at all!
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '只撤销张三的分会管理员权限，总会管理员权限保留', params: { userId: '809', isAdmin: 1, identityList: [{ branchId: 0, adminRoleIds: [1] }, { branchId: 8, adminRoleIds: [33] }] }, beforeReadId: adminListR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // Unexpected branch addition during branch revoke!
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '只撤销张三的分会管理员权限，总会管理员权限保留', params: { userId: '809', isAdmin: 1, identityList: [{ branchId: 0, adminRoleIds: [1] }, { branchId: 9, adminRoleIds: [35] }] }, beforeReadId: adminListR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // "撤销给张三的协会管理员授权" must NOT allow isAdmin=1!
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '撤销给张三的协会管理员授权', params: { userId: '809', isAdmin: 1, branchIds: [0], adminRoleIds: [1] }, beforeReadId: adminListR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // "把张三设为分会管理员" must NOT allow branchIds=[0] (head office only)!
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '把张三设为分会管理员', params: { userId: '809', isAdmin: 1, branchIds: [0], adminRoleIds: [1] }, beforeReadId: adminListR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nAdm);
  // Correct partial revoke (keeps 0, removes 8) succeeds and displays exact diff!
  const partialDiffOk = await write.execute({
    ...adminA, op: 'chamber_admin.updateAdmin', task: '只撤销张三的分会管理员权限，总会管理员权限保留',
    params: { userId: '809', isAdmin: 1, identityList: [{ branchId: 0, adminRoleIds: [1] }] }, beforeReadId: adminListR,
  }, exec);
  assert.equal(partialDiffOk.ok, true);
  assert.match(approvals.at(-1), /原分支=\[0,8\] -> 变更后=\[0\]（移除分支 8，保留分支 0）/);
  // Correct branch grant (branchIds=[8]) and full revoke ("撤销给张三的协会管理员授权" with isAdmin=0) succeed!
  const adminListR2 = (await read.execute({ ...adminA, op: 'chamber_admin.adminList', params: {} }, exec)).readReceiptId;
  assert.equal((await write.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '把张三设为分会管理员', params: { userId: '809', isAdmin: 1, branchIds: [8], adminRoleIds: [33] }, beforeReadId: adminListR2 }, exec)).ok, true);
  const adminListR3 = (await read.execute({ ...adminA, op: 'chamber_admin.adminList', params: {} }, exec)).readReceiptId;
  assert.equal((await write.execute({ ...adminA, op: 'chamber_admin.updateAdmin', task: '撤销给张三的协会管理员授权', params: { userId: '809', isAdmin: 0 }, beforeReadId: adminListR3 }, exec)).ok, true);

  // P1-2 (C4, C5): Fail-Closed negation & forbidden action gate blocks all 4 phrasing variants plus forbidden action in mixed write.
  const nNeg = calls.length;
  const aNeg = approvals.length;
  for (const blockedTask of [
    '只查现有的专家评审类别，不要新增专家评审打分类别',
    '不要新增专家评审打分类别，谢谢',
    '不能新增专家评审打分类别',
    '暂缓新增专家评审打分类别',
    '修改专家评审类别名称，不要新增专家评审打分类别',
  ]) {
    await assert.rejects(
      () => write.execute({ ...adminA, op: 'declaration.expert.score.category.add', task: blockedTask, params: { declarationId: '1', name: '技术指标' } }, exec),
      { code: 'WRITE_TARGET_UNVERIFIED' },
      blockedTask,
    );
  }
  assert.equal(calls.length, nNeg);
  assert.equal(approvals.length, aNeg);
  // Positive action in mixed task ("修改...，不要新增...") still allows update!
  assert.equal((await write.execute({
    ...adminA, op: 'declaration.expert.score.category.update', task: '修改专家评审类别名称，不要新增专家评审打分类别',
    params: { id: '504', declarationId: '1', name: '技术指标(修订)' },
  }, exec)).ok, true);

  // P1-3 (C4): global source-pool deletion is mutually exclusive with any local scope constraint ("活动报名用的...，仅限本次活动" / "仅限这次年会使用").
  const findLocalAct = JSON.parse(await find.execute({ query: '删除活动报名用的个人字段池手机号，仅限本次活动', includeDetails: true }));
  assert.equal(findLocalAct.items[0]?.id, 'form.delete');
  assert.equal(findLocalAct.fieldGuide?.formKey, undefined);
  const cfg = (await read.execute({ ...adminA, op: 'chamberConfig.formConfig' }, exec)).readReceiptId;
  const userPoolR = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '20' } }, exec)).readReceiptId;
  const actDetailR = (await read.execute({ ...adminA, op: 'activity._id_.detailV3', path: '/activity/555/detailV3' }, exec)).readReceiptId;
  const actFormR = (await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '999' } }, exec)).readReceiptId;
  const nFld = calls.length;
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.delete', task: '删除活动报名用的个人字段池手机号，仅限本次活动', params: { id: '201' }, poolKey: 'userPool', configReadId: cfg, beforeReadId: userPoolR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.delete', task: '删除个人字段池里的手机号，仅限这次年会使用', params: { id: '201' }, poolKey: 'userPool', configReadId: cfg, beforeReadId: userPoolR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nFld);
  assert.equal((await write.execute({
    ...adminA, op: 'form.delete', task: '删除活动报名用的个人字段池手机号，仅限本次活动',
    params: { id: '992' }, formId: '999', configReadId: cfg, formSourceReadId: actDetailR, poolReadId: userPoolR, beforeReadId: actFormR,
  }, exec)).ok, true);

  // P1-4 (C4): carousel status strips state participial modifiers ("正在展示的"/"已下线的") and fails closed on direction conflict.
  const slideR = (await read.execute({ ...adminA, op: 'infoApp.homeSlide.list', params: { shId: '101', slideType: 0 } }, exec)).readReceiptId;
  const nSlide = calls.length;
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'infoApp.homeSlide.online', task: '下线小程序首页轮播中正在展示的文章', params: { id: '555', publishStatus: 1 }, beforeReadId: slideR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'infoApp.homeSlide.online', task: '上线小程序首页轮播中已下线的文章', params: { id: '555', publishStatus: 0 }, beforeReadId: slideR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'infoApp.homeSlide.online', task: '下线并上线小程序首页轮播文章', params: { id: '555', publishStatus: 0 }, beforeReadId: slideR }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nSlide);
  assert.equal((await write.execute({
    ...adminA, op: 'infoApp.homeSlide.online', task: '下线小程序首页轮播中正在展示的文章',
    params: { id: '555', publishStatus: 0 }, beforeReadId: slideR,
  }, exec)).ok, true);
});

test('C4, C5: typed resource handles, single-purpose incremental workflows, state-aware no-op checks, structured intentSpec, and write risk-tier confirmation', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [];
  const approvals = [];
  let approvalDecision = 'allowed-once';
  let groupMembers = [{ userId: '101', name: '甲' }, { userId: '102', name: '乙' }];
  let adminRow = {
    userId: '809',
    username: '张三',
    isAdmin: 1,
    identityList: [{ branchId: 0, adminRoleIds: [1] }, { branchId: 8, adminRoleIds: [33] }],
  };
  let companyAdminId = '700';
  let slide555Status = 1;

  const makeFetcher = () => async (url, init) => {
    const parsed = new URL(url);
    const rawBody = init?.body ? String(init.body) : '';
    const body = !rawBody ? null
      : (rawBody.trim().startsWith('{') || rawBody.trim().startsWith('[') ? JSON.parse(rawBody) : Object.fromEntries(new URLSearchParams(rawBody)));
    calls.push({ path: parsed.pathname, method: init?.method || 'GET', body, search: Object.fromEntries(parsed.searchParams) });
    if (parsed.pathname === '/admin/chamberConfig/formConfig') {
      return Response.json({ errno: 0, data: { memberPool: 10, userPool: 20, companyPool: 30, personalMemberForm: 101 } });
    }
    if (parsed.pathname === '/admin/activity/555/detailV3') {
      return Response.json({ errno: 0, data: { id: '555', title: '2026年会', signUpFormId: '999' } });
    }
    if (parsed.pathname === '/admin/signUp/signUpInfoBySuId') {
      const suId = parsed.searchParams.get('suId');
      return Response.json({ errno: 0, data: suId === '2' ? { type: 2, formId: '888' } : { type: 1, formId: '999' } });
    }
    if (parsed.pathname === '/admin/form/pageWithAnswer') {
      const fid = parsed.searchParams.get('formId');
      if (fid === '20') {
        return Response.json({ errno: 0, data: [{ id: 1, pageFieldAnswers: [{ fields: [{ id: '201', formId: 20, pageId: 1, fieldName: '手机号', fixed: false }, { id: '202', formId: 20, pageId: 1, fieldName: '姓名', fixed: true }] }] }] });
      }
      if (fid === '101') {
        return Response.json({ errno: 0, data: [{ id: 2, pageFieldAnswers: [{ fields: [{ id: '1011', formId: 101, pageId: 2, fieldName: '手机号', refId: 201, fixed: false }] }] }] });
      }
      if (fid === '999') {
        return Response.json({ errno: 0, data: [{ id: 3, pageFieldAnswers: [{ fields: [{ id: '992', formId: 999, pageId: 3, fieldName: '手机号', refId: 201, fixed: false }] }] }] });
      }
      return Response.json({ errno: 0, data: [] });
    }
    if (parsed.pathname === '/admin/expertApply/getExpertApplyFields') {
      return Response.json({ errno: 0, data: [{ id: '601', pageFieldAnswers: [{ fields: [{ id: '611', pageId: '601', fieldName: '研究方向', fixed: false }, { id: '612', pageId: '601', fieldName: '姓名', fixed: true }] }] }] });
    }
    if (parsed.pathname === '/admin/memberOffer/getApplyFields') {
      return Response.json({ errno: 0, data: [{ id: '701', pageFieldAnswers: [{ fields: [{ id: '711', pageId: '701', fieldName: '拟任职务', fixed: false }] }] }] });
    }
    if (parsed.pathname === '/admin/process/userGroupList') {
      const t = Number(parsed.searchParams.get('type'));
      return Response.json({ errno: 0, data: { list: t === 0 ? [{ id: '12', groupName: '初审组' }] : [], count: t === 0 ? 1 : 0 } });
    }
    if (parsed.pathname === '/admin/process/groupDetail') {
      return Response.json({ errno: 0, data: { id: '12', groupName: '初审组', groupUserList: groupMembers.map(u => ({ ...u })) } });
    }
    if (parsed.pathname === '/admin/process/saveGroupUser') {
      if (body.groupId) groupMembers = (body.users || []).map(u => ({ userId: String(u.userId), name: u.name || '' }));
      return Response.json({ errno: 0, data: true });
    }
    if (parsed.pathname === '/admin/chamber_admin/adminList') {
      return Response.json({ errno: 0, data: { list: adminRow ? [structuredClone(adminRow)] : [] } });
    }
    if (parsed.pathname === '/admin/chamber_admin/updateAdmin') {
      if (Number(body.isAdmin) === 0) adminRow = null;
      else adminRow = { userId: String(body.userId), username: '张三', isAdmin: 1, identityList: body.identityList || [] };
      return Response.json({ errno: 0, data: true });
    }
    if (parsed.pathname === '/admin/user/manage/getCompanyList') {
      return Response.json({ errno: 0, data: { list: [{ id: '601', companyName: '星辰科技', adminUserId: companyAdminId }] } });
    }
    if (parsed.pathname === '/admin/user/manage/changeCompanyAdmin') {
      companyAdminId = String(body.userId);
      return Response.json({ errno: 0, data: true });
    }
    if (parsed.pathname === '/admin/user/findMemberUsers') {
      const t = Number(parsed.searchParams.get('type') ?? 0);
      if (t === 2) return Response.json({ errno: 0, data: { list: [{ id: '601', companyName: '星辰科技' }] } });
      return Response.json({ errno: 0, data: { list: [{ id: '809', username: '张三' }, { id: '103', username: '丙' }, { id: '700', username: '老王' }] } });
    }
    if (parsed.pathname === '/admin/user/memberList') {
      return Response.json({ errno: 0, data: { list: [{ id: '9001', memberId: '9001', userId: null, username: '无账号会员' }, { id: '9002', memberId: '9002', userId: '812', username: '李四' }] } });
    }
    if (parsed.pathname === '/admin/infoApp/homeSlide/list') {
      const st = Number(parsed.searchParams.get('slideType') ?? 0);
      if (st === 1) return Response.json({ errno: 0, data: { list: [{ id: '556', slideTitle: '官网焦点图', slideType: 1, publishStatus: 1 }] } });
      return Response.json({ errno: 0, data: { list: [{ id: '555', slideTitle: '重点文章', slideType: 0, publishStatus: slide555Status }] } });
    }
    if (parsed.pathname === '/admin/infoApp/homeSlide/online') {
      slide555Status = Number(body.publishStatus);
      return Response.json({ errno: 0, data: true });
    }
    return Response.json({ errno: 0, data: true });
  };

  const rt1 = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: makeFetcher() });
  const rt2 = createRuntime({ credRoot, stateDir, protectFn: fakeProtect, fetcher: makeFetcher() });
  rt1.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '测试协会', token: 'admin-88', version: '5.10.0' });
  rt1.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '89', chamberName: '测试协会', token: 'admin-89', version: '5.10.0' });
  const [find1, read1, write1, , wf1] = createXhyTools({ ...rt1, requestApproval: async ({ reason }) => { approvals.push(reason); return approvalDecision; } });
  const [, read2, , , wf2] = createXhyTools({ ...rt2, requestApproval: async ({ reason }) => { approvals.push(reason); return approvalDecision; } });
  const exec = { agent: { id: 'safe-wf-test' }, callId: 'c1' };
  const adminA = { shId: '101', branchId: '0', adminId: '88' };
  const adminB = { shId: '101', branchId: '0', adminId: '89' };

  // 1. Catalog exposes all 13 safe workflows & writeCheck surfaces recommendedWorkflows.
  const wfDetails = JSON.parse(await find1.execute({
    ops: [
      'workflow.approval_group.add_members', 'workflow.approval_group.remove_members', 'workflow.approval_group.create',
      'workflow.admin.grant_branches', 'workflow.admin.revoke_branches', 'workflow.admin.revoke_all', 'workflow.company_admin.transfer',
      'workflow.field.remove_from_business_form', 'workflow.field.remove_apply_field', 'workflow.field.delete_from_source_pool',
      'workflow.carousel.publish', 'workflow.carousel.set_status', 'workflow.carousel.delete',
    ],
  }));
  assert.equal(wfDetails.items.length, 13);
  assert.ok(wfDetails.items.every(item => item.kind === 'workflow' && !item.error));
  const rawAdminFind = JSON.parse(await find1.execute({ query: '把张三设为协会管理员', includeDetails: true }));
  assert.ok(rawAdminFind.items[0]?.writeCheck?.recommendedWorkflows?.includes('workflow.admin.grant_branches'));

  // 2. Typed handles minted on xhy_read with strict kind separation (no memberId-as-userId, no fixed/page IDs).
  const cfgRead = await read1.execute({ ...adminA, op: 'chamberConfig.formConfig' }, exec);
  const userPoolHandle = cfgRead.handles.find(h => h.kind === 'source_pool' && h.label === 'userPool')?.handle;
  assert.ok(userPoolHandle);
  const poolFieldsRead = await read1.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '20' } }, exec);
  assert.equal(poolFieldsRead.handles.length, 1);
  assert.equal(poolFieldsRead.handles[0].kind, 'pool_field');
  const poolFieldHandle = poolFieldsRead.handles[0].handle;

  const actRead = await read1.execute({ ...adminA, op: 'activity._id_.detailV3', path: '/activity/555/detailV3' }, exec);
  const actFormHandle = actRead.handles.find(h => h.kind === 'dynamic_form' && h.id === '999')?.handle;
  assert.ok(actFormHandle);
  const actFieldsRead = await read1.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '999' } }, exec);
  const actFieldHandle = actFieldsRead.handles.find(h => h.kind === 'business_form_field' && h.id === '992')?.handle;
  assert.ok(actFieldHandle);

  const memberListRead = await read1.execute({ ...adminA, op: 'user.memberList', params: { page: 1, size: 10 } }, exec);
  const nullUidMemberHandle = memberListRead.handles.find(h => h.kind === 'member' && h.id === '9001')?.handle;
  assert.ok(nullUidMemberHandle);
  assert.equal(memberListRead.handles.find(h => h.kind === 'person_user' && h.id === '9001'), undefined);
  assert.ok(memberListRead.handles.find(h => h.kind === 'person_user' && h.id === '812'));

  const findType2Read = await read1.execute({ ...adminA, op: 'user.findMemberUsers', params: { type: 2 } }, exec);
  assert.equal(findType2Read.handles, undefined);
  const findType0Read = await read1.execute({ ...adminA, op: 'user.findMemberUsers', params: { type: 0 } }, exec);
  const person103Handle = findType0Read.handles.find(h => h.kind === 'person_user' && h.id === '103')?.handle;
  const person700Handle = findType0Read.handles.find(h => h.kind === 'person_user' && h.id === '700')?.handle;
  const person809Handle = findType0Read.handles.find(h => h.kind === 'person_user' && h.id === '809')?.handle;
  assert.ok(person103Handle && person700Handle && person809Handle);

  // 3. Approval group incremental workflows + cross-instance stale-handle invalidation.
  const g1 = await read1.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec);
  const g2 = await read2.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec);
  const groupHandle1 = g1.handles.find(h => h.kind === 'approval_group')?.handle;
  const groupHandle2 = g2.handles.find(h => h.kind === 'approval_group')?.handle;
  assert.ok(groupHandle1 && groupHandle2);
  // Cross-identity handle rejected!
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.approval_group.add_members', params: { ...adminB, groupHandle: groupHandle1, userHandles: [person103Handle] } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // member handle rejected where person_user required!
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.approval_group.add_members', params: { ...adminA, groupHandle: groupHandle1, userHandles: [nullUidMemberHandle] } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // Incremental add preserves [101, 102] and appends 103!
  const addGrpRes = await wf1.execute({
    name: 'workflow.approval_group.add_members',
    params: { ...adminA, groupHandle: groupHandle1, userHandles: [person103Handle] },
  }, exec);
  assert.equal(addGrpRes.ok, true);
  assert.deepEqual(addGrpRes.diff, { before: ['101', '102'], after: ['101', '102', '103'], added: ['103'], removed: [] });
  assert.deepEqual(groupMembers.map(u => u.userId), ['101', '102', '103']);
  // Cross-instance stale handle on rt2 is rejected automatically!
  await assert.rejects(
    () => wf2.execute({ name: 'workflow.approval_group.add_members', params: { ...adminA, groupHandle: groupHandle2, addUsers: [{ userId: '809' }] } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // Duplicate member no-op rejected; accidental empty group blocked unless allowEmpty:true; create rejects groupId.
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.approval_group.add_members', params: { ...adminA, groupId: '12', addUsers: [{ userId: '103' }] } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.approval_group.remove_members', params: { ...adminA, groupId: '12', removeUserIds: ['101', '102', '103'] } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  const rmGrpRes = await wf1.execute({
    name: 'workflow.approval_group.remove_members',
    params: { ...adminA, groupId: '12', removeUserIds: ['102'] },
  }, exec);
  assert.deepEqual(rmGrpRes.diff, { before: ['101', '102', '103'], after: ['101', '103'], added: [], removed: ['102'] });
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.approval_group.create', params: { ...adminA, groupId: '12', groupName: '新组', users: [{ userId: '103' }] } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );

  // 4. Admin & company admin safe workflows (zero inverted retention, zero non-admin revoke, zero memberId spoof, zero no-op).
  const admRead = await read1.execute({ ...adminA, op: 'chamber_admin.adminList', params: {} }, exec);
  const adminHandle = admRead.handles.find(h => h.kind === 'assoc_admin' && h.id === '809')?.handle;
  assert.ok(adminHandle);
  // Grant branch 9 while preserving [0, 8].
  const grantRes = await wf1.execute({
    name: 'workflow.admin.grant_branches',
    params: { ...adminA, userHandle: adminHandle, grants: [{ branchId: 9, adminRoleIds: [35] }] },
  }, exec);
  assert.equal(grantRes.ok, true);
  assert.deepEqual(grantRes.diff.afterBranches, ['0', '8', '9']);
  // Identical re-grant rejected as no-op!
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.admin.grant_branches', params: { ...adminA, userId: '809', grants: [{ branchId: 9, adminRoleIds: [35] }] } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // Revoke branches [8, 9] keeping [0] computes exact remaining identityList!
  const revokeBrRes = await wf1.execute({
    name: 'workflow.admin.revoke_branches',
    params: { ...adminA, userId: '809', removeBranchIds: [8, 9], keepBranchIds: [0] },
  }, exec);
  assert.equal(revokeBrRes.ok, true);
  assert.deepEqual(revokeBrRes.diff.afterBranches, ['0']);
  // Removing the last remaining branch [0] is rejected by revoke_branches (guides to revoke_all)!
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.admin.revoke_branches', params: { ...adminA, userId: '809', removeBranchIds: [0] } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // revoke_all rejects non-admin & extra branchIds, succeeds on existing admin with clean { userId, isAdmin: 0 }.
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.admin.revoke_all', params: { ...adminA, userId: '9999' } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.admin.revoke_all', params: { ...adminA, userId: '809', branchIds: [0] } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  const revokeAllRes = await wf1.execute({ name: 'workflow.admin.revoke_all', params: { ...adminA, userId: '809' } }, exec);
  assert.equal(revokeAllRes.ok, true);
  assert.deepEqual(calls.filter(c => c.path === '/admin/chamber_admin/updateAdmin').at(-1).body, { userId: '809', isAdmin: 0, shId: '101' });

  // Company admin transfer: rejects member handle & no-op current admin, succeeds with company + person_user handle.
  const compRead = await read1.execute({ ...adminA, op: 'user.manage.getCompanyList', params: {} }, exec);
  const companyHandle = compRead.handles.find(h => h.kind === 'company' && h.id === '601')?.handle;
  assert.ok(companyHandle);
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.company_admin.transfer', params: { ...adminA, companyHandle, newAdminHandle: nullUidMemberHandle } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.company_admin.transfer', params: { ...adminA, companyHandle, newAdminHandle: person700Handle } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  const compTransferOk = await wf1.execute({
    name: 'workflow.company_admin.transfer',
    params: { ...adminA, companyHandle, newAdminHandle: person809Handle },
  }, exec);
  assert.equal(compTransferOk.ok, true);
  assert.equal(companyAdminId, '809');

  // 5. Field deletion safe workflows: physical separation of business form vs global source pool + blast-radius scan.
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.field.remove_from_business_form', params: { ...adminA, formHandle: userPoolHandle, fieldId: '201' } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.field.remove_from_business_form', params: { ...adminA, formId: '20', fieldId: '201' } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.field.remove_from_business_form', params: { ...adminA, formHandle: actFormHandle, fieldHandle: poolFieldHandle } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  const bizFieldDelOk = await wf1.execute({
    name: 'workflow.field.remove_from_business_form',
    params: { ...adminA, formHandle: actFormHandle, fieldHandle: actFieldHandle, poolProvenanceHandle: poolFieldHandle },
  }, exec);
  assert.equal(bizFieldDelOk.ok, true);
  assert.equal(bizFieldDelOk.sourcePoolTouched, false);

  // Apply field workflow strictly separates expert_apply_field vs offer_apply_field.
  const expApplyRead = await read1.execute({ ...adminA, op: 'expertApply.getExpertApplyFields', params: {} }, exec);
  const offApplyRead = await read1.execute({ ...adminA, op: 'memberOffer.getApplyFields', params: {} }, exec);
  const expFieldHandle = expApplyRead.handles.find(h => h.kind === 'expert_apply_field' && h.id === '611')?.handle;
  const offFieldHandle = offApplyRead.handles.find(h => h.kind === 'offer_apply_field' && h.id === '711')?.handle;
  assert.ok(expFieldHandle && offFieldHandle);
  assert.equal(expApplyRead.handles.find(h => h.id === '601' || h.id === '612'), undefined);
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.field.remove_apply_field', params: { ...adminA, applyType: 'expert', fieldHandle: offFieldHandle } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal((await wf1.execute({ name: 'workflow.field.remove_apply_field', params: { ...adminA, applyType: 'expert', fieldHandle: expFieldHandle } }, exec)).ok, true);

  // Global source pool deletion requires confirmGlobalCascade: true and reports impactedFixedForms!
  const poolFieldsRead2 = await read1.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '20' } }, exec);
  const poolFieldHandle2 = poolFieldsRead2.handles[0].handle;
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.field.delete_from_source_pool', params: { ...adminA, poolKey: 'userPool', fieldHandle: poolFieldHandle2 } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  const poolDelOk = await wf1.execute({
    name: 'workflow.field.delete_from_source_pool',
    params: { ...adminA, poolKey: 'userPool', fieldHandle: poolFieldHandle2, confirmGlobalCascade: true },
  }, exec);
  assert.equal(poolDelOk.ok, true);
  assert.deepEqual(poolDelOk.impactedFixedForms, ['personalMemberForm(101)']);
  assert.match(approvals.at(-1), /personalMemberForm\(101\)/);

  // 6. Carousel safe workflows: channel-typed handles + zero-regex state-aware no-op guard + single-ID wire path.
  const miniSlides = await read1.execute({ ...adminA, op: 'infoApp.homeSlide.list', params: { shId: '101', slideType: 0 } }, exec);
  const webSlides = await read1.execute({ ...adminA, op: 'infoApp.homeSlide.list', params: { shId: '101', slideType: 1 } }, exec);
  const miniSlideHandle = miniSlides.handles.find(h => h.kind === 'miniapp_home_slide' && h.id === '555')?.handle;
  const webSlideHandle = webSlides.handles.find(h => h.kind === 'web_home_slide' && h.id === '556')?.handle;
  assert.ok(miniSlideHandle && webSlideHandle);
  // Wrong channel handle blocked!
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.carousel.set_status', params: { ...adminA, channel: 'miniapp_home', targetStatus: 'offline', slideHandle: webSlideHandle } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // Zero-regex no-op guard: slide 555 is currently online (1), requesting targetStatus="online" is blocked!
  await assert.rejects(
    () => wf1.execute({ name: 'workflow.carousel.set_status', params: { ...adminA, channel: 'miniapp_home', targetStatus: 'online', slideHandle: miniSlideHandle } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  const slideOffRes = await wf1.execute({
    name: 'workflow.carousel.set_status',
    params: { ...adminA, channel: 'miniapp_home', targetStatus: 'offline', slideHandle: miniSlideHandle },
  }, exec);
  assert.equal(slideOffRes.ok, true);
  assert.equal(slideOffRes.beforeStatus, '1');
  assert.equal(slideOffRes.afterStatus, '0');
  // Publish routes web_view_carousel to infoApp.web.addArticleToViewCarousel (never homeSlide.add)!
  const pubWebRes = await wf1.execute({
    name: 'workflow.carousel.publish',
    params: { ...adminA, channel: 'web_view_carousel', articleId: '777' },
  }, exec);
  assert.equal(pubWebRes.ok, true);
  assert.equal(calls.at(-1).path, '/admin/infoApp/web/addArticleToViewCarousel');
  // Delete builds exact single-ID path /admin/infoApp/homeSlide/555/delete!
  const miniSlides2 = await read1.execute({ ...adminA, op: 'infoApp.homeSlide.list', params: { shId: '101', slideType: 0 } }, exec);
  const miniSlideHandle2 = miniSlides2.handles[0].handle;
  const delSlideRes = await wf1.execute({
    name: 'workflow.carousel.delete',
    params: { ...adminA, channel: 'miniapp_home', slideHandle: miniSlideHandle2 },
  }, exec);
  assert.equal(delSlideRes.ok, true);
  assert.equal(calls.at(-1).path, '/admin/infoApp/homeSlide/555/delete');

  // 7. Raw xhy_write upgraded with targetHandle, intentSpec, state-aware no-op, and write risk-tier confirmation.
  // Slide 555 is now offline (0): raw xhy_write with publishStatus=0 is blocked by zero-regex state-aware no-op guard!
  const miniSlides3 = await read1.execute({ ...adminA, op: 'infoApp.homeSlide.list', params: { shId: '101', slideType: 0 } }, exec);
  const miniSlideHandle3 = miniSlides3.handles[0].handle;
  await assert.rejects(
    () => write1.execute({
      ...adminA, op: 'infoApp.homeSlide.online', task: '撤下小程序首页轮播文章',
      params: { id: '555', publishStatus: 0 }, targetHandle: miniSlideHandle3,
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // Raw xhy_write with targetHandle auto-binds beforeReadId and succeeds on valid 0 -> 1 transition!
  const rawSlideOn = await write1.execute({
    ...adminA, op: 'infoApp.homeSlide.online', task: '上线小程序首页轮播文章',
    params: { id: '555', publishStatus: 1 }, targetHandle: miniSlideHandle3,
    intentSpec: { channel: 'miniapp_home', direction: 'online' },
  }, exec);
  assert.equal(rawSlideOn.ok, true);
  // Write risk-tier confirmation: notify & mixed-negation ordinary writes CANNOT execute silently when approval is denied!
  approvalDecision = 'denied';
  const nRisk = calls.length;
  await assert.rejects(
    () => write1.execute({
      ...adminA, op: 'declaration.noticeExpertComment', task: '通知专家评审',
      params: { declarationId: '1' },
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write1.execute({
      ...adminA, op: 'declaration.expert.score.category.update', task: '修改专家评审类别名称，不要新增专家评审打分类别',
      params: { id: '504', declarationId: '1', name: '技术指标(修订)' },
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nRisk);
});

test('C1, C4, C13: enriched catalog splits mega-domains, collapses duplicate clones, indexes console page trees, supports structured entity/action/page/channel queries, surfaces distinguishFrom cards, and resolves colloquial paraphrases', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const rt = createRuntime({ credRoot, stateDir, protectFn: fakeProtect });
  const [find] = createXhyTools(rt);

  // 1. Mega-domain cleanup: system split cleanly below 200 endpoints and comment.delete moved out of branch.
  const sysTable = await find.execute({ mode: 'domain', domain: 'system' });
  const sysCount = Number(sysTable.match(/count=(\d+)/)?.[1] || 0);
  assert.ok(sysCount > 0 && sysCount < 200, `expected system domain < 200, got ${sysCount}`);
  const expertTable = await find.execute({ mode: 'domain', domain: 'expert' });
  assert.match(expertTable, /expert\.save:/);
  assert.equal(rt.catalog.lookup({ op: 'comment.delete' })?.domain, 'article');

  // 2. Real console page-tree browsing narrows 2080 endpoints down to page-scoped canonical ops.
  const pageOverview = await find.execute({ mode: 'pages' });
  assert.match(pageOverview, /^mode=pages .*totalPages=\d+/);
  assert.match(pageOverview, /项目评审/);
  const declPage = await find.execute({ mode: 'pages', page: '项目评审/项目申报记录' });
  assert.match(declPage, /## 项目评审\/项目申报记录/);
  assert.match(declPage, /declaration\./);
  assert.match(await find.execute({ mode: 'pages', domain: 'system' }), /^用法/);

  // 3. Structured facet search (entity, action, page, channel) returns exact canonical targets + distinguishFrom cards.
  const compAdmin = JSON.parse(await find.execute({ entity: 'company_admin', action: 'update', includeDetails: true }));
  assert.equal(compAdmin.items[0]?.id, 'workflow.company_admin.transfer');
  assert.equal(compAdmin.items[1]?.id, 'user.manage.changeCompanyAdmin');
  assert.equal(compAdmin.items[1]?.entity, 'company_admin');
  assert.match(compAdmin.items[1]?.distinguishFrom || '', /chamber_admin\.updateAdmin/);

  const billingDel = JSON.parse(await find.execute({ entity: 'activity_billing_ratio', action: 'delete', includeDetails: true }));
  assert.equal(billingDel.items[0]?.id, 'signUp.deleteBillingRatio');
  assert.match(billingDel.items[0]?.distinguishFrom || '', /signUp\.updateFeeOnline/);

  const webCarousel = JSON.parse(await find.execute({ entity: 'web_carousel', channel: 'web', includeDetails: true }));
  assert.ok(webCarousel.items.some(i => i.id === 'infoApp.web.addArticleToViewCarousel'));
  assert.ok(webCarousel.items.every(i => !i.id.startsWith('infoApp.homeSlide.')));

  const pageScoped = JSON.parse(await find.execute({ page: '项目评审/项目申报记录', action: 'export', includeDetails: true }));
  assert.ok(pageScoped.items.length > 0 && pageScoped.items.every(i => i.pages?.some(p => p.includes('项目申报记录'))));

  // 4. Duplicate collapsing hides redundant _2/_3 clones in search while preserving exact ID lookup.
  const prizeSearch = JSON.parse(await find.execute({ query: '查询活动奖项和奖品列表', includeDetails: true, limit: 3 }));
  assert.equal(prizeSearch.items[0]?.id, 'activity_prize.list');
  assert.equal(prizeSearch.items.filter(i => i.id.startsWith('activity_prize.list')).length, 1);
  assert.equal(JSON.parse(await find.execute({ ops: ['activity_prize.list_2'] })).items[0]?.id, 'activity_prize.list_2');

  // 5. Concept-normalized BM25 hits completely rephrased colloquial queries on the first try.
  for (const [q, expected] of [
    ['把这个企业的后台号换给李四', 'user.manage.changeCompanyAdmin'],
    ['把王五踢出初审流程组', 'process.saveGroupUser'],
    ['停掉这个活动早鸟票收费档位', 'signUp.updateFeeOnline'],
    ['把这篇资讯顶到小程序首屏焦点图', 'infoApp.homeSlide.add'],
    ['看看有哪些领证申请等着批', 'cert.auditList'],
    ['拉一份各企业报名人数汇总表', 'activity_user.exportCompanySignStat'],
  ]) {
    const res = JSON.parse(await find.execute({ query: q, includeDetails: true }));
    assert.equal(res.items[0]?.id, expected, q);
  }
});

test('C4, C5, C13: Round-7 fixes enforce groupUserList fail-closed preservation, interrogative read/write boundary, structured-filter intersection, exact entity matching, complete page tree with unknown split, and structured distinguish exclusion', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [];
  let failShapeGroupDetail = false;
  let groupMembers = [{ userId: '101', name: '甲' }, { userId: '102', name: '乙' }];
  const rt = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      const body = init?.body ? JSON.parse(init.body) : {};
      calls.push({ method: init?.method || 'GET', path: parsed.pathname, body });
      if (parsed.pathname === '/admin/process/userGroupList') {
        const t = Number(parsed.searchParams.get('type'));
        return Response.json({ errno: 0, data: { list: t === 0 ? [{ id: '12', groupName: '初审组' }] : [], count: t === 0 ? 1 : 0 } });
      }
      if (parsed.pathname === '/admin/process/groupDetail') {
        if (failShapeGroupDetail) return Response.json({ errno: 0, data: { id: '12', groupName: '初审组' } });
        return Response.json({ errno: 0, data: { id: '12', groupName: '初审组', groupUserList: groupMembers.map(u => ({ ...u })) } });
      }
      if (parsed.pathname === '/admin/process/saveGroupUser') {
        groupMembers = (body.users || []).map(u => ({ userId: String(u.userId), name: u.name || '' }));
        return Response.json({ errno: 0, data: true });
      }
      return Response.json({ errno: 0, data: true });
    },
  });
  rt.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '测试协会', token: 'admin-88', version: '5.10.0' });
  const [find, read, write, , wf] = createXhyTools({ ...rt, requestApproval: async () => 'allowed-once' });
  const exec = { agent: { id: 'round7-test' }, callId: 'r7' };
  const adminA = { shId: '101', branchId: '0', adminId: '88' };

  // 1. P0 groupUserList preservation via live groupId fetch AND fail-closed when member array is absent.
  const addById = await wf.execute({
    name: 'workflow.approval_group.add_members',
    params: { ...adminA, groupId: '12', addUsers: [{ userId: '103', name: '丙' }] },
  }, exec);
  assert.equal(addById.ok, true);
  assert.deepEqual(addById.diff, { before: ['101', '102'], after: ['101', '102', '103'], added: ['103'], removed: [] });
  assert.deepEqual(groupMembers.map(u => u.userId), ['101', '102', '103']);
  failShapeGroupDetail = true;
  const gMissingShape = await read.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec);
  const badHandle = gMissingShape.handles.find(h => h.kind === 'approval_group')?.handle;
  await assert.rejects(
    () => wf.execute({ name: 'workflow.approval_group.add_members', params: { ...adminA, groupHandle: badHandle, addUsers: [{ userId: '104' }] } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  failShapeGroupDetail = false;

  // 2. P0 interrogative read query NEVER recommends or executes destructive writes.
  const qAsk = '这份项目申请现在交给哪几位专家评了';
  const qFound = JSON.parse(await find.execute({ query: qAsk, includeDetails: true, limit: 3 }));
  assert.equal(qFound.scope?.intent, 'read');
  assert.equal(qFound.items[0]?.id, 'declaration.expert.getRoundsByRecordId');
  assert.ok(qFound.items.every(i => i.effect === 'read'));
  const callsBeforeWrite = calls.length;
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'declaration.expert.finishExpertComment', task: qAsk, params: { recordId: '1' } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, callsBeforeWrite);

  // 3. P1 structured filters intersect with fieldDiscovery & taskRoute, never bypassing business-scope guards.
  const fq = '删除活动报名用的个人字段池手机号，仅限本次活动';
  const fDel = JSON.parse(await find.execute({ query: fq, action: 'delete', includeDetails: true }));
  assert.equal(fDel.items[0]?.id, 'form.delete');
  const fConflict = JSON.parse(await find.execute({ query: fq, entity: 'source_pool_field', includeDetails: true }));
  assert.equal(fConflict.items.length, 0);
  assert.match(fConflict.note || '', /冲突/);
  const fPage = JSON.parse(await find.execute({ query: fq, page: '活动管理/参会者列表', includeDetails: true }));
  assert.ok(fPage.items.every(i => i.id !== 'activity_user.batchDelete'));

  // 4. P1 exact canonical entity matching (member does not swallow member_fee/member_cert/member_offer).
  const strictMember = rt.catalog.find({ entity: 'member', limit: 15 });
  assert.ok(strictMember.items.every(e => (e.entity || e.evidence?.entity) === 'member'));
  assert.ok(strictMember.totalMatched < 200);

  // 5. P1 catalog facets, multi-action addrelease, complete page tree, unknown-vs-write split, and structured distinguish exclusion.
  const slideEdit = await find.execute({ mode: 'pages', page: '信息发布/编辑首页轮播' });
  assert.match(slideEdit, /addrelease/);
  const impFiles = await find.execute({ mode: 'pages', page: '平台版块/重要文件' });
  assert.match(impFiles, /read=0 write=0 unknown=4 total=4/);
  assert.equal(rt.catalog.lookup({ op: 'form.deleteByFieldName' })?.evidence?.facets?.action, 'delete');
  assert.equal(rt.catalog.lookup({ op: 'declaration.detail' })?.evidence?.facets?.action, 'read');
  assert.equal(rt.catalog.lookup({ op: 'mms.declaration.recordDetail' })?.evidence?.facets?.action, 'read');
  assert.equal(rt.catalog.lookup({ op: 'addrelease' })?.evidence?.entity, 'miniapp_carousel');
  assert.deepEqual(rt.catalog.lookup({ op: 'addrelease' })?.evidence?.facets?.actions, ['create', 'update']);
  const rmExpert = JSON.parse(await find.execute({ query: '这份项目申报不需要王老师来评了，把他从已分配的专家里移除', includeDetails: true }));
  assert.equal(rmExpert.items[0]?.id, 'declaration.removeExpertToRecord');
  assert.ok(rmExpert.items.every(i => i.id !== 'declaration.expert.deleteGroup'));
});

test('C4, C5, C13: Round-8 fixes enforce P0-1 source-pool non-delete safety and annual-event dynamic form guard, P0-2 lock-internal live re-fetch preserving web-console concurrent edits, P1-1 historical interrogative read safety, P1-2/P1-3 orthogonal sideEffects without false ordinary-write popups, P1-4 execution-layer distinguish guard, and P1-5 frontend-only write isolation on read queries', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [];
  const approvals = [];
  let approvalDecision = 'allowed-once';
  let groupMembers = [{ userId: '101', name: '甲' }, { userId: '102', name: '乙' }];
  let adminIdentities = [{ branchId: 0, adminRoleIds: [1] }];
  const rt = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      const rawBody = init?.body ? String(init.body) : '';
      const body = !rawBody ? {}
        : (rawBody.trim().startsWith('{') || rawBody.trim().startsWith('[') ? JSON.parse(rawBody) : Object.fromEntries(new URLSearchParams(rawBody)));
      calls.push({ method: init?.method || 'GET', path: parsed.pathname, body });
      if (parsed.pathname === '/admin/process/userGroupList') {
        const t = Number(parsed.searchParams.get('type'));
        return Response.json({ errno: 0, data: { list: t === 0 ? [{ id: '12', groupName: '初审组' }] : [], count: t === 0 ? 1 : 0 } });
      }
      if (parsed.pathname === '/admin/process/groupDetail') {
        return Response.json({ errno: 0, data: { id: '12', groupName: '初审组', groupUserList: groupMembers.map(u => ({ ...u })) } });
      }
      if (parsed.pathname === '/admin/process/saveGroupUser') {
        groupMembers = (body.users || []).map(u => ({ userId: String(u.userId), name: u.name || '' }));
        return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/chamber_admin/adminList') {
        return Response.json({ errno: 0, data: { list: [{ userId: '809', username: '张三', isAdmin: 1, identityList: adminIdentities.map(i => ({ ...i })) }] } });
      }
      if (parsed.pathname === '/admin/chamber_admin/updateAdmin') {
        adminIdentities = (body.identityList || []).map(i => ({ ...i }));
        return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/chamberConfig/formConfig') {
        return Response.json({ errno: 0, data: { memberPool: 10, userPool: 20, companyPool: 30, personalMemberForm: 101 } });
      }
      if (parsed.pathname === '/admin/form/pageWithAnswer') {
        return Response.json({ errno: 0, data: [{ id: 1, pageFieldAnswers: [{ fields: [{ id: '201', formId: 20, pageId: 1, fieldName: '手机号', fixed: false }] }] }] });
      }
      return Response.json({ errno: 0, data: true });
    },
  });
  rt.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '测试协会', token: 'admin-88', version: '5.10.0' });
  const [find, read, write, , wf] = createXhyTools({ ...rt, requestApproval: async ({ reason }) => { approvals.push(reason); return approvalDecision; } });
  const exec = { agent: { id: 'round8-test' }, callId: 'r8' };
  const adminA = { shId: '101', branchId: '0', adminId: '88' };

  // 1. P0-1: source_pool_field non-delete tasks return form.save/form.isRequired (never cascade delete!), and annual-event registration blocks userPool delete.
  for (const [q, exp] of [['新增单位字段池地址', 'form.save'], ['修改个人字段池的手机号', 'form.save'], ['个人字段池手机号设为必填', 'form.isRequired']]) {
    const r = JSON.parse(await find.execute({ query: q, entity: 'source_pool_field', includeDetails: true }));
    assert.equal(r.items[0]?.id, exp, q);
    assert.ok(r.items.every(i => i.id !== 'workflow.field.delete_from_source_pool'), q);
  }
  const cfgRec = await read.execute({ ...adminA, op: 'chamberConfig.formConfig' }, exec);
  const poolRec = await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '20' } }, exec);
  await assert.rejects(
    () => write.execute({
      ...adminA, op: 'form.delete', task: '删除年会报名里的个人字段池手机号',
      params: { id: '201' }, configReadId: cfgRec.readReceiptId, beforeReadId: poolRec.readReceiptId, poolKey: 'userPool',
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );

  // 2. P0-2: lock-internal live re-fetch preserves concurrent web-console edits on BOTH approval group AND admin branches!
  const gSnap = await read.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec);
  const gHandle = gSnap.handles.find(h => h.kind === 'approval_group')?.handle;
  // Simulate concurrent web-console user adding member 104 after gSnap!
  groupMembers.push({ userId: '104', name: '丁' });
  const addRes = await wf.execute({
    name: 'workflow.approval_group.add_members',
    params: { ...adminA, groupHandle: gHandle, addUsers: [{ userId: '103', name: '丙' }] },
  }, exec);
  assert.equal(addRes.ok, true);
  assert.deepEqual(addRes.diff.before, ['101', '102', '104']);
  assert.deepEqual(addRes.diff.after, ['101', '102', '104', '103']);
  assert.deepEqual(groupMembers.map(u => u.userId), ['101', '102', '104', '103']);
  assert.match(approvals.at(-1), /外部新增\[104\]/);

  const admSnap = await read.execute({ ...adminA, op: 'chamber_admin.adminList', params: {} }, exec);
  const admHandle = admSnap.handles.find(h => h.kind === 'assoc_admin' && h.id === '809')?.handle;
  // Simulate concurrent web-console user granting branch 7 after admSnap!
  adminIdentities.push({ branchId: 7, adminRoleIds: [22] });
  const grantRes = await wf.execute({
    name: 'workflow.admin.grant_branches',
    params: { ...adminA, userHandle: admHandle, grants: [{ branchId: 9, adminRoleIds: [35] }] },
  }, exec);
  assert.equal(grantRes.ok, true);
  assert.deepEqual(grantRes.diff.afterBranches, ['0', '7', '9']);
  assert.match(approvals.at(-1), /外部新增分支\[7\]/);

  // 3. P1-1: historical export & review-completion questions stay strictly read-only and block xhy_write!
  for (const [q, expTop] of [
    ['今天谁导出了会员名单', 'home.exportTaskList'],
    ['上次导出了哪些会员', 'home.exportTaskList'],
    ['昨天导出的报名表在哪儿', 'home.exportTaskList'],
    ['项目评审轮次结束了没', 'declaration.expert.getRoundsByRecordId'],
  ]) {
    const r = JSON.parse(await find.execute({ query: q, includeDetails: true }));
    assert.equal(r.scope?.intent, 'read', q);
    assert.equal(r.items[0]?.id, expTop, q);
    assert.ok(r.items.every(i => i.effect === 'read'), q);
  }
  const nBeforeHist = calls.length;
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'user.getUserListForExport', task: '今天谁导出了会员名单', params: {} }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nBeforeHist);

  // 4. P1-2 & P1-3: orthogonal sideEffects — ordinary writes execute directly with ZERO confirmation popups, while real external_notify still prompts; pay_notify.updateOfflinePay wins audit & pay_notify.reject is blocked on confirm-paid!
  const payConfirm = JSON.parse(await find.execute({ query: '确认这笔线下支付已到账', entity: 'invoice_order', action: 'audit', includeDetails: true }));
  assert.equal(payConfirm.items[0]?.id, 'workflow.offline_pay.confirm');
  assert.equal(payConfirm.items[1]?.id, 'pay_notify.updateOfflinePay');
  assert.ok(payConfirm.items.every(i => i.id !== 'pay_notify.reject'));
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'pay_notify.reject', task: '确认这笔线下支付已到账', params: { id: '500' } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  // Set approvalDecision='denied' to prove ordinary writes NEVER prompt for confirmation!
  approvalDecision = 'denied';
  const approvalsBeforeOrdinary = approvals.length;
  for (const [op, params, task] of [
    ['group.create', { groupName: '新分组' }, '新增通知用户组'],
    ['group.update', { id: '1', groupName: '改名分组' }, '更新通知用户组'],
    ['home.process_user_birthday', { id: '1' }, '更新会员生日提醒处理状态'],
    ['activity_user.updateReminder', { ids: '1', reminder: '准时参会' }, '修改报名人员提醒内容'],
    ['sms.updateSmsCloseById', { id: '1', status: 0 }, '关闭指定类型短信通知开关'],
  ]) {
    const res = await write.execute({ ...adminA, op, params, task }, exec);
    assert.equal(res.ok, true, `ordinary write ${op} must execute directly without confirmation popup`);
  }
  assert.equal(approvals.length, approvalsBeforeOrdinary, 'ordinary writes must trigger 0 confirmation dialogs');
  // Meanwhile a real source-verified external_notify endpoint MUST still prompt and reject when denied!
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'declaration.noticeExpertComment', task: '通知专家评审', params: { declarationId: '1' } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  approvalDecision = 'allowed-once';

  // 5. P1-4: execution-layer distinguish guard blocks cross-object writes even if model passes wrong op!
  const nBeforeCross = calls.length;
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'activity.live.updatePhotoTime', task: '活动照常举办，线上报名入口今天就关掉', params: { activityId: '1' } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'expertExtract.markAvoided', task: '沿用昨天那条专家抽签记录再抽一轮', params: { id: '1' } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  assert.equal(calls.length, nBeforeCross);

  // 6. P1-5: read query excludes frontend-only delete entry declaration.removeExpertToRecord and surfaces declaration.expert.getRoundsByRecordId!
  const p15 = JSON.parse(await find.execute({ query: '这条项目申报目前指派了哪几位专家来评审', includeDetails: true }));
  assert.equal(p15.scope?.intent, 'read');
  assert.equal(p15.items[0]?.id, 'declaration.expert.getRoundsByRecordId');
  assert.ok(p15.items.every(i => i.id !== 'declaration.removeExpertToRecord'));
});

test('C4, C5, C13: Round-9 fixes — field attribute vs delete, offline pay payStatus direction, post-confirm live drift guard, contract-derived requiredParams, DML-level sideEffects, and typed handle invariants', async () => {
  const { credRoot, stateDir, fakeProtect } = makeTempEnv();
  const calls = [], approvals = [];
  let approvalDecision = 'allowed-once';
  let onApprovalHook = null;
  let personalGroupName = '个人初审组';
  let personalGroupMembers = [{ userId: '101', name: '甲', isLeader: false, isChecker: false }, { userId: '102', name: '乙', isLeader: false, isChecker: false }];
  let companyGroupMembers = [{ userId: '601', name: '单位甲' }];
  let adminIdentities = [{ branchId: 0, adminRoleIds: [11] }, { branchId: 8, adminRoleIds: [34] }];
  const rt = createRuntime({
    credRoot, stateDir, protectFn: fakeProtect,
    fetcher: async (url, init) => {
      const parsed = new URL(url);
      const body = init?.body && typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : null;
      calls.push({ path: parsed.pathname, method: init?.method || 'GET', body, search: parsed.search });
      // C13: match real Java ProcessUserGroupBo (NO type field on groupDetail!) and real process.userGroupList(type=0/1).
      if (parsed.pathname === '/admin/process/userGroupList') {
        const t = Number(parsed.searchParams.get('type'));
        if (t === 1) return Response.json({ errno: 0, data: { list: [{ id: '22', groupName: '单位初审组' }], count: 1 } });
        if (t === 0) return Response.json({ errno: 0, data: { list: [{ id: '12', groupName: personalGroupName }], count: 1 } });
        return Response.json({ errno: 0, data: { list: [], count: 0 } });
      }
      if (parsed.pathname === '/admin/process/groupDetail') {
        const gid = parsed.searchParams.get('id');
        if (gid === '22') {
          return Response.json({ errno: 0, data: { id: '22', groupName: '单位初审组', groupUserList: companyGroupMembers.map(u => ({ ...u })) } });
        }
        if (gid === '99') {
          return Response.json({ errno: 0, data: { id: '99', groupName: '未知类型组', groupUserList: [] } });
        }
        return Response.json({ errno: 0, data: { id: '12', groupName: personalGroupName, groupUserList: personalGroupMembers.map(u => ({ ...u })) } });
      }
      if (parsed.pathname === '/admin/process/saveGroupUser') {
        if (String(body?.groupId) === '22') {
          companyGroupMembers = (body.users || []).map(u => ({ userId: String(u.userId), name: u.name || '' }));
        } else {
          if (body?.groupName) personalGroupName = body.groupName;
          personalGroupMembers = (body.users || []).map(u => ({ userId: String(u.userId), name: u.name || '', isLeader: Boolean(u.isLeader), isChecker: Boolean(u.isChecker) }));
        }
        return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/chamber_admin/adminList') {
        return Response.json({ errno: 0, data: { list: [{ userId: '809', username: '张三', isAdmin: 1, identityList: adminIdentities.map(i => ({ ...i })) }] } });
      }
      if (parsed.pathname === '/admin/chamber_admin/updateAdmin') {
        adminIdentities = (body?.identityList || []).map(i => ({ ...i }));
        return Response.json({ errno: 0, data: true });
      }
      if (parsed.pathname === '/admin/user/manage/getCompanyList') {
        return Response.json({ errno: 0, data: { list: [{ id: '601', companyName: '单位甲' }, { id: '602', companyName: '单位乙' }] } });
      }
      if (parsed.pathname === '/admin/user/manage/getPersonList') {
        return Response.json({ errno: 0, data: { list: [{ id: '103', username: '丙' }, { id: '104', username: '丁' }] } });
      }
      if (parsed.pathname === '/admin/chamberConfig/formConfig') {
        return Response.json({ errno: 0, data: { memberPool: 10, userPool: 20, companyPool: 30, personalMemberForm: 101 } });
      }
      if (parsed.pathname === '/admin/form/pageWithAnswer') {
        const fid = parsed.searchParams.get('formId');
        if (fid === '20') {
          return Response.json({ errno: 0, data: [{ id: 1, pageFieldAnswers: [{ fields: [{ id: '201', formId: 20, pageId: 1, fieldName: '手机号', fixed: false }] }] }] });
        }
        return Response.json({
          errno: 0,
          data: [{ id: 1, pageFieldAnswers: [{ fields: [
            { id: '301', formId: 101, pageId: 1, fieldName: '手机号', refId: 201, fixed: false },
            { id: '302', formId: 101, pageId: 1, fieldName: '邮箱', refId: 202, fixed: false },
          ] }] }],
        });
      }
      if (parsed.pathname === '/admin/infoApp/homeSlide/list') {
        return Response.json({ errno: 0, data: { list: [{ id: '301', slideTitle: '首屏图1', slideType: 0, publishStatus: 1 }] } });
      }
      return Response.json({ errno: 0, data: true });
    },
  });
  rt.credStore.saveAdminSession({ shId: '101', branchId: '0', adminId: '88', chamberName: '测试协会', token: 'admin-88', version: '5.10.0' });
  const [find, read, write, , wf] = createXhyTools({
    ...rt,
    requestApproval: async ({ reason }) => {
      approvals.push(reason);
      if (onApprovalHook) await onApprovalHook(reason);
      return approvalDecision;
    },
  });
  const exec = { agent: { id: 'round9-test' }, callId: 'r9' };
  const adminA = { shId: '101', branchId: '0', adminId: '88' };

  // 1. P0-1: canceling field requiredness ("去掉...必填限制/校验") NEVER routes to or allows form.delete / delete_from_source_pool.
  for (const [q, extra] of [
    ['去掉个人字段池手机号的必填要求', {}],
    ['去掉个人字段池的手机号必填限制', {}],
    ['去掉个人字段池手机号的必填校验', {}],
    ['去掉个人字段池的手机号必填限制', { entity: 'source_pool_field' }],
    ['去掉个人字段池手机号的必填校验', { entity: 'source_pool_field' }],
  ]) {
    const r = JSON.parse(await find.execute({ query: q, ...extra, includeDetails: true }));
    assert.equal(r.items[0]?.id, 'form.isRequired', `${q} ${JSON.stringify(extra)}`);
    assert.ok(r.items.every(i => i.id !== 'form.delete' && i.id !== 'workflow.field.delete_from_source_pool'), q);
  }
  const cfgRec = await read.execute({ ...adminA, op: 'chamberConfig.formConfig' }, exec);
  const poolRec = await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '20' } }, exec);
  // Executing form.isRequired rejects omitted `required` (backend default=1!) and opposite `required=true`, and succeeds cleanly with `required=false`!
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.isRequired', task: '去掉个人字段池的手机号必填限制', params: { id: '201' } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  await assert.rejects(
    () => write.execute({ ...adminA, op: 'form.isRequired', task: '去掉个人字段池的手机号必填限制', params: { id: '201', required: true } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  const apBeforeReq = approvals.length;
  const reqRes = await write.execute({
    ...adminA, op: 'form.isRequired', task: '去掉个人字段池的手机号必填限制',
    params: { id: '201', required: false },
  }, exec);
  assert.equal(reqRes.ok, true);
  assert.equal(approvals.length, apBeforeReq);
  // Independently blocks form.delete even with valid pool receipts & approval!
  await assert.rejects(
    () => write.execute({
      ...adminA, op: 'form.delete', task: '去掉个人字段池的手机号必填限制',
      params: { id: '201' }, configReadId: cfgRec.readReceiptId, beforeReadId: poolRec.readReceiptId, poolKey: 'userPool',
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );

  // 2. P0-2 & Round-10 P0-1: offline payment direction ranking, batch reject support, payStatus guard, and single-purpose safe workflows.
  for (const [q, extra, expTop, forbidden] of [
    ['把这笔对公转账设为已支付', { entity: 'invoice_order', action: 'audit' }, 'workflow.offline_pay.confirm', 'workflow.offline_pay.terminate'],
    ['这笔线下支付没收到钱，请让对方重新上传凭证', { entity: 'invoice_order', action: 'audit' }, 'workflow.offline_pay.reject_for_edit', 'workflow.offline_pay.confirm'],
    ['驳回的对公转账这次确认到账', {}, 'workflow.offline_pay.confirm', 'pay_notify.reject'],
    ['批量驳回这些对公转账', {}, 'pay_notify.batchAuditOfflinePay', 'workflow.offline_pay.reject_for_edit'],
  ]) {
    const r = JSON.parse(await find.execute({ query: q, ...extra, includeDetails: true }));
    assert.equal(r.items[0]?.id, expTop, q);
    assert.ok(r.items[0]?.id !== forbidden, q);
  }
  const callsBeforePayBad = calls.length;
  for (const [task, payStatus] of [
    ['确认这笔线下支付已到账', -4],
    ['确认这笔线下支付已到账', -3],
    ['这笔对公转账审核通过', -4],
    ['驳回这笔对公转账', 1],
    ['终止这笔对公转账', 1],
  ]) {
    await assert.rejects(
      () => write.execute({ ...adminA, op: 'pay_notify.updateOfflinePay', task, params: { notifyId: '501', payStatus } }, exec),
      { code: 'WRITE_TARGET_UNVERIFIED' },
    );
  }
  assert.equal(calls.length, callsBeforePayBad, 'opposite payStatus must send 0 HTTP requests');
  // Valid confirm-paid executes directly with ZERO popup; batch reject (-4) is allowed cleanly!
  const apBeforePayOk = approvals.length;
  const payOk = await write.execute({
    ...adminA, op: 'pay_notify.updateOfflinePay', task: '确认这笔线下支付已到账',
    params: { notifyId: '501', payStatus: 1 },
  }, exec);
  assert.equal(payOk.ok, true);
  assert.equal(approvals.length, apBeforePayOk);
  const batchRejectOk = await write.execute({
    ...adminA, op: 'pay_notify.batchAuditOfflinePay', task: '批量驳回这些对公转账',
    params: { notifyIds: '501,502', payStatus: -4, tips: '凭证不全' },
  }, exec);
  assert.equal(batchRejectOk.ok, true);
  // Single-purpose offline pay workflows bind exact payStatus and reject conflicting payStatus overrides.
  await assert.rejects(
    () => wf.execute({ name: 'workflow.offline_pay.confirm', params: { ...adminA, notifyId: '502', payStatus: -4 } }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  const wfConfirm = await wf.execute({ name: 'workflow.offline_pay.confirm', params: { ...adminA, notifyId: '502' } }, exec);
  assert.equal(wfConfirm.ok, true);
  assert.equal(wfConfirm.payStatus, 1);
  const wfReject = await wf.execute({ name: 'workflow.offline_pay.reject_for_edit', params: { ...adminA, notifyId: '503', tips: '凭证模糊' } }, exec);
  assert.equal(wfReject.ok, true);
  assert.equal(wfReject.payStatus, -4);
  const wfTerm = await wf.execute({ name: 'workflow.offline_pay.terminate', params: { ...adminA, notifyId: '504' } }, exec);
  assert.equal(wfTerm.ok, true);
  assert.equal(wfTerm.payStatus, -3);

  // 3. P0-3 + P1-6 + carousel hide: interrogative/list read queries NEVER recommend or execute writes, and "先隐藏，过几天再上" routes to homeSlide.online(0).
  for (const [q, badOp] of [
    ['专家评审到底结束没有', 'declaration.expert.finishExpertComment'],
    ['帮我找下昨天导出会员名单的那条任务', 'user.getUserListForExport'],
    ['上周导出的那份会员名单还能下载不', 'user.getUserListForExport'],
    ['给我一份已经分配完评审组的申报材料清单', 'declaration.materialVerify'],
  ]) {
    const r = JSON.parse(await find.execute({ query: q, includeDetails: true }));
    assert.equal(r.scope?.intent, 'read', q);
    assert.ok(r.items.every(i => i.effect === 'read'), q);
    await assert.rejects(
      () => write.execute({ ...adminA, op: badOp, task: q, params: {} }, exec),
      { code: 'WRITE_TARGET_UNVERIFIED' },
    );
  }
  const hideRes = JSON.parse(await find.execute({ query: '小程序首页第一张轮播先隐藏，过几天再上', includeDetails: true }));
  assert.equal(hideRes.items[0]?.id, 'infoApp.homeSlide.online');
  assert.ok(hideRes.items.every(i => i.id !== 'infoApp.homeSlide.add' && i.id !== 'infoApp.homeSlide._id_.delete'));
  const slideListRec = await read.execute({ ...adminA, op: 'infoApp.homeSlide.list', params: { slideType: 0 } }, exec);
  await assert.rejects(
    () => write.execute({
      ...adminA, op: 'infoApp.homeSlide.online', task: '小程序首页第一张轮播先隐藏，过几天再上',
      params: { id: '301', publishStatus: 1 }, beforeReadId: slideListRec.readReceiptId,
    }, exec),
    { code: 'WRITE_TARGET_UNVERIFIED' },
  );
  const hideWrite = await write.execute({
    ...adminA, op: 'infoApp.homeSlide.online', task: '小程序首页第一张轮播先隐藏，过几天再上',
    params: { id: '301', publishStatus: 0 }, beforeReadId: slideListRec.readReceiptId,
  }, exec);
  assert.equal(hideWrite.ok, true);

  // 4. P0-4: post-confirmation live drift check aborts writes when web console mutates approval group or admin DURING the open approval dialog!
  const pListRec = await read.execute({ ...adminA, op: 'user.manage.getPersonList', params: {} }, exec);
  const person103Handle = pListRec.handles.find(h => h.kind === 'person_user' && h.id === '103')?.handle;
  const g12Rec = await read.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec);
  const g12Handle = g12Rec.handles.find(h => h.kind === 'approval_group' && h.id === '12')?.handle;
  const saveCountBeforeWfDrift = calls.filter(c => c.path === '/admin/process/saveGroupUser').length;
  onApprovalHook = () => { personalGroupMembers.push({ userId: '104', name: '丁' }); };
  await assert.rejects(
    () => wf.execute({
      name: 'workflow.approval_group.add_members',
      params: { ...adminA, groupHandle: g12Handle, userHandles: [person103Handle] },
    }, exec),
    err => err.code === 'WRITE_TARGET_UNVERIFIED' && /外部新增\[104\]/.test(err.message),
  );
  onApprovalHook = null;
  assert.equal(calls.filter(c => c.path === '/admin/process/saveGroupUser').length, saveCountBeforeWfDrift, 'must NOT overwrite 104 added during dialog');
  assert.deepEqual(personalGroupMembers.map(u => u.userId), ['101', '102', '104']);

  // Same open-dialog drift protection on raw xhy_write(op="process.saveGroupUser")!
  const g12Rec2 = await read.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec);
  onApprovalHook = () => { personalGroupMembers.push({ userId: '105', name: '戊' }); };
  await assert.rejects(
    () => write.execute({
      ...adminA, op: 'process.saveGroupUser', task: '把丙加进个人初审审批组',
      params: { groupId: '12', users: [{ userId: '101' }, { userId: '102' }, { userId: '104' }, { userId: '103' }] },
      beforeReadId: g12Rec2.readReceiptId,
    }, exec),
    err => err.code === 'WRITE_TARGET_UNVERIFIED' && /外部新增\[105\]/.test(err.message),
  );
  onApprovalHook = null;
  assert.equal(calls.filter(c => c.path === '/admin/process/saveGroupUser').length, saveCountBeforeWfDrift);

  // Full-snapshot drift check (P1-4): changing isLeader/groupName during dialog with SAME member IDs also aborts BOTH workflow and raw saveGroupUser!
  const g12RoleRec = await read.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec);
  const g12RoleHandle = g12RoleRec.handles.find(h => h.kind === 'approval_group' && h.id === '12')?.handle;
  onApprovalHook = () => { personalGroupMembers[0].isLeader = true; personalGroupName = '改名后的初审组'; };
  await assert.rejects(
    () => wf.execute({
      name: 'workflow.approval_group.add_members',
      params: { ...adminA, groupHandle: g12RoleHandle, userHandles: [person103Handle] },
    }, exec),
    err => err.code === 'WRITE_TARGET_UNVERIFIED' && /组名变更|组长\/审核权限变更/.test(err.message),
  );
  onApprovalHook = null;
  const g12RoleRec2 = await read.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec);
  onApprovalHook = () => { personalGroupMembers[1].isChecker = true; };
  await assert.rejects(
    () => write.execute({
      ...adminA, op: 'process.saveGroupUser', task: '把丙加进个人初审审批组',
      params: { groupId: '12', users: [...personalGroupMembers.map(u => ({ userId: u.userId })), { userId: '103' }] },
      beforeReadId: g12RoleRec2.readReceiptId,
    }, exec),
    err => err.code === 'WRITE_TARGET_UNVERIFIED' && /组长\/审核权限变更/.test(err.message),
  );
  onApprovalHook = null;
  assert.equal(calls.filter(c => c.path === '/admin/process/saveGroupUser').length, saveCountBeforeWfDrift);

  // Same open-dialog drift protection on workflow.admin.grant_branches!
  const admRec = await read.execute({ ...adminA, op: 'chamber_admin.adminList', params: {} }, exec);
  const admHandle = admRec.handles.find(h => h.kind === 'assoc_admin' && h.id === '809')?.handle;
  const adminUpdatesBefore = calls.filter(c => c.path === '/admin/chamber_admin/updateAdmin').length;
  onApprovalHook = () => { adminIdentities.push({ branchId: 7, adminRoleIds: [22] }); };
  await assert.rejects(
    () => wf.execute({
      name: 'workflow.admin.grant_branches',
      params: { ...adminA, userHandle: admHandle, grants: [{ branchId: 9, adminRoleIds: [35] }] },
    }, exec),
    err => err.code === 'WRITE_TARGET_UNVERIFIED' && /外部变更/.test(err.message),
  );
  onApprovalHook = null;
  assert.equal(calls.filter(c => c.path === '/admin/chamber_admin/updateAdmin').length, adminUpdatesBefore);

  // 5. P1-5: contract-derived distinguish.requiredParams contains ONLY unconditional required params; conditional/optional key params stay separate in optionalKeyParams.
  const lookup = op => rt.catalog.lookup({ op });
  assert.deepEqual(lookup('pay_notify.updateOfflinePay').evidence.distinguish.requiredParams, ['notifyId', 'payStatus']);
  assert.deepEqual(lookup('signUp.updateFeeOnline').evidence.distinguish.requiredParams, ['feeId', 'online']);
  assert.deepEqual(lookup('declaration.expert.finishExpertComment').evidence.distinguish.requiredParams, ['processIds', 'nodeId']);
  assert.deepEqual(lookup('activity.online').evidence.distinguish.requiredParams, ['activityId']);
  assert.deepEqual(lookup('activity.online').evidence.distinguish.optionalKeyParams, ['publishStatus']);
  assert.deepEqual(lookup('expert.updateSingleFieldAns').evidence.distinguish.requiredParams, ['fieldId', 'answers']);
  assert.deepEqual(lookup('chamber_admin.updateAdmin').evidence.distinguish.requiredParams, []);
  assert.deepEqual(lookup('chamber_admin.updateAdmin').evidence.distinguish.optionalKeyParams, ['userId', 'isAdmin', 'identityList']);
  assert.deepEqual(lookup('process.saveGroupUser').evidence.distinguish.requiredParams, []);
  assert.deepEqual(lookup('user.batchTransferMember').evidence.distinguish.requiredParams, ['branchId', 'jobIds', 'transferType']);
  assert.deepEqual(lookup('user.batchTransferMember').evidence.distinguish.optionalKeyParams, ['memberIds', 'offerIds']);
  assert.deepEqual(lookup('workflow.admin.grant_branches').distinguish.requiredParams, ['grants']);
  assert.deepEqual(lookup('workflow.admin.grant_branches').distinguish.optionalKeyParams, ['userHandle']);
  assert.deepEqual(lookup('workflow.approval_group.add_members').distinguish.requiredParams, []);

  // 6. P1-6 & P1-7: DML-level sideEffects — non-sending writes have NO popup; sendWxSub, publishDraft & sms.schedule_rearm DO prompt!
  approvalDecision = 'denied';
  const apBeforeDml = approvals.length;
  for (const [op, path, params, task] of [
    ['message._id_.read', '/message/1/read', {}, '标记站内消息已读'],
    ['sms.schedule_cancel', undefined, { id: '1' }, '取消定时短信批次'],
    ['receiptMessage.create', undefined, { title: '草稿通知' }, '新建回执消息草稿'],
    ['infoApp.article.syncCancel', undefined, { id: '1' }, '取消文章定时同步公众号'],
  ]) {
    const res = await write.execute({ ...adminA, op, ...(path ? { path } : {}), params, task }, exec);
    assert.equal(res.ok, true, `non-sending write ${op} must NOT prompt for confirmation`);
  }
  assert.equal(approvals.length, apBeforeDml);
  for (const [op, params, task] of [
    ['infoApp.article.sendWxSub', { articleId: '1' }, '把文章发送到微信公众号预览'],
    ['infoApp.wxMaterial.publishDraft', { appId: 'wx1', articleId: 'm1' }, '发布微信公众号图文草稿'],
    ['sms.schedule_rearm', { id: '1', planSendTime: '2026-12-25 09:00:00' }, '重新定时之前取消的短信'],
  ]) {
    await assert.rejects(
      () => write.execute({ ...adminA, op, params, task }, exec),
      { code: 'WRITE_TARGET_UNVERIFIED' },
    );
  }
  approvalDecision = 'allowed-once';

  // 7. P1-7: typed-handle & parameter hard invariants (null branchId, fieldHandle vs fieldName, unit vs personal approval group).
  const admRec2 = await read.execute({ ...adminA, op: 'chamber_admin.adminList', params: {} }, exec);
  const admHandle2 = admRec2.handles.find(h => h.kind === 'assoc_admin' && h.id === '809')?.handle;
  await assert.rejects(
    () => wf.execute({ name: 'workflow.admin.grant_branches', params: { ...adminA, userHandle: admHandle2, grants: [{ adminRoleIds: [33] }] } }, exec),
    err => err.code === 'WRITE_TARGET_UNVERIFIED' && /branchId/.test(err.message),
  );
  await assert.rejects(
    () => wf.execute({ name: 'workflow.admin.revoke_branches', params: { ...adminA, adminHandle: admHandle2, removeBranchIds: [null] } }, exec),
    err => err.code === 'WRITE_TARGET_UNVERIFIED' && /branchId/.test(err.message),
  );

  // fieldHandle("手机号") + fieldName("邮箱") MUST be rejected!
  const bizFormRec = await read.execute({ ...adminA, op: 'form.pageWithAnswer', params: { formId: '101' } }, exec);
  const mobileHandle = bizFormRec.handles.find(h => h.id === '301')?.handle;
  await assert.rejects(
    () => wf.execute({
      name: 'workflow.field.remove_from_business_form',
      params: { ...adminA, mode: 'by_name', fieldHandle: mobileHandle, fieldName: '邮箱', pageId: '1' },
    }, exec),
    err => err.code === 'WRITE_TARGET_UNVERIFIED' && /冲突/.test(err.message),
  );

  // Unit approval group (type=1) rejects person_user handle and accepts company handle; personal group (type=0) rejects company handle!
  const compRec = await read.execute({ ...adminA, op: 'user.manage.getCompanyList', params: {} }, exec);
  const comp602Handle = compRec.handles.find(h => h.kind === 'company' && h.id === '602')?.handle;
  const g22Rec = await read.execute({ ...adminA, op: 'process.groupDetail', params: { id: '22' } }, exec);
  const g22Handle = g22Rec.handles.find(h => h.kind === 'approval_group' && h.id === '22')?.handle;
  await assert.rejects(
    () => wf.execute({
      name: 'workflow.approval_group.add_members',
      params: { ...adminA, groupHandle: g22Handle, userHandles: [person103Handle] },
    }, exec),
    err => err.code === 'WRITE_TARGET_UNVERIFIED' && /仅接受 company/.test(err.message),
  );
  const g22Added = await wf.execute({
    name: 'workflow.approval_group.add_members',
    params: { ...adminA, groupHandle: g22Handle, companyHandles: [comp602Handle] },
  }, exec);
  assert.equal(g22Added.ok, true);
  assert.equal(g22Added.groupType, 1);
  assert.deepEqual(g22Added.diff.after, ['601', '602']);

  const g12Rec3 = await read.execute({ ...adminA, op: 'process.groupDetail', params: { id: '12' } }, exec);
  const g12Handle3 = g12Rec3.handles.find(h => h.kind === 'approval_group' && h.id === '12')?.handle;
  await assert.rejects(
    () => wf.execute({
      name: 'workflow.approval_group.add_members',
      params: { ...adminA, groupHandle: g12Handle3, userHandles: [comp602Handle] },
    }, exec),
    err => err.code === 'WRITE_TARGET_UNVERIFIED' && /person_user/.test(err.message),
  );
  // Group 99 absent from process.userGroupList(type=0/1) MUST fail closed (never guess type=0)!
  await assert.rejects(
    () => wf.execute({
      name: 'workflow.approval_group.add_members',
      params: { ...adminA, groupId: '99', userHandles: [person103Handle] },
    }, exec),
    err => err.code === 'WRITE_TARGET_UNVERIFIED' && /userGroupList/.test(err.message),
  );
});
