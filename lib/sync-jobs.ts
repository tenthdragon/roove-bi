import { buildNextScalevSyncJobPayload } from './scalev-sync-job-payload';
import type { SyncJobExecutionResult } from './sync-job-runners';
import { createServiceSupabase } from './service-supabase';

export const SYNC_JOB_NAMES = [
  'daily_ads_sync',
  'meta_sync',
  'financial_sync',
  'warehouse_sync',
  'scalev_sync',
] as const;

export type SyncJobName = typeof SYNC_JOB_NAMES[number];
export type SyncJobTerminalStatus = 'success' | 'partial' | 'failed';
export type SyncJobStatus = 'queued' | 'running' | SyncJobTerminalStatus | 'canceled';

export type SyncJobRecord = {
  id: string;
  workspace_id: string;
  job_name: SyncJobName;
  route: string;
  mode: string;
  status: SyncJobStatus;
  payload: Record<string, unknown>;
  request_id: string | null;
  dedupe_key: string | null;
  requested_by: string | null;
  requested_by_name: string | null;
  attempt_count: number;
  max_attempts: number;
  priority: number;
  available_at: string;
  started_at: string | null;
  completed_at: string | null;
  locked_at: string | null;
  locked_by: string | null;
  duration_ms: number | null;
  rows_processed: number | null;
  result_summary: Record<string, unknown>;
  error_message: string | null;
  created_at: string;
  updated_at: string;
};

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

type EnqueueSyncJobInput = {
  workspaceId: string;
  jobName: SyncJobName;
  route: string;
  mode: string;
  payload?: Record<string, JsonValue>;
  dedupeKey?: string;
  requestedBy?: string | null;
  requestedByName?: string | null;
  requestId?: string | null;
  maxAttempts?: number;
  priority?: number;
  availableAt?: string;
};

type FinalizeSyncJobInput = {
  job: SyncJobRecord;
  status: SyncJobTerminalStatus;
  resultSummary?: Record<string, JsonValue>;
  errorMessage?: string | null;
  rowsProcessed?: number | null;
  durationMs?: number | null;
};

function normalizeJob(row: any): SyncJobRecord {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    job_name: row.job_name,
    route: row.route,
    mode: row.mode,
    status: row.status,
    payload: row.payload || {},
    request_id: row.request_id ?? null,
    dedupe_key: row.dedupe_key ?? null,
    requested_by: row.requested_by ?? null,
    requested_by_name: row.requested_by_name ?? null,
    attempt_count: Number(row.attempt_count || 0),
    max_attempts: Number(row.max_attempts || 0),
    priority: Number(row.priority || 0),
    available_at: row.available_at,
    started_at: row.started_at ?? null,
    completed_at: row.completed_at ?? null,
    locked_at: row.locked_at ?? null,
    locked_by: row.locked_by ?? null,
    duration_ms: row.duration_ms ?? null,
    rows_processed: row.rows_processed ?? null,
    result_summary: row.result_summary || {},
    error_message: row.error_message ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function isUniqueViolation(error: any) {
  return error?.code === '23505';
}

function stableSortObject(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(stableSortObject);
  }

  if (value && typeof value === 'object') {
    return Object.keys(value)
      .sort()
      .reduce<Record<string, JsonValue>>((acc, key) => {
        acc[key] = stableSortObject((value as Record<string, JsonValue>)[key]);
        return acc;
      }, {});
  }

  return value;
}

export function createSyncJobDedupeKey(
  jobName: SyncJobName,
  mode: string,
  payload: Record<string, JsonValue> = {}
) {
  return `${jobName}:${mode}:${JSON.stringify(stableSortObject(payload))}`;
}

export async function enqueueSyncJob(input: EnqueueSyncJobInput) {
  const svc = createServiceSupabase();
  const mode = input.payload?.mode;
  if (input.jobName === 'scalev_sync' && input.mode === 'cron' &&
      (mode === 'full' || mode === '' || mode === undefined)) {
    if (input.payload?.after_id != null) throw new Error('Use atomic ScaleV page handoff');
    const payload = { ...input.payload, mode: 'full' };
    const { data, error } = await svc.rpc('start_scalev_sync_cycle', {
      p_workspace: input.workspaceId, p_request: input.requestId ?? null, p_payload: payload,
      p_key: createSyncJobDedupeKey(input.jobName, input.mode, payload),
      p_priority: input.priority ?? 20, p_attempts: input.maxAttempts ?? 3,
    });
    if (error) throw error;
    if (!data?.job?.id || data.job.workspace_id !== input.workspaceId) throw new Error('Invalid ScaleV cycle');
    return { job: normalizeJob(data.job), isDuplicate: data.duplicate === true };
  }
  const insertPayload = {
    workspace_id: input.workspaceId,
    job_name: input.jobName,
    route: input.route,
    mode: input.mode,
    payload: input.payload || {},
    dedupe_key: input.dedupeKey || null,
    requested_by: input.requestedBy || null,
    requested_by_name: input.requestedByName || null,
    request_id: input.requestId || null,
    max_attempts: input.maxAttempts ?? 3,
    priority: input.priority ?? 100,
    available_at: input.availableAt || new Date().toISOString(),
  };

  const { data, error } = await svc
    .from('sync_jobs')
    .insert(insertPayload)
    .select('*')
    .single();

  if (!error && data) {
    return { job: normalizeJob(data), isDuplicate: false };
  }

  if (input.dedupeKey && isUniqueViolation(error)) {
    const { data: existing, error: existingError } = await svc
      .from('sync_jobs')
      .select('*')
      .eq('workspace_id', input.workspaceId)
      .eq('dedupe_key', input.dedupeKey)
      .in('status', ['queued', 'running'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (existingError) throw existingError;
    if (existing) {
      return { job: normalizeJob(existing), isDuplicate: true };
    }
  }

  if (error) throw error;
  throw new Error('Failed to enqueue sync job.');
}

export async function claimNextSyncJob(workerId: string) {
  const svc = createServiceSupabase();
  const { data, error } = await svc.rpc('claim_next_sync_job', {
    p_worker_id: workerId,
  });

  if (error) throw error;

  const row = Array.isArray(data) ? data[0] : data;
  return row ? normalizeJob(row) : null;
}

export async function requeueStaleSyncJobs(staleAfterMinutes = 30) {
  const svc = createServiceSupabase();
  const { data, error } = await svc.rpc('requeue_stale_sync_jobs', {
    p_stale_after_minutes: staleAfterMinutes,
  });

  if (error) throw error;
  return Number(data || 0);
}

export async function finishClaimedJob(job: SyncJobRecord, result: SyncJobExecutionResult, durationMs: number) {
  if (job.job_name !== 'scalev_sync') {
    await finalizeSyncJob({ job, ...result, durationMs });
    return;
  }
  const next = buildNextScalevSyncJobPayload(job, result.resultSummary);
  if (result.resultSummary.has_more === true && !next) throw new Error('Invalid ScaleV continuation');
  const { data, error } = await createServiceSupabase().rpc('finish_scalev_sync_page', {
    p_workspace: job.workspace_id, p_job: job.id, p_worker: job.locked_by, p_attempt: job.attempt_count,
    p_status: result.status, p_rows: result.rowsProcessed, p_duration: durationMs,
    p_result: next ? { ...result.resultSummary, follow_up_job_enqueued: true } : result.resultSummary,
    p_next_key: next && createSyncJobDedupeKey(job.job_name, job.mode, next as Record<string, JsonValue>),
  });
  if (error) throw error;
  if (data !== true) throw new Error('ScaleV claim lost');
}

export function createScalevLeaseCheck(job: SyncJobRecord) {
  let renewed = 0;
  return async () => {
    if (Date.now() - renewed < 20_000) return;
    const started = Date.now();
    const { data, error } = await createServiceSupabase().from('sync_jobs')
      .update({ locked_at: new Date(started).toISOString() })
      .eq('workspace_id', job.workspace_id).eq('id', job.id).eq('status', 'running')
      .eq('locked_by', job.locked_by).eq('attempt_count', job.attempt_count).select('id').maybeSingle();
    if (error) throw error;
    if (data?.id !== job.id) throw new Error('ScaleV claim lost');
    renewed = started;
  };
}

async function finalizeSyncJob(input: FinalizeSyncJobInput) {
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('sync_jobs')
    .update({
      status: input.status,
      result_summary: input.resultSummary || {},
      error_message: input.errorMessage || null,
      rows_processed: input.rowsProcessed ?? null,
      duration_ms: input.durationMs ?? null,
      completed_at: new Date().toISOString(),
      locked_at: null,
      locked_by: null,
    })
    .eq('id', input.job.id).eq('workspace_id', input.job.workspace_id)
    .eq('status', 'running').eq('attempt_count', input.job.attempt_count)
    .eq('locked_by', input.job.locked_by)
    .select('*')
    .single();

  if (error) throw error;
  return normalizeJob(data);
}

export async function failSyncJob(job: SyncJobRecord, errorMessage: string, durationMs?: number | null) {
  return finalizeSyncJob({
    job,
    status: 'failed',
    errorMessage,
    durationMs,
  });
}

export async function getRecentSyncJobs(workspaceId: string, limit = 50) {
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('sync_jobs')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw error;
  return (data || []).map(normalizeJob);
}
