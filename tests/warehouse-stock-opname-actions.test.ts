import assert from 'node:assert/strict';
import test from 'node:test';
import { warehouseHarness, WORKSPACE as W, OTHER_WORKSPACE as B } from './helpers/warehouse-actions-harness';

const session = (id = 10, extra = {}) => ({ id, workspace_id: W, status: 'counting', entity: 'RLB', warehouse: 'BTN', opname_label: 'December count', opname_date: '2026-12-11', created_at: '2026-12-11T00:00:00Z', ...extra });
const item = (id = 1, extra = {}) => ({ id, workspace_id: W, session_id: 10, warehouse_product_id: 1, product_name: 'Alpha', opname_label: 'December count', sebelum_so: 10, sesudah_so: null, selisih: 0, is_skipped: false, ...extra });
const product = (id = 1, extra = {}) => ({ id, owner_workspace_id: W, name: 'Alpha', category: 'fg', entity: 'RLB', warehouse: 'BTN', is_active: true, ...extra });
const batch = (id = 1, extra = {}) => ({ id, workspace_id: W, warehouse_product_id: 1, batch_code: `LOT-${id}`, current_qty: 10, initial_qty: 10, is_active: true, expired_date: '2027-01-01', created_at: '2026-01-01', ...extra });
const ledger = (id = 1, extra = {}) => ({ id, workspace_id: W, warehouse_product_id: 1, quantity: 10, reference_type: 'manual', notes: null, ...extra });
const writes = (h: ReturnType<typeof warehouseHarness>) => h.calls.filter(c => c.operation !== 'read');
const harness = (seed = {}) => {
  const h = warehouseHarness(seed);
  return { ...h, opname: h.load('warehouse-stock-opname-actions') as typeof import('../lib/warehouse-stock-opname-actions') };
};
const counting = (extra = {}) => ({ warehouse_stock_opname_sessions: [session()], warehouse_stock_opname: [item()], ...extra });
const reviewing = (extra = {}) => counting({
  warehouse_stock_opname_sessions: [session(10, { status: 'reviewing' })],
  warehouse_stock_opname: [item(1, { sesudah_so: 7, selisih: -3 })],
  warehouse_stock_ledger: [ledger(), ledger(2, { workspace_id: B, quantity: 1000 })],
  warehouse_batches: [batch()], ...extra,
});
const mutations = (h: ReturnType<typeof harness>) => [
  ['create', () => h.opname.createStockOpnameSession('RLB', 'BTN', 'Count', '2026-12-11')],
  ['save', () => h.opname.saveStockOpnameCounts(10, [])],
  ['submit', () => h.opname.submitSOForReview(10)],
  ['revert', () => h.opname.revertSOToCounting(10)],
  ['approve', () => h.opname.approveStockOpname(10, { 1: [1, 10, 7, false] })],
  ['cancel', () => h.opname.cancelSOSession(10)],
] as const;

for (const denial of ['denyTab', 'denyPermission'] as const) {
  test(`opname mutations enforce ${denial} before accessing persistence`, async () => {
    const h = harness(counting()); h.control[denial] = true;
    for (const [name, run] of mutations(h)) {
      assert.equal((await run()).success, false, name);
      assert.equal(h.calls.length, 0, name);
      assert.equal(h.rpcCalls.length, 0, name);
    }
  });
}

test('opname reads need Warehouse access; manage permission cannot approve and approve cannot manage', async () => {
  const h = harness(counting()); h.control.denyTab = true;
  await assert.rejects(h.opname.getActiveSOSession(), /Forbidden/);
  await assert.rejects(h.opname.getSOSessionItems(10), /Forbidden/);
  assert.equal(h.calls.length, 0);
  h.control.denyTab = false; h.control.allowedPermissions = new Set(['wh:opname_manage']);
  assert.equal((await h.opname.approveStockOpname(10, { 1: [1, 10, 7, false] })).success, false);
  assert.equal(h.calls.length, 0);
  h.control.allowedPermissions = new Set(['wh:opname_approve']);
  for (const [name, run] of mutations(h)) if (name !== 'approve') assert.equal((await run()).success, false, name);
  assert.equal(h.calls.length, 0);
  assert.equal((await h.opname.getActiveSOSession())?.id, 10, 'reads retain tab-only access');
});

test('active lookup skips empty local sessions without writing and returns the newest populated session', async () => {
  const h = harness({
    warehouse_stock_opname_sessions: [session(11, { created_at: '2026-12-12' }), session(10, { status: 'reviewing' }), session(9, { created_at: '2026-12-09' }), session(20, { workspace_id: B, created_at: '2026-12-13' }), session(30, { status: 'completed', created_at: '2026-12-14' })],
    warehouse_stock_opname: [item(), item(2, { session_id: 9 }), item(3, { workspace_id: B, session_id: 11 })],
  });
  assert.equal((await h.opname.getActiveSOSession())?.id, 10);
  assert.deepEqual(h.db.warehouse_stock_opname_sessions.map(r => r.id).sort(), [9, 10, 11, 20, 30].sort());
  assert.ok(h.db.warehouse_stock_opname.some(r => r.workspace_id === B && r.session_id === 11));
  assert.deepEqual(writes(h), []);
  assert.deepEqual(h.rpcCalls, []);
});

test('a reader cannot delete items arriving just after a zero count', async () => {
  const h = harness(counting({ warehouse_stock_opname: [] }));
  const from = h.client.from;
  h.client.from = table => {
    const query = from(table);
    if (table === 'warehouse_stock_opname') {
      const then = query.then.bind(query);
      query.then = (resolve: (result: unknown) => void, reject: (error: unknown) => void) =>
        then((result: { count?: number }) => {
          if (result.count === 0) h.db.warehouse_stock_opname.push(item());
          resolve(result);
        }, reject);
    }
    return query;
  };
  assert.equal(await h.opname.getActiveSOSession(), null);
  assert.equal((await h.opname.getActiveSOSession())?.id, 10);
  assert.equal(h.db.warehouse_stock_opname.length, 1);
  assert.deepEqual(writes(h), []);
});

test('session item reads are ordered and scoped to both session and workspace', async () => {
  const h = harness({ warehouse_stock_opname: [item(1, { product_name: 'Zulu' }), item(2), item(3, { workspace_id: B }), item(4, { session_id: 11 })] });
  assert.deepEqual((await h.opname.getSOSessionItems(10)).map(r => r.id), [2, 1]);
  assert.deepEqual(await h.opname.getSOSessionItems(99), []);
  assert.deepEqual(writes(h), []);
});

test('truncated session items cannot be offered for counting or approval', async () => {
  const h = harness({ warehouse_stock_opname: [item(1), item(2)] });
  h.control.maxReadRows = 1;
  await assert.rejects(h.opname.getSOSessionItems(10), /tidak lengkap/);
  assert.deepEqual(writes(h), []);
});

test('creation seeds blind counts from active products and workspace/entity/warehouse balances', async () => {
  const h = harness({
    warehouse_products: [product(1, { name: 'Zulu' }), product(2, { name: 'Alpha', category: 'bonus' }), product(3, { owner_workspace_id: B }), product(4, { is_active: false }), product(5, { entity: 'JHN' }), product(6, { warehouse: 'OTHER' })],
    v_warehouse_stock_balance: [{ workspace_id: W, product_id: 1, entity: 'RLB', warehouse: 'BTN', current_stock: '12.5' }, { workspace_id: B, product_id: 1, entity: 'RLB', warehouse: 'BTN', current_stock: 999 }, { workspace_id: W, product_id: 1, entity: 'JHN', warehouse: 'BTN', current_stock: 999 }],
  });
  const result = await h.opname.createStockOpnameSession('RLB', 'BTN', 'Count', '2026-12-11');
  assert.deepEqual(result, { success: true, data: { id: 1 } });
  assert.equal(h.db.warehouse_stock_opname_sessions[0].created_by, 'actor');
  assert.equal(h.db.warehouse_stock_opname_sessions[0].status, 'counting');
  assert.deepEqual(h.db.warehouse_stock_opname.map(r => [r.warehouse_product_id, r.sebelum_so, r.sesudah_so, r.selisih, r.is_skipped]), [[2, 0, null, 0, false], [1, 12.5, null, 0, false]]);
  assert.ok(h.db.warehouse_stock_opname.every(r => r.workspace_id === W && r.session_id === 1 && r.opname_label === 'Count'));
  assert.deepEqual(h.notifications, []);
});

test('creation rejects an existing populated active session without writing', async () => {
  const h = harness(counting());
  const result = await h.opname.createStockOpnameSession('RLB', 'BTN', 'Count', '2026-12-11');
  assert.equal(result.success, false);
  if (!result.success) assert.match(result.error, /Masih ada stock opname aktif/);
  assert.deepEqual(writes(h), []);
});

for (const failure of ['no-products', 'products-read', 'balance-read', 'item-insert', 'legacy-unique']) {
  test(`creation requests scoped cleanup of its new session on ${failure} and retains other workspace data`, async () => {
    const h = harness({ warehouse_products: failure === 'no-products' ? [] : [product()], warehouse_stock_opname_sessions: [session(40, { workspace_id: B })], warehouse_stock_opname: [item(50, { workspace_id: B, session_id: 40 })] });
    h.control.fail = (table, op) =>
      (failure === 'products-read' && table === 'warehouse_products' && op === 'read') ||
      (failure === 'balance-read' && table === 'v_warehouse_stock_balance' && op === 'read') ||
      (failure === 'item-insert' && table === 'warehouse_stock_opname' && op === 'insert') ? 'Storage unavailable' :
      failure === 'legacy-unique' && table === 'warehouse_stock_opname' && op === 'insert' ? 'duplicate key warehouse_stock_opname_warehouse_opname_date_opname_label' : null;
    const result = await h.opname.createStockOpnameSession('RLB', 'BTN', 'Count', '2026-12-11');
    assert.equal(result.success, false);
    if (!result.success) assert.match(result.error, failure === 'no-products' ? /Belum ada produk aktif/ : failure === 'legacy-unique' ? /unique key lama/ : /Storage unavailable/);
    assert.deepEqual(h.rpcCalls, [{ name: 'warehouse_discard_empty_opname',
      args: { p_session_id: 41, p_workspace_id: W, p_actor_id: 'actor' } }]);
    assert.ok(!writes(h).some(call => call.operation === 'delete'));
    assert.deepEqual(h.db.warehouse_stock_opname.map(r => r.id), [50]);
  });
}

test('saving sends null, zero, decimal and skipped counts to one workspace-scoped transaction', async () => {
  const h = harness(counting());
  h.control.rpcData.warehouse_save_opname_counts = 4;
  const counts = [
    {id:1, sesudah_so:0, sebelum_so:10}, {id:2, sesudah_so:null, sebelum_so:10},
    {id:3, sesudah_so:12.5, sebelum_so:10}, {id:4, sesudah_so:-5, sebelum_so:10, is_skipped:true},
  ];
  assert.deepEqual(await h.opname.saveStockOpnameCounts(10, counts), {success:true});
  assert.deepEqual(h.rpcCalls, [{name:'warehouse_save_opname_counts',args:{
    p_workspace_id:W,p_session_id:10,p_counts:[
      {...counts[0],is_skipped:false}, {...counts[1],is_skipped:false},
      {...counts[2],is_skipped:false}, {...counts[3],sesudah_so:null},
    ],
  }}]);
  assert.deepEqual(writes(h), []);
});

for (const invalid of [NaN, Infinity, -1]) {
  test(`saving validates the entire count payload before writes (${String(invalid)})`, async () => {
    const h = harness(counting());
    const result = await h.opname.saveStockOpnameCounts(10, [{ id: 1, sesudah_so: 5, sebelum_so: 10 }, { id: 2, sesudah_so: invalid, sebelum_so: 10 }]);
    assert.equal(result.success, false); assert.deepEqual(writes(h), []); assert.deepEqual(h.rpcCalls, []);
    const badBalance = await h.opname.saveStockOpnameCounts(10, [{ id: 1, sesudah_so: null, sebelum_so: NaN, is_skipped: true }]);
    assert.equal(badBalance.success, false); assert.deepEqual(writes(h), []);
  });
}

test('submit only confirms an explicit scoped transaction result', async () => {
  for (const response of [null, false, 1, true]) {
    const h = harness(counting());
    h.control.rpcData.warehouse_submit_opname = response;
    assert.equal((await h.opname.submitSOForReview(10)).success, response === true);
    assert.deepEqual(h.rpcCalls, [{ name: 'warehouse_submit_opname', args: { p_workspace_id: W, p_session_id: 10 } }]);
    assert.deepEqual(h.calls, []);
  }
});

test('review can return to counting, cancellation only changes counting sessions, and other scopes stay unchanged', async () => {
  const h = harness(counting({ warehouse_stock_opname_sessions: [session(10, { status: 'reviewing' }), session(20, { workspace_id: B }), session(30, { status: 'completed' })] }));
  assert.deepEqual(await h.opname.cancelSOSession(10), { success: true });
  assert.equal(h.db.warehouse_stock_opname_sessions[0].status, 'reviewing', 'existing wrong-state cancellation is a successful no-op');
  assert.deepEqual(await h.opname.revertSOToCounting(10), { success: true });
  assert.equal(h.db.warehouse_stock_opname_sessions[0].status, 'counting');
  assert.deepEqual(await h.opname.cancelSOSession(10), { success: true });
  assert.equal(h.db.warehouse_stock_opname_sessions[0].status, 'canceled');
  for (const id of [20, 30, 999]) { await h.opname.revertSOToCounting(id); await h.opname.cancelSOSession(id); }
  assert.deepEqual(h.db.warehouse_stock_opname_sessions.map(r => r.status), ['canceled', 'counting', 'completed']);
  assert.equal(h.db.warehouse_stock_opname.length, 1, 'cancel does not delete count rows');
});

// Mutation semantics are exercised against PostgreSQL in warehouse-integrity/opname.test.ts.
test('approval forwards the authenticated actor and reviewed items without performing client-side writes', async () => {
  const h = harness(reviewing());
  h.control.rpcData.warehouse_approve_opname = 0;
  assert.deepEqual(await h.opname.approveStockOpname(10,{1:[1,10,10,false]}),{success:true,data:{adjustedCount:0}});
  assert.deepEqual(h.permissions,['warehouse','wh:opname_approve']);
  assert.deepEqual(h.rpcCalls,[{name:'warehouse_approve_opname',args:{
    p_actor_id:'actor', p_session_id:10, p_workspace_id:W, p_reviewed:{1:[1,10,10,false]},
  }}]);
  assert.deepEqual(h.calls,[]);
});

test('missing, invalid or uncertain RPC responses do not cause a second write', async () => {
  for (const response of [null, -1, 0.5, '1']) {
    const h = harness(reviewing());
    h.control.rpcData.warehouse_approve_opname = response;
    assert.equal((await h.opname.approveStockOpname(10, { 1: [1, 10, 7, false] })).success,false);
    assert.equal(h.rpcCalls.length,1);
    assert.deepEqual(h.calls,[]);
  }
  const save = harness(counting());
  save.control.rpcData.warehouse_save_opname_counts = 0;
  assert.equal((await save.opname.saveStockOpnameCounts(10,[{id:1,sebelum_so:10,sesudah_so:0}])).success,false);
  assert.equal(save.rpcCalls.length,1);
});

for (const operation of ['save', 'submit', 'revert', 'approve', 'cancel'] as const) {
  test(`${operation} returns storage errors without reporting success`, async () => {
    const h = harness(reviewing({ warehouse_stock_opname_sessions: [session(10, { status: operation === 'approve' || operation === 'revert' ? 'reviewing' : 'counting' })], warehouse_stock_opname: [item(1, { sesudah_so: 7, selisih: -3 })] }));
    if (operation === 'save' || operation === 'approve' || operation === 'submit') h.control.rpcError = 'Storage unavailable';
    else h.control.fail = (table, op) => table === 'warehouse_stock_opname_sessions' && op === 'update' ? 'Storage unavailable' : null;
    const result = operation === 'save' ? await h.opname.saveStockOpnameCounts(10, [{ id: 1, sesudah_so: 7, sebelum_so: 10 }]) : await mutations(h).find(([name]) => name === operation)![1]();
    assert.deepEqual(result, { success: false, error: 'Storage unavailable' });
    assert.notEqual(h.db.warehouse_stock_opname_sessions[0].status, 'completed');
  });
}

test('all eight legacy actions preserve focused action results, queries, and persisted changes', async () => {
  const cases: [string, any[], Record<string, any>][] = [
    ['getActiveSOSession', [], counting()],
    ['getSOSessionItems', [10], counting()],
    ['createStockOpnameSession', ['RLB', 'BTN', 'Count', '2026-12-11'], { warehouse_products: [product()] }],
    ['saveStockOpnameCounts', [10, [{ id: 1, sesudah_so: 7, sebelum_so: 10 }]], counting()],
    ['submitSOForReview', [10], counting({ warehouse_stock_opname: [item(1, { sesudah_so: 0 })] })],
    ['revertSOToCounting', [10], reviewing()],
    ['approveStockOpname', [10, { 1: [1, 10, 7, false] }], reviewing()],
    ['cancelSOSession', [10], counting()],
  ];
  const comparable = (value: unknown) => JSON.parse(JSON.stringify(value, (key, entry) => {
    if (key === 'completed_at') {
      assert.ok(!Number.isNaN(Date.parse(entry)), 'completion timestamp stays valid');
      return '<completion timestamp>';
    }
    return entry;
  }));
  for (const [name, args, seed] of cases) {
    const legacy = harness(seed), focused = harness(seed);
    for (const h of [legacy,focused]) {
      h.control.rpcData.warehouse_submit_opname = true;
      h.control.rpcData.warehouse_save_opname_counts = 1;
      h.control.rpcData.warehouse_approve_opname = 1;
    }
    const result = await (legacy.actions as any)[name](...args);
    const expected = await (focused.opname as any)[name](...args);
    assert.deepEqual(result, expected, name);
    assert.deepEqual(comparable(legacy.db), comparable(focused.db), `${name} persistence`);
    assert.deepEqual(comparable(legacy.calls), comparable(focused.calls), `${name} queries`);
    assert.deepEqual(legacy.rpcCalls, focused.rpcCalls, name);
    assert.deepEqual(legacy.permissions, focused.permissions, `${name} authorization`);
  }
});
