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
    await assert.rejects(h.actions.recordTransfer(1, 1, 2, 'RLB', 'JHN'), /Forbidden/);
    assert.equal((await h.actions.approveStockOpname(1)).success, false);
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

test('transfer preserves total stock and mirrors the source batch into the target entity', async () => {
  const h = warehouseHarness(stock());
  const result = await h.actions.recordTransfer(1, 1, 4, 'RLB', 'JHN');
  const target = h.db.warehouse_batches.find(row => row.warehouse_product_id === 2)!;
  assert.equal(h.db.warehouse_batches[0].current_qty, 6);
  assert.equal(target.current_qty, 4);
  assert.equal(target.batch_code, 'BATCH-A');
  assert.equal(target.expired_date, '2027-01-01');
  assert.equal(target.cost_per_unit, 100);
  const entries = h.db.warehouse_stock_ledger.slice(2);
  assert.deepEqual(entries.map(row => [row.warehouse_product_id, row.movement_type, row.quantity, row.running_balance]), [[1, 'TRANSFER_OUT', -4, 6], [2, 'TRANSFER_IN', 4, 4]]);
  assert.ok(entries.every(row => row.workspace_id === W && row.reference_id === String(result.id) && row.created_by === 'actor'));
  assert.equal(entries.reduce((total, row) => total + row.quantity, 0), 0);
});

test('transfer rejects a target from another workspace and reports a ledger write failure', async () => {
  const h = warehouseHarness(stock());
  h.db.warehouse_products[1].owner_workspace_id = B;
  await assert.rejects(h.actions.recordTransfer(1, 1, 4, 'RLB', 'JHN'), /belum tersedia/);
  assert.deepEqual(writes(h), []);
  h.db.warehouse_products[1].owner_workspace_id = W;
  h.control.fail = (table, operation) => table === 'warehouse_stock_ledger' && operation === 'insert' ? 'Ledger unavailable' : null;
  await assert.rejects(h.actions.recordTransfer(1, 1, 4, 'RLB', 'JHN'), { message: 'Ledger unavailable' });
  assert.equal(h.db.warehouse_stock_ledger.length, 2);
  assert.deepEqual(h.notifications, []);
  // Existing writes are not transactional: this test does not promise rollback.
});

function opname() {
  return {
    ...stock(),
    warehouse_stock_opname_sessions: [{ id: 10, workspace_id: W, status: 'reviewing' }],
    warehouse_stock_opname: [
      { id: 1, workspace_id: W, session_id: 10, warehouse_product_id: 1, is_skipped: false, selisih: -3, sebelum_so: 10, sesudah_so: 7, product_name: 'Sample Product', opname_label: 'May count' },
      { id: 2, workspace_id: W, session_id: 10, warehouse_product_id: 2, is_skipped: true, selisih: -8, sesudah_so: null },
      { id: 3, workspace_id: B, session_id: 10, warehouse_product_id: 3, is_skipped: false, selisih: -9, sesudah_so: null },
    ],
  };
}

test('opname approves counted workspace items, adjusts batch/ledger once, and ignores skipped items', async () => {
  const h = warehouseHarness(opname());
  assert.deepEqual(await h.actions.approveStockOpname(10), { success: true, data: { adjustedCount: 1 } });
  assert.equal(h.db.warehouse_batches[0].current_qty, 7);
  assert.equal(h.db.warehouse_batches[1].current_qty, 10);
  assert.equal(h.db.warehouse_stock_opname_sessions[0].status, 'completed');
  const entry = h.db.warehouse_stock_ledger.at(-1)!;
  assert.equal(entry.quantity, -3); assert.equal(entry.running_balance, 7);
  assert.equal(entry.reference_type, 'opname'); assert.match(entry.notes, /^\[SO#10\]/);
  const writeCount = writes(h).length;
  assert.equal((await h.actions.approveStockOpname(10)).success, false);
  assert.equal(writes(h).length, writeCount, 'repeated approval must not adjust twice');
});

test('opname rejects foreign sessions, incomplete counts and previously applied adjustments', async () => {
  for (const scenario of ['foreign', 'incomplete', 'adjusted']) {
    const h = warehouseHarness(opname());
    if (scenario === 'foreign') h.db.warehouse_stock_opname_sessions[0].workspace_id = B;
    if (scenario === 'incomplete') h.db.warehouse_stock_opname[0].sesudah_so = null;
    if (scenario === 'adjusted') h.db.warehouse_stock_ledger.push(ledger(9, { reference_type: 'opname', notes: '[SO#10] Earlier adjustment' }));
    const result = await h.actions.approveStockOpname(10);
    assert.equal(result.success, false, scenario);
    assert.deepEqual(writes(h), [], scenario);
  }
});

test('failed opname adjustment leaves the session in review and returns a useful error', async () => {
  const h = warehouseHarness(opname());
  h.control.fail = (table, operation) => table === 'warehouse_batches' && operation === 'update' ? 'Batch unavailable' : null;
  assert.deepEqual(await h.actions.approveStockOpname(10), { success: false, error: 'Batch unavailable' });
  assert.equal(h.db.warehouse_stock_opname_sessions[0].status, 'reviewing');
  assert.equal(h.db.warehouse_stock_ledger.length, 2);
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
