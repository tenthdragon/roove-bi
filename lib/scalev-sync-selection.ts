import type { createServiceSupabase } from './service-supabase';

type Service = ReturnType<typeof createServiceSupabase>;
export type ScalevSyncMode = 'full' | 'date' | 'order_id' | 'repair';

type Target = {
  syncMode: ScalevSyncMode;
  targetDate: string | null;
  targetOrderIds: string[] | null;
};

export function parseScalevTarget(mode?: unknown, date?: unknown, ids?: unknown): Target {
  const syncMode = mode === undefined || mode === '' ? 'full' : mode;
  const invalid = () => new Error('Target sinkronisasi ScaleV tidak valid.');
  if (syncMode !== 'full' && syncMode !== 'date' && syncMode !== 'order_id' && syncMode !== 'repair') {
    throw invalid();
  }
  let targetDate: string | null = null;
  let targetOrderIds: string[] | null = null;
  if (date != null) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw invalid();
    targetDate = date;
  }
  if (ids != null) {
    if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id.trim())) throw invalid();
    targetOrderIds = ids;
  }
  if ((syncMode === 'full' && (targetDate || targetOrderIds)) ||
      (syncMode === 'order_id' && (!targetOrderIds || targetDate)) ||
      (syncMode === 'date' && (!targetDate || targetOrderIds)) ||
      (syncMode === 'repair' && Boolean(targetDate) === Boolean(targetOrderIds))) throw invalid();
  return { syncMode, targetDate, targetOrderIds };
}

export function parseScalevRequest(raw: string): Target {
  if (!raw) return parseScalevTarget();
  const body: unknown = JSON.parse(raw);
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some(key => !['mode', 'date', 'order_ids'].includes(key))) {
    throw new Error('Invalid ScaleV payload');
  }
  const { mode, date, order_ids } = body as Record<string, unknown>;
  if (('date' in body && date == null) || ('order_ids' in body && order_ids == null)) {
    throw new Error('Invalid ScaleV target');
  }
  return parseScalevTarget(mode, date, order_ids);
}

export function parseScalevCursor(value: unknown): number | null {
  if (value == null || value === 0 || value === '0') return null;
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) {
    const cursor = Number(value);
    if (Number.isSafeInteger(cursor) && cursor > 0) return cursor;
  }
  throw new Error('Invalid ScaleV cursor');
}

export const DEFAULT_FULL_SYNC_BATCH_LIMIT = 100;
const MAX_FULL_SYNC_BATCH_LIMIT = 250;

export function normalizeFullSyncBatchLimit(value: number | null | undefined): number {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_FULL_SYNC_BATCH_LIMIT;
  return Math.min(parsed, MAX_FULL_SYNC_BATCH_LIMIT);
}

export function trimFullSyncBatch<T extends { id?: number | null }>(
  rows: T[],
  batchLimit: number,
): { rows: T[]; hasMore: boolean; nextAfterId: number | null } {
  const normalizedLimit = normalizeFullSyncBatchLimit(batchLimit);
  const hasMore = rows.length > normalizedLimit;
  const batchRows = hasMore ? rows.slice(0, normalizedLimit) : rows.slice();
  const lastRow = batchRows[batchRows.length - 1];
  const nextAfterId = Number(lastRow?.id || 0);

  return {
    rows: batchRows,
    hasMore,
    nextAfterId: Number.isFinite(nextAfterId) && nextAfterId > 0 ? nextAfterId : null,
  };
}

async function filterOrdersMissingLines<T extends { id: number }>(
  svc: Service,
  workspaceId: string,
  orders: T[],
): Promise<T[]> {
  if (orders.length === 0) return [];

  const idsWithLines = new Set<number>();
  const chunkSize = 200;
  for (let i = 0; i < orders.length; i += chunkSize) {
    const chunk = orders.slice(i, i + chunkSize).map((order) => order.id);
    const { data, error } = await svc
      .from('scalev_order_lines')
      .select('scalev_order_id')
      .eq('workspace_id', workspaceId)
      .in('scalev_order_id', chunk)
      .limit(10000);
    if (error) throw error;
    (data || []).forEach((row: { scalev_order_id: number }) => idsWithLines.add(row.scalev_order_id));
  }

  return orders.filter((order) => !idsWithLines.has(order.id));
}

export async function selectScalevSyncPage(
  svc: Service,
  workspaceId: string,
  { syncMode, targetDate, targetOrderIds }: Target,
  startAfterId: number | null,
  maxPendingOrders: number,
) {
  const lightCols = 'id, order_id, scalev_id, status, synced_at, store_name, business_code, source, platform, external_id, financial_entity, shipped_time, completed_time, pending_time, is_purchase_fb, is_purchase_tiktok, is_purchase_kwai, raw_data';

  if (syncMode === 'order_id' && targetOrderIds && targetOrderIds.length > 0) {
    const { data, error } = await svc
      .from('scalev_orders')
      .select(lightCols)
      .eq('workspace_id', workspaceId)
      .in('order_id', targetOrderIds);
    if (error) throw error;
    return { full: false as const, rows: data || [], hasMore: false, nextAfterId: null };
  } else if (syncMode === 'date' && targetDate) {
    const dayStart = `${targetDate}T00:00:00+07:00`;
    const dayEnd = `${targetDate}T23:59:59+07:00`;
    const { data, error } = await svc
      .from('scalev_orders')
      .select(lightCols)
      .eq('workspace_id', workspaceId)
      .gte('pending_time', dayStart)
      .lte('pending_time', dayEnd)
      .in('status', ['pending', 'ready', 'draft', 'confirmed', 'paid', 'processing', 'in_process']);
    if (error) throw error;
    return { full: false as const, rows: data || [], hasMore: false, nextAfterId: null };
  } else if (syncMode === 'repair' && targetOrderIds && targetOrderIds.length > 0) {
    const { data, error } = await svc
      .from('scalev_orders')
      .select(lightCols)
      .eq('workspace_id', workspaceId)
      .in('order_id', targetOrderIds)
      .in('status', ['shipped', 'completed']);
    if (error) throw error;
    return { full: false as const, rows: await filterOrdersMissingLines(svc, workspaceId, data || []), hasMore: false, nextAfterId: null };
  } else if (syncMode === 'repair' && targetDate) {
    const dayStart = `${targetDate}T00:00:00+07:00`;
    const dayEnd = `${targetDate}T23:59:59+07:00`;
    const { data: shippedForDate, error } = await svc
      .from('scalev_orders')
      .select(lightCols)
      .eq('workspace_id', workspaceId)
      .gte('shipped_time', dayStart)
      .lte('shipped_time', dayEnd)
      .in('status', ['shipped', 'completed']);
    if (error) throw error;
    return { full: false as const, rows: await filterOrdersMissingLines(svc, workspaceId, shippedForDate || []), hasMore: false, nextAfterId: null };
  } else {
    if (syncMode !== 'full') throw new Error('Missing ScaleV sync target');
    const columns = `${lightCols},created_at,draft_time,paid_time,confirmed_time,canceled_time` as const;
    let query = svc
      .from('scalev_orders')
      .select(columns)
      .eq('workspace_id', workspaceId)
      .in('status', ['pending', 'ready', 'draft', 'confirmed', 'paid', 'processing', 'in_process']);

    if (startAfterId) {
      query = query.gt('id', startAfterId);
    }

    const { data, error } = await query
      .order('id', { ascending: true })
      .limit(maxPendingOrders + 1);
    if (error) throw error;

    return { full: true as const, ...trimFullSyncBatch(data || [], maxPendingOrders) };
  }
}
