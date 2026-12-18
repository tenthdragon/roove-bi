import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { NextRequest, NextResponse } from 'next/server';

const require = createRequire(import.meta.url);
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://synthetic.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'unit-test';
const a = '00000000-0000-4000-8000-000000000071';
const b = '00000000-0000-4000-8000-000000000072';
const businesses = [a, b].map((workspace_id, i) => ({
  workspace_id, id: i + 1, business_code: i ? 'B' : 'A', business_name: 'Test',
  webhook_secret: 'synthetic-' + i, tax_rate_name: 'NONE',
}));
type Row = Record<string, unknown>;
function fixture() {
  return {
    limited: false, transferred: false, fail: '', orders: [] as Row[],
    reads: [] as string[], writes: [] as string[], warehouse: [] as unknown[][], routes: [] as Row[],
  };
}
let state = fixture();
test.beforeEach(() => { state = fixture(); });

const client = {
  from(table: string) {
    const filters: Row = {};
    let insert: Row | undefined, update: Row | undefined;
    const query = {
      select() { return query; }, single() { return query; }, maybeSingle() { return query; },
      eq(field: string, value: unknown) { filters[field] = value; return query; },
      is(field: string, value: unknown) { filters[field] = value; return query; },
      insert(value: Row) { insert = value; return query; },
      update(value: Row) { update = value; return query; },
      then(resolve: (r: object) => void) {
        const op = insert ? 'insert' : update ? 'update' : 'select';
        if (op === 'select') state.reads.push(table);
        else state.writes.push(table + '.' + op);
        if (state.fail === table + '.' + op) return resolve({ error: { message: 'synthetic failure' } });
        let data: unknown = null;
        if (table === 'scalev_webhook_businesses') data = businesses;
        if (table === 'scalev_store_channels') data = [];
        if (table === 'scalev_order_workspace_transfers') {
          state.routes.push(filters);
          if (state.transferred) data = { target_workspace_id: b, target_business_code: 'B' };
        }
        if (table === 'scalev_orders') {
          assert.ok(filters.workspace_id || insert?.workspace_id);
          if (insert) {
            const row = { ...insert, id: state.orders.length + 1 };
            state.orders.push(row);
            data = row;
          } else {
            const found = state.orders.find(row => Object.entries(filters).every(([k,v]) => row[k] === v));
            if (found && update) Object.assign(found, update);
            data = found ?? null;
          }
        }
        resolve({ data, error: null });
      },
    };
    return query;
  },
};
function mock(path: string, exports: object) {
  require.cache[require.resolve(path)] = { exports } as NodeModule;
}
mock('@supabase/supabase-js', { createClient: () => client });
mock('../lib/request-hardening', { limitByIp: () => state.limited ? NextResponse.json({}, { status: 429 }) : null });
mock('../lib/warehouse-order-context', { resolveWarehouseOrderContext: async () => ({ businessDirectoryRows: [] }) });
mock('../lib/warehouse-order-sync-internal', {
  reconcileScalevOrderWarehouse: async (...args: unknown[]) => {
    state.warehouse.push(args);
    if (state.fail === 'warehouse') throw new Error('synthetic failure');
    return { action: 'unchanged', deducted: 0, reversed: 0 };
  },
});
const { POST } = require('../app/api/scalev-webhook/route') as typeof import('../app/api/scalev-webhook/route');
function send(body: string, key = 0, signed = body) {
  const signature = createHmac('sha256', businesses[key].webhook_secret).update(signed).digest('base64');
  return POST(new NextRequest('https://synthetic.invalid/api/scalev-webhook', {
    method: 'POST', body, headers: { 'x-scalev-hmac-sha256': signature },
  }));
}
const event = (name: string, data: Row, key = 0) => send(JSON.stringify({ event: name, data }), key);
const order = { order_id: 'TEST', status: 'pending', net_revenue: 7000 };

test('rate limit precedes authentication and no database calls are made when limited', async () => {
  state.limited = true;
  assert.equal((await event('order.created', order)).status, 429);
  assert.deepEqual(state.reads, []);
});

test('authentication covers the exact raw body and precedes JSON parsing and routing', async () => {
  assert.equal((await send('{', 0, '{}')).status, 401);
  assert.equal((await send('{')).status, 400);
  assert.equal((await send('{"data":{}} ', 1, '{"data":{}}')).status, 401);
  assert.deepEqual([state.routes, state.writes, state.warehouse], [[], [], []]);
});

test('test and unknown events acknowledge the signed account without processing an order', async () => {
  const ping = await event('business.test_event', order, 1);
  assert.equal((await ping.json()).business_code, 'B');
  assert.equal(state.routes.length, 0);
  const unknown = await event('unsupported', {});
  assert.deepEqual(await unknown.json(), { ok: true, skipped: true, business_code: 'A', event: 'unsupported' });
  assert.deepEqual(state.writes, []);
});

for (const name of ['created', 'updated', 'deleted', 'status_changed', 'payment_status_changed', 'e_payment_created']) {
  test('order.' + name + ' preserves missing-order handling', async () => {
    const res = await event('order.' + name, {});
    assert.equal(res.status, name === 'status_changed' ? 400 : 200);
    if (res.status === 200) assert.equal((await res.json()).reason, 'no_order_id');
    assert.deepEqual([state.writes, state.warehouse], [[], []]);
  });
}

test('repeated creation updates the original row, preserving the other signed workspace', async () => {
  for (const key of [0, 1, 0]) {
    const res = await event('order.created', order, key);
    assert.equal(res.status, 200);
  }
  assert.deepEqual(state.orders.map(row => [row.workspace_id, row.business_code]), [[a, 'A'], [b, 'B']]);
  assert.deepEqual(state.writes.filter(x => x.startsWith('scalev_orders.')),
    ['scalev_orders.insert','scalev_orders.insert','scalev_orders.update']);
  assert.deepEqual(state.warehouse, [['TEST',1,a],['TEST',2,b],['TEST',1,a]]);
});

test('an update arriving first respects the workspace transfer for creation and reconciliation', async () => {
  state.transferred = true;
  const result = await event('order.updated', order);
  assert.equal((await result.json()).action, 'created');
  assert.deepEqual(state.routes, [{ source_workspace_id:a, source_business_code:'A', order_id:'TEST', is_active:true }]);
  assert.equal(state.orders[0].business_code, 'B');
  assert.deepEqual(state.warehouse, [['TEST',1,b]]);
});

test('e-payment updates zero amounts in only the authenticated workspace without stock work', async () => {
  state.orders = [a,b].map((workspace_id, i) => ({ ...order, workspace_id, business_code: i ? 'B':'A', id: i+1 }));
  const res = await event('order.e_payment_created', { ...order, net_revenue: 0 }, 1);
  assert.equal((await res.json()).action, 'e_payment_created');
  assert.deepEqual(state.orders.map(row => row.net_revenue), [7000,0]);
  assert.deepEqual(state.warehouse, []);
});

test('marketplace without tracking goes to quarantine only', async () => {
  const res = await event('order.created', { ...order, platform:'shopee' });
  assert.equal((await res.json()).reason, 'marketplace_webhook_missing_tracking');
  assert.deepEqual(state.writes, ['scalev_marketplace_webhook_quarantine.insert']);
  assert.deepEqual(state.warehouse, []);
});

test('failed transfer lookup or order write never reaches Warehouse', async () => {
  for (const failure of ['scalev_order_workspace_transfers.select', 'scalev_orders.insert']) {
    state.fail = failure;
    assert.equal((await event('order.created', order)).status, 500);
  }
  assert.deepEqual(state.warehouse, []);
});

test('a rejected Warehouse call preserves the accepted order and reports the existing failure action', async () => {
  state.fail = 'warehouse';
  const res = await event('order.created', order);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).warehouse_action, 'warehouse_reconcile_failed');
  assert.equal(state.orders.length, 1);
});
