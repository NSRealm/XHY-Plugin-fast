import { digest } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';
import type { XhyAdminProvider } from './contracts.js';
import { executeAdminRequest, type AdminRequestInput, type AssociationSession } from './xhy-admin.js';

export const invoiceMarkPath = '/pay_notify/batchInvoice';
export const invoiceApprovalEnv = 'XHY_DSH_INVOICE_APPROVAL';

export interface InvoiceSelection {
  notifyId: string;
  outTradeNo: string;
  invoiceStatus: -1 | 0;
}

type InvoiceScope = Pick<AssociationSession, 'shId' | 'branchId' | 'adminId'>;

export interface InvoiceApprovalBinding {
  submissionId: string;
  value: string;
}

function approvalDigest(submissionId: string, expiresAt: string, scope: InvoiceScope, orders: readonly InvoiceSelection[]) {
  const selection = [...orders].sort((a, b) => a.notifyId < b.notifyId ? -1 : a.notifyId > b.notifyId ? 1 : 0);
  return digest([submissionId, expiresAt, [scope.shId, scope.branchId, scope.adminId],
    selection.map(order => [order.notifyId, order.outTradeNo, order.invoiceStatus])]);
}

/** Called by the trusted DSH host after it receives an allowed-once chat decision. */
export function bindInvoiceApproval(submissionId: string, scope: InvoiceScope, orders: readonly InvoiceSelection[]): string {
  const expiresAt = String(Date.now() + 300000);
  return expiresAt + '.' + approvalDigest(submissionId, expiresAt, scope, orders);
}

function approvalMatches(binding: InvoiceApprovalBinding | undefined, scope: InvoiceScope, orders: InvoiceSelection[]) {
  const match = binding?.value.match(/^([0-9]{13})\.([a-f0-9]{64})$/);
  return Boolean(binding && match?.[1] && Number(match[1]) >= Date.now() &&
    approvalDigest(binding.submissionId, match[1], scope, orders) === match[2]);
}

async function selectionMatches(provider: XhyAdminProvider, session: AssociationSession, orders: InvoiceSelection[], signal: AbortSignal) {
  for (const order of orders) {
    if (signal.aborted) return false;
    // Use the same exact-order query contract as the invoice module's preview.
    const result = await executeAdminRequest(provider, session, {
      method: 'json',
      path: '/pay_notify/orderList',
      params: {
        shId: session.shId, page: 1, size: 100, outTradeNo: order.outTradeNo, orderType: null,
        payStatus: null, invoiceStatus: '', subjectId: null, keyword: null, adminId: null,
        orderStatus: '', feeId: null, payType: '', checkStatus: '', invoiceTo: null,
        invoiceKeyword: null, startTime: '', endTime: '',
      },
    }, signal);
    const data = result.output?.data;
    if (result.status !== 'accepted' || !data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.list)) return false;
    const total = Number(data.total);
    if (!Number.isSafeInteger(total) || total < 1 || total > 100) return false;
    const matches = data.list.filter(row => row && typeof row === 'object' && !Array.isArray(row) && row.outTradeNo === order.outTradeNo);
    if (matches.length !== 1) return false;
    const row = matches[0] as Record<string, unknown>;
    const id = typeof row.id === 'string' || Number.isSafeInteger(row.id) ? String(row.id) : '';
    if (id !== order.notifyId || (row.shId != null && String(row.shId) !== session.shId) ||
        (session.branchId !== '0' && row.branchId != null && String(row.branchId) !== session.branchId) ||
        (row.payStatus !== 1 && row.payStatus !== '1') ||
        (row.invoiceStatus !== order.invoiceStatus && row.invoiceStatus !== String(order.invoiceStatus))) return false;
  }
  return !signal.aborted;
}

export async function checkInvoiceMark(
  provider: XhyAdminProvider, session: AssociationSession, request: AdminRequestInput, signal: AbortSignal,
  approval?: InvoiceApprovalBinding,
): Promise<{ blocked: string } | { approvedByUser: boolean }> {
  const orders = request.invoiceSelection;
  if (!orders || new Set(orders.map(order => order.notifyId)).size !== orders.length ||
      new Set(orders.map(order => order.outTradeNo)).size !== orders.length ||
      digest(request.params) !== digest({ shId: session.shId, notifyIds: orders.map(order => order.notifyId).sort().join(',') })) {
    fail('inputInvalid', '开票写入与预检订单范围不一致。', 'service');
  }
  const changed = { blocked: '发送前未能确认整批订单的支付状态、开票状态或归属，请重新预检。' };
  if (!await selectionMatches(provider, session, orders, signal)) return changed;
  if (approval && !approvalMatches(approval, session, orders)) {
    return { blocked: '订单范围、状态或授权有效期已变化，请重新预检并授权。' };
  }
  const requiresApproval = orders.some(order => order.invoiceStatus === -1);
  if (requiresApproval && !approval) {
    return { blocked: '本批订单需要在 DeepSeek Harness 对话中授权。请核对预检结果后重新发起。' };
  }
  return { approvedByUser: requiresApproval };
}
