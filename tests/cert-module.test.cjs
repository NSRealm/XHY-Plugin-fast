'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');

test('cert domain plugin selftest verifies all 24 operations and ops discovery', () => {
  const result = spawnSync(process.execPath, [path.join(root, 'plugins/cert/module/selftest.mjs')], {encoding: 'utf8', windowsHide: true, timeout: 60000});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const body = JSON.parse(result.stdout);
  assert.equal(body.selftest, 'ok');
  assert.equal(body.module, 'cert');
  assert.equal(body.operations, 24);
  const cli = require(path.join(root, 'plugins/cert/cli.cjs'));
  assert.equal(cli.main(['ops', '--effect', 'read']).matched, 6);
  assert.equal(cli.main(['ops', '--effect', 'write']).matched, 18);
});
