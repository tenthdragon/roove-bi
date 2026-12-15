import assert from 'node:assert/strict';
import test from 'node:test';
import { warehouseHarness, WORKSPACE as W, OTHER_WORKSPACE as B } from './helpers/warehouse-actions-harness';

const operationId = crypto.randomUUID();
const product = (id = 1, extra = {}) => ({ id, owner_workspace_id: W, name: 'Sample', warehouse: 'BTN', entity: 'RLB', is_active: true, ...extra });
const batch = (id = 1, extra = {}) => ({ id, workspace_id: W, warehouse_product_id: 1, batch_code: 'LOT-A', current_qty: 10, initial_qty: 10, expired_date: '2027-01-01', cost_per_unit: 100, is_active: true, ...extra });
const stock = (extra = {}) => ({
  warehouse_products: [product(), product(2, { entity: 'JHN' }), product(3, { owner_workspace_id: B })],
  warehouse_batches: [batch(), batch(3, { workspace_id: B, warehouse_product_id: 3 })],
  warehouse_stock_ledger: [{ id: 1, workspace_id: W, warehouse_product_id: 1, quantity: 10 }, { id: 2, workspace_id: B, warehouse_product_id: 1, quantity: 999 }],
  ...extra,
});
const harness = (seed = stock()) => {
  const h = warehouseHarness(seed);
  return { ...h, movements: h.load('warehouse-stock-movement-actions') as typeof import('../lib/warehouse-stock-movement-actions') };
};
type Harness = ReturnType<typeof harness>;
const writes = (h: Harness) => h.calls.filter(c => c.operation !== 'read');
const flushNotifications = () => new Promise<void>(resolve => setImmediate(resolve));
const operations = (h: Harness) => [
  ['in', 'wh:stock_masuk', () => h.movements.recordStockIn(1, 1, 2)],
  ['out', 'wh:stock_keluar', () => h.movements.recordStockOut(1, 1, 2)],
  ['rts', 'wh:stock_masuk', () => h.movements.recordStockRTS(1, 1, 2, 'RESI')],
  ['transfer', 'wh:transfer', () => h.movements.recordTransfer(1, 1, 2, 'RLB', 'JHN', 'BTN', 'BTN', undefined, operationId)],
  ['convert', 'wh:konversi', () => h.movements.recordConversion([{ productId: 1, batchId: 1, quantity: 2 }], 2, 1)],
  ['dispose', 'wh:dispose', () => h.movements.recordDispose(1, 1, 2,undefined,operationId)],
  ['batch', 'wh:stock_masuk', () => h.movements.createBatch(1, 'NEW', null)],
] as const;

for (const denial of ['denyTab', 'denyPermission'] as const) {
  test(`manual movements require ${denial} before persistence or RPC`, async () => {
    const h = harness(); h.control[denial] = true;
    for (const [name, permission, run] of operations(h)) {
      await assert.rejects(run(), /Forbidden/, name);
      assert.equal(h.calls.length, 0, name);
      if (denial === 'denyPermission') assert.ok(h.permissions.includes(permission), name);
    }
    assert.deepEqual(h.rpcCalls, []);
  });
}

test('adjust retains tab-only access and rejects missing Warehouse access', async () => {
  const h = harness(); h.control.denyTab = true;
  await assert.rejects(h.movements.recordStockAdjust(1, 1, -2), /Forbidden/);
  assert.deepEqual(h.calls, []);
  h.control.denyTab = false; h.control.denyPermission = true;
  const row = await h.movements.recordStockAdjust(1, 1, -2, 'Count');
  assert.equal(row.quantity, -2); assert.equal(row.running_balance, 8);
  assert.equal(row.reference_type, 'opname'); assert.equal(row.notes, 'Count');
  assert.deepEqual(h.permissions, ['warehouse', 'warehouse']);
});

for (const name of ['in', 'out', 'rts', 'adjust', 'dispose', 'batch'] as const) {
  test(`${name} rejects foreign product/batch before writes`, async () => {
    for (const [pid, bid] of [[3, null], [1, 3]] as const) {
      if (name === 'batch' && pid === 1) continue;
      const h = harness();
      const action = {
        in: () => h.movements.recordStockIn(pid, bid, 2),
        out: () => h.movements.recordStockOut(pid, bid, 2),
        rts: () => h.movements.recordStockRTS(pid, bid ?? 3, 2, 'RESI'),
        adjust: () => h.movements.recordStockAdjust(pid, bid, -2),
        dispose: () => h.movements.recordDispose(pid, bid, 2,undefined,operationId),
        batch: () => h.movements.createBatch(pid, 'NEW', null),
      }[name];
      await assert.rejects(action(), /workspace aktif/);
      assert.deepEqual(writes(h), []); assert.deepEqual(h.rpcCalls, []);
    }
  });
}

test('stock-in reactivates an empty batch, preserves initial quantity and scopes running balance', async () => {
  const h = harness(stock({ warehouse_batches: [batch(1, { current_qty: 0, is_active: false })] }));
  const row = await h.movements.recordStockIn(1, 1, 3, 'purchase_order', 'PO-7', 'Received');
  assert.equal(h.db.warehouse_batches[0].current_qty, 3);
  assert.equal(h.db.warehouse_batches[0].initial_qty, 10);
  assert.equal(h.db.warehouse_batches[0].is_active, true);
  assert.deepEqual([row.movement_type, row.quantity, row.running_balance, row.created_by, row.workspace_id, row.reference_id, row.notes], ['IN', 3, 13, 'actor', W, 'PO-7', 'Received']);
});

test('stock-in without a batch writes only the ledger and keeps default reference', async () => {
  const h = harness(); const row = await h.movements.recordStockIn(1, null, 2);
  assert.deepEqual([row.batch_id, row.reference_type, row.running_balance], [null, 'manual', 12]);
  assert.equal(h.db.warehouse_batches[0].current_qty, 10);
});

test('stock-out without a batch delegates unchanged arguments/results to FIFO', async () => {
  const h = harness(); h.control.rpcData.warehouse_deduct_fifo = { deducted: 2 };
  assert.deepEqual(await h.movements.recordStockOut(1, null, 2), { deducted: 2 });
  assert.deepEqual(h.rpcCalls, [{ name: 'warehouse_deduct_fifo', args: { p_product_id: 1, p_quantity: 2, p_reference_type: 'manual', p_reference_id: null, p_notes: 'Manual stock out (FIFO)' } }]);
  assert.deepEqual(writes(h), []);
  await h.movements.recordStockOut(1, null, 1, 'manual', 'OUT-1', 'Outbound');
  assert.equal(h.rpcCalls[1].args.p_reference_id, 'OUT-1'); assert.equal(h.rpcCalls[1].args.p_notes, 'Outbound');
});

test('stock-out with a batch deducts only that batch and writes a negative entry', async () => {
  const h = harness(); const row = await h.movements.recordStockOut(1, 1, 4, 'manual', 'OUT', 'Outbound');
  assert.equal(h.db.warehouse_batches[0].current_qty, 6);
  assert.deepEqual([row.movement_type, row.quantity, row.running_balance, row.reference_id, row.notes, row.created_by], ['OUT', -4, 6, 'OUT', 'Outbound', 'actor']);
  assert.deepEqual(h.rpcCalls, []);
});

test('stock mutations reject non-positive quantities and missing RTS metadata without writes', async () => {
  const h = harness();
  for (const quantity of [0, -1]) {
    await assert.rejects(h.movements.recordStockIn(1, 1, quantity), /positive/);
    await assert.rejects(h.movements.recordStockOut(1, 1, quantity), /positive/);
    await assert.rejects(h.movements.recordStockRTS(1, 1, quantity, 'RESI'), /positive/);
    await assert.rejects(h.movements.recordTransfer(1, 1, quantity, 'RLB', 'JHN', 'BTN', 'BTN', undefined, operationId), /positive/);
    await assert.rejects(h.movements.recordDispose(1, 1, quantity,undefined,operationId), /positive/);
  }
  await assert.rejects(h.movements.recordStockRTS(1, 1, 1, '  '), /resi wajib/);
  await assert.rejects(h.movements.recordStockRTS(1, 0, 1, 'RESI'), /Batch wajib/);
  assert.deepEqual(writes(h), []); assert.deepEqual(h.rpcCalls, []);
});

test('batch mismatch and insufficient balance keep ledger untouched', async () => {
  const h = harness();
  await assert.rejects(h.movements.recordStockOut(2, 1, 1), /Batch tidak cocok/);
  await assert.rejects(h.movements.recordStockOut(1, 1, 11), /melebihi stok batch/);
  await assert.rejects(h.movements.recordStockAdjust(1, 1, -11), /negatif/);
  h.control.rpcError = 'Qty melebihi stok batch';
  await assert.rejects(h.movements.recordDispose(1, 1, 11,undefined,operationId), /melebihi stok batch/);
  assert.deepEqual(writes(h), []);
});

test('RTS trims resi, uses the default note, and reactivates the batch', async () => {
  const h = harness(stock({ warehouse_batches: [batch(1, { is_active: false })] }));
  const row = await h.movements.recordStockRTS(1, 1, 3, '  TRACK-1  ');
  assert.deepEqual([row.movement_type, row.reference_type, row.reference_id, row.quantity, row.running_balance, row.notes], ['IN', 'rts', 'TRACK-1', 3, 13, 'RTS resi: TRACK-1']);
  assert.equal(h.db.warehouse_batches[0].is_active, true);
  const custom = await h.movements.recordStockRTS(1, 1, 1, 'TRACK-2', 'Returned');
  assert.equal(custom.notes, 'RTS: Returned');
});

test('adjust and disposal for ledger-only products keep nullable batch references', async () => {
  const h = harness(stock({warehouse_batches: []}));
  assert.equal((await h.movements.recordStockAdjust(1, null, 0)).quantity, 0);
  assert.equal((await h.movements.recordStockAdjust(1, null, 2)).running_balance, 12);
  h.control.rpcData.warehouse_dispose_stock = { replayed:false, entry:{ movement_type:'DISPOSE', reference_type:'dispose', quantity:-3,
    running_balance:9, notes:'Damaged' }};
  const row = await h.movements.recordDispose(1, null, 3, 'Damaged',operationId);
  assert.deepEqual([row.movement_type, row.reference_type, row.quantity, row.running_balance, row.notes], ['DISPOSE', 'dispose', -3, 9, 'Damaged']);
  assert.deepEqual(h.rpcCalls, [{ name:'warehouse_dispose_stock', args: {
    p_workspace_id: W, p_actor_id:'actor', p_product_id:1, p_batch_id:null, p_quantity:3, p_reason:'Damaged', p_operation_id:operationId,
  }}]);
  assert.equal(h.db.warehouse_batches.length, 0);
});

test('Dispose distinguishes ledger-only from exhausted products, filters batches and checks permission', async () => {
  const h = harness(stock({warehouse_batches: [batch(1,{current_qty:0}), batch(2,{is_active:false}), batch(3,{current_qty:-1})]}));
  assert.deepEqual(await h.movements.getDisposeBatchOptions(1), { requiresBatch:true, options:[] });
  assert.deepEqual(await h.movements.getDisposeBatchOptions(2), { requiresBatch:false, options:[] });
  await assert.rejects(h.movements.getDisposeBatchOptions(3), /workspace aktif/);
  h.db.warehouse_batches.push(...Array.from({length:251}, (_,i) => batch(10+i)));
  assert.equal((await h.movements.getDisposeBatchOptions(1)).options.length, 251);
  h.control.denyPermission = true;
  await assert.rejects(h.movements.getDisposeBatchOptions(1), /Forbidden permission/);
  assert.equal(h.permissions.at(-1),'wh:dispose');
});

test('Dispose never falls back to independent writes when the RPC is unavailable', async () => {
  const h = harness();
  for (const n of [NaN,Infinity]) await assert.rejects(h.movements.recordDispose(1,1,n,undefined,operationId), /positive/);
  h.control.rpcError = 'unavailable';
  await assert.rejects(h.movements.recordDispose(1,1,2,undefined,operationId), /unavailable/);
  assert.deepEqual(writes(h), []);
  assert.deepEqual(h.notifications, []);
  assert.equal(h.db.warehouse_batches[0].current_qty, 10);
});

test('Transfer rejects an invalid location, quantity, operation ID or missing actor before RPC', async () => {
  const h = harness();
  const transfer = (qty: number, target = 'JHN', id: string = operationId) =>
    h.movements.recordTransfer(1, 1, qty, 'RLB', target, 'BTN', 'BTN', undefined, id);
  await assert.rejects(transfer(1, 'RLB'), /berbeda/);
  await assert.rejects(transfer(1, 'JHN', ''), /Muat ulang/);
  for (const qty of [NaN, Infinity]) await assert.rejects(transfer(qty), /positive/);
  h.control.userId = '';
  await assert.rejects(transfer(1), /Pengguna/);
  assert.deepEqual(h.rpcCalls, []);
});

test('Transfer lot lookup uses transfer permission and distinguishes depleted stock from Ledger-only products', async () => {
  const h = harness();
  h.control.allowedPermissions = new Set(['wh:transfer']);
  await assert.rejects(h.movements.getDisposeBatchOptions(1), /Forbidden/);
  await assert.rejects(h.movements.getTransferBatchOptions(3), /workspace aktif/);
  const options = await h.movements.getTransferBatchOptions(1);
  assert.deepEqual(options.options.map(row => row.id), [1]);
  h.db.warehouse_batches[0].is_active = false;
  assert.deepEqual(await h.movements.getTransferBatchOptions(1), { requiresBatch: true, options: [] });
  assert.deepEqual(await h.movements.getTransferBatchOptions(2), { requiresBatch: false, options: [] });
  h.control.denyPermission = true;
  await assert.rejects(h.movements.getTransferBatchOptions(1), /Forbidden/);
});

test('A replay of a successful Transfer returns the receipt without a duplicate notification', async () => {
  const h = harness(stock({
    profiles: [{ id: 'actor', full_name: 'Operator' }, { id: 'director', telegram_chat_id: 'allowed' }],
    workspace_memberships: [{ user_id: 'director', workspace_id: W, role: 'direktur_ops', status: 'active' }],
  }));
  const send = () => h.movements.recordTransfer(1, null, 3, 'RLB', 'JHN', 'BTN', 'BTN', undefined, operationId);
  h.control.rpcData.warehouse_transfer_stock = { transfer: { id: 1 }, product_name: 'Sample', replayed: false };
  assert.equal((await send()).id, 1);
  await flushNotifications();
  assert.equal(h.notifications.length, 1);
  h.control.rpcData.warehouse_transfer_stock = { transfer: { id: 1 }, product_name: 'Sample', replayed: true };
  assert.equal((await send()).id, 1);
  await flushNotifications();
  assert.equal(h.notifications.length, 1);
  assert.deepEqual(h.rpcCalls[0], h.rpcCalls[1]);
  assert.equal(h.rpcCalls[0].args.p_batch_id, null);
});

test('conversion validates all source/target ownership and quantities before writing', async () => {
  const h = harness();
  await assert.rejects(h.movements.recordConversion([], 2, 1), /source required/);
  await assert.rejects(h.movements.recordConversion([{ productId: 1, batchId: 1, quantity: 1 }], 2, 0), /positive/);
  await assert.rejects(h.movements.recordConversion([{ productId: 1, quantity: 1 }], 2, 1), /Batch sumber/);
  await assert.rejects(h.movements.recordConversion([{ productId: 1, batchId: 1, quantity: 0 }], 2, 1), /positive/);
  await assert.rejects(h.movements.recordConversion([{ productId: 1, batchId: 1, quantity: 1 }], 3, 1), /workspace aktif/);
  await assert.rejects(h.movements.recordConversion([{ productId: 3, batchId: 3, quantity: 1 }], 2, 1), /workspace aktif/);
  await assert.rejects(h.movements.recordConversion([{ productId: 1, batchId: 3, quantity: 1 }], 2, 1), /workspace aktif/);
  assert.deepEqual(writes(h), []);
});

for (const targetBatch of ['none', 'new', 'existing'] as const) {
  test(`conversion preserves repeated source balances and ${targetBatch} target batch`, async () => {
    const h = harness(stock({ warehouse_batches: [batch(), ...(targetBatch === 'existing' ? [batch(2, { warehouse_product_id: 2, batch_code: 'FG', current_qty: 4 })] : [])] }));
    const result = await h.movements.recordConversion([{ productId: 1, batchId: 1, quantity: 2 }, { productId: 1, batchId: 1, quantity: 3 }], 2, 1, targetBatch === 'none' ? undefined : 'FG', '2028-01-01');
    assert.match(result.reference_id, /^conv-\d+$/);
    const rows = h.db.warehouse_stock_ledger.slice(2);
    assert.deepEqual(rows.map(r => [r.movement_type, r.quantity, r.running_balance]), [['OUT', -2, 8], ['OUT', -3, 5], ['IN', 1, 1]]);
    assert.ok(rows.every(r => r.reference_id === result.reference_id && r.created_by === 'actor' && r.workspace_id === W));
    assert.equal(h.db.warehouse_batches[0].current_qty, 5);
    assert.equal(rows[2].notes, 'Konversi masuk: 1 unit dari produk lain');
    if (targetBatch === 'none') assert.equal(rows[2].batch_id, null);
    else {
      assert.equal(h.db.warehouse_batches[1].current_qty, targetBatch === 'new' ? 1 : 5);
      assert.equal(h.db.warehouse_batches[1].expired_date, '2028-01-01');
    }
  });
}

for (const existing of [false, true]) {
  test(`createBatch ${existing ? 'tops up an existing batch' : 'creates initial stock'} with normalized input`, async () => {
    const h = harness(stock({ warehouse_batches: existing ? [batch()] : [] }));
    const result = await h.movements.createBatch(1, '  LOT-A  ', null, 3, '  Counted  ');
    const saved = h.db.warehouse_batches[0];
    assert.equal(result.created, !existing); assert.equal(saved.batch_code, 'LOT-A');
    assert.equal(saved.initial_qty, existing ? 10 : 3); assert.equal(saved.current_qty, existing ? 13 : 3);
    assert.equal(h.db.warehouse_stock_ledger.at(-1)!.notes, 'Counted');
    assert.equal(h.db.warehouse_stock_ledger.at(-1)!.running_balance, 13);
    if (existing) assert.equal(saved.expired_date, '2027-01-01', 'null expiry keeps existing date');
  });
}

test('createBatch defaults create no ledger entry; a later top-up uses the existing-batch note', async () => {
  const h = harness(stock({ warehouse_batches: [] }));
  await assert.rejects(h.movements.createBatch(1, '   ', null), /Kode batch wajib/);
  assert.deepEqual(writes(h), []);
  await h.movements.createBatch(1, 'NEW', null);
  assert.equal(h.db.warehouse_stock_ledger.length, 2);
  await h.movements.createBatch(1, 'NEW', null, 2);
  assert.equal(h.db.warehouse_batches[0].initial_qty, 0);
  assert.equal(h.db.warehouse_stock_ledger.at(-1)!.notes, 'Stock masuk tambahan untuk batch NEW');
});

test('notifications go only to active directors in the current workspace after successful movement', async () => {
  const h = harness(stock({
    profiles: [{ id: 'actor', full_name: 'Operator' }, { id: 'director', telegram_chat_id: 'allowed' }, { id: 'foreign', telegram_chat_id: 'foreign' }, { id: 'inactive', telegram_chat_id: 'inactive' }, { id: 'staff', telegram_chat_id: 'staff' }],
    workspace_memberships: [{ user_id: 'director', workspace_id: W, role: 'direktur_ops', status: 'active' }, { user_id: 'foreign', workspace_id: B, role: 'direktur_ops', status: 'active' }, { user_id: 'inactive', workspace_id: W, role: 'direktur_ops', status: 'inactive' }, { user_id: 'staff', workspace_id: W, role: 'warehouse', status: 'active' }],
  }));
  await h.movements.recordStockIn(1, 1, 2); await flushNotifications();
  assert.equal(h.notifications.length, 1);
  assert.deepEqual(h.notifications[0].slice(0, 2), [W, 'allowed']);
  assert.match(String(h.notifications[0][2]), /Stock Masuk.*\nProduk: Sample\nQty: \+2\nOleh: Operator/s);
});

for (const failure of ['batch', 'ledger', 'fifo'] as const) {
  test(`${failure} failure is propagated without a success notification`, async () => {
    const h = harness(stock({
      profiles: [{ id: 'actor', full_name: 'Operator' }, { id: 'director', telegram_chat_id: 'allowed' }],
      workspace_memberships: [{ user_id: 'director', workspace_id: W, role: 'direktur_ops', status: 'active' }],
    }));
    h.control.fail = (table, operation) => table === (failure === 'batch' ? 'warehouse_batches' : 'warehouse_stock_ledger') && operation === (failure === 'batch' ? 'update' : 'insert') ? 'Storage unavailable' : null;
    if (failure === 'fifo') h.control.rpcError = 'Storage unavailable';
    await assert.rejects(h.movements.recordStockOut(1, failure === 'fifo' ? null : 1, 2), { message: 'Storage unavailable' });
    await flushNotifications(); assert.deepEqual(h.notifications, []);
    assert.equal(h.db.warehouse_stock_ledger.length, 2);
    // Preserve existing non-transactional writes; a failed ledger insert does not roll back the batch.
    assert.equal(h.db.warehouse_batches[0].current_qty, failure === 'ledger' ? 8 : 10);
  });
}

test('all movement compatibility wrappers preserve results, queries, permissions and data', async () => {
  const cases: [string, unknown[]][] = [
    ['recordStockIn', [1, 1, 2]], ['recordStockOut', [1, 1, 2]],
    ['recordStockRTS', [1, 1, 2, ' RESI ']], ['recordStockAdjust', [1, 1, -2]],
    ['recordTransfer', [1, 1, 2, 'RLB', 'JHN', 'BTN', 'BTN', undefined, operationId]],
    ['recordConversion', [[{ productId: 1, batchId: 1, quantity: 2 }], 2, 1, 'FG']],
    ['recordDispose', [1, 1, 2, 'Damaged', operationId]], ['createBatch', [1, 'NEW', null, 2]],
  ];
  const comparable = (value: unknown) => JSON.parse(JSON.stringify(value, (_key, entry) =>
    typeof entry === 'string' && /^conv-\d+$/.test(entry) ? '<conversion reference>' : entry));
  for (const [name, args] of cases) {
    const legacy = harness(), focused = harness();
    if (name === 'recordTransfer') {
      for (const h of [legacy, focused]) h.control.rpcData.warehouse_transfer_stock = { replayed: false, transfer: { id: 2 }, product_name: 'Sample' };
    }
    if (name === 'recordDispose') {
      for (const h of [legacy,focused]) h.control.rpcData.warehouse_dispose_stock = {replayed:false, entry:{id: 3, quantity: -2}};
    }
    const actual = await (legacy.actions as any)[name](...args);
    const expected = await (focused.movements as any)[name](...args);
    await flushNotifications();
    assert.deepEqual(comparable(actual), comparable(expected), `${name} result`);
    assert.deepEqual(comparable(legacy.db), comparable(focused.db), `${name} persistence`);
    assert.deepEqual(comparable(legacy.calls), comparable(focused.calls), `${name} queries`);
    assert.deepEqual(legacy.permissions, focused.permissions, `${name} access`);
    assert.deepEqual(legacy.rpcCalls, focused.rpcCalls, `${name} RPC`);
  }
});

test('internal receipt helpers are absent from all three public action modules', () => {
  const h = harness();
  for (const actions of [h.actions, h.movements, h.load('ppic-actions')]) {
    for (const name of ['recordStockInInternal', 'createBatchInternal']) {
      assert.equal(name in actions, false, name);
    }
  }
});

const receipt = [{ poItemId: 7, quantityReceived: 2, batchCode: 'LOT-A' }];
function purchaseOrder(productId = 1) {
  const item = { id: 7, workspace_id: W, po_id: 4, warehouse_product_id: productId, quantity_requested: 2, quantity_received: 0, unit_price: 120 };
  const h = harness(stock({
    warehouse_purchase_orders: [{ id: 4, workspace_id: W, status: 'submitted', po_number: 'PO-4', warehouse_po_items: [item] }],
    warehouse_po_items: [{ ...item }],
  }));
  const ppic = h.load('ppic-actions') as typeof import('../lib/ppic-actions');
  return { ...h, ppic };
}

test('PPIC-only access can receive a PO through the internal batch and receipt helpers once', async () => {
  const h = purchaseOrder();
  h.control.allowedTabs = new Set(['ppic']);
  h.control.denyPermission = true;
  const result = await h.ppic.receivePOItems(4, receipt);
  assert.equal(result.status, 'completed');
  assert.deepEqual(h.permissions, ['ppic']);
  assert.equal(h.db.warehouse_po_items[0].quantity_received, 2);
  assert.equal(h.db.warehouse_batches[0].current_qty, 12);
  assert.equal(h.db.warehouse_products[0].hpp, 120);
  assert.equal(h.db.warehouse_stock_ledger.length, 3);
  const row = h.db.warehouse_stock_ledger[2];
  assert.deepEqual([row.workspace_id, row.batch_id, row.quantity, row.reference_type, row.reference_id], [W, 1, 2, 'purchase_order', '4']);
});

test('PPIC rejects missing access, foreign orders and foreign products before receipt writes', async () => {
  const denied = purchaseOrder(), foreignOrder = purchaseOrder(), foreignProduct = purchaseOrder(3);
  denied.control.allowedTabs = new Set(['warehouse']);
  foreignOrder.control.workspaceId = B;
  await assert.rejects(denied.ppic.receivePOItems(4, receipt), /Forbidden/);
  await assert.rejects(foreignOrder.ppic.receivePOItems(4, receipt), /PO tidak ditemukan/);
  await assert.rejects(foreignProduct.ppic.receivePOItems(4, receipt), /Produk PO tidak ditemukan/);
  for (const h of [denied, foreignOrder, foreignProduct]) assert.deepEqual(writes(h), []);
});

for (const mode of ['same_product', 'decompose'] as const) {
  test(`RTS verification requires stock-in access and submits one transactional receipt for ${mode}`, async () => {
    const targetId = mode === 'decompose' ? 2 : 1;
    const h = harness(stock({
      warehouse_products: [product(), product(2)],
      warehouse_batches: [batch(), batch(2, { warehouse_product_id: 2 })],
      warehouse_rts_verifications: [{ id: 5, workspace_id: W, status: 'pending', order_id: 123 }],
      warehouse_rts_verification_items: [{ id: 9, workspace_id: W, verification_id: 5, expected_qty: 2, warehouse_product_id: 1, warehouse_products: product() }],
    }));
    const payload = { notes: '  approved  ', items: [{ itemId: 9, expectedQty: 2, mode, restockQty: 2, targetBatchId: 1, allocations: [{ targetProductId: 2, targetBatchId: 2, quantity: 2 }] }] };
    h.control.denyPermission = true;
    assert.equal((await h.actions.completeWarehouseRTSVerification(5, payload)).success, false);
    assert.deepEqual(h.permissions, ['warehouse', 'wh:stock_masuk']);
    assert.deepEqual(writes(h), []);
    assert.equal(h.rpcCalls.length, 0);
    h.control.denyPermission = false;
    h.control.rpcData.warehouse_complete_rts = { verificationId: 5, receipts: [] };
    assert.deepEqual(await h.actions.completeWarehouseRTSVerification(5, payload), { success: true, data: { verificationId: 5 } });
    assert.deepEqual(writes(h), []);
    assert.equal(h.rpcCalls.length, 1);
    const [{ name, args }] = h.rpcCalls;
    assert.equal(name, 'warehouse_complete_rts');
    assert.deepEqual([args.p_workspace_id, args.p_verification_id, args.p_actor_id, args.p_order_id, args.p_notes],
      [W, 5, 'actor', '123', 'approved']);
    const [plan] = args.p_plans;
    assert.deepEqual([plan.itemId, plan.mode, plan.expectedQty, plan.receipts.length], [9, mode, 2, 1]);
    const [receipt] = plan.receipts;
    assert.deepEqual([receipt.productId, receipt.batchId, receipt.quantity], [targetId, targetId, 2]);
    assert.match(plan.notes, /RTS_META/);
  });
}

for (const [reason, quantity, targetBatchId, expected] of [
  ['excess total', 2, 1, /Total alokasi/],
  ['negative quantity', -1, 1, /negatif/],
  ['non-finite quantity', NaN, 1, /tidak valid/],
  ['missing batch', 1, 999, /batch/i],
] as const) {
  test(`RTS rejects ${reason} on the last allocation before writing any item`, async () => {
    const h = harness(stock({
      warehouse_rts_verifications: [{ id: 5, workspace_id: W, status: 'pending', order_id: 123 }],
      warehouse_rts_verification_items: [8, 9].map(id => ({
        id, workspace_id: W, verification_id: 5, expected_qty: 2, warehouse_product_id: 1, warehouse_products: product(),
      })),
    }));
    const result = await h.actions.completeWarehouseRTSVerification(5, { items: [
      { itemId: 8, expectedQty: 2, mode: 'same_product', restockQty: 1, targetBatchId: 1 },
      { itemId: 9, expectedQty: 2, mode: 'decompose', allocations: [
        { targetProductId: 1, targetBatchId: 1, quantity: 1 },
        { targetProductId: 1, targetBatchId, quantity },
      ] },
    ] });
    assert.equal(result.success, false);
    if (!result.success) assert.match(result.error, expected);
    assert.deepEqual(writes(h), []);
    assert.equal(h.db.warehouse_batches[0].current_qty, 10);
    assert.equal(h.db.warehouse_rts_verifications[0].status, 'pending');
    assert.deepEqual(h.notifications, []);
  });
}

test('RTS rejects a malformed header note before a valid receipt can change stock', async () => {
  const h = harness(stock({
    warehouse_rts_verifications: [{ id: 5, workspace_id: W, status: 'pending', order_id: 123 }],
    warehouse_rts_verification_items: [{ id: 9, workspace_id: W, verification_id: 5, expected_qty: 2, warehouse_product_id: 1, warehouse_products: product() }],
  }));
  const result = await h.actions.completeWarehouseRTSVerification(5, {
    // @ts-expect-error Server Action requests can carry invalid runtime values.
    notes: 42,
    items: [{ itemId: 9, expectedQty: 2, mode: 'same_product', restockQty: 2, targetBatchId: 1 }],
  });
  assert.equal(result.success, false);
  if (!result.success) assert.match(result.error, /Catatan verifikasi RTS/);
  assert.deepEqual(writes(h), []);
  assert.deepEqual(h.notifications, []);
});

test('Dispose blocks unkeyed submissions and skips notification work for a replay', async () => {
  const h = harness();
  await assert.rejects(h.movements.recordDispose(1,1,2,undefined,''), /Muat ulang/);
  assert.equal(h.rpcCalls.length, 0);
  h.control.rpcData.warehouse_dispose_stock = {replayed:true, entry:{id:17}};
  assert.deepEqual(await h.movements.recordDispose(1,1,2,undefined,operationId), {id:17});
  assert.ok(!h.calls.some(c => c.table === 'profiles' || c.table === 'workspace_memberships'));
});
