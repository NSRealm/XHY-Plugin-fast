import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = data => createHash('sha256').update(data).digest('hex');
const json = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));

function expected() {
  const lock = json('package-lock.json');
  const packages = Object.fromEntries(Object.entries(lock.packages).filter(([key]) => key).map(([key, value]) => {
    if (!value.integrity || !value.resolved?.startsWith('https://registry.npmjs.org/') || value.link) throw Error('Unpinned dependency: ' + key);
    return [key, { version: value.version, resolved: value.resolved, integrity: value.integrity, license: value.license ?? 'SEE PACKAGE LICENSE',
      ...(value.optional ? { optional: true } : {}), ...(value.os ? { os: value.os } : {}), ...(value.cpu ? { cpu: value.cpu } : {}) }];
  }));
  return {
    schemaVersion: 1,
    upstream: { repository: 'https://github.com/deepseek-ai/deepseek-harness', commit: '60d811de43a819eb4317966845c9fc677c41b50d', method: 'published-npm-artifacts', patches: [] },
    toolchain: { node: process.versions.node, platform: process.platform, arch: process.arch, executableSha256: sha(fs.readFileSync(process.execPath)) },
    packageLockSha256: sha(fs.readFileSync(path.join(root, 'package-lock.json'))), packages,
    optionalNativeAddon: 'not-installed; Loader native ESM resolution verified on the pinned Node runtime',
  };
}

export function checkUpstream() {
  const recorded = json('upstream.lock.json'), actual = expected();
  if (JSON.stringify(recorded) !== JSON.stringify(actual)) throw Error('Upstream lock or exact Node runtime mismatch');
  const manifest = json('package.json'), lock = json('package-lock.json').packages[''];
  for (const group of ['dependencies', 'devDependencies']) {
    if (JSON.stringify(manifest[group]) !== JSON.stringify(lock[group])) {
      const keys = Object.keys(manifest[group]);
      if (keys.length !== Object.keys(lock[group]).length || keys.some(name => manifest[group][name] !== lock[group][name])) throw Error('Package manifest/lock mismatch');
    }
  }
  let platformSkipped = 0;
  for (const [key, record] of Object.entries(recorded.packages)) {
    if (record.optional && ((record.os && !record.os.includes(process.platform)) || (record.cpu && !record.cpu.includes(process.arch)))) {
      platformSkipped++; continue;
    }
    const installed = json(key + '/package.json');
    if (installed.version !== record.version) throw Error('Installed dependency version mismatch: ' + key);
  }
  return { status: 'verified', node: actual.toolchain.node, platform: actual.toolchain.platform, arch: actual.toolchain.arch, packages: Object.keys(actual.packages).length,
    installed: Object.keys(actual.packages).length - platformSkipped, platformSkipped, packageLockSha256: actual.packageLockSha256 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const command = process.argv[2] ?? 'check';
    if (process.argv.length > 3 || !['check', 'write'].includes(command)) throw Error('Usage: upstream-lock.mjs check|write');
    if (command === 'write') fs.writeFileSync(path.join(root, 'upstream.lock.json'), JSON.stringify(expected(), null, 2) + '\n');
    console.log(JSON.stringify(checkUpstream(), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
