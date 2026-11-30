// Native isolated handler for activity.registrations.note.{update,batch.update} (activity@2.0.2).
import {
  adminLedger,
  adminWrite,
  adminWriteWithReceipt,
  commitJsonReport,
  fail,
  findRegistrations,
  hash,
  inputHash,
  parseSelector,
  resolveAssociationIdentity,
} from '../../lib/admin-client.mjs';

const singleId = 'activity.registrations.note.update';
const batchId = 'activity.registrations.note.batch.update';
const ledgerNamespace = 'activity-registration-note';
const reportName = 'activity-registration-note-report.json';

async function findNotes(context, identity, plan, registrationIds) {
  const rows = await findRegistrations(context, identity, plan, registrationIds);
  return new Map([...rows].map(([registrationId, row]) => {
    if (plan.registrationId && row.activityId == null) fail('报名行缺少活动归属', 'SCOPE_MISMATCH');
    if (typeof row.adminNote !== 'string') fail('报名备注结构不符', 'SCOPE_MISMATCH');
    return [registrationId, row.adminNote];
  }));
}

function requireNote(notes, registrationId) {
  if (!notes.has(registrationId)) fail('指定活动和报名状态中找不到记录 ' + registrationId, 'SCOPE_MISMATCH');
  return notes.get(registrationId);
}

function noteSelection(plan) {
  return hash({ registrationId: plan.registrationId, expectedNote: plan.expectedNote, note: plan.note });
}

function completed(identity, plan, data) {
  return {
    schemaVersion: 1,
    capabilityId: singleId,
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: {
      activityId: plan.activityId,
      registrationId: plan.registrationId,
      verified: true,
      ...data,
    },
  };
}

/** Blocked or needsReview still commits a per-record report; the framework effect stays open when the outcome is unknown. */
async function failure(context, input, plan, identity, status, reason, details) {
  const report = {
    schemaVersion: 1,
    capabilityId: singleId,
    status,
    identity,
    inputSha256: inputHash(input),
    plan,
    reason,
    ...(details.observedAdminNote !== undefined ? { observedAdminNote: details.observedAdminNote } : {}),
    ...(details.writeOutcome ? { writeOutcome: details.writeOutcome } : {}),
    ...(details.verification ? { verification: details.verification } : {}),
  };
  const filename = details.reportStarted ? 'activity-registration-note-followup.json' : reportName;
  const { reportFile, reportSha256 } = await commitJsonReport(context, filename, report);
  return {
    schemaVersion: 1,
    capabilityId: singleId,
    status,
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: {
      activityId: plan.activityId,
      registrationId: plan.registrationId,
      verified: false,
      reason,
      ...(details.observedAdminNote !== undefined ? { observedAdminNote: details.observedAdminNote } : {}),
      ...(details.writeOutcome ? { writeOutcome: details.writeOutcome } : {}),
      ...(details.verification ? { verification: details.verification } : {}),
      reportFile,
      reportSha256,
    },
  };
}

async function runSingle(input, context) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const plan = { registrationStatus: 1, ...input.args };
  const registrationId = plan.registrationId;
  const selectionDigest = noteSelection(plan);
  let lockToken;
  try {
    // A host ledger lock makes the read-compare-write window exclusive across tasks. It is not a
    // permanent idempotency tombstone: the pre-read expected value remains the business guard.
    try {
      const acquired = await adminLedger(context, { action: 'acquire', namespace: ledgerNamespace, key: registrationId });
      lockToken = acquired && acquired.lockToken;
      if (typeof lockToken !== 'string' || !lockToken) fail('宿主账本未返回锁令牌', 'DEPENDENCY_UNAVAILABLE');
    } catch (error) {
      if (error && error.code === 'dependencyConflict') {
        return failure(context, input, plan, identity, 'blocked', '该报名备注正被其他任务修改，未发送写入。',
          { writeOutcome: 'not_sent', verification: 'not_run' });
      }
      throw error;
    }
    await adminLedger(context, { action: 'put', lockToken, entry: { status: 'pending', selectionDigest } });

    let phase = '写前核对';
    let writeReceipt;
    let observedAdminNote = null;
    try {
      const original = requireNote(await findNotes(context, identity, plan, [registrationId]), registrationId);
      if (original !== plan.expectedNote) fail('当前备注与预期原值不同：' + registrationId, 'READBACK_MISMATCH');
      if (original === plan.note) fail('目标备注已是当前值', 'INVALID_INPUT');

      phase = '发送写入';
      const response = await adminWriteWithReceipt(context, 'form', '/activity_user/updateNote', { shId: identity.shId, id: registrationId, note: plan.note });
      writeReceipt = response.receipt ?? { outcome: 'accepted', verification: 'not_run' };

      phase = '写后回读';
      const adminNote = requireNote(await findNotes(context, identity, plan, [registrationId]), registrationId);
      observedAdminNote = adminNote;
      if (adminNote !== plan.note) fail('报名备注写入后回查核验未通过', 'READBACK_MISMATCH');

      phase = '更新账本';
      await adminLedger(context, { action: 'put', lockToken, entry: { status: 'verified', selectionDigest, adminNote } });
      phase = '提交报告';
      const report = {
        schemaVersion: 1, capabilityId: singleId, status: 'verified', identity,
        inputSha256: inputHash(input), plan, after: { adminNote },
      };
      const { reportFile, reportSha256 } = await commitJsonReport(context, reportName, report);
      phase = '上报进度';
      await context.progress?.(1, 1);
      return completed(identity, plan, { reportFile, reportSha256 });
    } catch (error) {
      if (phase === '写前核对') {
        // No write was dispatched: keep the clear input/readback failure and allow a later retry.
        await adminLedger(context, { action: 'put', lockToken, entry: { status: 'not_sent', selectionDigest } }).catch(() => {});
        throw error;
      }
      const receipt = writeReceipt ?? error?.receipt;
      const writeOutcome = receipt && typeof receipt.outcome === 'string' ? receipt.outcome : 'unknown';
      const verification = receipt && typeof receipt.verification === 'string' ? receipt.verification : 'not_run';
      if (phase === '发送写入') {
        try { observedAdminNote = requireNote(await findNotes(context, identity, plan, [registrationId]), registrationId); } catch { /* no observation */ }
      }
      const safe = writeOutcome === 'not_sent' || writeOutcome === 'rejected';
      await adminLedger(context, {
        action: 'put', lockToken,
        entry: { status: safe ? 'not_sent' : 'needsReview', selectionDigest, observedAdminNote, writeOutcome, verification, phase },
      }).catch(() => {});
      return failure(context, input, plan, identity, safe ? 'blocked' : 'needsReview',
        safe ? '宿主未发送写入或平台明确拒绝，请核对当前备注后重试。' :
          writeOutcome === 'accepted' ? '写入已受理，' + phase + '失败，请核查原任务。' : '写入结果未知，需按原任务只读核验。',
        { writeOutcome, verification, observedAdminNote, reportStarted: phase === '提交报告' || phase === '上报进度' });
    }
  } finally {
    if (lockToken) {
      try { await adminLedger(context, { action: 'release', lockToken }); } catch { /* Broker also releases its handles at shutdown. */ }
    }
  }
}

async function runBatch(input, context) {
  const selector = parseSelector(input);
  const identity = await resolveAssociationIdentity(context, selector);
  const plan = { registrationStatus: 1, ...input.args };
  const registrationIds = plan.targets.map(target => target.registrationId);
  if (new Set(registrationIds).size !== registrationIds.length) fail('报名记录 ID 不能重复', 'INVALID_INPUT');

  const original = await findNotes(context, identity, plan, registrationIds);
  const writeIds = [];
  for (const target of plan.targets) {
    const before = requireNote(original, target.registrationId);
    if (before !== target.expectedNote) fail('当前备注与预期原值不同：' + target.registrationId, 'READBACK_MISMATCH');
    if (before !== plan.note) writeIds.push(target.registrationId);
  }
  if (!writeIds.length) fail('目标备注已是当前值', 'INVALID_INPUT');

  plan.writeIds = writeIds;
  await adminWrite(context, 'form', '/activity_user/batchUpdateNote', {
    shId: identity.shId, ids: writeIds.join(','), note: plan.note,
  });

  const notes = await findNotes(context, identity, plan, registrationIds);
  const registrations = registrationIds.map(registrationId => ({
    registrationId,
    adminNote: notes.get(registrationId) ?? null,
  }));
  if (!registrations.every(row => row.adminNote === plan.note)) {
    fail('报名备注批量写入后回查核验未通过', 'READBACK_MISMATCH');
  }

  const report = {
    schemaVersion: 1, capabilityId: batchId, status: 'verified', identity,
    inputSha256: inputHash(input), plan, after: { registrations },
  };
  const { reportFile, reportSha256 } = await commitJsonReport(context, reportName, report);
  await context.progress?.(1, 1);
  return {
    schemaVersion: 1,
    capabilityId: batchId,
    status: 'completed',
    effect: 'write',
    executionBoundary: 'isolated',
    writeTracking: 'framework-broker',
    identity,
    data: {
      activityId: plan.activityId,
      registrationIds,
      updatedCount: writeIds.length,
      verified: true,
      reportFile,
      reportSha256,
    },
  };
}

export const update = (input, _config, context = {}) => runSingle(input, context);
const batchUpdate = (input, _config, context = {}) => runBatch(input, context);
export { batchUpdate as 'batch-update' };
