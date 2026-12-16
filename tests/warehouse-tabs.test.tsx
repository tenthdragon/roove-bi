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
import { formatJakartaDateValue } from '../lib/warehouse-display';
import { rtsBatchWarnings, automaticRtsBatchId } from '../lib/warehouse-rts-batches';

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

type AuditRow = Omit<(typeof ledgerRows)[number], 'quantity' | 'running_balance'> & {
  quantity: string | number;
  running_balance: string | number;
};
type AuditData = { stock: number; opening: number; rows: AuditRow[] };
type MountOptions = {
  confirmRepair?: (message: string) => boolean;
  repair?: (url: string, init: RequestInit) => Promise<Response>;
  daily?: (date: string) => Promise<unknown>;
  alerts?: (date: string, options: { limit: number; offset: number }) => Promise<unknown>;
  log?: (date: string) => Promise<unknown>;
  sync?: (id: string) => Promise<unknown>;
  can?: (permission: string) => boolean;
  history?: Record<string, unknown>;
  reclass?: Record<string, unknown>;
  opname?: Record<string, unknown>;
  balances?: typeof stockRows;
  products?: typeof auditProducts;
  movement?: Record<string, unknown>;
  ppic?: Record<string, unknown>;
  wipHistory?: (limit: number) => Promise<unknown>;
  productBatches?: (productId: number) => Promise<unknown>;
  disposeOptions?: (productId: number) => Promise<unknown>;
  state?: typeof goLive | { goLiveAt: null };
  empty?: boolean;
  ledgerError?: string;
  rtsTargets?: Array<{ id: number; name: string; category: string }>;
  rtsResync?: (order: string) => Promise<{ action: string }>;
  rtsComplete?: () => Promise<{ success: boolean; error?: string }>;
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
    '@/lib/PermissionsContext': { usePermissions: () => ({ can: options.can ?? (() => true) }) },
    '@/lib/warehouse-actions': options.history ?? {}, '@/lib/ppic-actions': options.ppic ?? {},
    '@/lib/warehouse-product-actions': {
      getProducts: async (filters: Record<string, unknown>) => {
        requests.push({ action: 'products', ...filters });
        return options.products ?? auditProducts;
      },
    },
    '@/lib/warehouse-stock-opname-actions': options.opname ?? {},
    '@/lib/warehouse-stock-movement-actions': {
      getTransferBatchOptions: async (id: number) => ({
        requiresBatch: true, options: options.productBatches ? await options.productBatches(id) : [{ id: 4, batch_code: 'LOT-A', current_qty: 1 }],
      }),
      ...options.movement,
    },
    '@/lib/warehouse-rts-queue-actions': {
      getWarehouseRtsQueue: options.queue ?? (async () => ({
        pendingCount: 1, pendingQty: 2, completedCount: 0, next: null,
        rows: [{ id: 8, status: 'pending', order_id: 'RTS-8',
          expected_total_qty: 2, items: [{ id: 9, warehouse_product_id: 10, expected_qty: 2, warehouse_products: auditProducts[0] }] }],
      })),
    },
    '@/lib/warehouse-reclass-actions': {
      getStockReclassRequests: async () => [],
      getWarehouseProductOperationalProfiles: async () => [],
      ...options.reclass,
    },
    '@/lib/warehouse-rts-verification-actions': {
      getWarehouseRTSReturnTargets: async () => options.rtsTargets ?? [],
      completeWarehouseRTSVerification: async (id: number, payload: unknown) => {
        requests.push({ action: 'completeRTS', id, payload });
        if (options.rtsComplete) return options.rtsComplete();
        return { success: true };
      },
    },
    '@/lib/warehouse-deduction-actions': {
      backfillSingleOrder: options.sync ?? options.rtsResync,
      getDeductionLog: options.log,
      getUndeductedOrders: options.alerts ?? (async () => ({ rows: [], totalCount: 0, limit: 100, offset: 0, hasMore: false })),
    },
    '@/lib/warehouse-stock-read-actions': {
      getWipEventHistory: options.wipHistory ?? (async () => []),
      getRtsBatches: async (ids: number[]) => {
        requests.push({ action: 'rtsBatches', ids });
        return Object.fromEntries(await Promise.all(ids.map(async id => [id, options.productBatches
          ? await options.productBatches(id) : [{ id: 4, batch_code: 'LOT-A', current_qty: 1, is_active: true }]])));
      },
      getBatches: options.productBatches ?? (async () => [{ id: 4, batch_code: 'LOT-A', current_qty: 1, is_active: true }]),
      getWarehouseStockCheck: options.check ?? (async () => null),
      getWarehouseGoLiveState: async () => ({ ...goLive, ...options.state }),
      getDailyMovementSummary: options.daily ?? (async () => []),
      getStockByBatch: async () => { requests.push({ action: 'batch' }); return data.batches; },
      getStockBalance: async (productId: number) => {
        requests.push({ action: 'balance', productId });
        if (productId === undefined && options.balances) return structuredClone(options.balances);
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
    const requireLocal = (name: string) => {
      if (name in stubs) return stubs[name];
      const base = name.startsWith('@/') ? resolve(repository, name.slice(2)) : resolve(dirname(file), name);
      assert.ok(base.startsWith(resolve(repository, 'components/warehouse') + '/') || base.startsWith(resolve(repository, 'lib/warehouse-')), `Unexpected dependency: ${name}`);
      const target = ['.tsx', '.ts'].map(extension => base + extension).find(existsSync);
      assert.ok(target, `Missing local module: ${name}`); return load(target);
    };
    if (file.endsWith('/DailyDeductionQueue.tsx')) {
      const fakeWindow = { confirm: options.confirmRepair ?? (() => false) };
      new Function('require', 'exports', 'window', 'fetch', code)(requireLocal, exports, fakeWindow, options.repair);
    } else {
      new Function('require', 'exports', code)(requireLocal, exports);
    }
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
    rows: (): string[][] => renderer.root.findByType('tbody').findAllByType('tr').map((row: any) => row.findAllByType('td').map(text)),
    click: async (label: string) => { await act(async () => button(label).props.onClick()); },
    select: async (value: string) => {
      await act(async () => renderer.root.findByType('select').props.onChange({ target: { value } }));
    },
    change: async (type: string, value: string, index = 0) => {
      const input = renderer.root.findAllByType('input').filter((node: any) => node.props.type === type)[index];
      assert.ok(input, `Missing input: ${type}`);
      await act(async () => input.props.onChange({ target: { value } }));
    },
    selectOption: async (label: string, value: string) => {
      const select = renderer.root.findAllByType('select').find((node: any) => text(node).includes(label));
      assert.ok(select, 'Missing select with option ' + label);
      await act(async () => select.props.onChange({ target: { value } }));
    },
    fill: async (placeholder: string, value: string) => {
      const input = renderer.root.findByProps({ placeholder });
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
  assert.deepEqual([...page.requests], [{ action: 'products', activeOnly: true }]);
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

const sessionInfo = (id: number) => ({
  id, workspace_id: 'workspace', entity: 'RLB', opname_date: '2026-12-15',
  opname_label: 'Sesi ' + id, status: 'reviewing',
});
const sessionRows = (id: number) => [{
  id, workspace_id: 'workspace', session_id: id, warehouse_product_id: 1,
  product_name: 'Produk sesi ' + id, category: 'fg', sebelum_so: 10, sesudah_so: 8, selisih: -2,
}];
const noHistory = { getWarehouseStockOpname: async () => [], getWarehouseSOSummary: async () => [] };

test('Opname hides previous items and all actions on load failure, then retries the whole session', async t => {
  let active = 7;
  let failing = false;
  const page = await mount(t, { history: noHistory, opname: {
    getActiveSOSession: async () => sessionInfo(active),
    getSOSessionItems: async (id: number) => {
      if (failing) throw new Error('offline');
      return sessionRows(id);
    },
  } });
  await page.click('Stock Opname');
  assert.match(page.content(), /Produk sesi 7/);
  await page.click('Daily Summary');
  active = 8;
  failing = true;
  await page.click('Stock Opname');
  assert.doesNotMatch(page.content(), /Produk sesi|Approve & Adjust|Simpan Draft|Mulai Stock Opname/);
  assert.match(page.content(), /Gagal memuat stock opname/i);
  failing = false;
  await page.click('Coba lagi');
  assert.match(page.content(), /Produk sesi 8/);
  assert.match(page.content(), /Approve & Adjust/);
});

test('Opname ignores late responses after leaving and reopening the tab', async t => {
  let finish!: (rows: ReturnType<typeof sessionRows>) => void;
  const slow = new Promise<ReturnType<typeof sessionRows>>(resolve => { finish = resolve; });
  let active = 7;
  const page = await mount(t, { history: noHistory, opname: {
    getActiveSOSession: async () => sessionInfo(active),
    getSOSessionItems: async (id: number) => id === 7 ? slow : sessionRows(id),
  } });
  await page.click('Stock Opname');
  assert.doesNotMatch(page.content(), /Approve & Adjust|Mulai Stock Opname/);
  await page.click('Daily Summary');
  active = 8;
  await page.click('Stock Opname');
  await act(async () => finish(sessionRows(7)));
  assert.match(page.content(), /Produk sesi 8/);
  assert.doesNotMatch(page.content(), /Produk sesi 7/);
});

for (const [name, rows] of [
  ['empty', []], ['wrong session', sessionRows(8)],
  ['wrong workspace', [{ ...sessionRows(7)[0], workspace_id: 'elsewhere' }]],
] as const) {
  test('Opname rejects ' + name + ' items without exposing actions', async t => {
    const page = await mount(t, { history: noHistory, opname: {
      getActiveSOSession: async () => sessionInfo(7), getSOSessionItems: async () => rows,
    } });
    await page.click('Stock Opname');
    assert.match(page.content(), /Coba lagi/);
    assert.doesNotMatch(page.content(), /Approve & Adjust|Produk sesi|Mulai Stock Opname/);
  });
}

type Phase = 'counting' | 'reviewing' | null;

async function opname(t: import('node:test').TestContext, initial: Phase, allowed = ['wh:opname_manage', 'wh:opname_approve']) {
  const calls: unknown[][] = [];
  const alerts: string[] = [];
  const confirmations: string[] = [];
  const state = { phase: initial, refreshes: 0, confirm: false, saveError: '', throwSave: false, reject: '' };
  const dialogs = {
    alert: (message: string) => { alerts.push(message); },
    confirm: (message: string) => { confirmations.push(message); return state.confirm; },
  };
  for (const [key, value] of Object.entries(dialogs)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const items = [
    { id: 1, product_name: 'Alpha', category: 'fg', sebelum_so: 8, sesudah_so: null, selisih: 0 },
    { id: 2, product_name: 'Beta', category: 'fg', sebelum_so: 3, sesudah_so: 0, selisih: -3 },
    { id: 3, product_name: 'Gamma', category: 'fg', sebelum_so: 5, sesudah_so: 9, selisih: 4, is_skipped: true },
  ];
  const history = { workspace_id: 'workspace', opname_date: '2026-01-02', opname_label: 'SO Januari', warehouse: 'BTN' };
  const transition = (name: string, phase: Phase) => async (...args: unknown[]) => {
    calls.push([name, ...args]);
    if (state.reject === name) return { success: false, error: 'ditolak' };
    state.phase = phase;
    return { success: true, data: { adjustedCount: 1 } };
  };
  const page = await mount(t, {
    can: key => !key.startsWith('wh:opname_') || allowed.includes(key),
    history: {
      getWarehouseStockOpname: async () => [{ ...history, ...items[1] }, { ...history, ...items[2] }],
      getWarehouseSOSummary: async () => [{ ...history, item_count: 2, items_with_selisih: 1, total_abs_selisih: 3 }],
    },
    opname: {
      getActiveSOSession: async () => {
        state.refreshes++;
        return state.phase && { id: 7, ...history, entity: 'RLB', status: state.phase };
      },
      getSOSessionItems: async (id: number) => {
        assert.equal(id, 7);
        return items.map(item => ({ ...item, session_id: id, workspace_id: 'workspace', warehouse_product_id: item.id }));
      },
      saveStockOpnameCounts: async (...args: unknown[]) => {
        calls.push(['save', ...args]);
        if (state.throwSave) throw new Error('offline');
        return state.saveError ? { success: false, error: state.saveError } : { success: true };
      },
      createStockOpnameSession: transition('create', 'counting'),
      submitSOForReview: transition('submit', 'reviewing'),
      revertSOToCounting: transition('revert', 'counting'),
      approveStockOpname: transition('approve', null),
      cancelSOSession: transition('cancel', null),
    },
  });
  await page.click('Stock Opname');
  assert.equal(state.refreshes, 1);
  return { ...page, calls, alerts, confirmations, state };
}

test('Opname draft distinguishes blank, zero and skipped quantities and refreshes once', async t => {
  const page = await opname(t, 'counting');
  const numbers = () => page.renderer.root.findAllByProps({ type: 'number' });
  assert.deepEqual(numbers().map((n: { props: { value: string } }) => n.props.value), ['', '0', '9']);
  assert.equal(numbers()[2].props.disabled, true);
  await page.click('Check All Tidak ikut SO');
  assert.match(page.content(), /3 \/ 3 item/);
  await page.click('Reset Pilihan');
  assert.equal(numbers()[2].props.disabled, false);
  await act(async () => page.renderer.root.findAllByProps({ type: 'checkbox' })[2].props.onChange({ target: { checked: true } }));
  await page.click('Simpan Draft');
  assert.deepEqual(page.calls, [['save', 7, [
    { id: 1, sesudah_so: null, sebelum_so: 8, is_skipped: false },
    { id: 2, sesudah_so: 0, sebelum_so: 3, is_skipped: false },
    { id: 3, sesudah_so: null, sebelum_so: 5, is_skipped: true },
  ]]]);
  assert.equal(page.state.refreshes, 2);
});

test('Opname validates before review and stops after a failed save or thrown error', async t => {
  const page = await opname(t, 'counting');
  await page.click('Selesai Hitung →');
  assert.match(page.alerts.pop()!, /belum diisi.*Alpha/);
  for (const raw of ['-1', 'NaN']) {
    await page.change('number', raw);
    await page.click('Selesai Hitung →');
    assert.match(page.alerts.pop()!, /Alpha harus berupa angka/);
  }
  assert.deepEqual(page.calls, []);
  await page.change('number', '8');
  page.state.saveError = 'ditolak';
  await page.click('Selesai Hitung →');
  page.state.throwSave = true;
  await page.click('Selesai Hitung →');
  assert.deepEqual(page.alerts, ['Gagal menyimpan: ditolak', 'Gagal menyimpan: offline']);
  assert.deepEqual(page.calls.map(c => c[0]), ['save', 'save']);
  assert.equal(page.state.refreshes, 1);
});

test('Opname retains changes to multiple inputs before the next render', async t => {
  const page = await opname(t, 'counting');
  const inputs = page.renderer.root.findAllByProps({ type: 'number' });
  const skips = page.renderer.root.findAllByProps({ type: 'checkbox' });
  await act(async () => {
    inputs[0].props.onChange({ target: { value: '11' } });
    inputs[1].props.onChange({ target: { value: '7' } });
    skips[2].props.onChange({ target: { checked: false } });
  });
  await page.click('Simpan Draft');
  assert.deepEqual(page.calls, [['save', 7, [
    { id: 1, sesudah_so: 11, sebelum_so: 8, is_skipped: false },
    { id: 2, sesudah_so: 7, sebelum_so: 3, is_skipped: false },
    { id: 3, sesudah_so: 9, sebelum_so: 5, is_skipped: false },
  ]]]);
});

test('Opname reloads the saved snapshot after a draft save, even with the same item IDs', async t => {
  const page = await opname(t, 'counting');
  await page.change('number', '17');
  await page.click('Reset Pilihan');
  assert.equal(page.renderer.root.findAllByProps({ type: 'number' })[0].props.value, '17');
  await page.click('Simpan Draft');
  // The mock returns the original server snapshot on refresh.
  const inputs = page.renderer.root.findAllByProps({ type: 'number' });
  assert.equal(inputs[0].props.value, '');
  assert.equal(inputs[1].props.value, '0');
  assert.equal(inputs[2].props.disabled, true);
  assert.equal(page.state.refreshes, 2);
});

test('Opname keeps edits on rejected submission and never starts review with missing counts', async t => {
  const page = await opname(t, 'counting');
  await page.change('number', '   ');
  await page.change('number', '-1', 1);
  await page.click('Selesai Hitung →');
  assert.match(page.alerts.pop()!, /Beta harus berupa angka/);
  await page.change('number', '0', 1);
  await page.click('Selesai Hitung →');
  assert.match(page.alerts.pop()!, /belum diisi.*Alpha/);
  assert.deepEqual(page.calls, []);
  await page.change('number', '12');
  page.state.reject = 'submit';
  await page.click('Selesai Hitung →');
  assert.deepEqual(page.calls.map(call => call[0]), ['save', 'submit']);
  assert.deepEqual(page.alerts, ['Gagal submit: ditolak']);
  assert.equal(page.state.refreshes, 1);
  assert.equal(page.renderer.root.findAllByProps({ type: 'number' })[0].props.value, '12');
});

test('Opname keeps review visible and re-enables approval after rejection', async t => {
  const page = await opname(t, 'reviewing', ['wh:opname_approve']);
  page.state.confirm = true;
  page.state.reject = 'approve';
  await page.click('Approve & Adjust');
  assert.deepEqual(page.calls, [['approve', 7, { 1: [1, 8, null, false], 2: [2, 3, 0, false], 3: [3, 5, 9, true] }]]);
  assert.deepEqual(page.alerts, ['Gagal approve: ditolak']);
  assert.equal(page.state.refreshes, 1);
  assert.equal(page.button('Approve & Adjust').props.disabled, false);
  assert.match(page.content(), /Review Variance/);
});

test('Opname saves before submitting, refreshes on review and allows returning to counting', async t => {
  const page = await opname(t, 'counting');
  await page.change('number', '8');
  await page.click('Selesai Hitung →');
  assert.deepEqual(page.calls.map(c => c.slice(0, 2)), [['save', 7], ['submit', 7]]);
  assert.equal(page.state.refreshes, 2);
  assert.match(page.content(), /Dilewati/);
  assert.match(page.content(), /-3/);
  await page.click('← Kembali ke Hitung');
  assert.deepEqual(page.calls.at(-1), ['revert', 7]);
  assert.equal(page.state.refreshes, 3);
  assert.match(page.content(), /Simpan Draft/);
});

for (const [phase, label, action] of [['counting', 'Batalkan', 'cancel'], ['reviewing', 'Approve & Adjust', 'approve']] as const) {
  test('Opname requires confirmation for ' + action + ' and reloads history on success', async t => {
    const page = await opname(t, phase);
    await page.click(label);
    assert.equal(page.calls.length, 0);
    assert.equal(page.confirmations.length, 1);
    assert.equal(page.state.refreshes, 1);
    page.state.confirm = true;
    await page.click(label);
    assert.deepEqual(page.calls.map(call => call.slice(0, 2)), [[action, 7]]);
    assert.equal(page.state.refreshes, 2);
    if (action === 'approve') assert.match(page.alerts[0], /1 item di-adjust/);
    assert.match(page.content(), /Total SO Events/);
  });
}

test('Opname keeps management and approval controls separate', async t => {
  await t.test('reviewer', async t => {
    const reviewer = await opname(t, 'reviewing', ['wh:opname_approve']);
    assert.match(reviewer.content(), /Approve & Adjust/);
    assert.doesNotMatch(reviewer.content(), /Kembali ke Hitung/);
  });
  await t.test('manager', async t => {
    const manager = await opname(t, 'reviewing', ['wh:opname_manage']);
    assert.doesNotMatch(manager.content(), /Approve & Adjust/);
    assert.match(manager.content(), /Kembali ke Hitung/);
  });
  await t.test('viewer', async t => {
    const viewer = await opname(t, 'counting', []);
    assert.doesNotMatch(viewer.content(), /Batalkan|Simpan Draft|Selesai Hitung/);
  });
});

test('Opname expands history and creates a session with selected entity, date and trimmed label', async t => {
  const page = await opname(t, null);
  const history = page.renderer.root.findAllByType('button').find((b: unknown) => text(b).includes('SO Januari'));
  await act(async () => history.props.onClick());
  assert.match(page.content(), /Dilewati/);
  await page.click('+ Mulai Stock Opname Baru');
  await page.select('RTI');
  await page.change('date', '2026-12-15');
  const input = page.renderer.root.findByProps({ placeholder: 'cth: SO April Minggu 1' });
  await act(async () => input.props.onChange({ target: { value: '  Desember  ' } }));
  await page.click('Mulai SO');
  assert.deepEqual(page.calls, [['create', 'RTI', 'BTN', 'Desember', '2026-12-15']]);
  assert.equal(page.state.refreshes, 2);
  assert.match(page.content(), /Simpan Draft/);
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

const stockProducts = [
  ...auditProducts,
  { ...auditProducts[0], id: 30, name: 'Sachet A', category: 'wip' },
  { ...auditProducts[0], id: 40, name: 'Pouch A', category: 'wip_material' },
  { ...auditProducts[1], id: 50, name: 'Sachet B', category: 'wip' },
];
const stockRows = stockProducts.map((product, index) => ({
  ...product, product_id: product.id, product_name: product.name, current_stock: [8, 0, 6, 4, 2][index],
  price_list: 100, stock_value: [800, 0, 600, 400, 200][index], needs_reorder: index === 1,
}));

test('Saldo Stock applies combined filters to totals and retains search and category across tabs', async t => {
  const page = await mount(t, { balances: stockRows });
  await page.click('Saldo Stock');
  assert.match(page.content(), /Total Produk5Total Stock20/);
  assert.match(page.content(), /Perlu Reorder1/);
  await act(async () => page.renderer.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } }));
  assert.match(page.content(), /Total Produk4Total Stock20/);
  assert.match(page.content(), /Perlu Reorder0/);
  await page.selectOption('Semua Gudang', 'BTN - RLB');
  await page.selectOption('Semua Kategori', 'wip');
  await page.fill('Cari produk...', 'sAcHeT');
  assert.deepEqual(page.rows().map(row => row[1]), ['Sachet A']);
  assert.match(page.content(), /Total Produk1Total Stock6/);
  await page.click('Work in Process');
  await page.click('Saldo Stock');
  assert.deepEqual(page.rows().map(row => row[1]), ['Sachet A', 'Sachet B']);
  assert.equal(page.renderer.root.findByProps({ placeholder: 'Cari produk...' }).props.value, 'sAcHeT');
});

test('Stock and WIP actions follow individual permissions even for the owner profile', async t => {
  const page = await mount(t, { balances: stockRows, can: key => key === 'wh:stock_keluar' });
  await page.click('Saldo Stock');
  assert.ok(page.button('Stock Keluar'));
  assert.doesNotMatch(page.content(), /\+ Stock Masuk|Transfer|Dispose/);
  await page.click('Work in Process');
  assert.doesNotMatch(page.content(), /\+ Konversi ke FG/);
});

test('Stock Keluar validates quantity, cancels without saving and refreshes balances after FIFO', async t => {
  const calls: unknown[][] = [];
  const page = await mount(t, { balances: stockRows, movement: { recordStockOut: async (...args: unknown[]) => calls.push(args) } });
  await page.click('Saldo Stock');
  const reads = () => page.requests.filter(r => r.action === 'balance').length;
  const before = reads();
  await page.click('Stock Keluar');
  await page.chooseProduct('Produk A');
  await page.change('number', '0');
  await page.click('Simpan Keluar');
  assert.match(page.content(), /Quantity harus > 0/);
  await page.click('✕');
  assert.equal(reads(), before);
  assert.deepEqual(calls, []);
  await page.click('Stock Keluar');
  await page.chooseProduct('Produk A');
  await page.change('number', '3');
  await page.fill('Opsional', 'sample');
  await page.click('Simpan Keluar');
  assert.deepEqual(calls, [[10, null, 3, 'manual', undefined, 'sample']]);
  assert.match(page.content(), /Stock keluar: 3 unit \(FIFO\)/);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 850)); });
  assert.equal(reads(), before + 1);
  assert.doesNotMatch(page.content(), /Simpan Keluar/);
});

test('Transfer requires a destination and preserves the selected batch, quantity and warehouse on error', async t => {
  const calls: unknown[][] = [];
  const page = await mount(t, { balances: stockRows, movement: { recordTransfer: async (...args: unknown[]) => {
    calls.push(args);
    throw new Error('Transfer ditolak');
  } } });
  await page.click('Saldo Stock');
  await page.click('Transfer');
  await page.chooseProduct('Produk A');
  await page.selectOption('LOT-A', '4');
  await page.change('number', '1');
  await page.click('Simpan Transfer');
  assert.match(page.content(), /Pilih entity tujuan/);
  assert.equal(calls.length, 0);
  await page.selectOption('Pilih Entity', 'JHN');
  await page.click('Simpan Transfer');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 8), [10, 4, 1, 'RLB', 'JHN', 'BTN', 'BTN', undefined]);
  assert.match(String(calls[0][8]), /^[0-9a-f-]{36}$/);
  await page.click('Simpan Transfer');
  assert.deepEqual(calls[1], calls[0]);
  assert.match(page.content(), /Transfer ditolak/);
  assert.equal(page.renderer.root.findByProps({ placeholder: 'Jumlah' }).props.value, '1');
});

test('Stock Masuk fills remaining PO quantity, requires batch and FG expiry and sends only the chosen item', async t => {
  const calls: unknown[][] = [];
  const page = await mount(t, { balances: stockRows, ppic: {
    getPurchaseOrders: async ({ status }: { status: string }) => status === 'partial' ? [{
      id: 11, po_number: 'PO-11', warehouse_po_items: [
        { id: 7, warehouse_product_id: 10, quantity_requested: 8, quantity_received: 3, warehouse_products: { name: 'Produk A' } },
        { id: 8, warehouse_product_id: 20, quantity_requested: 1, quantity_received: 1, warehouse_products: { name: 'Sudah lengkap' } },
      ],
    }] : [],
    receivePOItems: async (...args: unknown[]) => { calls.push(args); throw new Error('PO ditolak'); },
  } });
  await page.click('Saldo Stock');
  await page.click('+ Stock Masuk');
  assert.doesNotMatch(page.content(), /Sudah lengkap/);
  await page.selectOption('PO-11', '11-7');
  assert.equal(page.renderer.root.findByProps({ placeholder: 'Jumlah' }).props.value, '5');
  await page.click('Simpan Masuk');
  assert.match(page.content(), /Kode batch wajib/);
  await page.fill('e.g. LOT-20260301', ' LOT-C ');
  await page.click('Simpan Masuk');
  assert.match(page.content(), /Expired date wajib/);
  assert.deepEqual(calls, []);
  await page.change('date', '2028-02-01');
  await page.click('Simpan Masuk');
  assert.deepEqual(calls, [[11, [{ poItemId: 7, quantityReceived: 5, batchCode: 'LOT-C', expiredDate: '2028-02-01' }]]]);
  assert.match(page.content(), /PO ditolak/);
});

test('WIP filters stock and conversion history by location, expands components and searches actor', async t => {
  const limits: number[] = [];
  const page = await mount(t, { balances: stockRows, wipHistory: async limit => {
    limits.push(limit);
    return [{
      event_key: 'conv-1', event_kind: 'conversion', warehouse_label: 'BTN - RLB', actor_name: 'Petugas Satu',
      item_label: 'Hasil A', quantity: 2, source_lines: [{ id: 1, product_name: 'Bahan contoh', batch_code: 'SRC-4', quantity: 4 }],
      target_lines: [{ id: 2, product_name: 'Produk A', batch_code: 'DST-2', quantity: 2 }],
    }, { event_key: 'other', event_kind: 'movement', warehouse_label: 'BTN - JHN', item_label: 'Hasil B' }];
  } });
  await page.click('Work in Process');
  assert.ok(limits.length && limits.every(n => n === 120));
  assert.match(page.content(), /Sachet WIP6Material WIP4/);
  assert.doesNotMatch(page.content(), /Sachet B|Hasil B|SRC-4/);
  await page.click('Lihat Detail');
  assert.match(page.content(), /SRC-4.*DST-2/);
  await page.click('Tutup Detail');
  assert.doesNotMatch(page.content(), /SRC-4/);
  await page.selectOption('Semua Gudang', 'all');
  assert.match(page.content(), /Sachet WIP8Material WIP4/);
  assert.match(page.content(), /Hasil B/);
  await page.fill('Cari produk...', 'petugas');
  assert.match(page.content(), /Hasil A/);
  assert.doesNotMatch(page.content(), /Hasil B/);
});

test('WIP keeps balances visible when history fails and cancels conversion without writing', async t => {
  const calls: unknown[][] = [];
  const page = await mount(t, { balances: stockRows, products: stockProducts,
    wipHistory: async () => { throw new Error('Riwayat gagal'); },
    movement: { recordConversion: async (...args: unknown[]) => calls.push(args) } });
  await page.click('Work in Process');
  assert.match(page.content(), /Sachet A/);
  assert.match(page.content(), /Riwayat gagal/);
  await page.click('+ Konversi ke FG');
  await page.click('✕');
  assert.doesNotMatch(page.content(), /Simpan Konversi/);
  assert.deepEqual(calls, []);
});

test('Conversion enforces material and batch limits and submits multiple sources to the selected FG', async t => {
  const calls: unknown[][] = [];
  const page = await mount(t, { balances: stockRows, products: stockProducts,
    productBatches: async id => [
      { id: id + 1, batch_code: 'EMPTY', current_qty: 0 },
      { id: id + 2, batch_code: 'LOT-' + id, current_qty: 5 },
      ...(id === 30 ? [{ id: 33, batch_code: 'LOT-33', current_qty: 1 }] : []),
    ],
    movement: { recordConversion: async (...args: unknown[]) => { calls.push(args); throw new Error('Konversi ditolak'); } },
  });
  await page.click('Work in Process');
  await page.click('+ Konversi ke FG');
  const toggle = async () => act(async () => page.renderer.root.findByProps({ 'aria-controls': 'warehouse-source-options' }).props.onClick());
  const pick = async (name: string) => {
    const option = page.renderer.root.findAllByType('button').find((node: any) => node.props['aria-pressed'] === false && text(node).includes(name));
    assert.ok(option, name);
    await act(async () => option.props.onClick({ stopPropagation() {} }));
  };
  await toggle();
  await pick('Sachet A');
  await toggle();
  assert.doesNotMatch(page.content(), /EMPTY/);
  await page.fill('Cari produk FG tujuan...', 'Produk');
  await act(async () => page.renderer.root.findByProps({ role: 'option' }).props.onClick());
  await page.fill('Jumlah hasil', '1');
  await page.change('number', '6');
  await page.click('Simpan Konversi');
  assert.match(page.content(), /centang override/);
  await toggle();
  await pick('Pouch A');
  await toggle();
  await page.change('number', '1', 1);
  await page.click('Simpan Konversi');
  assert.match(page.content(), /Batch untuk Sachet A wajib/);
  await page.selectOption('LOT-30', '32');
  await page.click('Simpan Konversi');
  assert.match(page.content(), /melebihi stok batch LOT-30/);
  assert.deepEqual(calls, []);
  await page.change('number', '4');
  await page.fill('Kode batch (opsional)', 'LOT-FG');
  await page.click('Simpan Konversi');
  assert.deepEqual(calls, [[[{ productId: 30, batchId: 32, quantity: 4 }, { productId: 40, batchId: 42, quantity: 1 }],
    10, 1, 'LOT-FG', null, undefined]]);
  assert.match(page.content(), /Konversi ditolak/);
});

test('Stock Keluar and Transfer only offer batches for the latest product when responses arrive out of order', async t => {
  for (const action of ['Stock Keluar', 'Transfer']) {
    let resolveSlow!: (rows: unknown) => void;
    const page = await mount(t, { balances: stockRows, productBatches: async id => id === 10
      ? new Promise(resolve => { resolveSlow = resolve; })
      : [{ id: 11, batch_code: 'LOT-NEW', current_qty: 1 }],
    });
    await page.click('Saldo Stock');
    await page.click(action);
    await page.chooseProduct('Produk A');
    await page.chooseProduct('Produk B');
    await page.selectOption('LOT-NEW', '11');
    await act(async () => resolveSlow([{ id: 12, batch_code: 'LOT-OLD', current_qty: 2 }]));
    assert.doesNotMatch(page.content(), /LOT-OLD/);
    assert.match(page.content(), /LOT-NEW/);
    await page.chooseProduct('Produk A');
    assert.doesNotMatch(page.content(), /LOT-NEW/);
    await page.click('✕');
    await act(async () => resolveSlow([]));
  }
});

test('Transfer clears the previous destination and rejects a same-entity choice after changing products', async t => {
  const calls: unknown[][] = [];
  const page = await mount(t, { balances: stockRows, movement: {
    recordTransfer: async (...args: unknown[]) => calls.push(args),
  } });
  await page.click('Saldo Stock');
  await page.click('Transfer');
  await page.chooseProduct('Produk A');
  await page.selectOption('LOT-A', '4');
  await page.selectOption('Pilih Entity', 'JHN');
  await page.change('number', '1');
  await page.chooseProduct('Produk B');
  assert.ok(page.button('Simpan Transfer').props.disabled);
  await page.selectOption('LOT-A', '4');
  await page.click('Simpan Transfer');
  assert.match(page.content(), /Pilih entity tujuan/);
  await page.selectOption('Pilih Entity', 'JHN');
  await page.click('Simpan Transfer');
  assert.match(page.content(), /berbeda dari asal/);
  assert.deepEqual(calls, []);
});

test('Transfer cannot submit on failed or exhausted batch lookup and only sends null after a confirmed Ledger-only result', async t => {
  let attempts = 0;
  const calls: unknown[][] = [];
  const page = await mount(t, { balances: stockRows, movement: {
    getTransferBatchOptions: async (id: number) => {
      if (++attempts === 1) throw new Error('unavailable');
      return { requiresBatch: id === 10, options: [] };
    },
    recordTransfer: async (...args: unknown[]) => { calls.push(args); throw new Error('Periksa tujuan'); },
  } });
  await page.click('Saldo Stock');
  await page.click('Transfer');
  await page.chooseProduct('Produk A');
  await page.change('number', '2');
  await page.selectOption('Pilih Entity', 'JHN');
  assert.ok(page.button('Simpan Transfer').props.disabled);
  await page.click('Simpan Transfer');
  await page.click('Coba lagi');
  assert.match(page.content(), /Tidak ada batch aktif/);
  await page.click('Simpan Transfer');
  assert.equal(calls.length, 0);
  await page.chooseProduct('Produk B');
  await page.selectOption('Pilih Entity', 'RLB');
  await page.click('Simpan Transfer');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 5), [20, null, 2, 'JHN', 'RLB']);
  assert.match(page.content(), /Periksa tujuan/);
});

test('Transfer blocks duplicate clicks before render and during the success delay, then refreshes once', async t => {
  const calls: unknown[][] = [];
  const page = await mount(t, { balances: stockRows, movement: {
    recordTransfer: async (...args: unknown[]) => calls.push(args),
  } });
  await page.click('Saldo Stock');
  const reads = () => page.requests.filter(r => r.action === 'balance').length;
  const before = reads();
  await page.click('Transfer');
  await page.chooseProduct('Produk A');
  await page.selectOption('LOT-A', '4');
  await page.selectOption('Pilih Entity', 'JHN');
  await page.change('number', '1');
  const submit = page.button('Simpan Transfer').props.onClick;
  await act(async () => { await Promise.all([submit(), submit()]); });
  assert.ok(page.button('Simpan Transfer').props.disabled);
  await page.click('Simpan Transfer');
  assert.equal(calls.length, 1);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 850)); });
  assert.equal(reads(), before + 1);
  assert.doesNotMatch(page.content(), /Simpan Transfer/);
});

const reclassRow = {
  id: 91, status: 'requested', requested_at: '2026-12-10T01:00:00Z', quantity: 3,
  source_product_name_snapshot: 'Produk A', target_product_name_snapshot: 'Bonus A',
  requested_by_profile: { full_name: 'Admin Gudang' }, source_batch_code_snapshot: 'SRC-1',
  source_operational_profile: { brand_id: 2, active_scalev_mapping_count: 1 },
};

test('Reklasifikasi filters decisions and hides request and approval controls without permissions', async t => {
  const page = await mount(t, { can: () => false, reclass: {
    getStockReclassRequests: async () => [reclassRow,
      { ...reclassRow, id: 92, status: 'applied', ledger_reference_id: 'RC-92' },
      { ...reclassRow, id: 93, status: 'rejected', rejection_reason: 'Salah lot' }],
  } });
  await page.click('Reklasifikasi');
  assert.equal(page.rows().length, 3);
  assert.match(page.content(), /Admin Gudang/);
  assert.match(page.content(), /Src Map OK/);
  assert.doesNotMatch(page.content(), /Request Reklasifikasi|Approve/);
  assert.equal(page.rows()[0].at(-1), '-');
  await page.selectOption('Semua Status', 'applied');
  assert.deepEqual(page.rows().map(row => row.at(-1)), ['RC-92']);
  await page.selectOption('Semua Status', 'rejected');
  assert.equal(page.rows().length, 1);
  assert.match(page.content(), /Salah lot/);
});

test('Reklasifikasi cancels decisions without sending and refreshes after confirmed approval or rejection', async t => {
  let confirmed = false;
  let note: string | null = null;
  const calls: unknown[][] = [];
  let reads = 0;
  for (const [key, value] of Object.entries({ prompt: () => note, confirm: () => confirmed })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const page = await mount(t, { can: p => p === 'wh:reclass_approve', reclass: {
    getStockReclassRequests: async () => { reads++; return [reclassRow]; },
    approveStockReclassRequest: async (id: number) => calls.push(['approve', id]),
    rejectStockReclassRequest: async (id: number, reason?: string) => calls.push(['reject', id, reason]),
  } });
  await page.click('Reklasifikasi');
  assert.doesNotMatch(page.content(), /Request Reklasifikasi/);
  await page.click('Approve');
  await page.click('Reject');
  assert.equal(calls.length, 0);
  assert.equal(reads, 1);
  confirmed = true;
  await page.click('Approve');
  note = 'Cek lot';
  await page.click('Reject');
  note = '';
  await page.click('Reject');
  assert.deepEqual(calls, [['approve', 91], ['reject', 91, 'Cek lot'], ['reject', 91, undefined]]);
  assert.equal(reads, 4);
});

test('Reklasifikasi validates lot capacity and sends trimmed fields for a new category', async t => {
  const calls: unknown[] = [];
  const page = await mount(t, { products: stockProducts, balances: stockRows, can: p => p === 'wh:reclass_request',
    reclass: { createStockReclassRequest: async (input: unknown) => calls.push(input) } });
  await page.click('Reklasifikasi');
  await page.click('+ Request Reklasifikasi');
  assert.doesNotMatch(page.content(), /Produk B/);
  await page.selectOption('Pilih Produk Sumber', '10');
  await page.selectOption('LOT-A', '4');
  await page.selectOption('Pilih Kategori Tujuan', 'bonus');
  assert.match(page.content(), /Identity target belum ada/);
  await page.change('number', '2');
  await page.click('Kirim Request');
  assert.match(page.content(), /Alasan reklasifikasi wajib/);
  await page.change('text', ' pindah kategori ', 1);
  await page.fill('Opsional', ' cek ulang ');
  await page.click('Kirim Request');
  assert.match(page.content(), /Qty melebihi stok batch LOT-A/);
  assert.equal(calls.length, 0);
  await page.change('number', '1');
  await page.click('Kirim Request');
  assert.deepEqual(calls, [{ sourceProductId: 10, sourceBatchId: 4, quantity: 1,
    targetCategory: 'bonus', reason: 'pindah kategori', notes: 'cek ulang' }]);
  assert.doesNotMatch(page.content(), /Kirim Request/);
});

test('Reklasifikasi keeps FIFO for an existing target and stays open on failure', async t => {
  const calls: unknown[] = [];
  const page = await mount(t, { products: [...stockProducts, { ...stockProducts[0], id: 88, category: 'bonus' }],
    balances: stockRows, reclass: {
      getWarehouseProductOperationalProfiles: async () => [{ product_id: 88, brand_id: 9, brand_name: 'Brand X' }],
      createStockReclassRequest: async (input: unknown) => { calls.push(input); throw new Error('Saldo berubah'); },
    } });
  await page.click('Reklasifikasi');
  await page.click('+ Request Reklasifikasi');
  await page.selectOption('Pilih Produk Sumber', '10');
  await page.selectOption('Pilih Kategori Tujuan', 'bonus');
  assert.match(page.content(), /Identity target sudah ada/);
  assert.match(page.content(), /Brand X/);
  await page.change('number', '9');
  await page.change('text', 'FIFO', 1);
  await page.click('Kirim Request');
  assert.match(page.content(), /Qty melebihi saldo produk sumber/);
  assert.equal(calls.length, 0);
  await page.change('number', '4');
  await page.click('Kirim Request');
  assert.deepEqual(calls, [{ sourceProductId: 10, sourceBatchId: null, quantity: 4,
    targetCategory: 'bonus', reason: 'FIFO', notes: undefined }]);
  assert.match(page.content(), /Saldo berubah/);
  assert.match(page.content(), /Kirim Request/);
});

test('Reklasifikasi ignores stale batch results and clears options immediately when switching source', async t => {
  let resolveSlow!: (rows: unknown) => void;
  const page = await mount(t, { products: stockProducts, balances: stockRows,
    productBatches: async id => id === 10 ? new Promise(resolve => { resolveSlow = resolve; })
      : [{ id: 11, batch_code: 'LOT-NEW', current_qty: 1 }],
  });
  await page.click('Reklasifikasi');
  await page.click('+ Request Reklasifikasi');
  await page.selectOption('Pilih Produk Sumber', '10');
  await page.selectOption('Pilih Produk Sumber', '30');
  await page.selectOption('LOT-NEW', '11');
  await act(async () => resolveSlow([{ id: 12, batch_code: 'LOT-OLD', current_qty: 2 }]));
  assert.doesNotMatch(page.content(), /LOT-OLD/);
  assert.match(page.content(), /LOT-NEW/);
  await page.selectOption('Pilih Produk Sumber', '10');
  assert.doesNotMatch(page.content(), /LOT-NEW/);
});

const rtsDone = 'Selesaikan Verifikasi RTS';
const rtsSplit = 'Bongkar / Custom Allocation';

async function openRts(t: import('node:test').TestContext, overrides: MountOptions = {}) {
  const page = await mount(t, {
    rtsTargets: [
      { id: 30, name: 'Sachet A', category: 'wip' },
      { id: 40, name: 'Film A', category: 'wip_material' },
      { id: 50, name: 'Other FG', category: 'fg' },
    ],
    productBatches: async id => [
      { id: id + 1, batch_code: 'LAMA-' + id, is_active: false, current_qty: 2 },
      { id: id + 2, batch_code: 'AKTIF-' + id, is_active: true, current_qty: 2 },
    ],
    ...overrides,
  });
  await page.click('Verifikasi RTS');
  const header = page.renderer.root.findAllByType('button').find((b: unknown) => text(b).includes('RTS-8'));
  assert.ok(header);
  const toggle = async () => { await act(async () => header.props.onClick()); };
  await toggle();
  const sent = () => page.requests.filter(request => request.action === 'completeRTS');
  return { ...page, toggle, sent };
}

test('RTS requires the stock-in permission and distinguishes an unallocated return from a missing lot', async t => {
  const blocked = await openRts(t, { can: key => key !== 'wh:stock_masuk' });
  assert.match(blocked.content(), /belum punya izin/);
  assert.doesNotMatch(blocked.content(), /Selesaikan Verifikasi RTS/);
  const page = await openRts(t, { productBatches: async () => [] });
  await page.click(rtsDone);
  assert.match(page.content(), /Belum ada batch aktif/);
  assert.equal(page.sent().length, 0);
  await page.change('number', '0');
  await page.click(rtsDone);
  const [item] = page.sent()[0].payload.items;
  assert.deepEqual([item.expectedQty, item.restockQty, item.targetBatchId], [2, 0, null]);
});

test('RTS preserves the actual return across mode changes and a failed retry', async t => {
  let attempt = 0;
  const page = await openRts(t, { rtsComplete: async () => ++attempt === 1
    ? { success: false, error: 'Simpan gagal' } : { success: true } });
  await page.change('number', '3');
  await page.click(rtsDone);
  assert.match(page.content(), /tidak boleh melebihi/);
  assert.equal(page.sent().length, 0);
  await page.change('number', '1');
  await page.click(rtsSplit);
  await page.click('Utuh -> Balik ke Produk Ini');
  await page.click(rtsDone);
  assert.match(page.content(), /Simpan gagal/);
  await page.click(rtsDone);
  const [first, retry] = page.sent();
  assert.deepEqual(first.payload, retry.payload);
  const [item] = retry.payload.items;
  assert.deepEqual([item.itemId, item.expectedQty, item.restockQty, item.targetBatchId], [9, 2, 1, 12]);
});

test('RTS splits quantities across WIP targets and prefers per-line notes to the default', async t => {
  const page = await openRts(t);
  await page.click(rtsSplit);
  assert.doesNotMatch(page.content(), /Other FG/);
  await page.change('number', '-1');
  await page.click(rtsDone);
  assert.match(page.content(), /Qty alokasi.*tidak valid/);
  await page.change('number', '1');
  await page.click(rtsDone);
  assert.match(page.content(), /Pilih produk tujuan alokasi/);
  await page.selectOption('Sachet A', '30');
  await page.selectOption('AKTIF-30', '32');
  await page.fill('Contoh: 8 sachet aman, pouch penyok', 'Sachet utuh');
  await page.fill('Otomatis dipakai jika catatan per alokasi kosong', 'Periksa kemasan');
  await page.click('Tambah Alokasi');
  const products = page.renderer.root.findAllByType('select').filter((node: unknown) => text(node).includes('Pilih Produk'));
  await act(async () => products[1].props.onChange({ target: { value: '40' } }));
  await page.selectOption('AKTIF-40', '42');
  await page.change('number', '2', 1);
  await page.click(rtsDone);
  assert.match(page.content(), /Total alokasi.*tidak boleh melebihi/);
  assert.equal(page.sent().length, 0);
  await page.change('number', '0.5', 1);
  await page.click(rtsDone);
  const [item] = page.sent()[0].payload.items;
  assert.equal(item.mode, 'decompose');
  assert.deepEqual(item.allocations, [
    { targetProductId: 30, targetBatchId: 32, quantity: 1, notes: 'Sachet utuh' },
    { targetProductId: 40, targetBatchId: 42, quantity: 0.5, notes: 'Periksa kemasan' },
  ]);
});

test('RTS never silently restores a cleared source lot on submit', async t => {
  const page = await openRts(t);
  await page.selectOption('AKTIF-10', '');
  await page.toggle();
  await page.toggle();
  await page.click(rtsDone);
  assert.equal(page.sent().length, 0);
  assert.match(page.content(), /Pilih batch tujuan untuk Produk A/);
});

function savedRtsAllocation(batchId: number) {
  return async () => ({
    pendingCount: 1, pendingQty: 2, completedCount: 0, next: null,
    rows: [{ id: 8, status: 'pending', order_id: 'RTS-8', expected_total_qty: 2,
      items: [{ id: 9, warehouse_product_id: 10, expected_qty: 2, warehouse_products: auditProducts[0],
        return_mode: 'decompose', allocations: [{ warehouse_product_id: 30, target_batch_id: batchId, quantity: 1 }] }] }],
  });
}

test('RTS does not resubmit a deleted saved allocation', async t => {
  const page = await openRts(t, { queue: savedRtsAllocation(32) });
  await page.click('Hapus');
  assert.match(page.content(), /Belum ada alokasi/);
  await page.click(rtsDone);
  assert.deepEqual(page.sent()[0].payload.items[0].allocations, []);
});

test('RTS does not revert a newer allocation when an earlier product loads late', async t => {
  let finish!: (rows: unknown) => void;
  const page = await openRts(t, { productBatches: async id => id === 30
    ? new Promise(resolve => { finish = resolve; })
    : [{ id: id + 2, batch_code: 'AKTIF-' + id, is_active: true }],
  });
  await page.click(rtsSplit);
  const select = page.renderer.root.findAllByType('select').find((node: unknown) => text(node).includes('Sachet A'));
  await act(async () => { void select.props.onChange({ target: { value: '30' } }); });
  await page.selectOption('Film A', '40');
  await page.selectOption('AKTIF-40', '42');
  await page.change('number', '1');
  await act(async () => finish([{ id: 32, batch_code: 'AKTIF-30', is_active: true }]));
  assert.equal(select.props.value, 40);
  await page.click(rtsDone);
  assert.deepEqual(page.sent()[0].payload.items[0].allocations,
    [{ targetProductId: 40, targetBatchId: 42, quantity: 1, notes: '' }]);
});

test('RTS prevents edits until loading succeeds and allows reopening after a failure', async t => {
  let attempt = 0;
  const page = await openRts(t, { productBatches: async () => {
    if (++attempt === 1) throw new Error('offline');
    return [{ id: 12, batch_code: 'AKTIF-10', is_active: true, current_qty: 2 }];
  } });
  assert.match(page.content(), /Gagal memuat produk atau batch/);
  assert.doesNotMatch(page.content(), /Selesaikan Verifikasi RTS|Bongkar/);
  assert.equal(page.sent().length, 0);
  await page.toggle();
  await page.toggle();
  await page.click(rtsDone);
  assert.equal(page.sent()[0].payload.items[0].targetBatchId, 12);
});

test('RTS rejects a stored batch missing from the selected product until explicitly replaced', async t => {
  const page = await openRts(t, { queue: savedRtsAllocation(42) });
  await page.click(rtsDone);
  assert.match(page.content(), /Pilih batch tujuan alokasi/);
  assert.equal(page.sent().length, 0);
  await page.selectOption('AKTIF-30', '32');
  await page.click(rtsDone);
  assert.equal(page.sent()[0].payload.items[0].allocations[0].targetBatchId, 32);
});

test('RTS blocks a saved target that is no longer offered for this source', async t => {
  const page = await openRts(t, { rtsTargets: [], queue: savedRtsAllocation(32) });
  await page.click(rtsDone);
  assert.match(page.content(), /Pilih produk tujuan alokasi/);
  assert.equal(page.sent().length, 0);
});

test('RTS attaches a failed batch load only to the affected target', async t => {
  const page = await openRts(t, { productBatches: async id => {
    if (id === 30) throw new Error('offline');
    return [{ id: id + 2, batch_code: 'AKTIF-' + id, is_active: true }];
  } });
  await page.click(rtsSplit);
  await page.selectOption('Sachet A', '30');
  assert.match(page.content(), /Gagal memuat batch tujuan/);
  await page.selectOption('Film A', '40');
  assert.doesNotMatch(page.content(), /Gagal memuat batch tujuan/);
  await page.selectOption('AKTIF-40', '42');
  await page.change('number', '1');
  await page.click(rtsDone);
  assert.equal(page.sent()[0].payload.items[0].allocations[0].targetBatchId, 42);
});

test('RTS initializes new items after resync before allowing edits or completion', async t => {
  let synced = false;
  const page = await openRts(t, {
    queue: async () => ({
      pendingCount: 1, pendingQty: synced ? 2 : 0, completedCount: 0, next: null,
      rows: [{ id: 8, status: 'pending', order_id: 'RTS-8', expected_total_qty: synced ? 2 : 0,
        items: synced ? [{ id: 9, warehouse_product_id: 10, expected_qty: 2, warehouse_products: auditProducts[0] }] : [] }],
    }),
    rtsResync: async order => {
      assert.equal(order, 'RTS-8');
      synced = true;
      return { action: 'rts_pending_manual' };
    },
  });
  await page.click('Sync Ulang RTS');
  assert.equal(synced, true);
  assert.doesNotMatch(page.content(), /Selesaikan Verifikasi RTS|Sync Ulang RTS/);
  const header = page.renderer.root.findAllByType('button').find((b: unknown) => text(b).includes('RTS-8'));
  assert.ok(header);
  await act(async () => header.props.onClick());
  await page.change('number', '1');
  await page.selectOption('AKTIF-10', '12');
  await page.click(rtsDone);
  const [item] = page.sent()[0].payload.items;
  assert.deepEqual([item.itemId, item.expectedQty, item.restockQty, item.targetBatchId], [9, 2, 1, 12]);
});

const safeLot = { id: 12, batch_code: 'LOT-OK', is_active: true, current_qty: 0, expired_date: null };

for (const [label, changes, warning] of [
  ['negative', { current_qty: '-3' }, /saldo negatif/i],
  ['expired', { expired_date: '2020-01-31' }, /kedaluwarsa/i],
  ['inactive', { is_active: false }, /nonaktif/i],
] as const) {
  test('RTS requires a manual choice for a single ' + label + ' batch, then displays its warning', async t => {
    const page = await openRts(t, { productBatches: async () => [{ ...safeLot, ...changes }] });
    await page.click(rtsDone);
    assert.equal(page.sent().length, 0);
    assert.match(page.content(), /Pilih batch tujuan/);
    await page.selectOption('LOT-OK', '12');
    assert.match(page.content(), /Cocokkan.*fisik/i);
    const [alert] = page.renderer.root.findAllByProps({ role: 'alert' });
    assert.ok(alert);
    assert.match(text(alert), warning);
    if (label === 'negative') assert.match(text(alert), /masih negatif/);
    if (label === 'inactive') assert.match(text(alert), /mengaktifkan kembali/);
    await page.toggle();
    await page.toggle();
    await page.click(rtsDone);
    assert.equal(page.sent()[0].payload.items[0].targetBatchId, 12);
  });
}

test('RTS does not silently choose between active lots, even if only one looks safe', async t => {
  for (const qty of [2, -2]) {
    const page = await openRts(t, { productBatches: async () => [
      { ...safeLot, id: 11, batch_code: 'FIRST', current_qty: qty }, safeLot,
    ] });
    await page.click(rtsDone);
    assert.equal(page.sent().length, 0);
    assert.match(page.content(), /beberapa batch aktif/i);
    await page.selectOption('LOT-OK', '12');
    await page.click(rtsDone);
    assert.equal(page.sent()[0].payload.items[0].targetBatchId, 12);
  }
});

test('RTS treats a risky saved WIP allocation as unconfirmed even with cached options', async t => {
  const page = await openRts(t, {
    queue: savedRtsAllocation(32),
    productBatches: async id => id === 30
      ? [{ ...safeLot, id: 32, batch_code: 'WIP-OLD', current_qty: -1, is_active: false, expired_date: '2020-01-31' }]
      : [safeLot],
  });
  await page.click(rtsDone);
  assert.equal(page.sent().length, 0);
  await page.selectOption('WIP-OLD', '32');
  assert.match(page.content(), /saldo negatif/i);
  assert.match(page.content(), /kedaluwarsa/i);
  assert.match(page.content(), /nonaktif/i);
  await page.selectOption('Film A', '40');
  await page.selectOption('Sachet A', '30');
  await page.click(rtsDone);
  assert.equal(page.sent().length, 0);
  await page.selectOption('WIP-OLD', '32');
  await page.click(rtsDone);
  assert.equal(page.sent()[0].payload.items[0].allocations[0].targetBatchId, 32);
});

test('RTS only preselects a single safe active lot and permits zero without choosing a lot', async t => {
  const page = await openRts(t, { productBatches: async () => [safeLot] });
  await page.click(rtsDone);
  assert.equal(page.sent()[0].payload.items[0].targetBatchId, 12);
  const loss = await openRts(t, { productBatches: async () => [{ ...safeLot, current_qty: -3 }] });
  await loss.change('number', '0');
  await loss.click(rtsDone);
  assert.equal(loss.sent()[0].payload.items[0].targetBatchId, null);
});

test('RTS compares expiry at midnight in Jakarta and never picks lots with incomplete data', () => {
  const lot = { ...safeLot, expired_date: '2026-12-15' };
  assert.deepEqual(rtsBatchWarnings(lot, formatJakartaDateValue('2026-12-15T16:59:59Z')), []);
  assert.deepEqual(rtsBatchWarnings(lot, formatJakartaDateValue('2026-12-15T17:00:00Z')), ['kedaluwarsa']);
  for (const patch of [{ current_qty: null }, { current_qty: '' }, { expired_date: '2099-02-29' }, { batch_code: '  ' }]) {
    assert.equal(automaticRtsBatchId([{ ...safeLot, ...patch }]), null);
  }
  assert.equal(automaticRtsBatchId([safeLot], 99), null);
});

test('RTS rechecks the active lot count at submit and keeps the operator quantity', async t => {
  let reads = 0;
  const page = await openRts(t, { productBatches: async () => ++reads === 1 ? [safeLot] :
    [safeLot, { ...safeLot, id: 13, batch_code: 'NEW' }] });
  await page.change('number', '1');
  await page.click(rtsDone);
  assert.match(page.content(), /Data batch berubah/);
  assert.equal(page.sent().length, 0);
  await page.selectOption('NEW', '13');
  await page.click(rtsDone);
  const [item] = page.sent()[0].payload.items;
  assert.deepEqual([item.targetBatchId, item.restockQty], [13, 1]);
  assert.ok(!('batchReview' in item));
});

test('RTS rechecks a manually chosen WIP lot when its risk changes', async t => {
  let reads = 0;
  const page = await openRts(t, { productBatches: async id => id === 30
    ? [{ ...safeLot, id: 32, batch_code: 'WIP-X', current_qty: ++reads === 1 ? 1 : -1 }] : [safeLot] });
  await page.click(rtsSplit);
  await page.selectOption('Sachet A', '30');
  await page.selectOption('WIP-X', '32');
  await page.change('number', '1');
  await page.click(rtsDone);
  assert.match(page.content(), /Data batch berubah/);
  assert.equal(page.sent().length, 0);
  await page.selectOption('WIP-X', '32');
  assert.match(page.content(), /saldo negatif/);
  await page.click(rtsDone);
  assert.deepEqual(page.sent()[0].payload.items[0].allocations,
    [{ targetProductId: 30, targetBatchId: 32, quantity: 1, notes: '' }]);
});

test('RTS refuses to save on batch refresh failure and accepts one retry despite duplicate clicks', async t => {
  let reads = 0;
  const page = await openRts(t, { productBatches: async () => {
    if (++reads === 2) throw new Error('offline');
    return [safeLot];
  } });
  await page.click(rtsDone);
  assert.match(page.content(), /Gagal memeriksa ulang batch/);
  assert.equal(page.sent().length, 0);
  const save = page.button(rtsDone).props.onClick;
  await act(async () => { await Promise.all([save(), save()]); });
  assert.equal(page.sent().length, 1);
  assert.equal(reads, 3);
});

test('RTS checks all distinct receipt products in one action and skips zero receipts', async t => {
  const page = await openRts(t, { queue: async () => ({
    pendingCount: 1, pendingQty: 4, completedCount: 0, next: null,
    rows: [{ id: 8, status: 'pending', order_id: 'RTS-8', expected_total_qty: 4,
      items: [10, 20, 10, 30].map((id, i) => ({ id: 80 + i, warehouse_product_id: id,
        expected_qty: 1, restock_qty: id === 30 ? 0 : 1, warehouse_products: auditProducts[0] })) }],
  }) });
  await page.click(rtsDone);
  assert.equal(page.sent().length, 1);
  assert.deepEqual(page.requests.filter(r => r.action === 'rtsBatches').map(r => r.ids), [[10, 20, 30], [10, 20]]);
});

for (const change of [{ batch_code: 'NEW' }, { expired_date: '2099-12-01' }, { current_qty: -1 }]) {
  test('RTS keeps each order tied to its original lot after another order refreshes ' + Object.keys(change)[0], async t => {
    let reads = 0;
    const page = await openRts(t, {
      queue: async () => ({
        pendingCount: 2, pendingQty: 4, completedCount: 0, next: null,
        rows: [8, 9].map(id => ({ id, status: 'pending', order_id: 'RTS-' + id, expected_total_qty: 2,
          items: [{ id: id * 10, warehouse_product_id: 10, expected_qty: 2, warehouse_products: auditProducts[0] }] })),
      }),
      productBatches: async () => [++reads === 1 ? safeLot : { ...safeLot, ...change }],
    });
    await page.change('number', '1');
    const show = async (id: number) => {
      const header = page.renderer.root.findAllByType('button').find((n: unknown) => text(n).includes('RTS-' + id));
      assert.ok(header);
      await act(async () => header.props.onClick());
    };
    await show(9);
    await page.click(rtsDone);
    await show(8);
    assert.equal(page.renderer.root.findByType('select').props.value, '');
    await page.click(rtsDone);
    assert.equal(page.sent().length, 0);
    await page.selectOption(change.batch_code ?? 'LOT-OK', '12');
    await page.click(rtsDone);
    assert.equal(page.sent()[0].payload.items[0].restockQty, 1);
  });
}

for (const status of ['completed', 'cancelled']) {
  test('RTS ' + status + ' displays historical allocations without offering edits or retry', async t => {
    const page = await openRts(t, { queue: async () => ({
      pendingCount: 0, pendingQty: 0, completedCount: 1, next: null,
      rows: [{ id: 8, status, order_id: 'RTS-8', expected_total_qty: 2,
        items: [{ id: 9, warehouse_product_id: 10, expected_qty: 2, warehouse_products: auditProducts[0],
          restock_qty: 1, damaged_qty: 1, return_mode: 'decompose', notes: 'Verified earlier',
          allocations: [{ warehouse_product_id: 30, warehouse_product_name: 'Sachet lama',
            quantity: 1, target_batch_id: 32, target_batch_code_snapshot: 'LOT-HISTORY', notes: 'Saved note' }] }] }],
    }) });
    assert.match(page.content(), /Sachet lama.*LOT-HISTORY.*Saved note/);
    assert.doesNotMatch(page.content(), /Selesaikan Verifikasi RTS|Sync Ulang RTS|Tambah Alokasi/);
    assert.equal(page.renderer.root.findAllByType('select').length, 0);
    assert.equal(page.sent().length, 0);
  });
}

test('RTS mapping permission is independent of stock receipt permission on an order with no items', async t => {
  const queue = async () => ({
    pendingCount: 1, pendingQty: 0, completedCount: 0, next: null,
    rows: [{ id: 8, status: 'pending', order_id: 'RTS-8', items: [] }],
  });
  const stock = await openRts(t, { queue, can: key => key === 'wh:stock_masuk' });
  assert.match(stock.content(), /belum bisa dibentuk/);
  assert.doesNotMatch(stock.content(), /Sync Ulang RTS|Selesaikan Verifikasi RTS/);
  const mapping = await openRts(t, {
    queue, can: key => key === 'wh:mapping_sync',
    rtsResync: async () => ({ action: 'partial', problem_detail: 'Mapping belum lengkap' }),
  });
  await mapping.click('Sync Ulang RTS');
  assert.match(mapping.content(), /Mapping belum lengkap/);
  assert.doesNotMatch(mapping.content(), /Selesaikan Verifikasi RTS/);
  assert.equal(mapping.sent().length, 0);
});

test('RTS remount clears previous draft quantities, batch choices and errors after leaving the tab', async t => {
  const page = await openRts(t);
  await page.change('number', '1');
  await page.selectOption('AKTIF-10', '');
  await page.click(rtsDone);
  assert.match(page.content(), /Pilih batch tujuan untuk/);
  await page.click('Daily Summary');
  await page.click('Verifikasi RTS');
  assert.doesNotMatch(page.content(), /Selesaikan Verifikasi RTS|Pilih batch tujuan untuk/);
  const header = page.renderer.root.findAllByType('button').find((n: unknown) => text(n).includes('RTS-8'));
  assert.ok(header);
  await act(async () => header.props.onClick());
  await page.click(rtsDone);
  const [item] = page.sent()[0].payload.items;
  assert.deepEqual([item.restockQty, item.targetBatchId], [2, 12]);
});

const dailyRow = (name: string, entity = 'RLB') => ({
  product_id: 1, product_name: name, category: 'fg', entity,
  total_in: 10, total_out: -4, total_adjust: -1, net_change: 5,
});
const dailyIssue = (order_id: string, problem = 'unknown') => ({
  order_id, problem, business_code: 'RTI', product_lines: [{ product_name: 'Teh', quantity: 2 }], problem_detail: problem,
});
function dailyQueue(offset = 0) {
  return {
    rows: [dailyIssue('ORDER-' + offset), dailyIssue('NEED-MAP', 'no_product_mapping')],
    offset, limit: 100, hasMore: !offset, totalCount: 102,
  };
}
const logButton = '▼Deduction Summary (muat saat dibuka)';

test('Daily Summary keeps pre-go-live history read-only and filters signed movement totals on the cutoff day', async t => {
  const dates: string[] = [];
  const page = await mount(t, {
    daily: async date => { dates.push(date); return [dailyRow('Alpha'), { ...dailyRow('Beta', 'JHN'), product_id: 2 }]; },
    alerts: async date => { dates.push(date); return dailyQueue(); },
    log: async date => ({ rows: [], totalUniqueOrders: 0, date }),
  });
  await page.change('date', '2020-04-20');
  assert.match(page.content(), /Shipment Pra-Go-Live/);
  assert.doesNotMatch(page.content(), /Guardrail Deduction|Repair Semua|ORDER-0|Alpha/);
  assert.ok(!dates.includes('2020-04-20'));
  await page.click(logButton);
  assert.match(page.content(), /Tidak ada deduction tercatat/);
  await page.change('date', '2020-04-21');
  assert.match(page.content(), /hanya menghitung ledger setelah go-live/);
  assert.match(page.content(), /TOTAL \(2 produk\)\+20-8-2\+10/);
  await page.click('JHN (1)');
  assert.doesNotMatch(page.content(), /Alpha/);
  assert.match(page.content(), /Beta.*TOTAL \(1 produk\)\+10-4-1\+5/);
  await page.click('JHN (1)');
  await page.change('date', '2020-04-22');
  assert.doesNotMatch(page.content(), /hanya menghitung ledger/);
  assert.match(page.content(), /Alpha.*Beta/);
});

test('Daily Summary pending activation never requests movements or a repair queue', async t => {
  let reads = 0;
  const page = await mount(t, { state: { goLiveAt: null },
    daily: async () => { reads++; return []; }, alerts: async () => { reads++; return dailyQueue(); } });
  await page.change('date', '2020-04-21');
  assert.equal(reads, 0);
  assert.match(page.content(), /Hari Stock Opname/);
  assert.doesNotMatch(page.content(), /Repair Semua|Guardrail Deduction/);
});

test('Daily Summary pages by 100, resets on date change and hides all repair actions without mapping permission', async t => {
  const calls: number[] = [];
  const page = await mount(t, { can: key => key !== 'wh:mapping_sync', alerts: async (_date, options) => {
    assert.equal(options.limit, 100);
    calls.push(options.offset);
    return dailyQueue(options.offset);
  } });
  assert.match(page.content(), /Read only/);
  assert.doesNotMatch(page.content(), /Repair Semua|Benahi Item Mapping/);
  await page.click('Berikutnya');
  assert.match(page.content(), /Menampilkan 101-102 dari 102.*ORDER-100/);
  assert.equal(page.button('Berikutnya').props.disabled, true);
  await page.click('Sebelumnya');
  await page.click('Berikutnya');
  await page.change('date', '2020-04-22');
  assert.deepEqual(calls, [0, 100, 0, 100, 0]);
  assert.equal(page.button('Sebelumnya').props.disabled, true);
});

test('Daily Summary only offers sync on eligible rows and reloads the current page on success', async t => {
  const calls: number[] = [];
  const page = await mount(t, {
    alerts: async (_date, options) => { calls.push(options.offset); return dailyQueue(options.offset); },
    sync: async id => { assert.equal(id, 'ORDER-100'); return { deducted: 1 }; },
  });
  await page.click('Berikutnya');
  assert.match(page.content(), /Repair Semua Order Tanggal Ini.*Benahi Item Mapping/);
  await page.click('Sync');
  assert.deepEqual(calls, [0, 100, 100]);
  assert.doesNotMatch(page.content(), /ORDER-100/);
});

test('Daily Summary opens the deduction log lazily, sorts by entity and keeps unique order totals', async t => {
  const reads: string[] = [];
  const page = await mount(t, { log: async date => {
    reads.push(date);
    return { rows: ['RLB', 'JHN'].map(entity => ({
      scalev_product: 'Tea-' + entity, warehouse_product: 'Tea', entity, total_qty: 2, order_count: 1, business_codes: 'RTI',
    })), totalUniqueOrders: 1 };
  } });
  assert.equal(reads.length, 0);
  await page.click(logButton);
  assert.match(page.content(), /1 orders, 2 produk.*Tea-JHN.*Tea-RLB/);
  await page.click('▼Deduction Summary (1 orders, 2 produk)');
  await page.click('▼Deduction Summary (1 orders, 2 produk)');
  assert.equal(reads.length, 1);
});

test('Daily Summary ignores the previous date when a slow movement read finishes last', async t => {
  let finish!: (rows: unknown[]) => void;
  const page = await mount(t, { daily: async date => date === '2020-04-22'
    ? new Promise(resolve => { finish = resolve; }) : [dailyRow('NEW-DATE')] });
  await page.change('date', '2020-04-22');
  await page.change('date', '2020-04-23');
  await act(async () => finish([dailyRow('OLD-DATE')]));
  assert.match(page.content(), /NEW-DATE/);
  assert.doesNotMatch(page.content(), /OLD-DATE/);
});

test('Daily Summary leaves a failed queue visible until an explicit retry', async t => {
  let reads = 0;
  const page = await mount(t, { alerts: async () => {
    if (++reads === 1) throw new Error('Queue unavailable');
    return dailyQueue();
  } });
  assert.equal(reads, 1);
  assert.match(page.content(), /Queue unavailable/);
  assert.doesNotMatch(page.content(), /Queue sedang dimuat otomatis/);
  await page.click('Muat Queue');
  assert.equal(reads, 2);
  assert.match(page.content(), /ORDER-0/);
});

test('Daily Summary does not report zero movements if the read failed', async t => {
  const page = await mount(t, { daily: async () => { throw new Error('Movement unavailable'); } });
  assert.match(page.content(), /Movement unavailable/);
  assert.doesNotMatch(page.content(), /Tidak ada pergerakan|Semua \(0\)/);
});

test('Daily Summary discards late queue and deduction log responses after a date change', async t => {
  let finishQueue!: (result: unknown) => void;
  let finishLog!: (result: unknown) => void;
  const page = await mount(t, {
    alerts: async date => date === '2020-04-22'
      ? new Promise(resolve => { finishQueue = resolve; }) : dailyQueue(),
    log: async date => date === '2020-04-22'
      ? new Promise(resolve => { finishLog = resolve; }) : { rows: [], totalUniqueOrders: 0 },
  });
  await page.change('date', '2020-04-22');
  let pending!: Promise<void>;
  await act(async () => { pending = page.button(logButton).props.onClick(); });
  await page.change('date', '2020-04-23');
  await page.click(logButton);
  await act(async () => {
    finishQueue(dailyQueue(100));
    finishLog({ rows: [], totalUniqueOrders: 81 });
    await pending;
  });
  assert.match(page.content(), /ORDER-0.*0 orders, 0 produk/);
  assert.doesNotMatch(page.content(), /ORDER-100|81 orders/);
});

test('Daily Summary confirms the original repair date and keeps bulk repair locked across date changes', async t => {
  const requests: unknown[] = [];
  let approve = false;
  let complete!: (response: Response) => void;
  const page = await mount(t, {
    alerts: async () => dailyQueue(),
    confirmRepair: () => approve,
    repair: async (url, init) => {
      requests.push([url, init.method, JSON.parse(String(init.body))]);
      return new Promise(resolve => { complete = resolve; });
    },
  });
  const label = 'Repair Semua Order Tanggal Ini';
  await page.change('date', '2020-04-22');
  await page.click(label);
  assert.deepEqual(requests, []);
  approve = true;
  let pending!: Promise<void>;
  await act(async () => { pending = page.button(label).props.onClick(); });
  await page.change('date', '2020-04-23');
  assert.equal(page.button('Repair Berjalan...').props.disabled, true);
  await act(async () => {
    complete(Response.json({ checked: 19 }));
    await pending;
  });
  assert.equal(page.button(label).props.disabled, false);
  assert.deepEqual(requests, [['/api/warehouse-deduction-repair', 'POST', { date: '2020-04-22' }]]);
});

for (const mode of ['single', 'bulk'] as const) {
  test(`Daily Summary keeps ${mode} locked and reloads the live queue and log after leaving and returning to a date`, async t => {
    let finish!: () => void;
    let calls = 0;
    let committed = false;
    const waitForCommit = async () => {
      calls++;
      await new Promise<void>(resolve => { finish = resolve; });
      committed = true;
    };
    const page = await mount(t, {
      alerts: async () => committed ? { ...dailyQueue(), rows: [], totalCount: 0, hasMore: false } : dailyQueue(),
      log: async () => ({ rows: [], totalUniqueOrders: committed ? 7 : 0 }),
      sync: async () => { await waitForCommit(); return { deducted: 1 }; },
      confirmRepair: () => true,
      repair: async () => { await waitForCommit(); return Response.json({ checked: 1 }); },
    });
    await page.change('date', '2020-04-22');
    const bulk = 'Repair Semua Order Tanggal Ini';
    const start = page.button(mode === 'single' ? 'Sync' : bulk).props.onClick;
    let pending!: Promise<void>;
    await act(async () => { pending = start(); });
    await page.change('date', '2020-04-23');
    await page.change('date', '2020-04-22');
    await page.click(logButton);
    assert.match(page.content(), /0 orders, 0 produk/);
    assert.equal(page.button(mode === 'single' ? '...' : 'Sync').props.disabled, true);
    assert.equal(page.button(mode === 'single' ? bulk : 'Repair Berjalan...').props.disabled, true);
    await act(async () => { await start(); });
    assert.equal(calls, 1);
    await act(async () => { finish(); await pending; });
    assert.equal(page.button(bulk).props.disabled, false);
    assert.doesNotMatch(page.content(), /ORDER-0/);
    assert.match(page.content(), /7 orders, 0 produk/);
  });
}

test('Daily Summary shows all entities when the selected entity is absent on the next date', async t => {
  const page = await mount(t, { daily: async date => date === '2020-04-23'
    ? [dailyRow('Beta', 'JHN')] : [dailyRow('Alpha')] });
  await page.change('date', '2020-04-22');
  await page.click('RLB (1)');
  await page.change('date', '2020-04-23');
  assert.match(page.content(), /Beta.*TOTAL \(1 produk\)/);
  assert.doesNotMatch(page.content(), /Tidak ada pergerakan/);
});

test('Daily Summary returns to the first page when sync empties the last page', async t => {
  const calls: number[] = [];
  let done = false;
  const page = await mount(t, {
    alerts: async (_date, { offset }) => {
      calls.push(offset);
      if (!done) return dailyQueue(offset);
      return { ...dailyQueue(offset), rows: offset ? [] : [dailyIssue('REMAINING')], totalCount: offset ? 0 : 1, hasMore: false };
    },
    sync: async () => { done = true; return { deducted: 1 }; },
  });
  await page.click('Berikutnya');
  await page.click('Sync');
  assert.deepEqual(calls, [0, 100, 100, 0]);
  assert.match(page.content(), /REMAINING/);
  assert.doesNotMatch(page.content(), /Tidak ada mismatch/);
});
