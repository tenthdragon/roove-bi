// Internal reads only. The calling server actions check Warehouse access and
// pass the authorized workspace. Do not expose the service client as an action.
import type { createServiceSupabase } from './supabase-server';
import { chunkArray, isMissingRpcFunctionError, isMissingScalevOrderIdColumnError, QUANTITY_EPSILON } from './warehouse-ledger-internal';

type Service = ReturnType<typeof createServiceSupabase>;
export interface ScalevOrderWarehouseSnapshot {
  id: number;
  order_id: string;
  business_code: string | null;
  business_name_raw?: string | null;
  origin_business_name_raw?: string | null;
  origin_raw?: string | null;
  seller_business_code?: string | null;
  origin_operator_business_code?: string | null;
  origin_registry_id?: number | null;
  raw_data?: unknown;
  status?: string | null;
  synced_at?: string | null;
  shipped_time?: string | null;
  completed_time?: string | null;
}

export interface ScalevOrderLineForWarehouse {
  product_name: string;
  quantity: number;
  variant_sku?: string | null;
  item_name_raw?: string | null;
  item_owner_raw?: string | null;
  stock_owner_business_code?: string | null;
}

export interface WarehouseUndeductedOrderIssue {
  order_id: string;
  business_code: string | null;
  product_lines: ScalevOrderLineForWarehouse[];
  problem: string;
  problem_detail: string;
}

export interface WarehouseUndeductedOrdersResult {
  rows: WarehouseUndeductedOrderIssue[];
  totalCount: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

interface OutstandingRow {
  scalev_order_id?: number | null;
  reference_id: string;
  warehouse_product_id: number;
  quantity: number | string;
}

export async function fetchScalevOrdersForDate(
  svc: ReturnType<typeof createServiceSupabase>,
  date: string,
  workspaceId: string,
) {
  const dayStart = `${date}T00:00:00+07:00`;
  const dayEnd = `${date}T23:59:59.999+07:00`;
  const orders: ScalevOrderWarehouseSnapshot[] = [];
  let offset = 0;

  while (true) {
    const { data: page, error } = await svc
      .from('scalev_orders')
      .select(`
        id,
        order_id,
        business_code,
        business_name_raw,
        origin_business_name_raw,
        origin_raw,
        seller_business_code,
        origin_operator_business_code,
        origin_registry_id,
        status,
        shipped_time,
        completed_time
      `)
      .eq('workspace_id', workspaceId)
      .in('status', ['shipped', 'completed'])
      .gte('shipped_time', dayStart)
      .lt('shipped_time', dayEnd)
      .range(offset, offset + 999);
    if (error) throw error;
    if (!page || page.length === 0) break;
    orders.push(...(page as ScalevOrderWarehouseSnapshot[]));
    if (page.length < 1000) break;
    offset += 1000;
  }

  return orders;
}

export async function fetchOutstandingLedgerByOrderProduct(
  svc: ReturnType<typeof createServiceSupabase>,
  orders: ScalevOrderWarehouseSnapshot[],
  workspaceId: string,
) {
  if (orders.length === 0) return new Map<string, Map<number, number>>();
  const loadRows = async (
    mode: 'linked' | 'unlinked' | 'reference',
    byOrder = new Map<string, Map<number, number>>(),
  ) => {
    const useScalevOrderId = mode === 'linked';
    const orderIdByDbId = new Map<number, string>();
    const orderIdSet = new Set<string>();

    for (const order of orders) {
      orderIdByDbId.set(order.id, order.order_id);
      orderIdSet.add(order.order_id);
    }

    for (const chunk of chunkArray(orders, 500)) {
      const scalevOrderIds = chunk.map(order => order.id);
      const rawOrderChunk = chunk.map(order => order.order_id);

      let offset = 0;
      while (true) {
        const ledger = svc.from('warehouse_stock_ledger');
        const query = useScalevOrderId
          ? ledger.select('scalev_order_id, reference_id, warehouse_product_id, quantity').in('scalev_order_id', scalevOrderIds)
          : ledger.select('reference_id, warehouse_product_id, quantity').in('reference_id', rawOrderChunk);
        if (mode === 'unlinked') query.is('scalev_order_id', null);
        const { data, error } = await query
          .eq('workspace_id', workspaceId)
          .eq('reference_type', 'scalev_order')
          .order('id')
          .range(offset, offset + 999);
        if (error) {
          if (useScalevOrderId && isMissingScalevOrderIdColumnError(error)) {
            return null;
          }
          throw error;
        }
        if (!data || data.length === 0) break;

        for (const row of data as OutstandingRow[]) {
          const resolvedOrderId = useScalevOrderId
            ? orderIdByDbId.get(Number(row.scalev_order_id)) || row.reference_id
            : row.reference_id;
          if (!resolvedOrderId || !orderIdSet.has(resolvedOrderId)) continue;
          const productId = Number(row.warehouse_product_id);
          if (!byOrder.has(resolvedOrderId)) byOrder.set(resolvedOrderId, new Map<number, number>());
          const productMap = byOrder.get(resolvedOrderId)!;
          productMap.set(productId, (productMap.get(productId) || 0) + Number(row.quantity || 0));
        }

        if (data.length < 1000) break;
        offset += 1000;
      }
    }

    return byOrder;
  };

  // Count old unlinked deductions even when a subsequent reversal has a database ID.
  // On schemas without that ID, read by reference once to avoid double counting.
  const linked = await loadRows('linked');
  const netByOrder = linked ?? await loadRows('reference') ?? new Map<string, Map<number, number>>();
  if (linked) await loadRows('unlinked', linked);
  const outstandingByOrder = new Map<string, Map<number, number>>();
  for (const [orderId, productMap] of Array.from(netByOrder.entries())) {
    const outstanding = new Map<number, number>();
    for (const [productId, netQty] of Array.from(productMap.entries())) {
      if (netQty < -QUANTITY_EPSILON) {
        outstanding.set(productId, Math.abs(netQty));
      }
    }
    outstandingByOrder.set(orderId, outstanding);
  }
  return outstandingByOrder;
}

function normalizeWarehouseOrderLines(input: unknown): ScalevOrderLineForWarehouse[] {
  let raw = input;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = [];
    }
  }

  if (!Array.isArray(raw)) return [];

  return raw
    .map((line) => ({
      product_name: String(line?.product_name || ''),
      quantity: Number(line?.quantity || 0),
    }))
    .filter((line) => line.product_name && Number.isFinite(line.quantity) && line.quantity > 0);
}

export async function readDailyQueuePage(
  svc: Service, workspaceId: string, date: string, limit: number, offset: number,
): Promise<WarehouseUndeductedOrdersResult | null> {
  const rpcResult = await svc.rpc('warehouse_daily_undeducted_orders', {
    p_workspace_id: workspaceId,
    p_date: date,
    p_limit: limit,
    p_offset: offset,
  });
  if (rpcResult.error && !isMissingRpcFunctionError(rpcResult.error, 'warehouse_daily_undeducted_orders')) {
    throw rpcResult.error;
  }
  if (!rpcResult.error && Array.isArray(rpcResult.data)) {
    const rows = (rpcResult.data || []).map((row: WarehouseUndeductedOrderIssue) => ({
      order_id: row.order_id,
      business_code: row.business_code || null,
      product_lines: normalizeWarehouseOrderLines(row.product_lines),
      problem: row.problem,
      problem_detail: row.problem_detail,
    }));
    const totalCount = Number((rpcResult.data || [])[0]?.total_count || 0);
    return {
      rows,
      totalCount,
      limit,
      offset,
      hasMore: offset + rows.length < totalCount,
    };
  }
  return null;
}
