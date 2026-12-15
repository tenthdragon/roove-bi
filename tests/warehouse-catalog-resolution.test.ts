import assert from 'node:assert/strict';
import test from 'node:test';
import { warehouseHarness, WORKSPACE as W, OTHER_WORKSPACE as B } from './helpers/warehouse-actions-harness';

const business = { workspace_id: W, business_id: 10, business_code: 'RTI' };
const line = { workspace_id: W, scalev_order_id: 72, product_name: 'Paket Tea', variant_sku: 'TEA-01', quantity: 3 };
const order = { id: 72, order_id: 'ORDER', business_code: 'RTI' };
const identifier = (key: string, source: string, normalized = 'tea-01') => ({
  ...business, entity_key: key, entity_type: key.split(':')[0], source,
  identifier: normalized, identifier_normalized: normalized,
});
const variant = (id: number, owner = 10) => ({
  ...business, scalev_variant_id: id, scalev_product_id: id + 100, name: 'Variant ' + id,
  owner_business_id: owner, owner_business_code: owner === 10 ? 'RTI' : 'RLB',
  visibility_kind: owner === 10 ? 'owned' : 'shared',
});
const mapping = (key: string, id: number, owner = 10) => ({
  ...business, business_id: owner, business_code: owner === 10 ? 'RTI' : 'RLB',
  scalev_entity_key: key, scalev_entity_type: key.split(':')[0], warehouse_product_id: id,
  warehouse_products: { id, name: 'Tea', warehouse: 'BTN', entity: 'RLB' },
});
const component = (id: number, quantity: number, name: string) => ({
  ...business, scalev_bundle_id: 17, scalev_variant_id: id, scalev_variant_name: name, quantity,
});
const legacy = {
  workspace_id: W, scalev_product_name: line.product_name, warehouse_product_id: 9,
  deduct_qty_multiplier: 4, warehouse_products: [{ id: 9, entity: 'RLB', warehouse: 'BTN', name: 'Tea' }],
};

function fixture() {
  const h = warehouseHarness({
    scalev_order_lines: [line, { ...line, workspace_id: B }, { ...line, quantity: 0 }],
    warehouse_business_mapping: [{ ...business, is_active: true, deduct_entity: 'RLB', deduct_warehouse: 'BTN' }],
    scalev_webhook_businesses: [{ ...business, id: 10 }],
    scalev_catalog_identifiers: [identifier('variant:1', 'variant.sku')],
    scalev_catalog_variants: [variant(1), variant(2)], scalev_catalog_products: [],
    scalev_catalog_bundle_lines: [],
    warehouse_scalev_catalog_mapping: [mapping('variant:1', 7), mapping('variant:2', 8)],
    warehouse_scalev_mapping: [legacy],
    warehouse_products: [7, 8, 9].map(id => ({ id, owner_workspace_id: W, is_active: true })),
  });
  const { resolveWarehouseTargetsForOrder } = h.load('warehouse-order-targets-internal') as
    typeof import('../lib/warehouse-order-targets-internal');
  const client = h.client as unknown as Parameters<typeof resolveWarehouseTargetsForOrder>[0];
  const resolve = async (overrides: { origin_raw?: string; origin_business_name_raw?: string } = {}) => {
    const result = await resolveWarehouseTargetsForOrder(client, { ...order, ...overrides }, W);
    assert.ok(h.calls.every(call => call.operation === 'read'));
    return result;
  };
  return { ...h, resolve };
}

test('Catalog unique variant ID outranks SKU, product label and legacy mapping after normalization', async () => {
  const h = fixture();
  h.db.scalev_catalog_identifiers.push(identifier('variant:2', 'variant.unique_id', 'tea 01'),
    identifier('product:3', 'product.display', 'paket tea'));
  h.db.scalev_catalog_products.push({ ...business, scalev_product_id: 3, name: 'Paket Tea' });
  h.db.warehouse_scalev_catalog_mapping.push(mapping('product:3', 9));
  const result = await h.resolve();
  assert.deepEqual([...result.desiredByProduct], [[8, 3]]);
  assert.match(result.targets[0].note_context, /catalog:variant.unique_id/);
  assert.deepEqual(result.unmappedProducts, []);
});

test('Catalog skips product matches on SKU alone and uses the next mapped candidate', async () => {
  const h = fixture();
  h.db.scalev_catalog_identifiers = [identifier('product:3', 'variant.unique_id'),
    identifier('variant:1', 'variant.sku'), identifier('variant:2', 'variant.product_name', 'paket tea')];
  h.db.scalev_catalog_products.push({ ...business, scalev_product_id: 3, name: 'Paket Tea' });
  h.db.warehouse_scalev_catalog_mapping = [mapping('product:3', 9), mapping('variant:2', 8)];
  assert.deepEqual([...(await h.resolve()).desiredByProduct], [[8, 3]]);
});

test('Catalog shared variants prefer the visible owner mapping over viewer and foreign workspace', async () => {
  const h = fixture();
  h.db.scalev_catalog_variants = [variant(1, 20)];
  h.db.warehouse_scalev_catalog_mapping.push(mapping('variant:1', 8, 20), { ...mapping('variant:1', 9, 20), workspace_id: B });
  const result = await h.resolve();
  assert.deepEqual([...result.desiredByProduct], [[8, 3]]);
  assert.match(result.targets[0].note_context, /catalog:variant.sku:RLB/);
});

test('Catalog bundles expand in label order and aggregate repeated products with line multipliers', async () => {
  const h = fixture();
  h.db.scalev_catalog_identifiers.push(identifier('bundle:17', 'bundle.custom_id', 'paket tea'));
  h.db.scalev_catalog_bundle_lines = [component(1, 2, 'Z'), component(2, 4, 'A'), component(1, 1, 'B')];
  const result = await h.resolve();
  assert.deepEqual(result.targets.map(t => [t.scalev_product_name, t.quantity]),
    [['Paket Tea -> A', 12], ['Paket Tea -> B', 3], ['Paket Tea -> Z', 6]]);
  assert.deepEqual([...result.desiredByProduct], [[8, 12], [7, 9]]);
});

test('Catalog incomplete bundles do not keep partial components when a lower priority variant exists', async () => {
  const h = fixture();
  h.db.scalev_catalog_identifiers.push(identifier('bundle:17', 'bundle.custom_id', 'paket tea'));
  h.db.scalev_catalog_bundle_lines = [component(2, 5, 'A'), component(33, 1, 'B')];
  assert.deepEqual([...(await h.resolve()).desiredByProduct], [[7, 3]]);
});

for (const change of [{ is_active: false }, { owner_workspace_id: B }]) {
  test('Catalog rejects ' + Object.keys(change)[0] + ' mismatch without substituting legacy stock', async () => {
    const h = fixture();
    Object.assign(h.db.warehouse_products[0], change);
    const result = await h.resolve();
    assert.equal(result.targets.length, 0);
    assert.deepEqual(result.unmappedProducts, [line.product_name]);
  });
}

test('Catalog disallowed destination does not silently fall back to legacy mapping', async () => {
  const h = fixture();
  h.db.warehouse_scalev_catalog_mapping[0].warehouse_products.warehouse = 'OTHER';
  const result = await h.resolve();
  assert.deepEqual(result.targets, []);
  assert.deepEqual(result.unmappedProducts, [line.product_name]);
  assert.deepEqual(h.rpcCalls, []);
});

test('Catalog distinguishes a missing optional table from a failed read and preserves legacy multipliers', async () => {
  const h = fixture();
  h.control.fail = table => table === 'scalev_catalog_identifiers' ? 'relation does not exist' : null;
  assert.deepEqual([...(await h.resolve()).desiredByProduct], [[9, 12]]);
  h.control.fail = table => table === 'scalev_catalog_identifiers' ? 'connection lost' : null;
  await assert.rejects(h.resolve, { message: 'connection lost' });
});

test('Catalog ignored legacy names only skip lines when a canonical target is absent', async () => {
  const h = fixture();
  h.db.warehouse_scalev_mapping[0].is_ignored = true;
  assert.deepEqual([...(await h.resolve()).desiredByProduct], [[7, 3]]);
  h.db.scalev_catalog_identifiers = [];
  const result = await h.resolve();
  assert.equal(result.skippedIgnored, 1);
  assert.deepEqual(result.targets, []);
  assert.deepEqual(result.unmappedProducts, []);
});

test('Catalog respects the physical origin and order line stock owner before the catalog owner', async () => {
  const h = fixture();
  h.db.warehouse_origin_registry.push({
    id: 1, workspace_id: W, is_active: true, operator_business_code: 'RTI', internal_warehouse_code: 'BTN',
    external_origin_business_name_normalized: 'seller', external_origin_name_normalized: 'hub',
  });
  const origin = { origin_business_name_raw: 'Seller', origin_raw: 'Hub' };
  h.db.scalev_order_lines[0].stock_owner_business_code = 'RLB';
  const result = await h.resolve(origin);
  assert.equal(result.targets[0].owner_business_code, 'RLB');
  assert.match(result.targets[0].note_context, /owner-line/);
  h.db.scalev_order_lines[0].stock_owner_business_code = 'OTHER';
  assert.deepEqual((await h.resolve(origin)).unmappedProducts, [line.product_name]);
});

test('Catalog resolves bundle components by the owner when the viewer has no variant', async () => {
  const h = fixture();
  h.db.scalev_catalog_identifiers = [identifier('bundle:17', 'bundle.name', 'paket tea')];
  h.db.scalev_catalog_bundle_lines = [component(2, 3, 'Tea')];
  h.db.scalev_catalog_variants = [{ ...variant(2, 20), business_id: 20, business_code: 'RLB' }];
  h.db.warehouse_scalev_catalog_mapping = [mapping('variant:2', 8, 20)];
  assert.deepEqual([...(await h.resolve()).desiredByProduct], [[8, 9]]);
});

test('Catalog ignores identifiers from a different business or workspace', async () => {
  const h = fixture();
  h.db.scalev_catalog_identifiers = [
    { ...identifier('variant:1', 'variant.unique_id'), workspace_id: B },
    { ...identifier('variant:1', 'variant.sku'), business_id: 11 },
  ];
  assert.deepEqual([...(await h.resolve()).desiredByProduct], [[9, 12]]);
});

test('Catalog suspicious legacy variant uses only allowed warehouse fallback targets', async () => {
  const h = fixture();
  h.db.scalev_catalog_identifiers = [];
  h.db.scalev_order_lines[0].product_name = 'Roove Tea sachet';
  h.db.warehouse_scalev_mapping[0].scalev_product_name = 'Roove Tea sachet';
  h.db.warehouse_scalev_mapping[0].warehouse_products[0].name = 'Roove Coffee sachet';
  h.control.rpcData.warehouse_find_product_for_deduction = [{ id: 8 }];
  assert.deepEqual([...(await h.resolve()).desiredByProduct], [[8, 3]]);
  assert.deepEqual(h.rpcCalls, [{ name: 'warehouse_find_product_for_deduction',
    args: { p_scalev_name: 'Roove Tea sachet', p_entity: 'RLB', p_warehouse: 'BTN' } }]);
});

test('Catalog resolution from Daily Summary retains access checks and reconciles matching net quantities', async () => {
  const h = fixture();
  h.db.workspaces = [{ id: W, settings: {
    warehouse_go_live_at: '2026-05-01T07:00:00.000Z', warehouse_reconcile_mode: 'legacy_attribution',
  } }];
  h.db.scalev_orders = [{ ...order, workspace_id: W, status: 'shipped', shipped_time: '2026-05-01T09:00:00Z' }];
  h.control.denyTab = true;
  await assert.rejects(h.actions.getUndeductedOrders('2026-05-01'), /Forbidden/);
  assert.equal(h.calls.length, 0);
  h.control.denyTab = false;
  const missing = await h.actions.getUndeductedOrders('2026-05-01');
  assert.deepEqual(missing.rows.map(row => row.order_id), [order.order_id]);
  h.db.warehouse_stock_ledger.push({
    workspace_id: W, scalev_order_id: order.id, reference_id: order.order_id, reference_type: 'scalev_order',
    warehouse_product_id: 7, quantity: -3,
  });
  assert.equal((await h.actions.getUndeductedOrders('2026-05-01')).totalCount, 0);
  assert.ok(h.calls.every(call => call.operation === 'read'));
  assert.deepEqual(h.rpcCalls, []);
});

test('Catalog rejects a legacy RPC candidate from another workspace before computing deductions', async () => {
  const h = fixture();
  h.db.scalev_catalog_identifiers = [];
  h.db.warehouse_scalev_mapping = [];
  h.db.warehouse_products[0].owner_workspace_id = B;
  h.control.rpcData.warehouse_find_product_for_deduction = [{ id: 7 }];
  const result = await h.resolve();
  assert.equal(h.rpcCalls.length, 1);
  assert.deepEqual(result.targets, []);
  assert.equal(result.desiredByProduct.size, 0);
  assert.deepEqual(result.unmappedProducts, [line.product_name]);
});

for (const mode of ['legacy_attribution', 'strict_mapping']) {
  test(`Mixed bundle remains flagged for review after matching components post in ${mode}`, async () => {
    const h = fixture();
    h.db.workspaces = [{ id: W, settings: {
      warehouse_go_live_at: '2026-05-01T07:00:00.000Z', warehouse_reconcile_mode: mode,
    } }];
    h.db.warehouse_rts_verifications = [];
    h.db.scalev_orders = [{ ...order, workspace_id: W, status: 'shipped', shipped_time: '2026-05-01T09:00:00Z' }];
    h.db.scalev_catalog_identifiers.push(identifier('bundle:17', 'bundle.custom_id', 'paket tea'));
    h.db.scalev_catalog_bundle_lines = [component(1, 2, 'A'), component(2, 4, 'B')];
    h.db.warehouse_scalev_catalog_mapping[1].warehouse_products.warehouse = 'OTHER';
    const state = await h.resolve();
    assert.deepEqual([...state.desiredByProduct], [[7, 6]]);
    assert.deepEqual(state.unmappedProducts, [line.product_name]);
    h.control.rpcData.warehouse_reconcile_scalev_order = { reversed: 0, deducted: 1 };
    const first = await h.actions.backfillSingleOrder(order.order_id);
    assert.equal(first.action, 'partial');
    assert.equal(first.deducted, 1);
    assert.equal(first.skipped, 1);
    assert.equal(first.problem, 'no_product_mapping');
    assert.match(first.problem_detail!, /Paket Tea/);
    h.db.warehouse_stock_ledger.push({ id: 1, workspace_id: W, reference_type: 'scalev_order',
      reference_id: order.order_id, scalev_order_id: order.id, warehouse_product_id: 7, quantity: -6 });
    h.control.rpcData.warehouse_reconcile_scalev_order = { reversed: 0, deducted: 0 };
    const retry = await h.actions.backfillSingleOrder(order.order_id);
    assert.equal(retry.action, 'partial');
    assert.equal(retry.deducted, 0);
    assert.equal(h.rpcCalls.filter(c => c.args.p_targets.length).length, 1);
    assert.equal(h.rpcCalls[0].args.p_targets.length, 1);
    const page = await h.actions.getUndeductedOrders('2026-05-01');
    assert.deepEqual(page.rows.map(row => [row.order_id, row.problem]), [['ORDER', 'no_product_mapping']]);
  });
}
