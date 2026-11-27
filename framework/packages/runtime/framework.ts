import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { digest } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';

export const frameworkRoot = fileURLToPath(new URL('../../../', import.meta.url));
export function frameworkDigest(): string {
  const files: Record<string, string> = {};
  function walk(relative: string) {
    for (const e of fs.readdirSync(path.join(frameworkRoot, relative), { withFileTypes: true })) {
      const name = relative + '/' + e.name;
      if (e.isSymbolicLink()) fail('versionMismatch', '框架不能通过链接加载运行文件');
      if (e.isDirectory()) walk(name);
      else if (e.isFile() && /\.(js|py|json|exe|cs)$/.test(name)) files[name] = createHash('sha256').update(fs.readFileSync(path.join(frameworkRoot, name))).digest('hex');
    }
  }
  for (const name of ['dist', 'contracts', 'packages/sdk-python', 'packages/supervisor', 'packages/windows-process']) walk(name);
  for (const name of ['package-lock.json', 'upstream.lock.json', 'python.lock.json', 'native.lock.json']) files[name] = createHash('sha256').update(fs.readFileSync(path.join(frameworkRoot, name))).digest('hex');
  return digest(files);
}
