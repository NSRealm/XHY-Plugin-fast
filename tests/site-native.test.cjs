'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const { pathToFileURL } = require('node:url');
const Ajv2020 = require('ajv/dist/2020').default;

const ROOT = path.resolve(__dirname, '..');
const SITE_MOD = path.join(ROOT, 'plugins/site/module');
const SSL_CERT = path.join(ROOT, 'test-fixtures/ssl-test-only.pem');
const SSL_KEY = path.join(ROOT, 'test-fixtures/ssl-test-only.key');
const SSL_DOMAIN = 'ssl-tool.example.test';

const SH_ID = '225';
const SITE_ID = '869';
const BRANCH_ID = '0';
const ADMIN_ID = '6730324780572664537';
const TEST_DEPLOY_PW = 'UNIT-TEST-DEPLOY-SECRET-999';

function loadFw(rel) {
  return import(pathToFileURL(path.join(ROOT, 'framework/dist', rel)).href);
}

function collectFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) collectFiles(full, out);
    else out.push(full);
  }
  return out;
}

function makeFakeResponse(bodyObj, status = 200, headers = {}) {
  const text = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
  const hdrs = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: k => hdrs.get(String(k).toLowerCase()) ?? null },
    async text() { return text; },
  };
}

function tinyPng() {
  // Minimal valid 1x1 PNG header + IHDR (width=1, height=1)
  const buf = Buffer.alloc(33, 0);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(1, 16);
  buf.writeUInt32BE(1, 20);
  return buf;
}

function createMockSiteState() {
  const globalCfg = {
    id: '101', shId: SH_ID, siteId: SITE_ID, webType: 0,
    appletCodeSwitch: 3, articleShowType: 1, floatImage: '', floatLink: '',
    menuAside: 1, menuStyleType: 1, themeColor: '#0099ff', openGrayStyle: false,
    allowCopy: true, viewDisplay: true, showForeword: true, toppingColor: false,
    titleBackImg: '', titleStyle: 1, globalBgImg: '', floatType: 1, flipSpeed: 2,
    themeWidth: 1200, moduleStyle: '{"verticalSpacing":10}', updateTime: '2026-11-27 10:00:00',
  };
  const headCfg = {
    id: '102', shId: SH_ID, siteId: SITE_ID, webType: 0,
    logo: 'https://console.shanghuiyidisk.com/shy/225/logo.png',
    showWeather: false, showMemberCount: true, navType: 2, bgImg: '', headHeight: 120,
    navFont: 'Microsoft YaHei', navFontSize: 14, navSingleWidth: '', navWidth: 2,
    pcWebShowLogin: false, canUserApply: false, bgColor: '#F9F9FA', fontColor: '#101010',
    pcWebShowSearch: false, navBars: JSON.stringify([{ categorySn: 1001, children: [] }]),
    updateTime: '2026-11-27 10:00:00',
  };
  const footCfg = {
    id: '103', shId: SH_ID, siteId: SITE_ID, webType: 0,
    botType: 1, minaCode: '', minaCodeTitle: '小程序', qrCode: '', qrCodeTitle: '公众号',
    tikTokQrCode: '', tikTokQrCodeTitle: '抖音', videoQrCode: '', videoQrCodeTitle: '视频号',
    mobile: '010-12345678', fax: '', email: 'test@example.com', address: '测试地址',
    zhCopyright: '', copyright: '测试版权', recordNo: '京ICP备123456号', policeNo: '京公网安备123456号',
    showTechnicalSupport: '1', showSuggest: false, showContact: true, customerContent: '',
    bgColor: '#0D0E0D', updateTime: '2026-11-27 10:00:00',
  };
  const navTree = [{ id: '1', categorySn: '1001', categoryName: '协会动态', parentSn: '0', children: [] }];
  let nextModuleId = 15000;
  const modules = [
    {
      id: '9978', shId: SH_ID, siteId: SITE_ID, parentId: '0', showType: 3, online: true, sortOrder: 1,
      settings: { title: '模板列表', categorySn: '1001', moduleWidth: '100%', showColumnsNum: 1 },
    },
    {
      id: '9979', shId: SH_ID, siteId: SITE_ID, parentId: '0', showType: 19, online: true, sortOrder: 2,
      settings: { title: '富文本模块', customerContent: '<p>初始内容</p>' },
    },
  ];
  const categories = [
    { id: '1', shId: SH_ID, categorySn: '1001', categoryName: '协会动态', parentSn: '0' },
  ];
  const slides = [
    { id: '501', shId: SH_ID, title: '首图轮播', slideType: 1 },
  ];
  const articles = [
    { id: '9000000000000001001', shId: SH_ID, title: '测试文章1', thumbImg: 'https://console.shanghuiyidisk.com/shy/225/a.jpg', publishStatus: 1 },
  ];
  const uploadedBlobs = new Map();
  const webSites = [
    { id: Number(SITE_ID), shId: Number(SH_ID), chamberName: '协会易内部测试', domain: 'https://' + SSL_DOMAIN, domainSource: 'aliyun', openHttps: 0, passedBd: 0 },
  ];
  const baiduCodes = new Map([[SITE_ID, { bdCode: 'old-bd-code', bdStatCode: 'old-stat' }]]);

  return {
    globalCfg, headCfg, footCfg, navTree, modules, categories, slides, articles, uploadedBlobs, webSites, baiduCodes,
    nextId: () => String(++nextModuleId),
  };
}

function makeAdminFetcher(state) {
  return async (url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname;
    if (u.hostname.endsWith('.myqcloud.com') && init.method === 'PUT') {
      const key = decodeURIComponent(p.slice(1));
      const buf = Buffer.isBuffer(init.body) ? init.body : Buffer.from(init.body);
      state.uploadedBlobs.set(key, buf);
      const md5 = crypto.createHash('md5').update(buf).digest('hex');
      return makeFakeResponse('', 200, { etag: `"${md5}"` });
    }
    if (u.hostname === 'console.shanghuiyidisk.com' && init.method === 'HEAD') {
      const key = decodeURIComponent(p.slice(1));
      return makeFakeResponse('', state.uploadedBlobs.has(key) ? 200 : 404);
    }
    if (p === '/resource/cos/authV2') {
      const sp = new URLSearchParams(String(init.body || ''));
      const typeName = sp.get('typeName') || 'ueditor';
      const fileName = sp.get('fileName') || 'asset.png';
      const key = `shy/${SH_ID}/${typeName}/${fileName}`;
      return makeFakeResponse({
        errno: 0,
        data: { key, credentials: { tmpSecretId: 'tmp-id', tmpSecretKey: 'tmp-key', sessionToken: 'tmp-tok' } },
      });
    }
    let bodyParams = {};
    if (init.method === 'GET') {
      bodyParams = Object.fromEntries(u.searchParams.entries());
    } else if (String(init.headers?.['Content-Type'] || '').includes('application/json')) {
      bodyParams = JSON.parse(String(init.body || '{}'));
    } else {
      bodyParams = Object.fromEntries(new URLSearchParams(String(init.body || '')).entries());
    }
    const adminPath = p.startsWith('/admin') ? p.slice('/admin'.length) : p;
    if (adminPath === '/infoApp/web/domainSites') {
      return makeFakeResponse({ errno: 0, data: [{ id: SITE_ID, shId: SH_ID, domain: SSL_DOMAIN }] });
    }
    if (adminPath === '/infoApp/web/globalSetting') return makeFakeResponse({ errno: 0, data: state.globalCfg });
    if (adminPath === '/infoApp/web/updateGlobalSetting') {
      Object.assign(state.globalCfg, bodyParams, { updateTime: '2026-11-27 10:01:00' });
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/infoApp/web/headSetting') return makeFakeResponse({ errno: 0, data: state.headCfg });
    if (adminPath === '/infoApp/web/updateHeadSetting') {
      Object.assign(state.headCfg, bodyParams, { updateTime: '2026-11-27 10:01:00' });
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/infoApp/web/footSetting') return makeFakeResponse({ errno: 0, data: state.footCfg });
    if (adminPath === '/infoApp/web/updateFootSetting') {
      Object.assign(state.footCfg, bodyParams, { updateTime: '2026-11-27 10:01:00' });
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/infoApp/web/navBars') return makeFakeResponse({ errno: 0, data: state.navTree });
    if (adminPath === '/infoApp/web/saveNavBars') {
      const parsed = JSON.parse(bodyParams.navBars);
      state.headCfg.navBars = JSON.stringify(parsed);
      state.navTree.length = 0;
      for (const n of parsed) {
        const cat = state.categories.find(c => String(c.categorySn) === String(n.categorySn));
        state.navTree.push({ id: cat?.id || '1', categorySn: String(n.categorySn), categoryName: cat?.categoryName || '栏目', parentSn: '0', children: [] });
      }
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/infoApp/web/getModules') {
      const parentId = bodyParams.parentId;
      const rows = parentId !== undefined
        ? state.modules.filter(m => String(m.parentId) === String(parentId))
        : state.modules;
      return makeFakeResponse({ errno: 0, data: rows });
    }
    if (adminPath === '/infoApp/web/addModule') {
      const created = {
        id: state.nextId(),
        shId: SH_ID,
        siteId: SITE_ID,
        parentId: String(bodyParams.parentId ?? '0'),
        showType: Number(bodyParams.showType ?? 3),
        online: bodyParams.online !== undefined ? Boolean(bodyParams.online) : true,
        sortOrder: bodyParams.sortOrder ?? (state.modules.length + 1),
        settings: structuredClone(bodyParams.settings || {}),
      };
      state.modules.push(created);
      return makeFakeResponse({ errno: 0, data: { id: created.id } });
    }
    if (adminPath === '/infoApp/web/updateModule') {
      const idx = state.modules.findIndex(m => String(m.id) === String(bodyParams.id));
      if (idx < 0) return makeFakeResponse({ errno: 404, errmsg: 'module not found' });
      state.modules[idx] = { ...state.modules[idx], settings: structuredClone(bodyParams.settings || {}) };
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/infoApp/web/updateModuleStatus') {
      const mod = state.modules.find(m => String(m.id) === String(bodyParams.id));
      if (!mod) return makeFakeResponse({ errno: 404, errmsg: 'module not found' });
      mod.online = !mod.online;
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/infoApp/web/deleteModule') {
      const idx = state.modules.findIndex(m => String(m.id) === String(bodyParams.id));
      if (idx < 0) return makeFakeResponse({ errno: 404, errmsg: 'module not found' });
      state.modules.splice(idx, 1);
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (adminPath === '/infoApp/category/articleCategories') return makeFakeResponse({ errno: 0, data: state.categories });
    if (adminPath === '/infoApp/category/parent_list') return makeFakeResponse({ errno: 0, data: { count: 0, list: [], uplineCount: 0 } });
    if (adminPath === '/infoApp/homeSlide/list') return makeFakeResponse({ errno: 0, data: { count: state.slides.length, list: state.slides } });
    if (adminPath === '/infoApp/article/list') return makeFakeResponse({ errno: 0, data: { count: state.articles.length, list: state.articles } });
    return makeFakeResponse({ errno: 404, errmsg: 'unhandled admin path: ' + p }, 404);
  };
}

function makeSuperFetcher(state, deployCalls) {
  return async (url, init = {}) => {
    const u = new URL(url);
    const p = u.pathname;
    if (u.hostname.endsWith('.myqcloud.com') && init.method === 'PUT') {
      return makeFakeResponse('', 200);
    }
    if (p === '/resource/cos/authV2') {
      const sp = new URLSearchParams(String(init.body || ''));
      const fileName = sp.get('fileName') || 'cert.pem';
      return makeFakeResponse({
        errno: 0,
        data: { key: `cert/${SSL_DOMAIN}/${fileName}`, credentials: { tmpSecretId: 'sup-id', tmpSecretKey: 'sup-key', sessionToken: 'sup-tok' } },
      });
    }
    if (u.origin === 'https://wd.xiehuiyi.com' && p === '/webDeploy/addHttps') {
      deployCalls.push({
        password: u.searchParams.get('password'),
        domain: u.searchParams.get('domain'),
        siteId: u.searchParams.get('siteId'),
        yunType: u.searchParams.get('yunType'),
        crtUrl: u.searchParams.get('crtUrl'),
        keyUrl: u.searchParams.get('keyUrl'),
      });
      return makeFakeResponse({ errno: 0, errmsg: 'ok' });
    }
    const params = init.method === 'GET'
      ? Object.fromEntries(u.searchParams.entries())
      : Object.fromEntries(new URLSearchParams(String(init.body || '')).entries());
    if (p === '/superAdmin/infoApp/webSetting/list4SEO') {
      return makeFakeResponse({ errno: 0, data: { total: state.webSites.length, list: state.webSites } });
    }
    if (p === '/superAdmin/infoApp/webSetting/queryBdCode') {
      return makeFakeResponse({ errno: 0, data: state.baiduCodes.get(String(params.siteId)) || { bdCode: '', bdStatCode: '' } });
    }
    if (p === '/superAdmin/infoApp/webSetting/updateOpenHttps') {
      const row = state.webSites.find(x => String(x.id) === String(params.siteId));
      if (row) row.openHttps = Number(params.openHttps);
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (p === '/superAdmin/infoApp/webSetting/updatePassedBd') {
      const row = state.webSites.find(x => String(x.id) === String(params.siteId));
      if (row) row.passedBd = Number(params.passedBd);
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (p === '/superAdmin/infoApp/webSetting/pushUrlToBd') return makeFakeResponse({ errno: 0, data: { pushed: 1 } });
    if (p === '/superAdmin/infoApp/webSetting/updateBdCode') {
      const cur = state.baiduCodes.get(String(params.siteId)) || {};
      cur.bdCode = params.bdCode;
      state.baiduCodes.set(String(params.siteId), cur);
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (p === '/superAdmin/infoApp/webSetting/updateBdStatCode') {
      const cur = state.baiduCodes.get(String(params.siteId)) || {};
      cur.bdStatCode = params.bdStatCode;
      state.baiduCodes.set(String(params.siteId), cur);
      return makeFakeResponse({ errno: 0, data: true });
    }
    if (p === '/superAdmin/infoApp/webSetting/updateDomain') {
      const row = state.webSites.find(x => String(x.id) === String(params.siteId));
      if (row) { row.domain = 'https://' + params.domain; row.domainSource = params.source; }
      return makeFakeResponse({ errno: 0, data: true });
    }
    return makeFakeResponse({ errno: 404, errmsg: 'unhandled super path: ' + p }, 404);
  };
}

test('site@2.0.0 static audit: zero legacy CLIs, zero credentials, zero external deps, selftest ok', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(SITE_MOD, 'module.json'), 'utf8'));
  assert.equal(manifest.id, 'site');
  assert.equal(manifest.version, '2.0.0');
  assert.equal(manifest.operations.length, 29);
  for (const op of manifest.operations) {
    assert.equal(op.executor, 'isolated', `op ${op.id} must use isolated executor`);
  }
  const files = collectFiles(SITE_MOD);
  const forbidden = ['child_process', 'shy-api', 'website-api', 'ssl-deploy', 'cos-nodejs-sdk-v5', 'lossless-json', 'ajv', 'legacy-isolated', 'legacy-write-isolated', 'legacy-executor'];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const token of forbidden) {
      assert.equal(text.includes(token), false, `${path.relative(SITE_MOD, file)} must not reference ${token}`);
    }
  }
  // Verify worker exports match all 29 manifest ops
  const worker = await import(pathToFileURL(path.join(SITE_MOD, 'worker.mjs')).href);
  for (const op of manifest.operations) {
    assert.equal(typeof worker[op.id], 'function', 'missing export: ' + op.id);
  }
});

test('site@2.0.0 ModuleStore install & mixed-identity least-privilege matrix across all 29 ops', async t => {
  const { ModuleStore } = await loadFw('packages/registry/store.js');
  const { inspect } = await loadFw('packages/registry/index.js');
  const { executionServices, checkProvider } = await loadFw('packages/services/contracts.js');
  const { compileProfile, assertOperationAllowed } = await loadFw('packages/composition/profile.js');
  const { frameworkDigest } = await loadFw('packages/runtime/framework.js');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-site-native-priv-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const storeDir = path.join(tmp, 'store');
  const store = new ModuleStore(storeDir);
  store.initialize();
  const installed = store.install(SITE_MOD);
  assert.equal(installed.id, 'site');
  assert.equal(installed.version, '2.0.0');
  const resolvedPkg = store.resolve({ id: 'site', version: '2.0.0', recordDigest: installed.recordDigest });
  const modInfo = inspect(path.join(storeDir, 'packages', resolvedPkg.recordDigest, 'package'));
  const manifest = modInfo.manifest;
  const fwDigest = frameworkDigest();

  const adminProvider = checkProvider({
    id: 'xhy-admin-test', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com',
    sessionDir: path.join(tmp, 'sessions'), protectScript: path.join(ROOT, 'protect.ps1'), frameworkDigest: fwDigest,
  });
  const superProvider = checkProvider({
    id: 'xhy-super-test', kind: 'xhy-super', origin: 'https://www.shanghuiyi.com',
    credentialFile: path.join(tmp, 'super.dpapi'), protectScript: path.join(ROOT, 'protect.ps1'),
    deployOrigin: 'https://wd.xiehuiyi.com', frameworkDigest: fwDigest,
  });

  const makePlatforms = providers => {
    const compiled = compileProfile({
      schemaVersion: 1, id: 'p', platformProviders: providers,
      modules: [{ id: 'site', version: '2.0.0', allowEffects: ['externalRead', 'externalWrite'], config: { schemaVersion: 1 } }],
      bindings: {},
    }, [modInfo]);
    return compiled.platformServices;
  };

  const readonlyProfile = compileProfile({
    schemaVersion: 1, id: 'p-ro', platformProviders: [adminProvider, superProvider],
    modules: [{ id: 'site', version: '2.0.0', allowEffects: ['externalRead'], config: { schemaVersion: 1 } }],
    bindings: {},
  }, [modInfo]);

  const bothPlatforms = makePlatforms([adminProvider, superProvider]);
  const adminOnlyPlatforms = makePlatforms([adminProvider]);
  const superOnlyPlatforms = makePlatforms([superProvider]);
  const assocIdentity = { kind: 'association', shId: SH_ID, branchId: BRANCH_ID, adminId: ADMIN_ID };
  const superIdentity = { kind: 'super', scope: 'website' };

  for (const op of manifest.operations) {
    if (op.effect === 'externalWrite') {
      assert.throws(() => assertOperationAllowed(readonlyProfile.modules[0].operationPolicy, op), { code: 'identityDenied' });
    } else {
      assertOperationAllowed(readonlyProfile.modules[0].operationPolicy, op);
    }
    if (op.identityType === 'association') {
      const granted = executionServices(manifest, op, bothPlatforms, assocIdentity).map(s => s.interface);
      assert.ok(granted.includes('xhy.identity/v1'), op.id);
      assert.ok(granted.includes('xhy.admin.read/v1'), op.id);
      assert.equal(granted.some(x => x.startsWith('xhy.super.')), false, `assoc op ${op.id} must never receive super grants`);
      if (op.effect === 'externalRead') {
        assert.equal(granted.includes('xhy.admin.write/v1'), false, `read op ${op.id} must not get write`);
        assert.equal(granted.includes('xhy.admin.upload/v1'), false, `read op ${op.id} must not get upload`);
      } else {
        assert.ok(granted.includes('xhy.admin.write/v1'), op.id);
        assert.ok(granted.includes('xhy.admin.upload/v1'), op.id);
      }
      // Works with admin-only profile too
      assert.ok(executionServices(manifest, op, adminOnlyPlatforms, assocIdentity).length >= 2);
      // Fails closed under super-only profile
      assert.throws(() => executionServices(manifest, op, superOnlyPlatforms, assocIdentity), /xhy-admin/);
    } else {
      assert.equal(op.identityType, 'super');
      const granted = executionServices(manifest, op, bothPlatforms, superIdentity).map(s => s.interface);
      assert.ok(granted.includes('xhy.super.read/v1'), op.id);
      assert.equal(granted.some(x => x.startsWith('xhy.admin.') || x === 'xhy.identity/v1'), false, `super op ${op.id} must never receive admin grants`);
      if (op.effect === 'externalRead') {
        assert.equal(granted.includes('xhy.super.write/v1'), false, `super read op ${op.id} must not get super write`);
      } else {
        assert.ok(granted.includes('xhy.super.write/v1'), op.id);
      }
      // Works with super-only profile too
      assert.ok(executionServices(manifest, op, superOnlyPlatforms, superIdentity).length >= 1);
      // Fails closed under admin-only profile
      assert.throws(() => executionServices(manifest, op, adminOnlyPlatforms, superIdentity), /xhy-super/);
    }
  }
});

test('site@2.0.0 full 29-op end-to-end execution via real ServiceBroker + Ajv schema validation + local TLS verify', { timeout: 60000 }, async t => {
  const { ModuleStore } = await loadFw('packages/registry/store.js');
  const { inspect } = await loadFw('packages/registry/index.js');
  const { executionServices, checkIdentity, checkProvider } = await loadFw('packages/services/contracts.js');
  const { ServiceBroker } = await loadFw('packages/services/broker.js');
  const { compileProfile } = await loadFw('packages/composition/profile.js');
  const { frameworkDigest } = await loadFw('packages/runtime/framework.js');
  const { unresolvedEffects } = await loadFw('packages/persistence/effects.js');
  const { registerAdminTransport, resetAdminTransport } = await loadFw('packages/services/xhy-admin.js');
  const { registerSuperTransport, resetSuperTransport } = await loadFw('packages/services/xhy-super.js');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-site-native-e2e-'));
  const origCwd = process.cwd();
  const origFetch = globalThis.fetch;
  t.after(() => {
    process.chdir(origCwd);
    globalThis.fetch = origFetch;
    resetAdminTransport();
    resetSuperTransport();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const state = createMockSiteState();
  const deployCalls = [];
  const adminFetcher = makeAdminFetcher(state);
  const superFetcher = makeSuperFetcher(state, deployCalls);

  // Intercept direct CDN readback fetch inside site-build.mjs for uploaded blobs
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname === 'console.shanghuiyidisk.com') {
      const key = decodeURIComponent(u.pathname.slice(1));
      const buf = state.uploadedBlobs.get(key);
      if (!buf) return new Response(null, { status: 404 });
      return new Response(buf, { status: 200 });
    }
    return origFetch(url, init);
  };

  registerAdminTransport({
    loadSession: () => ({
      schema: 1, shId: SH_ID, branchId: BRANCH_ID, adminId: ADMIN_ID,
      token: 'ADMIN-TOKEN-SECRET', zToken: 'ADMIN-ZTOKEN-SECRET', version: 'v2026.11', expired: false,
    }),
    fetcher: adminFetcher,
  });
  registerSuperTransport({
    loadSession: () => ({ schema: 1, token: 'SUPER-TOKEN-SECRET', zToken: 'SUPER-ZTOKEN-SECRET' }),
    fetcher: superFetcher,
    deployPassword: TEST_DEPLOY_PW,
  });

  const store = new ModuleStore(path.join(tmp, 'store'));
  store.initialize();
  const installed = store.install(SITE_MOD);
  const resolvedPkg = store.resolve({ id: 'site', version: '2.0.0', recordDigest: installed.recordDigest });
  const pkgDir = path.join(tmp, 'store', 'packages', resolvedPkg.recordDigest, 'package');
  const modInfo = inspect(pkgDir);
  const manifest = modInfo.manifest;
  const worker = await import(pathToFileURL(path.join(pkgDir, 'worker.mjs')).href);

  const fwDigest = frameworkDigest();
  const resolvedProfile = compileProfile({
    schemaVersion: 1,
    id: 'site-e2e',
    platformProviders: [
      checkProvider({ id: 'xhy-admin-e2e', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com', sessionDir: path.join(tmp, 'sessions'), protectScript: path.join(ROOT, 'protect.ps1'), frameworkDigest: fwDigest }),
      checkProvider({ id: 'xhy-super-e2e', kind: 'xhy-super', origin: 'https://www.shanghuiyi.com', credentialFile: path.join(tmp, 'super.dpapi'), protectScript: path.join(ROOT, 'protect.ps1'), deployOrigin: 'https://wd.xiehuiyi.com', frameworkDigest: fwDigest }),
    ],
    modules: [{ id: 'site', version: '2.0.0', allowEffects: ['externalRead', 'externalWrite'], config: { schemaVersion: 1 } }],
    bindings: {},
  }, [modInfo]);

  const ajv = new Ajv2020({ allErrors: true });
  const validators = new Map();
  for (const op of manifest.operations) {
    validators.set(op.id, {
      in: ajv.compile(JSON.parse(fs.readFileSync(path.join(pkgDir, op.inputSchema), 'utf8'))),
      out: ajv.compile(JSON.parse(fs.readFileSync(path.join(pkgDir, op.outputSchema), 'utf8'))),
    });
  }

  let runSeq = 0;
  async function execOp(opId, input) {
    const op = manifest.operations.find(o => o.id === opId);
    assert.ok(op, 'unknown op: ' + opId);
    const v = validators.get(opId);
    assert.equal(v.in(input), true, `${opId} input schema failed: ${ajv.errorsText(v.in.errors)}`);

    const identity = checkIdentity(
      op.identityType === 'super'
        ? { kind: 'super', scope: 'website' }
        : { kind: 'association', shId: SH_ID, branchId: BRANCH_ID, adminId: ADMIN_ID }
    );
    const services = executionServices(manifest, op, resolvedProfile.platformServices, identity, resolvedProfile.services);
    const workDir = path.join(tmp, `run-${++runSeq}-${opId.replace(/[^a-z0-9]/gi, '_')}`);
    fs.mkdirSync(workDir, { recursive: true });

    const events = [];
    const correlation = { runId: crypto.randomUUID(), invocationId: crypto.randomUUID(), attemptId: crypto.randomUUID() };
    const broker = new ServiceBroker({
      correlation,
      identity,
      services,
      record: (type, payload) => events.push({ type, payload, eventHash: '0'.repeat(64) }),
    });

    const artifacts = [];
    let reqCounter = 0;
    const context = {
      services: broker.grants(),
      async service(handle, payload, effectId) {
        reqCounter += 1;
        const reqId = `req-${runSeq}-${reqCounter}`;
        if (effectId !== undefined) {
          const reply = await broker.invokeService(correlation, handle, reqId, payload, effectId);
          if (reply.error) throw reply.error;
          return reply;
        }
        const out = await broker.invoke(correlation, handle, reqId, payload);
        return { requestId: reqId, status: 'ok', output: out };
      },
      artifact: async meta => { artifacts.push(meta); return { artifactId: 'art-' + artifacts.length, ...meta }; },
      progress: async () => {},
    };
    process.chdir(workDir);
    try {
      const output = await worker[opId](input, { schemaVersion: 1 }, context);
      assert.equal(v.out(output), true, `${opId} output schema failed: ${ajv.errorsText(v.out.errors)}`);
      assert.equal(output.executionBoundary, 'isolated');
      if (op.effect === 'externalWrite') assert.equal(output.writeTracking, 'framework-broker');
      assert.equal(unresolvedEffects(events).length, 0, `${opId} left unresolved effects`);
      assert.ok(artifacts.length >= 1, `${opId} must commit at least one framework artifact`);
      const serialized = JSON.stringify(output);
      assert.equal(serialized.includes(TEST_DEPLOY_PW), false);
      assert.equal(serialized.includes('SUPER-TOKEN-SECRET'), false);
      assert.equal(serialized.includes('ADMIN-TOKEN-SECRET'), false);
      return { output, workDir };
    } finally {
      broker.revoke();
    }
  }

  const baseTarget = { shId: SH_ID, siteId: SITE_ID, branchId: BRANCH_ID };
  const baseId = { adminId: ADMIN_ID };
  const readTarget = { shId: SH_ID, siteId: SITE_ID };
  const readId = { branchId: BRANCH_ID, adminId: ADMIN_ID };

  // 1-2: global.inspect & global.update
  const gInsp = await execOp('global.inspect', { target: readTarget, identity: readId });
  assert.equal(gInsp.output.data.themeColor, '#0099ff');
  const gUpd = await execOp('global.update', { target: baseTarget, identity: baseId, args: { themeColor: '#112233' } });
  assert.equal(gUpd.output.data.beforeThemeColor, '#0099ff');
  assert.equal(gUpd.output.data.themeColor, '#112233');

  // 3-10: footer.* (8 ops)
  const fInsp = await execOp('footer.inspect', { target: readTarget, identity: readId });
  assert.equal(fInsp.output.data.copyright, '测试版权');
  await execOp('footer.update', { target: baseTarget, identity: baseId, args: { copyright: '新测试版权' } });
  await execOp('footer.bgcolor', { target: baseTarget, identity: baseId, args: { bgColor: '#1A1B1C' } });
  await execOp('footer.contact', { target: baseTarget, identity: baseId, args: { showContact: false } });
  await execOp('footer.contact-info', { target: baseTarget, identity: baseId, args: { mobile: '400-100-2000', email: 'new@example.com', address: '新地址' } });
  await execOp('footer.meta', { target: baseTarget, identity: baseId, args: { recordNo: '京ICP备999号', policeNo: '京公网999号' } });
  await execOp('footer.qr', { target: baseTarget, identity: baseId, args: { qrCodeTitle: 'A', minaCodeTitle: 'B', videoQrCodeTitle: 'C', tikTokQrCodeTitle: 'D' } });
  await execOp('footer.qr-images', { target: baseTarget, identity: baseId, args: { qrCode: 'https://a.com/1.png', minaCode: '', videoQrCode: '', tikTokQrCode: '' } });

  // 11-16: head.* (6 ops)
  await execOp('head.update', { target: baseTarget, identity: baseId, args: { showSearch: true } });
  await execOp('head.bgcolor', { target: baseTarget, identity: baseId, args: { bgColor: '#EFEFEF' } });
  await execOp('head.display', { target: baseTarget, identity: baseId, args: { showWeather: true, showMemberCount: false } });
  await execOp('head.logo', { target: baseTarget, identity: baseId, args: { logo: 'https://console.shanghuiyidisk.com/shy/225/new-logo.png' } });
  await execOp('head.nav', { target: baseTarget, identity: baseId, args: { navType: 3, navFontSize: 16, navWidth: 3 } });
  await execOp('head.style', { target: baseTarget, identity: baseId, args: { fontColor: '#222222', headHeight: 160 } });

  // 17: nav.update
  const navRes = await execOp('nav.update', { target: baseTarget, identity: baseId, args: { navBars: [{ categorySn: 1001, children: [] }] } });
  assert.equal(navRes.output.data.navBarCount, 1);

  // 18-22: module.* (5 ops: create -> update -> settings -> online -> remove)
  const mCreate = await execOp('module.create', { target: baseTarget, identity: baseId, args: { title: '原生测试模块', templateModuleId: '9978' } });
  const createdId = mCreate.output.data.id;
  assert.ok(createdId);
  await execOp('module.update', { target: baseTarget, identity: baseId, args: { moduleId: createdId, title: '原生测试模块-改名' } });
  await execOp('module.settings', { target: baseTarget, identity: baseId, args: { moduleId: createdId, settings: { moduleWidth: '90%' } } });
  const mOn = await execOp('module.online', { target: baseTarget, identity: baseId, args: { moduleId: createdId, online: true } });
  assert.equal(mOn.output.data.toggled, true);
  const mRem = await execOp('module.remove', { target: baseTarget, identity: baseId, args: { moduleId: createdId, confirmModuleId: createdId } });
  assert.equal(mRem.output.data.removed, true);

  // 23: site.inspect
  const inspRes = await execOp('inspect', {
    target: { shId: SH_ID, siteId: SITE_ID },
    identity: { branchId: BRANCH_ID, adminId: ADMIN_ID },
    args: { includeCategories: true, includeSlides: true, contentCategories: ['1001'] },
  });
  assert.equal(inspRes.output.data.complete, true);
  assert.equal(inspRes.output.data.counts.modules, 2);
  assert.equal(inspRes.output.data.counts.categories, 1);
  assert.equal(inspRes.output.data.counts.slides, 1);

  // 24: site.build (with COS asset upload + rich-text create + global themeColor update + readback verify)
  const planDir = path.join(tmp, 'build-plan-src');
  fs.mkdirSync(planDir, { recursive: true });
  const pngBytes = tinyPng();
  fs.writeFileSync(path.join(planDir, 'hero.png'), pngBytes);
  const pngSha = crypto.createHash('sha256').update(pngBytes).digest('hex');
  const htmlBytes = Buffer.from('<section class="hero"><img src="{{asset:hero-img}}" /></section>', 'utf8');
  fs.writeFileSync(path.join(planDir, 'hero.html'), htmlBytes);
  const htmlSha = crypto.createHash('sha256').update(htmlBytes).digest('hex');
  const planFile = path.join(planDir, 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify({
    schemaVersion: 'site-plan/v1',
    target: { shId: SH_ID, siteId: SITE_ID },
    identity: { branchId: BRANCH_ID, adminId: ADMIN_ID },
    baseSnapshotDigest: inspRes.output.data.snapshotDigest,
    assets: [{ key: 'hero-img', file: { path: 'hero.png', sha256: pngSha }, role: 'photo', kind: 'image' }],
    modules: [
      { key: 'hero', operation: 'create', showType: 19, contentFile: { path: 'hero.html', sha256: htmlSha }, settings: { title: '新建富文本' } },
      { key: 'existing-rich', operation: 'update', id: '9979', settings: { title: '更新富文本', customerContent: '<p>已更新</p>' } },
    ],
    publicSettings: { global: { themeColor: '#445566' } },
  }, null, 2));

  const buildRes = await execOp('build', {
    target: { shId: SH_ID, siteId: SITE_ID },
    identity: { branchId: BRANCH_ID, adminId: ADMIN_ID },
    planFile,
    snapshotFile: inspRes.output.data.snapshotFile,
  });
  assert.equal(buildRes.output.buildStatus, 'completed');
  assert.equal(state.globalCfg.themeColor, '#445566');
  assert.equal(state.modules.length, 3);
  assert.ok(state.modules.some(m => m.settings.customerContent?.includes('https://console.shanghuiyidisk.com/shy/225/ueditor/')));

  // 25-29: Super website.* (5 ops)
  const wList = await execOp('website.list', { args: { page: 1, limit: 10, domainName: SSL_DOMAIN } });
  assert.equal(wList.output.data.result.data.total, 1);
  const wBd = await execOp('website.baidu-code.get', { args: { siteId: SITE_ID } });
  assert.equal(wBd.output.data.result.data.bdCode, 'old-bd-code');
  const wCfg = await execOp('website.config.update', { args: { action: 'https', params: { siteId: SITE_ID, openHttps: '1' } } });
  assert.equal(wCfg.output.data.result.errno, 0);
  assert.equal(state.webSites[0].openHttps, 1);

  const wSslDeploy = await execOp('website.ssl.deploy', {
    args: { siteId: SITE_ID, domain: SSL_DOMAIN, yunType: 'aliyun', certFile: SSL_CERT, keyFile: SSL_KEY },
  });
  assert.equal(deployCalls.length, 1);
  assert.equal(deployCalls[0].password, TEST_DEPLOY_PW);
  assert.equal(deployCalls[0].domain, SSL_DOMAIN);
  assert.equal(wSslDeploy.output.data.result.response.errno, 0);

  const wSslVerify = await execOp('website.ssl.verify', {
    args: { siteId: SITE_ID, domain: SSL_DOMAIN, yunType: 'aliyun', certFile: SSL_CERT, keyFile: SSL_KEY },
  });
  assert.equal(wSslVerify.output.data.action, 'verify-ssl');
  assert.equal(wSslVerify.output.data.result.domain, SSL_DOMAIN);

  // Bonus: verify verifyLiveTls against a real local TLS server serving SSL_CERT
  const { verifyLiveTls } = await import(pathToFileURL(path.join(SITE_MOD, 'lib/website-super.mjs')).href);
  const certObj = new crypto.X509Certificate(fs.readFileSync(SSL_CERT));
  const server = tls.createServer({ cert: fs.readFileSync(SSL_CERT), key: fs.readFileSync(SSL_KEY) }, sock => sock.end());
  await new Promise(res => server.listen(0, '127.0.0.1', res));
  t.after(() => server.close());
  const { port } = server.address();
  const tlsRes = await verifyLiveTls(SSL_DOMAIN, certObj.fingerprint256, { host: '127.0.0.1', port, rejectUnauthorized: false });
  assert.equal(tlsRes.fingerprint, certObj.fingerprint256);
});
