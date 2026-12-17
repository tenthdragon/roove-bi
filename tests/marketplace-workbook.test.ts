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
    if (table === 'marketplace_intake_batches' && tables[table][0]?.batch_fingerprint) {
      assert.equal(filters.get('source_key'), config('shopee').sourceKey);
      assert.equal(filters.get('business_code'), 'DEMO');
      assert.ok((filters.get('batch_fingerprint') as string[]).includes(fingerprints.shopee));
    }
    return structuredClone(tables[table]);
  }
  return {
    select() { return this; },
    eq(key: string, value: unknown) { filters.set(key, value); return this; },
    in(key: string, value: string[]) { filters.set(key, value); return this; },
    limit() { return this; },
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
    // Lazada Upload uses paidPrice while Intake uses unitPrice.
    assert.equal(order.lines[0].lineSubtotal, { lazada: 24000, shopee: 25000, tiktok: 25000 }[platform]);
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

type TestRow = Record<string, unknown>;
type SaveOptions = {
  truncate?: boolean;
  duplicateId?: boolean;
  wrongRef?: boolean;
  shortLines?: boolean;
  cleanupFails?: boolean;
};

async function saveFixture(t: import('node:test').TestContext, extra: TestRow = {}) {
  tables.scalev_catalog_identifiers = [{ identifier: 'ABC', entity_key: 'bundle:8',
    entity_label: 'Example Shop Sample', scalev_bundle_id: 8, source: 'bundle.custom_id' }];
  const preview = await previewMarketplaceIntake({ workspaceId,
    file: workbook([{ ...rows.shopee[0], ...extra }, { ...rows.shopee[0], 'No. Pesanan': 'S02' }]) });
  assert.equal(preview.summary.readyOrders, 2);
  const writes: string[] = [];
  const saved: Record<string, TestRow[]> = {};
  const deleted: TestRow[] = [];
  const options: SaveOptions = {};
  tables.marketplace_intake_batches = [];
  function saveFrom(table: string) {
    return {
      insert(payload: TestRow | TestRow[], settings?: { count: string }) {
        writes.push(table);
        saved[table] = Array.isArray(payload) ? payload : [payload];
        for (const row of Array.isArray(payload) ? payload : [payload]) {
          assert.equal(row.workspace_id, workspaceId);
        }
        if (table === 'marketplace_intake_batches') {
          return { select: () => ({ single: () => ({ data: { id: 41 }, error: null }) }) };
        }
        assert.equal(settings?.count, 'exact');
        if (table === 'marketplace_intake_orders') {
          assert.ok(Array.isArray(payload));
          assert.deepEqual(payload.map(o => o.batch_id), [41, 41]);
          const data = [
            { id: 52, external_order_id: options.wrongRef ? 'OTHER' : 'S02' },
            { id: options.duplicateId ? 52 : 51, external_order_id: 'S01' },
          ];
          return { select: () => ({ data: options.truncate ? data.slice(0, 1) : data, count: 2, error: null }) };
        }
        assert.equal(table, 'marketplace_intake_order_lines');
        assert.ok(Array.isArray(payload));
        assert.deepEqual(payload.map(row => row.intake_order_id), [51, 52]);
        return { count: options.shortLines ? 1 : 2, error: null };
      },
      delete() {
        const filters: TestRow = { table };
        deleted.push(filters);
        return {
          eq(k: string, v: unknown) { filters[k] = v; return this; },
          select() { return this; },
          single() {
            return options.cleanupFails ? { data: null, error: { message: 'cleanup' } }
              : { data: { id: 41 }, error: null };
          },
        };
      },
      select: () => from(table),
    };
  }
  const service = require('../lib/service-supabase');
  t.mock.method(service, 'createServiceSupabase', () => ({ from: saveFrom }));
  const { saveMarketplaceIntakePreview } = require('../lib/marketplace-intake') as typeof import('../lib/marketplace-intake');
  const run = () => saveMarketplaceIntakePreview({ workspaceId, preview, uploadedByEmail: null });
  return { run, options, writes, deleted, saved, preview };
}

for (const fault of ['truncate', 'duplicateId', 'wrongRef', 'shortLines'] as const) {
  test('Intake refuses incomplete save results and removes only the new workspace batch: ' + fault, async t => {
    const h = await saveFixture(t);
    h.options[fault] = true;
    await assert.rejects(h.run(), /tidak lengkap/);
    assert.equal(h.writes.includes('marketplace_intake_order_lines'), fault === 'shortLines');
    assert.deepEqual(h.deleted, [{ table: 'marketplace_intake_batches', workspace_id: workspaceId, id: 41 }]);
  });
}

test('Intake maps reordered insert results to the corresponding lines', async t => {
  const h = await saveFixture(t);
  const result = await h.run();
  assert.equal(result.summary.totalLines, 2);
  assert.deepEqual(h.writes, ['marketplace_intake_batches', 'marketplace_intake_orders', 'marketplace_intake_order_lines']);
  assert.deepEqual(h.deleted, []);
});

test('Intake reports uncertain cleanup and warns against a blind retry', async t => {
  const h = await saveFixture(t);
  h.options.shortLines = true;
  h.options.cleanupFails = true;
  await assert.rejects(h.run(), /batch #41.*Jangan/i);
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

test('Shopee applies the same rupiah formats to prices, discounts, shipping and totals', async () => {
  for (const value of ['12.500', 'Rp 12.500,00', 'IDR 12,500.00', 12500, '12500.00']) {
    const file = workbook([{ ...rows.shopee[0], 'Harga Setelah Diskon': value,
      'Diskon Dari Penjual': '1.500', 'Diskon Dari Shopee': '2.500',
      'Ongkos Kirim Dibayar oleh Pembeli': '3.000', 'Total Pembayaran': '28.000' }]);
    const [preview] = (await previewMarketplaceIntake({ workspaceId, file })).orders;
    const [upload] = (await parseMarketplaceWorkbook(file)).orders;
    for (const order of [preview, upload]) {
      assert.equal(order.lines[0].unitPrice, 12500);
      assert.equal(order.lines[0].lineSubtotal, 25000);
      assert.equal(order.lines[0].lineDiscount, 4000);
      assert.equal(order.orderAmount, 28000);
    }
    assert.equal(upload.shippingCost, 3000);
  }
});

test('Shopee keeps zero prices and falls back to the original price only for blank cells', async () => {
  for (const value of [0, '0', '', 12.5]) {
    const file = workbook([{ ...rows.shopee[0], 'Harga Awal': '12.500', 'Harga Setelah Diskon': value }]);
    const expected = value === '' ? 25000 : Number(value) * 2;
    for (const result of [await previewMarketplaceIntake({ workspaceId, file }), await parseMarketplaceWorkbook(file)]) {
      assert.equal(result.orders[0].lines[0].lineSubtotal, expected);
    }
  }
});

test('Shopee rejects ambiguous numeric cells and invalid amounts before import', async () => {
  for (const value of [12.345, '12.50.0', 'bad', '9007199254740991']) {
    const file = workbook([{ ...rows.shopee[0], 'Harga Setelah Diskon': value, 'Harga Awal': 500 }]);
    await assert.rejects(previewMarketplaceIntake({ workspaceId, file }), /Harga Setelah Diskon/);
    await assert.rejects(parseMarketplaceWorkbook(file), /Harga Setelah Diskon/);
  }
});

test('Shopee CSV preserves a dotted text price through sheet decoding', async () => {
  const file = new File(['No. Pesanan,Nama Produk,Jumlah,Harga Setelah Diskon\nCSV01,Sample,2,12.500'], 'orders.csv');
  const preview = await previewMarketplaceIntake({ workspaceId, file });
  assert.equal(preview.orders[0].lines[0].lineSubtotal, 25000);
});

test('Shopee CSV preserves localized amounts without scaling quantities, including sep and UTF-16', async () => {
  for (const encoding of ['utf8', 'utf16le'] as const) {
    for (const prefix of ['', 'sep=;\r\n', 'sep=;\n']) {
      const body = prefix + 'No. Pesanan;Jumlah;Harga Setelah Diskon\r\nS01;2.00;12.500';
      const file = new File([Uint8Array.from(Buffer.from('\ufeff' + body, encoding))], 'orders.csv');
      const preview = await previewMarketplaceIntake({ workspaceId, file });
      assert.equal(preview.orders[0].lines[0].quantity, 2);
      assert.equal(preview.orders[0].lines[0].lineSubtotal, 25000);
      assert.ok(preview.legacyShopeeFingerprint);
    }
  }
  for (const value of ['2.5', '2 units', '0', '-1', '2.000', '2,000']) {
    const file = workbook([{ ...rows.shopee[0], Jumlah: value }]);
    await assert.rejects(previewMarketplaceIntake({ workspaceId, file }), /Jumlah Shopee/);
    await assert.rejects(parseMarketplaceWorkbook(file), /Jumlah Shopee/);
  }
});

test('Shopee recognizes explicit zero payment and Rp. prefixes in both paths', async () => {
  const file = workbook([{ ...rows.shopee[0], 'Harga Setelah Diskon': 'Rp. 12,500',
    'Total Pembayaran': 0, 'Dibayar Pembeli': 5000, 'Ongkos Kirim Dibayar oleh Pembeli': 'Rp. 12,500' }]);
  const [preview] = (await previewMarketplaceIntake({ workspaceId, file })).orders;
  const [upload] = (await parseMarketplaceWorkbook(file)).orders;
  assert.equal(preview.rawMeta.shippingCostBuyer, 12500);
  assert.equal(upload.shippingCost, 12500);
  for (const order of [preview, upload]) {
    assert.equal(order.orderAmount, 0);
    assert.equal(order.lines[0].lineSubtotal, 25000);
  }
});

test('Shopee checks pre-fix fingerprints before inserting a corrected preview', async () => {
  tables.scalev_catalog_identifiers = [{ identifier: 'ABC', entity_key: 'bundle:8',
    entity_label: 'Example Shop Sample', scalev_bundle_id: 8, source: 'bundle.custom_id' }];
  const file = workbook([{ ...rows.shopee[0], 'Harga Awal': 12500, 'Harga Setelah Diskon': 0 }]);
  const preview = await previewMarketplaceIntake({ workspaceId, file });
  assert.notEqual(preview.fingerprint, fingerprints.shopee);
  assert.equal(preview.legacyShopeeFingerprint, fingerprints.shopee);
  tables.marketplace_intake_batches = [{ id: 33, batch_fingerprint: fingerprints.shopee }];
  const { saveMarketplaceIntakePreview } = require('../lib/marketplace-intake') as typeof import('../lib/marketplace-intake');
  await assert.rejects(saveMarketplaceIntakePreview({ workspaceId, preview, uploadedByEmail: null }), /batch #33/);
});

test('Shopee confirmation persists the same values as preview and refuses stale tabs', async t => {
  const h = await saveFixture(t, { 'Harga Awal': 'Rp. 15,000', 'Harga Setelah Diskon': 'Rp. 12,500.00',
    'Total Pembayaran': 0, 'Dibayar Pembeli': 5000, 'Ongkos Kirim Dibayar oleh Pembeli': 'Rp. 12,500' });
  delete h.preview.shopeeAmountVersion;
  await assert.rejects(h.run(), /Buat ulang preview/);
  assert.deepEqual(h.writes, []);
  h.preview.shopeeAmountVersion = 2;
  await h.run();
  const [order] = h.saved.marketplace_intake_orders;
  const [line] = h.saved.marketplace_intake_order_lines;
  assert.equal(order.order_amount, 0);
  assert.equal(order.mp_shipping_cost_buyer, 12500);
  assert.equal(line.mp_price_initial, 15000);
  assert.equal(line.mp_price_after_discount, 12500);
  assert.equal(line.line_subtotal, 25000);
});

test('Shopee ScaleV payload honors free shipping and falls back to a quote for missing shipping', async () => {
  const { resolveOrderShippingCost } = require('../lib/marketplace-upload/scalev') as typeof import('../lib/marketplace-upload/scalev');
  for (const [charge, estimate, expected] of [[0, 12500, 0], ['', '', 17000], ['', 12500, 12500]] as const) {
    const file = workbook([{ ...rows.shopee[0], 'Ongkos Kirim Dibayar oleh Pembeli': charge, 'Perkiraan Ongkos Kirim': estimate }]);
    const [order] = (await parseMarketplaceWorkbook(file)).orders;
    assert.equal(resolveOrderShippingCost(order, 17000), expected);
  }
});

test('Shopee refuses negative shipping and never submits a negative legacy charge', async () => {
  const { resolveOrderShippingCost } = require('../lib/marketplace-upload/scalev') as typeof import('../lib/marketplace-upload/scalev');
  for (const field of ['Ongkos Kirim Dibayar oleh Pembeli', 'Perkiraan Ongkos Kirim']) {
    const file = workbook([{ ...rows.shopee[0], [field]: -500 }]);
    await assert.rejects(previewMarketplaceIntake({ workspaceId, file }), /tidak boleh negatif/);
    await assert.rejects(parseMarketplaceWorkbook(file), /tidak boleh negatif/);
  }
  const file = workbook([{ ...rows.shopee[0], 'Ongkos Kirim Dibayar oleh Pembeli': 0 }]);
  const [order] = (await parseMarketplaceWorkbook(file)).orders;
  assert.equal(resolveOrderShippingCost({ ...order, shippingCost: -500 }, 17000), 17000);
});

test('Lazada refuses missing order numbers and competing legacy IDs before confirmation', async () => {
  const row = rows.lazada[0];
  const file = workbook([{ ...row, orderNumber: '' }]);
  await assert.rejects(previewMarketplaceIntake({ workspaceId, file }), /Nomor pesanan Lazada/);
  await assert.rejects(parseMarketplaceWorkbook(file), /Nomor pesanan Lazada/);
  await assert.rejects(previewMarketplaceIntake({ workspaceId,
    file: workbook([row, { ...row, orderNumber: '901' }]) }), /tidak unik/);
  const preview = await previewMarketplaceIntake({ workspaceId, file: workbook([row]) });
  preview.orders[0].externalOrderId = '900';
  const { saveMarketplaceIntakePreview } = require('../lib/marketplace-intake') as typeof import('../lib/marketplace-intake');
  await assert.rejects(saveMarketplaceIntakePreview({ workspaceId, preview, uploadedByEmail: null }), /tidak cocok/);
});
