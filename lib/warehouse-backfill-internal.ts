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
  while (true) {
    const page = await readDailyQueuePage(svc, workspaceId, date, 500, offset);
    if (!page) {
      if (offset) throw new Error('Antrean berubah saat dibaca. Muat ulang sebelum sinkronisasi.');
      return null;
    }
    for (const row of page.rows) {
      const id = String(row.order_id || '').trim();
      if (id) ids.add(id);
    }
    if (!page.rows.length || !page.hasMore) return Array.from(ids);
    offset += page.rows.length;
  }
}

export async function loadBackfillOrders(
  svc: Service, workspaceId: string, date: string, isGoLiveDay: boolean,
  mode: 'legacy_attribution' | 'strict_mapping',
): Promise<ScalevOrderWarehouseSnapshot[]> {
  if (isGoLiveDay) return fetchScalevOrdersForDate(svc, date, workspaceId);
  const ids = mode === 'legacy_attribution' ? await backlogIds(svc, workspaceId, date) : null;
  const shippedOrders = () => svc.from('scalev_orders')
    .select('id, order_id, business_code, status, shipped_time, completed_time')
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
  const orders: ScalevOrderWarehouseSnapshot[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await shippedOrders().in('order_id', ids.slice(i, i + 200));
    if (error) throw error;
    orders.push(...(data || []));
  }
  return orders;
}
