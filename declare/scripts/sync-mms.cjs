'use strict';
// Repository maintenance only. Distributed declare uses the bundled copies.
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '../..');
const modules = ['frame-reader.cjs', 'credential-protect.cjs', 'session-check.cjs', 'human-input.cjs', 'protect.ps1', 'chamber-session-path.cjs', 'upload-diagnostics.cjs', 'mms-cli.cjs', 'mms-login.cjs', 'mms-session.cjs', 'mms-api.cjs', 'mms-answers.cjs', 'mms-upload.cjs', 'mms-node.cjs', 'mobile-store.cjs', 'super-session.cjs', 'sms-code.cjs', 'captcha-slider.cjs', 'sign.cjs'];
const tests = ['mms-login', 'mms-answers', 'mms-upload', 'mms-node'];
function sync(check = false) {
  const expected = modules.map(name => [path.join(__dirname, 'mms', name), fs.readFileSync(path.join(root, name))]);
  expected.push([path.join(__dirname,'mms','admin-session-store.cjs'),fs.readFileSync(path.join(root,'session-store.cjs'))]);
  for (const name of tests) expected.push([path.join(__dirname, '../tests', name + '.test.cjs'), Buffer.from(fs.readFileSync(path.join(root, name + '.test.cjs'), 'utf8').replace(/require\('\.\/(mms-[a-z-]+\.cjs)'\)/g, "require('../scripts/mms/$1')"))]);
  for (const [file, bytes] of expected) {
    if (check) {if (!fs.existsSync(file) || !fs.readFileSync(file).equals(bytes)) throw Error('MMS bundle differs from maintained source: ' + path.basename(file));}
    else fs.writeFileSync(file, bytes);
  }
}
if (require.main === module) {sync(process.argv[2] === '--check'); console.log('MMS bundle synchronized/checked; no credentials or business output copied.');}
module.exports = {sync};
