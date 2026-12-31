import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const failure = () => Object.assign(new Error('无法使用 Linux 加密凭证，请检查个人密钥和目录权限。原记录已保留。'),
  { code: 'LINUX_CREDENTIAL_UNAVAILABLE' });

// C6, C34: accept the service user's private key or a root-owned systemd credential granted through its unit ACL.
export function credentialKeyAllowed(stat, directory, uid = process.getuid?.(), directoryStat) {
  if (!stat.isFile() || stat.size !== 32) return false;
  if (uid === undefined) return true;
  if (stat.uid === uid) return (stat.mode & 0o077) === 0;
  if (stat.uid !== 0 || (stat.mode & 0o027) !== 0) return false;
  const resolved = path.posix.resolve(directory);
  if (path.posix.dirname(resolved) !== '/run/credentials') return false;
  const dir = directoryStat ?? fs.lstatSync(resolved);
  return dir.isDirectory() && dir.uid === 0 && (dir.mode & 0o022) === 0;
}

// C6, C34: systemd supplies a distinct 32-byte binary xhy-admin.key per service account.
export function createLinuxProtection(root, directory = process.env.CREDENTIALS_DIRECTORY) {
  const uid = process.getuid?.();
  root = path.resolve(root);
  function privateDirectory(dir) {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || (uid !== undefined && stat.uid !== uid)) throw failure();
    if (uid !== undefined && (stat.mode & 0o777) !== 0o700) fs.chmodSync(dir, 0o700);
  }

  function crypt(key, record, action, input) {
    const relative = path.relative(root, record);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw failure();
    const aad = Buffer.from(JSON.stringify(['xhy-v1', uid, root, relative]));
    if (action === 'protect') {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad);
      const body = Buffer.concat([cipher.update(input, 'base64'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    }
    const bytes = Buffer.from(input, 'base64');
    if (action !== 'unprotect' || bytes.length <= 28) throw failure();
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    decipher.setAAD(aad);
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('base64');
  }

  function keyInfo() {
    try {
      if (!directory || !path.isAbsolute(directory)) throw failure();
      const file = path.join(directory, 'xhy-admin.key');
      const stat = fs.lstatSync(file);
      if (!credentialKeyAllowed(stat, directory, uid)) throw failure();
      return { file, stamp: [stat.ino, stat.ctimeMs, stat.mtimeMs].join(':') };
    } catch {
      throw failure();
    }
  }

  function protect(action, input, dir, record) {
    let key;
    try {
      privateDirectory(root);
      if (action === 'acl') return privateDirectory(dir);
      key = fs.readFileSync(keyInfo().file);
      // C2, C6, C34: never replace an existing file using a different key or record identity.
      if (action === 'protect' && fs.existsSync(record)) {
        crypt(key, record, 'unprotect', fs.readFileSync(record, 'utf8').trim());
      }
      return crypt(key, record, action, input);
    } catch {
      throw failure();
    } finally {
      key?.fill(0);
    }
  }
  protect.cacheStamp = () => keyInfo().stamp;
  return protect;
}
