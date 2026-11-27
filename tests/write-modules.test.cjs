'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');

for (const [domain, writeOp] of [['album', 'publish'], ['article', 'delete'], ['site', 'build'], ['journal', 'delete']]) {
  test(`domain plugin ${domain} selftest passes and blocks write submit without --submit`, () => {
    const result = spawnSync(process.execPath, [path.join(root, 'plugins', domain, 'module/selftest.mjs')], {encoding: 'utf8', windowsHide: true, timeout: 60000});
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(JSON.parse(result.stdout).selftest, 'ok');
    const cli = require(path.join(root, 'plugins', domain, 'cli.cjs'));
    assert.throws(() => cli.main(['submit', '--framework', path.join(root, 'framework'), '--store', 's', '--profile', 'p', '--operation', writeOp, '--input', 'i', '--run-dir', 'r']), /须明确指定 --submit/);
  });
}
