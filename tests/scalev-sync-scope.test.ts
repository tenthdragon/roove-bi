import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import type { SyncJobRecord } from '../lib/sync-jobs';
import { buildNextScalevSyncJobPayload } from '../lib/scalev-sync-job-payload';
import { parseScalevCursor, parseScalevRequest, parseScalevTarget } from '../lib/scalev-sync-selection';

const require = createRequire(import.meta.url);
const workspace = '00000000-0000-4000-8000-000000000071';
const other = '00000000-0000-4000-8000-000000000072';
const root = { workspaceId: workspace, jobName: 'scalev_sync', mode: 'cron', payload: { mode: 'full' },
  route: '/api/scalev-sync', dedupeKey: 'root' } as const;
const nextJob = (payload: Record<string, unknown>) => ({ job_name: 'scalev_sync', payload } as SyncJobRecord);

test('targeted sync must not silently fall back to a full scan', () => {
  for (const args of [
    ['repair'], ['order_id', null, []], ['order_id', null, ['  ']], ['order_id', null, ['TEST', 123]],
    ['date'], ['date', '2026-02-29'], ['date', '2026-2-10'], ['repair', '2025-13-31'],
    ['repair', '2026-12-18', ['TEST']], ['other'], ['full', '2026-12-18'], [undefined, null, ['TEST']],
  ]) assert.throws(() => parseScalevTarget(args[0], args[1], args[2]), /ScaleV/);
  assert.equal(parseScalevTarget('repair', null, ['TEST']).syncMode, 'repair');
  assert.equal(parseScalevTarget('date', '2024-02-29').targetDate, '2024-02-29');
  assert.equal(parseScalevTarget().syncMode, 'full');
});

test('malformed JSON and unsupported targets cannot start a full sync', () => {
  for (const raw of ['null', '{"date":null}', '{"order_ids":null}', '[1]', 'false', '{', '{"order_id":"TEST"}', '{"mode":"date"}']) {
    assert.throws(() => parseScalevRequest(raw));
  }
  for (const raw of ['', '{}', '{"mode":"full"}']) assert.equal(parseScalevRequest(raw).syncMode, 'full');
  assert.deepEqual(parseScalevRequest('{"mode":"order_id","order_ids":["TEST"]}').targetOrderIds, ['TEST']);
});

test('an invalid queued cursor cannot silently restart a scan', () => {
  for (const cursor of [true, -1, 1.5, '1e2', '', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => parseScalevCursor(cursor));
  }
  assert.equal(parseScalevCursor('110'), 110);
  assert.equal(parseScalevCursor(0), null);
});

test('implicit full jobs advance and invalid, backward or repeated cursors cannot loop', () => {
  const next = (mode: string, cursor: unknown) => buildNextScalevSyncJobPayload(
    nextJob({ mode, after_id: 10 }), { has_more: true, next_after_id: cursor },
  );
  assert.deepEqual(next('', 11), { mode: 'full', after_id: 11 });
  for (const cursor of [9,10,11.5,true,null,Number.MAX_SAFE_INTEGER+1]) {
    assert.equal(next('full', cursor), null);
  }
});

const active = { id: 'prior-page', workspace_id: workspace, job_name: 'scalev_sync', mode: 'cron',
  payload: { mode: 'full', after_id: 57871 }, status: 'running', dedupe_key: 'prior' };
const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
let writes = 0;
let unavailable = false;
let owned = true;
const service = {
  rpc(name: string, args: Record<string, unknown>) {
    calls.push({ name, args });
    if (unavailable) return { error: new Error('read failed') };
    if (name === 'finish_scalev_sync_page') return { data: owned };
    return { data: { job: active, duplicate: true } };
  },
  from(table: string) {
    assert.equal(table, 'sync_jobs');
    const query = {
      select() { return query; },
      insert() { writes++; return query; },
      single() { return { data: { ...active, id: 'new' }, error: null }; },
    };
    return query;
  },
};
require.cache[require.resolve('../lib/service-supabase')] = { exports: { createServiceSupabase: () => service } } as NodeModule;
const { enqueueSyncJob, finishClaimedJob } = require('../lib/sync-jobs') as typeof import('../lib/sync-jobs');

test('all scheduled full roots use atomic admission and cannot fall back to an unsafe insert', async () => {
  const roots: Record<string, string>[] = [{ mode:'full' }, { mode:'' }, {}];
  for (const payload of roots) {
    const res = await enqueueSyncJob({ ...root, payload });
    assert.equal(res.isDuplicate, true);
    assert.equal(res.job.id, active.id);
    assert.equal(calls.at(-1)?.name, 'start_scalev_sync_cycle');
    assert.equal(calls.at(-1)?.args.p_workspace, workspace);
    assert.deepEqual(calls.at(-1)?.args.p_payload, { mode: 'full' });
  }
  unavailable = true;
  try {
    await assert.rejects(enqueueSyncJob(root), /read failed/);
    await assert.rejects(enqueueSyncJob({ ...root, payload:active.payload }), /atomic/);
    assert.equal(writes, 0);
  } finally { unavailable = false; }
});

test('manual and date jobs remain independent', async () => {
  writes = 0;
  await enqueueSyncJob({ ...root, workspaceId: other, mode: 'manual' });
  await enqueueSyncJob({ ...root, payload: { mode: 'date', date: '2026-12-18' } });
  assert.equal(writes, 2);
});

test('an all-404 page hands off with worker and attempt, stale and backward transitions fail closed', async () => {
  const job = { ...nextJob(active.payload), ...active, job_name: 'scalev_sync', status: 'running',
    locked_by: 'web', attempt_count: 2 } satisfies SyncJobRecord;
  const result = { status: 'failed' as const, rowsProcessed: 100,
    resultSummary: { has_more: true, next_after_id: 60000, orders_errored: 100 } };
  await finishClaimedJob(job, result, 2000);
  const last = calls.at(-1)!;
  assert.equal(last.name, 'finish_scalev_sync_page');
  assert.equal(last.args.p_worker, 'web');
  assert.equal(last.args.p_attempt, 2);
  assert.match(String(last.args.p_next_key), /60000/);
  owned = false;
  try { await assert.rejects(finishClaimedJob(job, result, 100), /claim lost/); }
  finally { owned = true; }
  result.resultSummary.next_after_id = 1;
  await assert.rejects(finishClaimedJob(job, result, 100), /continuation/);
});
