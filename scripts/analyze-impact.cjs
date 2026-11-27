#!/usr/bin/env node
'use strict';
// Local analysis only. Never import code from either inspected distribution.
const fs = require('node:fs'), path = require('node:path');
const dependencies=require('./dependency-registry.cjs');
const release = require('./distribution.cjs');
const {loadRegistry} = require('../packages/core/registry.cjs');
const {hash} = require('../packages/core/values.cjs');
const {openRun, read, writeNew} = require('../packages/core/runs/storage.cjs');
const fail = message => { throw Object.assign(Error(message), {code: 'IMPACT_INPUT_INVALID'}); };
const keys = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
const same = (a, b) => a === undefined || b === undefined ? a === b : hash(a) === hash(b);

function inspect(directory, digest) {
  const verified = release.verify(directory, digest);
  // Uses this analyzer's fixed loader, not require(directory + '/...').
  const registry = loadRegistry(path.join(verified.directory, 'contracts'));
  const manifest = read(path.join(verified.directory, 'distribution.manifest.json'));
  const implementationHashes = {};
  for (const file of Object.keys(manifest.files)) {
    if (file.endsWith('.cjs') || file === 'package-lock.json') {
      implementationHashes[file] = hash(fs.readFileSync(path.join(verified.directory, file), 'utf8'));
    }
  }
  return {directory: verified.directory, contentHash: digest, files: manifest.files,
    nodeMajor: manifest.runtime.nodeMajor, contractHashes: registry.contractHashes,
    contracts: registry.contracts, capabilities: registry.capabilities,
    catalog: registry.catalog, implementationHashes, dependencyInventory:manifest.files[dependencies.SNAPSHOT]?dependencies.validate(read(path.join(verified.directory,dependencies.SNAPSHOT))):null};
}

function compare(base, candidate) {
  const changedContracts = keys(base.contractHashes, candidate.contractHashes)
    .filter(id => base.contractHashes[id] !== candidate.contractHashes[id])
    .map(contractId => ({contractId, change: !base.contractHashes[contractId] ? 'added'
      : !candidate.contractHashes[contractId] ? 'removed' : 'modified-in-place'}));
  const changedFiles = keys(base.files, candidate.files).filter(file => base.files[file] !== candidate.files[file]);
  const implementationChanged = changedFiles.some(file => /\.(cjs|ps1)$/.test(file) || file.startsWith('node_modules/') || file === 'package-lock.json');
  const changedAdapters = keys(base.catalog.bindings, candidate.catalog.bindings)
    .filter(id => implementationChanged || !same(base.catalog.bindings[id], candidate.catalog.bindings[id]))
    .map(contractId => ({contractId, before: base.catalog.bindings[contractId] || null,
      after: candidate.catalog.bindings[contractId] || null,
      reason: implementationChanged ? 'binding-or-conservative-code-impact' : 'binding-changed'}));
  const changedIds = new Set([...changedContracts, ...changedAdapters].map(item => item.contractId));
  const metadataChanged = !same(base.catalog.services, candidate.catalog.services) ||
    !same(base.catalog.assessments, candidate.catalog.assessments);
  const affected = new Set();
  for (const id of keys(base.capabilities, candidate.capabilities)) {
    const before = base.capabilities[id], after = candidate.capabilities[id];
    if (metadataChanged || implementationChanged || !same(before, after) ||
      [...(before?.contractIds || []), ...(after?.contractIds || [])].some(c => changedIds.has(c))) affected.add(id);
  }
  // Follow reverse dependencies in BOTH revisions, including removed dependencies.
  let expanded;
  do {
    expanded = false;
    for (const c of [...Object.values(base.capabilities), ...Object.values(candidate.capabilities)]) {
      if (!affected.has(c.capabilityId) && c.dependencies.some(id => affected.has(id))) {
        affected.add(c.capabilityId); expanded = true;
      }
    }
  } while (expanded);
  const affectedCapabilities = [...affected].sort();
  const requiredTests = new Set();
  for (const id of affected) for (const c of [base.capabilities[id], candidate.capabilities[id]]) {
    for (const file of c?.testRefs || []) requiredTests.add(file);
  }
  if (changedFiles.length) for (const file of ['tests/cli-public.test.cjs', 'tests/skills.test.cjs', 'tests/distribution.test.cjs']) requiredTests.add(file);
  const blockers = changedContracts.filter(c => c.change !== 'added')
    .map(c => ({code: 'IMMUTABLE_CONTRACT_CHANGED', contractId: c.contractId, change: c.change}));
  for (const id of affected) {
    const c = candidate.capabilities[id];
    if (!c || c.lifecycle !== 'ready') blockers.push({code: 'CAPABILITY_NOT_READY', capabilityId: id});
  }
  const affectedSkills = changedFiles.length ? ['association-session', 'association-person', 'interface-maintenance', 'association-article'] : [];
  const globalImpact=candidate.dependencyInventory?dependencies.compare(base.dependencyInventory,candidate.dependencyInventory):null;
  return {globalImpact,schemaVersion: 1, mode: 'offline-read-only', baseDigest: base.contentHash, candidateDigest: candidate.contentHash,
    changedContracts, changedAdapters, changedFiles, affectedCapabilities,
    affectedConsumers:globalImpact?.affectedConsumers||[],
    affectedWorkflows:[...new Set([...affectedCapabilities.filter(id => [base.capabilities[id], candidate.capabilities[id]].some(c => c?.mode === 'write')),...(globalImpact?.affectedWorkflows||[])])],
    affectedSkills:[...new Set([...affectedSkills,...(globalImpact?.affectedConsumers||[]).filter(id=>['declare','offer-import','cert-image-update'].includes(id))])], affectedDistributions: changedFiles.length ? [base.contentHash, candidate.contentHash] : [],
    requiredTests: [...requiredTests].sort(),
    requiredTestCommands:globalImpact?.requiredTests||[],
    untrackedConsumers: globalImpact?globalImpact.externalConsumers:['legacy-direct-CLI', 'shy-api-generic-request', 'member.fields.update', 'declare', 'offer-import', 'cert-image-update', 'other-users-or-installations'],
    coverage: globalImpact?'whole-repository-domain-graph-and-registered-contracts':'registered-catalog-only; code changes conservatively affect every registered capability',
    blockers, releaseDecision: blockers.length ? 'blocked' : changedFiles.length ? 'review-required' : 'unchanged',
    automaticPromotion: false, automaticMigration: false};
}

function bindingDifferences(binding, snapshot) {
  if (!binding || !binding.nodeMajor || ['contractHashes', 'adapters', 'implementationHashes'].some(key =>
    !binding[key] || typeof binding[key] !== 'object' || Array.isArray(binding[key]) || !Object.keys(binding[key]).length)) return ['missing-binding'];
  const differences = [];
  if (binding.nodeMajor !== snapshot.nodeMajor) differences.push('node-major');
  for (const [id, value] of Object.entries(binding.contractHashes)) if (snapshot.contractHashes[id] !== value) differences.push('contract:' + id);
  for (const [id, value] of Object.entries(binding.adapters)) if (!same(value, snapshot.catalog.bindings[id])) differences.push('adapter:' + id);
  for (const [file, value] of Object.entries(binding.implementationHashes)) if (snapshot.implementationHashes[file] !== value) differences.push('implementation:' + file);
  return differences;
}

function inspectRun(directory, base, candidate) {
  const runRef = path.resolve(directory);
  try {
    // Current supported journal format only; unknown formats are not assumed compatible.
    const run = openRun(directory);
    const expectedContracts = base.capabilities['album.create']?.contractIds;
    if (!expectedContracts || expectedContracts.some(id => !run.plan.binding?.contractHashes?.[id] || !run.plan.binding?.adapters?.[id])) fail('任务缺少必要契约绑定');
    const refFile = path.join(run.dir, 'distribution.ref.json');
    let pinnedDigest = null;
    if (fs.existsSync(refFile)) {
      const ref = read(refFile);
      if (ref.schemaVersion !== 1 || ref.runId !== run.plan.runId || ref.planHash !== run.plan.planHash || !/^[a-f0-9]{64}$/.test(ref.contentHash)) fail('任务分发引用与计划不符');
      pinnedDigest = ref.contentHash;
    }
    const baseDifferences = bindingDifferences(run.plan.binding, base);
    const differences = bindingDifferences(run.plan.binding, candidate);
    if (pinnedDigest && pinnedDigest !== base.contentHash) baseDifferences.push('distribution-pin');
    if (pinnedDigest && pinnedDigest !== candidate.contentHash) differences.push('distribution-pin');
    const unresolved = run.state.steps.some(s => ['dispatching', 'unknown'].includes(s.status));
    const active = unresolved || run.state.status !== 'completed' && run.state.status !== 'cancelled';
    return {runRef, runId: run.plan.runId, capabilityId: run.plan.capabilityId, status: run.state.status,
      active, unresolved, pinnedDigest, baseBindingMatches: baseDifferences.length === 0,
      candidateBindingMatches: differences.length === 0, baseDifferences, differences,
      decision: unresolved ? 'reconcile-with-original-version' : differences.length ? 'retain-original-version' : 'binding-unchanged-recheck-before-execution',
      executionAuthorized: false};
  } catch (e) {
    return {runRef, active: true, decision: 'manual-review', errorCode: e.code || 'RUN_UNREADABLE',
      candidateBindingMatches: false, executionAuthorized: false};
  }
}

function analyze({base, baseDigest, candidate, candidateDigest, runDirs = []}) {
  const before = inspect(base, baseDigest), after = inspect(candidate, candidateDigest);
  const report = compare(before, after);
  report.runs = runDirs.map(dir => inspectRun(dir, before, after));
  report.runCoverage = runDirs.length ? 'explicit-directories-only' : 'not-scanned';
  report.incompatibleOpenRuns = report.runs.filter(r => r.active && !r.candidateBindingMatches);
  if (report.runs.some(r => r.errorCode || r.baseBindingMatches === false)) {
    report.blockers.push({code: 'RUN_BASE_UNVERIFIED'}); report.releaseDecision = 'blocked';
  }
  // The report never claims that omitted tasks or missing dependency registrations are safe.
  report.retention = {deleteAllowed: false, requiredDigests: [...new Set([baseDigest, ...report.runs.map(r => r.pinnedDigest).filter(Boolean)])]};
  return report;
}

function main(argv) {
  if (!argv.length || argv[0] === 'help') return {help: '--base 旧分发目录 --base-digest 摘要 --candidate 候选分发目录 --candidate-digest 摘要 [--run-dir 任务目录，可重复] --out 新报告.json。仅本地读取；不执行候选代码、任务或迁移，不扫描未指定任务。'};
  const opts = {runDirs: []};
  const names = {'base':'base','base-digest':'baseDigest','candidate':'candidate','candidate-digest':'candidateDigest','out':'out'};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, ''), value = argv[i + 1];
    if (!argv[i].startsWith('--') || !value || value.startsWith('--')) fail('参数缺值');
    if (key === 'run-dir') opts.runDirs.push(value);
    else if (!Object.hasOwn(names, key) || opts[names[key]]) fail('参数无效或重复');
    else opts[names[key]] = value;
  }
  if (Object.values(names).some(key => !opts[key])) fail('缺少必需参数');
  const out = path.resolve(opts.out);
  if (fs.existsSync(out)) fail('报告已存在，不能覆盖');
  const realOut = path.join(fs.realpathSync(path.dirname(out)), path.basename(out));
  for (const dir of [opts.base, opts.candidate, ...opts.runDirs]) {
    const real = fs.realpathSync(dir), relative = path.relative(real, realOut);
    if (!relative || !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)) fail('报告必须位于分发与任务目录外');
  }
  const report = analyze(opts);
  writeNew(realOut, report);
  return {status: 'completed', releaseDecision: report.releaseDecision, report: realOut,
    changedContracts: report.changedContracts.length, affectedCapabilities: report.affectedCapabilities,
    incompatibleOpenRuns: report.incompatibleOpenRuns.length};
}
if (require.main === module) {
  try { const result = main(process.argv.slice(2)); console.log(JSON.stringify(result, null, 2)); if (result.releaseDecision === 'blocked') process.exitCode = 5; }
  catch (e) { console.error(JSON.stringify({code: e.code || 'IMPACT_FAILED', message: '本地分析未完成；检查摘要、路径、目录和任务格式。'})); process.exitCode = 5; }
}
module.exports = {inspect, compare, bindingDifferences, inspectRun, analyze, main};
