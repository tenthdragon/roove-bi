import type { createServiceSupabase } from './supabase-server';
import {
  fetchScalevOrdersForDate, readDailyQueuePage, type ScalevOrderWarehouseSnapshot,
} from './warehouse-daily-orders-internal';

type Service = ReturnType<typeof createServiceSupabase>;

// Collect the complete queue before mutating it so a shrinking page cannot
// skip later orders. An empty queue is authoritative, unlike a missing RPC.
async function backlogIds(svc: Service, workspaceId: string, date: string) {
  const ids = new Set<string>();
  let offset = 0;
  let expected: number | undefined;
  while (true) {
    const page = await readDailyQueuePage(svc, workspaceId, date, 500, offset);
    if (!page) {
      if (offset) throw new Error('Antrean berubah saat dibaca. Muat ulang sebelum sinkronisasi.');
      return null;
    }
    expected ??= page.totalCount;
    if (!Number.isSafeInteger(expected) || page.totalCount !== expected ||
        page.rows.length !== Math.min(500, expected - offset)) {
      throw new Error('Antrean berubah atau tidak lengkap. Muat ulang sebelum sinkronisasi.');
    }
    const current = new Set<string>();
    for (const row of page.rows) {
      const id = String(row.order_id || '').trim();
      if (!id || ids.has(id)) throw new Error('Antrean berubah saat dibaca. Muat ulang sebelum sinkronisasi.');
      current.add(id);
    }
    for (const id of current) ids.add(id);
    if (!page.hasMore) return Array.from(ids);
    offset += page.rows.length;
  }
}

export async function loadBackfillOrders(
  svc: Service, workspaceId: string, date: string, isGoLiveDay: boolean,
  mode: 'legacy_attribution' | 'strict_mapping',
): Promise<ScalevOrderWarehouseSnapshot[]> {
  if (isGoLiveDay) return fetchScalevOrdersForDate(svc, date, workspaceId);
  const ids = mode === 'legacy_attribution' ? await backlogIds(svc, workspaceId, date) : null;
  const shippedOrders = (count?: 'exact') => svc.from('scalev_orders')
    .select('id, order_id, business_code, status, shipped_time, completed_time', { count })
    .eq('workspace_id', workspaceId)
    .in('status', ['shipped', 'completed']);
  if (ids === null) {
    const { data, error } = await shippedOrders()
      .gte('shipped_time', `${date}T00:00:00+07:00`)
      .lt('shipped_time', `${date}T23:59:59.999+07:00`)
      .limit(5000);
    if (error) throw error;
    return data || [];
  }
  // The queue can return the seller's code instead of the order's business code.
  // Match its Jakarta day and refuse ambiguity before the caller posts any order.
  const start = new Date(`${date}T00:00:00+07:00`);
  const end = new Date(start.getTime() + 86_400_000);
  const orders: ScalevOrderWarehouseSnapshot[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error, count } = await shippedOrders('exact')
      .gte('shipped_time', start.toISOString())
      .lt('shipped_time', end.toISOString())
      .in('order_id', ids.slice(i, i + 200));
    if (error) throw error;
    if (!data || count !== data.length) {
      throw new Error('Hasil pencarian pesanan tidak lengkap. Sinkronisasi dibatalkan.');
    }
    for (const order of data) {
      if (seen.has(order.order_id)) {
        throw new Error(`Nomor ${order.order_id} cocok dengan lebih dari satu pesanan pada tanggal ini. Periksa bisnis sebelum sinkronisasi.`);
      }
      seen.add(order.order_id);
      orders.push(order);
    }
  }
  if (ids.some(id => !seen.has(id))) {
    throw new Error('Hasil pencarian pesanan tidak lengkap. Sinkronisasi dibatalkan.');
  }
  return orders;
}
