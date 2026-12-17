import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
function stub(path: string, exports: object) {
  require.cache[require.resolve(path)] = { exports } as NodeModule;
}

type Fault = 'timeout' | 'log' | 'receipt' | 'http' | 'reserve' | 'reconcile' | 'warning' | 'none';
const input = { workspaceId: 'example', sourceKey: 'shop', batchId: 7, selectedOrderIds: [23], shipmentDate: '2026-12-17' };
function fixture(fault: Fault) {
  const results: boolean[] = [];
  let reserved = false;
  let uploads = 0;
  const svc = {
    from(table: string) {
      const filters = new Map();
      return {
        select() { return this; },
        eq(k: string, v: unknown) { filters.set(k, v); return this; },
        single() {
          assert.equal(filters.get('workspace_id'), 'example');
          if (table === 'marketplace_intake_batches') return { data: { id: 7, source_key: 'shop', business_id: 8 } };
          assert.equal(table, 'scalev_webhook_businesses');
          return { data: { id: 8, business_code: 'DEMO', api_key: 'mock' } };
        },
        insert() {
          assert.equal(table, 'scalev_sync_log');
          return { error: fault === 'log' ? new Error('logging failed') : null };
        },
      };
    },
    rpc(name: string, args: Record<string, unknown>) {
      assert.equal(args.p_workspace, input.workspaceId);
      assert.equal(args.p_batch, input.batchId);
      if (name === 'claim_marketplace_scalev_dispatch') {
        assert.equal(args.p_business, 8);
        assert.equal(args.p_source, 'shop');
        if (fault === 'reserve') return { error: { code: 'unavailable' } };
        if (reserved) return { error: { code: '23505' } };
        reserved = true;
        return { data: 'attempt' };
      }
      assert.equal(name, 'finish_marketplace_scalev_dispatch');
      assert.equal(args.p_attempt, 'attempt');
      results.push(Boolean(args.p_accepted));
      return fault === 'receipt' ? { error: { code: 'unavailable' } } : { data: true };
    },
  };
  stub('../lib/service-supabase', { createServiceSupabase: () => svc });
  stub('../lib/marketplace-intake-scalev-export', {
    SCALEV_OPS_CSV_HEADERS: [],
    buildScalevOpsProjectionForBatch: async (query: typeof input) => {
      assert.deepEqual(query.selectedOrderIds, [23]);
      return { rows: [{ external_id: 'S01' }], csv: 'mock', warnings: fault === 'warning' ? [{ message: 'missing' }] : [] };
    },
  });
  stub('../lib/marketplace-intake-scalev-reconcile', {
    reconcileMarketplaceIntakeBatchScalevIdentity: async () => {
      if (fault === 'reconcile') throw new Error('offline');
      return {};
    },
  });
  const fetch = async (_url: unknown, init?: RequestInit) => {
    assert.ok(reserved);
    assert.equal(init?.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal);
    uploads++;
    if (fault === 'timeout') throw new DOMException('mock', 'TimeoutError');
    return Response.json({}, { status: fault === 'http' ? 502 : 200 });
  };
  delete require.cache[require.resolve('../lib/marketplace-intake-scalev-send')];
  const { sendMarketplaceIntakeBatchToScalev: send } = require('../lib/marketplace-intake-scalev-send') as typeof import('../lib/marketplace-intake-scalev-send');
  return { send, fetch, results, uploads: () => uploads };
}

for (const fault of ['timeout', 'http', 'log', 'receipt', 'reconcile', 'none'] as const) {
  test('ScaleV sender never submits twice after ' + fault, async t => {
    const run = fixture(fault);
    t.mock.method(globalThis, 'fetch', run.fetch);
    if (fault === 'timeout' || fault === 'http') {
      await assert.rejects(run.send(input), /belum pasti/);
      assert.deepEqual(run.results, [false]);
    } else {
      const result = await run.send(input);
      assert.equal(Boolean(result.recordingWarning), fault === 'log' || fault === 'receipt');
      assert.equal(Boolean(result.reconcileError), fault === 'receipt' || fault === 'reconcile');
      assert.deepEqual(run.results, [true]);
    }
    await assert.rejects(run.send(input), /sudah diproses/);
    assert.equal(run.uploads(), 1);
  });
}

test('ScaleV sender checks selection and source before allowing a single concurrent upload', async t => {
  const run = fixture('none');
  t.mock.method(globalThis, 'fetch', run.fetch);
  await assert.rejects(run.send({ ...input, sourceKey: 'other' }), /Sumber batch/);
  await assert.rejects(run.send({ ...input, selectedOrderIds: [] }), /Pilihan/);
  assert.equal(run.uploads(), 0);
  const calls = await Promise.allSettled([run.send(input), run.send(input)]);
  assert.equal(calls.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(run.uploads(), 1);
});

for (const fault of ['warning', 'reserve'] as const) {
  test('No ScaleV upload on ' + fault, async t => {
    const run = fixture(fault);
    t.mock.method(globalThis, 'fetch', run.fetch);
    await assert.rejects(run.send(input), /warning|reservasi/);
    assert.equal(run.uploads(), 0);
    assert.deepEqual(run.results, []);
  });
}
