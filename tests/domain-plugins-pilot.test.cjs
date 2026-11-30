'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const FW_CLI = path.join(ROOT, 'framework/dist/apps/cli/main.js');

function callFw(...args) {
  return JSON.parse(execFileSync(process.execPath, [FW_CLI, ...args], { encoding: 'utf8', windowsHide: true }));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

test('Node domains are native isolated and enforce read-only policy and progressive discovery', { timeout: 120000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-domain-pilot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = path.join(dir, 'store');
  callFw('store', 'init', '--store', store);

  // Verify the reviewed module versions and isolated executors.
  const domains = ['activity', 'album', 'article', 'cert', 'invoice', 'journal', 'member', 'person', 'questionnaire', 'site', 'verified-read'];
  let totalOps = 0;
  for (const domain of domains) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', domain, 'module', 'module.json'), 'utf8'));
    assert.equal(manifest.version, { invoice: '2.1.7', activity: '2.0.2', 'verified-read': '1.0.0' }[domain] ?? '2.0.1', domain + ' version');
    for (const op of manifest.operations) {
      assert.equal(op.executor, 'isolated', `${domain}.${op.id} must be native isolated`);
    }
    totalOps += manifest.operations.length;
  }
  assert.equal(totalOps, 204, '11 Node domains provide 204 native isolated operations');

  // Install member@2.0.1 and verify progressive ops discovery + readonly policy hard-block
  const installed = callFw('module', 'install', '--store', store, '--directory', path.join(ROOT, 'plugins', 'member', 'module'));
  assert.equal(installed.id, 'member');
  assert.equal(installed.version, '2.0.1');

  const { frameworkDigest } = await import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/runtime/framework.js')).href);
  const fwDigest = frameworkDigest();
  const profileFile = path.join(dir, 'profile.json');
  writeJson(profileFile, {
    schemaVersion: 1,
    id: 'pilot-readonly',
    platformProviders: [
      { id: 'xhy-admin-ro', kind: 'xhy-admin', origin: 'https://www.shanghuiyi.com', sessionDir: dir, protectScript: path.join(ROOT, 'protect.ps1'), frameworkDigest: fwDigest },
      { id: 'xhy-super-ro', kind: 'xhy-super', origin: 'https://www.shanghuiyi.com', credentialFile: path.join(dir, 'super.dpapi'), protectScript: path.join(ROOT, 'protect.ps1'), chamberSessionDir: dir, frameworkDigest: fwDigest },
    ],
    modules: [
      { id: 'member', version: '2.0.1', allowEffects: ['externalRead'], config: { schemaVersion: 1 } },
    ],
    bindings: {},
  });

  // 1. Both association write (depart) and super write (pool.create) are hard-blocked by allowEffects: ['externalRead']
  const depInput = path.join(dir, 'member-depart.json');
  writeJson(depInput, { target: { shId: '225', branchId: '0' }, identity: { adminId: '13163442108006400' }, args: { memberId: '999', departTime: '2026-11-27', note: 'x', verifyKeyword: 'y' } });
  let blockedAssoc;
  try {
    execFileSync(process.execPath, [FW_CLI, 'task', 'submit', '--store', store, '--profile', profileFile, '--module', 'member', '--operation', 'depart', '--input', depInput, '--run-dir', path.join(dir, 'blocked-dep')], { encoding: 'utf8', windowsHide: true });
  } catch (e) { blockedAssoc = e; }
  assert.ok(blockedAssoc, 'member.depart must be rejected under allowEffects:[externalRead]');
  assert.equal(JSON.parse(blockedAssoc.stderr).code, 'identityDenied');

  const poolInput = path.join(dir, 'member-pool-create.json');
  writeJson(poolInput, { target: { shId: '225' }, args: { formId: '10001', pool: 'userPool', fieldName: 'blocked' } });
  let blockedSuper;
  try {
    execFileSync(process.execPath, [FW_CLI, 'task', 'submit', '--store', store, '--profile', profileFile, '--module', 'member', '--operation', 'pool.create', '--input', poolInput, '--run-dir', path.join(dir, 'blocked-pool')], { encoding: 'utf8', windowsHide: true });
  } catch (e) { blockedSuper = e; }
  assert.ok(blockedSuper, 'member.pool.create must be rejected under allowEffects:[externalRead]');
  assert.equal(JSON.parse(blockedSuper.stderr).code, 'identityDenied');

  // 2. Framework CLI progressive discovery works against installed store
  const ops = callFw('module', 'ops', '--store', store, '--id', 'member', '--effect', 'write');
  assert.equal(ops.module, 'member');
  assert.equal(ops.totalOperations, 40);
  assert.equal(ops.matched, 24);
});
