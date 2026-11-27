'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');

test('member domain plugin selftest verifies all 40 operations and ops discovery', () => {
  const result = spawnSync(process.execPath, [path.join(root, 'plugins/member/module/selftest.mjs')], {encoding: 'utf8', windowsHide: true, timeout: 60000});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const body = JSON.parse(result.stdout);
  assert.equal(body.selftest, 'ok');
  assert.equal(body.module, 'member');
  assert.equal(body.operations, 40);
  const cli = require(path.join(root, 'plugins/member/cli.cjs'));
  const reads = cli.main(['ops', '--effect', 'read']);
  assert.equal(reads.matched, 16);
  const writes = cli.main(['ops', '--effect', 'write']);
  assert.equal(writes.matched, 24);
});
