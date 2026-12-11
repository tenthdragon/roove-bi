import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';

const source = readFileSync(new URL('../lib/shipment-actions.ts', import.meta.url), 'utf8');
const { outputText } = transpileModule(source, {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
});

const workspaceId = 'workspace-a';
const from = '2026-12-01';
const to = '2026-12-31';

function loadAction(fetcher: typeof fetch, accessError?: Error) {
  const client = createClient('https://shipment.test', 'test-key', {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: fetcher },
  });
  const exports: Partial<typeof import('../lib/shipment-actions')> = {};
  const dependencies = {
    '@/lib/dashboard-access': {
      async requireDashboardTabAccess(tab: string, label: string) {
        assert.equal(tab, 'channels');
        assert.equal(label, 'Sales Channel');
        if (accessError) throw accessError;
        return { workspaceId };
      },
    },
    '@/lib/supabase-server': { createServiceSupabase: () => client },
  };
  new Function('require', 'exports', outputText)((id: keyof typeof dependencies) => {
    assert.ok(id in dependencies, `Unexpected dependency ${id}`);
    return dependencies[id];
  }, exports);
  return exports.fetchShipmentStatus!;
}

function checkRpcRequest(url: URL, options?: RequestInit) {
  assert.equal(url.pathname, '/rest/v1/rpc/get_workspace_shipment_status');
  assert.deepEqual(JSON.parse(String(options?.body)), {
    p_workspace_id: workspaceId, p_from: from, p_to: to,
  });
}

function order(id: number, shippedTime: string, status = 'shipped', completedTime: string | null = null) {
  return { id: String(id), shipped_time: shippedTime, status, completed_time: completedTime };
}

const sharedTimestamp = '2026-12-01T00:00:00.000123+00:00';
const orders = [
  order(1, sharedTimestamp, 'completed', '2026-12-02T00:00:00Z'),
  order(2, '2026-12-31T23:59:59.900Z'),
  order(3, sharedTimestamp, 'shipped_rts'),
  order(4, '2026-11-28T00:00:00Z'),
  order(5, '2026-11-30T00:00:00Z', 'cancelled'),
  order(6, '2026-11-30T00:00:00Z', 'completed', '2026-12-02T00:00:00Z'),
  order(7, '2027-01-01T00:00:00Z'),
  order(8, '2026-12-04T00:00:00Z', 'deleted'),
  order(9, sharedTimestamp),
];

function line(id: number, orderId: number, channel: string | null, price: number | null, discount: number | null) {
  return { id: String(id), scalev_order_id: String(orderId), sales_channel: channel, product_price_bt: price, discount_bt: discount };
}

const lines = [
  ...Array.from({ length: 1001 }, (_, index) => line(index + 1, 1, 'Shopee', 2, 0.20)),
  line(1002, 1, 'TikTok Shop', 80, 0),
  line(1003, 2, 'Shopee', 90.10, 0.30),
  line(1004, 2, 'Shopee', 500, null),
  line(1005, 2, null, 3, 0),
  line(1006, 2, 'Unknown', 6, 0),
  line(1007, 3, 'TikTok Shop', 20, 50),
  line(1008, 9, 'TikTok Shop', 12, 2),
];

function fallbackFetch(options?: { failPage?: 'lines' | 'overdue'; moveShipment?: boolean }) {
  const requests: URL[] = [];
  let currentCursor: (typeof orders)[number] | undefined;
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.pathname.includes('/rpc/')) {
      checkRpcRequest(url, init);
      return Response.json({ code: '57014', message: 'statement timeout' }, { status: 400 });
    }

    const params = url.searchParams;
    const cursor = params.has('id') ? Number(params.get('id')!.slice(3)) : 0;
    assert.equal(params.get('workspace_id'), `eq.${workspaceId}`);
    if (url.pathname === '/rest/v1/scalev_orders') {
      const overdue = params.has('completed_time');
      const bounds = overdue ? [`lt.${from}`] : ['lt.2027-01-01', `gte.${currentCursor?.shipped_time ?? from}`];
      assert.deepEqual(params.getAll('shipped_time'), bounds);
      assert.equal(params.get('status'), overdue ? 'not.in.(deleted,canceled,cancelled,failed,returned,rts,shipped_rts)' : 'not.in.(deleted)');
      const excluded = params.get('status')!.slice(8, -1).split(',');
      // Simulate PostgREST returning less than the requested page size.
      if (overdue) {
        assert.equal(params.get('order'), 'id.asc');
        assert.equal(params.get('or'), null);
        if (options?.failPage === 'overdue') return Response.json({ message: 'unavailable' }, { status: 400 });
        return Response.json(orders.filter(row => Number(row.id) > cursor && !excluded.includes(row.status) &&
          row.completed_time === null && row.shipped_time < from).slice(0, 2));
      }

      assert.equal(params.get('order'), 'shipped_time.asc,id.asc');
      assert.equal(params.get('id'), null);
      const last = currentCursor;
      const expected = last ? `(shipped_time.gt.${last.shipped_time},and(shipped_time.eq.${last.shipped_time},id.gt.${last.id}))` : null;
      assert.equal(params.get('or'), expected);
      const currentOrders = options?.moveShipment && last
        ? orders.map(row => row.id === '1' ? { ...row, shipped_time: '2026-12-15T00:00:00Z' } : row)
        : orders;
      const page = currentOrders.filter(row => !excluded.includes(row.status) && row.shipped_time >= from &&
        row.shipped_time < '2027-01-01' && (!last || row.shipped_time > last.shipped_time ||
          (row.shipped_time === last.shipped_time && Number(row.id) > Number(last.id))))
        .sort((a, b) => a.shipped_time.localeCompare(b.shipped_time) || Number(a.id) - Number(b.id)).slice(0, 2);
      currentCursor = page.at(-1);
      return Response.json(page);
    }

    assert.equal(url.pathname, '/rest/v1/scalev_order_lines');
    assert.equal(params.get('order'), 'id.asc');
    const orderIds = params.get('scalev_order_id')!.slice(4, -1).split(',');
    if (cursor > 0 && options?.failPage === 'lines') return Response.json({ message: 'unavailable' }, { status: 400 });
    return Response.json(lines.filter(row => orderIds.includes(row.scalev_order_id) && Number(row.id) > cursor).slice(0, 1000));
  };
  return { fetcher, requests };
}

test('checks Sales Channel access before querying shipment data', async () => {
  const action = loadAction(async () => assert.fail('Denied caller should not query Supabase'), new Error('denied'));
  await assert.rejects(action(from, to), /denied/);
});

test('uses the primary query when it succeeds, including an empty report', async () => {
  const row = {
    sales_channel: 'Shopee',
    completed_orders: '3', completed_revenue: '12.50',
    in_transit_orders: 0, in_transit_revenue: 0,
    returned_orders: 0, returned_revenue: 0,
    overdue_orders: 0, overdue_revenue: 0,
  };
  for (const data of [[row], []]) {
    const action = loadAction(async (input, options) => {
      checkRpcRequest(new URL(String(input)), options);
      return Response.json(data);
    });
    assert.deepEqual(await action(from, to), data.length ? [{ ...row, completed_orders: 3, completed_revenue: 12.5 }] : []);
  }
});

test('fallback pages across equal shipment timestamps and preserves signed channel totals', async () => {
  const { fetcher, requests } = fallbackFetch();
  const rows = await loadAction(fetcher)(from, to);
  assert.deepEqual(rows, [
    {
      sales_channel: 'Shopee',
      completed_orders: 1, completed_revenue: 1801.80,
      in_transit_orders: 1, in_transit_revenue: 89.80,
      returned_orders: 0, returned_revenue: 0,
      overdue_orders: 0, overdue_revenue: 0,
    },
    {
      sales_channel: 'TikTok Shop',
      completed_orders: 1, completed_revenue: 80,
      in_transit_orders: 1, in_transit_revenue: 10,
      returned_orders: 1, returned_revenue: -30,
      overdue_orders: 0, overdue_revenue: 0,
    },
    {
      sales_channel: 'Unknown',
      completed_orders: 0, completed_revenue: 0,
      in_transit_orders: 2, in_transit_revenue: 9,
      returned_orders: 0, returned_revenue: 0,
      overdue_orders: 1, overdue_revenue: 0,
    },
  ]);
  assert.ok(requests.some(url => url.pathname.endsWith('scalev_order_lines') && url.searchParams.get('id') === 'gt.1000'));
});

test('does not count a shipment twice if sync moves it past the cursor between pages', async () => {
  const before = await loadAction(fallbackFetch().fetcher)(from, to);
  const duringSync = await loadAction(fallbackFetch({ moveShipment: true }).fetcher)(from, to);
  assert.deepEqual(duringSync, before);
});

test('rejects the entire report when a product page or the overdue query fails', async () => {
  await assert.rejects(loadAction(fallbackFetch({ failPage: 'lines' }).fetcher)(from, to), /Gagal memuat rincian produk/);
  await assert.rejects(loadAction(fallbackFetch({ failPage: 'overdue' }).fetcher)(from, to), /Gagal memuat pesanan/);
});
