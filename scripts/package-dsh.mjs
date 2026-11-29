import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import frameworkRuntime from '../packages/core/framework-runtime.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const { values } = parseArgs({
  options: { out: { type: 'string' }, 'framework-evidence': { type: 'string' }, 'publish-version': { type: 'string' } },
});
if (!values.out) throw Error('Usage: package-dsh.mjs --out <new release directory> [--framework-evidence <test:package output>] [--publish-version <version>]');

const output = path.resolve(values.out), framework = path.join(root, 'framework');
const frameworkPackage = read(path.join(framework, 'package.json'));
const publishVersion = values['publish-version'];
if (publishVersion !== undefined) {
  const { valid } = createRequire(path.join(framework, 'package.json'))('semver');
  if (!publishVersion || valid(publishVersion) !== publishVersion) throw Error('A publish version must be an exact semver version');
}

function relativePath(directory, name) {
  if (path.isAbsolute(name) || name.split('/').some(part => !part || part === '.' || part === '..' || /[\\:]/.test(part))) {
    throw Error('Invalid release path: ' + name);
  }
  return path.join(directory, name);
}

function copy(source, releaseRoot, name) {
  const target = relativePath(releaseRoot, name);
  if (!fs.lstatSync(source).isFile()) throw Error('Release inputs must be regular files: ' + name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
}

function sourceFrameworkFiles() {
  const issues = frameworkRuntime.frameworkIssues(framework, frameworkPackage);
  if (issues.length) throw Error(issues.map(issue => issue.message).join('\n'));
  const files = Object.create(null);
  function collect(name) {
    const file = relativePath(framework, name);
    const stat = fs.lstatSync(file);
    if (stat.isFile()) files[name] = sha(fs.readFileSync(file));
    else if (stat.isDirectory()) for (const child of fs.readdirSync(file)) collect(name + '/' + child);
    else throw Error('Framework release inputs must be regular files or directories: ' + name);
  }
  for (const name of ['package.json', 'package-lock.json', ...frameworkPackage.files]) collect(name);
  return files;
}

const evidence = values['framework-evidence'] ? path.resolve(values['framework-evidence']) : null;
const bundle = evidence ? path.join(evidence, 'bundle') : framework;
const manifest = evidence ? read(path.join(bundle, 'bundle.manifest.json')) : null;
const sorted = Object.fromEntries(Object.entries(manifest?.files ?? sourceFrameworkFiles()).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
const frameworkBundleHash = sha(JSON.stringify(sorted));
if (evidence) {
  const report = read(path.join(evidence, 'report.json'));
  if (report.status !== 'verified' || manifest.schemaVersion !== 1 || report.contentHash !== frameworkBundleHash ||
      manifest.contentHash !== frameworkBundleHash) throw Error('The framework evidence does not verify the distribution manifest');
}

const { executable } = frameworkRuntime.selectFrameworkNode(framework);
const npm = path.join(path.dirname(executable), 'node_modules/npm/bin/npm-cli.js');
const sourcePaths = [
  'package.json', 'package-lock.json', 'README.md', '功能清单.md', 'dsh-plugin', 'plugins', 'article-convert', 'packages', 'contracts',
  'shy-api.cjs', 'protect.ps1', 'sign.cjs', 'chamber-session-path.cjs', 'credential-protect.cjs', 'session-store.cjs', 'mobile-store.cjs',
  'test-fixtures/dsh-article-convert.json', 'test-fixtures/ssl-test-only.key', 'test-fixtures/ssl-test-only.pem',
  'skills/interface-maintenance/references/console-admin-api.json',
];
const tracked = execFileSync('git', ['ls-files', '-z', '--', ...sourcePaths], { cwd: root, encoding: 'utf8', windowsHide: true }).split('\0').filter(Boolean);
const releaseFiles = new Set([...tracked, 'packages/core/framework-runtime.cjs', 'test-fixtures/dsh-article-convert.json',
  'skills/interface-maintenance/references/console-admin-api.json']);
// Include registered additions within the release scope before they are staged in Git.
const inventory = read(path.join(root, 'contracts', 'dependency-inventory.json'));
for (const [name, record] of Object.entries(inventory.files)) {
  if (releaseFiles.has(name) || !sourcePaths.some(source => name === source || name.startsWith(source + '/'))) continue;
  const file = relativePath(root, name);
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile() || sha(fs.readFileSync(file)) !== record.sha256) {
    throw Error('Registered DSH release input is missing or changed: ' + name + '. Update the dependency inventory before packaging.');
  }
  releaseFiles.add(name);
}
if (publishVersion) releaseFiles.delete('package-lock.json');
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
const { frameworkDigest } = await import('../framework/dist/packages/runtime/framework.js');
const digest = frameworkDigest();
fs.mkdirSync(output);
const targetFramework = path.join(output, 'framework');
for (const name of releaseFiles) copy(relativePath(root, name), output, name);
for (const [name, expected] of Object.entries(sorted)) {
  const source = relativePath(bundle, name);
  copy(source, targetFramework, name);
  if (sha(fs.readFileSync(relativePath(targetFramework, name))) !== expected) throw Error('Verified framework file changed: ' + name);
}
for (const cwd of publishVersion ? [targetFramework] : [output, targetFramework]) {
  execFileSync(executable, [npm, 'ci', '--offline', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd, env: frameworkRuntime.frameworkEnvironment(), windowsHide: true, stdio: 'inherit',
  });
}
const { frameworkDigest: shippedDigest } = await import(pathToFileURL(path.join(targetFramework, 'dist/packages/runtime/framework.js')).href);
if (shippedDigest() !== digest) throw Error('Verified framework differs from the currently built source');
const pkg = read(path.join(targetFramework, 'package.json'));
const issues = frameworkRuntime.frameworkIssues(targetFramework, pkg);
if (issues.length) throw Error(issues.map(issue => issue.message).join('\n'));
if (publishVersion) {
  const attributes = '.gitattributes';
  // A Git checkout must preserve the exact bytes covered by the framework digest.
  fs.writeFileSync(path.join(output, attributes), '* -text\n', { flag: 'wx' });
  releaseFiles.add(attributes);
  const file = path.join(output, 'package.json');
  const { private: _private, scripts: _scripts, ...metadata } = read(file);
  const files = [attributes, ...sourcePaths.filter(name => name !== 'package.json' && name !== 'package-lock.json'), 'framework', 'dsh-release.json'];
  fs.writeFileSync(file, JSON.stringify({
    ...metadata,
    version: publishVersion,
    engines: frameworkPackage.engines,
    os: ['win32'],
    cpu: ['x64'],
    files,
  }, null, 2) + '\n');
}
const release = { schemaVersion: 1, revision, frameworkDigest: digest, frameworkBundleHash,
  pluginFiles: Object.fromEntries([...releaseFiles].sort().map(name => [name, sha(fs.readFileSync(relativePath(output, name)))])) };
fs.writeFileSync(path.join(output, 'dsh-release.json'), JSON.stringify(release, null, 2) + '\n', { flag: 'wx' });

if (publishVersion) {
  const [archive] = JSON.parse(execFileSync(executable, [npm, 'pack', '--dry-run', '--ignore-scripts', '--json'], {
    cwd: output, env: frameworkRuntime.frameworkEnvironment(), windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  }));
  const packed = new Set(archive.files.map(file => file.path));
  const lock = read(path.join(targetFramework, 'package-lock.json'));
  const expected = [...releaseFiles, ...Object.keys(sorted).map(name => 'framework/' + name), 'dsh-release.json'];
  for (const [location, dependency] of Object.entries(lock.packages)) {
    if (location && !dependency.dev && !dependency.optional) expected.push(`framework/${location}/package.json`);
  }
  const missing = expected.filter(name => !packed.has(name));
  if (missing.length) throw Error('npm pack would omit release files: ' + missing.join(', '));
  if ([...packed].some(name => /(^|\/)(node|python\d*)\.exe$/i.test(name))) throw Error('System interpreters must stay outside the plugin package');
}
console.log(JSON.stringify({ output, revision, frameworkDigest: digest, frameworkBundleHash, ...(publishVersion ? { version: publishVersion } : {}) }));
