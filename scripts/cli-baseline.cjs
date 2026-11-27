#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const ROOT = path.resolve(__dirname, '..');
const cases = [];
function add(file, args) { cases.push({file, args}); }
for (const file of ['shy-api.cjs','person-cli.cjs','album-cli.cjs','mms-cli.cjs','website-cli.cjs',
  'api-discovery.cjs','xhy.cjs','member-fields-cli.cjs','declare/scripts/declare.cjs',
  'cert-image-update/scripts/cert-images.cjs','offer-import/scripts/offer.cjs']) add(file, ['help']);
for (const [file, commands] of Object.entries({
  'person-cli.cjs':['list','detail','photos','verify'],
  'album-cli.cjs':['list','detail','create','add-images','publish'],
  'field-api.cjs':['read','create','delete','delete-created'],
  'website-cli.cjs':['list','get-baidu-code','https','baidu','push','set-baidu-code','set-baidu-stat','domain','ssl','verify-ssl']
})) for (const command of commands) add(file, [command]);
for (const file of ['create-member.cjs','add-user-automation-field.cjs','summarize-form.cjs','extract-form-fields.cjs','build-form-mapping.cjs']) add(file, []);
add('export-news-articles.cjs',['--invalid-baseline']);
add('shy-api.cjs',['request','--path','/form/delete']); // Invalid method: no credential read or GET deletion.
add('person-cli.cjs',['--help']); // Historical --help rejection is intentionally preserved.
add('mms-cli.cjs',['invalid-baseline']);
add('xhy.cjs',['operation','read','album.create']);
add('xhy.cjs',['run','verify','--submit']);
add('sign.cjs',['--self-test']);
add('show-manifest.cjs',['test-fixtures/cli-manifest.json']);
add('probe-candidates.cjs',['test-fixtures/cli-manifest.json']);
function capture() {
  const env = {...process.env, NODE_OPTIONS: ''};
  return {schemaVersion:1, cases:cases.map(c => {
    const r = spawnSync(process.execPath, ['--require', path.join(ROOT,'tests/helpers/offline-cli-guard.cjs'), path.join(ROOT,c.file), ...c.args],
      {cwd:ROOT, env, encoding:'utf8', timeout:15000, windowsHide:true, maxBuffer:1024*1024});
    if (r.error || r.signal || /OFFLINE_BASELINE_SIDE_EFFECT|MODULE_NOT_FOUND/.test(r.stderr)) throw Error('不安全或不完整的基线：' + c.file + ' ' + c.args.join(' '));
    return {...c, exitCode:r.status, stdout:r.stdout.replace(/\r\n/g,'\n'), stderr:r.stderr.replace(/\r\n/g,'\n')};
  })};
}
function check() {
  const expected = JSON.parse(fs.readFileSync(path.join(ROOT,'test-fixtures/cli-baseline.json')));
  assert.deepEqual(capture(),expected,'旧 CLI 输入/输出/退出码改变；核对兼容意图，不自动更新基线');
  return {status:'passed', cases:cases.length};
}
if (require.main === module) {
  try {
    if (process.argv[2] === 'capture' && process.argv.length === 4) fs.writeFileSync(process.argv[3],JSON.stringify(capture(),null,2)+'\n',{flag:'wx'});
    else if (process.argv[2] === 'check' && process.argv.length === 3) console.log(JSON.stringify(check()));
    else throw Error('用法：node scripts/cli-baseline.cjs check | capture 新基线.json');
  } catch(e) { console.error(e.message); process.exitCode=1; }
}
module.exports = {check, capture};
