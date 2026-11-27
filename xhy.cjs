#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path');
const {loadRegistry} = require('./packages/core/registry.cjs');
const {parseJson} = require('./packages/core/values.cjs');
const {diagnostic} = require('./packages/core/diagnostics.cjs');
const HELP = `协会易可复用工具
node xhy.cjs capability list
node xhy.cjs capability show person.list
node xhy.cjs catalog validate
node xhy.cjs evidence show 证据ID
node xhy.cjs version
node xhy.cjs operation read person.list --input 输入.json --out 新报告.json
输入：{"target":{"shId":"目标协会"},"identity":{"branchId":"0","adminId":"实际管理员ID"},"args":{"page":1,"size":20,"keyword":""}}
全量查询：all=true，args 中不提供 page。out 必填，业务数据仅存本地报告。
node xhy.cjs operation preview album.create --input 相册输入.json --run-dir 新任务目录
node xhy.cjs operation apply --run-dir 任务目录 --submit
node xhy.cjs run status|verify|reconcile|cancel --run-dir 任务目录
node xhy.cjs run resume --run-dir 任务目录 --submit
相册输入：{target:{shId},identity:{branchId,adminId},args:{title,publishTime,images:[URL]}}
args 也可为数组；创建默认未发布。apply/resume 不带 --submit 仅显示计划状态。
未知写入只读核验，不重放；图片登记响应丢失须人工核对。
文章迁移：node xhy.cjs operation preview article.migrate --input 文章清单.json --run-dir 新任务目录
媒体、清单导入和栏目检查：node article-cli.cjs help。
官网：node xhy.cjs site help；site子命令与site-cli.cjs同名同参。
node xhy.cjs operation preview site.build --input 方案.json --snapshot 完整盘点.json --run-dir 新任务
官网apply/resume默认只读核验，--submit才写入；run status/verify/reconcile/resume沿用相同执行器，不支持cancel。
文章离线转换：node xhy.cjs article-convert help；子命令与article-convert-cli.cjs同名同参。
个人列表只读框架模块：node xhy.cjs person-read help；原 person-cli.cjs 保持不变。
域插件发现与调用：
  node xhy.cjs domains                                      列出全部已聚合域插件及读写操作数
  node xhy.cjs ops <域ID> [--effect read|write] [--group G] 第1级发现：列出域内操作摘要
  node xhy.cjs op-schema <域ID> <操作ID>                    第2级发现：查看单操作输入/输出 Schema
  node xhy.cjs domain <域ID> <help|install|submit|status|export> ...`;
function albumDependencies(deps) {
  const shy = require('./shy-api.cjs');
  const {createSessionStore} = require('./session-store.cjs');
  const {protect} = require('./credential-protect.cjs');
  const directory = require('./chamber-session-path.cjs').chamberSessionDirectory();
  const store = createSessionStore({directory, protect, flat: true});
  return {...deps, load: deps.load || shy.loadSession, expire: deps.expire || (s => store.expire(s))};
}
async function albumCommand(argv, deps) {
  const [group, command] = argv;
  const preview = group === 'operation' && command === 'preview';
  if (!preview && (argv.indexOf('--run-dir')<0 || !argv[argv.indexOf('--run-dir')+1])) throw Error('需要 --run-dir 参数');
  const capability = preview ? argv[2] : require('./packages/core/runs/capabilities.cjs').capability(argv[argv.indexOf('--run-dir')+1]);
  if (capability === 'article.migrate') {
    return require('./article-cli.cjs').main([command,...argv.slice(preview?3:2)],deps);
  }
  if (preview && argv[2] !== 'album.create') throw Error('仅支持 album.create 预览');
  const allowed = preview ? ['--input', '--run-dir'] : ['--run-dir', ...(['apply', 'resume'].includes(command) ? ['--submit'] : [])];
  const options = {}, rest = argv.slice(preview ? 3 : 2);
  while (rest.length) {
    const key = rest.shift();
    if (!allowed.includes(key) || Object.hasOwn(options, key)) throw Error('任务参数无效或重复');
    if (key === '--submit') options[key] = true;
    else {
      if (!rest.length || rest[0].startsWith('--')) throw Error('任务参数缺少值');
      options[key] = rest.shift();
    }
  }
  if (!options['--run-dir'] || (preview && !options['--input'])) throw Error('需要 --run-dir；预览另需 --input');
  const runner = require('./packages/domain/album/run.cjs');
  const dir = options['--run-dir'];
  if (command === 'status') return runner.status(dir);
  if (['apply', 'resume'].includes(command) && !options['--submit']) return {...runner.status(dir), submitRequired: true};
  const dependencies = albumDependencies(deps);
  if (preview) return runner.preview(parseJson(fs.readFileSync(options['--input'], 'utf8')), dir, dependencies);
  if (command === 'cancel') return runner.cancel(dir, dependencies);
  try { return await runner.operate(dir, command, dependencies); }
  catch (error) {
    try { error.run = runner.status(dir); } catch { /* Corrupt state is not a trustworthy outcome. */ }
    throw error;
  }
}
function listDomainPlugins() {
  const pluginsRoot = path.join(__dirname, 'plugins');
  const results = [];
  if (fs.existsSync(pluginsRoot)) {
    for (const d of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
      const modFile = path.join(pluginsRoot, d.name, 'module/module.json');
      if (!d.isDirectory() || !fs.existsSync(modFile)) continue;
      const m = JSON.parse(fs.readFileSync(modFile, 'utf8'));
      const reads = m.operations.filter(o => o.effect !== 'externalWrite').length;
      const writes = m.operations.filter(o => o.effect === 'externalWrite').length;
      results.push({ id: m.id, version: m.version, runtime: m.runtime?.kind || 'node', dir: 'plugins/' + d.name, operations: m.operations.length, reads, writes });
    }
  }
  const pyModFile = path.join(__dirname, 'article-convert/module/module.json');
  if (fs.existsSync(pyModFile)) {
    const m = JSON.parse(fs.readFileSync(pyModFile, 'utf8'));
    const reads = m.operations.filter(o => o.effect !== 'externalWrite').length;
    const writes = m.operations.filter(o => o.effect === 'externalWrite').length;
    results.push({ id: 'article-convert', moduleId: m.id, version: m.version, runtime: m.runtime?.kind || 'python', dir: 'article-convert', operations: m.operations.length, reads, writes });
  }
  return results.sort((a, b) => a.id.localeCompare(b.id, 'en'));
}
function loadDomainCli(domain) {
  if (!/^[a-z][a-z0-9-]*$/.test(domain || '')) throw Object.assign(Error('域插件 ID 无效'), { code: 'INVALID_INPUT' });
  if (domain === 'article-convert') {
    const { createDomainCli } = require('./packages/core/domain-cli.cjs');
    return createDomainCli({
      moduleDir: path.join(__dirname, 'article-convert/module'),
      title: '文章离线转换插件（article-convert）',
      cliName: 'article-convert/cli.cjs',
      defaultOperation: 'convert',
    });
  }
  const entry = path.join(__dirname, 'plugins', domain, 'cli.cjs');
  if (!fs.existsSync(entry)) throw Object.assign(Error('未找到域插件：' + domain), { code: 'INVALID_INPUT' });
  return require(entry);
}
async function main(argv = process.argv.slice(2), deps = {}) {
  if (argv[0] === 'domains' && argv.length === 1) return { domains: listDomainPlugins() };
  if (argv[0] === 'ops' && argv[1]) return loadDomainCli(argv[1]).main(['ops', ...argv.slice(2)]);
  if (argv[0] === 'op-schema' && argv[1] && argv[2] && argv.length === 3) return loadDomainCli(argv[1]).main(['op-schema', '--operation', argv[2]]);
  if (argv[0] === 'domain' && argv[1]) return loadDomainCli(argv[1]).main(argv.slice(2));
  if (argv[0] === 'article-convert') return require('./article-convert/cli.cjs').main(argv.slice(1));
  if (argv[0] === 'person-read') {
    const legacy = path.join(__dirname, 'person-read/cli.cjs');
    return require(fs.existsSync(legacy) ? legacy : './plugins/person/cli.cjs').main(argv.slice(1));
  }
  const siteArgs=require('./scripts/site-entry.cjs').args(argv);
  if(siteArgs!==null)return require('./site-cli.cjs').main(siteArgs,deps);
  if (!argv.length || ['help', '--help'].includes(argv[0])) return {help: HELP};
  const [group, command, name, ...rest] = argv;
  if (group === 'version' && argv.length === 1) return {coreVersion:require('./package.json').version,cliVersion:1};
  if (group === 'evidence' && command === 'show' && argv.length === 3) {
    const registry=loadRegistry(), evidence=registry.catalog.evidence.find(e=>e.evidenceId===name);
    if (!evidence) throw Object.assign(Error('证据不存在'),{code:'INVALID_INPUT'});
    return {...evidence,capabilityIds:Object.values(registry.capabilities).filter(c=>c.contractIds.includes(evidence.contractId)).map(c=>c.capabilityId)};
  }
  if ((group === 'operation' && ['preview', 'apply'].includes(command)) ||
    (group === 'run' && ['status', 'verify', 'reconcile', 'resume', 'cancel'].includes(command))) {
    return albumCommand(argv, deps);
  }
  if (group === 'catalog' && command === 'validate' && argv.length === 2) {
    const r = loadRegistry();
    return {status: 'passed', contracts: Object.keys(r.contracts).length, capabilities: Object.keys(r.capabilities), snapshotHash: r.snapshotHash};
  }
  if (group === 'capability' && ['list', 'show'].includes(command)) {
    const r = loadRegistry();
    if (command === 'list' && argv.length === 2) return Object.values(r.capabilities);
    if (command === 'show' && argv.length === 3 && r.capabilities[name]) return {
      ...r.capabilities[name], contracts: r.capabilities[name].contractIds.map(id => ({
        ...r.contracts[id], contractHash: r.contractHashes[id], binding: r.catalog.bindings[id],
        evidence: r.catalog.evidence.filter(e => e.contractId === id), assessments: r.catalog.assessments.filter(a => a.contractId === id)
      }))
    };
    throw Error('能力不存在或参数无效');
  }
  if (group !== 'operation' || command !== 'read' || name !== 'person.list') throw Error('首期仅实现 operation read person.list；未发送');
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!['--input', '--out'].includes(rest[i]) || !rest[i + 1] || rest[i + 1].startsWith('--') || options[rest[i]]) throw Error('输入或输出参数无效');
    options[rest[i]] = rest[i + 1];
  }
  if (!options['--input'] || !options['--out']) throw Error('必须指定 --input 和 --out 新报告');
  const input = parseJson(fs.readFileSync(options['--input'], 'utf8'));
  const out = path.resolve(options['--out']);
  const realParent = fs.realpathSync(path.dirname(out));
  if ([out, realParent].some(p => p.split(/[\\/]/).some(s => ['.git', '.private'].includes(s.toLowerCase())))) throw Error('不能输出到凭证或 Git 目录');
  const fd = fs.openSync(out, 'wx', 0o600);
  const persist = value => { fs.ftruncateSync(fd); fs.writeSync(fd, JSON.stringify(value, null, 2), 0, 'utf8'); fs.fsyncSync(fd); };
  try {
    persist({status: 'running', effect: 'read'});
    const shy = require('./shy-api.cjs');
    const {readPerson} = require('./packages/domain/read-person.cjs');
    const {createSessionStore} = require('./session-store.cjs');
    const {protect} = require('./credential-protect.cjs');
    const directory = require('./chamber-session-path.cjs').chamberSessionDirectory();
    const store = createSessionStore({directory, protect, flat: true});
    let selected;
    const result = await readPerson(input, {
      load: selector => { selected = (deps.load || shy.loadSession)(selector); return selected; },
      expire: s => store.expire(s), fetcher: deps.fetcher, signal: deps.signal
    });
    persist(shy.redact(result, selected));
    return {status: result.status, out, count: result.data.list.length, total: result.data.total,
      complete: result.complete, requests: result.requests, contractHash: result.contractHash, catalogSnapshotHash: result.catalogSnapshotHash};
  } catch (error) {
    persist({status: 'failed', effect: 'read', ...diagnostic(error)});
    throw error;
  } finally { fs.closeSync(fd); }
}
function errorResult(error) {
  const {serverMessage: _localOnly, ...details} = diagnostic(error);
  return {status: error.run?.status || 'failed', ...details, message: error.message,
    ...(error.run ? {runDir: error.run.runDir, writeCount: error.run.writeCount,
      verification: 'not-confirmed', nextAction: error.run.status === 'unknown' ? 'reconcile' : 'inspect-run'} : {})};
}
function errorExitCode(error) {
  if (error.run?.status === 'unknown') return 4;
  return error.exitCode || (error.code === 'VERSION_MISMATCH' ? 5 : error.code === 'NETWORK_UNKNOWN' ? 4 : 1);
}
if (require.main === module) require('./packages/core/cli-result.cjs').run(main);
module.exports = {main, errorResult, errorExitCode};
