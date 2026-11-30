'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const FREEZE_FILE = path.join(ROOT, 'contracts', 'legacy-cli-freeze.json');

test('legacy root CLIs are frozen as a compatibility layer (no new root business CLIs or unannounced removals)', () => {
  const freeze = JSON.parse(fs.readFileSync(FREEZE_FILE, 'utf8'));
  assert.equal(freeze.schemaVersion, 1);
  assert.equal(freeze.policy, 'frozen-compatibility-layer');

  const active = new Set(freeze.activeInfrastructure);
  const frozenClis = new Set(freeze.frozenLegacyClis);
  const frozenHelpers = new Set(freeze.frozenLegacyHelpers);

  // Disjoint sets
  for (const name of frozenClis) {
    assert.equal(active.has(name), false, `duplicate in active & frozenLegacyClis: ${name}`);
    assert.equal(frozenHelpers.has(name), false, `duplicate in frozenLegacyClis & frozenLegacyHelpers: ${name}`);
  }
  for (const name of frozenHelpers) {
    assert.equal(active.has(name), false, `duplicate in active & frozenLegacyHelpers: ${name}`);
  }

  const allAllowed = new Set([...active, ...frozenClis, ...frozenHelpers]);
  const actualRootCjs = fs.readdirSync(ROOT)
    .filter(f => f.endsWith('.cjs') && !f.endsWith('.test.cjs'))
    .sort();

  const unexpected = actualRootCjs.filter(f => !allAllowed.has(f));
  assert.deepEqual(
    unexpected,
    [],
    `禁止在仓库根目录新增旧式业务 CLI/脚本（请改在 plugins/<domain>/ 实现）：${unexpected.join(', ')}`
  );

  const missing = [...allAllowed].filter(f => !fs.existsSync(path.join(ROOT, f))).sort();
  assert.deepEqual(
    missing,
    [],
    `已冻结的兼容层脚本被意外移除（如需退役须显式更新 contracts/legacy-cli-freeze.json）：${missing.join(', ')}`
  );

  // Verify all 10 native Node business domains retain the reviewed version and executor.
  const domains = ['activity', 'album', 'article', 'cert', 'invoice', 'journal', 'member', 'person', 'questionnaire', 'site'];
  for (const dom of domains) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', dom, 'module', 'module.json'), 'utf8'));
    const expectedVersion = dom === 'invoice' ? '2.1.7' : dom === 'activity' ? '2.0.2' : '2.0.1';
    assert.equal(manifest.version, expectedVersion, `domain ${dom} version`);
    for (const op of manifest.operations) {
      assert.equal(op.executor, 'isolated', `domain ${dom}.${op.id} must be native isolated`);
    }
  }
});
