'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { verifyBaseline } = require('./framework-acceptance.cjs');
const root = path.resolve(__dirname, '..'), sha = b => crypto.createHash('sha256').update(b).digest('hex');
const relative = p => path.relative(root, p).replaceAll('\\', '/');
const helper = path.join(__dirname, 'framework-volume-lab.ps1');
const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const json = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n', { flag: 'wx' });
function volume(action, lab) {
  const result = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Action', action,
    ...(lab ? ['-LabRoot', lab] : [])], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  if (result.status !== 0 || result.error) throw Error('Volume helper failed: ' + (result.stderr || result.error?.message));
  return JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim());
}
function parse(args) {
  const options = {};
  while (args.length) {
    const key = args.shift(), value = args.shift();
    if (!['--baseline', '--out'].includes(key) || !value || value.startsWith('--') || options[key]) throw Error('Usage: check-framework-volume.cjs --baseline <verified evidence> --out <new outputs directory>');
    options[key] = value;
  }
  if (!options['--baseline'] || !options['--out']) throw Error('Both baseline and output are required');
  const output = path.resolve(options['--out']), parent = path.join(root, 'outputs'), rel = path.relative(parent, output);
  if (!rel || path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep) || fs.existsSync(output)) throw Error('Use a fresh directory under outputs');
  for (let p = path.dirname(output); p !== path.dirname(parent); p = path.dirname(p)) {
    if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink()) throw Error('Output ancestors cannot be links');
  }
  return { baseline: options['--baseline'], output };
}
async function main(args) {
  const options = parse(args), version = JSON.parse(fs.readFileSync(path.join(root, 'framework/package.json'))).version;
  const baseline = verifyBaseline(root, options.baseline, version);
  fs.mkdirSync(options.output, { recursive: true });
  const preflight = volume('preflight'); json(path.join(options.output, 'preflight.json'), preflight);
  if (!preflight.ready) throw Error('Volume lab requires administrative Storage access; no image was created');
  const foreign = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-volume-package-')), installed = path.join(foreign, 'framework');
  fs.mkdirSync(installed);
  for (const [name, expected] of Object.entries(baseline.bundle.files)) {
    const file = path.join(installed, name), bytes = fs.readFileSync(path.join(baseline.bundleDirectory, name));
    if (sha(bytes) !== expected) throw Error('Baseline changed before package copy');
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes, { flag: 'wx' });
  }
  const npm = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const install = spawnSync(process.execPath, [npm, 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd: installed, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', PYTHONPATH: '' } });
  fs.writeFileSync(path.join(options.output, 'install.log'), (install.stdout || '') + '\n' + (install.stderr || ''), { flag: 'wx' });
  if (install.status !== 0 || install.error) throw Error('Offline package installation failed');
  const lab = path.join(root, 'outputs', 'framework-volume-' + crypto.randomUUID().replaceAll('-', ''));
  const report = { schemaVersion: 1, status: 'running', frameworkVersion: version, baseline: relative(baseline.evidenceFile.full), baselineSha256: sha(baseline.evidenceFile.bytes),
    frameworkContentHash: baseline.bundle.contentHash, lab, foreignPackage: installed, scope: 'disposable-VHDX-whole-volume-faults-only', hostPowerLossTested: false,
    scriptFiles: Object.fromEntries(['scripts/check-framework-volume.cjs','scripts/framework-volume-lab.ps1','tests/framework-volume-scenarios.mjs'].map(p => [p, sha(fs.readFileSync(path.join(root,p)))])),
    runs: [], productionRequests: 0, cleanup: {} };
  json(path.join(options.output, 'started.json'), report);
  let failure;
  try {
    report.created = volume('create', lab);
    for (const [name, framework] of [['source', path.join(root, 'framework')], ['package', installed]]) {
      const control = path.join(options.output, name + '-control'), log = path.join(options.output, name + '.log'), fd = fs.openSync(log, 'wx');
      const record = { name, control: relative(control), started: new Date().toISOString(), log: relative(log) }; report.runs.push(record);
      const child = spawn(process.execPath, [path.join(root, 'tests/framework-volume-scenarios.mjs'), framework, lab, control],
        { cwd: foreign, stdio: ['ignore', fd, fd], windowsHide: true, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', PYTHONPATH: '' } });
      const timer = setTimeout(() => { record.timeout = true; child.kill(); }, 360000);
      child.once('error', error => { record.error = error.code || error.message; });
      record.exitCode = await new Promise(resolve => child.once('close', resolve)); clearTimeout(timer); fs.closeSync(fd);
      record.finished = new Date().toISOString(); record.sha256 = sha(fs.readFileSync(log));
      if (fs.existsSync(path.join(control, 'result.json'))) {
        const bytes = fs.readFileSync(path.join(control, 'result.json')); record.resultSha256 = sha(bytes); record.result = JSON.parse(bytes);
        record.evidenceFiles = Object.fromEntries(['readonly.json','offline.json','cleanup.json'].filter(f => fs.existsSync(path.join(control, f))).map(f => [relative(path.join(control,f)),sha(fs.readFileSync(path.join(control,f)))]));
      }
      if (record.exitCode !== 0 || record.error || record.timeout || record.result?.status !== 'verified') throw Error(name + ' volume scenarios failed; inspect ' + record.log);
    }
    for (const [name, expected] of Object.entries(baseline.bundle.files)) {
      if (sha(fs.readFileSync(path.join(root,'framework',name))) !== expected || sha(fs.readFileSync(path.join(installed,name))) !== expected) throw Error('Runtime changed during volume lab');
    }
  } catch (error) { failure = error; }
  finally {
    if (fs.existsSync(path.join(lab, 'disk.json'))) {
      try { report.cleanup.restored = volume('restore', lab); } catch (e) { report.cleanup.restoreError = e.message; }
      try { report.cleanup.detached = volume('detach', lab); } catch (e) { report.cleanup.detachError = e.message; }
      if (report.cleanup.restoreError || report.cleanup.detachError) failure ||= Error('Lab cleanup incomplete; use the retained ownership record');
    }
  }
  report.status = failure ? 'failed' : 'verified'; report.error = failure?.message || null;
  json(path.join(options.output, 'volume-evidence.json'), report);
  if (failure) throw failure;
  console.log(JSON.stringify({ status: report.status, report: relative(path.join(options.output, 'volume-evidence.json')), scenarios: report.runs.map(r => ({ name: r.name, scenarios: r.result.reports })) }));
}
module.exports = { parse };
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
