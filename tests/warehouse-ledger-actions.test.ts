import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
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
    warehouse_rts_verifications: [],
    workspaces: [{ id: W, settings: { warehouse_go_live_at: GO_LIVE, warehouse_reconcile_mode: 'strict_mapping' } }],
    scalev_orders: [{ id: 20, workspace_id: W, order_id: 'ORDER-20', business_code: 'RLB', status: 'shipped', shipped_time: '2026-05-02T00:00:00Z' }],
    scalev_order_lines: [{ id: 1, workspace_id: W, scalev_order_id: 20, product_name: 'Sample Product', quantity: 2 }],
    warehouse_business_mapping: [{ id: 1, workspace_id: W, business_code: 'RLB', deduct_entity: 'RLB', deduct_warehouse: 'BTN', is_active: true, is_primary: true }],
    warehouse_scalev_mapping: [{ workspace_id: W, scalev_product_name: 'Sample Product', warehouse_product_id: 1, deduct_qty_multiplier: 1, is_ignored: false }],
  };
}

test('reconciliation requires an explicit workspace and never reads a foreign order', async () => {
  const h = warehouseHarness(reconciliation());
  await assert.rejects(h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20), /workspace_id/);
  assert.equal(h.calls.length, 0);
  await assert.rejects(h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20, B), /tidak ditemukan/);
  assert.deepEqual(writes(h), []); assert.deepEqual(h.rpcCalls, []);
});

test('pre-go-live reconciliation skips stock changes', async () => {
  const h = warehouseHarness(reconciliation());
  h.db.scalev_orders[0].shipped_time = '2026-04-01T00:00:00Z';
  assert.equal((await h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20, W)).action, 'skipped_pre_go_live');
  assert.deepEqual(writes(h), []); assert.deepEqual(h.rpcCalls, []);
});

const transaction = 'warehouse_reconcile_scalev_order';
const strictGuard = { synced_at: null, queue: 'keep', lines: [{
  product_name: 'Sample Product', quantity: 2, variant_sku: null, item_name_raw: 'Sample Product',
  item_owner_raw: null, stock_owner_business_code: null,
}] };
test('shipped orders dispatch one atomic FIFO request and skip matching retries', async () => {
  const h = warehouseHarness(reconciliation());
  h.control.rpcData[transaction] = { reversed: 0, deducted: 1 };
  assert.equal((await h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20, W)).action, 'deducted');
  assert.deepEqual(h.rpcCalls, [{ name: transaction, args: {
    p_guard: strictGuard, p_workspace_id: W, p_scalev_order_id: 20, p_order_id: 'ORDER-20', p_status: 'shipped',
    p_effective_at: '2026-05-02T00:00:00Z', p_expected: [],
    p_targets: [{ warehouse_product_id: 1, quantity: 2, notes: `Auto workspace: Sample Product x2 [workspace:${W}]` }],
    p_reversal_note: 'Reversal workspace: reconcile before shipped deduction',
  } }]);
  // Fixture represents the persisted RPC result; SQL FIFO itself is outside this unit test.
  h.db.warehouse_stock_ledger.push(ledger(3, { quantity: -2, movement_type: 'OUT', reference_type: 'scalev_order', reference_id: 'ORDER-20', scalev_order_id: 20, batch_id: 1 }));
  for (let repeat = 0; repeat < 2; repeat++) {
    assert.equal((await h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20, W)).action, 'unchanged');
  }
  assert.equal(h.rpcCalls.length, 1); assert.deepEqual(writes(h), []);
});

test('cancelled order reverses only its workspace deduction once and restores its batch', async () => {
  const h = warehouseHarness(reconciliation());
  h.db.scalev_orders[0].status = 'cancelled';
  h.db.warehouse_batches[0].current_qty = 8;
  h.db.warehouse_stock_ledger.push(ledger(3, { quantity: -2, movement_type: 'OUT', reference_type: 'scalev_order', reference_id: 'ORDER-20', scalev_order_id: 20, batch_id: 1 }));
  h.db.warehouse_stock_ledger.push(ledger(4, { workspace_id: B, quantity: -5, movement_type: 'OUT', reference_type: 'scalev_order', reference_id: 'ORDER-20', scalev_order_id: 20, batch_id: 3 }));
  h.control.rpcData[transaction] = { reversed: 1, deducted: 0 };
  assert.equal((await h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20, W)).action, 'reversed');
  assert.deepEqual(h.rpcCalls, [{ name: transaction, args: {
    p_guard: strictGuard, p_workspace_id: W, p_scalev_order_id: 20, p_order_id: 'ORDER-20', p_status: 'cancelled',
    p_effective_at: '2026-05-02T00:00:00Z', p_targets: [],
    p_expected: [{ warehouse_product_id: 1, batch_id: 1, quantity: 2 }],
    p_reversal_note: 'Reversal workspace: status changed to cancelled',
  } }]);
  assert.deepEqual(writes(h), []);
  // The integration suite verifies the actual batch update, running balance and rollback.
  h.db.warehouse_stock_ledger.push(ledger(5, { quantity: 2, reference_type: 'scalev_order', reference_id: 'ORDER-20', scalev_order_id: 20, batch_id: 1 }));
  assert.equal((await h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20, W)).action, 'unchanged');
  assert.equal(h.rpcCalls.length, 1);
});

test('reconciliation rejects foreign mapping targets and surfaces FIFO failures', async () => {
  const h = warehouseHarness(reconciliation());
  h.db.warehouse_products[0].owner_workspace_id = B;
  const partial = await h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20, W);
  assert.equal(partial.action, 'partial'); assert.deepEqual(partial.unmapped_products, ['Sample Product']);
  assert.deepEqual(h.rpcCalls, []);
  h.db.warehouse_products[0].owner_workspace_id = W;
  h.control.rpcError = 'FIFO unavailable';
  await assert.rejects(h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20, W), { message: 'FIFO unavailable' });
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
    h.control.rpcFailures.push({code: 'PGRST202', message: 'Could not find the function public.warehouse_reconcile_scalev_order in the schema cache'});
    await assert.rejects(h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20, W), {code: 'PGRST202'});
    assert.deepEqual(h.db, before);
    assert.deepEqual(writes(h), []);
    assert.deepEqual(h.rpcCalls.map(c => c.name), [transaction]);
    assert.equal(h.rpcCalls[0].args.p_guard.header.scope, scope);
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

const committedRequest = {
  id: 81, requested_at: '2026-12-15T00:00:00Z', reason: 'Alih kategori', quantity: 2,
  source_product_name_snapshot: 'Sample Product', target_product_name_snapshot: 'Sample Product',
  source_category_snapshot: 'fg', target_category_snapshot: 'bonus', source_warehouse_snapshot: 'BTN',
  source_entity_snapshot: 'RLB', source_batch_code_snapshot: 'BATCH-A', target_product_auto_created: false,
};

test('one scoped RPC creates a request and only the committed snapshots reach local approvers', async () => {
  const h = reclassFixture();
  h.control.rpcData.warehouse_create_reclassification = committedRequest;
  const row = await h.actions.createStockReclassRequest({ ...reclassInput, sourceBatchId: 1,
    targetProductId: 2, notes: ' Catatan ' });
  assert.deepEqual(row, committedRequest);
  assert.deepEqual(h.rpcCalls, [{ name: 'warehouse_create_reclassification', args: {
    p_workspace_id: W, p_actor_id: 'actor', p_source_product_id: 1, p_source_batch_id: 1,
    p_target_product_id: 2, p_target_category: 'bonus', p_quantity: 2,
    p_reason: 'Alih kategori', p_notes: 'Catatan',
  } }]);
  assert.deepEqual(writes(h), []);
  assert.equal(h.notifications.length, 1);
  assert.deepEqual(h.notifications[0].slice(0, 2), [W, 'local']);
  assert.match(String(h.notifications[0][2]), /Batch: BATCH-A/);
  assert.match(JSON.stringify(h.notifications[0][3]), /reclass:approve:81/);
  assert.match(JSON.stringify(h.notifications[0][3]), /reclass:reject:81/);
});

test('FIFO sends null IDs, normalizes category and reports the actual auto-create decision', async () => {
  const h = reclassFixture();
  h.control.rpcData.warehouse_create_reclassification = {
    ...committedRequest, source_batch_code_snapshot: null, target_category_snapshot: 'wip', target_product_auto_created: true,
  };
  await h.actions.createStockReclassRequest({ ...reclassInput, targetCategory: ' WIP ' });
  assert.deepEqual(h.rpcCalls.map(c => [c.args.p_source_batch_id, c.args.p_target_product_id,
    c.args.p_target_category, c.args.p_notes]), [[null, null, 'wip', null]]);
  assert.match(String(h.notifications[0][2]), /Auto-create target: ya/);
  assert.deepEqual(writes(h), []);
});

test('invalid input or missing actor cannot call the request RPC or send notifications', async () => {
  const h = reclassFixture();
  for (const patch of [{ sourceProductId: 0 }, { sourceBatchId: 0 }, { targetProductId: 0 },
    { targetCategory: ' ' }, { quantity: Infinity }, { quantity: NaN }, { quantity: 0 }, { reason: ' ' }]) {
    await assert.rejects(h.actions.createStockReclassRequest({ ...reclassInput, ...patch }));
  }
  h.control.userId = '';
  await assert.rejects(h.actions.createStockReclassRequest(reclassInput), /Pengguna/);
  assert.equal(h.rpcCalls.length + h.notifications.length + writes(h).length, 0);
});

for (const failure of ['rejected', 'transport', 'empty'] as const) {
  test('request RPC ' + failure + ' never falls back to separate writes, retries or notifies', async () => {
    const h = reclassFixture();
    if (failure === 'rejected') h.control.rpcError = 'request failed';
    if (failure === 'transport') h.control.rpcThrows = true;
    await assert.rejects(h.actions.createStockReclassRequest(reclassInput),
      failure === 'rejected' ? /request failed/ : failure === 'transport' ? /transport/ : /Periksa daftar/);
    assert.equal(h.rpcCalls.length, 1);
    assert.equal(h.notifications.length + writes(h).length, 0);
  });
}

function oldDeduction(id: number, extra = {}) {
  return ledger(id, { quantity: -2, movement_type: 'OUT', reference_type: 'scalev_order',
    reference_id: 'ORDER-20', scalev_order_id: 20, batch_id: 1, ...extra });
}

for (const mode of ['legacy_attribution', 'strict_mapping']) {
  test(`${mode} fails closed on missing RPC, transport errors and unconfirmed results`, async () => {
    const h = warehouseHarness(reconciliation());
    h.db.workspaces[0].settings.warehouse_reconcile_mode = mode;
    h.db.warehouse_stock_ledger.push(oldDeduction(3, { quantity: -1 }));
    const run = () => h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20, W);
    h.control.rpcFailures.push({ code: 'PGRST202', message: 'Missing warehouse_reconcile_scalev_order' });
    await assert.rejects(run, { code: 'PGRST202' });
    h.control.rpcThrows = true;
    await assert.rejects(run, /transport/);
    h.control.rpcThrows = false;
    await assert.rejects(run, /tidak valid/);
    assert.deepEqual(h.rpcCalls.map(c => c.name), [transaction, transaction, transaction]);
    for (const { args } of h.rpcCalls) {
      assert.deepEqual(args.p_expected, [{ warehouse_product_id: 1, batch_id: 1, quantity: 1 }]);
      assert.equal(args.p_targets[0].quantity, 2);
    }
    assert.ok(writes(h).every(c => c.table === 'warehouse_rts_verifications'));
  });

  test(`${mode} sums linked and historical entries only within the requested workspace`, async () => {
    const h = warehouseHarness(reconciliation());
    h.db.workspaces[0].settings.warehouse_reconcile_mode = mode;
    h.db.warehouse_stock_ledger.push(
      oldDeduction(3, { quantity: -3, scalev_order_id: null }),
      oldDeduction(4, { quantity: 1, movement_type: 'IN' }),
      oldDeduction(5, { quantity: -5, scalev_order_id: null, workspace_id: B }),
      oldDeduction(6, { quantity: -8, scalev_order_id: 21 }),
    );
    const run = () => h.sync.reconcileScalevOrderWarehouse('ORDER-20', 20, W);
    h.control.rpcData[transaction] = { reversed: 0, deducted: 0 };
    assert.equal((await run()).action, 'unchanged');
    if (mode === 'legacy_attribution') {
      assert.equal(h.rpcCalls[0].args.p_guard.queue, 'cancel');
      assert.deepEqual(h.rpcCalls[0].args.p_targets, []);
      assert.deepEqual(h.rpcCalls[0].args.p_expected, []);
      h.rpcCalls.length = 0;
    } else assert.equal(h.rpcCalls.length, 0);
    h.db.scalev_orders[0].status = 'cancelled';
    h.control.rpcData[transaction] = { reversed: 1, deducted: 0 };
    assert.equal((await run()).action, 'reversed');
    assert.deepEqual(h.rpcCalls[0].args.p_expected, [{ warehouse_product_id: 1, batch_id: 1, quantity: 2 }]);
    assert.deepEqual(h.rpcCalls[0].args.p_targets, []);
  });
}

test('order lookup fails closed when display and database identifiers disagree', async () => {
  const h = warehouseHarness(reconciliation());
  await assert.rejects(h.sync.reconcileScalevOrderWarehouse('OTHER', 20, W), /tidak ditemukan/);
  await assert.rejects(h.sync.reverseWarehouseDeductions(W, 'ORDER-20', 999), /tidak ditemukan/);
  await assert.rejects(h.sync.reverseWarehouseDeductions(B, 'ORDER-20', 20), /tidak ditemukan/);
  assert.deepEqual(h.rpcCalls, []);
  assert.deepEqual(writes(h), []);
});

test('manual repairs require sync permission before reading or writing any orders', async () => {
  const h = warehouseHarness(reconciliation());
  h.control.denyPermission = true;
  await assert.rejects(h.actions.repairPreGoLiveWrongAttributionOrder('ORDER-20', 20), /Forbidden/);
  await assert.rejects(h.actions.backfillWarehouseDeductions('2026-05-02'), /Forbidden/);
  await assert.rejects(h.actions.backfillSingleOrder('ORDER-20'), /Forbidden/);
  assert.equal(h.permissions.filter(k => k === 'wh:mapping_sync').length, 3);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.rpcCalls, []);
});

test('pre-go-live repair only replaces an existing mismatch and audits after confirmed success', async () => {
  const h = warehouseHarness(reconciliation());
  const run = () => h.actions.repairPreGoLiveWrongAttributionOrder('ORDER-20', 20);
  await assert.rejects(run, /bukan order pra-go-live/);
  h.db.scalev_orders[0].shipped_time = '2026-04-30T00:00:00Z';
  assert.equal((await run()).action, 'skipped_no_existing_ledger');
  h.db.warehouse_stock_ledger.push(oldDeduction(3, { warehouse_product_id: 2, batch_id: null }));
  h.control.rpcError = 'rollback';
  await assert.rejects(run, { message: 'rollback' });
  assert.equal(h.auditLogs.length, 0);
  h.control.rpcError = null;
  h.control.rpcData[transaction] = { deducted: 1, reversed: 1 };
  assert.equal((await run()).action, 'repaired_pre_go_live');
  assert.deepEqual(h.rpcCalls.map(c => c.name), [transaction, transaction]);
  const args = h.rpcCalls[1].args;
  assert.deepEqual(args.p_expected, [{ warehouse_product_id: 2, batch_id: null, quantity: 2 }]);
  assert.equal(args.p_targets[0].warehouse_product_id, 1);
  assert.match(args.p_targets[0].notes, /^Repair pra-go-live:/);
  assert.equal(h.auditLogs[0].action, 'repair_wrong_attribution');
  assert.deepEqual(writes(h), []);
});

test('bulk sync honors an empty backlog, deduplicates references and rejects foreign orders', async () => {
  const h = warehouseHarness(reconciliation());
  h.db.workspaces[0].settings.warehouse_reconcile_mode = 'legacy_attribution';
  h.db.scalev_orders.push({ ...h.db.scalev_orders[0], id: 21, order_id: 'FOREIGN', workspace_id: B });
  const run = () => h.actions.backfillWarehouseDeductions('2026-05-02');
  h.control.rpcData.warehouse_daily_undeducted_orders = [];
  assert.equal((await run()).checked, 0);
  h.control.rpcData.warehouse_daily_undeducted_orders = ['ORDER-20', 'ORDER-20'].map(order_id => ({ order_id, total_count: 2 }));
  h.control.rpcData[transaction] = { deducted: 1, reversed: 0 };
  assert.deepEqual(await run(), { checked: 1, deducted: 1, reversed: 0, skipped: 0 });
  assert.deepEqual(h.rpcCalls.map(c => c.name), ['warehouse_daily_undeducted_orders', 'warehouse_daily_undeducted_orders', transaction]);
  assert.equal(h.rpcCalls[2].args.p_workspace_id, W);
  assert.equal(h.rpcCalls[2].args.p_order_id, 'ORDER-20');
  h.control.rpcData.warehouse_daily_undeducted_orders = ['ORDER-20', 'FOREIGN'].map(order_id => ({ order_id, total_count: 2 }));
  await assert.rejects(run(), /tidak lengkap/);
  assert.equal(h.rpcCalls.filter(c => c.name === transaction).length, 1);
});

test('worker reconciliation and legacy FIFO helpers are not public dashboard actions', () => {
  const h = warehouseHarness();
  for (const name of ['reconcileScalevOrderWarehouse', 'reverseWarehouseDeductions', 'callWarehouseDeductFifoCompat',
    'deductStockFifo', 'postOrderReconciliation', 'loadBackfillOrders']) {
    assert.equal(name in h.actions, false, name);
  }
  assert.equal(typeof h.sync.reconcileScalevOrderWarehouse, 'function');
});

for (const mode of ['strict_mapping', 'legacy_attribution']) {
  test(`${mode} flags a completed RTS conflict without claiming any stock movement`, async () => {
    const h = warehouseHarness(reconciliation());
    h.db.workspaces[0].settings.warehouse_reconcile_mode = mode;
    h.db.scalev_orders[0].status = 'deleted';
    h.db.warehouse_stock_ledger.push(oldDeduction(3));
    h.control.rpcFailures.push({ code: 'PWR01', message: 'RTS sudah diterima' });
    const result = await h.actions.backfillSingleOrder('ORDER-20');
    assert.equal(result.action, 'partial');
    assert.equal(result.problem, 'rts_conflict');
    assert.equal(result.reversed + result.deducted, 0);
    assert.equal(result.skipped, 1);
    assert.equal(h.rpcCalls.length, 1);
    assert.deepEqual(writes(h), []);
  });
}

// Exercise the real handler and lookup chain without credentials or an HTTP listener.
function webhookFixture(h: ReturnType<typeof warehouseHarness>) {
  const modules: Record<string, unknown> = {
    'next/server': { NextResponse: { json: (body: unknown) => body } },
    '@supabase/supabase-js': { createClient: () => h.client },
    '@/lib/warehouse-order-sync-internal': h.sync,
    '@/lib/workspace-scope': h.load('workspace-scope'),
    '@/lib/scalev-source-class': { buildScalevSourceClassFields: () => ({}) },
    '@/lib/marketplace-tracking': { extractMarketplaceTrackingFromWebhookData: () => null },
    '@/lib/scalev-header-financials': { parseScalevHeaderFinancialFields: () => ({}) },
    '@/lib/scalev-id': { extractScalevNumericId: () => null },
  };
  function load(name: string): unknown {
    if (name in modules) return modules[name];
    if (!name.startsWith('@/lib/scalev-webhook/')) return {};
    const source = readFileSync(new URL('../' + name.slice(2) + '.ts', import.meta.url), 'utf8');
    const code = transpileModule(source, {
      compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
    }).outputText;
    const exports = {};
    modules[name] = exports;
    new Function('require', 'exports', 'process', code)(load, exports, { env: {} });
    return exports;
  }
  type Handler = (event: object, business: string, id: number, workspace: string) =>
    Promise<{ warehouse_action: string }>;
  const handlers = ['deletion', 'payment', 'status'].map(name => load('@/lib/scalev-webhook/' + name));
  return Object.assign({}, ...handlers) as Record<string, Handler>;
}

for (const [handler, status] of [
  ['handleOrderDeleted', 'deleted'], ['handlePaymentStatusChanged', 'cancelled'], ['handleStatusChanged', 'shipped'],
]) {
  test(`${handler} uses the persisted number when external_id matches a different event number`, async () => {
    const h = warehouseHarness({ ...reconciliation(), scalev_sync_log: [], scalev_store_channels: [] });
    h.db.scalev_orders[0].external_id = 'EXTERNAL';
    h.db.scalev_orders.push({ ...h.db.scalev_orders[0], id: 21, workspace_id: B, order_id: 'OTHER' });
    const shipped = status === 'shipped';
    if (!shipped) h.db.warehouse_stock_ledger.push(oldDeduction(3));
    h.control.rpcData[transaction] = { reversed: shipped ? 0 : 1, deducted: shipped ? 1 : 0 };
    const response = await webhookFixture(h)[handler](
      { order_id: 'EVENT-ALIAS', external_id: 'EXTERNAL', status }, 'RLB', 1, W,
    );
    assert.equal(response.warehouse_action, shipped ? 'deducted' : 'reversed');
    assert.equal(h.rpcCalls.length, 1);
    const { args } = h.rpcCalls[0];
    assert.equal(args.p_workspace_id, W);
    assert.equal(args.p_order_id, 'ORDER-20');
    assert.equal(args.p_scalev_order_id, 20);
    assert.equal(args.p_status, status);
    assert.equal(h.db.scalev_orders[1].status, 'shipped');
  });
}

test('RTS targets keep matching active WIP in the source workspace, entity and warehouse, ranked by relevance', async () => {
  const h = warehouseHarness({ warehouse_products: [
    product(1, { name: 'Coffee 10', category: 'fg' }),
    product(2, { name: 'Coffee', category: 'wip' }),
    product(3, { name: 'Coffee 10', category: 'wip_material' }),
    product(4, { name: 'Coffee 10', category: 'wip', entity: 'JHN' }),
    product(5, { name: 'Coffee 10', category: 'wip', warehouse: 'Other' }),
    product(6, { name: 'Coffee 10', category: 'wip', owner_workspace_id: B }),
    product(7, { name: 'Coffee 10', category: 'wip', is_active: false }),
  ] });
  const targets = await h.actions.getWarehouseRTSReturnTargets(1);
  assert.deepEqual(targets.map(row => [row.id, row.related_score, row.is_source_product]), [
    [3, 146, false], [2, 108, false],
  ]);
  await assert.rejects(h.actions.getWarehouseRTSReturnTargets(6), /Produk sumber RTS tidak ditemukan/);
  assert.deepEqual(writes(h), []);
});

test('RTS targets and attribution profiles reject dashboard access before any query', async () => {
  const h = warehouseHarness();
  h.control.denyTab = true;
  await assert.rejects(h.actions.getWarehouseRTSReturnTargets(1), /Forbidden/);
  await assert.rejects(h.actions.getScalevAttributionProfiles(), /Forbidden/);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.rpcCalls, []);
});

test('legacy imports expose only the original dashboard actions, directly from their owners', () => {
  const h = warehouseHarness();
  const expected = {
    'warehouse-stock-read-actions': [
      'getWarehouseGoLiveState', 'getStockBalance', 'getWipEventHistory', 'getStockByBatch',
      'getLedgerHistory', 'getLedgerQuantitySum', 'getDailyMovementSummary', 'getBatches',
    ],
    'warehouse-stock-movement-actions': [
      'recordStockIn', 'recordStockOut', 'recordStockRTS', 'recordStockAdjust',
      'recordTransfer', 'recordConversion', 'recordDispose', 'createBatch',
    ],
    'warehouse-stock-opname-actions': [
      'getActiveSOSession', 'getSOSessionItems', 'createStockOpnameSession', 'saveStockOpnameCounts',
      'submitSOForReview', 'revertSOToCounting', 'approveStockOpname', 'cancelSOSession',
    ],
    'warehouse-reclass-actions': [
      'getStockReclassRequests', 'getWarehouseProductOperationalProfiles', 'createStockReclassRequest',
      'approveStockReclassRequest', 'rejectStockReclassRequest',
    ],
    'warehouse-deduction-actions': [
      'repairPreGoLiveWrongAttributionOrder', 'backfillWarehouseDeductions',
      'getUndeductedOrders', 'backfillSingleOrder', 'getDeductionLog',
    ],
    'warehouse-rts-verification-actions': ['getWarehouseRTSReturnTargets', 'completeWarehouseRTSVerification'],
    'warehouse-product-actions': ['getProductsFull', 'getProducts', 'createProduct', 'updateProduct', 'deactivateProduct'],
    'warehouse-vendor-actions': ['getVendors', 'createVendor', 'updateVendor', 'deleteVendor'],
    'warehouse-scalev-mapping-actions': [
      'getScalevMappings', 'getScalevFrequencies', 'getScalevPriceTiers', 'updateScalevMapping', 'syncScalevProductNames', 'getScalevAttributionProfiles',
    ],
    'warehouse-business-mapping-actions': [
      'getWarehouseBusinessMappings', 'updateWarehouseBusinessMapping', 'createWarehouseBusinessMapping',
      'removeWarehouseBusinessMapping',
    ],
  } satisfies Record<string, (keyof typeof h.actions)[]>;
  assert.deepEqual(Object.keys(h.actions).sort(), Object.values(expected).flat().sort());
  for (const [owner, names] of Object.entries(expected)) {
    const direct = h.load(owner);
    for (const name of names) {
      assert.equal(typeof h.actions[name], 'function', name);
      assert.equal(h.actions[name], direct[name], name);
    }
  }
});

test('attribution profiles isolate mappings and related product and brand data while retaining unmapped rows', async () => {
  const linked = { id: 9, owner_workspace_id: W, name: 'Own', category: 'fg', entity: 'RLB',
    warehouse: 'BTN', brands: { id: 12, workspace_id: W, name: 'Brand' } };
  const mapping = { id: 1, workspace_id: W, scalev_product_name: 'A', warehouse_products: linked,
    deduct_qty_multiplier: 1, is_ignored: false, notes: 'own' };
  const h = warehouseHarness({
    v_warehouse_scalev_attribution_profiles: [{ mapping_id: 2, notes: 'foreign' }],
    warehouse_scalev_mapping: [
      { ...mapping, id: 5, scalev_product_name: 'D', warehouse_products: null },
      { ...mapping, id: 3, scalev_product_name: 'B', warehouse_products: { ...linked, owner_workspace_id: B } },
      { ...mapping, id: 4, scalev_product_name: 'C', warehouse_products: { ...linked, brands: { ...linked.brands, workspace_id: B } } },
      { ...mapping, id: 2, workspace_id: B, notes: 'foreign' },
      mapping,
    ],
  });
  const own = { mapping_id: 1, scalev_product_name: 'A', warehouse_product_id: 9,
    deduct_qty_multiplier: 1, is_ignored: false, notes: 'own', warehouse_product_name: 'Own',
    stock_category: 'fg', entity: 'RLB', warehouse: 'BTN', brand_id: 12, brand_name: 'Brand' };
  const unmapped = { ...own, warehouse_product_id: null, warehouse_product_name: null,
    stock_category: null, entity: null, warehouse: null, brand_id: null, brand_name: null };
  assert.deepEqual(await h.actions.getScalevAttributionProfiles(), [
    own,
    { ...unmapped, mapping_id: 3, scalev_product_name: 'B' },
    { ...own, mapping_id: 4, scalev_product_name: 'C', brand_id: null, brand_name: null },
    { ...unmapped, mapping_id: 5, scalev_product_name: 'D' },
  ]);
  assert.deepEqual(await h.actions.getScalevAttributionProfiles(['A', 'A']), [own]);
  assert.deepEqual(h.permissions, ['warehouse', 'warehouse']);
  assert.deepEqual(writes(h), []);
});

test('daily legacy backfill stops the whole selection before writing on a same-day business collision', async () => {
  const h = warehouseHarness(reconciliation());
  h.db.workspaces[0].settings.warehouse_reconcile_mode = 'legacy_attribution';
  h.db.scalev_orders.push(
    { ...h.db.scalev_orders[0], id: 21, order_id: 'OTHER' },
    { ...h.db.scalev_orders[0], id: 22, order_id: 'OTHER', business_code: 'JHN' },
  );
  h.control.rpcData.warehouse_daily_undeducted_orders = ['ORDER-20', 'OTHER'].map(order_id =>
    ({ order_id, business_code: 'RLB', total_count: 2 }));
  h.control.rpcData[transaction] = { deducted: 1, reversed: 0 };
  await assert.rejects(h.actions.backfillWarehouseDeductions('2026-05-02'), /lebih dari satu pesanan/);
  assert.deepEqual(h.rpcCalls.map(call => call.name), ['warehouse_daily_undeducted_orders']);
  assert.deepEqual(writes(h), []);
});

test('daily backlog uses the Jakarta shipping day and database id even when the seller code differs', async () => {
  const h = warehouseHarness(reconciliation());
  h.db.workspaces[0].settings.warehouse_reconcile_mode = 'legacy_attribution';
  const order = h.db.scalev_orders[0];
  order.shipped_time = '2026-05-02T16:59:59.999Z';
  h.db.scalev_orders.push(
    { ...order, id: 21, business_code: 'JHN', shipped_time: '2026-05-02T17:00:00Z' },
    { ...order, id: 22, business_code: 'JHN', shipped_time: '2026-05-01T16:59:59.999Z' },
    { ...order, id: 23, workspace_id: B },
  );
  h.control.rpcData.warehouse_daily_undeducted_orders = [{ order_id: order.order_id, business_code: 'SELLER', total_count: 1 }];
  const { loadBackfillOrders } = h.load('warehouse-backfill-internal') as typeof import('../lib/warehouse-backfill-internal');
  const selected = await loadBackfillOrders(h.client as unknown as Parameters<typeof loadBackfillOrders>[0],
    W, '2026-05-02', false, 'legacy_attribution');
  assert.deepEqual(selected.map(row => row.id), [20]);
});

test('daily legacy backfill refuses truncated lookup results before reconciling', async () => {
  const h = warehouseHarness(reconciliation());
  h.db.workspaces[0].settings.warehouse_reconcile_mode = 'legacy_attribution';
  h.db.scalev_orders.push({ ...h.db.scalev_orders[0], id: 21, business_code: 'JHN' });
  h.control.maxReadRows = 1;
  h.control.rpcData.warehouse_daily_undeducted_orders = [{ order_id: 'ORDER-20', total_count: 1 }];
  await assert.rejects(h.actions.backfillWarehouseDeductions('2026-05-02'), /tidak lengkap/);
  assert.deepEqual(h.rpcCalls.map(c => c.name), ['warehouse_daily_undeducted_orders']);
  assert.deepEqual(writes(h), []);
});

test('daily legacy backfill rejects short, blank or changing queue pages before any posting', async () => {
  for (const rows of [[{ order_id: 'ORDER-20', total_count: 2 }], [{ order_id: ' ', total_count: 1 }],
    Array.from({ length: 500 }, (_, i) => ({ order_id: String(i), total_count: 501 }))]) {
    const h = warehouseHarness(reconciliation());
    h.db.workspaces[0].settings.warehouse_reconcile_mode = 'legacy_attribution';
    h.control.rpcData.warehouse_daily_undeducted_orders = rows;
    await assert.rejects(h.actions.backfillWarehouseDeductions('2026-05-02'), /Antrean berubah/);
    assert.ok(h.rpcCalls.every(c => c.name === 'warehouse_daily_undeducted_orders'));
    assert.deepEqual(writes(h), []);
  }
});
