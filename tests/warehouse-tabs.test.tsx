import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import * as utils from '../lib/utils';
import * as tones from '../lib/theme-tones';

const require = createRequire(import.meta.url);
const { create, act } = require('react-test-renderer');
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const repository = fileURLToPath(new URL('../', import.meta.url));
const goLive = { baselineDate: '2020-04-21', baselineLabel: '21 Apr 2020', notBeforeLabel: '21 Apr 2020 14:00 WIB', goLiveAt: '2020-04-21T07:00:00.000Z' };
const ledgerRows = [
  { id: 1, movement_type: 'IN', quantity: '3', running_balance: '13', reference_type: 'manual', reference_id: 'RECEIPT-ONE', notes: 'Supplier delivery', created_at: '2020-04-22T01:00:00Z', warehouse_products: { name: 'Alpha' }, warehouse_batches: { batch_code: 'LOT-1' }, profiles: { full_name: 'Alice', email: 'alice@example.test' } },
  { id: 2, movement_type: 'OUT', quantity: -2, running_balance: 11, reference_type: 'scalev_order', reference_id: 'ORDER-TWO', notes: 'Reversal: status changed', scalev_order_effective_date: '2020-04-22T01:00:00Z', created_at: '2020-04-22T02:00:00Z', warehouse_products: { name: 'Beta' }, warehouse_batches: null, profiles: { full_name: null, email: 'operator@example.test' } },
  { id: 3, movement_type: 'ADJUST', quantity: 0, running_balance: 11, reference_type: null, reference_id: null, notes: null, created_at: '2020-04-22T03:00:00Z', warehouse_products: null, warehouse_batches: null, profiles: null, created_by: null },
];
const batches = [
  { batch_id: 1, product_name: 'Alpha', category: 'fg', batch_code: 'LOT-A', current_qty: 10, price_list: 200, expired_date: '2027-01-01', days_remaining: 100, expiry_status: 'safe' },
  { batch_id: 2, product_name: 'Beta', category: 'sachet', batch_code: 'LOT-B', current_qty: 2, price_list: 100, expired_date: '2020-01-01', days_remaining: -5, expiry_status: 'expired' },
  { batch_id: 3, product_name: 'Gamma', category: 'other', batch_code: 'LOT-C', current_qty: 3, price_list: 500, expired_date: null, days_remaining: null, expiry_status: 'no_expiry' },
  { batch_id: 4, product_name: 'Delta', category: 'fg', batch_code: 'LOT-D', current_qty: 4, price_list: 100, expired_date: '2026-12-12', days_remaining: 3, expiry_status: 'critical' },
  { batch_id: 5, product_name: 'Epsilon', category: 'fg', batch_code: 'LOT-E', current_qty: 5, price_list: 100, expired_date: '2026-12-31', days_remaining: 20, expiry_status: 'warning' },
];

function text(node: any): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return (node.children ?? []).map(text).join('');
}

const auditProducts = [
  { id: 10, name: 'Produk A', category: 'fg', warehouse: 'BTN', entity: 'RLB', unit: 'pcs' },
  { id: 20, name: 'Produk B', category: 'sachet', warehouse: 'BTN', entity: 'JHN', unit: 'box' },
];

type AuditData = { stock: number; opening: number; rows: typeof ledgerRows };
type MountOptions = {
  disposeOptions?: (productId: number) => Promise<unknown>;
  state?: typeof goLive | { goLiveAt: null };
  empty?: boolean;
  ledgerError?: string;
  queue?: (query: import('../lib/warehouse-rts-queue-actions').RtsQuery) => Promise<unknown>;
  check?: () => Promise<unknown>;
  audit?: (productId: number) => Promise<AuditData>;
};

async function mount(t: { after: (fn: () => Promise<void>) => void }, options: MountOptions = {}) {
  const data = { ledger: structuredClone(options.empty ? [] : ledgerRows), batches: structuredClone(options.empty ? [] : batches) };
  const requests: Record<string, any>[] = [];
  const audit = options.audit ?? (async () => ({ stock: 19, opening: 10, rows: data.ledger }));
  const stubs: Record<string, any> = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@/lib/utils': utils,
    '@/lib/theme-tones': tones,
    '@/lib/actions': { getCurrentProfile: async () => ({ role: 'owner' }) },
    '@/lib/WorkspaceContext': { useWorkspace: () => ({ activeWorkspace: { id: 'workspace' } }) },
    '@/lib/PermissionsContext': { usePermissions: () => ({ can: () => true }) },
    '@/lib/warehouse-actions': {}, '@/lib/ppic-actions': {},
    '@/lib/warehouse-product-actions': {
      getProducts: async (filters: Record<string, unknown>) => {
        requests.push({ action: 'products', ...filters });
        return auditProducts;
      },
    },
    '@/lib/warehouse-stock-opname-actions': {},
    '@/lib/warehouse-stock-movement-actions': {},
    '@/lib/warehouse-rts-queue-actions': {
      getWarehouseRtsQueue: options.queue ?? (async () => ({
        pendingCount: 1, pendingQty: 2, completedCount: 0, next: null,
        rows: [{ id: 8, status: 'pending', order_id: 'RTS-8',
          expected_total_qty: 2, items: [{ id: 9, warehouse_product_id: 10, expected_qty: 2, warehouse_products: auditProducts[0] }] }],
      })),
    },
    '@/lib/warehouse-ledger-actions': {
      getWarehouseRTSReturnTargets: async () => [],
      completeWarehouseRTSVerification: async (id: number, payload: unknown) => {
        requests.push({ action: 'completeRTS', id, payload });
        return { success: true };
      },
      getUndeductedOrders: async () => ({ rows: [], totalCount: 0, limit: 100, offset: 0, hasMore: false }),
    },
    '@/lib/warehouse-stock-read-actions': {
      getBatches: async () => [{ id: 4, batch_code: 'LOT-A', current_qty: 1, is_active: true }],
      getWarehouseStockCheck: options.check ?? (async () => null),
      getWarehouseGoLiveState: async () => ({ ...goLive, ...options.state }),
      getDailyMovementSummary: async () => [],
      getStockByBatch: async () => { requests.push({ action: 'batch' }); return data.batches; },
      getStockBalance: async (productId: number) => {
        requests.push({ action: 'balance', productId });
        return [{ current_stock: (await audit(productId)).stock }];
      },
      getLedgerQuantitySum: async (filters: { productId: number }) => {
        requests.push({ action: 'opening', ...filters });
        return (await audit(filters.productId)).opening;
      },
      getLedgerHistory: async (filters: Record<string, unknown>) => {
        requests.push({ action: 'ledger', ...filters });
        if (options.ledgerError) throw new Error(options.ledgerError);
        return typeof filters.productId === 'number' ? (await audit(filters.productId)).rows : data.ledger;
      },
    },
    recharts: Object.fromEntries(['BarChart', 'Bar', 'XAxis', 'YAxis', 'Tooltip', 'ResponsiveContainer', 'Legend', 'CartesianGrid'].map(name => [name, ({ children }: any) => <div>{children}</div>])),
  };
  if (options.disposeOptions) {
    stubs['@/lib/warehouse-stock-movement-actions'] = {
      getDisposeBatchOptions: options.disposeOptions,
      recordDispose: async (productId: number, batchId: number | null, quantity: number, _reason: string, operationId: string) => {
        requests.push({ action:'dispose', productId, batchId, quantity, operationId });
        throw new Error('Stop after inspecting submission');
      },
    };
  }
  const cache = new Map<string, any>();
  function load(file: string): any {
    if (cache.has(file)) return cache.get(file);
    const source = readFileSync(file, 'utf8');
    const code = transpileModule(source, { compilerOptions: { jsx: JsxEmit.ReactJSX, module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 } }).outputText;
    const exports: any = {};
    new Function('require', 'exports', code)((name: string) => {
      if (name in stubs) return stubs[name];
      const base = name.startsWith('@/') ? resolve(repository, name.slice(2)) : resolve(dirname(file), name);
      assert.ok(base.startsWith(resolve(repository, 'components/warehouse') + '/') || base.startsWith(resolve(repository, 'lib/warehouse-')), `Unexpected dependency: ${name}`);
      const target = ['.tsx', '.ts'].map(extension => base + extension).find(existsSync);
      assert.ok(target, `Missing local module: ${name}`); return load(target);
    }, exports);
    cache.set(file, exports); return exports;
  }
  const Page = load(resolve(repository, 'app/dashboard/warehouse/page.tsx')).default;
  let renderer: any;
  await act(async () => { renderer = create(<Page />); });
  t.after(async () => { await act(async () => renderer.unmount()); });
  const button = (label: string) => {
    const found = renderer.root.findAllByType('button').find((node: any) => text(node) === label);
    assert.ok(found, `Missing button: ${label}`); return found;
  };
  return {
    renderer, requests, data, button,
    chooseProduct: async (name: string) => {
      const search = renderer.root.findAllByType('input').find((i: any) => i.props.onFocus && i.props.placeholder === 'Cari produk...');
      await act(async () => search.props.onChange({target:{value:name}}));
      const product = renderer.root.findAllByType('div').find((d: any) => d.props.onMouseDown && text(d).includes(name));
      assert.ok(product);
      await act(async () => product.props.onMouseDown());
    },
    content: () => text(renderer.root),
    rows: () => renderer.root.findByType('tbody').findAllByType('tr').map((row: any) => row.findAllByType('td').map(text)),
    click: async (label: string) => { await act(async () => button(label).props.onClick()); },
    select: async (value: string) => {
      await act(async () => renderer.root.findByType('select').props.onChange({ target: { value } }));
    },
    change: async (type: string, value: string, index = 0) => {
      const input = renderer.root.findAllByType('input').filter((node: any) => node.props.type === type)[index];
      assert.ok(input, `Missing input: ${type}`);
      await act(async () => input.props.onChange({ target: { value } }));
    },
    sort: async (label: string) => {
      const header = renderer.root.findAllByType('th').find((node: any) => text(node).trim().replace(/ [▲▼]$/, '') === label);
      assert.ok(header, `Missing column: ${label}`);
      await act(async () => header.props.onClick());
    },
  };
}

test('RTS shows workspace totals, pages in both directions and resets the cursor for filters', async t => {
  const cursor = { at: '2026-01-01T00:00:00Z', id: '26' };
  const calls: import('../lib/warehouse-rts-queue-actions').RtsQuery[] = [];
  const page = await mount(t, { queue: async q => {
    calls.push(q);
    return { pendingCount: 53, completedCount: 3375, pendingQty: 84, next: q.before ? null : cursor,
      rows: [{id: 8, status: 'pending', order_id: q.before ? 'OLDER' : 'NEWEST', items: []}] };
  } });
  await page.click('Verifikasi RTS');
  assert.match(page.content(), /Pending Verifikasi53Selesai Diverifikasi3375Qty Menunggu Cek84/);
  await page.click('Berikutnya');
  assert.match(page.content(), /Halaman 2.*OLDER/);
  assert.deepEqual(calls.at(-1)?.before, cursor);
  await page.click('Sebelumnya');
  assert.match(page.content(), /Halaman 1.*NEWEST/);
  await page.click('Berikutnya');
  await page.click('Selesai');
  assert.deepEqual(calls.at(-1), {status:'completed', search:'', before:null});
  await page.change('text', 'old');
  await page.change('text', 'older');
  assert.doesNotMatch(page.content(), /NEWEST/);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
  assert.deepEqual(calls.filter(c => c.search), [{status:'completed', search:'older', before:null}]);
});

test('RTS discards late pages and allows retry without suggesting a failed queue is empty', async t => {
  let resolveSlow!: (value: unknown) => void;
  let attempts = 0;
  const page = await mount(t, {queue: async q => {
    if (q.status === 'pending') return new Promise(resolve => { resolveSlow = resolve; });
    if (!attempts++) throw new Error('offline');
    return { pendingCount: 53, completedCount: 3375, pendingQty: 84, next: null, rows: [] };
  }});
  await page.click('Verifikasi RTS');
  await page.click('Batal');
  assert.match(page.content(), /Gagal memuat antrean RTS/);
  assert.doesNotMatch(page.content(), /Tidak ada antrean/);
  await page.click('Coba lagi');
  await act(async () => resolveSlow({pendingCount: 999, rows: []}));
  assert.match(page.content(), /Pending Verifikasi53/);
  assert.match(page.content(), /Tidak ada antrean/);
});

test('RTS submits the reviewed expected quantity separately from the actual return', async t => {
  const page = await mount(t);
  await page.click('Verifikasi RTS');
  const header = page.renderer.root.findAllByType('button').find((b: unknown) => text(b).includes('RTS-8'));
  assert.ok(header);
  await act(async () => header.props.onClick());
  await page.change('number', '1');
  await page.click('Selesaikan Verifikasi RTS');
  const [request] = page.requests.filter(r => r.action === 'completeRTS');
  assert.equal(request.id, 8);
  const [item] = request.payload.items;
  assert.deepEqual([item.itemId, item.expectedQty, item.restockQty, item.targetBatchId], [9, 2, 1, 4]);
});

test('Ledger retains movement rows, formatted reversal notes, actor fallback and signed quantities', async t => {
  const page = await mount(t);
  await page.click('Movement Log');
  const rows = page.rows();
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0].slice(1, 8), ['Alpha', 'Masuk', '+3', '13', 'LOT-1', 'manual #RECEIPT-ONE', 'Alice']);
  assert.equal(rows[1][3], '-2'); assert.equal(rows[1][7], 'operator@example.test');
  assert.match(rows[1][8], /Koreksi sistem untuk order ID ORDER-TWO tanggal/);
  assert.match(rows[1][8], /Status order berubah sehingga deduction lama dibatalkan/);
  assert.deepEqual(rows[2].slice(1), ['-', 'Adjust', '0', '11', '-', '-', 'System', '-']);
  assert.ok(page.content().includes('Movement Log Operasional'));
});

test('Ledger searches order, product, raw/formatted notes and actor, combining search with movement filters', async t => {
  const page = await mount(t); await page.click('Movement Log');
  for (const [query, product] of [['receipt-one', 'Alpha'], ['ALPHA', 'Alpha'], ['supplier', 'Alpha'], ['alice', 'Alpha'], ['operator@example', 'Beta'], ['reversal:', 'Beta'], ['deduction lama', 'Beta']]) {
    await page.change('text', query); assert.equal(page.rows().length, 1); assert.equal(page.rows()[0][1], product);
  }
  assert.ok(page.content().includes('Masuk (1)'), 'counts stay based on the full loaded data');
  await page.click('Masuk (1)'); assert.match(page.rows()[0][0], /Tidak ditemukan hasil/);
  await page.click('Masuk (1)'); assert.equal(page.rows()[0][1], 'Beta', 'active type toggles back to all');
  await page.change('text', '   '); assert.equal(page.rows().length, 3);
});

test('Ledger date requests retain Jakarta boundaries and Reset clears date, search and movement type', async t => {
  const page = await mount(t); await page.click('Movement Log');
  assert.deepEqual(page.requests.at(-1), { action: 'ledger', limit: 200, dateFrom: undefined, dateTo: undefined, shipmentGoLiveAt: goLive.goLiveAt });
  await page.change('date', '2020-04-22');
  assert.deepEqual(page.requests.at(-1), { action: 'ledger', limit: 2000, dateFrom: '2020-04-21T17:00:00.000Z', dateTo: '2020-04-22T16:59:59.999Z', shipmentGoLiveAt: goLive.goLiveAt });
  assert.ok(!page.content().includes('Movement Log Operasional'));
  await page.click('Keluar (1)'); await page.change('text', 'Beta');
  await page.click('Reset'); assert.equal(page.rows().length, 3);
  assert.equal(page.requests.at(-1)!.limit, 200);
  assert.ok(page.content().includes('Movement Log Operasional'));
});

test('Ledger preserves cutoff notice on go-live day and when activation is pending', async t => {
  const page = await mount(t); await page.click('Movement Log');
  await page.change('date', '2020-04-21'); assert.ok(page.content().includes('Movement Log Operasional'));
  await page.change('date', '2020-04-20'); assert.ok(page.content().includes('Movement Log Operasional'));
  const pending = await mount(t, { state: { goLiveAt: null } }); await pending.click('Movement Log');
  await pending.change('date', '2020-04-22'); assert.ok(pending.content().includes('Movement Log Operasional'));
});

test('Batch defaults to expiry order, sorts numerically/by value, keeps nulls last and leaves input unchanged', async t => {
  const page = await mount(t); const original = structuredClone(page.data.batches);
  await page.click('Batch & Expiry');
  const names = () => page.rows().map((row: string[]) => row[0]);
  assert.deepEqual(names(), ['Beta', 'Delta', 'Epsilon', 'Alpha', 'Gamma']);
  await page.sort('Sisa Hari'); assert.deepEqual(names(), ['Alpha', 'Epsilon', 'Delta', 'Beta', 'Gamma']);
  await page.sort('Nilai'); assert.deepEqual(names(), ['Beta', 'Delta', 'Epsilon', 'Gamma', 'Alpha']);
  await page.sort('Nilai'); assert.equal(names()[0], 'Alpha');
  await page.sort('Qty'); assert.deepEqual(names(), ['Beta', 'Gamma', 'Delta', 'Epsilon', 'Alpha']);
  await page.sort('Produk'); assert.deepEqual(names(), ['Alpha', 'Beta', 'Delta', 'Epsilon', 'Gamma']);
  assert.deepEqual(page.data.batches, original);
  assert.equal(page.rows()[0][4], utils.fmtRupiah(2000));
  assert.deepEqual(page.rows().find((row: string[]) => row[0] === 'Gamma')!.slice(5), ['-', '-', 'No Expiry']);
});

test('Batch searches product and batch case-insensitively while status counts remain global', async t => {
  const page = await mount(t); await page.click('Batch & Expiry');
  await page.change('text', 'LOT-B'); assert.equal(page.rows().length, 1); assert.equal(page.rows()[0][0], 'Beta');
  for (const label of ['Expired', 'Critical', 'Warning', 'Aman', 'No Expiry']) {
    assert.ok(page.content().includes(`${label}1`), `Missing global status count: ${label}`);
  }
  await page.change('text', 'gAmMa'); assert.equal(page.rows()[0][0], 'Gamma');
  await page.change('text', 'missing'); assert.match(page.rows()[0][0], /Belum ada batch tercatat/);
});

test('switching Ledger/Batch retains parent filters and resets Batch local sorting on remount', async t => {
  const page = await mount(t); await page.click('Movement Log');
  await page.change('text', 'Alpha'); await page.click('Masuk (1)'); await page.change('date', '2020-04-22');
  await page.click('Batch & Expiry'); await page.sort('Sisa Hari'); assert.equal(page.rows()[0][0], 'Alpha');
  await page.change('text', 'LOT');
  await page.click('Movement Log'); assert.equal(page.rows().length, 1); assert.equal(page.rows()[0][1], 'Alpha');
  assert.equal(page.requests.at(-1)!.dateFrom, '2020-04-21T17:00:00.000Z');
  await page.click('Batch & Expiry'); assert.equal(page.rows()[0][0], 'Beta');
  assert.equal(page.renderer.root.findAllByType('input').find((node: any) => node.props.type === 'text').props.value, 'LOT');
});

test('empty Ledger and Batch retain their existing messages', async t => {
  const page = await mount(t, { empty: true });
  await page.click('Movement Log'); assert.match(page.rows()[0][0], /Belum ada movement tercatat/);
  await page.change('text', 'missing'); assert.match(page.rows()[0][0], /Tidak ditemukan hasil untuk "missing"/);
  await page.click('Batch & Expiry'); assert.match(page.rows()[0][0], /Belum ada batch tercatat/);
});

const stockCheck = {
  workspace_id: 'workspace', checked_at: '2026-01-01T01:00:00Z', baseline_at: '2026-01-01T00:00:00Z',
  products_checked: 108,
  issues: [{ product_id: 10, product_name: 'Test SKU', warehouse: 'BTN', entity: 'A', unit: 'pcs',
    batch_qty: 12, ledger_qty: 10, gap: 2, has_gap: true, negative_count: 1, negative_qty: -4,
    status: 'changed', changed_at: '2026-01-01T01:00:00Z' }],
};

test('Warehouse distinguishes visible stock gaps from negative batches and warns about stale results', async t => {
  const page = await mount(t, { check: async () => stockCheck });
  assert.match(page.content(), /1 produk berselisih · 1 batch negatif/);
  assert.match(page.content(), /lebih dari 35 menit/);
  assert.doesNotMatch(page.content(), /Test SKU/);
  await page.click('Lihat rincian');
  assert.match(page.content(), /Test SKU · #10/);
  assert.match(page.content(), /\+2/);
  assert.match(page.content(), /1 \(-4\)/);
  assert.match(page.content(), /Berubah/);
  await page.click('Tutup rincian');
  assert.doesNotMatch(page.content(), /Test SKU/);
});

test('failed, missing and mismatched workspace checks never indicate healthy stock or prevent Ledger reads', async t => {
  let calls = 0;
  const page = await mount(t, { check: async () => {
    calls++;
    if (calls === 1) throw new Error('Unavailable');
    if (calls === 2) return { ...stockCheck, workspace_id: 'foreign' };
    if (calls === 3) return null;
    return { ...stockCheck, issues: [], checked_at: new Date().toISOString() };
  } });
  assert.match(page.content(), /tidak dapat dimuat/);
  await page.click('Muat ulang');
  assert.match(page.content(), /tidak dapat dimuat/);
  assert.doesNotMatch(page.content(), /produk berselisih|Tidak ada selisih/);
  await page.click('Muat ulang');
  assert.match(page.content(), /Belum ada hasil pemeriksaan/);
  await page.click('Movement Log');
  assert.match(page.content(), /LOT-1/);
  await page.click('Muat ulang');
  assert.match(page.content(), /Tidak ada selisih/);
  assert.doesNotMatch(page.content(), /lebih dari 35 menit/);
});

test('Audit Produk requests active products, Jakarta day boundaries and an exclusive opening balance', async t => {
  const page = await mount(t);
  await page.click('Audit Produk');
  assert.deepEqual(page.requests, [{ action: 'products', activeOnly: true }]);
  assert.match(page.content(), /Pilih satu produk untuk mulai audit/);
  await page.change('date', '2020-04-23', 1);
  await page.change('date', '2020-04-22');
  await page.select('10');
  const dateFrom = '2020-04-21T17:00:00.000Z';
  assert.deepEqual(page.requests.slice(1), [
    { action: 'balance', productId: 10 },
    { action: 'ledger', productId: 10, dateFrom, dateTo: '2020-04-23T16:59:59.999Z', limit: 10000, shipmentGoLiveAt: goLive.goLiveAt },
    { action: 'opening', productId: 10, beforeDateExclusive: dateFrom, shipmentGoLiveAt: goLive.goLiveAt },
  ]);
  assert.match(page.content(), /Saldo Awal Periode10Sejak/);
  assert.match(page.content(), /Saldo Akhir Periode11Net/);
  assert.match(page.content(), /Saldo Sekarang19/);
  await page.change('date', '2020-04-24');
  assert.match(page.content(), /Tanggal awal tidak boleh lebih besar/);
  assert.equal(page.requests.length, 4);
  assert.match(page.content(), /Saldo Awal Periode0Sejak/);
  await page.change('date', '');
  assert.equal(page.requests.length, 5);
  assert.equal(page.requests.at(-1)!.action, 'ledger');
  assert.equal(page.requests.at(-1)!.dateFrom, undefined);
  assert.match(page.content(), /Saldo Awal Periode0Awal data/);
});

test('Audit Produk computes balances oldest first with ID tie-break and filters only the displayed rows', async t => {
  const rows = [
    { ...ledgerRows[1], id: 12, quantity: -5, running_balance: 123 },
    { ...ledgerRows[2], id: 1, quantity: 4, running_balance: 3 },
    { ...ledgerRows[0], id: 9, created_at: ledgerRows[1].created_at, running_balance: 4 },
  ];
  const page = await mount(t, { audit: async () => ({ stock: 19, opening: 1, rows }) });
  await page.click('Audit Produk');
  await page.change('date', '2020-04-22', 1);
  await page.change('date', '2020-04-22');
  await page.select('10');
  const expected = [['Adjust', '+4', '3'], ['Keluar', '-5', '-1'], ['Masuk', '+3', '4']];
  const balances = () => page.rows().map((row: string[]) => row.slice(1, 4));
  assert.deepEqual(balances(), expected);
  assert.match(page.content(), /Terdeteksi 1 row/);
  assert.match(page.content(), /1 movement yang membuat running balance sempat minus/);
  const requestCount = page.requests.length;
  await page.change('text', 'jHn');
  assert.equal(page.renderer.root.findByType('select').props.value, '10');
  assert.deepEqual(page.renderer.root.findAllByType('option').map((n: any) => n.props.value), ['', 10, 20]);
  await page.click('Keluar (1)');
  for (const q of ['order-two', 'OPERATOR@', 'deduction lama']) {
    await page.change('text', q, 1);
    assert.deepEqual(balances(), [expected[1]]);
  }
  assert.match(page.content(), /Menampilkan 1 dari 3 row ledger/);
  assert.match(page.content(), /Total Masuk73 row ledger/);
  assert.match(page.content(), /Total Keluar5Sampai/);
  assert.match(page.content(), /Saldo Akhir Periode3Net \+2/);
  assert.match(page.content(), /Saldo Terendah-1/);
  await page.change('text', 'lot-1', 1);
  assert.match(page.content(), /Tidak ditemukan row ledger/);
  await page.click('Reset Filter Lokal');
  assert.deepEqual(balances(), expected);
  assert.equal(page.requests.length, requestCount);
  assert.deepEqual(rows.map(r => r.id), [12, 1, 9]);
});

test('Audit Produk suppresses mismatches before and on go-live and while activation is pending', async t => {
  for (const state of [goLive, { goLiveAt: null }]) {
    const page = await mount(t, { state, audit: async () => ({ stock: -2, opening: 0, rows: ledgerRows }) });
    await page.click('Audit Produk');
    await page.select('10');
    assert.equal(page.requests.at(-1)!.shipmentGoLiveAt, state.goLiveAt);
    assert.match(page.content(), /Saldo saat ini untuk Produk A sedang minus 2 unit/);
    for (const day of ['2020-04-21', '2020-04-20']) {
      await page.change('date', day);
      assert.match(page.content(), /Mode Operasional Pra-SO/);
      assert.doesNotMatch(page.content(), /Terdeteksi/);
      assert.equal(page.rows()[0][3], '1');
    }
    await page.change('date', '2020-04-22', 1);
    await page.change('date', '2020-04-22');
    assert.equal(page.content().includes('Terdeteksi 3 row'), state.goLiveAt !== null);
  }
});

test('Audit Produk ignores late balances and history after switching products', async t => {
  let finish!: (data: AuditData) => void;
  const pending = new Promise<AuditData>(resolve => { finish = resolve; });
  const page = await mount(t, {
    audit: async id => id === 10 ? pending : { stock: 25, opening: 7, rows: [] },
  });
  await page.click('Audit Produk');
  await page.select('10');
  assert.match(page.content(), /Memuat history ledger/);
  await page.select('20');
  assert.match(page.content(), /Saldo Sekarang25/);
  await act(async () => finish({ stock: -9, opening: 50, rows: ledgerRows }));
  assert.match(page.content(), /Saldo Sekarang25/);
  assert.match(page.content(), /Saldo Awal Periode7Sejak/);
  assert.match(page.content(), /Saldo Akhir Periode7Net/);
  assert.match(page.content(), /Tidak ada movement/);
  assert.doesNotMatch(page.content(), /ORDER-TWO|sedang minus|Memuat history ledger/);
});

test('Audit Produk clears previous history and opening balance when a new ledger request fails', async t => {
  const page = await mount(t, { audit: async id => {
    if (id === 20) throw new Error('Pembacaan gagal');
    return { opening: 10, stock: 15, rows: ledgerRows };
  } });
  await page.click('Audit Produk');
  await page.select('10');
  assert.match(page.content(), /ORDER-TWO/);
  await page.select('20');
  assert.match(page.content(), /Pembacaan gagal/);
  assert.match(page.content(), /Saldo Awal Periode0Sejak/);
  assert.doesNotMatch(page.content(), /ORDER-TWO|Memuat history ledger/);
});

test('Dispose requires an explicit stocked batch and only submits null for confirmed Ledger-only products', async t => {
  const page = await mount(t, { disposeOptions: async id => id === 10
    ? {requiresBatch:true, options:[{id:7, batch_code:'LOT7', current_qty:5}]}
    : {requiresBatch:false, options:[]} });
  await page.click('Saldo Stock');
  await page.click('Dispose');
  await page.chooseProduct('Produk A');
  await page.change('number', '2');
  assert.match(page.content(), /Batch wajib dipilih/);
  assert.ok(page.button('Simpan Dispose').props.disabled);
  await page.click('Simpan Dispose');
  assert.equal(page.requests.filter(r => r.action === 'dispose').length, 0);
  await act(async () => page.renderer.root.findByProps({id:'dispose-batch'}).props.onChange({target:{value:'7'}}));
  await page.click('Simpan Dispose');
  await page.click('Simpan Dispose');
  const sent = page.requests.filter(r => r.action === 'dispose');
  assert.match(sent[0].operationId, /^[0-9a-f-]{36}$/);
  assert.equal(sent[0].operationId, sent[1].operationId);
  await page.chooseProduct('Produk B');
  assert.match(page.content(), /mengurangi saldo Ledger/);
  await page.click('Simpan Dispose');
  assert.deepEqual(page.requests.filter(r => r.action === 'dispose').map(r => [r.productId,r.batchId,r.quantity]),
    [[10,7,2],[10,7,2],[20,null,2]]);
});

test('Dispose blocks failed or exhausted batch lists and ignores stale responses', async t => {
  let late!: (value: unknown) => void;
  let attempts = 0;
  const page = await mount(t, { disposeOptions: async id => {
    if (id === 10) return new Promise(resolve => { late = resolve; });
    if (!attempts++) throw new Error('offline');
    return {requiresBatch:true, options:[]};
  }});
  await page.click('Saldo Stock');
  await page.click('Dispose');
  await page.chooseProduct('Produk A');
  assert.ok(page.button('Simpan Dispose').props.disabled);
  await page.chooseProduct('Produk B');
  assert.match(page.content(), /Gagal memuat batch/);
  assert.ok(page.button('Simpan Dispose').props.disabled);
  await page.click('Coba lagi');
  await act(async () => late({requiresBatch:false, options:[]}));
  assert.match(page.content(), /Tidak ada batch aktif/);
  assert.ok(page.button('Simpan Dispose').props.disabled);
});
