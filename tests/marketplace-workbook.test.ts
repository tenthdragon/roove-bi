import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { beforeEach, mock, test } from 'node:test';
import * as XLSX from 'xlsx';
import { buildMarketplaceIntakeSourceConfig, type MarketplaceIntakePlatform } from '../lib/marketplace-intake-sources';
import { parseMarketplaceWorkbook } from '../lib/marketplace-upload/workbook';

const require = createRequire(import.meta.url);
const workspaceId = 'test-workspace';
const created = '2026-05-04T18:10:00Z';
const rows = {
  shopee: [{ 'No. Pesanan': 'S01', 'Nama Produk': 'Sample', 'SKU Induk': 'ABC', Jumlah: 2,
    'Harga Setelah Diskon': '12.500', 'Waktu Pesanan Dibuat': created, 'No. Resi': 'SHIP' }],
  tiktok: [{ 'Order ID': 'Platform unique identifier' },
    { 'Order ID': 'T01', 'Seller SKU': 'ABC', 'Product Name': 'Sample', Quantity: 2,
      'SKU Subtotal After Discount': 25000, 'Created Time': created, 'Tracking ID': 'SHIP' }],
  blibli: [{ 'No. Order': 'B01', 'Merchant Sku': 'ABC', 'Nama Produk': 'Sample', 'Total Barang': 2,
    'Harga Produk': 12500, 'Tanggal Order': created, 'No. Awb': 'SHIP' }],
  lazada: ['12', '2'].map(orderItemId => ({ orderNumber: '900', orderItemId, sellerSku: 'ABC',
    itemName: 'Sample', unitPrice: 12500, paidPrice: 12000, createTime: created, trackingCode: 'SHIP' })),
};
const ids = { shopee: 'S01', tiktok: 'T01', blibli: 'B01', lazada: '900' };

// Only held multi-item Lazada previews change keys. No new key is saved for these orders.
const fingerprints = {
  shopee: 'e8600e571025a850cdd0df412a5d9522edcb46fc1b9722206549baec6f0740cb',
  tiktok: '266859d4baede3290d2bc07ebe0f08a6b8d8c1b49e09b0311e939033ca016fec',
  blibli: '42968f05609268448b657701b253409195811cc9044e34bac9376e5564f7bd3f',
  lazada: '01d9f79ab405efb9d52af61f9612cee82fcceb420331ebf7ff758f9d18d5fa90',
};

function workbook(data: object[]) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(data), 'Orders');
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([{ 'Order ID': 'ignored' }]), 'Other');
  return new File([XLSX.write(book, { type: 'array', bookType: 'xlsx' })], 'test.xlsx');
}

const config = (platform: MarketplaceIntakePlatform) =>
  buildMarketplaceIntakeSourceConfig({ platform, businessCode: 'DEMO', allowedStores: ['Example Shop'] });
let sources = Object.keys(rows).map(key => config(key as MarketplaceIntakePlatform));
let tables: Record<string, Record<string, unknown>[]>;
mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network call'));
beforeEach(() => {
  sources = Object.keys(rows).map(key => config(key as MarketplaceIntakePlatform));
  tables = {
    scalev_webhook_businesses: [{ id: 1, business_code: 'DEMO', is_active: true }],
    scalev_catalog_bundles: [], marketplace_intake_manual_memory: [],
    marketplace_intake_sku_aliases: [], scalev_catalog_identifiers: [],
  };
});

// The preview can read only these tables. No order writer, credentials or ScaleV connection.
function from(table: string) {
  assert.ok(Object.hasOwn(tables, table), table);
  const filters = new Map<string, unknown>();
  function read() {
    assert.equal(filters.get('workspace_id'), workspaceId, table);
    if (table.startsWith('scalev_catalog_')) assert.equal(filters.get('business_id'), 1);
    return structuredClone(tables[table]);
  }
  return {
    select() { return this; },
    eq(key: string, value: unknown) { filters.set(key, value); return this; },
    in(key: string, value: string[]) { filters.set(key, value); return this; },
    order() { return this; },
    maybeSingle() { return { data: read()[0] || null, error: null }; },
    then(resolve: (result: unknown) => void) { resolve({ data: read(), error: null }); },
  };
}
function stub(path: string, exports: object) {
  require.cache[require.resolve(path)] = { exports } as NodeModule;
}
stub('../lib/service-supabase', { createServiceSupabase: () => ({ from }) });
stub('../lib/marketplace-intake-workspace-sources', {
  listWorkspaceMarketplaceIntakeSourceConfigs: async (workspace: string) => {
    assert.equal(workspace, workspaceId);
    return sources;
  },
});
stub('../lib/marketplace-intake-source-store-scopes', {
  resolveMarketplaceIntakeSourceConfig: async (workspace: string, key: string) => {
    assert.equal(workspace, workspaceId);
    const source = sources.find(item => item.sourceKey === key);
    assert.ok(source);
    return source;
  },
});
const { previewMarketplaceIntake } = require('../lib/marketplace-intake') as typeof import('../lib/marketplace-intake');

for (const platform of Object.keys(rows) as MarketplaceIntakePlatform[]) {
  test('Intake preview reads ' + platform + ' with automatic and explicit source selection', async () => {
    const file = workbook(rows[platform]);
    const preview = await previewMarketplaceIntake({ workspaceId, file });
    const explicit = await previewMarketplaceIntake({ workspaceId, file, sourceKey: config(platform).sourceKey });
    assert.deepEqual({ ...preview, generatedAt: null }, { ...explicit, generatedAt: null });
    assert.equal(preview.platform, platform);
    assert.equal(preview.rowCount, platform === 'lazada' ? 2 : 1);
    assert.equal(preview.sourceOrderDate, '2026-05-05');
    assert.equal(preview.fingerprint, fingerprints[platform]);
    assert.equal(preview.summary.totalOrders, 1);
    assert.equal(preview.summary.needsReviewOrders, 1);
    assert.equal(preview.summary.unidentifiedLines, 1);
    const [order] = preview.orders;
    assert.equal(order.externalOrderId, ids[platform]);
    assert.equal(order.trackingNumber, 'SHIP');
    assert.equal(order.lines.length, 1);
    const [line] = order.lines;
    assert.equal(line.quantity, 2);
    assert.equal(line.lineSubtotal, 25000);
    assert.equal(line.mpSku, 'ABC');
    assert.equal(line.lineStatus, 'not_identified');
  });

  test('Upload workbook handles ' + platform + ' independently of Intake and without importing', async () => {
    const file = workbook(rows[platform]);
    if (platform === 'blibli') {
      await assert.rejects(parseMarketplaceWorkbook(file), /tidak dikenali/);
      return;
    }
    const result = await parseMarketplaceWorkbook(file);
    assert.equal(result.platform, platform);
    assert.equal(result.rowCount, rows[platform].length);
    assert.equal(result.orders.length, 1);
    const [order] = result.orders;
    assert.equal(order.externalId, platform === 'lazada' ? '900' : ids[platform]);
    assert.equal(order.lines.length, 1);
    assert.equal(order.lines[0].quantity, 2);
    assert.equal(order.lines[0].sku, 'ABC');
    // Existing Upload reads '12.500' as 12.5 and uses Lazada paidPrice, unlike Intake.
    assert.equal(order.lines[0].lineSubtotal, { lazada: 24000, shopee: 25, tiktok: 25000 }[platform]);
  });
}

test('Lazada holds multi-item orders despite complete store matches, independent of row order', async () => {
  tables.scalev_catalog_identifiers = [{ identifier: 'ABC', entity_key: 'bundle:8',
    entity_label: 'Example Shop Sample', scalev_bundle_id: 8, source: 'bundle.custom_id' }];
  const preview = await previewMarketplaceIntake({ workspaceId, file: workbook(rows.lazada) });
  const reversed = await previewMarketplaceIntake({ workspaceId, file: workbook([...rows.lazada].reverse()) });
  assert.equal(preview.fingerprint, reversed.fingerprint);
  assert.equal(preview.summary.identifiedLines, 1);
  assert.equal(preview.summary.readyOrders, 0);
  assert.equal(preview.orders[0].orderStatus, 'needs_review');
  assert.ok(preview.orders[0].issueCodes.includes('lazada_multi_item'));
  const { saveMarketplaceIntakePreview } = require('../lib/marketplace-intake');
  // An older tab may still say ready, have no review marker and only one aggregated SKU.
  preview.orders[0].issueCodes = [];
  preview.orders[0].orderStatus = 'ready';
  delete preview.orders[0].rawMeta.orderItemIds;
  await assert.rejects(saveMarketplaceIntakePreview({ workspaceId, preview, uploadedByEmail: null }), /Lazada.*ditinjau/);
});

test('Lazada keeps single-item IDs and amounts on both paths', async () => {
  const file = workbook([rows.lazada[0]]);
  const preview = await previewMarketplaceIntake({ workspaceId, file });
  assert.equal(preview.orders[0].externalOrderId, '12');
  assert.equal(preview.orders[0].rawMeta.marketplaceOrderNumber, '900');
  assert.equal(preview.orders[0].lines[0].lineSubtotal, 12500);
  assert.ok(!preview.orders[0].issueCodes.includes('lazada_multi_item'));
  const result = await parseMarketplaceWorkbook(file);
  assert.equal(result.orders[0].externalId, '900');
  assert.equal(result.orders[0].lines[0].lineSubtotal, 12000);
});

test('Lazada never starts an import for a held order, including duplicated source rows', async () => {
  const { importMarketplaceWorkbook, importSingleMarketplaceOrderFromWorkbook } = require('../lib/marketplace-upload');
  for (const second of [rows.lazada[1], rows.lazada[0], { ...rows.lazada[1], sellerSku: 'XYZ' }]) {
    const file = workbook([{ ...rows.lazada[0], orderNumber: '800' }, rows.lazada[0], second]);
    const input = { file, workspaceId, uploadedBy: null };
    await assert.rejects(importMarketplaceWorkbook(input), /Lazada.*900.*ditinjau/);
    await assert.rejects(importSingleMarketplaceOrderFromWorkbook({ ...input, externalId: '900' }), /Lazada.*900.*ditinjau/);
  }
});

test('Lazada verifies historical lines before building a ScaleV export, even if metadata was lost', async t => {
  const { buildScalevOpsProjectionForBatch } = require('../lib/marketplace-intake-scalev-export');
  tables.marketplace_intake_batches = [{ id: 4, source_key: 'lazada_demo' }];
  tables.marketplace_intake_source_store_scopes = [];
  tables.marketplace_intake_orders = [{ id: 1, external_order_id: '12', line_count: 1, raw_meta: {} }];
  tables.marketplace_intake_order_lines = [{ intake_order_id: 1, quantity: 2, raw_row: rows.lazada[0] }];
  t.mock.method(require('../lib/service-supabase'), 'createServiceSupabase', () => ({
    from(table: string) {
      const query = from(table);
      return Object.assign(query, { single: () => query.maybeSingle() });
    },
  }));
  await assert.rejects(buildScalevOpsProjectionForBatch({ workspaceId, batchId: 4 }), /Lazada.*900.*ditinjau/);
  // A paginated response must not make one line of a two-line order look safe.
  tables.marketplace_intake_orders[0].line_count = 2;
  tables.marketplace_intake_order_lines[0].quantity = 1;
  await assert.rejects(buildScalevOpsProjectionForBatch({ workspaceId, batchId: 4 }), /Lazada.*900.*ditinjau/);
});

test('Intake resolves seller aliases against the store scope without changing the source fingerprint', async () => {
  const file = workbook(rows.shopee);
  const before = await previewMarketplaceIntake({ workspaceId, file });
  tables.marketplace_intake_sku_aliases = [{ raw_seller_sku: 'abc', normalized_sku: 'BUNDLE' }];
  tables.scalev_catalog_identifiers = [{ identifier: 'BUNDLE', entity_key: 'bundle:8',
    entity_label: 'Example Shop Sample', scalev_bundle_id: 8, source: 'bundle.custom_id' }];
  const after = await previewMarketplaceIntake({ workspaceId, file });
  assert.equal(after.fingerprint, before.fingerprint);
  assert.equal(after.summary.readyOrders, 1);
  assert.equal(after.orders[0].finalStoreName, 'Example Shop');
  assert.equal(after.orders[0].lines[0].normalizedSku, 'BUNDLE');
  sources.find(s => s.platform === 'shopee')!.allowedStores = ['Other Store'];
  const blocked = await previewMarketplaceIntake({ workspaceId, file });
  assert.equal(blocked.summary.unresolvedStoreLines, 1);
  assert.equal(blocked.summary.readyOrders, 0);
  tables.marketplace_intake_sku_aliases.push({ raw_seller_sku: 'ABC', normalized_sku: 'CONFLICT' });
  await assert.rejects(previewMarketplaceIntake({ workspaceId, file }), /Konflik SKU alias/);
});

test('Empty, unknown, incompatible and disabled sources fail before import', async () => {
  for (const [file, message] of [[workbook([]), /kosong/], [workbook([{ unknown: 1 }]), /tidak dikenali/]] as const) {
    await assert.rejects(previewMarketplaceIntake({ workspaceId, file }), message);
    await assert.rejects(parseMarketplaceWorkbook(file), message);
  }
  const sourceKey = config('shopee').sourceKey;
  await assert.rejects(previewMarketplaceIntake({ workspaceId, file: workbook(rows.blibli), sourceKey }), /No. Pesanan/);
  sources.find(s => s.sourceKey === sourceKey)!.uploadEnabled = false;
  await assert.rejects(previewMarketplaceIntake({ workspaceId, file: workbook(rows.shopee), sourceKey }), /belum diaktifkan/);
});

test('Intake reads the file once for automatic selection, including ambiguous businesses', async (t) => {
  sources.push(buildMarketplaceIntakeSourceConfig({ platform: 'shopee', businessCode: 'OTHER' }));
  const file = workbook(rows.shopee);
  const read = t.mock.method(file, 'arrayBuffer');
  await assert.rejects(previewMarketplaceIntake({ workspaceId, file }), /ambigu/);
  assert.equal(read.mock.callCount(), 1);
  const selected = await previewMarketplaceIntake({ workspaceId, file, filenameOverride: 'demo.xlsx' });
  assert.equal(read.mock.callCount(), 2);
  assert.equal(selected.source.sourceKey, 'shopee_demo');
  assert.equal(selected.filename, 'demo.xlsx');
  assert.equal(selected.orders[0].lines[0].quantity, 2);
});

test('Intake reads a CSV and keeps conflicting header priority distinct from Upload', async () => {
  const csv = new File(['No. Pesanan,Nama Produk,Jumlah\nCSV01,Sample,3'], 'orders.csv');
  const preview = await previewMarketplaceIntake({ workspaceId, file: csv });
  assert.equal(preview.orders[0].lines[0].quantity, 3);
  const both = workbook([{ ...rows.shopee[0], ...rows.tiktok[1] }]);
  assert.equal((await previewMarketplaceIntake({ workspaceId, file: both })).platform, 'shopee');
  assert.equal((await parseMarketplaceWorkbook(both)).platform, 'tiktok');
});

test('Preview and Upload check their original access rules before touching the file', async () => {
  const checks: unknown[] = [];
  stub('../lib/dashboard-access', {
    requireDashboardRoles: async (roles: string[]) => { checks.push(roles); throw new Error('Akses ditolak'); },
    requireDashboardPermissionAccess: async (permission: string) => { checks.push(permission); throw new Error('Akses ditolak'); },
  });
  stub('../lib/request-hardening', {
    rejectUntrustedOrigin: () => null, rejectMissingDashboardSession: () => null, limitByIp: () => null,
  });
  stub('../lib/supabase-server', { createServerSupabase: () => assert.fail('Unexpected client') });
  const preview = require('../app/api/marketplace-intake/preview/route');
  const upload = require('../app/api/marketplace-upload/route');
  const request = { formData: () => assert.fail('Unexpected file read') };
  assert.equal((await preview.POST(request)).status, 403);
  assert.equal((await upload.POST(request)).status, 403);
  assert.deepEqual(checks, [['owner'], 'admin:daily']);
});
