'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const runtimeError = (code, message) => Object.assign(new Error(message), { code });
const frameworkEnvironment = () => ({ ...process.env, NODE_PATH: '', NODE_OPTIONS: '' });
const frameworkEntry = root => path.join(root, 'dist/apps/cli/main.js');
const probedNodes = new Map();

function selectFrameworkNode(root) {
  let expected;
  try {
    expected = readJson(path.join(root, 'upstream.lock.json')).toolchain;
    if (!/^\d+\.\d+\.\d+$/.test(expected.node) || !/^[a-f0-9]{64}$/.test(expected.executableSha256) ||
        !expected.platform || !expected.arch) throw Error();
  } catch {
    throw runtimeError('XHY_FRAMEWORK_LOCK_INVALID', '框架缺少有效的 upstream.lock.json 工具链记录');
  }
  const expectedLabel = `Node ${expected.node} (${expected.platform}-${expected.arch}), SHA-256 ${expected.executableSha256}`;
  const configured = process.env.XHY_FRAMEWORK_NODE;
  const candidate = configured || process.execPath;
  let executable;
  let hash;
  try {
    if (!path.isAbsolute(candidate)) throw Error();
    executable = fs.realpathSync(candidate);
    if (!fs.statSync(executable).isFile()) throw Error();
    hash = sha256(executable);
  } catch {
    throw runtimeError('XHY_FRAMEWORK_NODE_INVALID', `框架解释器路径无效：${candidate}；请将 XHY_FRAMEWORK_NODE 设置为匹配 ${expectedLabel} 的绝对路径`);
  }
  const isHost = executable === fs.realpathSync(process.execPath);
  if (hash !== expected.executableSha256) {
    const actual = isHost ? `Node ${process.versions.node} (${process.platform}-${process.arch}), ` : '';
    throw runtimeError('XHY_FRAMEWORK_NODE_MISMATCH', `框架解释器不匹配：${executable}，实际 ${actual}SHA-256 ${hash}；需要 ${expectedLabel}。请设置 XHY_FRAMEWORK_NODE`);
  }
  let actual = probedNodes.get(hash);
  if (!actual) {
    try {
      actual = isHost ? { node: process.versions.node, platform: process.platform, arch: process.arch } : JSON.parse(
        execFileSync(executable, ['-p', 'JSON.stringify({ node: process.versions.node, platform: process.platform, arch: process.arch })'], {
          cwd: root, encoding: 'utf8', windowsHide: true, timeout: 5000, maxBuffer: 4096, env: frameworkEnvironment(),
        }),
      );
    } catch {
      throw runtimeError('XHY_FRAMEWORK_NODE_INVALID', `框架解释器无法启动：${executable}；需要 ${expectedLabel}`);
    }
    if (probedNodes.size >= 8) probedNodes.clear();
    probedNodes.set(hash, actual);
  }
  if (actual.node !== expected.node || actual.platform !== expected.platform || actual.arch !== expected.arch) {
    throw runtimeError('XHY_FRAMEWORK_NODE_MISMATCH', `框架解释器实际为 Node ${actual.node} (${actual.platform}-${actual.arch})；需要 ${expectedLabel}`);
  }
  return { executable, version: actual.node };
}

function frameworkIssues(root, pkg) {
  const issues = [];
  const missing = [
    'package.json', 'package-lock.json', 'upstream.lock.json', 'python.lock.json', 'native.lock.json',
    'dist/apps/cli/main.js', 'dist/apps/supervisor/main.js', 'dist/packages/runtime/framework.js',
    'dist/packages/supervisor/bootstrap-node.js', 'packages/supervisor/bootstrap-python.py',
    'packages/sdk-python', 'packages/windows-process/JobHost.cs', 'scripts/native-build.mjs', 'contracts',
  ].filter(file => !fs.existsSync(path.join(root, file)));
  if (missing.length) issues.push({
    code: 'XHY_FRAMEWORK_NOT_BUILT',
    message: '框架交付物缺少：' + missing.join('、') + '。源码安装请先安装依赖并运行 npm --prefix framework run build',
  });

  try {
    const native = readJson(path.join(root, 'dist/native/build.json'));
    const lock = readJson(path.join(root, 'native.lock.json'));
    if (native.executableSha256 !== sha256(path.join(root, 'dist/native/xhy-job-host.exe')) ||
        native.sourceSha256 !== sha256(path.join(root, 'packages/windows-process/JobHost.cs')) ||
        native.buildScriptSha256 !== sha256(path.join(root, 'scripts/native-build.mjs')) ||
        native.compilerSha256 !== lock.compilerSha256) throw Error();
  } catch {
    issues.push({ code: 'XHY_FRAMEWORK_NATIVE_UNAVAILABLE', message: '缺少或无法核验框架 JobHost（dist/native/xhy-job-host.exe、build.json）；请重新构建或安装已验收的分发目录' });
  }

  const requireFromFramework = createRequire(path.join(root, 'package.json'));
  const unresolved = new Set(Object.entries(pkg?.dependencies ?? {}).filter(([name, expected]) => {
    try {
      for (let dir = path.dirname(requireFromFramework.resolve(name)); ; dir = path.dirname(dir)) {
        const manifest = path.join(dir, 'package.json');
        if (fs.existsSync(manifest)) {
          const resolved = readJson(manifest);
          if (resolved.name === name) return resolved.version !== expected;
        }
        if (path.dirname(dir) === dir) return true;
      }
    } catch { return true; }
  }).map(([name, version]) => `${name}@${version}`));
  try {
    const file = path.join(root, 'package-lock.json');
    const upstream = readJson(path.join(root, 'upstream.lock.json'));
    if (sha256(file) !== upstream.packageLockSha256) throw Error();
    for (const [location, dependency] of Object.entries(readJson(file).packages)) {
      if (!location || dependency.dev || dependency.optional) continue;
      try {
        const installed = readJson(path.join(root, location, 'package.json'));
        if (installed.version === dependency.version) continue;
      } catch { /* Report the missing or unreadable locked dependency. */ }
      unresolved.add(`${location.replace(/^node_modules\//, '')}@${dependency.version}`);
    }
  } catch {
    issues.push({ code: 'XHY_FRAMEWORK_DEPENDENCY_LOCK_INVALID', message: '框架 package-lock.json 缺失或与 upstream.lock.json 中的摘要不一致' });
  }
  if (unresolved.size) issues.push({
    code: 'XHY_FRAMEWORK_DEPENDENCIES_UNAVAILABLE',
    message: '框架缺少锁定的运行依赖：' + [...unresolved].join('、') + '。请在框架目录安装锁定依赖',
  });
  return issues;
}

module.exports = { frameworkEntry, frameworkEnvironment, frameworkIssues, selectFrameworkNode };
