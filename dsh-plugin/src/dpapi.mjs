import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { macDialog } from './macos.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROTECT_SCRIPT = path.join(ROOT_DIR, 'protect.ps1');
const PROTECT_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PROTECT_SCRIPT, '-Action'];
const PROTECT_OPTIONS = { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 16 * 1024 * 1024 };
const decryptCache = new Map();
const providers = new WeakMap();

// C2, C6: a new Keychain provider must authorize its own cache, even in the same host.
function providerId(fn) {
  if (!providers.has(fn)) providers.set(fn, Symbol());
  return providers.get(fn);
}

// C4: preserve 64-bit integer IDs as strings to prevent target/admin ID truncation.
export function parseLosslessJson(text) {
  return JSON.parse(String(text).replace(/^\uFEFF/, ''), (_k, v, ctx) => {
    if (typeof v === 'number' && ctx && typeof ctx.source === 'string' && /^-?\d+$/.test(ctx.source)) {
      const n = BigInt(ctx.source);
      if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) return ctx.source;
    }
    return v;
  });
}

// C6: redact credential keys and exact secret values from every output and error.
const SECRET_KEY_RE = /^(authorization|z[-_]?token|cookie|(?:user|initial|init|new|old)?(?:password|pwd)|secret|pollSecret|contact[-_]?secret|permanent[-_]?code|token|access[-_]?token|private[-_]?key|keybytes|mchKey|payCert|smscode|verifycode|tmpsecretid|tmpsecretkey|sessiontoken|credentials)$/i;

function credentialValues(value) {
  if (Array.isArray(value)) return value.flatMap(credentialValues);
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([name, item]) => (
    SECRET_KEY_RE.test(name) && typeof item === 'string' ? [item] : credentialValues(item)
  ));
}

export function redact(value, secrets = [], requestParams) {
  const sessionValues = (Array.isArray(secrets) ? secrets : [secrets])
    .filter(v => typeof v === 'string' && v.length >= 6);
  const secretList = [...new Set([...sessionValues, ...credentialValues(requestParams).filter(Boolean)])]
    .sort((a, b) => b.length - a.length);
  function walk(node) {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        out[k] = SECRET_KEY_RE.test(k) && v != null && v !== '' ? '[REDACTED]' : walk(v);
      }
      return out;
    }
    if (typeof node === 'string') {
      let text = node;
      for (const s of secretList) text = text.split(s).join('[REDACTED]');
      return text;
    }
    return node;
  }
  return walk(value);
}

// C1, C2: invoke Windows DPAPI helper compatible with existing XiehuiyiAdminTools session files.
export function dpapiProtect(action, input = '', directory = '') {
  if (process.platform !== 'win32') throw new Error('仅支持 Windows DPAPI 凭证保护。');
  const args = [...PROTECT_ARGS, action];
  if (directory) args.push('-Directory', directory);
  const res = execFileSync('powershell.exe', args, {
    ...PROTECT_OPTIONS, input: String(input ?? ''),
  });
  return res.trim();
}

// C6: never include the batch input or decrypted response in an error.
function decodeBatch(raw, count) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch {}
  if (parsed?.schema !== 1 || !Array.isArray(parsed.results) || parsed.results.length !== count ||
      parsed.results.some(value => typeof value !== 'string' || !value)) {
    throw new Error('DPAPI 批量处理响应格式异常。');
  }
  return parsed.results;
}

export function dpapiBatch(operations, protectFn = dpapiProtect) {
  if (!operations.length) return [];
  if (protectFn !== dpapiProtect) {
    return operations.map(o => protectFn(o.action, o.input ?? '', o.directory));
  }
  const out = [];
  for (let i = 0; i < operations.length; i += 32) {
    const chunk = operations.slice(i, i + 32);
    const raw = dpapiProtect('batch', JSON.stringify({ schema: 1, operations: chunk }));
    out.push(...decodeBatch(raw, chunk.length));
  }
  return out;
}

// C2, C6: prepare the directories and existing records while the browser is still being sampled.
export async function prepareDpapiBatch(operations, protectFn = dpapiProtect) {
  if (protectFn !== dpapiProtect || process.platform !== 'win32') return dpapiBatch(operations, protectFn);
  const raw = await new Promise((resolve, reject) => {
    const fail = () => reject(new Error('未能准备 Windows 加密会话存储。'));
    const child = execFile('powershell.exe', [...PROTECT_ARGS, 'batch'], PROTECT_OPTIONS,
      (error, stdout) => error ? fail() : resolve(stdout));
    child.stdin.on('error', fail);
    child.stdin.end(JSON.stringify({ schema: 1, operations }));
  });
  return decodeBatch(raw, operations.length);
}

function fileStamp(filePath) {
  const stat = fs.statSync(filePath);
  return `${stat.ino}:${stat.ctimeMs}:${stat.mtimeMs}:${stat.size}`;
}

// C2, C6: cache a separate copy of the exact record just committed under the shared identity lock.
export function cacheSavedAdmin(filePath, saved, protectFn = dpapiProtect) {
  const data = parseLosslessJson(JSON.stringify(saved));
  decryptCache.set(filePath, { stamp: fileStamp(filePath), data, provider: providerId(protectFn) });
}

export function readDpapiJsonCached(filePath, protectFn = dpapiProtect) {
  const stamp = fileStamp(filePath);
  const cached = decryptCache.get(filePath);
  if (cached && cached.stamp === stamp && cached.provider === providerId(protectFn)) return cached.data;
  const cipher = fs.readFileSync(filePath, 'utf8').trim();
  const plainB64 = protectFn('unprotect', cipher);
  const data = parseLosslessJson(Buffer.from(plainB64, 'base64').toString('utf8'));
  decryptCache.set(filePath, { stamp, data, provider: providerId(protectFn) });
  return data;
}

export function readDpapiJsonBatchCached(filePaths, protectFn = dpapiProtect) {
  const results = new Array(filePaths.length);
  const pending = [];
  for (let i = 0; i < filePaths.length; i++) {
    const fp = filePaths[i];
    const stamp = fileStamp(fp);
    const cached = decryptCache.get(fp);
    if (cached && cached.stamp === stamp && cached.provider === providerId(protectFn)) {
      results[i] = cached.data;
    } else {
      pending.push({ index: i, filePath: fp, stamp, cipher: fs.readFileSync(fp, 'utf8').trim() });
    }
  }
  if (pending.length) {
    const plains = dpapiBatch(pending.map(p => ({ action: 'unprotect', input: p.cipher })), protectFn);
    for (let j = 0; j < pending.length; j++) {
      const p = pending[j];
      const data = parseLosslessJson(Buffer.from(plains[j], 'base64').toString('utf8'));
      decryptCache.set(p.filePath, { stamp: p.stamp, data, provider: providerId(protectFn) });
      results[p.index] = data;
    }
  }
  return results;
}

export function invalidateDpapiCache(filePath) {
  if (filePath) decryptCache.delete(filePath);
  else decryptCache.clear();
}

export function localCredRoot(env = process.env, platform = process.platform, home = os.homedir()) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'XiehuiyiAdminTools');
  const base = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return path.join(base, 'XiehuiyiAdminTools');
}

// C2, C6: Windows masked GUI prompt so technical support enters expired super-admin credentials without exposing them to chat or logs.
export function promptSuperCredentialDialog() {
  if (process.platform === 'darwin') return macDialog('super');
  if (process.platform !== 'win32') throw new Error('仅支持在 Windows 桌面弹窗输入超管凭证。');
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = '更新协会易超管授权凭证'
$form.Size = New-Object System.Drawing.Size(460, 165)
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false

$lbl1 = New-Object System.Windows.Forms.Label
$lbl1.Text = 'Authorization（可含 Bearer）'
$lbl1.Location = New-Object System.Drawing.Point(16, 18)
$lbl1.Size = New-Object System.Drawing.Size(410, 20)
$form.Controls.Add($lbl1)

$tbToken = New-Object System.Windows.Forms.TextBox
$tbToken.Location = New-Object System.Drawing.Point(16, 40)
$tbToken.Size = New-Object System.Drawing.Size(410, 24)
$tbToken.UseSystemPasswordChar = $true
$form.Controls.Add($tbToken)

$ok = New-Object System.Windows.Forms.Button
$ok.Text = '加密保存'
$ok.Location = New-Object System.Drawing.Point(246, 81)
$ok.Size = New-Object System.Drawing.Size(86, 30)
$ok.DialogResult = [System.Windows.Forms.DialogResult]::OK
$form.AcceptButton = $ok
$form.Controls.Add($ok)

$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = '取消'
$cancel.Location = New-Object System.Drawing.Point(340, 81)
$cancel.Size = New-Object System.Drawing.Size(86, 30)
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.CancelButton = $cancel
$form.Controls.Add($cancel)

if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 2 }
$payload = @{ token = $tbToken.Text.Trim() } | ConvertTo-Json -Compress
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::Out.Write($payload)
`;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8',
      timeout: 300000,
    });
    const parsed = JSON.parse(out.trim());
    if (!parsed?.token) throw new Error('超管 Authorization 不能为空。');
    return parsed;
  } catch (err) {
    if (err?.status === 2) throw Object.assign(new Error('技术支持已取消输入超管凭证。'), { code: 'USER_CANCELLED' });
    throw new Error('未能通过弹窗获取超管凭证，请重试。');
  }
}

// C2, C6: Windows prompt for per-association login mobile when not yet stored locally.
export function promptMobileDialog(chamberName = '', { shId, defaultMobileHint = '' } = {}) {
  const maskedDefault = /^1\d{2}\*{4}\d{4}$/.test(defaultMobileHint) ? defaultMobileHint : '';
  const association = `${chamberName || '目标协会'}${shId ? `（协会 ${shId}）` : ''}`;
  if (process.platform === 'darwin') return macDialog('mobile', association, maskedDefault);
  if (process.platform !== 'win32') throw new Error('仅支持在 Windows 桌面弹窗输入登录手机号。');
  const script = `
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$options = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = '输入协会登录手机号'
$form.Size = New-Object System.Drawing.Size(420, 195)
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false

$lbl = New-Object System.Windows.Forms.Label
$lbl.Text = '请选择用于登录「' + $options.association + '」的手机号。'
$lbl.Location = New-Object System.Drawing.Point(16, 18)
$lbl.Size = New-Object System.Drawing.Size(375, 40)
$form.Controls.Add($lbl)

$tb = New-Object System.Windows.Forms.TextBox
$tb.Location = New-Object System.Drawing.Point(16, 60)
$tb.Size = New-Object System.Drawing.Size(375, 24)
$form.Controls.Add($tb)

$ok = New-Object System.Windows.Forms.Button
$ok.Text = '使用输入号码'
$ok.Location = New-Object System.Drawing.Point(188, 106)
$ok.Size = New-Object System.Drawing.Size(108, 30)
$ok.DialogResult = [System.Windows.Forms.DialogResult]::OK
$form.AcceptButton = $ok
$form.Controls.Add($ok)

$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = '取消'
$cancel.Location = New-Object System.Drawing.Point(304, 106)
$cancel.Size = New-Object System.Drawing.Size(86, 30)
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.CancelButton = $cancel
$form.Controls.Add($cancel)

if ($options.maskedDefault) {
    $useDefault = New-Object System.Windows.Forms.Button
    $useDefault.Text = '使用默认号 ' + $options.maskedDefault
    $useDefault.Location = New-Object System.Drawing.Point(16, 106)
    $useDefault.Size = New-Object System.Drawing.Size(164, 30)
    $useDefault.DialogResult = [System.Windows.Forms.DialogResult]::Yes
    $form.Controls.Add($useDefault)
}
$choice = $form.ShowDialog()
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($choice -eq [System.Windows.Forms.DialogResult]::Yes) {
    [Console]::Out.Write('use-default')
    exit 0
}
if ($choice -ne [System.Windows.Forms.DialogResult]::OK) { exit 2 }
[Console]::Out.Write($tb.Text.Trim())
`;
  let mobile;
  try {
    mobile = execFileSync('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      input: JSON.stringify({ association, maskedDefault }),
      encoding: 'utf8',
      timeout: 180000,
    }).trim();
  } catch (err) {
    if (err?.status === 2) throw Object.assign(new Error('技术支持已取消输入登录手机号。'), { code: 'USER_CANCELLED' });
    throw new Error('未能通过弹窗获取登录手机号，请重试。');
  }
  if (mobile === 'use-default' && maskedDefault) return { useDefault: true };
  if (!/^1\d{10}$/.test(mobile)) throw new Error('手机号必须为 11 位数字。');
  return mobile;
}
