import { execFile, spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

export const MAC_PYTHON = ['python3', 'python', '/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'];

// C1, C5: probe the interpreter only, never rerun a roster or declaration step.
export function findMacPython(run = spawnSync) {
  for (const command of MAC_PYTHON) {
    const result = run(command, ['-B', '-X', 'utf8', '-c', 'import sys, zipfile, xml.etree.ElementTree; sys.exit(sys.version_info.major != 3)'],
      { timeout: 5000, stdio: 'ignore' });
    if (result.status === 0) return command;
  }
  throw new Error('读取名单或 Word 文档需要 Python 3。请安装 Python 3 并重启 DeepSeek Harness 或 MCP 客户端。');
}

const SERVICE = 'com.xiehuiyi.admin-tools';
const ACCOUNT = 'session-key-v1';
const HEADER = 'xhy-mac-v1:';
const unavailable = () => Object.assign(new Error('无法读取协会易加密密钥，请解锁本机登录钥匙串并允许访问，再刷新会话。原凭证已保留。'), { code: 'KEYCHAIN_UNAVAILABLE' });

// C1, C2, C6: never replace an existing key or put key material in argv, logs or files.
function loadKey(root, create, run) {
  const security = (args, input) => run('/usr/bin/security', args, {
    input, encoding: 'utf8', timeout: 60000, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const find = () => security(['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w']);
  try {
    let result = find();
    if (result.status === 44 && create) {
      const existing = ['', 'chamber-sessions', 'chamber-sessions/sessions', 'mms-sessions'].some(sub => {
        const dir = path.join(root, sub);
        return fs.existsSync(dir) && fs.readdirSync(dir).some(name => name.endsWith('.dpapi'));
      });
      // C6: add only. If Harness and MCP start together, both use the winning item.
      if (!existing) security(['-i'], `add-generic-password -s ${SERVICE} -a ${ACCOUNT} -w ${randomBytes(32).toString('hex')}\n`);
      result = find();
    }
    const hex = result.stdout?.trim();
    if (result.status !== 0 || !/^[0-9a-f]{64}$/.test(hex)) throw unavailable();
    return Buffer.from(hex, 'hex');
  } catch {
    throw unavailable();
  }
}

function privateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) throw new Error('协会易凭证目录必须是当前用户自己的本机目录。');
  if ((stat.mode & 0o777) !== 0o700) fs.chmodSync(directory, 0o700);
  return 'OK';
}

// C1, C6: use the store's base64 interface. The file suffix stays covered by upload exclusions.
export function createMacProtection(root, run = spawnSync) {
  let key;
  return (action, input, directory) => {
    if (action === 'acl') return privateDirectory(directory);
    if (action === 'protect') {
      key ??= loadKey(root, true, run);
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(HEADER));
      const data = Buffer.concat([cipher.update(Buffer.from(input, 'base64')), cipher.final()]);
      return HEADER + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
    }
    if (action !== 'unprotect') throw new Error('未知的凭证保护操作。');
    if (!input.startsWith(HEADER)) throw new Error('凭证不是本机 Mac 保存的格式，请检查凭证目录。');
    key ??= loadKey(root, false, run);
    try {
      const data = Buffer.from(input.slice(HEADER.length), 'base64');
      if (data.length < 28 || HEADER + data.toString('base64') !== input) throw new Error();
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAAD(Buffer.from(HEADER));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('base64');
    } catch {
      throw new Error('无法解密协会易凭证，请确认使用原 Mac 用户和登录钥匙串。');
    }
  };
}

// C4, C19, C23: activate just the Chrome instance verified through its own CDP connection.
const MAC_ACTIVATE = `ObjC.import('AppKit')
function run(argv) {
  var app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[0]))
  if (app && ObjC.unwrap(app.bundleIdentifier) === 'com.google.Chrome') {
    app.activateWithOptions($.NSApplicationActivateIgnoringOtherApps)
  }
}`;

export async function activateMacChrome(pid, run = promisify(execFile)) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_ACTIVATE, '--', String(pid)], { timeout: 5000 });
}
