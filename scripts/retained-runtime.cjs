#!/usr/bin/env node
'use strict';
// P0-P3 operator-managed snapshots. No install, download, latest selection or task execution.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const MANIFEST = 'runtime.manifest.json';
const fail = message => { throw Object.assign(Error(message), {code: 'VERSION_MISMATCH', exitCode: 5}); };
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
function walk(root, relative = '') {
  const dir = path.join(root, relative);
  if (fs.lstatSync(dir).isSymbolicLink()) fail('快照不接受链接');
  return fs.readdirSync(dir).sort().flatMap(name => {
    const rel = relative ? relative + '/' + name : name, stat = fs.lstatSync(path.join(root, rel));
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) fail('快照不接受链接或特殊文件');
    return stat.isDirectory() ? walk(root, rel) : [rel];
  });
}
function inventory(root) {
  return Object.fromEntries(walk(root).filter(f => f !== MANIFEST).map(f => [f, digest(fs.readFileSync(path.join(root, f)))]));
}
function dependencies(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
  if (lock.lockfileVersion !== 3 || canonical(pkg.dependencies) !== canonical(lock.packages[''].dependencies)) fail('依赖声明与锁文件不符');
  let count = 0;
  for (const [rel, spec] of Object.entries(lock.packages)) {
    if (!rel) continue;
    if (!/^node_modules\//.test(rel) || rel.split('/').includes('..') || rel.includes('\\') || spec.link) fail('不支持外部或链接依赖');
    const file = path.join(root, rel, 'package.json');
    if (!fs.existsSync(file) || JSON.parse(fs.readFileSync(file)).version !== spec.version) fail('锁定依赖缺失或版本不符：' + rel);
    count++;
  }
  return count;
}
function seal(directory) {
  const root = fs.realpathSync(directory);
  const count = dependencies(root), files = inventory(root);
  const body = {schemaVersion: 1, kind: 'manual-pilot-runtime', source: 'working-tree',
    nodeMajor: process.versions.node.split('.')[0], platform: process.platform, arch: process.arch,
    requiredNode: JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).engines.node,
    dependencyCount: count, files};
  const manifest = {...body, contentHash: digest(canonical(body))};
  fs.writeFileSync(path.join(root, MANIFEST), JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'});
  return {directory: root, contentHash: manifest.contentHash, files: Object.keys(files).length, dependencies: count};
}
function verify(directory, expected) {
  if (!/^[a-f0-9]{64}$/.test(expected || '')) fail('必须提供已登记的精确摘要');
  if (fs.lstatSync(directory).isSymbolicLink()) fail('快照目录不能是链接');
  const root = fs.realpathSync(directory);
  const file = path.join(root, MANIFEST);
  if (fs.lstatSync(file).isSymbolicLink()) fail('清单不能是链接');
  const {contentHash, ...body} = JSON.parse(fs.readFileSync(file));
  if (body.schemaVersion !== 1 || body.kind !== 'manual-pilot-runtime' || contentHash !== expected || digest(canonical(body)) !== expected) fail('快照清单摘要不符');
  if (body.nodeMajor !== process.versions.node.split('.')[0] || body.platform !== process.platform || body.arch !== process.arch) fail('Node 主版本或运行平台不符');
  if (canonical(inventory(root)) !== canonical(body.files)) fail('快照文件缺失、被修改或有额外文件');
  if (dependencies(root) !== body.dependencyCount) fail('依赖清单不完整');
  return {directory: root, contentHash, files: Object.keys(body.files).length, dependencies: body.dependencyCount};
}
function capture(directory, dependencyDirectory, source = ROOT) {
  const list = JSON.parse(fs.readFileSync(path.join(source, 'test-fixtures/runtime-files.json')));
  // The reviewed allowlist contains source/tests only. Business reports and credentials never enter it.
  for (const f of list) if (!/^[\w./-]+$/.test(f) || f.split('/').includes('..') || /(?:^|\/)(?:outputs|\.private|node_modules)(?:\/|$)/.test(f)) fail('源码清单路径无效');
  fs.mkdirSync(directory); // Exclusive; never overwrite an installed snapshot.
  for (const f of list) {
    const src = path.join(source, f);
    if (!fs.lstatSync(src).isFile() || fs.lstatSync(src).isSymbolicLink()) fail('源码必须为普通文件');
    const dst = path.join(directory, f); fs.mkdirSync(path.dirname(dst), {recursive: true}); fs.copyFileSync(src, dst);
  }
  const deps = path.join(dependencyDirectory, 'node_modules');
  walk(deps); // Reject symlinks/junctions before copying.
  fs.cpSync(deps, path.join(directory, 'node_modules'), {recursive: true, errorOnExist: true, force: false});
  return seal(directory);
}
function register(directory, expected, index) {
  const result = verify(directory, expected);
  fs.mkdirSync(index, {recursive: true});
  const file = path.join(index, expected + '.json');
  fs.writeFileSync(file, JSON.stringify({schemaVersion: 1, ...result}, null, 2) + '\n', {flag: 'wx'});
  return result;
}
function resolve(index, expected) {
  if (!/^[a-f0-9]{64}$/.test(expected || '')) fail('必须提供精确摘要，不支持 latest');
  const file = path.join(index, expected + '.json');
  if (!fs.existsSync(file)) fail('原版本没有登记；未回退到其他版本');
  if (fs.lstatSync(file).isSymbolicLink()) fail('登记文件不能为链接');
  const entry = JSON.parse(fs.readFileSync(file));
  if (entry.schemaVersion !== 1 || entry.contentHash !== expected || !path.isAbsolute(entry.directory)) fail('登记不符');
  return verify(entry.directory, expected);
}
function matchRun(selected, directory, capabilityId) {
  const modules = {'album.create':'packages/domain/album/run.cjs','member.fields.update':'packages/domain/member/fields.cjs'};
  if (!Object.hasOwn(modules,capabilityId)) fail('该任务类型没有登记恢复实现');
  const {openRun} = require(path.join(selected.directory,'packages/core/runs/storage.cjs'));
  const run = openRun(directory,capabilityId);
  const runner = require(path.join(selected.directory,modules[capabilityId]));
  const current = capabilityId === 'album.create'
    ? runner.binding(require(path.join(selected.directory,'packages/core/registry.cjs')).loadRegistry()) : runner.binding();
  if (canonical(current) !== canonical(run.plan.binding)) fail('快照与原任务绑定不符；不建立自动迁移');
  return run;
}
function bindRun(index, expected, directory) {
  const selected = resolve(index,expected);
  const plan = JSON.parse(fs.readFileSync(path.join(directory,'plan.json')));
  const run = matchRun(selected,directory,plan.capabilityId);
  const ref = {schemaVersion:1,contentHash:expected,runId:run.plan.runId,planHash:run.plan.planHash,capabilityId:run.plan.capabilityId};
  fs.writeFileSync(path.join(run.dir,'runtime.ref.json'),JSON.stringify(ref,null,2)+'\n',{flag:'wx'});
  return ref;
}
function resolveRun(index,directory) {
  const file = path.join(directory,'runtime.ref.json');
  if (fs.lstatSync(file).isSymbolicLink()) fail('任务版本引用不能是链接');
  const ref = JSON.parse(fs.readFileSync(file));
  if (ref.schemaVersion !== 1) fail('任务版本引用无效');
  const selected = resolve(index,ref.contentHash), run = matchRun(selected,directory,ref.capabilityId);
  if (ref.runId !== run.plan.runId || ref.planHash !== run.plan.planHash) fail('版本引用与任务不符');
  return {...selected,runId:ref.runId,planHash:ref.planHash,capabilityId:ref.capabilityId};
}
function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === 'help') return {help: 'capture --directory 新目录 --dependencies 完整依赖根目录；verify --directory 目录 --digest 摘要；register --directory 目录 --digest 摘要 --index 本地登记目录；resolve --index 本地登记目录 --digest 摘要；bind-run --index 目录 --digest 摘要 --run-dir 任务；resolve-run --index 目录 --run-dir 任务。仅本地人工快照，不执行任务、不联网。'};
  const allowed = {capture: ['directory','dependencies'], verify: ['directory','digest'], register: ['directory','digest','index'], resolve: ['index','digest'], 'bind-run':['index','digest','run-dir'], 'resolve-run':['index','run-dir']}[command];
  if (!allowed) fail('未知命令');
  const opts = {};
  for (let i=0;i<rest.length;i+=2) {
    const key = rest[i].slice(2);
    if (!rest[i].startsWith('--') || !allowed.includes(key) || opts[key] || !rest[i+1] || rest[i+1].startsWith('--')) fail('参数无效或重复');
    opts[key] = rest[i+1];
  }
  if (allowed.some(k => !opts[k])) fail('缺少必需参数');
  if (command === 'capture') return capture(path.resolve(opts.directory), path.resolve(opts.dependencies));
  if (command === 'verify') return verify(opts.directory, opts.digest);
  if (command === 'register') return register(opts.directory, opts.digest, opts.index);
  if (command === 'bind-run') return bindRun(opts.index,opts.digest,opts['run-dir']);
  if (command === 'resolve-run') return resolveRun(opts.index,opts['run-dir']);
  return resolve(opts.index, opts.digest);
}
if (require.main === module) { try { console.log(JSON.stringify(main(process.argv.slice(2)), null, 2)); }
  catch (e) { console.error(JSON.stringify({code: 'VERSION_MISMATCH', message: e.message})); process.exitCode=5; } }
module.exports = {capture, seal, verify, register, resolve, bindRun, resolveRun, inventory, dependencies};
