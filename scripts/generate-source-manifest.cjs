#!/usr/bin/env node
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function generate(root = ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const allowlist = JSON.parse(fs.readFileSync(path.join(root, 'packaging/skill-files.json'), 'utf8')).files;
  if (!Array.isArray(allowlist) || !allowlist.length) throw Error('packaging/skill-files.json 无效');
  const files = allowlist.map(rel => {
    const target = path.join(root, rel);
    const bytes = fs.readFileSync(target);
    return {
      path: rel,
      bytes: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    };
  });
  const manifest = {
    schemaVersion: 1,
    name: 'xiehuiyi-automatic',
    version: pkg.version,
    files,
  };
  const out = path.join(root, 'package-manifest.json');
  fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { out, count: files.length, version: pkg.version };
}

if (require.main === module) {
  console.log(JSON.stringify(generate()));
}

module.exports = { generate };
