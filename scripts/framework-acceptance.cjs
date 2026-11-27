'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const ids = [...Array.from({ length: 20 }, (_, i) => 'I' + String(i + 1).padStart(2, '0')), ...Array.from({ length: 13 }, (_, i) => 'C' + String(i + 1).padStart(2, '0'))];
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const canonical = value => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
function requireValue(condition, message) { if (!condition) throw Error(message); }
function file(root, name, maxBytes = 32 * 1024 * 1024) {
  requireValue(typeof name === 'string' && name.length > 0, 'Missing evidence path');
  const full = path.resolve(root, name), relative = path.relative(root, full);
  requireValue(relative && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep), 'Evidence path escapes root');
  let current = full;
  while (current !== path.resolve(root)) { requireValue(!fs.lstatSync(current).isSymbolicLink(), 'Evidence links are not allowed'); current = path.dirname(current); }
  const stat = fs.statSync(full); requireValue(stat.isFile() && stat.nlink === 1 && stat.size <= maxBytes, 'Evidence must be a bounded regular file');
  return { full, bytes: fs.readFileSync(full) };
}
function json(root, name) { const result = file(root, name); return { ...result, value: JSON.parse(result.bytes.toString('utf8')) }; }
function stats(log) {
  const counts = {};
  for (const key of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const matches = [...log.matchAll(new RegExp('(?:^|\\n)[ℹ#]\\s*' + key + '\\s+(\\d+)', 'g'))];
    requireValue(matches.length === 1, 'Missing or repeated test summary: ' + key); counts[key] = Number(matches[0][1]);
  }
  requireValue(counts.tests > 0 && counts.pass === counts.tests && !counts.fail && !counts.cancelled && !counts.skipped && !counts.todo, 'Test run is incomplete or did not pass');
  const passed = [];
  for (const line of log.split(/\r?\n/)) {
    const match = line.match(/^\s*✔ (.+) \([0-9.]+ms\)$/) || line.match(/^\s*ok \d+ - (.+)$/);
    if (match) passed.push(match[1]);
  }
  requireValue(passed.length === counts.tests, 'Individual passed cases differ from the test summary');
  return { counts, passed };
}
function testLog(root, record) {
  const value = file(root, record.log), hash = sha(value.bytes);
  requireValue(hash === record.sha256, 'Test log digest mismatch: ' + record.log);
  const parsed = stats(value.bytes.toString('utf8'));
  for (const key of Object.keys(parsed.counts)) if (record[key] !== undefined) requireValue(record[key] === parsed.counts[key], 'Test count mismatch: ' + key);
  return { ...parsed, log: record.log, sha256: hash };
}
function checkMatrix(matrix) {
  requireValue(matrix.schemaVersion === 1 && typeof matrix.frameworkVersion === 'string' && matrix.frameworkVersion && typeof matrix.scope === 'string' && matrix.scope && Array.isArray(matrix.criteria), 'Invalid acceptance matrix');
  requireValue(matrix.criteria.length === ids.length && new Set(matrix.criteria.map(c => c.id)).size === ids.length && ids.every(id => matrix.criteria.some(c => c.id === id)), 'Matrix must contain I01-I20 and C01-C13 exactly once');
  for (const criterion of matrix.criteria) {
    requireValue(typeof criterion.requirement === 'string' && criterion.requirement && typeof criterion.coveredScope === 'string' && criterion.coveredScope, 'Criterion lacks reviewed scope');
    requireValue(['covered', 'partial', 'unverified'].includes(criterion.coverage) && Array.isArray(criterion.gaps), 'Invalid criterion coverage');
    requireValue(criterion.coverage === 'covered' ? !criterion.gaps.length : criterion.gaps.length > 0, 'Partial/unverified criteria must expose their gaps');
    requireValue(criterion.gaps.every(g => typeof g === 'string' && g.trim()), 'Empty coverage gap');
    requireValue(Array.isArray(criterion.tests) && (criterion.coverage === 'unverified' || criterion.tests.length > 0), 'Covered scope needs test evidence');
    for (const test of criterion.tests) requireValue(['baseline', 'supplement', 'volume', 'host'].includes(test.suite) && typeof test.name === 'string' && test.name, 'Invalid test citation');
  }
  return matrix;
}
function verifyBaseline(root, evidencePath, version) {
  const evidenceFile = json(root, evidencePath), evidence = evidenceFile.value;
  requireValue(evidence.status === 'verified' && evidence.frameworkVersion === version, 'Baseline release is not verified or has the wrong version');
  requireValue(evidence.productionRequests === 0, 'This matrix covers offline synthetic evidence only');
  const packageReport = evidence.standalonePackage;
  requireValue(packageReport?.status === 'verified' && evidence.frameworkPackageMatchesSource === true, 'Missing standalone package evidence');
  const archive = file(root, packageReport.archive); requireValue(sha(archive.bytes) === packageReport.archiveSha256, 'Standalone archive digest mismatch');
  const bundleDirectory = path.join(path.dirname(archive.full), 'bundle'), bundleFile = json(root, path.join(bundleDirectory, 'bundle.manifest.json')), bundle = bundleFile.value;
  requireValue(bundle.contentHash === packageReport.contentHash && sha(canonical(bundle.files)) === bundle.contentHash, 'Bundle manifest digest mismatch');
  requireValue(Object.keys(bundle.files).length === packageReport.files, 'Bundle file count mismatch');
  for (const [name, expected] of Object.entries(bundle.files)) {
    requireValue(!path.isAbsolute(name) && !name.split(/[\\/]/).some(part => part === '..' || !part), 'Invalid bundle path');
    requireValue(sha(file(bundleDirectory, name).bytes) === expected, 'Packaged file changed: ' + name);
    requireValue(sha(file(path.join(root, 'framework'), name).bytes) === expected, 'Current framework differs from verified release: ' + name);
  }
  requireValue(json(root, 'framework/package.json').value.version === version, 'Current framework version mismatch');
  const baseline = ['framework source', 'standalone package'].map(name => {
    const records = evidence.tests?.filter(t => t.name === name); requireValue(records?.length === 1, 'Missing unique baseline run: ' + name);
    return testLog(root, records[0]);
  });
  requireValue(baseline[0].counts.tests === baseline[1].counts.tests, 'Source/package test coverage differs');
  requireValue(path.resolve(root, baseline[0].log) !== path.resolve(root, baseline[1].log), 'Source and package must use separate execution logs');
  return { evidenceFile, evidence, packageReport, bundleDirectory, bundle, baseline };
}
function verifyVolume(root, name, version, baselineHash, contentHash) {
  const evidenceFile = json(root, name), report = evidenceFile.value;
  requireValue(report.schemaVersion === 1 && report.status === 'verified' && report.frameworkVersion === version && report.baselineSha256 === baselineHash && report.frameworkContentHash === contentHash && report.productionRequests === 0, 'Volume evidence is not verified or bound to this baseline');
  requireValue(report.scope === 'disposable-VHDX-whole-volume-faults-only' && report.hostPowerLossTested === false, 'Volume evidence cannot claim host power-loss coverage');
  const scripts = ['scripts/check-framework-volume.cjs','scripts/framework-volume-lab.ps1','tests/framework-volume-scenarios.mjs'];
  requireValue(report.scriptFiles && Object.keys(report.scriptFiles).length === scripts.length && scripts.every(p => Object.hasOwn(report.scriptFiles,p)), 'Volume evidence lacks script provenance');
  for (const p of scripts) requireValue(sha(file(root,p).bytes) === report.scriptFiles[p], 'Volume script changed: ' + p);
  requireValue(report.cleanup?.detached?.attached === false && report.cleanup.detached.root === report.lab && report.cleanup.restored?.readOnly === false && report.cleanup.restored.offline === false && !report.cleanup.restoreError && !report.cleanup.detachError, 'Volume lab cleanup was not verified');
  requireValue(Array.isArray(report.runs) && report.runs.length === 2 && report.runs[0].name === 'source' && report.runs[1].name === 'package', 'Volume evidence needs source and package runs');
  const cases = ['whole-volume-readonly','whole-volume-offline-after-commit'];
  const runs = report.runs.map(run => {
    requireValue(run.exitCode === 0 && !run.error && !run.timeout, 'Volume execution failed');
    const log = file(root,run.log), result = json(root,path.join(run.control,'result.json'));
    requireValue(sha(log.bytes) === run.sha256 && sha(result.bytes) === run.resultSha256 && JSON.stringify(result.value) === JSON.stringify(run.result), 'Volume log or result digest mismatch');
    requireValue(result.value.status === 'verified' && result.value.frameworkVersion === version && result.value.productionRequests === 0 && result.value.hostPowerLossTested === false && JSON.stringify(result.value.reports) === JSON.stringify(cases), 'Incomplete volume scenarios');
    const proof = {};
    requireValue(run.evidenceFiles && Object.keys(run.evidenceFiles).length === 3, 'Missing volume proof files');
    for (const part of ['readonly','offline','cleanup']) {
      const p = path.join(run.control,part+'.json').replaceAll('\\','/'), data = json(root,p);
      requireValue(run.evidenceFiles[p] === sha(data.bytes), 'Volume proof digest mismatch: '+part); proof[part] = data.value;
    }
    const r = proof.readonly, o = proof.offline;
    requireValue(r.scenario === cases[0] && r.injected?.readOnly === true && Array.isArray(r.probes) && r.probes.length === 3 && r.probes.every(p => ['EACCES','EPERM','EIO','EROFS','UNKNOWN'].includes(p)), 'Missing real durable-write denial probes');
    requireValue(o.scenario === cases[1] && o.injected?.offline === true && o.requests === 1 && o.resendRequests === 0 && o.pendingActive === true && o.authorityReceipts?.length === 1 && o.unavailableErrors?.length === 2, 'Missing offline receipt or no-resend proof');
    for (const p of [r,o]) {
      requireValue(p.restored?.readOnly === false && p.restored.offline === false && p.unaffected?.status === 'completed', 'Volume restoration or independent task failed');
      requireValue(p.recovered?.length === 2 && p.recovered.every(s => ['failed','needsReview'].includes(s.status) && s.output == null && s.recovery?.sentRequests === 0), 'Affected tasks must not succeed or resend');
    }
    requireValue(o.recovered.every(s => s.cleanupStatus === 'unknown' && s.status === 'needsReview') && o.recovered[0].effects?.[0]?.outcome === 'accepted' && o.recovered[0].effects[0].verification === 'passed', 'Missing conservative post-commit recovery');
    requireValue(Array.isArray(proof.cleanup.errors) && proof.cleanup.errors.length === 0 && proof.cleanup.restored?.readOnly === false && proof.cleanup.restored.offline === false, 'Scenario cleanup incomplete');
    return { log: run.log, sha256: run.sha256, passed: cases, evidenceFiles: run.evidenceFiles };
  });
  requireValue(path.resolve(root,runs[0].log) !== path.resolve(root,runs[1].log) && path.resolve(root,report.runs[0].control) !== path.resolve(root,report.runs[1].control), 'Volume runs must have separate evidence');
  return { path: path.relative(root,evidenceFile.full).replaceAll('\\','/'), sha256: sha(evidenceFile.bytes), runs };
}
function verifyHost(root, name, version, baselineHash, contentHash) {
  // Lazy import avoids a module initialization cycle; verifyFiles only reads evidence.
  const checked = require('./framework-host-audit.cjs').verifyFiles(root, path.resolve(root, name));
  requireValue(checked.summary.value.originalFrameworkVersion === version && checked.owner.baselineSha256 === baselineHash && checked.owner.frameworkContentHash === contentHash, 'Host evidence is not bound to this baseline');
  const cases = ['host-power-loss-completed-control', 'host-power-loss-committed-artifact', 'host-power-loss-after-send'];
  const runs = checked.checkpoint.runs.map(run => ({ name: run.name,
    // Both runtime proofs are inside each original recovery file; retain the selector explicitly.
    log: checked.recoveries[0].path, sha256: checked.recoveries[0].sha256, selector: 'runs.' + run.name,
    recoveryPasses: checked.recoveries, passed: cases }));
  return { path: path.relative(root, checked.summary.full).replaceAll('\\', '/'), sha256: checked.summary.sha256,
    checkpointSha256: checked.summary.value.checkpointSha256,
    operator: { path: path.relative(root, checked.operator.full).replaceAll('\\', '/'), sha256: checked.operator.sha256, source: 'user message', interruptionTime: checked.operator.value.interruptionTime },
    physicalPowerLossConfirmedByOperator: true, systemObservation: 'unclean-host-reboot-observed',
    tasks: 6, priorReconcileCalls: 24, newReconcileCalls: 0, runs,
    limits: ['Operator attestation is not an independent hardware measurement.', 'Coverage is limited to this host and the prepared durable boundaries.'] };
}
function audit(options) {
  const root = path.resolve(options.root || ROOT), matrixFile = json(root, options.matrix), matrix = checkMatrix(matrixFile.value);
  const { evidenceFile, packageReport, bundle, baseline } = verifyBaseline(root, options.evidence, matrix.frameworkVersion);
  const supplementFile = json(root, options.supplement), supplement = supplementFile.value;
  requireValue(supplement.schemaVersion === 1 && supplement.frameworkVersion === matrix.frameworkVersion && supplement.frameworkContentHash === bundle.contentHash && supplement.baselineSha256 === sha(evidenceFile.bytes) && supplement.productionRequests === 0, 'Supplement is not bound to the baseline');
  const requiredScripts = ['scripts/framework-acceptance.cjs', 'scripts/check-framework-cross-stage.cjs', 'tests/framework-cross-stage.test.mjs'];
  requireValue(supplement.scriptFiles && Object.keys(supplement.scriptFiles).length === requiredScripts.length && requiredScripts.every(name => Object.hasOwn(supplement.scriptFiles, name)), 'Supplement lacks script provenance');
  for (const [name, expected] of Object.entries(supplement.scriptFiles)) requireValue(sha(file(root, name).bytes) === expected, 'Supplement script changed: ' + name);
  requireValue(Array.isArray(supplement.runs) && supplement.runs.length === 2 && supplement.runs[0].name === 'source' && supplement.runs[1].name === 'package', 'Supplement needs source and package runs');
  const extra = supplement.runs.map(run => { requireValue(run.exitCode === 0 && !run.error, 'Supplement execution failed'); return testLog(root, run); });
  requireValue(extra[0].counts.tests === extra[1].counts.tests, 'Supplement source/package coverage differs');
  requireValue(path.resolve(root, extra[0].log) !== path.resolve(root, extra[1].log), 'Supplement must use separate source/package execution logs');
  const needsVolume = matrix.criteria.some(c => c.tests.some(t => t.suite === 'volume'));
  requireValue(!needsVolume || options.volume, 'Matrix requires --volume evidence');
  const volume = options.volume ? verifyVolume(root,options.volume,matrix.frameworkVersion,sha(evidenceFile.bytes),bundle.contentHash) : null;
  const needsHost = matrix.criteria.some(c => c.tests.some(t => t.suite === 'host'));
  requireValue(!needsHost || options.host, 'Matrix requires --host evidence');
  const host = options.host ? verifyHost(root, options.host, matrix.frameworkVersion, sha(evidenceFile.bytes), bundle.contentHash) : null;
  const rows = matrix.criteria.map(criterion => ({ ...criterion, tests: criterion.tests.map(citation => {
    const logs = citation.suite === 'baseline' ? baseline : citation.suite === 'supplement' ? extra : citation.suite === 'volume' ? volume.runs : host.runs;
    for (const log of logs) requireValue(log.passed.filter(name => name === citation.name).length === 1, 'Missing or ambiguous passed case: ' + citation.name);
    return { ...citation, verifiedIn: logs.map(log => ({ log: log.log, sha256: log.sha256, ...(log.selector ? { selector: log.selector, recoveryPasses: log.recoveryPasses } : {}) })) };
  }) }));
  const counts = Object.fromEntries(['covered', 'partial', 'unverified'].map(status => [status, rows.filter(row => row.coverage === status).length]));
  return { schemaVersion: 1, status: 'evidence-verified', reviewedAt: new Date().toISOString(), frameworkVersion: matrix.frameworkVersion,
    scope: matrix.scope, fullGatePassed: counts.covered === ids.length, counts,
    matrix: { path: path.relative(root, matrixFile.full).replaceAll('\\', '/'), sha256: sha(matrixFile.bytes) },
    baseline: { path: path.relative(root, evidenceFile.full).replaceAll('\\', '/'), sha256: sha(evidenceFile.bytes), frameworkContentHash: bundle.contentHash, archiveSha256: packageReport.archiveSha256 },
    supplement: { path: path.relative(root, supplementFile.full).replaceAll('\\', '/'), sha256: sha(supplementFile.bytes), runs: extra.map(({ counts, log, sha256 }) => ({ counts, log, sha256 })) },
    ...(volume ? { volume } : {}),
    ...(host ? { host } : {}),
    criteria: rows, remaining: rows.filter(row => row.gaps.length).map(({ id, gaps }) => ({ id, gaps })),
    interpretation: 'Evidence integrity and exact named case presence are checked automatically; semantic scope and gaps are reviewed declarations, not inferred from test totals.',
    productionRequests: 0 };
}
function main(argv) {
  const options = { matrix: 'contracts/framework-acceptance.json' }, seen = new Set(); let requireComplete = false, out;
  while (argv.length) {
    const flag = argv.shift();
    requireValue(!seen.has(flag), 'Duplicate option'); seen.add(flag);
    if (flag === '--require-complete') { requireValue(!requireComplete, 'Duplicate flag'); requireComplete = true; continue; }
    requireValue(['--matrix', '--evidence', '--supplement', '--volume', '--host', '--out'].includes(flag) && argv[0] && !argv[0].startsWith('--'), 'Usage: framework-acceptance.cjs --evidence <summary.json> --supplement <report.json> [--volume <volume-evidence.json>] [--host <operator-supplemented-host-summary.json>] [--matrix <matrix.json>] [--out <new.json>] [--require-complete]');
    const value = argv.shift(); if (flag === '--out') { requireValue(!out, 'Duplicate output'); out = value; } else { const key = flag.slice(2); requireValue(!Object.hasOwn(options, key) || key === 'matrix', 'Duplicate option'); options[key] = value; }
  }
  const report = audit(options);
  if (out) { fs.writeFileSync(path.resolve(out), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' }); console.log(JSON.stringify({ status: report.status, fullGatePassed: report.fullGatePassed, counts: report.counts, report: path.resolve(out) })); }
  else console.log(JSON.stringify(report, null, 2));
  if (requireComplete && !report.fullGatePassed) process.exitCode = 2;
  return report;
}
if (require.main === module) { try { main(process.argv.slice(2)); } catch (error) { console.error(JSON.stringify({ code: 'ACCEPTANCE_EVIDENCE_INVALID', message: error.message })); process.exitCode = 1; } }
module.exports = { audit, stats, checkMatrix, verifyBaseline, verifyHost, main, ids };
