'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');

test('article domain plugin selftest verifies all 21 operations and ops discovery', () => {
  const result = spawnSync(process.execPath, [path.join(root, 'plugins/article/module/selftest.mjs')], {encoding: 'utf8', windowsHide: true, timeout: 60000});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const body = JSON.parse(result.stdout);
  assert.equal(body.selftest, 'ok');
  assert.equal(body.module, 'article');
  assert.equal(body.operations, 21);
  const cli = require(path.join(root, 'plugins/article/cli.cjs'));
  assert.equal(cli.main(['ops', '--effect', 'read']).matched, 4);
  assert.equal(cli.main(['ops', '--effect', 'write']).matched, 17);
});
