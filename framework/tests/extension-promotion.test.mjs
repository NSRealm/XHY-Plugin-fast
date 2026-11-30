import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { moduleAt, root, temporary } from './helpers.mjs';
import { digest } from '../dist/packages/protocol/json.js';
import { inspect } from '../dist/packages/registry/index.js';
import { freezeLocalExtension, inspectLocalExtension } from '../dist/packages/registry/local-extensions.js';
import { promoteLocalExtension, verifyExtensionPromotion } from '../dist/packages/registry/extension-promotion.js';

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const trust = extensions => ({ schemaVersion: 1, extensions });

function fixture(t, includeEndpoints = false) {
  const directory = temporary(t);
  const source = moduleAt(directory, 'source', manifest => { manifest.id = 'local.promotion-fixture'; });
  for (const file of ['src/worker.mjs', 'tests/run.mjs']) {
    fs.writeFileSync(path.join(source, file), 'throw new Error("promotion must not run extension code");\n');
  }
  let endpointsFile;
  if (includeEndpoints) {
    endpointsFile = path.join(directory, 'endpoints.json');
    write(endpointsFile, { schemaVersion: 1, endpoints: [{ method: 'get', path: '/offlineFixture/metadata', effect: 'read' }] });
  }
  const { id, version, packageDigest, extraEndpointsDigest } = inspectLocalExtension(source, endpointsFile);
  const approval = { id, version, packageDigest, extraEndpointsDigest, approvedAt: '2026-11-30T00:00:00Z' };
  const trustFile = path.join(directory, 'trusted-extensions.json');
  write(trustFile, trust([approval]));
  const snapshot = path.join(directory, 'review');
  const review = freezeLocalExtension({ directory: source, endpointsFile, trustFile, out: snapshot });
  const options = { directory: snapshot, trustFile, domain: 'fixture.promoted', out: path.join(directory, 'draft') };
  return { directory, endpointsFile, review, options, check: { directory: snapshot, trustFile, domain: options.domain, draft: options.out } };
}

function runJson(cwd, args, code = 0) {
  const run = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  assert.equal(run.status, code, run.stderr || run.error?.message);
  return JSON.parse(code === 0 ? run.stdout : run.stderr);
}

test('extension promotion CLI stages source and provenance and the new domain wrapper can read the schemas', t => {
  const { directory, endpointsFile, review, options } = fixture(t, true);
  const cli = [path.join(root, 'dist/apps/cli/main.js'), 'extension'];
  const flags = ['--directory', options.directory, '--trust', options.trustFile, '--domain', options.domain];
  const draft = runJson(directory, [...cli, 'promote', ...flags, '--out', options.out]);
  const verified = runJson(directory, [...cli, 'verify-promotion', ...flags, '--draft', options.out]);
  assert.equal(draft.status, 'draft');
  assert.deepEqual(verified, { ...draft, status: 'verified' });
  assert.equal(draft.target.directory, 'plugins/fixture.promoted');
  const plugin = path.join(options.out, draft.target.directory);
  const original = inspect(path.join(options.directory, 'package'));
  const promoted = inspect(path.join(plugin, 'module'));
  assert.deepEqual(promoted.manifest, { ...original.manifest, id: options.domain });
  assert.deepEqual({ ...promoted.files }, { ...original.files, 'module.json': promoted.files['module.json'] });
  assert.notEqual(original.digest, promoted.digest);
  assert.equal(promoted.digest, draft.target.packageDigest);
  assert.deepEqual(draft.endpointsEvidence, { path: 'extra-endpoints.json', digest: review.trust.extraEndpointsDigest });
  assert.deepEqual(read(path.join(options.out, draft.endpointsEvidence.path)), read(endpointsFile));
  assert.equal(fs.existsSync(path.join(plugin, 'module/extra-endpoints.json')), false);

  const record = read(path.join(options.out, 'promotion.json'));
  const { promotionDigest, ...body } = record;
  assert.equal(promotionDigest, digest(body));
  assert.deepEqual(record.sourceReview, read(path.join(options.directory, 'review.json')));
  assert.equal(record.sourceReview.trust.packageDigest, original.digest);
  assert.deepEqual(Object.keys(record.files).sort(), [`${draft.target.directory}/README.md`, `${draft.target.directory}/cli.cjs`]);

  const overlay = path.join(directory, 'workspace');
  const installedDraft = path.join(overlay, draft.target.directory);
  fs.mkdirSync(path.dirname(installedDraft), { recursive: true });
  fs.cpSync(plugin, installedDraft, { recursive: true });
  const core = path.join(overlay, 'packages/core');
  fs.mkdirSync(core, { recursive: true });
  for (const file of ['domain-cli.cjs', 'framework-runtime.cjs']) {
    fs.copyFileSync(path.resolve(root, '../packages/core', file), path.join(core, file));
  }
  const wrapper = path.join(installedDraft, 'cli.cjs');
  const operations = runJson(overlay, [wrapper, 'ops']);
  assert.equal(operations.module, options.domain);
  assert.deepEqual(operations.operations.map(op => op.id), ['echo']);
  const schema = runJson(overlay, [wrapper, 'op-schema', '--operation', 'echo']);
  assert.deepEqual(schema.inputSchema, read(path.join(original.root, original.manifest.operations[0].inputSchema)));
  assert.deepEqual(schema.outputSchema, read(path.join(original.root, original.manifest.operations[0].outputSchema)));
});

test('promotion requires current approval, a safe domain and a fresh output outside the snapshot', t => {
  const { options, check } = fixture(t);
  const nested = path.join(options.directory, 'nested');
  assert.throws(() => promoteLocalExtension({ ...options, out: nested }), { code: 'inputInvalid' });
  assert.equal(fs.existsSync(nested), false);
  for (const domain of ['../fixture', 'local.fixture', 'con', 'nul.device']) {
    assert.throws(() => promoteLocalExtension({ ...options, domain }), { code: 'inputInvalid' });
  }
  const existing = path.join(path.dirname(options.out), 'existing');
  fs.mkdirSync(existing);
  const keep = path.join(existing, 'keep.txt');
  fs.writeFileSync(keep, 'preserve');
  assert.throws(() => promoteLocalExtension({ ...options, out: existing }), { code: 'dependencyConflict' });
  assert.deepEqual(fs.readdirSync(existing), ['keep.txt']);
  assert.equal(fs.readFileSync(keep, 'utf8'), 'preserve');

  const draft = promoteLocalExtension(options);
  assert.equal(draft.endpointsEvidence, null);
  assert.deepEqual(fs.readdirSync(options.out).sort(), ['plugins', 'promotion.json']);
  assert.equal(verifyExtensionPromotion(check).status, 'verified');
  write(options.trustFile, trust([]));
  assert.throws(() => verifyExtensionPromotion(check), { code: 'identityDenied' });
  const revoked = path.join(path.dirname(options.out), 'revoked');
  assert.throws(() => promoteLocalExtension({ ...options, out: revoked }), { code: 'identityDenied' });
  assert.equal(fs.existsSync(revoked), false);
});

test('promotion verification detects drift in the draft and its approved source', t => {
  const { options, check } = fixture(t, true);
  const draft = promoteLocalExtension(options);
  const plugin = draft.target.directory;
  for (const [file, modify] of [
    ['promotion.json', data => JSON.stringify({ ...JSON.parse(data), promotionDigest: '0'.repeat(64) })],
    ['extra-endpoints.json', data => data.replace('/offlineFixture/metadata', '/offlineFixture/other')],
    [`${plugin}/README.md`, data => data + '\nchanged'],
    [`${plugin}/cli.cjs`, data => data + '// changed\n'],
    [`${plugin}/module/src/worker.mjs`, data => data + '// changed\n'],
  ]) {
    const target = path.join(options.out, file);
    const original = fs.readFileSync(target, 'utf8');
    fs.writeFileSync(target, modify(original));
    assert.throws(() => verifyExtensionPromotion(check), { code: 'versionMismatch' }, file);
    fs.writeFileSync(target, original);
  }
  for (const file of ['unreviewed.json', `${plugin}/module/src/unreviewed.mjs`]) {
    const extra = path.join(options.out, file);
    fs.writeFileSync(extra, '{}');
    assert.throws(() => verifyExtensionPromotion(check), { code: 'versionMismatch' }, file);
    fs.unlinkSync(extra);
  }
  assert.equal(verifyExtensionPromotion(check).status, 'verified');
  fs.appendFileSync(path.join(options.directory, 'package/src/worker.mjs'), '// source drift\n');
  assert.throws(() => verifyExtensionPromotion(check), { code: 'versionMismatch' });
});
