import type { createServiceSupabase } from './supabase-server';
import type { ScalevOrderWarehouseSnapshot, ScalevOrderLineForWarehouse } from './warehouse-daily-orders-internal';
import type { ResolvedWarehouseTarget } from './warehouse-catalog-types';
import { QUANTITY_EPSILON } from './warehouse-ledger-internal';

type Service = ReturnType<typeof createServiceSupabase>;

function formatWarehouseSystemDateLabel(value?: string | null) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
}

function buildWarehouseReversalNote(
  orderId: string,
  reason: string,
  order?: Pick<ScalevOrderWarehouseSnapshot, 'shipped_time' | 'completed_time'> | null,
) {
  const effectiveDateLabel = formatWarehouseSystemDateLabel(order?.shipped_time || order?.completed_time || null);
  const orderLabel = `Koreksi sistem untuk order ID ${orderId}${effectiveDateLabel ? ` tanggal ${effectiveDateLabel}` : ''}.`;
  const normalizedReason = String(reason || '').toLowerCase();

  if (normalizedReason.startsWith('reconcile before ')) {
    return orderLabel;
  }

  if (normalizedReason.startsWith('status changed to ')) {
    return `${orderLabel} Status order berubah sehingga deduction lama dibatalkan.`;
  }

  if (normalizedReason.includes('no longer shipped/completed')) {
    return `${orderLabel} Status order tidak lagi terminal sehingga deduction lama dibatalkan.`;
  }

  return `${orderLabel} ${reason}`.trim();
}

export interface OutstandingWarehouseLedgerGroup {
  warehouse_product_id: number;
  batch_id: number | null;
  quantity: number;
}

function quantitiesEqual(a: number, b: number) {
  return Math.abs(a - b) <= QUANTITY_EPSILON;
}

export function mapsEqualWithTolerance(a: Map<number, number>, b: Map<number, number>) {
  const keys = new Set<number>([...Array.from(a.keys()), ...Array.from(b.keys())]);
  for (const key of Array.from(keys)) {
    const left = a.get(key) || 0;
    const right = b.get(key) || 0;
    if (!quantitiesEqual(left, right)) return false;
  }
  return true;
}

export function aggregateOutstandingByProduct(groups: OutstandingWarehouseLedgerGroup[]) {
  const grouped = new Map<number, number>();
  for (const group of groups) {
    grouped.set(
      group.warehouse_product_id,
      (grouped.get(group.warehouse_product_id) || 0) + Number(group.quantity || 0),
    );
  }
  return grouped;
}

function summarizeOutstandingLedgerGroups(rows: OutstandingWarehouseLedgerGroup[]) {
  const grouped = new Map<string, OutstandingWarehouseLedgerGroup & { netQty: number }>();

  for (const row of rows) {
    const key = `${row.warehouse_product_id}::${row.batch_id ?? 'null'}`;
    const current = grouped.get(key) || {
      warehouse_product_id: row.warehouse_product_id,
      batch_id: row.batch_id ?? null,
      quantity: 0,
      netQty: 0,
    };
    current.netQty += Number(row.quantity || 0);
    grouped.set(key, current);
  }

  return Array.from(grouped.values())
    .filter(group => group.netQty < -QUANTITY_EPSILON)
    .map(group => ({
      warehouse_product_id: group.warehouse_product_id,
      batch_id: group.batch_id,
      quantity: Math.abs(group.netQty),
    }));
}

function buildScalevWarehouseLedgerNote(
  target: ResolvedWarehouseTarget,
  prefix: string = 'Auto',
) {
  return `${prefix}: ${target.scalev_product_name} x${target.quantity} [${target.note_context}]`;
}

// Linked entries and historical unlinked entries are disjoint. An order may have
// both after a reversal. Never fall back to an unscoped reference lookup.
export async function loadOutstandingGroups(
  svc: Service, workspaceId: string, order: ScalevOrderWarehouseSnapshot,
) {
  async function readEntries(linked: boolean) {
    const rows: OutstandingWarehouseLedgerGroup[] = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const query = svc.from('warehouse_stock_ledger')
        .select('id, warehouse_product_id, batch_id, quantity')
        .eq('workspace_id', workspaceId)
        .eq('reference_type', 'scalev_order');
      const scoped = linked
        ? query.eq('scalev_order_id', order.id)
        : query.is('scalev_order_id', null).eq('reference_id', order.order_id);
      const { data, error } = await scoped.order('id').range(offset, offset + pageSize - 1);
      if (error) throw error;
      for (const row of data || []) {
        rows.push({
          warehouse_product_id: Number(row.warehouse_product_id),
          batch_id: row.batch_id == null ? null : Number(row.batch_id),
          quantity: Number(row.quantity),
        });
      }
      if (!data || data.length < pageSize) return rows;
    }
  }
  const [linked, unlinked] = await Promise.all([readEntries(true), readEntries(false)]);
  return summarizeOutstandingLedgerGroups([...linked, ...unlinked]);
}

// Never retry a timed-out transaction through individual writes. A fresh
// assessment must compare the actual ledger before deciding to post again.
export async function postOrderReconciliation(
  svc: Service,
  workspaceId: string,
  order: ScalevOrderWarehouseSnapshot,
  expected: OutstandingWarehouseLedgerGroup[],
  targets: ResolvedWarehouseTarget[],
  reason: string,
  mode: 'strict' | 'legacy' | 'repair',
  lines: ScalevOrderLineForWarehouse[],
): Promise<{ reversed: number; deducted: number }> {
  if (!expected.length && !targets.length && mode !== 'legacy') return { reversed: 0, deducted: 0 };
  const { data, error } = await svc.rpc('warehouse_reconcile_scalev_order', {
    p_workspace_id: workspaceId,
    p_scalev_order_id: order.id,
    p_order_id: order.order_id,
    p_status: order.status ?? null,
    p_effective_at: order.shipped_time || order.completed_time || null,
    p_guard: { synced_at: order.synced_at ?? null, lines, queue: mode === 'legacy' ? 'cancel' : 'keep' },
    p_expected: expected,
    p_targets: targets.map(target => ({
      warehouse_product_id: target.warehouse_product_id,
      quantity: target.quantity,
      notes: mode === 'strict'
        ? `Auto workspace: ${target.scalev_product_name} x${target.quantity} [workspace:${workspaceId}]`
        : buildScalevWarehouseLedgerNote(target, mode === 'repair' ? 'Repair pra-go-live' : 'Auto'),
    })),
    p_reversal_note: mode === 'strict'
      ? `Reversal workspace: ${reason}`
      : buildWarehouseReversalNote(order.order_id, reason, order),
  });
  if (error) throw error;
  if (data?.reversed !== expected.length || data?.deducted !== targets.length) {
    throw new Error('Hasil rekonsiliasi tidak valid. Periksa ulang Ledger sebelum mencoba lagi.');
  }
  return { reversed: data.reversed, deducted: data.deducted };
}
