import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describeDomainOperations, describeOperationSchema } from './runtime.mjs';

const localId = /^local\.[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

/** Host configuration only. Requests cannot choose a package, review, store, trust file or module config. */
export class XhyLocalExtensions {
  #entries = new Map();
  constructor(repoRoot, entries = []) {
    this.repoRoot = repoRoot;
    if (!Array.isArray(entries) || entries.length > 32) fail('inputInvalid', 'localExtensions 必须为最多 32 项的宿主配置。');
    for (const entry of entries) {
      if (!object(entry) || Object.keys(entry).some(key => !['id', 'reviewDir', 'storeDir', 'config'].includes(key)) ||
          typeof entry.id !== 'string' || entry.id.length > 100 || !localId.test(entry.id) || this.#entries.has(entry.id) ||
          !['reviewDir', 'storeDir'].every(key => typeof entry[key] === 'string' && path.isAbsolute(entry[key])) ||
          (entry.config !== undefined && !object(entry.config))) {
        fail('inputInvalid', '扩展配置需要唯一 local.* ID、绝对 reviewDir/storeDir 路径及可选 config 对象。');
      }
      this.#entries.set(entry.id, structuredClone(entry));
    }
  }

  ids() { return [...this.#entries.keys()]; }

  async #hostLibrary() {
    return Promise.all([
      import(pathToFileURL(path.join(this.repoRoot, 'framework/dist/packages/registry/local-extensions.js')).href),
      import(pathToFileURL(path.join(this.repoRoot, 'framework/dist/packages/registry/storage.js')).href),
    ]);
  }

  async resolve(id) {
    const entry = this.#entries.get(id);
    if (!entry) fail('XHY_UNKNOWN_DOMAIN', `宿主未配置本地扩展：${id}`);
    const [{ readReviewedLocalExtension }, { internalPath, regularPath }] = await this.#hostLibrary();
    const storeDir = regularPath(entry.storeDir);
    // Read the current store-owned approval on every discovery/preparation. Never copy or create approvals.
    const trustFile = internalPath(storeDir, 'trusted-extensions.json');
    if (!fs.existsSync(trustFile)) fail('identityDenied', '扩展仓库缺少宿主管理的 trusted-extensions.json。');
    const { module, review } = readReviewedLocalExtension(entry.reviewDir, { trustFile });
    if (module.manifest.id !== id) fail('versionMismatch', '配置的扩展 ID 与评审包不一致。');
    if (module.manifest.requires.length || module.manifest.operations.some(op =>
      !['none', 'local'].includes(op.effect) || op.identityType !== 'none' || (op.resourceScopes ?? []).length ||
      (op.executor ?? 'isolated') !== 'isolated' || op.retryPolicy !== 'never')) {
      fail('identityDenied', 'DSH 扩展只接受无身份、无资源作用域、无平台服务且不重试的本地隔离操作。');
    }
    return { module, review, reviewDir: regularPath(entry.reviewDir), storeDir, config: structuredClone(entry.config ?? {}) };
  }

  async list() {
    return Promise.all(this.ids().map(async id => {
      try {
        const { module, review } = await this.resolve(id), m = module.manifest;
        return { id, moduleId: id, version: m.version, runtime: m.runtime.kind, executor: 'isolated',
          localExtension: true, status: 'reviewed', reviewDigest: review.reviewDigest,
          operations: m.operations.length, reads: m.operations.length, writes: 0, identityTypes: ['none'] };
      } catch (error) {
        return { id, moduleId: id, localExtension: true, status: 'unavailable', operations: 0, reads: 0, writes: 0,
          error: { code: error.code ?? 'XHY_EXTENSION_UNAVAILABLE', message: '扩展评审、当前批准或本地执行边界核验未通过。' } };
      }
    }));
  }

  async operations(id, filters) {
    const { module } = await this.resolve(id);
    return describeDomainOperations(id, module.manifest, filters);
  }

  async schema(id, operation) {
    const { module } = await this.resolve(id);
    return describeOperationSchema(id, operation, module.root, module.manifest);
  }
}
