import type { SyncJobRecord } from './sync-jobs';

function parseOptionalPositiveInt(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return null;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

export function buildNextScalevSyncJobPayload(
  job: SyncJobRecord,
  resultSummary: Record<string, any> | null | undefined,
): Record<string, unknown> | null {
  if (job.job_name !== 'scalev_sync') return null;

  const currentPayload = job.payload || {};
  if (currentPayload.mode !== undefined && currentPayload.mode !== '' && currentPayload.mode !== 'full') return null;
  if (resultSummary?.has_more !== true) return null;

  const nextAfterId = parseOptionalPositiveInt(resultSummary?.next_after_id);
  if (!nextAfterId || nextAfterId <= (parseOptionalPositiveInt(currentPayload.after_id) ?? 0)) return null;

  return {
    ...currentPayload,
    mode: 'full',
    after_id: nextAfterId,
  };
}
