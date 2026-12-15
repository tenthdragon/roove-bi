// Internal persistence for getDeductionLog. Warehouse access is checked by the caller.
import type { createServiceSupabase } from './supabase-server';
import { isMissingRpcFunctionError, isMissingScalevOrderIdColumnError } from './warehouse-ledger-internal';

interface DeductionRow {
  scalev_product: string;
  warehouse_product: string;
  entity: string;
  total_qty: number;
  order_count: number;
  business_codes: string;
}

interface OutboundLedgerEntry {
  scalev_order_id?: number;
  reference_id: string;
  quantity: number | string;
  notes: string | null;
  warehouse_products: { name: string; entity: string } | null;
}

export async function readDailyDeductionLog(
  svc: ReturnType<typeof createServiceSupabase>, workspaceId: string, date: string,
): Promise<{ rows: DeductionRow[]; totalUniqueOrders: number }> {
  const rpcResult = await svc.rpc('workspace_daily_deduction_summary', {
    p_workspace_id: workspaceId,
    p_date: date,
  });
  if (rpcResult.error && !isMissingRpcFunctionError(rpcResult.error, 'workspace_daily_deduction_summary')) {
    throw rpcResult.error;
  }
  if (!rpcResult.error && Array.isArray(rpcResult.data)) {
    const rows = (rpcResult.data || []).map((row: DeductionRow) => ({
      scalev_product: row.scalev_product,
      warehouse_product: row.warehouse_product,
      entity: row.entity,
      total_qty: Number(row.total_qty || 0),
      order_count: Number(row.order_count || 0),
      business_codes: row.business_codes || '',
    }));
    return {
      rows,
      totalUniqueOrders: Number((rpcResult.data || [])[0]?.total_unique_orders || 0),
    };
  }

  const dayStart = `${date}T00:00:00+07:00`;
  const dayEnd = `${date}T23:59:59.999+07:00`;

  // Paginate to avoid Supabase max_rows limit (default 1000)
  const allData: OutboundLedgerEntry[] = [];
  const PAGE_SIZE = 1000;
  let offset = 0;
  let includeScalevOrderId = true;
  while (true) {
    const ledger = svc.from('warehouse_stock_ledger');
    const query = includeScalevOrderId
      ? ledger.select('scalev_order_id, reference_id, quantity, notes, created_at, warehouse_products!inner(name, entity)')
      : ledger.select('reference_id, quantity, notes, created_at, warehouse_products!inner(name, entity)');
    const { data: page, error: pgErr } = await query
      .eq('workspace_id', workspaceId)
      .eq('reference_type', 'scalev_order')
      .eq('movement_type', 'OUT')
      .gte('created_at', dayStart)
      .lt('created_at', dayEnd)
      .order('created_at', { ascending: false })
      .range(offset, offset + PAGE_SIZE - 1);
    if (pgErr && includeScalevOrderId && isMissingScalevOrderIdColumnError(pgErr)) {
      includeScalevOrderId = false;
      offset = 0;
      allData.length = 0;
      continue;
    }
    if (pgErr) throw pgErr;
    if (!page || page.length === 0) break;
    for (const row of page) {
      const product = row.warehouse_products;
      allData.push({ ...row, warehouse_products: Array.isArray(product) ? product[0] ?? null : product });
    }
    if (page.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  const data = allData;

  if (data.length === 0) return { rows: [], totalUniqueOrders: 0 };

  // Get business_code for each order
  const orderIds = Array.from(new Set(data.map(d => d.reference_id)));
  const orderDbIds = includeScalevOrderId
    ? Array.from(new Set(data.map(d => d.scalev_order_id).filter((id): id is number => typeof id === 'number')))
    : [];
  const bizByOrderId = new Map<string, string>();
  const bizByDbId = new Map<number, string>();

  for (let i = 0; i < orderDbIds.length; i += 200) {
    const chunk = orderDbIds.slice(i, i + 200);
    const { data: orders } = await svc
      .from('scalev_orders')
      .select('id, business_code')
      .eq('workspace_id', workspaceId)
      .in('id', chunk);
    (orders || []).forEach(o => bizByDbId.set(o.id, o.business_code));
  }

  for (let i = 0; i < orderIds.length; i += 200) {
    const chunk = orderIds.slice(i, i + 200);
    const { data: orders } = await svc
      .from('scalev_orders')
      .select('order_id, business_code')
      .eq('workspace_id', workspaceId)
      .in('order_id', chunk);
    (orders || []).forEach(o => bizByOrderId.set(o.order_id, o.business_code));
  }

  // Aggregate by scalev_product + warehouse_product + entity
  const grouped = new Map<string, {
    scalev_product: string; warehouse_product: string; entity: string;
    total_qty: number; order_count: number;
    order_ids: Set<string>; business_codes: Set<string>;
  }>();
  const allOrderIds = new Set<string>();

  for (const d of data) {
    const notesMatch = (d.notes || '').match(/(?:Auto|Backfill|Auto-deduct): (.+?) x[\d.]+/);
    const wp = d.warehouse_products;
    const scalevProduct = notesMatch ? notesMatch[1] : d.notes || '-';
    const warehouseProduct = wp?.name || '-';
    const entity = wp?.entity || '-';
    const key = `${scalevProduct}||${warehouseProduct}||${entity}`;

    if (!grouped.has(key)) {
      grouped.set(key, {
        scalev_product: scalevProduct,
        warehouse_product: warehouseProduct,
        entity,
        total_qty: 0,
        order_count: 0,
        order_ids: new Set(),
        business_codes: new Set(),
      });
    }
    const row = grouped.get(key)!;
    row.total_qty += Math.abs(Number(d.quantity));
    row.order_ids.add(d.reference_id);
    allOrderIds.add(d.reference_id);
    const biz = includeScalevOrderId && typeof d.scalev_order_id === 'number'
      ? bizByDbId.get(d.scalev_order_id) || bizByOrderId.get(d.reference_id)
      : bizByOrderId.get(d.reference_id);
    if (biz) row.business_codes.add(biz);
  }

  const rows = Array.from(grouped.values())
    .map(g => ({
      scalev_product: g.scalev_product,
      warehouse_product: g.warehouse_product,
      entity: g.entity,
      total_qty: g.total_qty,
      order_count: g.order_ids.size,
      business_codes: Array.from(g.business_codes).join(', '),
    }))
    .sort((a, b) => b.total_qty - a.total_qty);

  return { rows, totalUniqueOrders: allOrderIds.size };
}
