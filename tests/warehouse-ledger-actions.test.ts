import assert from 'node:assert/strict';
import test from 'node:test';
import { warehouseHarness, WORKSPACE as W, OTHER_WORKSPACE as B } from './helpers/warehouse-actions-harness';

const product = (id = 1, extra = {}) => ({ id, owner_workspace_id: W, name: 'Sample Product', entity: 'RLB', warehouse: 'BTN', is_active: true, ...extra });
const batch = (id = 1, extra = {}) => ({ id, workspace_id: W, warehouse_product_id: 1, batch_code: 'BATCH-A', current_qty: 10, initial_qty: 10, expired_date: '2027-01-01', cost_per_unit: 100, is_active: true, ...extra });
const ledger = (id = 1, extra = {}) => ({ id, workspace_id: W, warehouse_product_id: 1, quantity: 10, running_balance: 10, movement_type: 'IN', reference_type: 'manual', created_at: '2026-05-02T00:00:00Z', ...extra });
const stock = () => ({ warehouse_products: [product(), product(2, { entity: 'JHN' }), product(3, { owner_workspace_id: B })], warehouse_batches: [batch(), batch(3, { workspace_id: B, warehouse_product_id: 3 })], warehouse_stock_ledger: [ledger(), ledger(2, { workspace_id: B, quantity: 999 })] });
const writes = (h: ReturnType<typeof warehouseHarness>) => h.calls.filter(call => call.operation !== 'read');

for (const denial of ['denyTab', 'denyPermission'] as const) {
  test(`stock movements and opname require ${denial === 'denyTab' ? 'Warehouse access' : 'operation permission'} before touching data`, async () => {
    const h = warehouseHarness(stock()); h.control[denial] = true;
    await assert.rejects(h.actions.recordStockIn(1, 1, 2), /Forbidden/);
    await assert.rejects(h.actions.recordTransfer(1, 1, 2, 'RLB', 'JHN', 'BTN', 'BTN', undefined, crypto.randomUUID()), /Forbidden/);
    assert.equal((await h.actions.approveStockOpname(1, {})).success, false);
    assert.equal(h.calls.length, 0);
  });
}

test('stock-in rejects another workspace product or batch and mismatched product/batch without writing', async () => {
  const h = warehouseHarness(stock());
  await assert.rejects(h.actions.recordStockIn(3, null, 2), /workspace aktif/);
  await assert.rejects(h.actions.recordStockIn(1, 3, 2), /workspace aktif/);
  await assert.rejects(h.actions.recordStockIn(2, 1, 2), /Batch tidak cocok/);
  await assert.rejects(h.actions.recordStockIn(1, 1, 0), /positive/);
  assert.deepEqual(writes(h), []);
});

test('stock-in updates batch and workspace-local balance with the authenticated actor', async () => {
  const h = warehouseHarness(stock());
  const result = await h.actions.recordStockIn(1, 1, 3, 'manual', 'RECEIPT-1', 'Received');
  assert.equal(h.db.warehouse_batches[0].current_qty, 13);
  assert.equal(result.running_balance, 13, 'another workspace balance must not contribute');
  assert.equal(result.quantity, 3);
  assert.equal(result.workspace_id, W);
  assert.equal(result.created_by, 'actor');
  assert.equal(result.reference_id, 'RECEIPT-1');
  assert.ok(h.permissions.includes('wh:stock_masuk'));
});

test('legacy transfer delegates once with the authenticated workspace and actor', async () => {
  const h = warehouseHarness(stock());
  const operationId = crypto.randomUUID();
  const transfer = { id: 12, quantity: 4 };
  h.control.rpcData.warehouse_transfer_stock = { transfer, product_name: 'Sample Product', replayed: false };
  const result = await h.actions.recordTransfer(1, 1, 4, 'RLB', 'JHN', 'BTN', 'BTN', 'test', operationId);
  assert.deepEqual(result, transfer);
  assert.deepEqual(h.rpcCalls, [{ name: 'warehouse_transfer_stock', args: {
    p_workspace_id: W, p_actor_id: 'actor', p_operation_id: operationId, p_product_id: 1, p_batch_id: 1,
    p_quantity: 4, p_from_entity: 'RLB', p_to_entity: 'JHN', p_from_warehouse: 'BTN', p_to_warehouse: 'BTN', p_notes: 'test',
  } }]);
  assert.deepEqual(writes(h), []);
});

test('legacy transfer never falls back to separate writes on a database or transport failure', async () => {
  const h = warehouseHarness(stock());
  const operationId = crypto.randomUUID();
  const send = () => h.actions.recordTransfer(1, 1, 4, 'RLB', 'JHN', 'BTN', 'BTN', undefined, operationId);
  h.control.rpcError = 'Ledger unavailable';
  await assert.rejects(send(), /Ledger unavailable/);
  h.control.rpcThrows = true;
  await assert.rejects(send(), /RPC transport failed/);
  assert.deepEqual(h.rpcCalls[0], h.rpcCalls[1]);
  assert.deepEqual(writes(h), []);
  assert.deepEqual(h.notifications, []);
});

test('legacy opname approval delegates once to the same scoped transaction', async () => {
  const h = warehouseHarness(stock());
  h.control.rpcData.warehouse_approve_opname = 1;
  assert.deepEqual(await h.actions.approveStockOpname(10, { 1: [1, 10, 7, false] }), { success: true, data: { adjustedCount: 1 } });
  assert.deepEqual(h.rpcCalls, [{ name: 'warehouse_approve_opname', args: {
    p_workspace_id: W, p_session_id: 10, p_actor_id: 'actor', p_reviewed: { 1: [1, 10, 7, false] },
  } }]);
  assert.deepEqual(writes(h), []);
});

test('a legacy approval transport error never falls back to individual adjustments', async () => {
  const h = warehouseHarness(stock());
  h.control.rpcThrows = true;
  assert.deepEqual(await h.actions.approveStockOpname(10, { 1: [1, 10, 7, false] }), { success: false, error: 'RPC transport failed' });
  assert.equal(h.rpcCalls.length, 1);
  assert.deepEqual(writes(h), []);
});

const GO_LIVE = '2026-05-01T00:00:00Z';
function reconciliation() {
  return {
    ...stock(),
    workspaces: [{ id: W, settings: { warehouse_go_live_at: GO_LIVE, warehouse_reconcile_mode: 'strict_mapping' } }],
    scalev_orders: [{ id: 20, workspace_id: W, order_id: 'ORDER-20', business_code: 'RLB', status: 'shipped', shipped_time: '2026-05-02T00:00:00Z' }],
    scalev_order_lines: [{ id: 1, workspace_id: W, scalev_order_id: 20, product_name: 'Sample Product', quantity: 2 }],
    warehouse_business_mapping: [{ id: 1, workspace_id: W, business_code: 'RLB', deduct_entity: 'RLB', deduct_warehouse: 'BTN', is_active: true, is_primary: true }],
    warehouse_scalev_mapping: [{ workspace_id: W, scalev_product_name: 'Sample Product', warehouse_product_id: 1, deduct_qty_multiplier: 1, is_ignored: false }],
  };
}

test('reconciliation requires an explicit workspace and never reads a foreign order', async () => {
  const h = warehouseHarness(reconciliation());
  await assert.rejects(h.actions.reconcileScalevOrderWarehouse('ORDER-20', 20), /workspace_id/);
  assert.equal(h.calls.length, 0);
  await assert.rejects(h.actions.reconcileScalevOrderWarehouse('ORDER-20', 20, B), /tidak ditemukan/);
  assert.deepEqual(writes(h), []); assert.deepEqual(h.rpcCalls, []);
});

test('pre-go-live reconciliation skips stock changes', async () => {
  const h = warehouseHarness(reconciliation());
  h.db.scalev_orders[0].shipped_time = '2026-04-01T00:00:00Z';
  assert.equal((await h.actions.reconcileScalevOrderWarehouse('ORDER-20', 20, W)).action, 'skipped_pre_go_live');
  assert.deepEqual(writes(h), []); assert.deepEqual(h.rpcCalls, []);
});

test('shipped orders dispatch the scoped FIFO RPC; matching existing deductions are left untouched', async () => {
  const h = warehouseHarness(reconciliation());
  assert.equal((await h.actions.reconcileScalevOrderWarehouse('ORDER-20', 20, W)).action, 'deducted');
  assert.equal(h.rpcCalls.length, 1);
  const args = h.rpcCalls[0].args;
  assert.equal(args.p_workspace_id, W); assert.equal(args.p_product_id, 1); assert.equal(args.p_quantity, 2);
  assert.equal(args.p_scalev_order_id, 20); assert.equal(args.p_reference_id, 'ORDER-20');
  assert.equal(args.p_created_at, '2026-05-02T00:00:00Z');
  // Fixture represents the persisted RPC result; SQL FIFO itself is outside this unit test.
  h.db.warehouse_stock_ledger.push(ledger(3, { quantity: -2, movement_type: 'OUT', reference_type: 'scalev_order', reference_id: 'ORDER-20', scalev_order_id: 20, batch_id: 1 }));
  for (let repeat = 0; repeat < 2; repeat++) {
    assert.equal((await h.actions.reconcileScalevOrderWarehouse('ORDER-20', 20, W)).action, 'unchanged');
  }
  assert.equal(h.rpcCalls.length, 1); assert.deepEqual(writes(h), []);
});

test('cancelled order reverses only its workspace deduction once and restores its batch', async () => {
  const h = warehouseHarness(reconciliation());
  h.db.scalev_orders[0].status = 'cancelled';
  h.db.warehouse_batches[0].current_qty = 8;
  h.db.warehouse_stock_ledger.push(ledger(3, { quantity: -2, movement_type: 'OUT', reference_type: 'scalev_order', reference_id: 'ORDER-20', scalev_order_id: 20, batch_id: 1 }));
  h.db.warehouse_stock_ledger.push(ledger(4, { workspace_id: B, quantity: -5, movement_type: 'OUT', reference_type: 'scalev_order', reference_id: 'ORDER-20', scalev_order_id: 20, batch_id: 3 }));
  assert.equal((await h.actions.reconcileScalevOrderWarehouse('ORDER-20', 20, W)).action, 'reversed');
  assert.equal(h.db.warehouse_batches[0].current_qty, 10);
  assert.equal(h.db.warehouse_batches[1].current_qty, 10);
  assert.equal(h.db.warehouse_stock_ledger.at(-1)!.quantity, 2);
  assert.equal(h.db.warehouse_stock_ledger.at(-1)!.workspace_id, W);
  assert.equal(h.db.warehouse_stock_ledger.at(-1)!.running_balance, 10);
  assert.ok(!('running_balance' in writes(h).find(c => c.table === 'warehouse_stock_ledger')!.payload!));
  assert.equal((await h.actions.reconcileScalevOrderWarehouse('ORDER-20', 20, W)).action, 'unchanged');
  assert.deepEqual(h.rpcCalls, []);
});

test('reconciliation rejects foreign mapping targets and surfaces FIFO failures', async () => {
  const h = warehouseHarness(reconciliation());
  h.db.warehouse_products[0].owner_workspace_id = B;
  const partial = await h.actions.reconcileScalevOrderWarehouse('ORDER-20', 20, W);
  assert.equal(partial.action, 'partial'); assert.deepEqual(partial.unmapped_products, ['Sample Product']);
  assert.deepEqual(h.rpcCalls, []);
  h.db.warehouse_products[0].owner_workspace_id = W;
  h.control.rpcError = 'FIFO unavailable';
  await assert.rejects(h.actions.reconcileScalevOrderWarehouse('ORDER-20', 20, W), { message: 'FIFO unavailable' });
});

test('ledger history fills the requested page after hiding pre-go-live system rows and scopes order dates', async () => {
  const h = warehouseHarness({
    warehouse_stock_ledger: [
      ledger(1, { reference_type: 'scalev_order', reference_id: 'OLD', created_at: '2026-04-30T00:00:00Z' }),
      ledger(2, { reference_type: 'rts', created_at: '2026-04-29T00:00:00Z' }),
      ledger(3, { reference_type: 'manual', created_at: '2026-04-28T00:00:00Z' }),
      ledger(4, { reference_type: 'transfer', created_at: '2026-04-27T00:00:00Z' }),
      ledger(5, { workspace_id: B, created_at: '2026-06-01T00:00:00Z' }),
      ledger(6, { reference_type: 'scalev_order', reference_id: 'NEW', created_at: '2026-05-02T00:00:00Z' }),
    ],
    scalev_orders: [
      { order_id: 'NEW', workspace_id: W, shipped_time: '2026-05-02T00:00:00Z' },
      { order_id: 'NEW', workspace_id: B, shipped_time: '2025-01-01T00:00:00Z' },
    ],
  });
  const rows = await h.actions.getLedgerHistory({ limit: 3, shipmentGoLiveAt: GO_LIVE });
  assert.deepEqual(rows.map(row => row.id), [6, 3, 4]);
  assert.equal(rows[0].scalev_order_effective_date, '2026-05-02T00:00:00Z');
  assert.deepEqual((await h.actions.getLedgerHistory({ limit: 3 })).map(row => row.id), [3, 4]);
  const dated = await h.actions.getLedgerHistory({ limit: 3, shipmentGoLiveAt: GO_LIVE, dateFrom: '2026-05-01T00:00:00Z', dateTo: '2026-05-03T00:00:00Z', movementType: 'IN', productId: 1 });
  assert.deepEqual(dated.map(row => row.id), [6]);
});

test('ledger postings use the database balance, even beyond the API row limit', async () => {
  const h = warehouseHarness({
    ...stock(),
    warehouse_stock_ledger: [
      ...Array.from({ length: 1050 }, (_, i) => ledger(i + 1, { quantity: 1 })),
      ledger(1051, { workspace_id: B, quantity: 5000 }),
      ledger(1052, { warehouse_product_id: 2, quantity: 2000 }),
    ],
  });
  const result = await h.actions.recordStockIn(1, null, 2);
  assert.equal(result.running_balance, 1052);
  const calls = h.calls.filter(c => c.table === 'warehouse_stock_ledger');
  assert.deepEqual(calls.map(c => c.operation), ['insert']);
  assert.ok(!('running_balance' in calls[0].payload!));
});

test('reclassification reads a single aggregate for the exact workspace and product', async () => {
  const h = warehouseHarness({ v_warehouse_stock_balance: [
    { workspace_id: B, product_id: 1, current_stock: 11000 },
    { workspace_id: W, product_id: 2, current_stock: 5000 },
    { workspace_id: W, product_id: 1, current_stock: '3001.25' },
  ] });
  const { getCurrentBalance } = h.load('warehouse-ledger-internal');
  assert.equal(await getCurrentBalance(h.client, W, 1), 3001.25);
  await assert.rejects(getCurrentBalance(h.client, W, 3));
  assert.ok(h.calls.every(c => c.table === 'v_warehouse_stock_balance'));
});

for (const scope of ['pre_go_live', 'post_go_live']) {
  test('returned order never changes stock on RTS queue schema cache failure ' + scope, async () => {
    const h = warehouseHarness({
      ...reconciliation(),
      warehouse_rts_verifications: [{ id: 8, workspace_id: W, scalev_order_id: 20, status: 'pending' }],
    });
    h.db.workspaces[0].settings.warehouse_reconcile_mode = 'legacy_attribution';
    h.db.scalev_orders[0].status = 'returned';
    if (scope === 'pre_go_live') {
      h.db.scalev_orders[0].shipped_time = '2026-04-01T00:00:00Z';
    } else {
      h.db.warehouse_batches[0].current_qty = 8;
      h.db.warehouse_stock_ledger.push(ledger(3, { quantity: -2, movement_type: 'OUT',
        reference_type: 'scalev_order', reference_id: 'ORDER-20', scalev_order_id: 20, batch_id: 1 }));
    }
    const before = structuredClone(h.db);
    h.control.rpcFailures.push({code: 'PGRST202', message: 'Could not find the function public.warehouse_refresh_rts_queue in the schema cache'});
    await assert.rejects(h.actions.reconcileScalevOrderWarehouse('ORDER-20', 20, W), {code: 'PGRST202'});
    assert.deepEqual(h.db, before);
    assert.deepEqual(writes(h), []);
    assert.deepEqual(h.rpcCalls.map(c => c.name), ['warehouse_refresh_rts_queue']);
    assert.equal(h.rpcCalls[0].args.p_header.scope, scope);
  });
}

function reclassFixture() {
  return warehouseHarness({
    warehouse_products: [
      product(1, { category: 'fg', brand_id: 8, sku: 'SRC', unit: 'box', hpp: 120 }),
      product(2, { category: 'bonus' }),
      product(3, { category: 'wip', owner_workspace_id: B }),
    ],
    warehouse_batches: [batch(), batch(2, { workspace_id: B })],
    warehouse_stock_reclass_requests: [],
    v_warehouse_stock_balance: [{ workspace_id: W, product_id: 1, current_stock: 7 }],
    v_warehouse_product_operational_profiles: [
      { product_id: 1, product_name: 'Sample Product', category: 'fg' },
      { product_id: 2, product_name: 'Sample Product', category: 'bonus' },
      { product_id: 3, product_name: 'Other workspace', category: 'wip' },
    ],
    workspace_memberships: [
      { workspace_id: W, role: 'direktur_ops', status: 'active', user_id: 'actor' },
      { workspace_id: B, role: 'direktur_ops', status: 'active', user_id: 'other' },
    ],
    profiles: [{ id: 'actor', full_name: 'Admin', telegram_chat_id: 'local' },
      { id: 'other', telegram_chat_id: 'foreign' }],
  });
}

const reclassInput = { sourceProductId: 1, targetCategory: 'bonus', quantity: 2, reason: ' Alih kategori ' };

test('reclassification enforces read, request and approval permissions before database access', async () => {
  const h = reclassFixture();
  h.control.denyTab = true;
  await assert.rejects(h.actions.getStockReclassRequests(), /Forbidden/);
  await assert.rejects(h.actions.getWarehouseProductOperationalProfiles(), /Forbidden/);
  h.control.denyTab = false;
  h.control.denyPermission = true;
  await assert.rejects(h.actions.createStockReclassRequest(reclassInput), /Forbidden/);
  await assert.rejects(h.actions.approveStockReclassRequest(1), /Forbidden/);
  await assert.rejects(h.actions.rejectStockReclassRequest(1), /Forbidden/);
  assert.deepEqual(h.permissions, ['warehouse', 'warehouse', 'warehouse', 'wh:reclass_request',
    'warehouse', 'wh:reclass_approve', 'warehouse', 'wh:reclass_approve']);
  assert.equal(h.calls.length + h.rpcCalls.length, 0);
});

test('reclassification only reads operational profiles owned by the active workspace', async () => {
  const h = reclassFixture();
  for (const [filter, expected] of [[undefined, [2, 1]], [[], [2, 1]], [[3, 1, 1], [1]], [[3], []]] as const) {
    const rows = await h.actions.getWarehouseProductOperationalProfiles(filter && [...filter]);
    assert.deepEqual(rows.map(row => row.product_id), expected);
  }
  h.control.workspaceId = B;
  assert.deepEqual((await h.actions.getWarehouseProductOperationalProfiles()).map(row => row.product_id), [3]);
  h.control.fail = table => table === 'warehouse_products' ? 'ownership unavailable' : null;
  await assert.rejects(h.actions.getWarehouseProductOperationalProfiles(), { message: 'ownership unavailable' });
});

test('reclassification enriches only owned products and batches on matching requests', async () => {
  const h = reclassFixture();
  const request = { id: 8, workspace_id: W, requested_by: 'actor', status: 'requested', source_batch_id: 2,
    source_warehouse_product_id: 1, target_warehouse_product_id: 3 };
  h.db.warehouse_stock_reclass_requests.push(request, { ...request, id: 9, workspace_id: B },
    { ...request, id: 10, status: 'applied' });
  const rows = await h.actions.getStockReclassRequests('requested');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 8);
  assert.equal(rows[0].requested_by_profile?.full_name, 'Admin');
  assert.equal(rows[0].source_operational_profile?.product_id, 1);
  assert.equal(rows[0].target_product, null);
  assert.equal(rows[0].target_operational_profile, null);
  assert.equal(rows[0].source_batch, null);
});

test('explicit target outside workspace never falls back to creating a counterpart', async () => {
  const h = reclassFixture();
  await assert.rejects(h.actions.createStockReclassRequest({ ...reclassInput, targetCategory: 'wip',
    targetProductId: 3 }), /target tidak ditemukan/);
  assert.deepEqual(writes(h), []);
  assert.equal(h.notifications.length, 0);
});

test('reclassification rejects foreign batches and insufficient stock before creating a counterpart', async () => {
  const h = reclassFixture();
  const input = { ...reclassInput, targetCategory: 'wip' };
  await assert.rejects(h.actions.createStockReclassRequest({ ...input, sourceBatchId: 2 }), /Batch/);
  await assert.rejects(h.actions.createStockReclassRequest({ ...input, quantity: 8 }), /saldo/);
  await assert.rejects(h.actions.createStockReclassRequest({ ...input, sourceBatchId: 1, quantity: 11 }), /stok batch/);
  await assert.rejects(h.actions.createStockReclassRequest({ ...input, quantity: NaN }), /Quantity/);
  assert.deepEqual(writes(h), []);
  assert.equal(h.notifications.length, 0);
});

test('request uses the selected lot and existing target with scoped notification and no stock mutation', async () => {
  const h = reclassFixture();
  const row = await h.actions.createStockReclassRequest({ ...reclassInput, sourceBatchId: 1,
    targetProductId: 2, notes: ' Catatan ' });
  assert.equal(row.source_batch_code_snapshot, 'BATCH-A');
  assert.equal(row.source_expired_date_snapshot, '2027-01-01');
  assert.equal(row.target_product_auto_created, false);
  assert.equal(row.requested_by, 'actor');
  assert.equal(row.reason, 'Alih kategori');
  assert.equal(row.notes, 'Catatan');
  assert.deepEqual(writes(h).map(call => call.table), ['warehouse_stock_reclass_requests']);
  assert.equal(h.rpcCalls.length, 0);
  assert.equal(h.notifications.length, 1);
  assert.deepEqual(h.notifications[0].slice(0, 2), [W, 'local']);
  assert.match(JSON.stringify(h.notifications[0][3]), /reclass:approve:1/);
  assert.match(JSON.stringify(h.notifications[0][3]), /reclass:reject:1/);
});

test('FIFO request inherits master data only for a new local category and leaves stock unchanged', async () => {
  const h = reclassFixture();
  const row = await h.actions.createStockReclassRequest({ ...reclassInput, targetCategory: ' WIP ' });
  assert.equal(row.source_batch_id, null);
  assert.equal(row.target_product_auto_created, true);
  assert.equal(row.target_warehouse_product_id, 4);
  const target = h.db.warehouse_products.at(-1)!;
  assert.deepEqual([target.owner_workspace_id, target.brand_id, target.unit, target.category, target.hpp,
    target.scalev_product_names], [W, 8, 'box', 'wip', 120, []]);
  assert.deepEqual(writes(h).map(call => call.table), ['warehouse_products', 'warehouse_stock_reclass_requests']);
  assert.equal(h.rpcCalls.length, 0);
});

test('profile pages preserve global category and name order for a large workspace and ID filters', async () => {
  const h = reclassFixture();
  const ids = Array.from({ length: 410 }, (_, index) => 10 + index);
  for (const id of ids) {
    h.db.warehouse_products.push(product(id));
    h.db.v_warehouse_product_operational_profiles.push({
      product_id: id, category: 'fg', product_name: 'A' + String(1000 - id),
    });
  }
  for (const filter of [undefined, [3, 2, ...ids, 1, 2]]) {
    const rows = await h.actions.getWarehouseProductOperationalProfiles(filter);
    assert.deepEqual(rows.map(row => row.product_id), [2, ...ids.slice().reverse(), 1]);
  }
});

test('reclassification rejects invalid source, mismatched lot or inactive source before any writes', async () => {
  const h = reclassFixture();
  h.db.warehouse_batches.push(batch(5, { warehouse_product_id: 2 }));
  h.db.warehouse_products.push(product(4, { is_active: false, category: 'fg' }));
  await assert.rejects(h.actions.createStockReclassRequest({ ...reclassInput, sourceProductId: 3 }), /sumber tidak ditemukan/);
  await assert.rejects(h.actions.createStockReclassRequest({ ...reclassInput, sourceProductId: 4 }), /sumber sudah nonaktif/);
  await assert.rejects(h.actions.createStockReclassRequest({ ...reclassInput, sourceBatchId: 5 }), /Batch tidak cocok/);
  await assert.rejects(h.actions.createStockReclassRequest({ ...reclassInput, sourceBatchId: 0 }), /Batch/);
  await assert.rejects(h.actions.createStockReclassRequest({ ...reclassInput, targetProductId: 0 }), /target tidak ditemukan/);
  await assert.rejects(h.actions.createStockReclassRequest({ ...reclassInput, quantity: Infinity }), /Quantity/);
  assert.deepEqual(writes(h), []);
});

test('request insert failure never notifies, posts a transaction or changes balances', async () => {
  const h = reclassFixture();
  h.control.fail = table => table === 'warehouse_stock_reclass_requests' ? 'request failed' : null;
  const before = structuredClone(h.db);
  await assert.rejects(h.actions.createStockReclassRequest(reclassInput), { message: 'request failed' });
  assert.deepEqual(h.db, before);
  assert.equal(h.notifications.length + h.rpcCalls.length, 0);
});
