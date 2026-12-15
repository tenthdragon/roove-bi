'use server';

import { createServiceSupabase } from './supabase-server';
import { requireExplicitWorkspaceId } from './workspace-scope';
import { requireWarehouseAccess, assertWarehouseProductOwnership } from './warehouse-access';
import {
  loadWarehouseGoLiveAt,
  WAREHOUSE_GO_LIVE_BASELINE_DATE,
  WAREHOUSE_GO_LIVE_NOT_BEFORE_LABEL,
  shouldHidePreGoLiveSystemLedgerRow,
  isWarehouseGoLiveActive,
  isWarehouseGoLiveDate,
} from './warehouse-go-live';
import type { RtsBatch } from './warehouse-rts-batches';
import type { WarehouseStockCheck } from './warehouse-stock-check';
import { type MovementType } from './warehouse-ledger-types';

export async function getWarehouseGoLiveState() {
  const { workspaceId } = await requireWarehouseAccess('Warehouse');
  const svc = createServiceSupabase();
  const goLiveAt = await loadWarehouseGoLiveAt(svc, workspaceId);
  const { data: workspace, error } = await svc
    .from('workspaces')
    .select('settings')
    .eq('id', workspaceId)
    .maybeSingle();
  if (error) throw error;
  const configuredBaseline = String(
    (workspace?.settings as any)?.warehouse_baseline_date || '',
  ).trim();
  const baselineDate = configuredBaseline || WAREHOUSE_GO_LIVE_BASELINE_DATE;
  const baselineDateValue = new Date(`${baselineDate}T00:00:00+07:00`);
  const baselineLabel = Number.isNaN(baselineDateValue.getTime())
    ? baselineDate
    : baselineDateValue.toLocaleDateString('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
  const notBeforeLabel = goLiveAt
    ? new Date(goLiveAt).toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : WAREHOUSE_GO_LIVE_NOT_BEFORE_LABEL;
  return {
    baselineDate,
    baselineLabel,
    notBeforeLabel,
    goLiveAt,
  };
}

async function fetchDailyMovementRows(
  svc: ReturnType<typeof createServiceSupabase>,
  date: string,
  options?: {
    fromInclusive?: string | null;
    toExclusive?: string | null;
    workspaceId?: string | null;
  },
) {
  const dayStart = options?.fromInclusive || `${date}T00:00:00+07:00`;
  const dayEnd = options?.toExclusive || `${date}T23:59:59.999+07:00`;
  const rows: any[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await svc
      .from('warehouse_stock_ledger')
      .select(`
        warehouse_product_id,
        movement_type,
        quantity,
        warehouse_products!inner(name, category, entity)
      `)
      .eq(
        'workspace_id',
        requireExplicitWorkspaceId(options?.workspaceId, 'Daily warehouse movement'),
      )
      .gte('created_at', dayStart)
      .lt('created_at', dayEnd)
      .range(offset, offset + 999);

    if (error) throw error;
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < 1000) break;
    offset += 1000;
  }

  return rows;
}

export async function getWarehouseStockCheck(): Promise<WarehouseStockCheck | null> {
  const { workspaceId } = await requireWarehouseAccess('Saldo Stock');
  const { data, error } = await createServiceSupabase()
    .from('warehouse_stock_checks')
    .select('workspace_id, checked_at, baseline_at, products_checked, issues')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function getStockBalance(productId?: number) {
  const { workspaceId } = await requireWarehouseAccess('Saldo Stock');
  const svc = createServiceSupabase();
  let query = svc.from('v_warehouse_stock_balance').select('*').eq('workspace_id', workspaceId);
  if (productId) query = query.eq('product_id', productId);
  const { data, error } = await query.order('category').order('product_name');
  if (error) throw error;
  return data || [];
}

export async function getWipEventHistory(limit: number = 100) {
  const { workspaceId } = await requireWarehouseAccess('Work in Process');
  const svc = createServiceSupabase();

  const { data: products, error: productError } = await svc
    .from('warehouse_products')
    .select('id, name, category, entity, warehouse, unit')
    .eq('owner_workspace_id', workspaceId)
    .in('category', ['wip', 'wip_material'])
    .eq('is_active', true)
    .order('category')
    .order('name');
  if (productError) throw productError;

  const productRows = products || [];
  const productIds = productRows.map((row: any) => Number(row.id)).filter(Boolean);
  if (productIds.length === 0) return [];

  const ledgerSelect = `
    id,
    warehouse_product_id,
    movement_type,
    quantity,
    reference_type,
    reference_id,
    notes,
    created_by,
    created_at,
    warehouse_products!inner(id, name, category, entity, warehouse, unit),
    warehouse_batches(batch_code),
    profiles:created_by(full_name, email)
  `;

  const [wipRowsResult, conversionRowsResult] = await Promise.all([
    svc
      .from('warehouse_stock_ledger')
      .select(ledgerSelect)
      .eq('workspace_id', workspaceId)
      .in('warehouse_product_id', productIds)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(Math.max(limit * 20, 500)),
    svc
      .from('warehouse_stock_ledger')
      .select(ledgerSelect)
      .eq('workspace_id', workspaceId)
      .like('reference_id', 'conv-%')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(Math.max(limit * 20, 500)),
  ]);

  if (wipRowsResult.error) throw wipRowsResult.error;
  if (conversionRowsResult.error) throw conversionRowsResult.error;

  const dedupedRows = new Map<number, any>();
  [...(wipRowsResult.data || []), ...(conversionRowsResult.data || [])].forEach((row: any) => {
    dedupedRows.set(Number(row.id), row);
  });

  const rows = Array.from(dedupedRows.values()).sort((a: any, b: any) => {
    const timeDiff = new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
    if (timeDiff !== 0) return timeDiff;
    return Number(b.id || 0) - Number(a.id || 0);
  });

  const events = new Map<string, any>();
  for (const row of rows) {
    const referenceId = String(row.reference_id || '');
    const isConversionEvent = referenceId.startsWith('conv-');
    const key = isConversionEvent ? `conversion:${referenceId}` : `ledger:${row.id}`;

    if (!events.has(key)) {
      events.set(key, {
        event_key: key,
        reference_id: row.reference_id || null,
        reference_type: row.reference_type || null,
        event_kind: isConversionEvent ? 'conversion' : 'single',
        rows: [],
      });
    }

    events.get(key).rows.push(row);
  }

  const movementLabelMap: Record<string, string> = {
    IN: 'Masuk',
    OUT: 'Keluar',
    ADJUST: 'Adjust',
    TRANSFER_IN: 'Transfer In',
    TRANSFER_OUT: 'Transfer Out',
    DISPOSE: 'Dispose',
  };

  return Array.from(events.values())
    .map((event) => {
      const eventRows = [...event.rows].sort((a: any, b: any) => {
        const timeDiff = new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
        if (timeDiff !== 0) return timeDiff;
        return Number(b.id || 0) - Number(a.id || 0);
      });

      const latestRow = eventRows[0];
      const actorName = latestRow?.profiles?.full_name || latestRow?.profiles?.email || (latestRow?.created_by ? '...' : null);
      const locations = Array.from(new Set(
        eventRows.map((row: any) => row.warehouse_products ? `${row.warehouse_products.warehouse} - ${row.warehouse_products.entity}` : '')
          .filter(Boolean),
      ));

      if (event.event_kind === 'conversion') {
        const targetRows = eventRows.filter((row: any) => Number(row.quantity || 0) > 0);
        const sourceRows = eventRows.filter((row: any) => Number(row.quantity || 0) < 0);
        const anchorRows = (targetRows.length > 0 ? targetRows : eventRows).slice().sort((a: any, b: any) => {
          const timeDiff = new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime();
          if (timeDiff !== 0) return timeDiff;
          return Number(a.id || 0) - Number(b.id || 0);
        });
        const anchorRow = anchorRows[0] || latestRow;
        const targetNames = Array.from(new Set(targetRows.map((row: any) => row.warehouse_products?.name).filter(Boolean)));
        const sourceSummary = sourceRows
          .map((row: any) => `${row.warehouse_products?.name || '-'} (${Math.abs(Number(row.quantity || 0)).toLocaleString('id-ID')})`)
          .join(', ');
        const targetQty = targetRows.reduce((sum: number, row: any) => sum + Number(row.quantity || 0), 0);
        const note = targetRows.find((row: any) => row.notes)?.notes || latestRow?.notes || null;
        const sourceLines = sourceRows.map((row: any) => ({
          id: Number(row.id),
          product_name: row.warehouse_products?.name || '-',
          quantity: Math.abs(Number(row.quantity || 0)),
          batch_code: row.warehouse_batches?.batch_code || null,
          note: row.notes || null,
        }));
        const targetLines = targetRows.map((row: any) => ({
          id: Number(row.id),
          product_name: row.warehouse_products?.name || '-',
          quantity: Number(row.quantity || 0),
          batch_code: row.warehouse_batches?.batch_code || null,
          note: row.notes || null,
        }));

        return {
          event_key: event.event_key,
          event_at: anchorRow?.created_at || latestRow?.created_at || null,
          event_label: 'Konversi',
          event_kind: 'conversion',
          item_label: targetNames.join(', ') || 'Konversi',
          component_summary: sourceSummary || '-',
          warehouse_label: locations.join(', ') || '-',
          quantity: targetQty || null,
          actor_name: actorName,
          note,
          reference_id: event.reference_id,
          reference_type: event.reference_type,
          row_count: eventRows.length,
          source_lines: sourceLines,
          target_lines: targetLines,
        };
      }

      const movementType = String(latestRow?.movement_type || '');
      return {
        event_key: event.event_key,
        event_at: latestRow?.created_at || null,
        event_label: movementLabelMap[movementType] || movementType || 'Aktivitas',
        event_kind: movementType.toLowerCase() || 'single',
        item_label: latestRow?.warehouse_products?.name || '-',
        component_summary: latestRow?.warehouse_batches?.batch_code ? `Batch ${latestRow.warehouse_batches.batch_code}` : '-',
        warehouse_label: locations.join(', ') || '-',
        quantity: latestRow?.quantity == null ? null : Number(latestRow.quantity),
        actor_name: actorName,
        note: latestRow?.notes || null,
        reference_id: event.reference_id,
        reference_type: event.reference_type,
        row_count: 1,
        source_lines: [],
        target_lines: [],
      };
    })
    .sort((a, b) => new Date(b.event_at || 0).getTime() - new Date(a.event_at || 0).getTime())
    .slice(0, Math.max(Number(limit || 100), 1));
}

export async function getStockByBatch(productId?: number) {
  const { workspaceId } = await requireWarehouseAccess('Batch & Expiry');
  const svc = createServiceSupabase();
  let query = svc.from('v_warehouse_batch_stock').select('*').eq('workspace_id', workspaceId);
  if (productId) query = query.eq('product_id', productId);
  const { data, error } = await query.order('expired_date', { ascending: true, nullsFirst: false });
  if (error) throw error;
  return data || [];
}

export async function getLedgerHistory(filters?: {
  productId?: number;
  movementType?: MovementType;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  shipmentGoLiveAt?: string | null;
}) {
  const { workspaceId } = await requireWarehouseAccess('Movement Log');
  const svc = createServiceSupabase();
  const selectClause = `
    id,
    warehouse_product_id,
    batch_id,
    movement_type,
    quantity,
    running_balance,
    reference_type,
    reference_id,
    notes,
    created_by,
    created_at,
    warehouse_products!inner(name, category, entity),
    warehouse_batches(batch_code, expired_date),
    profiles:created_by(full_name, email)
  `;
  const rows: any[] = [];
  const requestedLimit = Math.max(1, Number(filters?.limit || 100));
  const pageSize = Math.min(requestedLimit, 1000);
  let offset = 0;

  while (rows.length < requestedLimit) {
    let query = svc
      .from('warehouse_stock_ledger')
      .select(selectClause)
      .eq('workspace_id', workspaceId);

    if (filters?.productId) query = query.eq('warehouse_product_id', filters.productId);
    if (filters?.movementType) query = query.eq('movement_type', filters.movementType);
    if (filters?.dateFrom) query = query.gte('created_at', filters.dateFrom);
    if (filters?.dateTo) query = query.lte('created_at', filters.dateTo);

    const upper = offset + Math.min(pageSize, requestedLimit - rows.length) - 1;
    const { data, error } = await query
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, upper);
    if (error) throw error;

    const page = data || [];
    rows.push(
      ...page.filter((row: any) => !shouldHidePreGoLiveSystemLedgerRow(row, filters?.shipmentGoLiveAt ?? null)),
    );
    if (page.length < (upper - offset + 1)) break;
    offset += page.length;
  }

  const scalevOrderIds = Array.from(new Set(
    rows
      .filter((row: any) => row.reference_type === 'scalev_order' && row.reference_id)
      .map((row: any) => String(row.reference_id)),
  ));
  const orderDateByOrderId = new Map<string, string | null>();

  for (let i = 0; i < scalevOrderIds.length; i += 200) {
    const chunk = scalevOrderIds.slice(i, i + 200);
    const { data: orders, error: ordersError } = await svc
      .from('scalev_orders')
      .select('order_id, shipped_time, completed_time')
      .eq('workspace_id', workspaceId)
      .in('order_id', chunk);
    if (ordersError) throw ordersError;

    for (const order of orders || []) {
      orderDateByOrderId.set(order.order_id, order.shipped_time || order.completed_time || null);
    }
  }

  return rows.map((row: any) => ({
    ...row,
    scalev_order_effective_date: row.reference_type === 'scalev_order'
      ? orderDateByOrderId.get(String(row.reference_id || '')) || null
      : null,
  }));
}

export async function getLedgerQuantitySum(filters: {
  productId: number;
  beforeDateExclusive?: string;
  dateFrom?: string;
  dateTo?: string;
  shipmentGoLiveAt?: string | null;
}) {
  const { workspaceId } = await requireWarehouseAccess('Movement Log');
  const svc = createServiceSupabase();
  const pageSize = 1000;
  let offset = 0;
  let total = 0;

  while (true) {
    let query = svc
      .from('warehouse_stock_ledger')
      .select('quantity, reference_type, created_at')
      .eq('workspace_id', workspaceId)
      .eq('warehouse_product_id', filters.productId);

    if (filters.beforeDateExclusive) query = query.lt('created_at', filters.beforeDateExclusive);
    if (filters.dateFrom) query = query.gte('created_at', filters.dateFrom);
    if (filters.dateTo) query = query.lte('created_at', filters.dateTo);

    const { data, error } = await query
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;

    const rawPage = data || [];
    const page = rawPage.filter((row: any) => !shouldHidePreGoLiveSystemLedgerRow(row, filters.shipmentGoLiveAt ?? null));
    total += page.reduce((sum, row: any) => sum + Number(row.quantity || 0), 0);
    if (rawPage.length < pageSize) break;
    offset += rawPage.length;
  }

  return total;
}

export async function getDailyMovementSummary(date: string) {
  const { workspaceId } = await requireWarehouseAccess('Daily Summary');
  const svc = createServiceSupabase();
  const goLiveAt = await loadWarehouseGoLiveAt(svc, workspaceId);
  const isGoLiveDay = isWarehouseGoLiveActive(goLiveAt) && isWarehouseGoLiveDate(date, goLiveAt);

  const data = await fetchDailyMovementRows(
    svc,
    date,
    {
      workspaceId,
      fromInclusive: isGoLiveDay ? goLiveAt : undefined,
    },
  );
  if (!data || data.length === 0) return [];

  // Aggregate by product
  const byProduct = new Map<number, {
    product_name: string; category: string; entity: string;
    total_in: number; total_out: number; total_adjust: number;
  }>();

  for (const r of data) {
    const pid = r.warehouse_product_id;
    if (!byProduct.has(pid)) {
      const wp = r.warehouse_products as any;
      byProduct.set(pid, {
        product_name: wp?.name || '-',
        category: wp?.category || '-',
        entity: wp?.entity || '-',
        total_in: 0, total_out: 0, total_adjust: 0,
      });
    }
    const row = byProduct.get(pid)!;
    const qty = Number(r.quantity);
    if (r.movement_type === 'IN' || r.movement_type === 'TRANSFER_IN') {
      row.total_in += qty;
    } else if (r.movement_type === 'OUT' || r.movement_type === 'TRANSFER_OUT' || r.movement_type === 'DISPOSE') {
      row.total_out += qty;
    } else if (r.movement_type === 'ADJUST') {
      row.total_adjust += qty;
    }
  }

  return Array.from(byProduct.entries()).map(([id, v]) => ({
    product_id: id,
    ...v,
    net_change: v.total_in + v.total_out + v.total_adjust,
  })).sort((a, b) => a.entity.localeCompare(b.entity) || a.product_name.localeCompare(b.product_name));
}

export async function getBatches(productId: number, options?: { includeInactive?: boolean }) {
  const { workspaceId } = await requireWarehouseAccess('Batch Stock');
  const svc = createServiceSupabase();
  await assertWarehouseProductOwnership(svc, workspaceId, productId);
  let query = svc
    .from('warehouse_batches')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('warehouse_product_id', productId);

  if (!options?.includeInactive) {
    query = query.eq('is_active', true);
  }

  const { data, error } = await query
    .order('is_active', { ascending: false })
    .order('expired_date', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data || [];
}

// Next dispatches client Server Actions sequentially. Check the whole receipt
// in one action, keeping the same access and ownership checks as getBatches.
export async function getRtsBatches(productIds: number[]) {
  const { workspaceId } = await requireWarehouseAccess('Batch Stock');
  if (!Array.isArray(productIds) || productIds.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    throw new Error('Produk RTS tidak valid.');
  }
  const ids = [...new Set(productIds)];
  const result: Record<number, RtsBatch[]> = {};
  const svc = createServiceSupabase();
  // Limit the length of PostgREST IN filters, not the number of receipt lines.
  for (let i = 0; i < ids.length; i += 100) {
    const group = ids.slice(i, i + 100);
    const { data: products, error } = await svc.from('warehouse_products')
      .select('id').eq('owner_workspace_id', workspaceId).in('id', group);
    if (error) throw error;
    if (products?.length !== group.length) throw new Error('Produk gudang tidak ditemukan di workspace aktif.');
    for (const id of group) result[id] = [];

    let offset = 0;
    let total: number | undefined;
    do {
      const { data, count, error: batchError } = await svc.from('warehouse_batches')
        .select('id, warehouse_product_id, batch_code, is_active, expired_date, current_qty', { count: 'exact' })
        .eq('workspace_id', workspaceId).in('warehouse_product_id', group)
        .order('is_active', { ascending: false })
        .order('expired_date', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: true }).order('id')
        .range(offset, offset + 999);
      if (batchError) throw batchError;
      if (!data || count == null || (total !== undefined && total !== count) || (!data.length && offset < count)) {
        throw new Error('Data batch berubah atau tidak lengkap. Silakan coba lagi.');
      }
      total = count;
      for (const { warehouse_product_id, ...lot } of data) result[warehouse_product_id].push(lot);
      offset += data.length;
    } while (offset < total);
  }
  return result;
}
