'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');

for (const [domain, expectedOps] of [['person', 6], ['invoice', 5], ['album', 5], ['site', 29]]) {
  test(`domain plugin ${domain} selftest covers all exported operations`, () => {
    const result = spawnSync(process.execPath, [path.join(root, 'plugins', domain, 'module/selftest.mjs')], {encoding: 'utf8', windowsHide: true, timeout: 60000});
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const body = JSON.parse(result.stdout);
    assert.equal(body.selftest, 'ok');
    assert.equal(body.module, domain);
    assert.equal(body.operations, expectedOps);
  });
}
