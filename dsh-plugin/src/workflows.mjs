import { createServer } from 'node:http';
import { once } from 'node:events';
import { uploadBytes } from './cos.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isHostApproved } from './approval.mjs';
import { redact } from './dpapi.mjs';
import { withDefaultAssociation } from './workbench-sessions.mjs';
import { createSiteWorkflows } from './site-workflows.mjs';
import { createMemberReconcile } from './member-reconcile.mjs';
import { MAC_PYTHON } from './macos.mjs';
import { createProcessWorkflows } from './process-workflows.mjs';
import { createSafeWorkflows } from './safe-workflows.mjs';
import { createMiniappWorkflows } from './miniapp-workflows.mjs';
import { catalogRequestPath } from './catalog.mjs';
import { SITE_PREVIEW_OPS, SITE_PREVIEW_PATHS } from './discovery.mjs';
import { sitePreviewWrite } from './verify-target.mjs';

const require = createRequire(import.meta.url);
const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function verifyLiveTls(domainName, expectedFingerprint) {
  return new Promise(resolve => {
    const socket = tls.connect({ host: domainName, port: 443, servername: domainName, rejectUnauthorized: true }, () => {
      const peer = socket.getPeerCertificate();
      resolve({
        verified: Boolean(socket.authorized && peer.fingerprint256 === expectedFingerprint),
        authorized: Boolean(socket.authorized),
        fingerprint: peer.fingerprint256 || null,
        validTo: peer.valid_to || null,
      });
      socket.end();
    });
    socket.setTimeout(20000, () => { resolve({ verified: false, error: 'TLS_TIMEOUT' }); socket.destroy(); });
    socket.on('error', () => resolve({ verified: false, error: 'TLS_CHECK_FAILED' }));
  });
}

function convertWechatArticlesLocal({ inputFile, outputDir, shId, categoryIds, publication = 'draft' }) {
  const records = JSON.parse(fs.readFileSync(inputFile, 'utf8'));
  if (!Array.isArray(records) || !records.length) throw new Error('输入文件必须是非空文章 JSON 数组。');
  if (!/^\d+$/.test(String(shId || ''))) throw new Error('shId 必须为纯数字字符串。');
  const cats = [...new Set((categoryIds || []).map(String))].filter(v => /^\d+$/.test(v));
  if (!cats.length) throw new Error('至少需要一个有效的数字栏目 ID（categoryIds）。');
  fs.mkdirSync(outputDir, { recursive: true });
  const articles = [];
  const seen = new Set();
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const url = String(r?.url || '').trim();
    const title = String(r?.title || '').trim();
    const content = String(r?.content || '').trim();
    if (!title || !content) throw new Error(`第 ${i + 1} 篇文章缺少标题或正文。`);
    const hash = crypto.createHash('sha256').update(url || `${title}:${i}`).digest('hex');
    if (seen.has(hash)) throw new Error(`存在重复文章来源：${title}`);
    seen.add(hash);
    const bodyFile = `article-${String(i + 1).padStart(3, '0')}.html`;
    fs.writeFileSync(path.join(outputDir, bodyFile), content, 'utf8');
    articles.push({
      sourceId: hash,
      url,
      title,
      publishTime: String(r.publishTime || r.publish_date || r.publish_time || ''),
      cover: r.cover || r.thumbImg || '',
      summary: r.summary || '',
      bodyFile,
      bodySha256: crypto.createHash('sha256').update(content, 'utf8').digest('hex'),
      categoryIds: cats,
    });
  }
  const manifest = { schemaVersion: 1, target: { shId: String(shId) }, publication, articles };
  const manifestPath = path.join(outputDir, 'articles.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return { ok: true, count: articles.length, manifestPath, outputDir };
}

// C1, C5: only probe interpreters before migration. Never replay the pipeline on a different interpreter.
async function findWechatPython(platform, runFile, options, argv, upload) {
  const windows = platform === 'win32';
  const candidates = windows
    ? [['python'], ['py', '-3'], ['python3']]
    : MAC_PYTHON.map(command => [command]);
  const help = argv.includes('--help') || argv.includes('-h');
  const crawl = !argv.includes('--use-existing-articles');
  const modules = [];
  if (!help && !argv.some(a => a === '--python' || a.startsWith('--python='))) {
    if (crawl || upload) modules.push('requests');
    if (crawl || argv.lastIndexOf('--wrap-135') > argv.lastIndexOf('--no-wrap-135')
      || (upload && !argv.includes('--no-process-videos') && !argv.includes('--skip-videos'))) modules.push('bs4');
  }
  const probe = `import sys
if sys.version_info[0] != 3 or sys.version_info[1] < ${argv.includes('--push-articles') ? 10 : 7}:
    sys.exit(1)
try:
    ${modules.length ? 'import ' + modules.join(', ') : 'pass'}
except ImportError:
    print("missing-dependencies")
else:
    print("python3-ready")`;
  let missingDeps;
  for (const [command, ...prefix] of candidates) {
    options.signal?.throwIfAborted();
    const flags = [...prefix, '-B', '-X', 'utf8'];
    try {
      const { stdout } = await runFile(command, [...flags, '-c', probe], { ...options, timeout: 5000 });
      options.signal?.throwIfAborted();
      if (stdout.trim() === 'python3-ready') return { command, flags };
      if (stdout.trim() === 'missing-dependencies') missingDeps ??= [command, ...prefix].join(' ');
    } catch {
      options.signal?.throwIfAborted();
    }
  }
  if (missingDeps) {
    const requirements = path.join(options.cwd, 'wechat-article', 'requirements.txt');
    throw new Error(`微信文章迁移尚未开始。Python 3 缺少所需依赖，请执行 ${missingDeps} -m pip install -r "${requirements}" 后重试。`);
  }
  const check = windows ? 'py -3 --version、python --version 或 python3 --version' : 'python3 --version 或 python --version';
  throw new Error(`微信文章迁移尚未开始。未找到可用的 Python 3，请安装 Python 3.10 或更高版本，确认终端可运行 ${check}，然后重启 DeepSeek Harness 或 MCP 客户端。`);
}

export function createWorkflowService({
  http, ledger, catalog, credRoot, fetcher = fetch, COS: injectedCOS, launchBrowser,
  linuxWeb = false, platform = process.platform, runFile = promisify(execFile),
}) {
  const site = createSiteWorkflows({ http, ledger, credRoot, launchBrowser, fetcher, COS: injectedCOS });
  const memberReconcile = createMemberReconcile({ http, ledger });
  const processes = createProcessWorkflows({http, ledger, fetcher, injectedCOS});
  const safe = createSafeWorkflows({ http, ledger, catalog });
  const miniapp = createMiniappWorkflows({ http, ledger, fetcher });
  async function memberStats({ chamber, shId, branchId, adminId, jobName = '', memberType = 0, includeAllLevels } = {}, chooseAssociation) {
    const wantAll = includeAllLevels === true || !String(jobName || '').trim();
    const jobsRes = await http.executeRead({ op: 'job.listV2', chamber, shId, branchId, adminId, params: {} }, chooseAssociation);
    const target = { shId: jobsRes.identity.shId, branchId: jobsRes.identity.branchId, adminId: jobsRes.identity.adminId };
    const rawJobs = Array.isArray(jobsRes.data) ? jobsRes.data : (jobsRes.data?.list || []);
    const jobs = rawJobs.map(j => ({ jobId: String(j.id ?? j.jobId ?? ''), jobName: String(j.name ?? j.jobName ?? '') })).filter(j => j.jobId);

    const queryLevel = async j => {
      const r = await http.executeRead({
        op: 'user.memberList',
        ...target,
        params: { page: 1, size: 1, keyword: '', memberType, jobId: j.jobId, searchCondition: [] },
      });
      return { jobId: j.jobId, jobName: j.jobName, count: Number(r.data?.count ?? 0) };
    };

    if (!wantAll) {
      const q = String(jobName).trim();
      const exact = jobs.filter(j => j.jobName === q);
      const targetJobs = exact.length ? exact : jobs.filter(j => j.jobName.includes(q));
      const matched = await Promise.all(targetJobs.map(queryLevel));
      return {
        ok: true,
        identity: jobsRes.identity,
        matched,
        availableLevels: jobs.map(j => j.jobName),
      };
    }

    let branches = [];
    try {
      const brRes = await http.executeRead({ op: 'chamber_branch.listWithOutSettledChamber', ...target, params: {} });
      const rawBr = Array.isArray(brRes.data) ? brRes.data : (brRes.data?.list || []);
      branches = rawBr.map(b => ({ branchId: String(b.id ?? b.branchId ?? ''), name: String(b.name ?? '') }));
    } catch {}

    const totalRes = await http.executeRead({
      op: 'user.memberList',
      ...target,
      params: { page: 1, size: 1, keyword: '', memberType, searchCondition: [] },
    });
    const total = Number(totalRes.data?.count ?? 0);
    const byLevel = await Promise.all(jobs.map(queryLevel));
    const matched = jobName
      ? byLevel.filter(x => x.jobName === jobName || x.jobName.includes(jobName))
      : undefined;

    return {
      ok: true,
      identity: jobsRes.identity,
      total,
      ...(matched ? { matched } : {}),
      byLevel,
      branches,
    };
  }

  async function cosUpload({ chamber, shId, branchId, adminId, filePath, typeName = '', bucketType = '', requestApproval, signal }, chooseAssociation) {
    if (!filePath || !fs.existsSync(filePath)) throw new Error('待上传的本地文件不存在。');
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('待上传路径必须是普通文件。');
    const fileName = path.basename(filePath);
    const bytes = fs.readFileSync(filePath);
    const ctx = await http.resolveConfirmedContext({ service: 'admin', chamber, shId, branchId, adminId }, chooseAssociation);

    return uploadBytes({ ctx, fileName, bytes, typeName, bucketType, dispatchRaw: http.dispatchRaw, injectedCOS });
  }

  // C6: validate the X.509 certificate and private key locally without returning the private key.
  async function sslDeploy({ domain, siteId, yunType, certFile, keyFile, confirmSite = false, dryRun = true, requestApproval, signal }) {
    if (!domain || !siteId || !yunType || !certFile || !keyFile) {
      throw new Error('SSL 部署需要 domain、siteId、yunType、certFile、keyFile。');
    }
    const cleanDomain = String(domain).toLowerCase().trim();
    const cleanSiteId = String(siteId).trim();
    const certBytes = fs.readFileSync(certFile);
    const keyBytes = fs.readFileSync(keyFile);
    const cert = new crypto.X509Certificate(certBytes);
    const key = crypto.createPrivateKey(keyBytes);
    if (!cert.checkHost(cleanDomain) || !cert.checkPrivateKey(key)) {
      throw new Error('本地证书与域名或私钥不匹配，已拦截。');
    }
    if (Date.parse(cert.validFrom) > Date.now() || Date.parse(cert.validTo) <= Date.now()) {
      throw new Error('证书尚未生效或已过期，已拦截。');
    }

    const listRes = await http.executeRead({
      op: 'super.website.list',
      params: { domainName: cleanDomain, page: 1, limit: 100 },
    });
    const rows = listRes.data?.list || [];
    const matchedSite = rows.find(r => String(r.id) === cleanSiteId);
    if (!matchedSite && !confirmSite) {
      throw new Error('超管官网列表未查到对应 siteId，如已人工核对请显式传 confirmSite=true。');
    }
    const summary = { domain: cleanDomain, siteId: cleanSiteId, yunType, fingerprint: cert.fingerprint256, validTo: cert.validTo };
    if (dryRun) return { ok: true, preview: true, ...summary };

    const deployPassword = process.env.XHY_DEPLOY_PASSWORD;
    if (!deployPassword) throw new Error('缺少部署口令环境变量 XHY_DEPLOY_PASSWORD。');

    if (typeof requestApproval !== 'function') {
      return { ok: false, approvalRequired: true, message: '部署线上 HTTPS 证书为不可逆操作，需要技术支持确认。', ...summary };
    }
    const decision = await requestApproval({ reason: `部署官网 HTTPS 证书（不可逆）\n域名: ${cleanDomain}\nsiteId: ${cleanSiteId}\n来源: ${yunType}\n证书到期: ${cert.validTo}`, signal });
    if (!isHostApproved(decision)) return { ok: false, cancelled: true, message: '技术支持已取消 HTTPS 证书部署。' };

    const ctx = await http.resolveConfirmedContext({ service: 'super' });
    const uploadAsset = async (isCert, bytes, filePath) => {
      const auth = await http.dispatchRaw({
        service: 'resource',
        authKind: 'super',
        method: 'POST',
        encoding: 'form',
        routePath: '/cos/authV2',
        params: { shId: 0, typeName: '', fileName: path.basename(filePath), bucketType: 'cert', domainName: cleanDomain, type: isCert ? 'bundle' : '', fixCrt: isCert },
        session: ctx.session,
        consoleVersion: ctx.consoleVersion,
        onExpired: ctx.onExpired,
        internalUnredacted: true,
      });
      const d = auth.data;
      const c = d?.credentials;
      if (!c?.tmpSecretId || !c?.tmpSecretKey || !c?.sessionToken || !d?.key) throw new Error('证书 COS 授权不完整。');
      const COS = injectedCOS || require('cos-nodejs-sdk-v5');
      const cos = new COS({ SecretId: c.tmpSecretId, SecretKey: c.tmpSecretKey, SecurityToken: c.sessionToken, FileParallelLimit: 1, ChunkRetryTimes: 0, Timeout: 30000, AutoSwitchHost: false });
      await new Promise((resolve, reject) => cos.putObject({ Bucket: 'shy-prod-1-1256800999', Region: 'ap-shanghai', Key: d.key, Body: Readable.from([bytes]), ContentLength: bytes.length }, (e, r) => (e || r?.statusCode !== 200 ? reject(new Error('证书 COS 上传失败')) : resolve())));
      return 'https://file.xiehuiyi.com/' + String(d.key).split('/').map(encodeURIComponent).join('/');
    };

    const keyUrl = await uploadAsset(false, keyBytes, keyFile);
    const crtUrl = await uploadAsset(true, certBytes, certFile);
    let deployStatus = { known: false };
    try {
      const qs = new URLSearchParams({ password: deployPassword, domain: cleanDomain, siteId: cleanSiteId, crtUrl, keyUrl, yunType });
      const res = await fetcher(`https://wd.xiehuiyi.com/webDeploy/addHttps?${qs}`, { redirect: 'error', signal: AbortSignal.timeout(60000) });
      const body = await res.json();
      deployStatus = { known: true, http: res.status, errno: body?.errno ?? null };
    } catch {}
    const tlsCheck = await verifyLiveTls(cleanDomain, cert.fingerprint256);
    return redact({ ok: tlsCheck.verified === true, ...summary, deployStatus, tls: tlsCheck }, [deployPassword]);
  }

  async function wechatCrawl({ args = [], ...identity }, chooseAssociation, signal, defaultAssociation) {
    const script = path.join(ROOT_DIR, 'wechat-article', 'scripts', 'run_wechat_mp_article_crawl.py');
    const argv = args.map(String);
    const env = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' };
    const probeEnv = { ...env };
    for (const key of ['XHY_MEDIA_TOKEN', 'XHY_MEDIA_PORT', 'CATEGORY_PIPELINE_APP_KEY', 'WECHAT_MP_COOKIE', 'WECHAT_MP_TOKEN']) delete probeEnv[key];
    const options = { cwd: ROOT_DIR, signal, encoding: 'utf8', windowsHide: true };
    const upload = argv.includes('--push-articles') || argv.includes('--upload-cos');
    const ids = argv.flatMap((arg, i) => arg === '--shid' ? [argv[i + 1]] : arg.startsWith('--shid=') ? [arg.slice(7)] : []);
    const shId = ids[0] || identity.shId;
    if (upload && ids.some(id => !/^\d+$/.test(id) || id !== ids[0])) throw new Error('请指定唯一的目标协会编号。');
    if (upload && identity.shId && String(identity.shId) !== String(shId)) throw new Error('文章迁移的协会编号不一致。');
    const { command, flags } = await findWechatPython(platform, runFile, { ...options, env: probeEnv }, argv, upload);
    let server;
    // C4, C6, C12: keep association and COS credentials in the plugin during the Python pipeline.
    if (upload) {
      const ctx = await http.resolveConfirmedContext(withDefaultAssociation({ ...identity, shId, service: 'admin' }, defaultAssociation), chooseAssociation);
      if (shId && String(ctx.target.shId) !== String(shId)) throw new Error('文章迁移的协会编号与登录会话不一致。');
      if (!ids.length) argv.push('--shid', String(ctx.target.shId));
      const token = crypto.randomBytes(32).toString('hex');
      server = createServer(async (req, res) => {
        if (req.method !== 'POST' || req.headers.authorization !== token) return res.writeHead(403).end();
        try {
          const fileName = path.basename(decodeURIComponent(req.url.slice(1)));
          const size = Number(req.headers['content-length']);
          if (!Number.isSafeInteger(size) || size <= 0) return res.writeHead(400).end();
          const result = await uploadBytes({ ctx, fileName, stream: req, size, dispatchRaw: http.dispatchRaw, injectedCOS });
          res.end(result.url);
        } catch {
          res.writeHead(502).end();
        }
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      env.XHY_MEDIA_PORT = String(server.address().port);
      env.XHY_MEDIA_TOKEN = token;
    }
    // C6: redact before truncating, including argparse diagnostics for invalid arguments.
    const secrets = [env.XHY_MEDIA_TOKEN, env.CATEGORY_PIPELINE_APP_KEY, env.WECHAT_MP_COOKIE, env.WECHAT_MP_TOKEN];
    for (const [i, arg] of argv.entries()) {
      const match = /^--(?:token|cookie|app-key|video-mp-token)(?:=(.*))?$/.exec(arg);
      if (match) secrets.push(match[1] ?? argv[i + 1]);
    }
    try {
      const { stdout } = await runFile(command, [...flags, script, ...argv], {
        ...options, env, timeout: 300000, maxBuffer: 8 * 1024 * 1024,
      });
      return { ok: true, output: redact(stdout, secrets).slice(-2000) };
    } catch (error) {
      signal?.throwIfAborted();
      throw new Error('微信文章抓取失败：' + redact(error.stderr || '请检查抓取参数和运行记录。', secrets).slice(0, 400));
    } finally {
      server?.close();
    }
  }

  async function restoreSnapshot({ snapshotId, restorePath, restoreMethod, restoreEncoding, restoreParams, snapshot, beforeReadId, requestApproval, signal }) {
    const snap = ledger.getSnapshot(snapshotId);
    if (snap.opId === 'workflow.site.compose_apply' && snap.beforeData?.kind === 'site_compose_baseline') {
      return site.restoreComposeBaseline({ snapshotId, snap, requestApproval, signal });
    }
    const targetService = snap.target?.service || 'admin';
    const targetPath = restorePath || snap.routePath;
    const targetMethod = restoreMethod || snap.method;
    const targetEncoding = restoreEncoding || snap.encoding;
    const payload = restoreParams || snap.beforeData;
    if (!payload || typeof payload !== 'object') {
      throw new Error('快照中缺少可直接用于还原的对象参数，请显式传入 restoreParams。');
    }
    // C10: never allow snapshot restore to bypass website local-preview protection via unrelated snapshots or injected params/paths.
    const normPath = p => catalogRequestPath(targetService, p || '').replace(/^\/admin\//, '/');
    const snapEntry = (snap.opId && catalog?.lookup({ op: snap.opId }))
      || catalog?.lookup({ path: snap.routePath, method: snap.method, service: targetService });
    const targetEntry = (!restorePath && snap.opId && catalog?.lookup({ op: snap.opId }))
      || catalog?.lookup({ path: targetPath, method: targetMethod, service: targetService });
    const isSiteTarget = SITE_PREVIEW_OPS.has(targetEntry?.id) || SITE_PREVIEW_PATHS.has(normPath(targetPath));
    const snapIsSite = SITE_PREVIEW_OPS.has(snapEntry?.id) || SITE_PREVIEW_PATHS.has(normPath(snap.routePath));
    const sameSiteSnapshot = Boolean(
      isSiteTarget
      && snapIsSite
      && normPath(targetPath) === normPath(snap.routePath)
      && (!snapEntry || !targetEntry || snapEntry.id === targetEntry.id)
      && (!restoreMethod || String(restoreMethod).toUpperCase() === String(snap.method || '').toUpperCase())
      && restoreParams === undefined
      && snap.beforeData
      && typeof snap.beforeData === 'object',
    );
    if (isSiteTarget && !sameSiteSnapshot) {
      throw Object.assign(
        new Error(`禁止借快照还原绕过官网本地预览保护（C10）：还原 ${targetEntry?.id || targetPath} 必须使用该官网操作留存的原始快照，不得修改 restorePath/restoreMethod 或注入新 restoreParams；修改官网新配置请先调用 workflow.site.local_preview。`),
        { code: 'LOCAL_PREVIEW_REQUIRED' },
      );
    }
    const liveSnapshotSpec = snapshot || snap.snapshotRequest || undefined;
    return http.executeWrite({
      ...(sameSiteSnapshot ? { [sitePreviewWrite]: true } : {}),
      op: !restorePath && snap.opId ? snap.opId : undefined,
      path: targetPath,
      method: targetMethod,
      encoding: targetEncoding,
      service: targetService,
      shId: snap.target?.shId,
      branchId: snap.target?.branchId,
      adminId: snap.target?.adminId,
      params: payload,
      snapshot: liveSnapshotSpec,
      beforeReadId,
      reason: `根据改前快照 ${snapshotId} 还原修改`,
      requestApproval,
      signal,
    });
  }

  async function run({ name, params = {}, requestApproval, signal, defaultAssociation }, chooseAssociation) {
    if (linuxWeb && catalog.lookup({ op: String(name).startsWith('workflow.') ? name : 'workflow.' + name })?.kind !== 'workflow') {
      throw new Error('Linux Web 不支持该工作流。');
    }
    const page = /^(?:workflow\.)?miniapp\.(resolve_page|generate_qrcode)$/.exec(name);
    if (page) return miniapp(page[1] === 'generate_qrcode', withDefaultAssociation(params, defaultAssociation, 'admin'),
      { chooseAssociation, requestApproval, signal });
    if (name === 'workflow.member.reconcile' || name === 'member.reconcile') {
      return memberReconcile.reconcile(withDefaultAssociation(params, defaultAssociation, 'admin'), chooseAssociation, defaultAssociation, signal);
    }
    if (name === 'workflow.member.stats' || name === 'member.stats') {
      return memberStats(withDefaultAssociation(params, defaultAssociation, 'admin'), chooseAssociation);
    }
    if (name === 'workflow.ssl.deploy' || name === 'ssl.deploy') return sslDeploy({ ...params, requestApproval, signal });
    if (name === 'workflow.article.convert' || name === 'article.convert') return convertWechatArticlesLocal({ ...params, shId: params.shId || defaultAssociation?.shId });
    if (name === 'workflow.wechat.crawl' || name === 'wechat.crawl') return wechatCrawl(params, chooseAssociation, signal, defaultAssociation);
    if (name === 'workflow.cos.upload' || name === 'cos.upload') {
      return cosUpload({ ...withDefaultAssociation(params, defaultAssociation, 'admin'), requestApproval, signal }, chooseAssociation);
    }
    if (name === 'workflow.snapshot.list' || name === 'snapshot.list') {
      return { ok: true, items: ledger.listSnapshots({ ...params, shId: params.shId || defaultAssociation?.shId }) };
    }
    if (name === 'workflow.snapshot.restore' || name === 'snapshot.restore') return restoreSnapshot({ ...params, requestApproval, signal });
    if (name === 'workflow.site.inspect' || name === 'site.inspect') {
      return site.inspect(params, chooseAssociation, defaultAssociation);
    }
    const change = /^(?:workflow\.)?site\.(local_preview|public_update|custom_module_save|compose_apply)$/.exec(name);
    if (change) {
      return site.changeSite(change[1], { ...params, requestApproval, signal }, chooseAssociation, defaultAssociation);
    }
    if (name === 'workflow.site.preview' || name === 'site.preview') {
      return site.preview(params, chooseAssociation, defaultAssociation);
    }
    if (processes.has(name)) return processes.run(name, params, {requestApproval, signal, defaultAssociation, chooseAssociation});
    if (safe.has(name)) {
      return safe.run({
        name,
        params: withDefaultAssociation(params, defaultAssociation, 'admin'),
        requestApproval,
        signal,
      }, chooseAssociation);
    }
    throw new Error(`未知工作流：${name}`);
  }

  return { run, memberStats, sslDeploy, cosUpload, convertWechatArticlesLocal, site };
}
