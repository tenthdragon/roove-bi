'use server';

import { createServiceSupabase } from './supabase-server';
import { requireWarehouseAccess } from './warehouse-access';
import { parseWarehouseRtsItemStoredNotes } from './warehouse-rts-notes';

export type RtsStatus = 'pending' | 'completed' | 'cancelled' | 'all';
export type RtsCursor = { at: string; id: string };
export type RtsQuery = { status: RtsStatus; search: string; before: RtsCursor | null };

interface QueueItem {
  id: number;
  warehouse_product_id: number;
  scalev_product_summary: string | null;
  expected_qty: number;
  restock_qty: number | null;
  damaged_qty: number | null;
  target_batch_id: number | null;
  target_batch_code_snapshot: string | null;
  notes: string | null;
  warehouse_products: { id: number; name: string; category: string; entity: string; warehouse: string; unit: string } | null;
  warehouse_batches: { id: number; batch_code: string; expired_date: string | null; current_qty: number; is_active: boolean } | null;
}

interface QueuePage {
  pendingCount: number;
  completedCount: number;
  pendingQty: number;
  next: RtsCursor | null;
  rows: {
    id: number;
    scalev_order_id: number;
    order_id: string;
    business_code: string | null;
    order_status: string | null;
    scope: string;
    status: Exclude<RtsStatus, 'all'>;
    expected_total_qty: number;
    triggered_at: string;
    completed_at: string | null;
    notes: string | null;
    items: QueueItem[];
  }[];
}

function decodeItem(item: QueueItem) {
  const parsedNotes = parseWarehouseRtsItemStoredNotes(item.notes);
  const fallbackAllocations = parsedNotes.allocations.length > 0
    ? parsedNotes.allocations
    : (
      Number(item.restock_qty || 0) > 0.000001 && item.target_batch_id
        ? [{
            warehouse_product_id: Number(item.warehouse_product_id),
            warehouse_product_name: item.warehouse_products?.name || null,
            warehouse_product_category: item.warehouse_products?.category || null,
            quantity: Number(item.restock_qty || 0),
            target_batch_id: Number(item.target_batch_id),
            target_batch_code_snapshot: item.target_batch_code_snapshot || item.warehouse_batches?.batch_code || null,
            notes: parsedNotes.userNotes,
          }]
        : []
    );

  return {
    ...item,
    warehouse_product_id: Number(item.warehouse_product_id),
    expected_qty: Number(item.expected_qty || 0),
    restock_qty: item.restock_qty == null ? null : Number(item.restock_qty),
    damaged_qty: item.damaged_qty == null ? null : Number(item.damaged_qty),
    target_batch_id: item.target_batch_id == null ? null : Number(item.target_batch_id),
    notes: parsedNotes.userNotes,
    return_mode: parsedNotes.mode,
    allocations: fallbackAllocations,
  };
}

export async function getWarehouseRtsQueue({ status, search, before }: RtsQuery) {
  const { workspaceId } = await requireWarehouseAccess('Verifikasi RTS');
  if (!['pending', 'completed', 'cancelled', 'all'].includes(status)
      || typeof search !== 'string' || search.length > 200
      || (before != null && (typeof before.id !== 'string' || !/^[1-9][0-9]{0,18}$/.test(before.id)
        || typeof before.at !== 'string' || !Number.isFinite(Date.parse(before.at))))) {
    throw new Error('Filter antrean RTS tidak valid.');
  }

  const { data, error } = await createServiceSupabase().rpc('warehouse_rts_queue_page', {
    p_workspace_id: workspaceId,
    p_status: status,
    p_search: search.trim(),
    // Preserve PostgreSQL microseconds and bigint precision across page boundaries.
    p_before_at: before?.at ?? null,
    p_before_id: before?.id ?? null,
  });
  if (error || !data || !Array.isArray(data.rows)) throw new Error('Gagal memuat antrean RTS.');
  const page = data as QueuePage;
  return { ...page, rows: page.rows.map(row => ({ ...row, items: row.items.map(decodeItem) })) };
}
