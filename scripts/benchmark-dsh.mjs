import assert from 'node:assert/strict';
import childProcess, { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const { values } = parseArgs({ options: {
  repo: { type: 'string' }, out: { type: 'string' }, version: { type: 'string' },
  entry: { type: 'string', default: 'framework' }, modules: { type: 'string', default: '1' },
  parallel: { type: 'string', default: '1' }, warmup: { type: 'string', default: '1' },
  samples: { type: 'string', default: '5' }, audit: { type: 'boolean' }, preinstalled: { type: 'boolean' },
} });
const { entry, audit, preinstalled } = values;
const [modules, parallel, warmup, samples] = [values.modules, values.parallel, values.warmup, values.samples].map(Number);
if (!values.repo || !values.out || !values.version || !['framework', 'dsh'].includes(entry) ||
    ![1, 11].includes(modules) || ![1, 2, 4].includes(parallel) || !Number.isInteger(warmup) || warmup < 0 ||
    !Number.isInteger(samples) || samples < 1 || ((samples + warmup) % parallel !== 0) ||
    (audit && (entry !== 'framework' || parallel !== 1)) || (preinstalled && entry !== 'dsh')) {
  throw Error('Usage: benchmark-dsh.mjs --repo <dir> --out <new dir> --version <label> [--entry framework|dsh] [--modules 1|11] [--parallel 1|2|4] [--warmup N] [--samples N] [--audit] [--preinstalled]');
}

const root = path.resolve(values.repo);
const framework = path.join(root, 'framework');
const out = path.resolve(values.out);
const data = path.join(out, 'data');
fs.mkdirSync(out);
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
const load = file => import(pathToFileURL(file).href);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const run = promisify(execFile);
const dshStore = entry === 'dsh' ? new (await load(path.join(root, 'dsh-plugin/src/task-store.mjs'))).XhyTaskStore({ repoRoot: root, dataDir: data }) : null;
const dshRuntime = typeof dshStore?.selectDomainRuntime === 'function' ? await dshStore.selectDomainRuntime('article-convert') : null;
const storeDir = dshRuntime?.storeDir ?? path.join(data, 'framework-store');
const frameworkExec = dshRuntime?.frameworkNode.executable ?? process.env.XHY_FRAMEWORK_NODE ?? process.execPath;
const cli = path.join(framework, 'dist/apps/cli/main.js');
const { frameworkDigest } = await load(path.join(framework, 'dist/packages/runtime/framework.js'));
const { ModuleStore } = await load(path.join(framework, 'dist/packages/registry/store.js'));
const synth = { mode: 'normal', text: 'hello 中文', sourceId: '9223372036854775807' };
const article = read(fileURLToPath(new URL('../test-fixtures/dsh-article-convert.json', import.meta.url)));
const [domain, operation] = entry === 'dsh' ? ['article-convert', 'convert'] : ['synthetic.execution-node', 'run'];
const inventory = new Map();

const commandTimings = [];
const originalExec = childProcess.execFile;
if (entry === 'dsh') {
  childProcess.execFile = function (executable, args, options, callback) {
    if (!Array.isArray(args) || args[0] !== cli || typeof callback !== 'function') return originalExec.apply(this, arguments);
    const start = performance.now(), command = args.slice(1, 3).join(' ');
    return originalExec.call(this, executable, args, options, (error, stdout, stderr) => {
      const finish = performance.now();
      commandTimings.push({ command, start, finish, elapsedMs: finish - start, exitCode: error ? error.code : 0 });
      callback(error, stdout, stderr);
    });
  };
  syncBuiltinESMExports();
}

let store, submit, status, stop = () => {};
const scans = new Map();
let schemaCompilations = 0;
const originalRead = fs.readdirSync;
let ajv, originalCompile;
const frameworksCalls = async args => {
  const result = await run(frameworkExec, [cli, ...args], { cwd: root, windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(result.stdout);
};

try {
  const setupStarted = performance.now();
  if (entry === 'framework' || modules === 11 || preinstalled) {
    store = new ModuleStore(storeDir);
    store.initialize();
    if (entry === 'framework') {
      const installed = store.install(path.join(framework, 'examples/execution/node'), { executable: frameworkExec });
      inventory.set(installed.recordDigest, installed.id);
    }
    if (preinstalled) {
      const installed = store.install(path.join(root, 'article-convert/module'), { executable: dshRuntime?.python?.executable ?? process.env.XHY_PYTHON });
      inventory.set(installed.recordDigest, installed.id);
    }
    if (modules === 11) {
      for (const name of fs.readdirSync(path.join(root, 'plugins')).sort()) {
        const installed = store.install(path.join(root, 'plugins', name, 'module'), { executable: frameworkExec });
        inventory.set(installed.recordDigest, installed.id);
      }
      assert.equal(inventory.size, entry === 'framework' || preinstalled ? 11 : 10);
    }
  }
  if (entry === 'framework') {
    const profile = path.join(out, 'profile.json'), input = path.join(out, 'input.json');
    write(profile, { schemaVersion: 1, id: 'offline-benchmark', modules: [{ id: domain, version: '1.0.0', config: {} }], bindings: {} });
    write(input, synth);
    if (audit) {
      const registry = await load(path.join(framework, 'dist/packages/supervisor/tasks.js'));
      const frameworkRequire = createRequire(path.join(framework, 'package.json'));
      ajv = frameworkRequire('ajv/dist/2020.js').Ajv2020;
      originalCompile = ajv.prototype.compile;
      ajv.prototype.compile = function (schema) { schemaCompilations++; return originalCompile.call(this, schema); };
      fs.readdirSync = function (directory, ...args) {
        if (typeof directory === 'string' && path.basename(directory) === 'package') {
          const module = inventory.get(path.basename(path.dirname(directory)));
          if (module) scans.set(module, (scans.get(module) ?? 0) + 1);
        }
        return originalRead.call(this, directory, ...args);
      };
      submit = id => registry.submitTask({ store: storeDir, profile, module: domain, operation, input, runDir: path.join(data, id) });
      status = directory => registry.taskStatus(directory);
    } else {
      submit = id => frameworksCalls(['task', 'submit', '--store', storeDir, '--profile', profile, '--module', domain, '--operation', operation,
        '--input', input, '--run-dir', path.join(data, id)]);
      status = directory => frameworksCalls(['task', 'status', '--run-dir', directory]);
    }
  } else {
    const { getOperationSchema, resolveFrameworkInfo } = await load(path.join(root, 'dsh-plugin/src/runtime.mjs'));
    const schema = getOperationSchema(domain, operation, root);
    assert.equal(schema.operation.effect, 'local');
    assert.equal(schema.operation.identityType, 'none');
    write(path.join(out, 'readiness.json'), resolveFrameworkInfo(root));
    const { Context } = await load(path.join(framework, 'node_modules/@deepseek-ai/cordis/lib/index.js'));
    const plugin = await load(path.join(root, 'dsh-plugin/index.mjs'));
    const tools = new Map();
    const ctx = new Context();
    const { promise: ready, resolve: registered } = Promise.withResolvers();
    ctx.provide('tools', { register(def) { tools.set(def.name, def); if (tools.size === 6) registered(); return () => tools.delete(def.name); } });
    const fork = ctx.plugin(plugin, { repoRoot: root, dataDir: data });
    stop = () => fork.dispose();
    await ready;
    submit = async id => {
      const result = await tools.get('xhy_task_submit').execute({ domain, operation, input: article, waitMs: 0, submissionId: id }, {});
      return result.accepted;
    };
    status = (_directory, taskId) => tools.get('xhy_task_status').execute({ taskId }, {});
  }

  async function sample(number) {
    const id = 'offline-' + number, started = performance.now();
    const row = { id, started, warmup: number < warmup };
    try {
      const receipt = await submit(id);
      row.acceptanceMs = performance.now() - started;
      row.acceptance = receipt.acceptance;
      row.status = receipt.state?.status;
      if (receipt.acceptance !== 'accepted') throw Object.assign(new Error(), { code: receipt.submissionError ?? 'acceptance-unknown' });
      row.taskId = receipt.taskId;
      const end = performance.now() + 20000;
      let state = receipt.state;
      while (!['completed', 'failed', 'cancelled', 'needsReview'].includes(state?.status) && performance.now() < end) {
        await delay(40);
        state = await status(receipt.runDir, receipt.taskId);
      }
      row.status = state?.status;
      row.terminalMs = performance.now() - started;
      if (state?.status !== 'completed') throw Object.assign(new Error(), { code: state?.error?.code ?? state?.status ?? 'no-status' });
      assert.equal(state.cleanupStatus, 'verified');
      const artifacts = state.artifacts.map(ref => {
        const bytes = fs.readFileSync(path.join(receipt.runDir, 'artifacts', ref.artifactId));
        assert.equal(ref.sha256, sha(bytes));
        return { ...ref, body: bytes.toString() };
      });
      if (entry === 'dsh') {
        assert.equal(state.output.count, 1);
        assert.equal(artifacts.length, 2);
        for (const { path: name, artifact } of state.output.files) {
          const body = artifacts.find(item => item.artifactId === artifact.artifactId)?.body;
          if (name === 'articles.json') assert.match(body, /90071992547409931230/);
          else assert.equal(body, '<p>中文</p>');
        }
      } else {
        assert.deepEqual(state.output, { text: 'HELLO 中文', sourceId: synth.sourceId });
        assert.equal(artifacts.length, 1);
      }
      row.verifiedMs = performance.now() - started;
      row.artifacts = artifacts.map(ref => ref.sha256);
    } catch (error) {
      let diagnostic;
      try { diagnostic = JSON.parse(error.stderr); } catch {}
      row.error = diagnostic?.code ?? error.code ?? error.name;
      row.exitCode = error.exitCode ?? (typeof error.code === 'number' ? error.code : null);
      row.failureMs = performance.now() - started;
    }
    return row;
  }

  const setupMs = performance.now() - setupStarted, rows = [];
  for (let index = 0; index < warmup + samples; index += parallel) {
    const batch = await Promise.all(Array.from({ length: parallel }, (_, offset) => sample(index + offset)));
    rows.push(...batch);
  }
  const measured = rows.filter(row => !row.warmup), success = measured.filter(row => !row.error);
  function percentile(field, fraction) {
    const ordered = success.map(row => row[field]).sort((a, b) => a - b);
    return ordered[Math.ceil(ordered.length * fraction) - 1] ?? null;
  }
  const summary = {
    version: values.version, frameworkDigest: frameworkDigest(), entry, audit: Boolean(audit), preinstalled: Boolean(preinstalled), operation, modules, parallel,
    hostNode: process.version, platform: process.platform + '-' + process.arch, setupMs,
    success: success.length, attempts: measured.length, storeBusy: measured.filter(row => row.error === 'storeBusy').length,
    acceptanceP50: percentile('acceptanceMs', 0.50), acceptanceP95: percentile('acceptanceMs', 0.95),
    verifiedP50: percentile('verifiedMs', 0.50), verifiedP95: percentile('verifiedMs', 0.95),
    installs: commandTimings.filter(event => event.command === 'module install').length,
    enables: commandTimings.filter(event => event.command === 'module enable').length,
    unrelatedPackageScans: audit ? [...scans].filter(([id]) => id !== domain).reduce((sum, [, count]) => sum + count, 0) : null,
    schemaCompilations: audit ? schemaCompilations : null,
  };
  write(path.join(out, 'measurements.json'), { summary, rows, commandTimings, packageScans: Object.fromEntries(scans) });
  console.log(JSON.stringify(summary));
  process.exitCode = success.length === measured.length ? 0 : 1;
} finally {
  stop();
  fs.readdirSync = originalRead;
  if (originalCompile) ajv.prototype.compile = originalCompile;
  childProcess.execFile = originalExec;
  syncBuiltinESMExports();
}
