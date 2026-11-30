import { digest, freezeJson, type Json } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';
import type { Receipt } from '../persistence/effects.js';
import { type BoundService, type ExecutionIdentity, type XhyAdminProvider } from './contracts.js';
import {
  lookupAdminEndpointEffect,
  WRITE_OPERATION_BINDINGS,
  WRITE_VERIFICATION_CONTRACTS,
  type ListRowVerificationContract,
  type VerificationParamSource,
} from './admin-endpoint-catalog.js';
import { executeAdminRequest, type AdminRequestInput, type AssociationSession } from './xhy-admin.js';

const positiveId = /^[1-9][0-9]{0,19}$/;
const forbiddenPointer = new Set(['__proto__', 'constructor', 'prototype']);

/** One frozen business target; the plan only allows one verified write target per task. */
export interface WriteVerificationTarget { id: string; expected: Record<string, Json> }

/**
 * Frozen at task submission from a host-selected contract. A worker cannot add, replace or
 * re-scope a target: the write request is checked against this object before every send, and
 * recovery re-reads exactly these targets without starting the worker or a write service.
 */
export interface WriteVerificationPlan {
  contract: ListRowVerificationContract;
  targets: WriteVerificationTarget[];
  /** Read request parameters resolved from the frozen task input; `shId` and paging are added at call time. */
  readBase: Record<string, Json>;
}

export interface WriteVerificationObservation {
  id: string;
  found: boolean;
  observed: Record<string, Json>;
  verified: boolean;
}

export interface WriteVerificationResult {
  targets: WriteVerificationObservation[];
  verification: 'not_run' | 'passed' | 'failed' | 'inconclusive';
  readRequests: number;
}

const ownObject = (value: Json | undefined): value is Record<string, Json> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function pointer(value: Json, path: string): Json | undefined {
  let current: Json | undefined = value;
  for (const key of path.split('.')) {
    if (forbiddenPointer.has(key)) return undefined;
    if (!ownObject(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

function scalar(value: Json | undefined): string | number | boolean | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  return undefined;
}

// Association APIs return IDs and numeric status codes as either decimal strings or JSON integers.
function decimalField(value: Json | undefined): string | undefined {
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) return value.replace(/^0+(?=\d)/, '');
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  return undefined;
}

function resolveParamSource(source: VerificationParamSource, input: Json, name: string): Json {
  if (Object.hasOwn(source, 'const')) return structuredClone(source.const as Json);
  const value = Object.hasOwn(source, 'inputPath') ? pointer(input, source.inputPath!) : undefined;
  if (value !== undefined) {
    digest(value); // Reject lossy or non-JSON values before freezing them into the plan.
    return structuredClone(value);
  }
  if (Object.hasOwn(source, 'default')) return structuredClone(source.default as Json);
  fail('inputInvalid', '写入回查缺少必需的任务输入字段：' + name);
}

/** Selects the verified write contract for one exact installed operation, if the host registered one. */
export function writeContractForOperation(module: string, version: string, operation: string): string | undefined {
  return WRITE_OPERATION_BINDINGS.get(`${module}@${version}.${operation}`);
}

export function resolveWriteVerification(contractId: string, input: Json): WriteVerificationPlan {
  const contract = WRITE_VERIFICATION_CONTRACTS.get(contractId);
  if (!contract) fail('dependencyUnavailable', '未登记的受核验写契约。');
  if (lookupAdminEndpointEffect(contract.write.method, contract.write.path) !== 'write' ||
      lookupAdminEndpointEffect(contract.read.method, contract.read.path) !== 'read') {
    fail('dependencyUnavailable', '受核验写契约的端点未按已核验读写效果登记。');
  }
  const id = pointer(input, contract.verification.target.inputPath);
  if (typeof id !== 'string' || !positiveId.test(id)) fail('inputInvalid', '受核验写操作需要合法的业务目标 ID。');
  const expected: Record<string, Json> = {};
  for (const assertion of contract.verification.assertions) {
    const value = pointer(input, assertion.inputPath);
    const normalized = scalar(value);
    if (normalized === undefined) fail('inputInvalid', '写入回查断言缺少可比较的任务输入：' + assertion.rowField);
    if (Object.hasOwn(expected, assertion.rowField)) fail('inputInvalid', '写入回查断言字段重复。');
    expected[assertion.rowField] = normalized;
  }
  const readBase: Record<string, Json> = {};
  for (const [name, source] of Object.entries(contract.verification.readParams)) {
    if (name === 'shId') fail('dependencyUnavailable', '写入回查参数不能覆盖协会标识。');
    readBase[name] = resolveParamSource(source, input, name);
  }
  return freezeJson({ contract: structuredClone(contract), targets: [{ id, expected }], readBase } as WriteVerificationPlan);
}

/** Rejects a tampered plan whose frozen contract no longer matches the compiled catalog. */
export function assertWriteVerification(plan: WriteVerificationPlan) {
  const current = WRITE_VERIFICATION_CONTRACTS.get(plan.contract.write.contractId);
  if (!current || digest(current) !== digest(plan.contract)) fail('versionMismatch', '受核验写契约与当前框架登记不一致。');
  if (!Array.isArray(plan.targets) || plan.targets.length !== 1) fail('versionMismatch', '受核验写目标数量不符。');
  const target = plan.targets[0]!;
  if (!ownObject(target as unknown as Json) || !positiveId.test(target.id) || !ownObject(target.expected)) fail('versionMismatch', '受核验写目标无效。');
  const assertionFields = current.verification.assertions.map(assertion => assertion.rowField).sort();
  if (Object.keys(target.expected).sort().join(',') !== assertionFields.join(',')) fail('versionMismatch', '受核验写断言字段不符。');
  for (const value of Object.values(target.expected)) if (scalar(value) === undefined) fail('versionMismatch', '受核验写断言值无效。');
  if (!ownObject(plan.readBase) || Object.hasOwn(plan.readBase, 'shId')) fail('versionMismatch', '受核验写只读参数无效。');
  const readParamNames = Object.keys(current.verification.readParams).sort();
  if (Object.keys(plan.readBase).sort().join(',') !== readParamNames.join(',')) fail('versionMismatch', '受核验写只读参数与契约不符。');
}

/** The same controlled association provider must grant both the write and its read-back. */
export function writeVerificationReadProvider(plan: WriteVerificationPlan, services: BoundService[]): XhyAdminProvider {
  const write = services.find(service => service.interface === 'xhy.admin.write/v1' && service.effect === 'externalWrite');
  const read = services.find(service => service.interface === 'xhy.admin.read/v1' && service.effect === 'externalRead');
  if (!write || read?.provider.kind !== 'xhy-admin' || digest(write.provider) !== digest(read.provider)) {
    fail('dependencyUnavailable', '受核验写操作需要同一受控协会提供者的写入与只读服务。');
  }
  assertWriteVerification(plan);
  return read.provider;
}

/** Checks the actual write request against the frozen target and assertion values before dispatch. */
export function checkVerificationWriteRequest(plan: WriteVerificationPlan, request: AdminRequestInput, identity: ExecutionIdentity) {
  if (identity.kind !== 'association') fail('identityDenied', '受核验写操作需要协会身份。');
  const { write, verification } = plan.contract;
  if (request.method !== write.method || request.path !== write.path) fail('identityDenied', '受核验写请求的端点与冻结契约不一致。');
  if (!ownObject(request.params as Json) || Array.isArray(request.params)) fail('identityDenied', '受核验写请求参数结构无效。');
  const params = request.params as Record<string, Json>;
  if (String(params.shId) !== identity.shId) fail('identityDenied', '受核验写请求的协会与冻结身份不一致。');
  if (params.branchId !== undefined && String(params.branchId) !== (identity.branchId ?? '0')) {
    fail('identityDenied', '受核验写请求的分支与冻结身份不一致。');
  }
  const target = plan.targets[0]!;
  if (!Object.hasOwn(params, verification.target.writeParam) ||
      decimalField(params[verification.target.writeParam]) !== target.id) {
    fail('identityDenied', '受核验写请求的目标与冻结任务不一致。');
  }
  for (const assertion of verification.assertions) {
    if (!assertion.writeField) continue;
    if (!Object.hasOwn(params, assertion.writeField) ||
        params[assertion.writeField] !== target.expected[assertion.rowField]) {
      fail('identityDenied', '受核验写请求的断言值不是已冻结的任务输入。');
    }
  }
}

function valueAt(value: Json, path: string): Json | undefined {
  const keys = path.split('.');
  if (keys[0] !== 'data' || keys.length < 2) fail('versionMismatch', '写入回查响应路径无效。');
  let current: Json | undefined = value;
  for (const key of keys) {
    if (forbiddenPointer.has(key) || !ownObject(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

/**
 * Read-only business verification used both right after an accepted write and by recovery.
 * Never sends a write, never starts a worker, and only uses the frozen read contract and target.
 */
export async function verifyWriteTargets(plan: WriteVerificationPlan, provider: XhyAdminProvider, session: AssociationSession,
  signal: AbortSignal): Promise<WriteVerificationResult> {
  const { verification, read } = plan.contract;
  const { pageParam, sizeParam, size, itemsPath, totalPath, maxPages } = verification.paging;
  const target = plan.targets[0]!;
  let readRequests = 0, pageTotal: number | undefined;
  for (let page = 1; maxPages === undefined || page <= maxPages; page++) {
    if (signal.aborted) break;
    const params = { ...plan.readBase, shId: session.shId, [pageParam]: page, [sizeParam]: size };
    readRequests++;
    const result = await executeAdminRequest(provider, session, { method: read.method, path: read.path, params }, signal, 'read');
    const output = result.output as Json | undefined;
    if (result.status !== 'accepted' || output === undefined) break;
    const items = valueAt(output, itemsPath), total = valueAt(output, totalPath);
    const totalNumber = Number(decimalField(total));
    if (!Array.isArray(items) || !Number.isSafeInteger(totalNumber) ||
        items.length > Math.min(size, totalNumber - (page - 1) * size)) break;
    if (pageTotal !== undefined && pageTotal !== totalNumber) break;
    pageTotal = totalNumber;
    const matches = items.filter((row): row is Record<string, Json> => ownObject(row) && decimalField(row[verification.target.rowField]) === target.id);
    if (matches.length > 1) break;
    const row = matches[0];
    if (row) {
      const observed: Record<string, Json> = {};
      let verified = true;
      for (const assertion of verification.assertions) {
        const value = scalar(row[assertion.rowField]);
        observed[assertion.rowField] = value === undefined ? null : value;
        if (value === undefined || value !== target.expected[assertion.rowField]) verified = false;
      }
      for (const field of verification.rowScope ?? []) {
        const expected = decimalField(plan.readBase[field]);
        observed[field] = scalar(row[field]) ?? null;
        if (expected === undefined || decimalField(row[field]) !== expected) verified = false;
      }
      const foreignAssociation = row.shId != null && String(row.shId) !== session.shId;
      const foreignBranch = session.branchId !== '0' && row.branchId != null && String(row.branchId) !== session.branchId;
      if (foreignAssociation || foreignBranch) verified = false;
      const observation: WriteVerificationObservation = { id: target.id, found: true, observed, verified };
      return { targets: [observation], verification: verified ? 'passed' : 'failed', readRequests };
    }
    if (page * size >= totalNumber || items.length !== size) break;
  }
  const notFound: WriteVerificationObservation = { id: target.id, found: false, observed: {}, verified: false };
  return { targets: [notFound], verification: readRequests ? 'inconclusive' : 'not_run', readRequests };
}

export function recordWriteVerification(record: (type: string, payload: Record<string, Json>) => void, previous: Receipt,
  result: WriteVerificationResult, contractId: string) {
  const { receiptDigest: sourceReceiptDigest, ...previousBody } = previous;
  const body = { ...previousBody, verification: result.verification };
  const receipt = { ...body, receiptDigest: digest({ body, sourceReceiptDigest, evidence: result }) };
  record('effect.verified', { receipt, sourceReceiptDigest, evidence: result as unknown as Json, contractId });
  if (result.verification === 'passed') record('effect.closed', { effectKey: receipt.effectKey, receiptDigest: receipt.receiptDigest });
  return receipt.receiptDigest;
}
