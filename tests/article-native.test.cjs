'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Ajv = require('ajv/dist/2020').default;

const root = path.resolve(__dirname, '..');
const moduleDir = path.join(root, 'plugins/article/module');
const manifest = JSON.parse(fs.readFileSync(path.join(moduleDir, 'module.json'), 'utf8'));
const ajv = new Ajv({ allErrors: true, strict: false });

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function validateOutput(opId, output) {
  const op = manifest.operations.find(o => o.id === opId);
  assert.ok(op, 'missing operation in manifest: ' + opId);
  const schema = JSON.parse(fs.readFileSync(path.join(moduleDir, op.outputSchema), 'utf8'));
  const check = ajv.compile(schema);
  const ok = check(output);
  assert.equal(ok, true, `${opId} output schema mismatch: ${JSON.stringify(check.errors)}`);
}

test('article@2.0.1 manifest is pure native isolated with zero child_process imports', async () => {
  assert.equal(manifest.id, 'article');
  assert.equal(manifest.version, '2.0.1');
  assert.equal(manifest.operations.length, 21);
  assert.deepEqual(
    manifest.requires.map(r => r.interface),
    ['xhy.identity/v1', 'xhy.admin.read/v1', 'xhy.admin.write/v1', 'xhy.admin.upload/v1', 'xhy.admin.ledger/v1']
  );
  for (const op of manifest.operations) {
    assert.equal(op.executor, 'isolated', `${op.id} must be isolated`);
  }
  for (const file of walkFiles(moduleDir)) {
    if (!file.endsWith('.mjs')) continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(/\bnode:child_process\b|\bchild_process\b/.test(text), false, `unexpected child_process in ${file}`);
  }

  // Verify ModuleStore.install accepts module.json + all 21 schemas
  const { ModuleStore } = await import(pathToFileURL(path.join(root, 'framework/dist/packages/registry/store.js')).href);
  const storeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'article-store-'));
  try {
    const store = new ModuleStore(path.join(storeTmp, 'store'));
    store.initialize();
    const installed = store.install(moduleDir);
    assert.equal(installed.id, 'article');
    assert.equal(installed.version, '2.0.1');
  } finally {
    fs.rmSync(storeTmp, { recursive: true, force: true });
  }

  // Verify framework least-privilege service scoping for mixed read/write domain
  const contracts = await import(pathToFileURL(path.join(root, 'framework/dist/packages/services/contracts.js')).href);
  const { frameworkDigest } = await import(pathToFileURL(path.join(root, 'framework/dist/packages/runtime/framework.js')).href);
  const provider = {
    id: 'xhy-admin-prod',
    kind: 'xhy-admin',
    origin: 'https://www.shanghuiyi.com',
    sessionDir: path.join(root, 'outputs'),
    protectScript: path.join(root, 'protect.ps1'),
    frameworkDigest: frameworkDigest(),
  };
  const platforms = {
    'xhy.identity/v1': { interface: 'xhy.identity/v1', provider, operation: 'identify', effect: 'none', serviceVersion: '1.0.0' },
    'xhy.admin.read/v1': { interface: 'xhy.admin.read/v1', provider, operation: 'read', effect: 'externalRead', serviceVersion: '1.0.0' },
    'xhy.admin.write/v1': { interface: 'xhy.admin.write/v1', provider, operation: 'write', effect: 'externalWrite', serviceVersion: '1.0.0' },
    'xhy.admin.upload/v1': { interface: 'xhy.admin.upload/v1', provider, operation: 'upload', effect: 'externalWrite', serviceVersion: '1.0.0' },
  };
  const identity = { kind: 'association', shId: '225', branchId: '0', adminId: '6730324780572664537' };
  for (const op of manifest.operations) {
    const granted = contracts.executionServices(manifest, op, platforms, identity).map(s => s.interface);
    if (op.effect === 'externalRead') {
      assert.deepEqual(granted, ['xhy.identity/v1', 'xhy.admin.read/v1'], `${op.id} read op must not get write/upload`);
    } else {
      assert.deepEqual(
        granted,
        ['xhy.identity/v1', 'xhy.admin.read/v1', 'xhy.admin.write/v1', 'xhy.admin.upload/v1'],
        `${op.id} write op services mismatch`
      );
    }
  }
});

test('article@2.0.1 all 21 native handlers pass via Mock ServiceBroker and match output schemas', async t => {
  const worker = await import(pathToFileURL(path.join(moduleDir, 'worker.mjs')).href);
  const prevCwd = process.cwd();
  const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'article-native-test-'));
  t.after(() => {
    process.chdir(prevCwd);
    fs.rmSync(baseTmp, { recursive: true, force: true });
  });

  const shId = '225';
  const branchId = '0';
  const adminId = '6730324780572664537';
  const baseSel = { target: { shId, branchId }, identity: { adminId } };

  // In-memory stateful mock backend
  const state = {
    nextCatId: 5000,
    nextArtId: 90000,
    categories: [
      { id: '101', categorySn: '101', categoryName: '测试栏目', shId, branchId: '0', online: 1, sortOrder: 1, listStyle: 1, showTime: true, list: [] },
    ],
    articles: new Map([
      [
        '80001',
        {
          id: '80001',
          shId,
          branchId: '0',
          title: '已有文章',
          categoryIds: ['101'],
          categoryName: '测试栏目',
          categorySn: '101',
          publishStatus: 0,
          publishTime: '2026-11-27 10:00:00',
          contentUrl: 'https://console.shanghuiyidisk.com/shy/225/old.txt',
          article: '<p>旧正文</p>',
          foreword: '摘要',
          thumbImg: '',
          source: '测试来源',
          visible: 3,
          showViews: true,
          openOuterLink: false,
          minaShowH5: false,
          isTop: 0,
          createTime: '2026-11-27 10:00:00',
        },
      ],
    ]),
    uploads: [],
  };

  function makeContext(subName) {
    const work = path.join(baseTmp, subName);
    fs.mkdirSync(work, { recursive: true });
    process.chdir(work);
    const artifacts = [];
    const handlers = {
      'xhy.identity/v1': async () => ({ shId, branchId, adminId, chamberName: '测试协会' }),
      'xhy.admin.read/v1': async ({ method, path: apiPath, params }) => {
        if (apiPath === '/infoApp/category/categoryList' || apiPath === '/infoApp/category/articleCategories') {
          return { errno: 0, data: structuredClone(state.categories) };
        }
        if (apiPath === '/infoApp/article/list') {
          let rows = [...state.articles.values()];
          if (params.keyword) rows = rows.filter(r => r.title.includes(params.keyword));
          if (params.publishStatus !== undefined && params.publishStatus !== '') {
            rows = rows.filter(r => Number(r.publishStatus) === Number(params.publishStatus));
          }
          if (params.categorySn) rows = rows.filter(r => String(r.categorySn) === String(params.categorySn));
          const page = Number(params.page || 1);
          const size = Number(params.size || 20);
          return { errno: 0, data: { count: rows.length, list: structuredClone(rows.slice((page - 1) * size, page * size)) } };
        }
        const m = /^\/infoApp\/article\/(\d+)\/detail$/.exec(apiPath);
        if (m && method === 'get') {
          const found = state.articles.get(m[1]);
          if (!found) return { errno: 404, errmsg: 'not found' };
          return { errno: 0, data: structuredClone(found) };
        }
        throw new Error('Unhandled mock read: ' + method + ' ' + apiPath);
      },
      'xhy.admin.write/v1': async ({ method, path: apiPath, params }) => {
        if (apiPath === '/infoApp/category/add') {
          const id = String(++state.nextCatId);
          state.categories.push({
            id,
            categorySn: id,
            categoryName: params.categoryName,
            shId,
            branchId: '0',
            online: 1,
            sortOrder: 0,
            listStyle: 1,
            showTime: true,
            list: [],
          });
          return { errno: 0, data: { id } };
        }
        if (apiPath === '/infoApp/category/update') {
          const cat = state.categories.find(c => String(c.id) === String(params.id));
          if (!cat) return { errno: 404, errmsg: 'cat not found' };
          if (params.categoryName !== undefined) cat.categoryName = params.categoryName;
          if (params.listStyle !== undefined) cat.listStyle = Number(params.listStyle);
          if (params.showTime !== undefined) cat.showTime = Boolean(params.showTime);
          return { errno: 0, data: null };
        }
        if (apiPath === '/infoApp/category/online' || apiPath === '/infoApp/category/downLine') {
          const cat = state.categories.find(c => String(c.id) === String(params.id));
          if (!cat) return { errno: 404, errmsg: 'cat not found' };
          cat.online = apiPath.endsWith('/online') ? 1 : 0;
          return { errno: 0, data: null };
        }
        if (apiPath === '/infoApp/category/move') {
          const cat = state.categories.find(c => String(c.id) === String(params.id));
          if (!cat) return { errno: 404, errmsg: 'cat not found' };
          cat.sortOrder = Number(params.sortOrder);
          return { errno: 0, data: null };
        }
        if (apiPath === '/infoApp/category/delete') {
          state.categories = state.categories.filter(c => String(c.id) !== String(params.id));
          return { errno: 0, data: null };
        }
        if (apiPath === '/infoApp/article/add') {
          const id = String(++state.nextArtId);
          const bodyRec = state.uploads.find(u => u.url === params.contentUrl);
          state.articles.set(id, {
            id,
            shId,
            branchId: String(params.branchId ?? '0'),
            title: params.title,
            categoryIds: params.categoryIds.map(String),
            categoryName: '测试栏目',
            categorySn: String(params.categoryIds[0]),
            publishStatus: Number(params.publishStatus ?? 0),
            publishTime: params.publishTime,
            contentUrl: params.contentUrl,
            article: bodyRec ? bodyRec.text : '',
            foreword: params.foreword ?? '',
            thumbImg: params.thumbImg ?? '',
            source: params.source ?? '',
            openOuterLink: Boolean(params.openOuterLink),
            remoteUrl: params.remoteUrl ?? null,
            resourceType: params.resourceType ?? null,
            visible: 3,
            showViews: true,
            minaShowH5: false,
            isTop: 0,
            createTime: '2026-11-27 11:00:00',
          });
          return { errno: 0, data: id };
        }
        if (apiPath === '/infoApp/article/update') {
          const a = state.articles.get(String(params.id));
          if (!a) return { errno: 404, errmsg: 'article not found' };
          a.title = params.title;
          a.categoryIds = params.categoryIds.map(String);
          a.publishStatus = Number(params.publishStatus);
          a.publishTime = params.publishTime;
          a.foreword = params.foreword;
          if (params.contentUrl !== a.contentUrl) {
            a.contentUrl = params.contentUrl;
            const bodyRec = state.uploads.find(u => u.url === params.contentUrl);
            a.article = bodyRec ? bodyRec.text : '<p>新正文片段验证</p>';
          }
          return { errno: 0, data: null };
        }
        if (apiPath === '/infoApp/article/copyNews') {
          const src = state.articles.get(String(params.articleId));
          const id = String(++state.nextArtId);
          state.articles.set(id, {
            ...structuredClone(src),
            id,
            publishStatus: 0,
            createTime: '2026-11-27 12:00:00',
          });
          return { errno: 0, data: null };
        }
        if (apiPath === '/infoApp/article/batchOnline') {
          for (const id of params.articleIds) {
            const a = state.articles.get(String(id));
            if (a) a.publishStatus = Number(params.online);
          }
          return { errno: 0, data: null };
        }
        if (apiPath === '/infoApp/article/batchDelete') {
          for (const id of params.articleIds) state.articles.delete(String(id));
          return { errno: 0, data: null };
        }
        throw new Error('Unhandled mock write: ' + method + ' ' + apiPath);
      },
      'xhy.admin.upload/v1': async req => {
        const contracts = await import(pathToFileURL(path.join(root, 'framework/dist/packages/services/contracts.js')).href);
        contracts.validateServiceValue('xhy.admin.upload/v1', 'input', req);
        const { kind, filePath, typeName, fileName } = req;
        assert.equal(kind, 'cos');
        const text = fs.readFileSync(filePath, 'utf8');
        const key = `shy/${shId}/${typeName}/${fileName || path.basename(filePath)}`;
        const url = `https://console.shanghuiyidisk.com/${key}`;
        state.uploads.push({ key, url, typeName, text });
        return { kind: 'cos', url, key, fileName: fileName || path.basename(filePath), bytes: Buffer.byteLength(text), sha256: '0'.repeat(64), registered: false };
      },
    };
    const grants = Object.keys(handlers).map(iface => ({ interface: iface, serviceHandle: 'h:' + iface }));
    return {
      services: grants,
      service: async (handle, payload, effectId) => {
        const iface = handle.replace(/^h:/, '');
        const fn = handlers[iface];
        assert.ok(fn, 'unknown serviceHandle: ' + handle);
        if (iface === 'xhy.admin.write/v1' || iface === 'xhy.admin.upload/v1') {
          assert.ok(typeof effectId === 'string' && effectId.length > 0, `${iface} must pass effectId`);
        }
        const output = await fn(payload);
        return { output, receipt: effectId ? { effectId, status: 'accepted' } : null };
      },
      progress: async () => {},
      artifact: async a => { artifacts.push(a); },
      artifacts,
    };
  }

  try {
    // Prepare sample HTML + 1x1 PNG + TXT attachment
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const html1 = path.join(baseTmp, 'sample.html');
    fs.writeFileSync(html1, `<p>新正文片段验证 <img src="data:image/png;base64,${pngBase64}" /></p>`);
    const coverPng = path.join(baseTmp, 'cover.png');
    fs.writeFileSync(coverPng, Buffer.from(pngBase64, 'base64'));
    const attTxt = path.join(baseTmp, 'note.txt');
    fs.writeFileSync(attTxt, '附件文本内容');

    // 1. categories
    const rCats = await worker.categories(baseSel, {}, makeContext('cats'));
    validateOutput('categories', rCats);
    assert.equal(rCats.data.categories.length, 1);

    // 2. list
    const rList = await worker.list({ ...baseSel, args: { page: 1, size: 10 } }, {}, makeContext('list'));
    validateOutput('list', rList);
    assert.equal(rList.data.count, 1);

    // 3. detail
    const rDetail = await worker.detail({ ...baseSel, args: { id: '80001' } }, {}, makeContext('detail'));
    validateOutput('detail', rDetail);
    assert.equal(rDetail.data.id, '80001');

    // 4. news.export
    const rExport = await worker['news.export']({ ...baseSel, args: { pageSize: 100 } }, {}, makeContext('export'));
    validateOutput('news.export', rExport);
    assert.equal(rExport.data.exportedCount, 1);

    // 5-10. category CRUD (create -> update -> online -> sort -> settings -> remove)
    const rCatCreate = await worker['category.create']({ ...baseSel, args: { categoryName: '临时栏目', parentSn: 0 } }, {}, makeContext('cat-create'));
    validateOutput('category.create', rCatCreate);
    const catId = rCatCreate.data.categoryId;

    const rCatUpdate = await worker['category.update']({ ...baseSel, args: { id: catId, categoryName: '临时栏目改名' } }, {}, makeContext('cat-update'));
    validateOutput('category.update', rCatUpdate);

    const rCatOnline = await worker['category.online']({ ...baseSel, args: { id: catId, online: 0 } }, {}, makeContext('cat-online'));
    validateOutput('category.online', rCatOnline);

    const rCatSort = await worker['category.sort']({ ...baseSel, args: { id: catId, sortOrder: 9 } }, {}, makeContext('cat-sort'));
    validateOutput('category.sort', rCatSort);

    const rCatSettings = await worker['category.settings']({ ...baseSel, args: { id: catId, listStyle: 2, showTime: false } }, {}, makeContext('cat-settings'));
    validateOutput('category.settings', rCatSettings);

    const rCatRemove = await worker['category.remove']({ ...baseSel, args: { id: catId, confirmId: catId } }, {}, makeContext('cat-remove'));
    validateOutput('category.remove', rCatRemove);

    // 11. draft.create
    const rDraft = await worker['draft.create']({
      ...baseSel,
      args: { title: '草稿一', htmlFile: html1, categoryIds: ['101'] },
    }, {}, makeContext('draft-create'));
    validateOutput('draft.create', rDraft);
    const draftId = rDraft.data.articleId;

    // 12. drafts.create
    const rDrafts = await worker['drafts.create']({
      ...baseSel,
      args: { articles: [{ title: '批量草稿A', htmlFile: html1, categoryIds: ['101'] }] },
    }, {}, makeContext('drafts-create'));
    validateOutput('drafts.create', rDrafts);

    // 13. migrate (body + cover + attachment + external) with isolated ledgerDir
    const ledgerDir = path.join(baseTmp, 'migrate-ledger');
    const migrateInput = {
      schemaVersion: 1,
      target: { shId },
      identity: { branchId, adminId },
      publication: 'draft',
      ledgerDir,
      articles: [
        {
          source: { namespace: 'test', id: 'm1' },
          kind: 'body',
          categoryIds: ['101'],
          title: '迁移正文篇',
          publishTime: '2026-11-27 10:00:00',
          htmlFile: html1,
          cover: { file: coverPng },
          attachments: [{ name: '说明.txt', file: attTxt }],
        },
        {
          source: { namespace: 'test', id: 'm2' },
          kind: 'external',
          categoryIds: ['101'],
          title: '迁移外链篇',
          publishTime: '2026-11-27 10:05:00',
          remoteUrl: 'https://example.com/news/1',
        },
      ],
    };
    const rMigrate = await worker.migrate(migrateInput, {}, makeContext('migrate'));
    validateOutput('migrate', rMigrate);
    assert.equal(rMigrate.counts.recordVerified, 2);
    assert.equal(rMigrate.counts.requestAccepted, 2);

    // 13b. Independent second migrate task with identical source reuses existing articles without duplicate creation
    const countBeforeReuse = state.articles.size;
    const rMigrateRepeat = await worker.migrate(migrateInput, {}, makeContext('migrate-repeat'));
    validateOutput('migrate', rMigrateRepeat);
    assert.equal(state.articles.size, countBeforeReuse, 'repeat migrate must NOT create duplicate articles');
    assert.equal(rMigrateRepeat.counts.requestAccepted, 0);
    assert.equal(rMigrateRepeat.counts.recordVerified, 2);
    assert.deepEqual(rMigrateRepeat.records.map(r => r.articleId), rMigrate.records.map(r => r.articleId));
    assert.deepEqual(rMigrateRepeat.records.map(r => r.status), ['reused', 'reused']);

    // 13c. If an already-migrated article is deleted online, repeat migrate cleanly supersedes and recreates it
    state.articles.delete(rMigrate.records[1].articleId);
    const rMigrateAfterDelete = await worker.migrate(migrateInput, {}, makeContext('migrate-after-del'));
    validateOutput('migrate', rMigrateAfterDelete);
    assert.equal(rMigrateAfterDelete.records[0].status, 'reused');
    assert.equal(rMigrateAfterDelete.records[0].articleId, rMigrate.records[0].articleId);
    assert.equal(rMigrateAfterDelete.records[1].status, 'verified');
    assert.notEqual(rMigrateAfterDelete.records[1].articleId, rMigrate.records[1].articleId);

    // 14. edit
    const rEdit = await worker.edit({
      ...baseSel,
      args: { articleId: draftId, expectedTitle: '草稿一', newTitle: '草稿一改名', foreword: '新摘要', categoryIds: ['101'] },
    }, {}, makeContext('edit'));
    validateOutput('edit', rEdit);

    // 15. body.edit
    const rBodyEdit = await worker['body.edit']({
      ...baseSel,
      args: {
        articleId: draftId,
        expectedTitle: '草稿一改名',
        contentUrl: 'https://console.shanghuiyidisk.com/shy/225/replaced.txt',
        expectedSnippet: '新正文片段验证',
      },
    }, {}, makeContext('body-edit'));
    validateOutput('body.edit', rBodyEdit);

    // 16. body.upload (direct COS upload without temp article)
    const rBodyUpload = await worker['body.upload']({
      ...baseSel,
      args: {
        articleId: draftId,
        expectedTitle: '草稿一改名',
        htmlFile: html1,
        expectedSnippet: '新正文片段验证',
      },
    }, {}, makeContext('body-upload'));
    validateOutput('body.upload', rBodyUpload);
    assert.ok(rBodyUpload.data.afterContentUrl.startsWith('https://console.shanghuiyidisk.com/shy/225/fullInput/'));

    // 17. publish (online 1 -> 0)
    const rPublish = await worker.publish({
      ...baseSel,
      args: { articleIds: [draftId], online: 1, expectedTitle: '草稿一改名' },
    }, {}, makeContext('publish'));
    validateOutput('publish', rPublish);

    // 18. schedules.create
    const rSchedCreate = await worker['schedules.create']({
      ...baseSel,
      args: { articles: [{ articleId: draftId, expectedTitle: '草稿一改名', publishTime: '2099-01-01 12:00:00' }] },
    }, {}, makeContext('sched-create'));
    validateOutput('schedules.create', rSchedCreate);

    // 19. schedules.cancel
    const rSchedCancel = await worker['schedules.cancel']({
      ...baseSel,
      args: { articles: [{ articleId: draftId, expectedTitle: '草稿一改名' }] },
    }, {}, makeContext('sched-cancel'));
    validateOutput('schedules.cancel', rSchedCancel);

    // 20. copy
    const rCopy = await worker.copy({
      ...baseSel,
      args: { sourceId: draftId, expectedTitle: '草稿一改名', categoryIds: ['101'] },
    }, {}, makeContext('copy'));
    validateOutput('copy', rCopy);
    const copyId = rCopy.data.newArticleId;

    // 21. delete
    const rDelete = await worker.delete({
      ...baseSel,
      args: { articleIds: [copyId, draftId], expectedTitle: '草稿一改名' },
    }, {}, makeContext('delete'));
    validateOutput('delete', rDelete);
    assert.equal(rDelete.data.deletedCount, 2);
  } finally {
    process.chdir(prevCwd);
  }
});

test('article.delete checks expectedTitle pre-delete and verifies EVERY target ID individually (no page-2 false positive)', async t => {
  const worker = await import(pathToFileURL(path.join(root, 'plugins/article/module/worker.mjs')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-article-del-p1-'));
  const prevCwd = process.cwd();
  t.after(() => {
    process.chdir(prevCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const shId = '225', branchId = '0', adminId = '6730324780572664537';
  const baseSel = { target: { shId, branchId }, identity: { adminId } };

  // Build 25 same-title articles so target '90025' is on page 2 if searched by list!
  const articles = new Map();
  for (let i = 1; i <= 25; i++) {
    const id = String(90000 + i);
    articles.set(id, { id, shId, branchId, title: '重名测试标题', deleted: false });
  }
  let deleteCalls = 0;
  let simulateBrokenDelete = false;
  let simulateSoftDelete = false;

  const makeCtx = name => {
    const work = path.join(tmp, name);
    fs.mkdirSync(work, { recursive: true });
    process.chdir(work);
    const grants = ['xhy.identity/v1', 'xhy.admin.read/v1', 'xhy.admin.write/v1'].map(i => ({ interface: i, serviceHandle: 'h:' + i }));
    return {
      services: grants,
      async service(handle, payload) {
        const iface = handle.replace(/^h:/, '');
        if (iface === 'xhy.identity/v1') return { output: { shId, branchId, adminId } };
        if (iface === 'xhy.admin.read/v1') {
          const m = /^\/infoApp\/article\/(\d+)\/detail$/.exec(payload.path);
          if (m) {
            const rec = articles.get(m[1]);
            if (!rec) return { output: { errno: 447, errmsg: 'not found', data: null } };
            return { output: { errno: 0, data: structuredClone(rec) } };
          }
          throw new Error('unexpected read: ' + payload.path);
        }
        if (iface === 'xhy.admin.write/v1' && payload.path === '/infoApp/article/batchDelete') {
          deleteCalls += 1;
          if (!simulateBrokenDelete) {
            for (const id of payload.params.articleIds) {
              if (simulateSoftDelete) articles.get(String(id)).deleted = true;
              else articles.delete(String(id));
            }
          }
          return { output: { errno: 0, data: null } };
        }
        throw new Error('unexpected service: ' + iface + ' ' + payload.path);
      },
      artifact: async a => a,
      progress: async () => {},
    };
  };

  // Case 1: mismatched expectedTitle stops BEFORE sending batchDelete
  await assert.rejects(
    () => worker.delete({ ...baseSel, args: { articleIds: ['90025'], expectedTitle: '完全不匹配的标题' } }, {}, makeCtx('mismatch')),
    /标题核对不匹配/
  );
  assert.equal(deleteCalls, 0);

  // Case 2: target on page 2 remains active after batchDelete -> MUST FAIL (no page-1 false positive)
  simulateBrokenDelete = true;
  await assert.rejects(
    () => worker.delete({ ...baseSel, args: { articleIds: ['90025'], expectedTitle: '重名测试标题' } }, {}, makeCtx('still-alive')),
    /未全部确认删除/
  );

  // Case 3: soft-delete (errno=0, data.deleted=true — exact live shId:225 contract) passes per-ID verification
  simulateBrokenDelete = false;
  simulateSoftDelete = true;
  const rSoft = await worker.delete({ ...baseSel, args: { articleIds: ['90024', '90025'], expectedTitle: '重名测试标题' } }, {}, makeCtx('soft-delete'));
  assert.equal(rSoft.data.deletedCount, 2);
  assert.equal(rSoft.data.verifyCount, 0);

  // Case 4: errno=0 with data=null MUST NOT be treated as confirmed deleted (host normalizes missing data to null)
  const nullWork = path.join(tmp, 'null-data-readback');
  fs.mkdirSync(nullWork, { recursive: true });
  process.chdir(nullWork);
  let deletedNull = false;
  const nullCtx = {
    services: ['xhy.identity/v1', 'xhy.admin.read/v1', 'xhy.admin.write/v1'].map(i => ({ interface: i, serviceHandle: 'h:' + i })),
    async service(handle, payload) {
      const iface = handle.replace(/^h:/, '');
      if (iface === 'xhy.identity/v1') return { output: { shId, branchId, adminId } };
      if (iface === 'xhy.admin.read/v1') {
        if (!deletedNull) return { output: { errno: 0, data: { id: '90001', shId, branchId, title: '重名测试标题', deleted: false } } };
        return { output: { errno: 0, data: null } };
      }
      if (iface === 'xhy.admin.write/v1' && payload.path === '/infoApp/article/batchDelete') {
        deletedNull = true;
        return { output: { errno: 0, data: null } };
      }
      throw new Error('unexpected: ' + iface + ' ' + payload.path);
    },
    artifact: async a => a,
    progress: async () => {},
  };
  await assert.rejects(
    () => worker.delete({ ...baseSel, args: { articleIds: ['90001'], expectedTitle: '重名测试标题' } }, {}, nullCtx),
    /待核验=90001/
  );
  const nullReport = JSON.parse(fs.readFileSync(path.join(nullWork, 'article-delete-verify.json'), 'utf8'));
  assert.equal(nullReport.status, 'incomplete');
  assert.equal(nullReport.confirmedDeletedCount, 0);
  assert.equal(nullReport.pendingVerifyCount, 1);
  assert.equal(nullReport.results[0].reason, 'empty-detail-unconfirmed');

  // Case 5: mixed batch (one confirmed soft-deleted, one readback timeout) commits partial evidence before failing
  const mixWork = path.join(tmp, 'mixed-batch-readback');
  fs.mkdirSync(mixWork, { recursive: true });
  process.chdir(mixWork);
  let mixDeleted = false;
  const mixCtx = {
    services: ['xhy.identity/v1', 'xhy.admin.read/v1', 'xhy.admin.write/v1'].map(i => ({ interface: i, serviceHandle: 'h:' + i })),
    async service(handle, payload) {
      const iface = handle.replace(/^h:/, '');
      if (iface === 'xhy.identity/v1') return { output: { shId, branchId, adminId } };
      if (iface === 'xhy.admin.read/v1') {
        if (!mixDeleted) {
          const id = /^\/infoApp\/article\/(\d+)\/detail$/.exec(payload.path)[1];
          return { output: { errno: 0, data: { id, shId, branchId, title: '重名测试标题', deleted: false } } };
        }
        if (payload.path.includes('/90002/')) return { output: { errno: 0, data: { id: '90002', shId, branchId, title: '重名测试标题', deleted: true } } };
        throw new Error('simulated timeout on 90003');
      }
      if (iface === 'xhy.admin.write/v1' && payload.path === '/infoApp/article/batchDelete') {
        mixDeleted = true;
        return { output: { errno: 0, data: null } };
      }
      throw new Error('unexpected: ' + iface + ' ' + payload.path);
    },
    artifact: async a => a,
    progress: async () => {},
  };
  await assert.rejects(
    () => worker.delete({ ...baseSel, args: { articleIds: ['90002', '90003'], expectedTitle: '重名测试标题' } }, {}, mixCtx),
    /待核验=90003/
  );
  const mixReport = JSON.parse(fs.readFileSync(path.join(mixWork, 'article-delete-verify.json'), 'utf8'));
  assert.equal(mixReport.status, 'incomplete');
  assert.equal(mixReport.confirmedDeletedCount, 1);
  assert.equal(mixReport.pendingVerifyCount, 1);
  assert.equal(mixReport.results.find(r => r.id === '90002').status, 'deleted');
  assert.equal(mixReport.results.find(r => r.id === '90003').status, 'pending-verify');
});

test('article.migrate shares host xhy.admin.ledger/v1 across independent tasks without ledgerDir, isolates by shId, rejects namespace-only source & publishStatus mismatch', async t => {
  const crypto = require('node:crypto');
  const fw = rel => import(pathToFileURL(path.join(root, 'framework/dist', rel)).href);
  const { ServiceBroker } = await fw('packages/services/broker.js');
  const { checkIdentity, checkProvider } = await fw('packages/services/contracts.js');
  const { registerAdminTransport, resetAdminTransport } = await fw('packages/services/xhy-admin.js');
  const { frameworkDigest } = await fw('packages/runtime/framework.js');
  const worker = await import(pathToFileURL(path.join(root, 'plugins/article/module/worker.mjs')).href);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-article-ledger-host-'));
  const prevCwd = process.cwd();
  t.after(() => {
    process.chdir(prevCwd);
    resetAdminTransport();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const stateDir = path.join(tmp, 'store-state');
  const provider = checkProvider({
    id: 'xhy-admin-ledger-test', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com',
    sessionDir: path.join(tmp, 'sessions'), protectScript: path.join(root, 'protect.ps1'), frameworkDigest: frameworkDigest(),
  });

  let nextArtId = 95000;
  const articles = new Map();
  let addCalls = 0;

  async function runTask({ name, shId, publication = 'draft', source = { namespace: 'wechat', id: 'art-100' } }) {
    const branchId = '0', adminId = '6730324780572664537';
    registerAdminTransport({
      loadSession: () => ({ schema: 1, shId, branchId, adminId, token: 'TOK-' + shId, zToken: 'ZTOK-' + shId, version: 'v1', expired: false }),
      fetcher: async (url, init) => {
        const p = new URL(url).pathname.replace(/^\/admin/, '');
        if (p === '/infoApp/category/categoryList' || p === '/infoApp/category/articleCategories') {
          return { ok: true, status: 200, async text() { return JSON.stringify({ errno: 0, data: [{ id: '101', categorySn: '101', categoryName: '新闻', shId, branchId }] }); } };
        }
        if (p === '/infoApp/article/add') {
          addCalls += 1;
          const body = JSON.parse(init.body);
          const id = String(++nextArtId);
          articles.set(id, {
            id, shId, branchId, title: body.title, publishStatus: body.publishStatus,
            publishTime: body.publishTime, categoryIds: body.categoryIds, thumbImg: body.thumbImg || '',
            remoteUrl: body.remoteUrl || '', resourceType: body.resourceType ?? 0, deleted: false,
          });
          return { ok: true, status: 200, async text() { return JSON.stringify({ errno: 0, data: id }); } };
        }
        const m = /^\/infoApp\/article\/(\d+)\/detail$/.exec(p);
        if (m) {
          const rec = articles.get(m[1]);
          if (!rec) return { ok: true, status: 200, async text() { return '{"errno":447,"errmsg":"not found","data":null}'; } };
          return { ok: true, status: 200, async text() { return JSON.stringify({ errno: 0, data: rec }); } };
        }
        if (p === '/infoApp/article/list') {
          const list = [...articles.values()].filter(r => r.shId === shId && !r.deleted);
          return { ok: true, status: 200, async text() { return JSON.stringify({ errno: 0, data: { count: list.length, list } }); } };
        }
        throw new Error('unexpected url: ' + url);
      },
    });

    const work = path.join(tmp, name);
    fs.mkdirSync(work, { recursive: true });
    process.chdir(work);
    const identity = checkIdentity({ kind: 'association', shId, branchId, adminId });
    const bindings = [
      { provider, interface: 'xhy.identity/v1', operation: 'identify', effect: 'none', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' },
      { provider, interface: 'xhy.admin.read/v1', operation: 'read', effect: 'externalRead', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' },
      { provider, interface: 'xhy.admin.write/v1', operation: 'write', effect: 'externalWrite', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' },
      { provider, interface: 'xhy.admin.ledger/v1', operation: 'ledger', effect: 'none', serviceVersion: '1.0.0', source: 'platform', scope: 'identity' },
    ];
    const corr = { runId: crypto.randomUUID(), invocationId: crypto.randomUUID(), attemptId: crypto.randomUUID() };
    const broker = new ServiceBroker({ correlation: corr, identity, services: bindings, stateDir, record: () => {} });
    let seq = 0;
    try {
      const ctx = {
        services: broker.grants(),
        async service(handle, payload, effectId) {
          const reqId = `r-${++seq}`;
          if (effectId !== undefined) {
            const reply = await broker.invokeService(corr, handle, reqId, payload, effectId);
            if (reply.error) throw reply.error;
            return reply;
          }
          return { requestId: reqId, status: 'ok', output: await broker.invoke(corr, handle, reqId, payload) };
        },
        artifact: async a => a,
        progress: async () => {},
      };
      // Note: deliberately OMITS ledgerDir so worker uses host xhy.admin.ledger/v1!
      return await worker.migrate({
        schemaVersion: 1,
        target: { shId },
        identity: { branchId, adminId },
        publication,
        articles: [{
          source,
          kind: 'external',
          categoryIds: ['101'],
          title: '宿主账本去重测试',
          publishTime: '2026-11-27 10:00:00',
          remoteUrl: 'https://example.com/a/100',
        }],
      }, {}, ctx);
    } finally {
      broker.revoke();
    }
  }

  // 1. Source with only namespace (missing id and url) is rejected before any write
  await assert.rejects(
    () => runTask({ name: 'bad-source', shId: '225', source: { namespace: 'wechat' } }),
    /必须同时包含非空 namespace 及 id 或 url/
  );
  assert.equal(addCalls, 0);

  // 2. Task 1 creates draft in shId 225 without ledgerDir
  const r1 = await runTask({ name: 'task-1', shId: '225', publication: 'draft' });
  assert.equal(r1.counts.requestAccepted, 1);
  assert.equal(r1.records[0].status, 'verified');
  const firstId = r1.records[0].articleId;
  assert.equal(addCalls, 1);

  // 3. Independent Task 2 in separate workdir reuses via host ledger without creating duplicate
  const r2 = await runTask({ name: 'task-2', shId: '225', publication: 'draft' });
  assert.equal(r2.counts.requestAccepted, 0);
  assert.equal(r2.records[0].status, 'reused');
  assert.equal(r2.records[0].articleId, firstId);
  assert.equal(addCalls, 1);

  // 4. Task 3 requesting publication=published against existing draft MUST fail with original articleId (no silent reuse, no duplicate)
  await assert.rejects(
    () => runTask({ name: 'task-3-mismatch', shId: '225', publication: 'published' }),
    new RegExp(`已迁移至文章 ${firstId}.*不一致`)
  );
  assert.equal(addCalls, 1);

  // 5. Task 4 for a different shId (226) with identical source creates independently (scoped isolation)
  const r4 = await runTask({ name: 'task-4-other-shid', shId: '226', publication: 'draft' });
  assert.equal(r4.counts.requestAccepted, 1);
  assert.notEqual(r4.records[0].articleId, firstId);
  assert.equal(addCalls, 2);
});
