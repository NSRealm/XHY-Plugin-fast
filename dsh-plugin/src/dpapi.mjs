import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROTECT_SCRIPT = path.join(ROOT_DIR, 'protect.ps1');
const decryptCache = new Map();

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
const SECRET_KEY_RE = /^(authorization|z[-_]?token|cookie|password|secret|token|access[-_]?token|private[-_]?key|keybytes|smscode|verifycode|tmpsecretid|tmpsecretkey|sessiontoken|credentials)$/i;

export function redact(value, secrets = []) {
  const secretList = (Array.isArray(secrets) ? secrets : [secrets])
    .filter(v => typeof v === 'string' && v.length >= 6);
  function walk(node) {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        out[k] = SECRET_KEY_RE.test(k) ? '[REDACTED]' : walk(v);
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
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PROTECT_SCRIPT, '-Action', action];
  if (directory) args.push('-Directory', directory);
  const res = execFileSync('powershell.exe', args, {
    input: String(input ?? ''),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return res.trim();
}

export function dpapiBatch(operations) {
  if (!operations.length) return [];
  const out = [];
  for (let i = 0; i < operations.length; i += 32) {
    const chunk = operations.slice(i, i + 32);
    const raw = dpapiProtect('batch', JSON.stringify({ schema: 1, operations: chunk }));
    const parsed = JSON.parse(raw);
    if (parsed?.schema !== 1 || !Array.isArray(parsed.results) || parsed.results.length !== chunk.length) {
      throw new Error('DPAPI 批量解密响应格式异常。');
    }
    out.push(...parsed.results);
  }
  return out;
}

export function readDpapiJsonCached(filePath, protectFn = dpapiProtect) {
  const stat = fs.statSync(filePath);
  const stamp = `${stat.mtimeMs}:${stat.size}`;
  const cached = decryptCache.get(filePath);
  if (cached && cached.stamp === stamp) return cached.data;
  const cipher = fs.readFileSync(filePath, 'utf8').trim();
  const plainB64 = protectFn('unprotect', cipher);
  const data = parseLosslessJson(Buffer.from(plainB64, 'base64').toString('utf8'));
  decryptCache.set(filePath, { stamp, data });
  return data;
}

export function readDpapiJsonBatchCached(filePaths, protectFn = dpapiProtect) {
  const results = new Array(filePaths.length);
  const pending = [];
  for (let i = 0; i < filePaths.length; i++) {
    const fp = filePaths[i];
    const stat = fs.statSync(fp);
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    const cached = decryptCache.get(fp);
    if (cached && cached.stamp === stamp) {
      results[i] = cached.data;
    } else {
      pending.push({ index: i, filePath: fp, stamp, cipher: fs.readFileSync(fp, 'utf8').trim() });
    }
  }
  if (pending.length) {
    const batchFn = protectFn === dpapiProtect
      ? dpapiBatch
      : ops => ops.map(o => protectFn(o.action, o.input, o.directory));
    const plains = batchFn(pending.map(p => ({ action: 'unprotect', input: p.cipher })));
    for (let j = 0; j < pending.length; j++) {
      const p = pending[j];
      const data = parseLosslessJson(Buffer.from(plains[j], 'base64').toString('utf8'));
      decryptCache.set(p.filePath, { stamp: p.stamp, data });
      results[p.index] = data;
    }
  }
  return results;
}

export function invalidateDpapiCache(filePath) {
  if (filePath) decryptCache.delete(filePath);
  else decryptCache.clear();
}

export function localCredRoot(env = process.env) {
  const base = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'XiehuiyiAdminTools');
}

// C2, C6: Windows masked GUI prompt so technical support enters expired super-admin credentials without exposing them to chat or logs.
export function promptSuperCredentialDialog() {
  if (process.platform !== 'win32') throw new Error('仅支持在 Windows 桌面弹窗输入超管凭证。');
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = '更新协会易超管授权凭证'
$form.Size = New-Object System.Drawing.Size(460, 230)
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false

$lbl1 = New-Object System.Windows.Forms.Label
$lbl1.Text = 'Authorization Token (不含 Bearer 也可):'
$lbl1.Location = New-Object System.Drawing.Point(16, 18)
$lbl1.Size = New-Object System.Drawing.Size(410, 20)
$form.Controls.Add($lbl1)

$tbToken = New-Object System.Windows.Forms.TextBox
$tbToken.Location = New-Object System.Drawing.Point(16, 40)
$tbToken.Size = New-Object System.Drawing.Size(410, 24)
$tbToken.UseSystemPasswordChar = $true
$form.Controls.Add($tbToken)

$lbl2 = New-Object System.Windows.Forms.Label
$lbl2.Text = 'Z-TOKEN:'
$lbl2.Location = New-Object System.Drawing.Point(16, 78)
$lbl2.Size = New-Object System.Drawing.Size(410, 20)
$form.Controls.Add($lbl2)

$tbZToken = New-Object System.Windows.Forms.TextBox
$tbZToken.Location = New-Object System.Drawing.Point(16, 100)
$tbZToken.Size = New-Object System.Drawing.Size(410, 24)
$tbZToken.UseSystemPasswordChar = $true
$form.Controls.Add($tbZToken)

$ok = New-Object System.Windows.Forms.Button
$ok.Text = '加密保存'
$ok.Location = New-Object System.Drawing.Point(246, 146)
$ok.Size = New-Object System.Drawing.Size(86, 30)
$ok.DialogResult = [System.Windows.Forms.DialogResult]::OK
$form.AcceptButton = $ok
$form.Controls.Add($ok)

$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = '取消'
$cancel.Location = New-Object System.Drawing.Point(340, 146)
$cancel.Size = New-Object System.Drawing.Size(86, 30)
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.CancelButton = $cancel
$form.Controls.Add($cancel)

if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 2 }
$payload = @{ token = $tbToken.Text.Trim(); zToken = $tbZToken.Text.Trim() } | ConvertTo-Json -Compress
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::Out.Write($payload)
`;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8',
      timeout: 300000,
    });
    const parsed = JSON.parse(out.trim());
    if (!parsed?.token || !parsed?.zToken) throw new Error('超管 token 与 zToken 不能为空。');
    return parsed;
  } catch (err) {
    if (err?.status === 2) throw Object.assign(new Error('技术支持已取消输入超管凭证。'), { code: 'USER_CANCELLED' });
    throw new Error('未能通过弹窗获取超管凭证，请重试。');
  }
}

// C2, C6: Windows prompt for per-association login mobile when not yet stored locally.
export function promptMobileDialog(chamberName = '') {
  if (process.platform !== 'win32') throw new Error('仅支持在 Windows 桌面弹窗输入登录手机号。');
  const safeChamber = String(chamberName).replace(/['"`$]/g, '');
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = '输入协会登录手机号'
$form.Size = New-Object System.Drawing.Size(420, 175)
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false

$lbl = New-Object System.Windows.Forms.Label
$lbl.Text = '请输入用于登录「${safeChamber || '目标协会'}」的 11 位手机号:'
$lbl.Location = New-Object System.Drawing.Point(16, 18)
$lbl.Size = New-Object System.Drawing.Size(375, 22)
$form.Controls.Add($lbl)

$tb = New-Object System.Windows.Forms.TextBox
$tb.Location = New-Object System.Drawing.Point(16, 46)
$tb.Size = New-Object System.Drawing.Size(375, 24)
$form.Controls.Add($tb)

$ok = New-Object System.Windows.Forms.Button
$ok.Text = '确定'
$ok.Location = New-Object System.Drawing.Point(210, 92)
$ok.Size = New-Object System.Drawing.Size(86, 30)
$ok.DialogResult = [System.Windows.Forms.DialogResult]::OK
$form.AcceptButton = $ok
$form.Controls.Add($ok)

$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = '取消'
$cancel.Location = New-Object System.Drawing.Point(304, 92)
$cancel.Size = New-Object System.Drawing.Size(86, 30)
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.CancelButton = $cancel
$form.Controls.Add($cancel)

if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 2 }
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::Out.Write($tb.Text.Trim())
`;
  try {
    const mobile = execFileSync('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      encoding: 'utf8',
      timeout: 180000,
    }).trim();
    if (!/^1\d{10}$/.test(mobile)) throw new Error('手机号必须为 11 位数字。');
    return mobile;
  } catch (err) {
    if (err?.status === 2) throw Object.assign(new Error('技术支持已取消输入登录手机号。'), { code: 'USER_CANCELLED' });
    throw err;
  }
}
