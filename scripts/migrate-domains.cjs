#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildDomainPlugin, inspectBuiltPlugin } = require('./build-domain-plugin.cjs');

const ROOT = path.resolve(__dirname, '..');

const DOMAIN_TITLES = {
  person: '个人档案域插件',
  journal: '电子会刊域插件',
  activity: '活动管理域插件',
  invoice: '会费发票域插件',
  album: '相册视频域插件',
  questionnaire: '问卷调查域插件',
  article: '文章与栏目域插件',
  cert: '证书与模板域插件',
  site: '协会官网域插件',
  member: '会员与任职域插件',
};

function discoverLegacyByDomain() {
  const groups = {};
  const entries = fs.readdirSync(ROOT, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(ROOT, d.name, 'module/module.json')))
    .map(d => d.name)
    .sort();
  for (const dir of entries) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'module/module.json'), 'utf8'));
    if (manifest.runtime?.kind !== 'node') continue; // article-convert stays separate Python module
    const domain = manifest.id.split('.')[0];
    (groups[domain] ??= []).push(dir);
  }
  return groups;
}

async function main(argv = process.argv.slice(2)) {
  const groups = discoverLegacyByDomain();
  let targets = Object.keys(groups).sort();
  const idx = argv.indexOf('--domains');
  if (idx >= 0 && argv[idx + 1]) {
    targets = argv[idx + 1].split(',').map(s => s.trim()).filter(Boolean);
  }
  const results = [];
  for (const domain of targets) {
    const legacyDirs = groups[domain];
    if (!legacyDirs || !legacyDirs.length) throw Error('未找到域的旧模块：' + domain);
    const built = buildDomainPlugin({
      domain,
      title: DOMAIN_TITLES[domain] || (domain + ' 域插件'),
      legacyDirs,
    });
    const inspected = await inspectBuiltPlugin(built.modDir);
    const selftest = spawnSync(process.execPath, [path.join(built.modDir, 'selftest.mjs')], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    });
    if (selftest.status !== 0) {
      throw Error(`域 ${domain} selftest 失败：${selftest.stderr || selftest.stdout}`);
    }
    results.push({
      domain,
      legacyCount: built.legacyCount,
      operations: built.operations,
      reads: built.reads,
      writes: built.writes,
      digest: inspected.digest.slice(0, 12),
      selftest: 'ok',
    });
  }
  console.log(JSON.stringify({ status: 'ok', domains: results }, null, 2));
}

if (require.main === module) {
  main().catch(e => { console.error(e.message); process.exitCode = 1; });
}

module.exports = { discoverLegacyByDomain, DOMAIN_TITLES };
