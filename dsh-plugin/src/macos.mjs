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

// C2, C6: only static AppleScript runs. Association text is data, and answers stay in the pipe.
export const MAC_DIALOG = `on run argv
  try
    if item 1 of argv is "super" then
      set replyBox to display dialog "请输入超管 Authorization（可含 Bearer）" with title "更新协会易超管授权凭证" default answer "" buttons {"取消", "加密保存"} default button 2 cancel button 1 with hidden answer
    else
      set questionText to "请输入用于登录「" & (item 2 of argv) & "」的 11 位手机号。"
      set hintText to item 3 of argv
      if hintText is not "" then
        set defaultChoice to "使用默认号 " & hintText
        set replyBox to display dialog questionText with title "协会登录手机号" default answer "" buttons {"取消", defaultChoice, "使用输入号码"} default button 3 cancel button 1
        if button returned of replyBox is defaultChoice then return "default"
      else
        set replyBox to display dialog questionText with title "协会登录手机号" default answer "" buttons {"取消", "使用输入号码"} default button 2 cancel button 1
      end if
    end if
    return "answer:" & (text returned of replyBox)
  on error number -128
    return "cancel"
  end try
end run`;

export function macDialog(kind, association = '', maskedDefault = '', run = spawnSync) {
  const superAdmin = kind === 'super';
  const hint = !superAdmin && /^1\d{2}\*{4}\d{4}$/.test(maskedDefault) ? maskedDefault : '';
  const label = superAdmin ? '超管凭证' : '登录手机号';
  const failure = () => new Error(`未能打开 Mac 的${label}输入框，请在本机桌面重试。`);
  let reply;
  try {
    const result = run('/usr/bin/osascript', ['-e', MAC_DIALOG, '--', kind, association, hint], {
      encoding: 'utf8', timeout: superAdmin ? 300000 : 180000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (result.status !== 0) throw failure();
    reply = result.stdout.trim();
  } catch { throw failure(); }
  if (reply === 'cancel') throw Object.assign(new Error(`技术支持已取消输入${label}。`), { code: 'USER_CANCELLED' });
  if (reply === 'default' && hint) return { useDefault: true };
  if (!reply.startsWith('answer:')) throw failure();
  const value = reply.slice(7).trim();
  if (superAdmin) {
    if (!value) throw new Error('超管 Authorization 不能为空。');
    return { token: value };
  }
  if (!/^1\d{10}$/.test(value)) throw new Error('手机号必须为 11 位数字。');
  return value;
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
