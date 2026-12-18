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
  for (const raw of ['null', '[1]', 'false', '{', '{"order_id":"TEST"}', '{"mode":"date"}']) {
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
let rows: Array<typeof active> = [];
let writes = 0;
let unavailable = false;
const service = {
  from(table: string) {
    assert.equal(table, 'sync_jobs');
    let matches = rows;
    const query = {
      select() { return query; },
      eq(field: string, value: unknown) {
        matches = matches.filter(row => (field === 'payload->>mode'
          ? row.payload.mode : row[field as keyof typeof row]) === value);
        return query;
      },
      in(field: string, states: string[]) {
        assert.equal(field, 'status');
        matches = matches.filter(row => states.includes(row.status));
        return query;
      },
      limit() { return query; }, order() { return query; },
      maybeSingle() { return { data: matches[0] ?? null, error: unavailable ? new Error('read failed') : null }; },
      insert() { writes++; return query; },
      single() { return { data: { ...active, id: 'new' }, error: null }; },
    };
    return query;
  },
};
require.cache[require.resolve('../lib/service-supabase')] = { exports: { createServiceSupabase: () => service } } as NodeModule;
const { enqueueSyncJob } = require('../lib/sync-jobs') as typeof import('../lib/sync-jobs');

test('a later full cron tick joins the active chain in its workspace, even beyond the first page', async () => {
  writes = 0;
  for (const status of ['queued','running']) {
    rows = [{ ...active, status }];
    const res = await enqueueSyncJob(root);
    assert.equal(res.isDuplicate, true);
    assert.equal(res.job.id, active.id);
  }
  assert.equal(writes, 0);
  unavailable = true;
  try {
    await assert.rejects(enqueueSyncJob(root), /read failed/);
    assert.equal(writes, 0);
  } finally { unavailable = false; }
});

test('an active page does not block its successor, manual or date jobs, other workspaces or the next cycle', async () => {
  writes = 0;
  rows = [active];
  const changes: Partial<Parameters<typeof enqueueSyncJob>[0]>[] = [
    { workspaceId: other }, { mode: 'manual' }, { payload: { mode: 'date', date: '2026-12-18' } },
    { payload: { mode: 'full', after_id: 60000 } },
  ];
  for (const change of changes) assert.equal((await enqueueSyncJob({ ...root, ...change })).isDuplicate, false);
  for (const change of [{ status: 'success' }, { mode: 'manual' }, { job_name: 'meta_sync' },
    { payload: { mode: 'date', after_id: 57871 } }]) {
    rows = [{ ...active, ...change }];
    assert.equal((await enqueueSyncJob(root)).isDuplicate, false);
  }
  assert.equal(writes, 8);
});
