import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fail } from '../protocol/errors.js';
import { digest } from '../protocol/json.js';
import { readJson } from './files.js';
import { inspect } from './index.js';
import { isLocalExtensionId, readReviewedLocalExtension } from './local-extensions.js';
import { durableWrite, regularPath } from './storage.js';

const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

function assertDomainId(domain: string) {
  if (domain.length > 100 || !/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(domain) || isLocalExtensionId(domain) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(domain)) {
    fail('inputInvalid', '回流目标需要合法的标准域 ID。');
  }
}

function domainCli(domain: string) {
  return `#!/usr/bin/env node
'use strict';
const path = require('node:path');
const { createDomainCli } = require('../../packages/core/domain-cli.cjs');

const cli = createDomainCli({ moduleDir: path.join(__dirname, 'module'), cliName: 'plugins/${domain}/cli.cjs' });
if (require.main === module) {
  Promise.resolve().then(() => cli.main()).then(value => console.log(JSON.stringify(value, null, 2))).catch(error => {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  });
}
module.exports = cli;
`;
}

function promotionDraft(directory: string, trustFile: string, domain: string) {
  assertDomainId(domain);
  const source = readReviewedLocalExtension(directory, { trustFile });
  const sourceFiles = source.module.files;
  const manifestFile = Object.hasOwn(sourceFiles, 'module.json') ? 'module.json'
    : Object.keys(sourceFiles).find(name => name.toLowerCase() === 'module.json');
  if (!manifestFile) fail('versionMismatch', '批准的模块包缺少模块清单摘要。');
  const { [manifestFile]: _manifestDigest, ...assets } = sourceFiles;
  const parent = `plugins/${domain}`;
  const manifest = JSON.stringify({ ...source.module.manifest, id: domain }, null, 2) + '\n';
  const cli = domainCli(domain);
  const operations = source.module.manifest.operations.map(op => `| \`${op.id}\` | \`${op.effect}\` | \`${op.identityType}\` |`);
  const readme = [
    `# ${domain} 域插件回流草案`, '',
    `来源为 \`${source.review.trust.id}@${source.review.trust.version}\`，原评审摘要为 \`${source.review.reviewDigest}\`。`,
    '核对接口标识、服务依赖和业务行为后，按仓库的标准域准入流程合入。', '',
    '| 操作 | 效果 | 身份 |', '| --- | --- | --- |', ...operations, '',
    '在仓库根目录查看静态检查和操作清单。', '', '```powershell',
    `node framework/dist/apps/cli/main.js module inspect --directory ${parent}/module`,
    `node ${parent}/cli.cjs ops`, '```', '',
  ].join('\n');
  const target = { id: domain, version: source.module.manifest.version, directory: parent,
    packageDigest: digest({ ...assets, 'module.json': sha256(manifest) }) };
  const files = { [`${parent}/cli.cjs`]: sha256(cli), [`${parent}/README.md`]: sha256(readme) };
  const endpointsEvidence = source.endpoints ? { path: 'extra-endpoints.json', digest: digest(source.endpoints) } : null;
  const body = { schemaVersion: 1 as const, kind: 'local-extension-promotion-draft', sourceReview: source.review, target, files, endpointsEvidence };
  const record = { ...body, promotionDigest: digest(body) };
  return { source, manifestFile, manifest, cli, readme, record };
}

type Draft = ReturnType<typeof promotionDraft>;

function checkDirectory(directory: string, entries: string[]) {
  const actual = fs.readdirSync(regularPath(directory)).sort();
  if (digest(actual) !== digest(entries.sort())) fail('versionMismatch', '回流草案的文件或目录范围已变化。');
}

function checkText(file: string, expected: string) {
  file = regularPath(file);
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size !== Buffer.byteLength(expected) || sha256(fs.readFileSync(file)) !== sha256(expected)) {
    fail('versionMismatch', '回流草案的 CLI 或说明文件已变化。');
  }
}

function checkDraft(out: string, draft: Draft, recordExists: boolean) {
  const { target, endpointsEvidence } = draft.record;
  checkDirectory(out, ['plugins', ...(recordExists ? ['promotion.json'] : []), ...(endpointsEvidence ? ['extra-endpoints.json'] : [])]);
  checkDirectory(path.join(out, 'plugins'), [target.id]);
  const plugin = path.join(out, target.directory);
  checkDirectory(plugin, ['README.md', 'cli.cjs', 'module']);
  const module = inspect(path.join(plugin, 'module'));
  if (module.digest !== target.packageDigest) fail('versionMismatch', '回流模块包与批准快照生成的草案不一致。');
  checkText(path.join(plugin, 'cli.cjs'), draft.cli);
  checkText(path.join(plugin, 'README.md'), draft.readme);
  if (endpointsEvidence) {
    const data = readJson(regularPath(path.join(out, endpointsEvidence.path)));
    if (digest(data) !== endpointsEvidence.digest) fail('versionMismatch', '回流草案中的端点证据已变化。');
  }
}

export function promoteLocalExtension({ directory, trustFile, domain, out }: {
  directory: string; trustFile: string; domain: string; out: string;
}) {
  const snapshot = regularPath(directory), output = regularPath(out);
  const child = path.relative(snapshot, output);
  if (!child || (!path.isAbsolute(child) && child !== '..' && !child.startsWith('..' + path.sep))) {
    fail('inputInvalid', '回流草案目录必须在评审快照之外。');
  }
  const draft = promotionDraft(snapshot, trustFile, domain);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  try { fs.mkdirSync(output, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('dependencyConflict', '回流草案需要全新的输出目录。');
    throw error;
  }

  const plugin = path.join(output, draft.record.target.directory);
  const module = path.join(plugin, 'module');
  fs.mkdirSync(plugin, { recursive: true });
  fs.cpSync(draft.source.module.root, module, {
    recursive: true, force: false, errorOnExist: true,
    filter: file => path.relative(draft.source.module.root, file) !== draft.manifestFile,
  });
  fs.writeFileSync(regularPath(path.join(module, 'module.json')), draft.manifest, { flag: 'wx' });
  fs.writeFileSync(path.join(plugin, 'cli.cjs'), draft.cli, { flag: 'wx' });
  fs.writeFileSync(path.join(plugin, 'README.md'), draft.readme, { flag: 'wx' });
  if (draft.source.endpoints) durableWrite(path.join(output, 'extra-endpoints.json'), draft.source.endpoints);

  checkDraft(output, draft, false);
  const current = readReviewedLocalExtension(snapshot, { trustFile });
  if (current.review.reviewDigest !== draft.source.review.reviewDigest) fail('versionMismatch', '生成草案期间评审批准发生变化。');
  durableWrite(path.join(output, 'promotion.json'), draft.record);
  return { status: 'draft', directory: output, ...draft.record };
}

export function verifyExtensionPromotion({ directory, trustFile, domain, draft: draftDirectory }: {
  directory: string; trustFile: string; domain: string; draft: string;
}) {
  const output = regularPath(draftDirectory);
  const draft = promotionDraft(directory, trustFile, domain);
  checkDraft(output, draft, true);
  const record = readJson(regularPath(path.join(output, 'promotion.json')));
  if (digest(record) !== digest(draft.record)) fail('versionMismatch', '回流草案的来源或摘要记录已变化。');
  return { status: 'verified', directory: output, ...draft.record };
}
