'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const Ajv = require('ajv/dist/2020').default;

const ROOT = path.resolve(__dirname, '../..');
const MODULE_DIR = path.join(ROOT, 'plugins/activity/module');

let fwCache;
async function loadFramework() {
  if (fwCache) return fwCache;
  const [
    { ModuleStore },
    { inspect },
    { compileProfile },
    { ServiceBroker },
    { executionServices, checkIdentity, checkProvider },
    { registerAdminTransport, resetAdminTransport },
    { frameworkDigest },
    { unresolvedEffects },
    { freezeWriteVerification },
  ] = await Promise.all([
    import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/registry/store.js')).href),
    import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/registry/index.js')).href),
    import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/composition/profile.js')).href),
    import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/services/broker.js')).href),
    import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/services/contracts.js')).href),
    import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/services/xhy-admin.js')).href),
    import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/runtime/framework.js')).href),
    import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/persistence/effects.js')).href),
    import(pathToFileURL(path.join(ROOT, 'framework/dist/packages/supervisor/tasks.js')).href),
  ]);
  fwCache = {
    ModuleStore, inspect, compileProfile, ServiceBroker,
    executionServices, checkIdentity, checkProvider,
    registerAdminTransport, resetAdminTransport, frameworkDigest, unresolvedEffects, freezeWriteVerification,
  };
  return fwCache;
}

/**
 * Installs plugins/activity/module into a fresh ModuleStore, compiles profile.example.json,
 * and runs native isolated operations through the real @xhy/framework ServiceBroker + xhy-admin signer.
 */
async function createInstalledActivityRunner(baseDir) {
  const fw = await loadFramework();
  const storePath = path.join(baseDir, 'store');
  const store = new fw.ModuleStore(storePath);
  store.initialize();
  const installed = store.install(MODULE_DIR);
  assert.equal(installed.id, 'activity');
  assert.equal(installed.version, '2.0.2');

  const resolved = store.resolve({ id: installed.id, version: installed.version, recordDigest: installed.recordDigest });
  const modDir = path.join(storePath, 'packages', resolved.recordDigest, 'package');
  const modInfo = fw.inspect(modDir);
  const worker = await import(pathToFileURL(path.join(modDir, 'worker.mjs')).href);
  const ajv = new Ajv({ allErrors: true, strict: false });

  const profile = structuredClone(require('../../plugins/activity/profile.example.json'));
  profile.platformProviders[0].sessionDir = path.join(baseDir, 'fake-sessions');
  profile.platformProviders[0].protectScript = path.join(ROOT, 'protect.ps1');
  profile.platformProviders[0].frameworkDigest = fw.frameworkDigest();
  const compiled = fw.compileProfile(profile, [modInfo]);

  let seq = 0;

  async function runOperation(operation, input, { loadSession, fetcher, expectUnresolved = 0 }) {
    seq += 1;
    const op = modInfo.manifest.operations.find(o => o.id === operation);
    assert.ok(op, 'missing operation in activity@2.0.2: ' + operation);

    const validateIn = ajv.compile(JSON.parse(fs.readFileSync(path.join(modDir, op.inputSchema), 'utf8')));
    assert.equal(validateIn(input), true, `${operation} input schema error: ${JSON.stringify(validateIn.errors)}`);

    const identity = fw.checkIdentity({
      kind: 'association',
      shId: String(input.target.shId),
      branchId: String(input.target.branchId ?? input.identity?.branchId ?? '0'),
      adminId: String(input.identity.adminId),
    });
    const services = fw.executionServices(modInfo.manifest, op, compiled.platformServices, identity, compiled.services);
    const events = [];
    const correlation = { runId: randomUUID(), invocationId: randomUUID(), attemptId: randomUUID() };
    const broker = new fw.ServiceBroker({
      correlation,
      identity,
      services,
      writeVerification: fw.freezeWriteVerification(modInfo.manifest, op, input, services),
      stateDir: path.join(baseDir, 'broker-state', String(seq)),
      record: (type, payload) => events.push({ type, payload, eventHash: '0'.repeat(64) }),
    });

    const workDir = path.join(baseDir, `run-${seq}-${operation.replace(/[^a-z0-9.-]/gi, '_')}`);
    fs.mkdirSync(workDir, { recursive: true });
    const prevCwd = process.cwd();
    const artifacts = [];
    let reqCounter = 0;

    fw.registerAdminTransport({ loadSession, fetcher });
    try {
      process.chdir(workDir);
      const context = {
        services: broker.grants(),
        async service(handle, payload, effectId) {
          reqCounter += 1;
          const reqId = `req-${seq}-${reqCounter}`;
          if (effectId !== undefined) {
            const reply = await broker.invokeService(correlation, handle, reqId, payload, effectId);
            if (reply.error) {
              // Mirror the production worker SDK: the durable receipt travels with the error.
              if (reply.receipt) Object.assign(reply.error, { receipt: reply.receipt });
              throw reply.error;
            }
            return reply;
          }
          const out = await broker.invoke(correlation, handle, reqId, payload);
          return { requestId: reqId, status: 'ok', output: out };
        },
        async artifact(meta) {
          artifacts.push(meta);
          return { artifactId: 'art-' + artifacts.length, ...meta };
        },
        async progress() {},
      };
      const fn = worker[operation];
      assert.equal(typeof fn, 'function', 'missing worker export: ' + operation);
      const output = await fn(input, { schemaVersion: 1 }, context);
      const validateOut = ajv.compile(JSON.parse(fs.readFileSync(path.join(modDir, op.outputSchema), 'utf8')));
      assert.equal(validateOut(output), true, `${operation} output schema error: ${JSON.stringify(validateOut.errors)}`);
      const unresolved = fw.unresolvedEffects(events).length;
      assert.equal(unresolved, expectUnresolved, `${operation} left unexpected unresolved effects`);
      assert.ok(artifacts.length >= 1, `${operation} must commit report artifact`);
      return { status: 'completed', cleanupStatus: 'verified', output, artifacts, events };
    } finally {
      process.chdir(prevCwd);
      broker.revoke();
      fw.resetAdminTransport();
    }
  }

  return { installed, modInfo, runOperation };
}

/**
 * Adapts a legacy backend({ ... }).deps ({ load, fetcher }) to @xhy/framework xhy-admin transport.
 */
function adaptLegacyBackendDeps(deps) {
  return {
    loadSession(_provider, id) {
      const s = deps.load({ shId: id.shId, branchId: id.branchId, adminId: id.adminId });
      return { schema: 1, ...s };
    },
    async fetcher(url, init) {
      const res = await deps.fetcher(url, init);
      return {
        ok: res.ok !== undefined ? res.ok : true,
        status: res.status !== undefined ? res.status : 200,
        headers: res.headers,
        text: () => res.text(),
      };
    },
  };
}

module.exports = { createInstalledActivityRunner, adaptLegacyBackendDeps };
