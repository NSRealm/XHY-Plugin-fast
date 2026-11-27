'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDomainCli } = require('../packages/core/domain-cli.cjs');
const { reserveOutput, previewOrProceed } = require('../packages/core/write-guard.cjs');

test('domain-cli builds accurate dynamic help and serves two-stage ops/op-schema discovery', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-domain-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const modDir = path.join(dir, 'module');
  fs.mkdirSync(path.join(modDir, 'schemas'), { recursive: true });
  fs.writeFileSync(path.join(modDir, 'schemas/in.json'), JSON.stringify({ type: 'object', properties: { id: { type: 'string' } } }));
  fs.writeFileSync(path.join(modDir, 'schemas/out.json'), JSON.stringify({ type: 'object', properties: { ok: { type: 'boolean' } } }));
  fs.writeFileSync(path.join(modDir, 'module.json'), JSON.stringify({
    manifestVersion: 1,
    id: 'sample',
    version: '1.0.0',
    hostApi: '^1.0.0',
    kind: 'business',
    runtime: { kind: 'node', entry: 'worker.mjs' },
    provides: [],
    requires: [],
    operations: [
      { id: 'list', group: 'read', summary: '读取列表', inputSchema: 'schemas/in.json', outputSchema: 'schemas/out.json', effect: 'externalRead', identityType: 'association', resourceScopes: [], retryPolicy: 'never', limits: { maxParallel: 4 } },
      { id: 'remove', group: 'write', summary: '删除条目', inputSchema: 'schemas/in.json', outputSchema: 'schemas/out.json', effect: 'externalWrite', identityType: 'association', resourceScopes: ['sample'], retryPolicy: 'never', limits: { maxParallel: 1 } },
    ],
    contributes: [],
    limits: { timeoutMs: 60000, memoryMiB: 512, maxProcesses: 8, maxParallel: 2 },
    tests: { entry: 'selftest.mjs' },
  }));

  const cli = createDomainCli({ moduleDir: modDir, title: '示例域插件', cliName: 'plugins/sample/cli.cjs' });
  const help = await cli.main(['help']);
  assert.match(help.help, /示例域插件/);
  assert.match(help.help, /list \(READ\)/);
  assert.match(help.help, /remove \(WRITE\)/);
  assert.ok(!help.help.includes('site-cli.cjs'));

  const reads = await cli.main(['ops', '--effect', 'read']);
  assert.deepEqual(reads.operations.map(o => o.id), ['list']);
  assert.equal(reads.operations[0].limits.maxParallel, 4);

  const schema = await cli.main(['op-schema', '--operation', 'remove']);
  assert.equal(schema.operation.effect, 'externalWrite');
  assert.equal(schema.operation.limits.maxParallel, 1);
  assert.equal(schema.inputSchema.type, 'object');
});

test('write-guard enforces default preview and pre-reserves --out before network', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhy-write-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const preview = previewOrProceed({ submit: false, preview: { targetId: '123' } });
  assert.deepEqual(preview, { preview: true, executed: false, targetId: '123' });
  assert.equal(previewOrProceed({ submit: true, preview: { targetId: '123' } }), null);

  const outFile = path.join(dir, 'report.json');
  const slot = reserveOutput(outFile);
  assert.equal(fs.existsSync(outFile), true);
  // Second reservation against same file fails immediately before any write
  assert.throws(() => reserveOutput(outFile), /EEXIST/);
  slot.abort();
  assert.equal(fs.existsSync(outFile), false);

  const slot2 = reserveOutput(outFile);
  slot2.commit({ ok: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(outFile, 'utf8')), { ok: true });
});
