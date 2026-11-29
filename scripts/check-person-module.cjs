#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {pathToFileURL} = require('node:url');
const ROOT = path.resolve(__dirname, '..');
const MODULE = path.join(ROOT, 'person-read', 'module');
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function fail(message) { throw Object.assign(Error(message), {code: 'PERSON_MODULE_CHECK_FAILED'}); }
function parse(argv) {
  const options = {};
  while (argv.length) {
    const flag = argv.shift();
    if (flag !== '--out' || options.out) fail('用法：check-person-module.cjs --out <全新目录>');
    if (!argv.length || argv[0].startsWith('--')) fail('--out 缺少值');
    options.out = argv.shift();
  }
  if (!options.out) fail('用法：check-person-module.cjs --out <全新目录>');
  return options;
}
function run(args, label) {
  const result = spawnSync(process.execPath, args, {cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024});
  if (result.error) fail(label + ' 启动失败：' + result.error.message);
  let parsed;
  try { parsed = JSON.parse(result.stdout); } catch { /* Nonzero commands report JSON on stderr. */ }
  return {args, status: result.status, stdout: result.stdout, stderr: result.stderr, value: parsed};
}
function requireJson(result, label) {
  if (result.status !== 0) fail(label + ' 失败（退出码 ' + result.status + '）：' + (result.stderr || result.stdout).slice(-500));
  if (!result.value || typeof result.value !== 'object') fail(label + ' 未返回 JSON');
  return result.value;
}
function poll(cli, runDir) {
  const end = Date.now() + 60000;
  let state;
  do {
    const result = run([cli, 'task', 'status', '--run-dir', runDir], 'task status');
    state = requireJson(result, 'task status');
    if (state.status !== 'running' && state.status !== 'acceptance-unknown') return state;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  } while (Date.now() < end);
  fail('任务未在 60 秒内结束：' + JSON.stringify(state));
}
async function main(argv = process.argv.slice(2)) {
  const options = parse([...argv]);
  const out = path.resolve(options.out);
  if (fs.existsSync(out)) fail('输出目录必须全新：' + out);
  const cli = path.join(ROOT, 'framework', 'dist', 'apps', 'cli', 'main.js');
  if (!fs.existsSync(cli)) fail('缺少框架构建产物：' + cli);
  const framework = path.join(ROOT, 'framework', 'dist', 'packages', 'runtime', 'framework.js');
  const { assertFrameworkNode } = await import(pathToFileURL(framework));
  assertFrameworkNode();
  const manifest = JSON.parse(fs.readFileSync(path.join(MODULE, 'module.json'), 'utf8'));
  fs.mkdirSync(out, {recursive: true});
  const store = path.join(out, 'store'), fixture = path.join(out, 'fixture-legacy.cjs');
  const profile = path.join(out, 'profile.json'), input = path.join(out, 'input.json'), runDir = path.join(out, 'task');
  fs.writeFileSync(fixture, `process.stdout.write(JSON.stringify({
  shId: '225', branchId: '0', adminId: '13163442108006400', chamberName: '离线模块检查',
  command: 'list', status: 'complete', data: { list: [{ userId: '9223372036854775807', username: '离线' }], total: 1 }
}) + '\\n');`);
  fs.writeFileSync(profile, JSON.stringify({schemaVersion: 1, id: 'person-read-check',
    modules: [{id: manifest.id, version: manifest.version, config: {schemaVersion: 1, legacy: {cli: fixture}}}], bindings: {}}, null, 2) + '\n');
  fs.writeFileSync(input, JSON.stringify({target: {shId: '225'}, identity: {branchId: '0', adminId: '13163442108006400'}, args: {size: 1}}, null, 2) + '\n');
  const steps = [];
  steps.push(['store init', run([cli, 'store', 'init', '--store', store], 'store init')]);
  requireJson(steps.at(-1)[1], 'store init');
  steps.push(['module install', run([cli, 'module', 'install', '--store', store, '--directory', MODULE], 'module install')]);
  const installed = requireJson(steps.at(-1)[1], 'module install');
  if (installed.id !== manifest.id || installed.version !== manifest.version) fail('安装记录与模块清单不一致');
  steps.push(['task submit', run([cli, 'task', 'submit', '--store', store, '--profile', profile, '--module', manifest.id,
    '--operation', 'list', '--input', input, '--run-dir', runDir], 'task submit')]);
  const accepted = requireJson(steps.at(-1)[1], 'task submit');
  if (accepted.acceptance !== 'accepted') fail('任务未被接受：' + JSON.stringify(accepted));
  const state = poll(cli, runDir);
  fs.writeFileSync(path.join(out, 'task-status.json'), JSON.stringify(state, null, 2) + '\n');
  if (state.status !== 'completed') fail('任务未完成：' + JSON.stringify({status: state.status, error: state.error}));
  if (state.executionBoundary !== 'legacy-isolated' || state.effect !== 'legacy-isolated') fail('任务没有保留 legacy-isolated 边界标注');
  if (state.cleanupStatus !== 'verified' || state.unresolvedEffects) fail('任务清理或未决效果不符合预期');
  if (state.output?.data?.total !== 1 || state.output?.data?.list?.[0]?.userId !== '9223372036854775807') fail('输出与固定夹具不一致');
  if (state.output?.identity?.shId !== '225' || state.output?.executionBoundary !== 'legacy-isolated') fail('输出身份或边界不符');
  const identity = path.join(out, 'identity.json');
  fs.writeFileSync(identity, JSON.stringify({kind: 'synthetic', tenantId: 'tenant', subjectId: 'subject'}));
  const refused = run([cli, 'task', 'submit', '--store', store, '--profile', profile, '--module', manifest.id, '--operation', 'list',
    '--input', input, '--identity', identity, '--run-dir', path.join(out, 'task-identity')], 'identity refusal');
  if (refused.status === 0 || !/inputInvalid/.test(refused.stderr)) fail('legacy-isolated 任务错误地接受了合成身份');
  const verification = {
    schemaVersion: 1,
    status: 'verified',
    date: new Date().toISOString(),
    scope: 'Offline fixture through the real framework CLI; no association session or network request.',
    frameworkVersion: JSON.parse(fs.readFileSync(path.join(ROOT, 'framework', 'package.json'), 'utf8')).version,
    module: {id: manifest.id, version: manifest.version, packageDigest: installed.packageDigest, files: installed.files},
    executionBoundary: state.executionBoundary,
    checks: ['accepted', 'completed', 'legacy-isolated-boundary', 'cleanup-verified', 'fixture-output', 'synthetic-identity-refused'],
    negative: {identityExitCode: refused.status, stderr: refused.stderr.trim().slice(0, 400)},
    commands: steps.map(([label, result]) => ({label, args: result.args.slice(1), exitCode: result.status})),
    files: {statusSha256: sha(path.join(out, 'task-status.json')), moduleManifestSha256: sha(path.join(MODULE, 'module.json'))},
    productionRequests: 0,
  };
  fs.writeFileSync(path.join(out, 'verification.json'), JSON.stringify(verification, null, 2) + '\n');
  console.log(JSON.stringify({status: 'verified', out, module: verification.module, executionBoundary: state.executionBoundary}, null, 2));
}
if (require.main === module) main().catch(error => { console.error(JSON.stringify({code: error.code || 'PERSON_MODULE_CHECK_FAILED', message: error.message})); process.exitCode = 1; });
module.exports = {main};
