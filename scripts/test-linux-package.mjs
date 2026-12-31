import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// C1, C9, C33–C37, T2: exercise only the installed package in a private local Linux directory.
if (process.platform !== 'linux' || process.arch !== 'x64') {
  throw new Error('请在本地 Linux x64 或 WSL 的 Linux 终端中运行安装包验收。');
}
const root = fileURLToPath(new URL('../', import.meta.url));
const target = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-package-'));
try {
  const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  });
  const archive = npm('pack', '--silent', '--ignore-scripts', '--pack-destination', target).trim();
  npm('install', '--prefix', target, '--prefer-offline', '--ignore-scripts', '--no-audit', '--no-fund', path.join(target, archive));
  const plugin = path.join(target, 'node_modules', 'shanghuiyi-admin-tools');
  fs.symlinkSync(path.join(plugin, 'dsh-plugin'), path.join(target, 'dsh-plugin'), 'dir');
  fs.symlinkSync(path.join(plugin, 'linux-web'), path.join(target, 'linux-web'), 'dir');
  fs.mkdirSync(path.join(target, 'tests'));
  const tests = ['tests/linux-installed.test.mjs', 'tests/linux-entry.test.mjs'];
  if (!process.argv.includes('--entry')) tests.push('tests/linux-web.test.mjs');
  for (const file of tests) fs.copyFileSync(path.join(root, file), path.join(target, file));
  const env = { ...process.env, HOME: target, XDG_DATA_HOME: path.join(target, 'data') };
  for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'CREDENTIALS_DIRECTORY', 'NODE_PATH']) delete env[key];
  execFileSync(process.execPath, ['--test', ...tests], { cwd: target, env, stdio: 'inherit' });
} finally {
  fs.rmSync(target, { recursive: true, force: true });
}
