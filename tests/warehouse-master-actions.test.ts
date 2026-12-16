import assert from 'node:assert/strict';
import test from 'node:test';
import { warehouseHarness, WORKSPACE as W, OTHER_WORKSPACE as B } from './helpers/warehouse-actions-harness';

const product = (id = 1, extra = {}) => ({ id, owner_workspace_id: W, name: 'Alpha', sku: 'A', category: 'fg', unit: 'pcs', entity: 'RLB', warehouse: 'BTN', is_active: true, brand_id: 1, scalev_product_names: ['Alpha', 'Alias'], ...extra });
const mapping = (id = 1, extra = {}) => ({ id, workspace_id: W, business_code: 'RLB', deduct_entity: 'RLB', deduct_warehouse: 'BTN', is_active: true, is_primary: true, notes: null, ...extra });
const writes = (h: ReturnType<typeof warehouseHarness>) => h.calls.filter(call => call.operation !== 'read');

for (const [tab, permission] of [['warehouse', null], ['ppic', null], ['warehouse-settings', 'whs:products'], ['warehouse-settings', 'whs:mapping'], ['warehouse-settings', 'whs:warehouses']] as const) {
  test(`product lookup retains ${tab}/${permission ?? 'tab'} read access without granting edits`, async () => {
    const h = warehouseHarness({ warehouse_products: [product(), product(2, { owner_workspace_id: B })] });
    h.control.allowedTabs = new Set([tab]); h.control.allowedPermissions = new Set(permission ? [permission] : []);
    assert.deepEqual((await h.masters.getProducts()).map(row => row.id), [1]);
    if (permission !== 'whs:products') await assert.rejects(h.masters.updateProduct(1, { name: 'Changed' }), /Forbidden/);
    assert.deepEqual(writes(h), []);
  });
}

test('product readers reject unrelated tabs and require settings-specific permissions for full master data', async () => {
  const h = warehouseHarness();
  h.control.allowedTabs = new Set(['warehouse-settings']); h.control.allowedPermissions = new Set(['whs:vendors']);
  await assert.rejects(h.masters.getProducts(), /Forbidden/);
  await assert.rejects(h.masters.getProductsFull(), /Forbidden/);
  assert.deepEqual(h.calls, []);
  h.control.allowedPermissions = new Set(['whs:warehouses']);
  assert.deepEqual(await h.masters.getProductsFull(), []);
  h.control.allowedTabs = new Set(['warehouse']);
  await assert.rejects(h.masters.getProductsFull(), /Forbidden/);
});

test('product lists preserve active defaults, explicit inactive inclusion, filters and sort order', async () => {
  const h = warehouseHarness({ warehouse_products: [
    product(1, { name: 'Zulu' }), product(2, { name: 'Beta', is_active: false }),
    product(3), product(4, { entity: 'JHN', warehouse: 'JKT', category: 'wip', brand_id: 2 }),
    product(5, { owner_workspace_id: B }),
  ] });
  assert.deepEqual((await h.masters.getProducts()).map(row => row.id), [3, 1, 4]);
  assert.deepEqual((await h.masters.getProducts({ activeOnly: false, category: 'fg', entity: 'RLB', warehouse: 'BTN' })).map(row => row.id), [3, 2, 1]);
  assert.deepEqual((await h.masters.getProductsFull({ includeInactive: true, brand_id: 1, category: 'fg', entity: 'RLB', warehouse: 'BTN' })).map(row => row.id), [3, 2, 1]);
  assert.deepEqual((await h.masters.getProductsFull({ brand_id: 1 })).map(row => row.id), [3, 1]);
});

test('creating products fixes ownership/active state and records a normalized audit snapshot', async () => {
  const h = warehouseHarness();
  const result = await h.masters.createProduct({ name: 'New', category: 'fg', unit: 'pcs', entity: 'RLB', warehouse: 'BTN', owner_workspace_id: B, is_active: false, scalev_product_names: [' Alias ', ''] } as any);
  assert.equal(result.owner_workspace_id, W); assert.equal(result.is_active, true);
  assert.deepEqual(h.permissions, ['warehouse-settings', 'whs:products']);
  assert.equal(h.auditLogs.length, 1); assert.equal(h.auditLogs[0].action, 'create');
  assert.equal(h.auditLogs[0].targetId, String(result.id));
  assert.deepEqual(h.auditLogs[0].afterState.scalev_product_names, ['Alias']);
});

test('product update audits actual changes, ignores alias ordering, and rejects foreign ids', async () => {
  const h = warehouseHarness({ warehouse_products: [product(), product(2, { owner_workspace_id: B })] });
  await h.masters.updateProduct(1, { scalev_product_names: ['Alias', 'Alpha'] });
  assert.equal(h.auditLogs.length, 0);
  await h.masters.updateProduct(1, { name: 'Renamed', hpp: 100 });
  assert.equal(h.db.warehouse_products[0].name, 'Renamed');
  assert.deepEqual(h.auditLogs[0].changedFields, ['name', 'hpp']);
  assert.equal(h.auditLogs[0].beforeState.name, 'Alpha'); assert.equal(h.auditLogs[0].afterState.name, 'Renamed');
  const count = writes(h).length;
  await assert.rejects(h.masters.updateProduct(2, { name: 'Wrong' }), /tidak ditemukan/);
  await assert.rejects(h.masters.deactivateProduct(2), /tidak ditemukan/);
  assert.equal(writes(h).length, count); assert.equal(h.db.warehouse_products[1].name, 'Alpha');
  await h.masters.deactivateProduct(1);
  assert.equal(h.db.warehouse_products[0].is_active, false);
  assert.equal(h.auditLogs.at(-1)!.action, 'deactivate');
});

test('failed master writes never emit successful audit entries; audit errors are still surfaced', async () => {
  const h = warehouseHarness({ warehouse_products: [product()] });
  h.control.fail = (_table, operation) => operation === 'read' ? null : 'Write failed';
  await assert.rejects(h.masters.createProduct(product()), { message: 'Write failed' });
  await assert.rejects(h.masters.updateProduct(1, { name: 'Changed' }), { message: 'Write failed' });
  await assert.rejects(h.masters.deactivateProduct(1), { message: 'Write failed' });
  assert.deepEqual(h.auditLogs, []);
  h.control.fail = () => null; h.control.auditError = 'Audit failed';
  await assert.rejects(h.masters.updateProduct(1, { name: 'Changed' }), /Audit failed/);
});

for (const [tab, permission] of [['ppic', null], ['warehouse-settings', 'whs:vendors'], ['warehouse-settings', 'whs:products']] as const) {
  test(`vendor reads retain ${tab}/${permission ?? 'tab'} access`, async () => {
    const h = warehouseHarness({ warehouse_vendors: [{ id: 1, workspace_id: W, name: 'Local' }, { id: 2, workspace_id: B, name: 'Foreign' }] });
    h.control.allowedTabs = new Set([tab]); h.control.allowedPermissions = new Set(permission ? [permission] : []);
    assert.deepEqual((await h.masters.getVendors()).map(row => row.name), ['Local']);
    if (permission !== 'whs:vendors') await assert.rejects(h.masters.createVendor({ name: 'Denied' }), /Forbidden/);
    assert.deepEqual(writes(h), []);
  });
}

test('vendor CRUD uses the active workspace, preserves sorted reads and cannot mutate foreign ids', async () => {
  const h = warehouseHarness({ warehouse_vendors: [{ id: 1, workspace_id: W, name: 'Zulu' }, { id: 2, workspace_id: B, name: 'Foreign' }] });
  const created = await h.masters.createVendor({ name: 'Alpha', is_pkp: true, workspace_id: B } as any);
  assert.equal(created.workspace_id, W); assert.equal(created.is_pkp, true);
  assert.deepEqual((await h.masters.getVendors()).map(row => row.name), ['Alpha', 'Zulu']);
  assert.equal(await h.masters.updateVendor(created.id, { phone: '123' }), undefined);
  assert.equal(h.db.warehouse_vendors.find(row => row.id === created.id)!.phone, '123');
  await h.masters.updateVendor(2, { name: 'Wrong' }); await h.masters.deleteVendor(2);
  assert.equal(h.db.warehouse_vendors.find(row => row.id === 2)!.name, 'Foreign');
  await h.masters.deleteVendor(created.id);
  assert.deepEqual((await h.masters.getVendors()).map(row => row.id), [1]);
  h.control.allowedTabs = new Set(['warehouse']); h.control.allowedPermissions = new Set();
  await assert.rejects(h.masters.getVendors(), /Forbidden/);
});

for (const [name, args] of [
  ['createProduct', [product()]], ['updateProduct', [1, { name: 'Changed' }]], ['deactivateProduct', [1]],
  ['createVendor', [{ name: 'New' }]], ['updateVendor', [1, { name: 'Changed' }]], ['deleteVendor', [1]],
  ['getScalevMappings', []], ['getScalevFrequencies', []], ['getScalevPriceTiers', []],
  ['updateScalevMapping', [1, null]], ['syncScalevProductNames', []],
] as const) {
  test(`${name} rejects missing settings permission before persistence or RPC`, async () => {
    const h = warehouseHarness(); h.control.allowedTabs = new Set(['warehouse-settings']); h.control.allowedPermissions = new Set();
    await assert.rejects((h.masters[name] as Function)(...args), /Forbidden/);
    assert.deepEqual(h.calls, []); assert.deepEqual(h.rpcCalls, []); assert.deepEqual(h.auditLogs, []);
  });
}

test('ScaleV mapping filters preserve mapped/unmapped/ignored semantics and workspace scope', async () => {
  const h = warehouseHarness({ warehouse_scalev_mapping: [
    { id: 1, workspace_id: W, scalev_product_name: 'Mapped', warehouse_product_id: 1, is_ignored: false },
    { id: 2, workspace_id: W, scalev_product_name: 'Unmapped', warehouse_product_id: null, is_ignored: false },
    { id: 3, workspace_id: W, scalev_product_name: 'Ignored', warehouse_product_id: null, is_ignored: true },
    { id: 4, workspace_id: B, scalev_product_name: 'Foreign', warehouse_product_id: 2, is_ignored: false },
  ] });
  assert.deepEqual((await h.masters.getScalevMappings('all')).map(row => row.id), [3, 1, 2]);
  for (const [filter, id] of [['mapped', 1], ['unmapped', 2], ['ignored', 3]] as const) {
    const rows = await h.masters.getScalevMappings(filter); assert.deepEqual(rows.map(row => row.id), [id]); assert.equal(rows[0].frequency, 0);
  }
});

test('ScaleV mapping edits retain ownership checks and audit action classification', async () => {
  const h = warehouseHarness({ warehouse_products: [product(), product(2, { owner_workspace_id: B })], warehouse_scalev_mapping: [
    { id: 1, workspace_id: W, scalev_product_name: 'Alpha', warehouse_product_id: null, deduct_qty_multiplier: 1, is_ignored: false, notes: null },
    { id: 2, workspace_id: B, scalev_product_name: 'Foreign', warehouse_product_id: null },
  ] });
  await assert.rejects(h.masters.updateScalevMapping(1, 2), /workspace aktif/);
  await assert.rejects(h.masters.updateScalevMapping(2, null), /tidak ditemukan/);
  assert.deepEqual(writes(h), []);
  await h.masters.updateScalevMapping(1, 1); assert.equal(h.auditLogs.at(-1)!.action, 'map');
  await h.masters.updateScalevMapping(1, 1, 2); assert.equal(h.auditLogs.at(-1)!.action, 'update_multiplier');
  await h.masters.updateScalevMapping(1, 1, 2, true); assert.equal(h.auditLogs.at(-1)!.action, 'ignore');
  await h.masters.updateScalevMapping(1, 1, 2, false); assert.equal(h.auditLogs.at(-1)!.action, 'unignore');
  await h.masters.updateScalevMapping(1, null); assert.equal(h.auditLogs.at(-1)!.action, 'unmap');
  const count = h.auditLogs.length; await h.masters.updateScalevMapping(1, null); assert.equal(h.auditLogs.length, count);
});

test('mapping RPCs remain workspace-scoped, keep read fallbacks, and audit sync only after success', async () => {
  const h = warehouseHarness();
  h.control.rpcData.warehouse_scalev_mapping_frequencies = [{ product_name: 'Alpha', cnt: 3 }];
  h.control.rpcData.warehouse_scalev_price_tiers = [{ product_name: 'Alpha', price_tier: 100, cnt: 2 }, { product_name: 'Alpha', price_tier: 200, cnt: 1 }];
  assert.deepEqual(await h.masters.getScalevFrequencies(), { Alpha: 3 });
  assert.deepEqual(await h.masters.getScalevPriceTiers(), { Alpha: [{ price: 100, count: 2 }, { price: 200, count: 1 }] });
  await h.masters.syncScalevProductNames();
  assert.ok(h.rpcCalls.every(call => call.args.p_workspace_id === W));
  assert.equal(h.auditLogs[0].action, 'sync_names');
  h.control.rpcThrows = true;
  assert.deepEqual(await h.masters.getScalevFrequencies(), {}); assert.deepEqual(await h.masters.getScalevPriceTiers(), {});
  await assert.rejects(h.masters.syncScalevProductNames(), /RPC transport/);
  assert.equal(h.auditLogs.length, 1);
});

test('business mapping access remains tied to Business Settings, not Warehouse Settings', async () => {
  const h = warehouseHarness(); h.control.allowedTabs = new Set(['warehouse-settings']);
  for (const action of [() => h.masters.getWarehouseBusinessMappings(), () => h.masters.updateWarehouseBusinessMapping(1, 'is_active', false), () => h.masters.createWarehouseBusinessMapping('RLB', 'RLB'), () => h.masters.removeWarehouseBusinessMapping(1)]) {
    await assert.rejects(action(), /Forbidden/);
  }
  assert.deepEqual(h.calls, []);
  h.control.allowedTabs = new Set(['business-settings']); h.control.allowedPermissions = new Set();
  assert.deepEqual(await h.masters.getWarehouseBusinessMappings(), []);
});

test('business mapping create normalizes identifiers, upserts in workspace and keeps one active primary', async () => {
  const h = warehouseHarness({ warehouse_business_mapping: [mapping(1, { workspace_id: B })] });
  await assert.rejects(h.masters.createWarehouseBusinessMapping('', 'RLB'), /Business code/);
  await assert.rejects(h.masters.createWarehouseBusinessMapping('RLB', ''), /Entity/);
  assert.deepEqual(writes(h), []);
  await h.masters.createWarehouseBusinessMapping(' rlb ', ' rlb ', ' btn ');
  await h.masters.createWarehouseBusinessMapping('RLB', 'JHN', 'JKT');
  await h.masters.createWarehouseBusinessMapping('RLB', 'RLB', 'BTN');
  const own = h.db.warehouse_business_mapping.filter(row => row.workspace_id === W);
  assert.equal(own.length, 2); assert.equal(own.filter(row => row.is_primary).length, 1);
  assert.equal(own.find(row => row.is_primary)!.deduct_entity, 'RLB');
  assert.equal(h.db.warehouse_business_mapping[0].is_primary, true);
  assert.equal(h.auditLogs.at(-1)!.action, 'upsert');
});

test('business mapping update and delete reassign the primary only within the same workspace/business', async () => {
  const h = warehouseHarness({ warehouse_business_mapping: [mapping(), mapping(2, { deduct_entity: 'JHN', is_primary: false }), mapping(3, { workspace_id: B }), mapping(4, { business_code: 'OTHER' })] });
  await h.masters.updateWarehouseBusinessMapping(2, 'is_primary', true);
  assert.equal(h.db.warehouse_business_mapping[0].is_primary, false); assert.equal(h.db.warehouse_business_mapping[1].is_primary, true);
  await h.masters.updateWarehouseBusinessMapping(2, 'deduct_warehouse', ' jkt ');
  assert.equal(h.db.warehouse_business_mapping[1].deduct_warehouse, 'JKT');
  await h.masters.updateWarehouseBusinessMapping(2, 'is_active', false);
  assert.equal(h.db.warehouse_business_mapping[0].is_primary, true); assert.equal(h.db.warehouse_business_mapping[1].is_primary, false);
  await h.masters.removeWarehouseBusinessMapping(2);
  assert.equal(h.auditLogs.at(-1)!.action, 'delete');
  assert.ok(h.db.warehouse_business_mapping.filter(row => row.id === 3 || row.id === 4).every(row => row.is_primary));
  const count = writes(h).length;
  await assert.rejects(h.masters.updateWarehouseBusinessMapping(3, 'is_primary', false), /tidak ditemukan/);
  await assert.rejects(h.masters.removeWarehouseBusinessMapping(3), /tidak ditemukan/);
  assert.equal(writes(h).length, count);
  assert.deepEqual((await h.masters.getWarehouseBusinessMappings()).map(row => row.id), [4, 1]);
});
