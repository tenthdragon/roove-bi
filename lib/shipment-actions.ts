'use server';

import { requireDashboardTabAccess } from '@/lib/dashboard-access';
import { createServiceSupabase } from '@/lib/supabase-server';

export interface ShipmentChannelRow {
  sales_channel: string;
  completed_orders: number;
  completed_revenue: number;
  in_transit_orders: number;
  in_transit_revenue: number;
  returned_orders: number;
  returned_revenue: number;
  overdue_orders: number;
  overdue_revenue: number;
}

type ShipmentTotals = Omit<ShipmentChannelRow, 'sales_channel'>;
type ShipmentRpcRow = Record<keyof ShipmentTotals, number | string | null> & { sales_channel: string | null };
type ShipmentOrder = {
  id: string;
  shipped_time: string;
  completed_time: string | null;
  status: string;
};
type ShipmentLine = {
  id: string;
  scalev_order_id: string;
  sales_channel: string | null;
  product_price_bt: number | null;
  discount_bt: number | null;
};
type Supabase = ReturnType<typeof createServiceSupabase>;

const returnStatuses = ['canceled', 'cancelled', 'failed', 'returned', 'rts', 'shipped_rts'];
const orderPageSize = 500;
const linePageSize = 1000;

export async function fetchShipmentStatus(from: string, to: string): Promise<ShipmentChannelRow[]> {
  const { workspaceId } = await requireDashboardTabAccess('channels', 'Sales Channel');
  const svc = createServiceSupabase();
  const { data, error } = await svc.rpc('get_workspace_shipment_status', {
    p_workspace_id: workspaceId,
    p_from: from,
    p_to: to,
  });

  if (error) {
    console.error('[ShipmentStatus] RPC failed, trying fallback:', error.message);
    return fetchShipmentStatusFallback(svc, workspaceId, from, to);
  }

  const rows: ShipmentRpcRow[] = data ?? [];
  return rows.map(row => ({
    sales_channel: row.sales_channel || 'Unknown',
    completed_orders: Number(row.completed_orders) || 0,
    completed_revenue: Number(row.completed_revenue) || 0,
    in_transit_orders: Number(row.in_transit_orders) || 0,
    in_transit_revenue: Number(row.in_transit_revenue) || 0,
    returned_orders: Number(row.returned_orders) || 0,
    returned_revenue: Number(row.returned_revenue) || 0,
    overdue_orders: Number(row.overdue_orders) || 0,
    overdue_revenue: Number(row.overdue_revenue) || 0,
  }));
}

async function fetchShipmentStatusFallback(svc: Supabase, workspaceId: string, from: string, to: string) {
  // Send date-only bounds so Postgres interprets midnight as it does in the RPC.
  const nextDay = new Date(`${to}T00:00:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const toExclusive = nextDay.toISOString().slice(0, 10);
  const totalsByChannel = new Map<string, ShipmentTotals>();
  const countedOrders = new Set<string>();

  for (const overdue of [false, true]) {
    const excludedStatuses = overdue ? ['deleted', ...returnStatuses] : ['deleted'];
    let cursor: ShipmentOrder | undefined;
    for (;;) {
      let query = svc.from('scalev_orders')
        .select('id::text, shipped_time, completed_time, status')
        .eq('workspace_id', workspaceId)
        .lt('shipped_time', overdue ? from : toExclusive)
        .not('status', 'in', `(${excludedStatuses.join(',')})`);
      if (overdue) {
        query = query.is('completed_time', null);
        if (cursor) query = query.gt('id', cursor.id);
      } else {
        query = query.gte('shipped_time', cursor?.shipped_time ?? from).order('shipped_time');
        if (cursor) {
          // Keep the database timestamp precision and use the bigint ID to break ties.
          query = query.or(`shipped_time.gt.${cursor.shipped_time},and(shipped_time.eq.${cursor.shipped_time},id.gt.${cursor.id})`);
        }
      }
      const { data: orders, error } = await query.order('id').limit(orderPageSize)
        .overrideTypes<ShipmentOrder[], { merge: false }>();
      if (error) throw new Error('Gagal memuat pesanan untuk Shipment Status.', { cause: error });
      if (!orders.length) break;

      const linesByOrder = await fetchShipmentLineRevenue(svc, workspaceId, orders.map(order => order.id));
      for (const order of orders) {
        // A sync can move a shipment after the cursor while pages are being read.
        if (countedOrders.has(order.id)) continue;
        countedOrders.add(order.id);
        const status = overdue ? 'overdue' : returnStatuses.includes(order.status) ? 'returned'
          : order.completed_time === null ? 'in_transit' : 'completed';
        const revenues = linesByOrder.get(order.id) ?? [[null, 0] as const];
        for (const [channel, revenue] of revenues) {
          // The RPC counts each order once per distinct line channel, including null.
          const channelKey = channel ?? 'Unknown';
          let totals = totalsByChannel.get(channelKey);
          if (!totals) {
            totals = {
              completed_orders: 0, completed_revenue: 0,
              in_transit_orders: 0, in_transit_revenue: 0,
              returned_orders: 0, returned_revenue: 0,
              overdue_orders: 0, overdue_revenue: 0,
            };
            totalsByChannel.set(channelKey, totals);
          }
          totals[`${status}_orders`]++;
          totals[`${status}_revenue`] += revenue;
        }
      }
      // Keep paging even after a short page, which can be caused by the API's row cap.
      cursor = orders[orders.length - 1];
    }
  }

  return [...totalsByChannel].map(([channel, totals]) => ({
    ...totals,
    sales_channel: channel || 'Unknown',
    completed_revenue: totals.completed_revenue / 100,
    in_transit_revenue: totals.in_transit_revenue / 100,
    returned_revenue: totals.returned_revenue / 100,
    overdue_revenue: totals.overdue_revenue / 100,
  }));
}

async function fetchShipmentLineRevenue(svc: Supabase, workspaceId: string, orderIds: string[]) {
  const linesByOrder = new Map<string, Map<string | null, number>>();
  let cursor: string | undefined;
  for (;;) {
    let query = svc.from('scalev_order_lines')
      .select('id::text, scalev_order_id::text, sales_channel, product_price_bt, discount_bt')
      .eq('workspace_id', workspaceId)
      .in('scalev_order_id', orderIds);
    if (cursor !== undefined) query = query.gt('id', cursor);
    const { data: lines, error } = await query.order('id').limit(linePageSize)
      .overrideTypes<ShipmentLine[], { merge: false }>();
    if (error) throw new Error('Gagal memuat rincian produk untuk Shipment Status.', { cause: error });
    if (!lines.length) return linesByOrder;

    for (const line of lines) {
      let revenues = linesByOrder.get(line.scalev_order_id);
      if (!revenues) {
        revenues = new Map();
        linesByOrder.set(line.scalev_order_id, revenues);
      }
      // Match SUM(price - discount), which skips null expressions and retains negative values.
      const revenue = line.product_price_bt === null || line.discount_bt === null ? 0
        : Math.round(line.product_price_bt * 100) - Math.round(line.discount_bt * 100);
      revenues.set(line.sales_channel, (revenues.get(line.sales_channel) ?? 0) + revenue);
    }
    cursor = lines[lines.length - 1].id;
  }
}
