'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), { spawn, spawnSync } = require('node:child_process');
const { verifyBaseline, stats } = require('./framework-acceptance.cjs');
const root = path.resolve(__dirname, '..'), sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const relative = file => path.relative(root, file).replaceAll('\\', '/');
async function main(args) {
  const options = {};
  while (args.length) {
    const key = args.shift(), value = args.shift();
    if (!['--baseline', '--out'].includes(key) || !value || value.startsWith('--') || options[key]) throw Error('Usage: check-framework-cross-stage.cjs --baseline <verified-summary.json> --out <new-directory>');
    options[key] = value;
  }
  if (!options['--baseline'] || !options['--out']) throw Error('Baseline and output are required');
  const version = JSON.parse(fs.readFileSync(path.join(root, 'framework/package.json'))).version;
  const baseline = verifyBaseline(root, options['--baseline'], version), output = path.resolve(options['--out']);
  const rel = path.relative(root, output);
  if (!rel || path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep) || fs.existsSync(output)) throw Error('Use a fresh evidence directory within this repository');
  fs.mkdirSync(output, { recursive: true });
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-framework-gate-')), installed = path.join(cwd, 'framework'); fs.mkdirSync(installed);
  // Copy only exact verified published files, excluding prior installation state and prior task data.
  for (const [name, expected] of Object.entries(baseline.bundle.files)) {
    const full = path.join(installed, name); fs.mkdirSync(path.dirname(full), { recursive: true });
    const bytes = fs.readFileSync(path.join(baseline.bundleDirectory, name)); if (sha(bytes) !== expected) throw Error('Bundle changed during copy');
    fs.writeFileSync(full, bytes, { flag: 'wx' });
  }
  const npm = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const install = spawnSync(process.execPath, [npm, 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: installed, windowsHide: true, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', PYTHONPATH: '' } });
  fs.writeFileSync(path.join(output, 'install.log'), (install.stdout || '') + '\n' + (install.stderr || ''));
  if (install.status !== 0 || install.error) throw Error('Closed package offline installation failed: ' + (install.stderr || install.error?.message));
  const scriptFiles = Object.fromEntries(['scripts/framework-acceptance.cjs', 'scripts/check-framework-cross-stage.cjs', 'tests/framework-cross-stage.test.mjs'].map(name => [name, sha(fs.readFileSync(path.join(root, name)))]));
  async function run(name, framework) {
    const log = path.join(output, name + '.log'), fd = fs.openSync(log, 'wx'), started = new Date().toISOString();
    const child = spawn(process.execPath, ['--test', '--test-concurrency=1', path.join(root, 'tests/framework-cross-stage.test.mjs')], {
      cwd, windowsHide: true, stdio: ['ignore', fd, fd], env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', PYTHONPATH: '', XHY_ACCEPTANCE_FRAMEWORK: framework } });
    let error = null; child.on('error', e => { error = e.code || e.message; });
    const exitCode = await new Promise(resolve => child.once('close', resolve)); fs.closeSync(fd);
    const bytes = fs.readFileSync(log), record = { name, started, finished: new Date().toISOString(), exitCode, error, log: relative(log), sha256: sha(bytes) };
    if (exitCode === 0 && !error) Object.assign(record, stats(bytes.toString('utf8')).counts);
    fs.writeFileSync(path.join(output, name + '.json'), JSON.stringify(record, null, 2) + '\n'); return record;
  }
  const runs = await Promise.all([run('source', path.join(root, 'framework')), run('package', installed)]);
  for (const [name, expected] of Object.entries(baseline.bundle.files)) {
    if (sha(fs.readFileSync(path.join(root, 'framework', name))) !== expected || sha(fs.readFileSync(path.join(installed, name))) !== expected) throw Error('Runtime files changed during cross-stage tests: ' + name);
  }
  const report = { schemaVersion: 1, frameworkVersion: version, frameworkContentHash: baseline.bundle.contentHash, baseline: relative(baseline.evidenceFile.full),
    baselineSha256: sha(baseline.evidenceFile.bytes), source: 'verified-source-files', package: 'fresh-foreign-copy-of-verified-published-closure', validationRoot: cwd,
    scriptFiles, runs, productionRequests: 0 };
  fs.writeFileSync(path.join(output, 'runtime-evidence.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ report: relative(path.join(output, 'runtime-evidence.json')), runs }));
  if (runs.some(run => run.exitCode !== 0 || run.error)) process.exitCode = 1;
}
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
