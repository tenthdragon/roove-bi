import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { warehouseHarness, WORKSPACE as W, OTHER_WORKSPACE as B } from './helpers/warehouse-actions-harness';
import { requireExplicitWorkspaceId } from '../lib/workspace-scope';

// Exercise the CLI entry point with in-memory orders, no dotenv, network or real service client.
const source = readFileSync(new URL('../scripts/ops/backfill-scalev-missing-cs-manual.ts', import.meta.url), 'utf8');
const program = transpileModule(source.slice(0, source.lastIndexOf('main().catch(')), {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
}).outputText;

function fixture(overrides: Record<string, unknown> = {}) {
  const order = { id: 42, order_id: '260502-X', status: 'shipped', shipped_time: '2026-05-02T02:00:00Z',
    store: { name: 'Sample' }, orderlines: [{ product_name: 'Alpha', quantity: 1 }] };
  const business = { id: 1, business_code: 'RLB', workspace_id: W, is_active: true, api_key: 'local' };
  const h = warehouseHarness({
    workspaces: [{ id: W, slug: 'sample' }],
    scalev_webhook_businesses: [business, { ...business, id: 2, workspace_id: B, api_key: 'foreign' }],
    scalev_store_channels: [], scalev_sync_log: [],
    tax_rates: [{ workspace_id: B, name: 'PPN', rate: 99 }, { workspace_id: W, name: 'PPN', rate: 11 }],
    brands: [{ workspace_id: B, name: 'Other tenant', keywords: 'alpha', is_active: true },
      { workspace_id: W, name: 'Alpha', keywords: 'alpha', is_active: true }],
    scalev_orders: [{ id: 8, workspace_id: B, business_code: 'RLB', order_id: order.order_id,
      raw_data: order, status: order.status }],
  });
  const reconciled: unknown[][] = [];
  const lookup = async (_db: unknown, workspace: string) => { assert.equal(workspace, W); return []; };
  const mocks: Record<string, unknown> = {
    fs: { readFileSync: () => '' },
    '@supabase/supabase-js': { createClient: () => h.client },
    '../../lib/workspace-scope': { requireExplicitWorkspaceId },
    '../../lib/scalev-api': {
      guessStoreType: () => 'manual', deriveChannelFromStoreType: () => 'CS Manual',
      fetchOrderDetail: async () => ({ ...order, ...overrides }),
    },
    '../../lib/warehouse-domain-helpers': {
      fetchWarehouseBusinessDirectoryRows: lookup, fetchWarehouseOriginRegistryRows: lookup,
      extractScalevLineItemNameRaw: () => 'Alpha', extractScalevLineItemOwnerRaw: () => null,
      resolveWarehouseBusinessCode: () => ({ business_code: 'RLB' }),
    },
    '../../lib/scalev-header-financials': { parseScalevHeaderFinancialFields: () => ({}) },
    '../../lib/scalev-source-class': { buildScalevSourceClassFields: () => ({}) },
    '../../lib/marketplace-tracking': { extractMarketplaceTrackingFromWebhookData: () => null },
    '../../lib/warehouse-order-context': { resolveWarehouseOrderContextFromLookups: () => ({}) },
    '../../lib/warehouse-order-sync-internal': {
      reconcileScalevOrderWarehouse: async (...args: unknown[]) => { reconciled.push(args); return { action: 'done' }; },
    },
  };
  const run = (...args: string[]) => {
    const main = new Function('require', 'exports', 'process', 'fetch', 'console', program + '\nreturn main;')(
      (id: string) => { assert.ok(id in mocks, id); return mocks[id]; }, {}, { argv: args, env: {} },
      async (_url: string, options: { headers: { Authorization: string } }) => {
        assert.equal(options.headers.Authorization, 'Bearer local');
        return { ok: true, json: async () => ({ data: [order] }) };
      }, { log() {}, warn() {} },
    );
    return main() as Promise<void>;
  };
  return { ...h, run, reconciled, order };
}

test('manual CS CLI rejects missing or ambiguous workspace before reading service data', async () => {
  for (const args of [[], ['--workspace='], ['--workspace=sample', '--workspace=other']]) {
    const h = fixture();
    await assert.rejects(h.run(...args, '--apply'), /workspace/i);
    assert.deepEqual(h.calls, []);
  }
});

for (const mode of ['insert', 'repair-empty-lines', 'repair-db-empty-lines']) {
  test(`manual CS ${mode} isolates all service reads, order writes and reconciliation`, async () => {
    const h = fixture();
    if (mode !== 'insert') h.db.scalev_orders.push({ ...h.db.scalev_orders[0], workspace_id: W, id: 9 });
    const foreign = structuredClone(h.db.scalev_orders[0]);
    await h.run('--workspace=sample', '--apply', ...(mode === 'insert' ? [] : ['--' + mode]));
    assert.deepEqual(h.reconciled, [[h.order.order_id, 9, W]]);
    assert.deepEqual(h.db.scalev_orders[0], foreign);
    assert.equal(h.db.scalev_orders[1].workspace_id, W);
    for (const call of h.calls) {
      if (call.table === 'workspaces') continue;
      if (call.operation === 'insert' || call.operation === 'upsert') {
        const rows = Array.isArray(call.payload) ? call.payload : [call.payload];
        for (const row of rows) assert.equal(row?.workspace_id, W, call.table);
      } else {
        assert.ok(call.filters.some(f => Array.isArray(f) && f[0] === 'eq' && f[1] === 'workspace_id' && f[2] === W), call.table);
      }
    }
    const lines = h.calls.find(c => c.table === 'scalev_order_lines' && c.operation === 'insert')?.payload;
    assert.equal(lines?.[0].product_type, 'Alpha');
    assert.equal(lines?.[0].tax_rate, 11);
  });
}

test('manual CS dry run never posts an order or a warehouse transaction', async () => {
  const h = fixture();
  await h.run('--workspace=' + W);
  assert.ok(h.calls.every(c => c.operation === 'read'));
  assert.deepEqual(h.reconciled, []);
});

test('manual CS rejects unknown workspaces, mismatched details and non-unique business codes before writing', async () => {
  const missing = fixture();
  await assert.rejects(missing.run('--workspace=missing', '--apply'), /Workspace/);
  assert.deepEqual(missing.calls.map(c => c.table), ['workspaces']);
  const wrong = fixture({ order_id: 'OTHER' });
  await assert.rejects(wrong.run('--workspace=sample', '--apply'), /detail ScaleV/);
  const duplicate = fixture();
  duplicate.db.scalev_webhook_businesses.push({ ...duplicate.db.scalev_webhook_businesses[0], id: 3 });
  await assert.rejects(duplicate.run('--workspace=sample', '--apply'), /tidak unik/);
  for (const h of [wrong, duplicate]) {
    assert.deepEqual(h.reconciled, []);
    assert.ok(h.calls.every(c => c.operation === 'read'));
  }
});

test('manual CS line conflicts stop before reconciliation without overwriting another line', async () => {
  const h = fixture();
  h.control.fail = (table, operation) => table === 'scalev_order_lines' && operation === 'insert' ? 'conflict' : null;
  await assert.rejects(h.run('--workspace=sample', '--apply'), { message: 'conflict' });
  assert.deepEqual(h.reconciled, []);
  assert.deepEqual(h.db.scalev_order_lines, []);
});

test('manual CS stops on stale identities, cancelled orders and out-of-period details in both repair modes', async () => {
  for (const overrides of [{ id: 43 }, { order_id: 'OTHER' }, { status: 'cancelled' }, { shipped_time: '2026-06-02' }]) {
    for (const mode of ['--repair-empty-lines', '--repair-db-empty-lines']) {
      const h = fixture(overrides);
      h.db.scalev_orders.push({ ...h.db.scalev_orders[0], workspace_id: W, scalev_id: '42',
        id: 9, raw_data: { ...h.order, ...overrides } });
      await assert.rejects(h.run('--workspace=sample', '--apply', mode), /detail ScaleV/);
      assert.ok(h.calls.every(c => c.operation === 'read'));
      assert.deepEqual(h.reconciled, []);
    }
  }
});

test('manual CS preserves corrected headers on line conflicts and refuses empty API detail', async () => {
  const h = fixture();
  h.db.scalev_orders.push({ ...h.db.scalev_orders[0], workspace_id: W, id: 9, gross_revenue: 87, handler: 'Manual' });
  const before = structuredClone(h.db.scalev_orders);
  h.control.fail = (table, operation) => table === 'scalev_order_lines' && operation === 'insert' ? 'conflict' : null;
  await assert.rejects(h.run('--workspace=sample', '--apply', '--repair-empty-lines'), { message: 'conflict' });
  assert.deepEqual(h.db.scalev_orders, before);
  assert.deepEqual(h.reconciled, []);
  const empty = fixture({ orderlines: [] });
  await assert.rejects(empty.run('--workspace=sample', '--apply'), /detail ScaleV/);
  assert.ok(empty.calls.every(c => c.operation === 'read'));
});
