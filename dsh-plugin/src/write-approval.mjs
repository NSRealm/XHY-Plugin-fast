// Host-issued one-time write approvals for DSH write submissions.
// The model can never mint an approval: the record is created only after the
// DeepSeek Harness approval callback reports a human `allowed-once` decision,
// and the framework recomputes every binding field from its frozen plan.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const toolCache = new Map();
const MAX_REASON_INPUT = 1200;

export function approvalRequiredError(domain, operation) {
  return Object.assign(
    new Error(`写操作 ${domain}.${operation} 必须在 DeepSeek Harness 对话中取得一次性授权；当前提交入口没有审批通道。`),
    { code: 'XHY_APPROVAL_REQUIRED' }
  );
}

export async function loadWriteApprovalTools(repoRoot) {
  const root = path.resolve(repoRoot);
  let pending = toolCache.get(root);
  if (!pending) {
    const file = path.join(root, 'framework', 'dist', 'packages', 'services', 'write-approvals.js');
    pending = import(pathToFileURL(file).href).catch(error => {
      toolCache.delete(root);
      throw Object.assign(new Error('框架尚未构建，无法绑定写入授权；请先执行 npm --prefix framework run build'), {
        code: 'XHY_FRAMEWORK_NOT_BUILT',
        cause: error,
      });
    });
    toolCache.set(root, pending);
  }
  return pending;
}

/** Recomputes the exact binding the framework will verify from its frozen plan. */
export async function buildOperationApprovalBinding({ repoRoot, submissionId, moduleId, version, packageDigest, operation, input, identity }) {
  const { operationWriteApprovalContext } = await loadWriteApprovalTools(repoRoot);
  return operationWriteApprovalContext(submissionId, { module: moduleId, version, packageDigest, operation }, input, identity ?? null);
}

/** Issues the durable approval record. Call only after the human decision is `allowed-once`. */
export async function issueOperationApproval({ repoRoot, directory, binding }) {
  const { issueWriteApproval } = await loadWriteApprovalTools(repoRoot);
  return issueWriteApproval(directory, binding);
}

function identityLabel(identity) {
  if (!identity || typeof identity !== 'object') return '无身份';
  if (identity.kind === 'association') {
    return `协会 ${identity.shId}（分支 ${identity.branchId ?? '0'}，管理员 ${identity.adminId ?? '未指定'}）`;
  }
  if (identity.kind === 'super') return `超管身份（范围 ${identity.scope ?? 'all'}${identity.shId ? `，协会 ${identity.shId}` : ''}）`;
  return String(identity.kind);
}

/** Human-readable approval reason. It describes the exact submission; the digest is the authority binding. */
export function writeApprovalReason({ domain, operation, version, identity, input, taskInputDigest }) {
  let summary;
  try { summary = JSON.stringify(input); }
  catch { summary = '"[无法序列化的输入]"'; }
  if (typeof summary !== 'string') summary = String(summary);
  if (summary.length > MAX_REASON_INPUT) summary = summary.slice(0, MAX_REASON_INPUT) + '…（已截断）';
  return [
    `允许在${identityLabel(identity)}执行写操作 ${domain}.${operation}（模块版本 ${version}）？`,
    `输入摘要 sha256：${taskInputDigest}`,
    `输入：${summary}`,
    '该任务会通过已安装模块调用协会后台写入接口，只执行一次且不自动重试；拒绝后不会提交任何写任务。',
  ].join('\n');
}
