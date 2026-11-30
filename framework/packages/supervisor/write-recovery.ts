import { digest, type Json } from '../protocol/json.js';
import { fail } from '../protocol/errors.js';
import { unresolvedEffects } from '../persistence/effects.js';
import type { Journal } from '../persistence/journal.js';
import { identityKey, type AssociationIdentity } from '../services/contracts.js';
import {
  assertWriteVerification,
  recordWriteVerification,
  verifyWriteTargets,
  writeVerificationReadProvider,
} from '../services/write-verification.js';
import { loadAssociationSession } from '../services/xhy-admin.js';
import type { TaskPlan } from './types.js';

/**
 * Read-only recovery for a frozen generic write verification. It only re-reads the exact
 * business target, never starts the worker and never dispatches a write request.
 */
export async function reconcileWriteVerification(plan: TaskPlan, journal: Journal) {
  const verificationPlan = plan.writeVerification;
  if (!verificationPlan) return 0;
  assertWriteVerification(verificationPlan);
  const identity: AssociationIdentity = plan.identity?.kind === 'association' ? plan.identity
    : fail('versionMismatch', '受核验写操作缺少协会身份。');
  const provider = writeVerificationReadProvider(verificationPlan, plan.services ?? []);
  const contractDigest = digest(verificationPlan.contract);
  const expectedTargets = verificationPlan.targets.map(target => target.id);
  let readRequests = 0;
  for (const effect of unresolvedEffects(journal.events)) {
    const prepared = journal.events.find(event => event.type === 'effect.prepared' &&
      (event.payload.intent as Record<string, Json> | undefined)?.effectKey === effect.effectKey);
    const intent = prepared?.payload.intent as Record<string, Json> | undefined;
    if (!intent || intent.verificationContractDigest !== contractDigest) continue;
    if (intent.taskId !== plan.taskId || intent.effectId !== effect.effectId ||
        intent.identityDigest !== identityKey(identity) ||
        intent.path !== verificationPlan.contract.write.path || intent.method !== verificationPlan.contract.write.method ||
        !Array.isArray(intent.verificationTargets) || digest(intent.verificationTargets) !== digest(expectedTargets)) {
      fail('journalCorrupt', '未决受核验写入与冻结契约、身份或目标不一致。', 'recovery');
    }
    const authorized = journal.events.filter(event => event.type === 'effect.authorized' && event.payload.effectKey === effect.effectKey);
    if (authorized.length > 1 || authorized.some(event => event.sequence <= prepared!.sequence ||
      event.payload.requestDigest !== intent.requestDigest || event.payload.attemptId !== intent.attemptId)) {
      fail('journalCorrupt', '受核验写入的派发授权与原意图不一致。', 'recovery');
    }
    if (!authorized.length) {
      // The broker durably records authorization before dispatch. Recovery holds the writer lock and has verified cleanup.
      const body = { effectId: effect.effectId, effectKey: effect.effectKey, outcome: 'not_sent', verification: 'not_run' };
      const receiptDigest = digest({ intent, ...body });
      if (effect.outcome === 'unknown' && effect.receiptDigest === prepared!.eventHash) {
        journal.append('effect.receipt', { receipt: { ...body, receiptDigest } });
      } else if (effect.outcome !== 'not_sent' || effect.receiptDigest !== receiptDigest) {
        fail('journalCorrupt', '无派发授权的受核验写入存在不匹配的回执。', 'recovery');
      }
      journal.append('effect.closed', { effectKey: effect.effectKey, receiptDigest });
      continue;
    }
    if (effect.outcome === 'rejected' || effect.verification === 'passed') {
      journal.append('effect.closed', { effectKey: effect.effectKey, receiptDigest: effect.receiptDigest });
      continue;
    }
    if (effect.outcome !== 'accepted' && effect.outcome !== 'unknown') continue;
    // A read observes the business state only. An unknown transport outcome stays unknown.
    const session = loadAssociationSession(provider, identity);
    const result = await verifyWriteTargets(verificationPlan, provider, session, AbortSignal.timeout(180_000));
    recordWriteVerification((type, payload) => journal.append(type, payload), effect, result,
      verificationPlan.contract.write.contractId);
    readRequests += result.readRequests;
  }
  return readRequests;
}
