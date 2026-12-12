export function isHostApproved(decision) {
  if (decision === 'allowed-once' || decision === 'allowed-always') return true;
  if (decision && typeof decision === 'object') {
    return decision.decision === 'allowed-once' || decision.decision === 'allowed-always';
  }
  return false;
}
