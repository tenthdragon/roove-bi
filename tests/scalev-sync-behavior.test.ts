import assert from 'node:assert/strict';
import test from 'node:test';
import type { ScalevSyncOptions } from '../lib/scalev-sync-runner';

// Exercise the public runner, including its query boundaries, using synthetic data only.
const workspaceId = '00000000-0000-4000-8000-000000000071';
const order = { id: 12, order_id: 'TEST12', scalev_id: '91', business_code: 'A', store_name: 'Demo', status: 'draft' };
const remote = { id: 91, order_id: 'TEST12', store: { name: 'Demo' }, status: 'completed',
  completed_time: '2026-01-31T17:34:00+07:00', gross_revenue: 12000, net_revenue: 0,
  shipping_discount: 'Rp 1.500', orderlines: [{ product_name: 'Sample', quantity: 2, product_price: 12000 }] };
type Row = Record<string, unknown>;
type Call = { table: string; op: string; values?: Row; filters: Row };

function fixture() {
  const calls: Call[] = [];
  const events: string[] = [];
  const requests: string[] = [];
  const warehouse: unknown[][] = [];
  const rows: Record<string, Row[]> = {
    scalev_webhook_businesses: [{ id: 7, business_code: 'A', api_key: 'synthetic', tax_rate_name: 'VAT' }],
    tax_rates: [{ name: 'VAT', rate: 20 }, { name: 'VAT', rate: 10 }],
    scalev_store_channels: [{ business_id: 7, store_name: 'DEMO', store_type: 'scalev', channel_override: 'Manual' }],
    scalev_orders: [{ ...order }],
    scalev_order_lines: [],
  };
  const state = {
    rows, calls, events, requests, warehouse, fail: '', response: remote as Row | Error,
    noMatch: false, keys: [] as string[], byReference: null as Row | Error | null,
    from(table: string) {
      const call: Call = { table, op: 'select', filters: {} };
      const query = {
        select() { return query; },
        single() { return query; },
        maybeSingle() { return query; },
        insert(values: Row) { Object.assign(call, { op: 'insert', values }); return query; },
        update(values: Row) { Object.assign(call, { op: 'update', values }); return query; },
        upsert(values: Row[]) { Object.assign(call, { op: 'upsert', values: values[0] }); return query; },
        then(resolve: (result: unknown) => void) {
          calls.push(call);
          const key = table + '.' + call.op;
          events.push(key);
          const changed = table === 'scalev_orders' && call.op === 'update';
          resolve({ data: changed ? (state.noMatch ? null : { id: call.filters['eq.id'], ...call.values })
            : table === 'scalev_sync_log' ? { id: 9 } : rows[table],
            error: state.fail === key ? new Error('simulated failure') : null });
        },
      };
      for (const op of ['eq', 'is', 'in', 'not', 'order', 'limit', 'gte', 'lte', 'gt']) {
        Object.assign(query, { [op]: (field: string, value: unknown) => {
          call.filters[op === 'limit' ? op : op + '.' + field] = op === 'limit' ? field : value;
          return query;
        } });
      }
      return query;
    },
  };
  return state;
}

let db = fixture();
function replace(path: string, exports: object) {
  require.cache[require.resolve(path)] = { exports } as NodeModule;
}
replace('../lib/service-supabase', { createServiceSupabase: () => db });
replace('../lib/warehouse-order-context', {
  resolveWarehouseOrderContext: async (_svc: unknown, _api: unknown, code: string, ws: string) => {
    db.events.push('context.' + code + '.' + ws);
    return { businessDirectoryRows: [], sellerBusinessCode: 'SELLER', originRegistryId: 31 };
  },
});
replace('../lib/warehouse-order-sync-internal', {
  reconcileScalevOrderWarehouse: async (...args: unknown[]) => {
    db.events.push('warehouse');
    db.warehouse.push(args);
    if (db.fail === 'warehouse') throw new Error('simulated warehouse failure');
    return { action: 'deducted', deducted: 2, reversed: 0 };
  },
});
replace('../lib/scalev-api', {
  ...require('../lib/scalev-api'),
  clearProductMappingCache: () => {},
  lookupProductType: async (name: string, ws: string) => ws + '/' + name,
  fetchOrderDetail: async (_key: string, _url: string, id: string) => {
    db.requests.push(id);
    db.keys.push(_key);
    const response = id === order.order_id && db.byReference ? db.byReference : db.response;
    if (response instanceof Error) throw response;
    return response;
  },
});
const { runScalevSync } = require('../lib/scalev-sync-runner') as typeof import('../lib/scalev-sync-runner');
const run = (options: Partial<ScalevSyncOptions> = {}) => runScalevSync({ workspaceId, ...options });
const writes = () => db.calls.filter(c => c.table !== 'scalev_sync_log' && c.op !== 'select');

test.beforeEach(() => { db = fixture(); });
test.afterEach(() => {
  for (const c of db.calls) {
    assert.equal(c.op === 'insert' || c.op === 'upsert' ? c.values?.workspace_id : c.filters['eq.workspace_id'],
      workspaceId, c.table + '.' + c.op);
  }
});

test('invalid workspace fails before any query or API call', async () => {
  await assert.rejects(run({ workspaceId: '' }), /workspace_id/);
  assert.deepEqual([db.requests, db.calls, db.warehouse], [[], [], []]);
});

test('a 404 page still advances the full cursor without processing the extra row', async () => {
  db.rows.scalev_orders = [{ ...order, id: 165363 }, { ...order, id: 165400, scalev_id: '92' }];
  db.response = new Error('Scalev API error 404: not found');
  const result = await run({ startAfterId: 57871, maxPendingOrders: 1 });
  assert.deepEqual(db.requests, ['91']);
  const page = db.calls.find(c => c.table === 'scalev_orders')!.filters;
  assert.deepEqual([page['gt.id'], page.limit, page['order.id']], [57871, 2, { ascending: true }]);
  assert.deepEqual([result.has_more, result.next_after_id, result.orders_errored], [true, 165363, 1]);
  assert.equal(result.details[0].error, 'Order not found in Scalev (404)');
  assert.equal(db.calls.at(-1)?.values?.status, 'failed');
  assert.deepEqual([writes(), db.warehouse], [[], []]);
});

test('an API timeout is reported separately from a 404 and never enters order processing', async () => {
  db.response = new Error('request timed out');
  const result = await run();
  assert.equal(result.details[0].error, 'API error: request timed out');
  assert.deepEqual([result.orders_errored, result.has_more, writes(), db.warehouse], [1, false, [], []]);
});

test('unchanged and still pending statuses do not refresh lines or reconcile', async () => {
  for (const status of ['draft', 'paid']) {
    db.response = { ...remote, status };
    const result = await run();
    assert.deepEqual([result.orders_still_pending, result.orders_updated, writes(), db.warehouse], [1, 0, [], []]);
  }
});

test('full sync writes terminal headers before reconciliation, preserving zero and absent amounts', async () => {
  const result = await run();
  assert.equal(result.orders_updated, 1);
  const [header] = writes();
  assert.equal(writes().length, 1);
  assert.equal(header.filters['eq.id'], order.id);
  assert.equal(header.values?.net_revenue, 0);
  assert.equal(header.values?.shipping_discount, 1500);
  assert.equal(header.values?.completed_time, remote.completed_time);
  assert.equal(header.values?.seller_business_code, 'SELLER');
  assert.equal(header.values?.origin_registry_id, 31);
  assert.equal(header.values?.scalev_id, '91');
  assert.ok(!('discount_code_discount' in header.values!));
  assert.deepEqual(db.events.slice(-4), ['context.A.' + workspaceId, 'scalev_orders.update', 'warehouse', 'scalev_sync_log.update']);
  assert.deepEqual(db.warehouse, [[order.order_id, order.id, workspaceId]]);
  assert.equal(result.details[0].warehouse_deducted, 2);
});

test('date sync preserves Jakarta bounds and respects the warehouse skip flag', async () => {
  const result = await run({ syncMode: 'date', targetDate: '2026-01-31', skipWarehouseReconcile: true });
  const filters = db.calls.find(c => c.table === 'scalev_orders')!.filters;
  assert.equal(filters['gte.pending_time'], '2026-01-31T00:00:00+07:00');
  assert.equal(filters['lte.pending_time'], '2026-01-31T23:59:59+07:00');
  assert.deepEqual([result.orders_updated, result.next_after_id, db.warehouse, writes().length], [1, null, [], 1]);
});

test('targeted pending refresh keeps the header narrow and applies tax and channel before Warehouse', async () => {
  db.response = { ...remote, status: 'draft' };
  const result = await run({ syncMode: 'order_id', targetOrderIds: [order.order_id] });
  const [header, line] = writes();
  assert.ok(!('net_revenue' in header.values!));
  assert.equal(line.values?.tax_rate, 20);
  assert.equal(line.values?.product_price_bt, 10000);
  assert.equal(line.values?.sales_channel, 'Manual');
  assert.equal(line.values?.product_type, workspaceId + '/Sample');
  assert.equal(line.values?.quantity, 2);
  assert.equal(line.values?.scalev_order_id, 12);
  assert.equal(result.details[0].action, 'force_refreshed');
  assert.deepEqual(db.events.slice(-4), ['scalev_order_lines.upsert', 'scalev_order_lines.select', 'warehouse', 'scalev_sync_log.update']);
});

test('fallback business lookup keeps the scoped business update ahead of processing', async () => {
  db.rows.scalev_orders = [{ ...order, business_code: null, store_name: null }];
  const result = await run({ skipWarehouseReconcile: true });
  const [business, header] = writes();
  assert.equal(result.orders_updated, 1);
  assert.deepEqual(business.values, { business_code: 'A' });
  assert.equal(business.filters['eq.id'], order.id);
  assert.equal(business.filters['is.business_code'], null);
  assert.equal(business.filters['eq.order_id'], order.order_id);
  assert.equal(business.filters['eq.status'], order.status);
  assert.equal(header.values?.status, 'completed');
  assert.ok(db.events.includes('context.A.' + workspaceId));
  assert.deepEqual(db.warehouse, []);
});

const other = { id: 8, business_code: 'B', api_key: 'second', tax_rate_name: 'NONE' };

const pendingRow = {
  ...order, status: 'pending',
  raw_data: { id: 91, order_id: order.order_id, business: { unique_id: 'biz-A' }, store: { id: 44 } },
};
const byReference = {
  ...pendingRow.raw_data, id: '019cb40a-2650-78b5-b0f2-12baf0bd8310',
  status: 'pending', store: { id: 44, name: 'Renamed' },
};

function missingNumeric(response: Row | Error = byReference) {
  db = fixture();
  db.rows.scalev_orders = [{ ...pendingRow }];
  db.rows.scalev_webhook_businesses[0].scalev_business_uid = 'biz-A';
  db.rows.scalev_webhook_businesses.push(other);
  db.response = new Error('Scalev API error 404: missing');
  db.byReference = response;
}

test('full sync verifies a numeric 404 by reference with the same key, without writing or replacing IDs', async () => {
  for (const message of ['Scalev API error 404: missing', 'Scalev API returned code 404: missing']) {
    missingNumeric();
    db.response = new Error(message);
    db.rows.scalev_orders.push({ ...order, id: 13 });
    const result = await run({ maxPendingOrders: 1 });
    assert.deepEqual(db.requests, ['91', 'TEST12']);
    assert.deepEqual(db.keys, ['synthetic', 'synthetic']);
    assert.deepEqual([result.orders_still_pending, result.orders_updated, result.orders_errored,
      result.has_more, result.next_after_id], [1, 0, 0, true, 12]);
    assert.deepEqual(result.details, [{ order_id: 'TEST12', business_code: 'A', action: 'reference_verified' }]);
    assert.deepEqual([writes(), db.warehouse], [[], []]);
  }
});

test('reference lookup holds status changes and rejects mismatched or incomplete identities', async () => {
  for (const change of [
    { status: 'shipped' }, { status: 'rts' }, { status: '' }, { order_id: 'OTHER' },
    { business: { unique_id: 'biz-B' } }, { business: null }, { store: { id: 45 } }, { store: null },
    { id: null }, { id: 99 }, { id: 'invalid' }, { is_possible_duplicate: true }, { scalev_id: 99 }, { deleted_at: '2026-01-01' }, { duplicate_of_order_id: 33 },
  ]) {
    missingNumeric({ ...byReference, ...change });
    const result = await run();
    assert.deepEqual(db.requests, ['91', 'TEST12']);
    assert.deepEqual([result.orders_errored, result.orders_still_pending, result.details.length], [1, 0, 1]);
    assert.match(result.details[0].error, /review/);
    assert.deepEqual([writes(), db.warehouse], [[], []]);
  }
});

test('only a full numeric miss for an assigned, matching non-draft can trigger a second request', async () => {
  const cases: [Row, Partial<ScalevSyncOptions>?, string?][] = [
    [{ status: 'draft' }], [{ order_id: '../OTHER' }], [{ business_code: null }],
    [{ raw_data: null }], [{ raw_data: { ...pendingRow.raw_data, id: 23 } }],
    [{ raw_data: { ...pendingRow.raw_data, business: { unique_id: 'biz-B' } } }],
    [{}, { syncMode: 'repair', targetOrderIds: ['TEST12'] }],
    [{}, { syncMode: 'order_id', targetOrderIds: ['TEST12'] }],
    [{}, { syncMode: 'date', targetDate: '2026-01-31' }],
    [{}, {}, 'Scalev API error 403: 404'], [{}, {}, 'request timed out'],
  ];
  for (const [change, options, message] of cases) {
    missingNumeric();
    Object.assign(db.rows.scalev_orders[0], change);
    if (message) db.response = new Error(message);
    assert.equal((await run(options)).orders_errored, 1);
    assert.deepEqual([db.requests, writes(), db.warehouse], [['91'], [], []]);
  }
});

test('an expired lease prevents the reference request', async () => {
  missingNumeric();
  let checks = 0;
  const result = await run({ checkLease: async () => {
    if (++checks > 1) throw new Error('lease lost');
  } });
  assert.equal(result.details[0].error, 'lease lost');
  assert.deepEqual([db.requests, writes(), db.warehouse], [['91'], [], []]);
});

test('a second miss or a transport error counts once, with no third call or raw response in logs', async () => {
  for (const error of ['Scalev API returned code 404: secret', 'Scalev API error 429: secret', 'timeout secret']) {
    missingNumeric(new Error(error));
    const result = await run();
    assert.deepEqual([result.orders_errored, result.details.length, result.orders_still_pending], [1, 1, 0]);
    assert.equal(result.details[0].error, error.includes('404') ? 'Order not found in Scalev (404)' : 'ScaleV reference lookup failed');
    assert.doesNotMatch(JSON.stringify([result, db.calls]), /secret/);
    assert.deepEqual([db.requests, writes(), db.warehouse], [['91', 'TEST12'], [], []]);
  }
});

test('unassigned orders with multiple accounts or conflicting store mappings stay on hold', async () => {
  db.rows.scalev_webhook_businesses.push(other);
  db.rows.scalev_store_channels.push({ business_id: 8, store_name: 'demo', store_type: 'scalev' });
  for (const store_name of [null, 'Unknown', 'Demo']) {
    db.rows.scalev_orders = [{ ...order, business_code: null, store_name }];
    const result = await run();
    assert.equal(result.orders_errored, 1);
    assert.deepEqual([db.requests, writes(), db.warehouse], [[], [], []]);
  }
});

test('a missing configured account never redirects an assigned order to another key', async () => {
  db.rows.scalev_webhook_businesses = [other];
  assert.equal((await run()).orders_errored, 1);
  assert.deepEqual([db.requests, writes(), db.warehouse], [[], [], []]);
});

test('failed or stale business assignment stops before header, lines and Warehouse', async () => {
  for (const stale of [false, true]) {
    db = fixture();
    db.rows.scalev_orders = [{ ...order, business_code: null, store_name: null }];
    db.fail = stale ? '' : 'scalev_orders.update';
    db.noMatch = stale;
    const result = await run();
    assert.equal(result.orders_errored, 1);
    assert.equal(result.orders_updated, 0);
    assert.equal(writes().length, 1);
    assert.deepEqual(db.warehouse, []);
  }
});

test('a unique store match is saved once and a Warehouse error cannot start a new lookup', async () => {
  db.rows.scalev_orders = [{ ...order, business_code: null }];
  db.rows.scalev_webhook_businesses.push(other);
  db.fail = 'warehouse';
  const result = await run();
  assert.equal(result.orders_errored, 1);
  assert.match(result.details[0].error, /warehouse failure/);
  assert.deepEqual(db.requests, ['91']);
  assert.deepEqual(writes().map(c => c.values?.business_code), ['A', undefined]);
  assert.equal(db.warehouse.length, 1);
});

test('no order writes for mismatched references, IDs, owners or a missing remote status', async () => {
  db.rows.scalev_webhook_businesses[0].scalev_business_uid = 'expected';
  for (const code of ['A', null]) {
    for (const change of [{ order_id: 'OTHER' }, { id: 92 }, { status: null }, { business: { unique_id: 'other' } }]) {
      db.rows.scalev_orders = [{ ...order, business_code: code, scalev_id: null, raw_data: { id: 91 } }];
      db.response = { ...remote, ...change };
      const result = await run();
      assert.equal(result.orders_errored, 1);
      assert.deepEqual([writes(), db.warehouse], [[], []]);
    }
  }
});

test('mismatched saved references cannot be used to assign a new owner', async () => {
  for (const raw_data of [{ id: 91, order_id: 'OTHER' }, { id: 92 }]) {
    db.rows.scalev_orders = [{ ...order, business_code: null, raw_data }];
    assert.equal((await run()).orders_errored, 1);
    assert.deepEqual([writes(), db.warehouse], [[], []]);
  }
});

test('invalid targets and cursors fail before any query or API call', async () => {
  await assert.rejects(run({ syncMode: 'repair' }), /ScaleV/);
  await assert.rejects(run({ syncMode: 'order_id', targetOrderIds: [] }), /ScaleV/);
  await assert.rejects(run({ startAfterId: -5 }), /cursor/);
  assert.deepEqual([db.requests, db.calls, db.warehouse], [[], [], []]);
});

test('v2 orders with different stored and remote business UIDs or conflicting numeric IDs are held', async () => {
  db.rows.scalev_orders = [{ ...order, raw_data: { business: { unique_id: 'one' } } }];
  for (const change of [{ business: { unique_id: 'two' } }, { scalev_id: '91', id: 999 }]) {
    db.response = { ...remote, ...change };
    assert.equal((await run()).orders_errored, 1);
    assert.deepEqual([writes(), db.warehouse], [[], []]);
  }
});

test('a same-status webhook invalidates stale identity and header writes via synced_at', async () => {
  for (const business_code of [null, 'A']) {
    db = fixture();
    const synced_at = '2026-12-18T12:00:00.123Z';
    db.rows.scalev_orders = [{ ...order, business_code, synced_at }];
    db.noMatch = true;
    assert.equal((await run()).orders_errored, 1);
    assert.equal(writes().length, 1);
    assert.equal(writes()[0].filters['eq.synced_at'], synced_at);
    assert.deepEqual(db.warehouse, []);
  }
});

test('lease loss before the header blocks writes, with no lease check splitting header and Warehouse', async () => {
  const checkLease = async () => {
    if (writes().length) throw new Error('checkpoint after header');
  };
  assert.equal((await run({ checkLease })).orders_updated, 1);
  assert.equal(db.warehouse.length, 1);
  db = fixture();
  let checks = 0;
  assert.equal((await run({ checkLease: async () => {
    if (++checks === 3) throw new Error('lease lost before header');
  } })).orders_errored, 1);
  assert.deepEqual([writes(), db.warehouse], [[], []]);
});

test('a stale header cannot cause line writes or reconciliation', async () => {
  db.noMatch = true;
  const result = await run({ syncMode: 'order_id', targetOrderIds: [order.order_id] });
  assert.equal(result.orders_errored, 1);
  assert.equal(writes().length, 1);
  assert.deepEqual(db.warehouse, []);
});

test('raw repair cannot assign a missing business or process a different order', async () => {
  for (const business_code of [null, 'A']) {
    db.rows.scalev_orders = [{ ...order, business_code, status: 'shipped', raw_data: {
      ...remote, order_id: business_code ? 'OTHER' : order.order_id,
    } }];
    const result = await run({ syncMode: 'repair', targetOrderIds: [order.order_id] });
    assert.equal(result.orders_errored, 1);
    assert.deepEqual([db.requests, writes(), db.warehouse], [[], [], []]);
  }
});

test('RTS refresh does not replace lines or retry a failed warehouse call', async () => {
  db.response = { ...remote, status: 'rts' };
  db.fail = 'warehouse';
  const result = await run({ syncMode: 'order_id', targetOrderIds: [order.order_id] });
  assert.equal(writes().length, 1);
  assert.equal(writes()[0].values?.status, 'rts');
  assert.deepEqual(db.warehouse, [[order.order_id, order.id, workspaceId]]);
  assert.deepEqual([result.orders_errored, result.orders_updated], [1, 0]);
  assert.match(result.details[0].error, /warehouse failure/);
});

test('another business with the same store cannot supply an override for the order', async () => {
  db.rows.scalev_store_channels = [
    { business_id: 7, store_name: 'Demo', store_type: 'scalev' },
    { business_id: 8, store_name: 'Demo', store_type: 'marketplace', channel_override: 'Other' },
  ];
  db.response = { ...remote, is_purchase_fb: true };
  await run({ syncMode: 'order_id', targetOrderIds: [order.order_id] });
  assert.equal(writes()[1].values?.sales_channel, 'Scalev Ads');
});

test('repair uses saved data and skips orders that already have lines', async () => {
  db.rows.scalev_orders = [12, 13].map(id => ({ ...order, id, status: 'completed', raw_data: remote }));
  db.rows.scalev_order_lines = [{ scalev_order_id: 13, product_name: 'Sample' }];
  const result = await run({ syncMode: 'repair', targetDate: '2026-01-31', skipWarehouseReconcile: true });
  assert.deepEqual([result.pending_checked, result.orders_repaired, db.requests, db.warehouse], [1, 1, [], []]);
  assert.deepEqual(writes().map(c => c.op), ['update', 'upsert']);
  assert.equal(writes()[1].values?.scalev_order_id, 12);
});

test('targeted orders without remote lines refresh existing line metadata only', async () => {
  db.response = { ...remote, orderlines: [] };
  db.rows.scalev_order_lines = [{ id: 52, product_name: 'Local' }];
  await run({ syncMode: 'order_id', targetOrderIds: [order.order_id] });
  const [, flags, brand] = writes();
  assert.equal(flags.filters['eq.scalev_order_id'], order.id);
  assert.equal(flags.values?.sales_channel, 'Manual');
  assert.equal(brand.filters['eq.id'], 52);
  assert.deepEqual(brand.values, { product_type: workspaceId + '/Local' });
});

for (const failure of ['scalev_orders.update', 'scalev_order_lines.upsert']) {
  test(failure + ' failure prevents the warehouse call and is counted once', async () => {
    db.fail = failure;
    const result = await run({ syncMode: 'order_id', targetOrderIds: [order.order_id] });
    assert.deepEqual([result.orders_updated, result.orders_errored, db.warehouse], [0, 1, []]);
    assert.match(result.details[0].error, /simulated failure/);
    assert.equal(db.calls.at(-1)?.values?.status, 'failed');
  });
}
