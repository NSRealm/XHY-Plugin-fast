'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');

test('journal domain plugin selftest verifies all 5 read/write operations', () => {
  const result = spawnSync(process.execPath, [path.join(root, 'plugins/journal/module/selftest.mjs')], {encoding: 'utf8', windowsHide: true, timeout: 60000});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const body = JSON.parse(result.stdout);
  assert.equal(body.selftest, 'ok');
  assert.equal(body.module, 'journal');
  assert.equal(body.operations, 5);
});
