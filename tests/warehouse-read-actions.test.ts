import assert from 'node:assert/strict';
import test from 'node:test';
import { warehouseHarness, WORKSPACE as W, OTHER_WORKSPACE as B } from './helpers/warehouse-actions-harness';

const GO_LIVE = '2026-05-01T07:00:00.000Z';
const product = (id = 1, extra = {}) => ({ id, owner_workspace_id: W, name: 'Alpha', category: 'fg', entity: 'RLB', warehouse: 'BTN', is_active: true, ...extra });
const ledger = (id: number, extra = {}) => ({ id, workspace_id: W, warehouse_product_id: 1, movement_type: 'IN', quantity: '2', reference_type: 'manual', created_at: '2026-05-02T00:00:00.000Z', ...extra });
const workspace = (extra = {}) => ({ id: W, settings: { warehouse_go_live_at: GO_LIVE, warehouse_baseline_date: '2026-04-30', ...extra } });

for (const [name, args] of [
  ['getWarehouseStockCheck', []], ['getWarehouseGoLiveState', []], ['getStockBalance', []], ['getWipEventHistory', []],
  ['getStockByBatch', []], ['getLedgerHistory', []], ['getLedgerQuantitySum', [{ productId: 1 }]],
  ['getDailyMovementSummary', ['2026-05-01']], ['getBatches', [1]], ['getRtsBatches', [[1]]],
] as const) {
  test(`${name} checks Warehouse access before reading`, async () => {
    const h = warehouseHarness(); h.control.allowedTabs = new Set(['ppic']);
    await assert.rejects((h.reads[name] as Function)(...args), /Forbidden/);
    assert.deepEqual(h.calls, []); assert.deepEqual(h.rpcCalls, []);
  });
}

test('stock and batch reports retain active workspace, product filters and ordering', async () => {
  const balances = [
    { workspace_id: W, product_id: 1, category: 'fg', product_name: 'Zulu', balance: 2 },
    { workspace_id: W, product_id: 2, category: 'fg', product_name: 'Alpha', balance: 5 },
    { workspace_id: B, product_id: 1, category: 'fg', product_name: 'Foreign', balance: 99 },
  ];
  const h = warehouseHarness({
    v_warehouse_stock_balance: balances,
    v_warehouse_batch_stock: [
      { workspace_id: W, product_id: 1, batch_id: 1, expired_date: null },
      { workspace_id: W, product_id: 1, batch_id: 2, expired_date: '2027-01-01' },
      { workspace_id: W, product_id: 2, batch_id: 3, expired_date: '2026-12-01' },
      { workspace_id: B, product_id: 1, batch_id: 4, expired_date: '2026-11-01' },
    ],
  });
  assert.deepEqual((await h.reads.getStockBalance()).map(row => row.product_name), ['Alpha', 'Zulu']);
  assert.deepEqual(await h.reads.getStockBalance(1), [balances[0]]);
  assert.deepEqual((await h.reads.getStockByBatch(1)).map(row => row.batch_id), [2, 1]);
  assert.deepEqual((await h.reads.getStockByBatch()).map(row => row.batch_id), [3, 2, 1]);
  h.control.workspaceId = B;
  assert.deepEqual((await h.reads.getStockBalance()).map(row => row.product_name), ['Foreign']);
});

test('batch lookup enforces product ownership, defaults to active batches and preserves null-expiry ordering', async () => {
  const h = warehouseHarness({
    warehouse_products: [product(), product(2, { owner_workspace_id: B })],
    warehouse_batches: [
      { id: 1, workspace_id: W, warehouse_product_id: 1, is_active: true, expired_date: null, created_at: '2026-01-01' },
      { id: 2, workspace_id: W, warehouse_product_id: 1, is_active: true, expired_date: '2027-01-01', created_at: '2026-02-01' },
      { id: 3, workspace_id: W, warehouse_product_id: 1, is_active: false, expired_date: '2026-01-01', created_at: '2026-01-01' },
      { id: 4, workspace_id: B, warehouse_product_id: 1, is_active: true, expired_date: '2026-01-01' },
    ],
  });
  assert.deepEqual((await h.reads.getBatches(1)).map(row => row.id), [2, 1]);
  assert.deepEqual((await h.reads.getBatches(1, { includeInactive: true })).map(row => row.id), [2, 1, 3]);
  const reads = h.calls.length;
  await assert.rejects(h.reads.getBatches(2), /workspace aktif/);
  assert.deepEqual(h.calls.slice(reads).map(call => call.table), ['warehouse_products']);
});

test('ledger totals page past 1000 rows, keep operational history, and honor cutoff/product/date boundaries', async () => {
  const h = warehouseHarness({ warehouse_stock_ledger: [
    ...Array.from({ length: 1001 }, (_, i) => ledger(i + 1)),
    ledger(1002, { quantity: -3, movement_type: 'OUT', reference_type: 'scalev_order', created_at: '2026-05-01T06:59:59.000Z' }),
    ledger(1003, { quantity: -4, movement_type: 'OUT', reference_type: 'rts', created_at: GO_LIVE }),
    ledger(1004, { quantity: 999, workspace_id: B }),
    ledger(1005, { quantity: 999, warehouse_product_id: 2 }),
  ] });
  assert.equal(await h.reads.getLedgerQuantitySum({ productId: 1, shipmentGoLiveAt: GO_LIVE }), 1998);
  assert.ok(h.calls.some(call => call.bounds?.[0] === 1000));
  assert.equal(await h.reads.getLedgerQuantitySum({ productId: 1 }), 2002, 'system rows stay hidden without go-live');
  assert.equal(await h.reads.getLedgerQuantitySum({ productId: 1, shipmentGoLiveAt: GO_LIVE, beforeDateExclusive: '2026-05-02T00:00:00.000Z' }), -4);
  assert.equal(await h.reads.getLedgerQuantitySum({ productId: 1, shipmentGoLiveAt: GO_LIVE, dateFrom: '2026-05-02T00:00:00.000Z', dateTo: '2026-05-02T00:00:00.000Z' }), 2002);
});

test('daily summary starts at go-live on its Jakarta date and preserves signed totals and product sorting', async () => {
  const row = (id: number, movement_type: string, quantity: number, extra = {}) => ledger(id, { movement_type, quantity, created_at: GO_LIVE, warehouse_products: { name: 'Zulu', category: 'fg', entity: 'RLB' }, ...extra });
  const h = warehouseHarness({ workspaces: [workspace()], warehouse_stock_ledger: [
    row(1, 'IN', 100, { created_at: '2026-05-01T06:59:59.000Z' }),
    row(2, 'IN', 10), row(3, 'TRANSFER_IN', 2), row(4, 'OUT', -3),
    row(5, 'TRANSFER_OUT', -1), row(6, 'DISPOSE', -2), row(7, 'ADJUST', -1),
    row(8, 'IN', 999, { workspace_id: B }),
    row(9, 'IN', 999, { created_at: '2026-05-01T17:00:00.000Z' }),
    row(10, 'IN', 4, { warehouse_product_id: 2, warehouse_products: { name: 'Alpha', category: 'fg', entity: 'RLB' } }),
  ] });
  assert.deepEqual(await h.reads.getDailyMovementSummary('2026-05-01'), [
    { product_id: 2, product_name: 'Alpha', category: 'fg', entity: 'RLB', total_in: 4, total_out: 0, total_adjust: 0, net_change: 4 },
    { product_id: 1, product_name: 'Zulu', category: 'fg', entity: 'RLB', total_in: 12, total_out: -6, total_adjust: -1, net_change: 5 },
  ]);
  assert.equal((await h.reads.getDailyMovementSummary('2026-05-02'))[0].total_in, 999, 'later dates start at Jakarta midnight');
});

test('daily summary aggregates multiple database pages without dropping rows', async () => {
  const h = warehouseHarness({ workspaces: [workspace()], warehouse_stock_ledger: Array.from({ length: 1001 }, (_, i) => ledger(i + 1, { warehouse_products: { name: 'Alpha', category: 'fg', entity: 'RLB' } })) });
  assert.equal((await h.reads.getDailyMovementSummary('2026-05-02'))[0].total_in, 2002);
});

test('WIP history combines conversion rows once, chooses its target timestamp, and isolates the workspace', async () => {
  const wip = product(1, { category: 'wip', unit: 'pcs' });
  const fg = product(2, { category: 'fg', name: 'Finished' });
  const line = (id: number, extra = {}) => ledger(id, { warehouse_products: wip, warehouse_batches: { batch_code: 'B-1' }, profiles: { full_name: 'Operator' }, ...extra });
  const h = warehouseHarness({ warehouse_products: [wip, fg], warehouse_stock_ledger: [
    line(1, { quantity: -3, movement_type: 'OUT', reference_id: 'conv-1', created_at: '2026-05-02T00:00:00Z' }),
    line(2, { quantity: 2, warehouse_product_id: 2, warehouse_products: fg, reference_id: 'conv-1', created_at: '2026-05-02T00:00:01Z', notes: 'Converted' }),
    line(3, { quantity: 4, reference_id: null, created_at: '2026-05-03T00:00:00Z' }),
    line(4, { workspace_id: B, quantity: 999, reference_id: 'conv-1' }),
  ] });
  const result = await h.reads.getWipEventHistory();
  assert.equal(result.length, 2); assert.equal(result[0].event_kind, 'in');
  const conversion = result[1];
  assert.equal(conversion.event_kind, 'conversion'); assert.equal(conversion.row_count, 2);
  assert.equal(conversion.event_at, '2026-05-02T00:00:01Z'); assert.equal(conversion.quantity, 2);
  assert.equal(conversion.actor_name, 'Operator'); assert.equal(conversion.note, 'Converted');
  assert.equal(conversion.source_lines[0].quantity, 3); assert.equal(conversion.target_lines[0].product_name, 'Finished');
  assert.equal((await h.reads.getWipEventHistory(1)).length, 1);
});

test('go-live reads workspace configuration and retains completed-opname fallback', async () => {
  const h = warehouseHarness({ workspaces: [workspace(), { id: B, settings: {} }], warehouse_stock_opname_sessions: [
    { id: 1, workspace_id: B, status: 'completed', opname_date: '2026-04-21', completed_at: '2026-04-21T06:00:00.000Z' },
    { id: 2, workspace_id: W, status: 'completed', opname_date: '2026-04-21', completed_at: '2026-05-01T08:00:00.000Z' },
  ] });
  const configured = await h.reads.getWarehouseGoLiveState();
  assert.equal(configured.goLiveAt, GO_LIVE); assert.equal(configured.baselineDate, '2026-04-30');
  h.control.workspaceId = B;
  assert.equal((await h.reads.getWarehouseGoLiveState()).goLiveAt, '2026-04-21T07:00:00.000Z');
  h.db.warehouse_stock_opname_sessions = [];
  assert.equal((await h.reads.getWarehouseGoLiveState()).goLiveAt, null);
  h.db.workspaces[1].settings.warehouse_go_live_at = 'not-a-date';
  await assert.rejects(h.reads.getWarehouseGoLiveState(), /tidak valid/);
});

test('empty read results and database errors preserve their public contract', async () => {
  const h = warehouseHarness();
  assert.deepEqual(await h.reads.getStockBalance(), []);
  assert.deepEqual(await h.reads.getStockByBatch(), []);
  assert.deepEqual(await h.reads.getWipEventHistory(), []);
  assert.deepEqual(await h.reads.getLedgerHistory(), []);
  assert.equal(await h.reads.getLedgerQuantitySum({ productId: 1 }), 0);
  assert.deepEqual(await h.reads.getDailyMovementSummary('2026-05-01'), []);
  h.control.fail = () => 'Read unavailable';
  for (const call of [() => h.reads.getStockBalance(), () => h.reads.getStockByBatch(), () => h.reads.getWipEventHistory(), () => h.reads.getLedgerHistory(), () => h.reads.getLedgerQuantitySum({ productId: 1 }), () => h.reads.getDailyMovementSummary('2026-05-01'), () => h.reads.getWarehouseGoLiveState()]) {
    await assert.rejects(call(), { message: 'Read unavailable' });
  }
});

// The legacy server-action entry points must preserve results, authorization and effects.
test('legacy Warehouse exports preserve the extracted read and master action contracts', async () => {
  const cases: Record<string, unknown[]> = {
    getWarehouseGoLiveState: [], getStockBalance: [1], getWipEventHistory: [1],
    getStockByBatch: [1], getLedgerHistory: [{ productId: 1 }],
    getLedgerQuantitySum: [{ productId: 1 }], getDailyMovementSummary: ['2026-05-02'], getBatches: [1],
    getProductsFull: [], getProducts: [], createProduct: [product()], updateProduct: [1, { name: 'Changed' }], deactivateProduct: [1],
    getVendors: [], createVendor: [{ name: 'New' }], updateVendor: [1, { name: 'Changed' }], deleteVendor: [1],
    getScalevMappings: ['mapped'], getScalevFrequencies: [], getScalevPriceTiers: [], updateScalevMapping: [1, 1], syncScalevProductNames: [],
    getWarehouseBusinessMappings: [], updateWarehouseBusinessMapping: [1, 'is_active', false],
    createWarehouseBusinessMapping: ['RLB', 'JHN', 'JKT'], removeWarehouseBusinessMapping: [1],
  };
  const seed = {
    workspaces: [workspace()], warehouse_products: [product()], warehouse_stock_ledger: [ledger(1)],
    warehouse_vendors: [{ id: 1, workspace_id: W, name: 'Vendor' }],
    warehouse_scalev_mapping: [{ id: 1, workspace_id: W, scalev_product_name: 'Alpha', warehouse_product_id: null, is_ignored: false, deduct_qty_multiplier: 1 }],
    warehouse_business_mapping: [{ id: 1, workspace_id: W, business_code: 'RLB', deduct_entity: 'RLB', deduct_warehouse: 'BTN', is_active: true, is_primary: true }],
  };
  for (const [name, args] of Object.entries(cases)) {
    const direct = warehouseHarness(seed), legacy = warehouseHarness(seed);
    const action = { ...direct.reads, ...direct.masters }[name as keyof (typeof direct.reads & typeof direct.masters)] as Function;
    const wrapper = legacy.actions[name as keyof typeof legacy.actions] as Function;
    assert.deepEqual(await wrapper(...args), await action(...args), name);
    assert.deepEqual(legacy.db, direct.db, name + ' persisted data');
    assert.deepEqual(legacy.auditLogs, direct.auditLogs, name + ' audit');
    assert.deepEqual(legacy.calls, direct.calls, name + ' queries');
    assert.deepEqual(legacy.rpcCalls, direct.rpcCalls, name + ' RPC');
    assert.deepEqual(legacy.permissions, direct.permissions, name + ' permissions');
    legacy.control.denyTab = true;
    const count = legacy.calls.length;
    await assert.rejects(wrapper(...args), /Forbidden/);
    assert.equal(legacy.calls.length, count, name + ' rejected before persistence');
  }
});

test('stock check reads only the last report for the active workspace and cannot trigger scans', async () => {
  const h = warehouseHarness({ warehouse_stock_checks: [{ workspace_id: W, products_checked: 42, issues: [] }] });
  assert.equal((await h.reads.getWarehouseStockCheck())?.products_checked, 42);
  h.control.workspaceId = B;
  assert.equal(await h.reads.getWarehouseStockCheck(), null);
  h.control.fail = () => 'Report unavailable';
  await assert.rejects(h.reads.getWarehouseStockCheck(), { message: 'Report unavailable' });
  assert.deepEqual(h.rpcCalls, []);
});

test('RTS batches read ten products together and exclude lots from another workspace', async () => {
  const ids = Array.from({ length: 10 }, (_, i) => i + 1);
  const h = warehouseHarness({
    warehouse_products: ids.map(id => product(id)),
    warehouse_batches: [
      ...ids.map(id => ({ id, warehouse_product_id: id, workspace_id: W, is_active: false })),
      { id: 90, warehouse_product_id: 1, workspace_id: B, is_active: true },
      { id: 91, warehouse_product_id: 1, workspace_id: W, is_active: true },
    ],
  });
  const lots = await h.reads.getRtsBatches([...ids, 1]);
  assert.deepEqual(lots[1].map(row => row.id), [91, 1]);
  assert.equal(lots[10][0].id, 10);
  assert.deepEqual(h.calls.map(c => c.table), ['warehouse_products', 'warehouse_batches']);
});

test('RTS batches reject invalid or foreign products before listing any batches', async () => {
  const h = warehouseHarness({ warehouse_products: [product(), product(2, { owner_workspace_id: B })] });
  assert.deepEqual(await h.reads.getRtsBatches([]), {});
  await assert.rejects(h.reads.getRtsBatches([1, 1.5]), /tidak valid/);
  await assert.rejects(h.reads.getRtsBatches([1, 2]), /workspace aktif/);
  assert.deepEqual(h.calls.map(c => c.table), ['warehouse_products']);
});

test('RTS batches include later pages and never return a partial selection on read failure', async () => {
  const h = warehouseHarness({
    warehouse_products: [product(), product(2)],
    warehouse_batches: Array.from({ length: 1001 }, (_, i) =>
      ({ id: i + 1, warehouse_product_id: 1, workspace_id: W, is_active: true })),
  });
  const lots = await h.reads.getRtsBatches([1, 2]);
  assert.equal(lots[1].length, 1001);
  assert.deepEqual(lots[2], []);
  h.control.fail = table => table === 'warehouse_batches' ? 'offline' : null;
  await assert.rejects(h.reads.getRtsBatches([1]), { message: 'offline' });
});

const dailyWorkspace = () => workspace({ warehouse_reconcile_mode: 'legacy_attribution' });

test('Daily reads check Warehouse access before any queries and protect repair separately', async () => {
  const h = warehouseHarness();
  h.control.denyTab = true;
  await assert.rejects(h.actions.getDeductionLog('2026-05-02'), /Forbidden/);
  await assert.rejects(h.actions.getUndeductedOrders('2026-05-02'), /Forbidden/);
  h.control.denyTab = false;
  h.control.denyPermission = true;
  await assert.rejects(h.actions.backfillSingleOrder('A'), /Forbidden/);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.rpcCalls, []);
});

test('Daily queue enforces cutoff, scopes and clamps RPC pagination and decodes only valid product lines', async () => {
  const h = warehouseHarness({ workspaces: [dailyWorkspace()] });
  h.control.rpcData.warehouse_daily_undeducted_orders = [{
    order_id: 'A', total_count: '503', problem: 'unknown', product_lines: JSON.stringify([
      { product_name: 'Tea', quantity: '2' }, { product_name: 'Skip', quantity: 0 },
    ]),
  }];
  assert.equal((await h.actions.getUndeductedOrders('2026-04-30')).totalCount, 0);
  assert.equal((await h.actions.getUndeductedOrders('2026-05-01')).totalCount, 0);
  assert.equal(h.rpcCalls.length, 0);
  const page = await h.actions.getUndeductedOrders('2026-05-02', { limit: 650, offset: 500 });
  assert.deepEqual(h.rpcCalls, [{ name: 'warehouse_daily_undeducted_orders',
    args: { p_workspace_id: W, p_date: '2026-05-02', p_limit: 500, p_offset: 500 } }]);
  assert.deepEqual(page.rows[0].product_lines, [{ product_name: 'Tea', quantity: 2 }]);
  assert.deepEqual([page.totalCount, page.hasMore, page.offset, page.limit], [503, true, 500, 500]);
});

test('Daily deduction summary uses scoped RPC totals even for historical dates', async () => {
  const h = warehouseHarness();
  h.control.rpcData.workspace_daily_deduction_summary = [{
    scalev_product: 'Tea', warehouse_product: 'Tea FG', entity: 'JHN', total_qty: '8', order_count: '4', total_unique_orders: '3',
  }];
  const log = await h.actions.getDeductionLog('2026-04-30');
  assert.deepEqual(h.rpcCalls, [{ name: 'workspace_daily_deduction_summary', args: { p_workspace_id: W, p_date: '2026-04-30' } }]);
  assert.deepEqual([log.totalUniqueOrders, log.rows[0].total_qty, log.rows[0].order_count, log.rows[0].business_codes], [3, 8, 4, '']);
  assert.equal(h.calls.length, 0);
});

test('Daily log fallback pages past 1000 OUT entries and groups unique orders inside the active workspace', async () => {
  const out = (id: number, extra = {}) => ledger(id, { movement_type: 'OUT', quantity: -2, reference_type: 'scalev_order',
    reference_id: 'A', scalev_order_id: 3, notes: 'Auto: Tea x2', warehouse_products: { name: 'Tea FG', entity: 'JHN' }, ...extra });
  const h = warehouseHarness({ warehouse_stock_ledger: [
    ...Array.from({ length: 1001 }, (_, i) => out(i + 1)), out(1002, { workspace_id: B }),
    out(1003, { movement_type: 'IN' }), out(1004, { created_at: '2026-05-02T17:00:00Z' }),
  ], scalev_orders: [{ id: 3, order_id: 'A', workspace_id: W, business_code: 'RTI' },
    { id: 4, order_id: 'A', workspace_id: B, business_code: 'OTHER' }] });
  h.control.rpcError = 'function workspace_daily_deduction_summary does not exist';
  const log = await h.actions.getDeductionLog('2026-05-02');
  assert.deepEqual(log, { totalUniqueOrders: 1, rows: [{ scalev_product: 'Tea', warehouse_product: 'Tea FG',
    total_qty: 2002, order_count: 1, entity: 'JHN', business_codes: 'RTI' }] });
  assert.ok(h.calls.some(c => c.bounds?.[0] === 1000));
  assert.ok(h.calls.every(c => c.operation === 'read'));
});

test('Daily RPC errors other than missing functions do not trigger fallback reads', async () => {
  const h = warehouseHarness({ workspaces: [dailyWorkspace()] });
  h.control.rpcError = 'unavailable';
  await assert.rejects(h.actions.getDeductionLog('2026-05-02'), { message: 'unavailable' });
  await assert.rejects(h.actions.getUndeductedOrders('2026-05-02'), { message: 'unavailable' });
  assert.ok(h.calls.every(c => c.table === 'workspaces'));
});

test('Daily fallback scopes shipped orders by Jakarta day and nets reversals per order and product', async () => {
  const order = (id: number, extra = {}) => ({
    id, order_id: 'ORDER-' + id, workspace_id: W, business_code: 'RTI', status: 'shipped',
    shipped_time: '2026-05-01T17:00:00.000Z', ...extra,
  });
  const entry = (id: number, quantity: number, extra = {}) => ledger(id, {
    reference_type: 'scalev_order', scalev_order_id: 1, reference_id: 'OLD-REF', quantity, ...extra,
  });
  const h = warehouseHarness({
    scalev_orders: [order(1), order(2, { status: 'completed' }), order(3, { workspace_id: B }),
      order(4, { status: 'cancelled' }), order(5, { shipped_time: '2026-05-02T17:00:00.000Z' })],
    warehouse_stock_ledger: [
      entry(1, -7), entry(2, 2), entry(3, -3, { workspace_id: B }),
      entry(4, -1, { warehouse_product_id: 2 }), entry(5, 1, { warehouse_product_id: 2 }),
      entry(6, -6, { scalev_order_id: 2 }), entry(7, -1, { reference_type: 'manual' }),
    ],
  });
  const reads = h.load('warehouse-daily-orders-internal') as typeof import('../lib/warehouse-daily-orders-internal');
  const client = h.client as unknown as Parameters<typeof reads.fetchScalevOrdersForDate>[0];
  const orders = await reads.fetchScalevOrdersForDate(client, '2026-05-02', W);
  assert.deepEqual(orders.map(row => row.id), [1, 2]);
  const net = await reads.fetchOutstandingLedgerByOrderProduct(client, orders, W);
  assert.deepEqual(net, new Map([['ORDER-1', new Map([[1, 5]])], ['ORDER-2', new Map([[1, 6]])]]));
  h.db.warehouse_stock_ledger.push(
    entry(8, -2, { scalev_order_id: null, reference_id: 'ORDER-1' }),
    entry(9, -4, { scalev_order_id: 77, reference_id: 'ORDER-1' }),
    entry(10, -5, { scalev_order_id: null, reference_id: 'ORDER-1', workspace_id: B }),
  );
  const mixed = await reads.fetchOutstandingLedgerByOrderProduct(client, orders, W);
  assert.equal(mixed.get('ORDER-1')?.get(1), 7);
  assert.ok(h.calls.every(c => c.operation === 'read'));
});
