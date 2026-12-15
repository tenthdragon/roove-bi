// Shared server-side persistence helpers. Keep this module free of 'use server':
// these unguarded primitives are not client-callable Server Actions.
// Callers must enforce the existing workspace and operation access checks.
import { createServerSupabase, createServiceSupabase } from './supabase-server';
import type { LedgerEntry } from './warehouse-ledger-types';

export async function getCurrentUserId(): Promise<string | null> {
  try {
    const supabase = await createServerSupabase();
    const { data: { user } } = await supabase.auth.getUser();
    return user?.id || null;
  } catch {
    return null;
  }
}

export function getWarehouseMutationErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'object' && error && 'message' in error && typeof (error as any).message === 'string' && (error as any).message.trim()) {
    return (error as any).message.trim();
  }
  return fallback;
}

export type WarehouseMutationResult<T = void> =
  | { success: true; data?: T }
  | { success: false; error: string };

export async function insertLedgerEntry(svc: ReturnType<typeof createServiceSupabase>, entry: LedgerEntry) {
  // PostgreSQL serializes postings per product and sets running_balance in
  // the insert transaction, including for reversals and backdated entries.
  const { data, error } = await svc
    .from('warehouse_stock_ledger')
    .insert(entry)
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function getBatchOrThrow(
  svc: ReturnType<typeof createServiceSupabase>,
  batchId: number,
  productId?: number
) {
  const { data: batch, error } = await svc
    .from('warehouse_batches')
    .select('id, warehouse_product_id, batch_code, expired_date, cost_per_unit, current_qty')
    .eq('id', batchId)
    .single();
  if (error || !batch) throw new Error('Batch tidak ditemukan');
  if (productId && Number(batch.warehouse_product_id) !== Number(productId)) {
    throw new Error('Batch tidak cocok dengan produk yang dipilih');
  }
  return batch;
}

export async function findOrCreateTargetBatch(
  svc: ReturnType<typeof createServiceSupabase>,
  productId: number,
  batchCode: string,
  expiredDate: string | null | undefined,
  costPerUnit?: number | null
) {
  const { data: existing, error: existingErr } = await svc
    .from('warehouse_batches')
    .select('id, current_qty, cost_per_unit, initial_qty')
    .eq('warehouse_product_id', productId)
    .eq('batch_code', batchCode)
    .maybeSingle();
  if (existingErr) throw existingErr;

  if (existing) {
    const update: Record<string, any> = {};
    if (expiredDate !== undefined) update.expired_date = expiredDate;
    if (costPerUnit != null && Number(existing.cost_per_unit || 0) <= 0) {
      update.cost_per_unit = costPerUnit;
    }
    if (Object.keys(update).length > 0) {
      const { error } = await svc.from('warehouse_batches').update(update).eq('id', existing.id);
      if (error) throw error;
    }
    return { ...existing, created: false };
  }

  const insertRow: Record<string, any> = {
    warehouse_product_id: productId,
    batch_code: batchCode,
    expired_date: expiredDate,
    initial_qty: 0,
    current_qty: 0,
  };
  if (costPerUnit != null) {
    insertRow.cost_per_unit = costPerUnit;
  }

  const { data: created, error: createdErr } = await svc
    .from('warehouse_batches')
    .insert(insertRow)
    .select('id, current_qty, initial_qty')
    .single();
  if (createdErr) throw createdErr;

  return { ...created, created: true };
}

export async function recordStockAdjustInternal(
  workspaceId: string,
  productId: number,
  batchId: number | null,
  adjustmentQty: number, // positive = surplus, negative = deficit
  notes?: string,
) {
  const svc = createServiceSupabase();
  const userId = await getCurrentUserId();

  if (batchId) {
    const batch = await getBatchOrThrow(svc, batchId, productId);
    const nextQty = Number(batch.current_qty || 0) + adjustmentQty;
    if (nextQty < 0) {
      throw new Error(`Adjust menyebabkan stok batch ${batch.batch_code} menjadi negatif`);
    }

    const { error } = await svc
      .from('warehouse_batches')
      .update({ current_qty: nextQty })
      .eq('id', batchId);
    if (error) throw error;
  }

  return insertLedgerEntry(svc, {
    workspace_id: workspaceId,
    warehouse_product_id: productId,
    batch_id: batchId,
    movement_type: 'ADJUST',
    quantity: adjustmentQty,
    created_by: userId,
    reference_type: 'opname',
    notes,
  });
}

export function isUniqueViolation(error: any) {
  const code = String(error?.code || '').toLowerCase();
  const message = String(error?.message || '').toLowerCase();
  return code === '23505' || message.includes('duplicate key');
}

export async function deductBatchQuantityOrThrow(
  svc: ReturnType<typeof createServiceSupabase>,
  batchId: number,
  productId: number,
  quantity: number
) {
  const batch = await getBatchOrThrow(svc, batchId, productId);
  const currentQty = Number(batch.current_qty || 0);
  if (quantity > currentQty) {
    throw new Error(`Qty melebihi stok batch ${batch.batch_code} (${currentQty})`);
  }

  const { error } = await svc
    .from('warehouse_batches')
    .update({ current_qty: currentQty - quantity })
    .eq('id', batchId);
  if (error) throw error;

  return batch;
}

export async function incrementBatchQuantityOrThrow(
  svc: ReturnType<typeof createServiceSupabase>,
  batchId: number,
  productId: number,
  quantity: number,
) {
  const batch = await getBatchOrThrow(svc, batchId, productId);
  const nextQty = Number(batch.current_qty || 0) + Number(quantity || 0);
  if (nextQty < 0) {
    throw new Error(`Update menyebabkan stok batch ${batch.batch_code} menjadi negatif`);
  }

  const update: Record<string, any> = { current_qty: nextQty };
  if (nextQty > 0) update.is_active = true;

  const { error } = await svc
    .from('warehouse_batches')
    .update(update)
    .eq('id', batchId);
  if (error) throw error;

  return batch;
}

export const QUANTITY_EPSILON = 0.000001;

export function chunkArray<T>(items: T[], size: number) {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function getRpcErrorText(error: unknown) {
  if (!error || typeof error !== 'object') return '';
  const detail = error as { message?: unknown; details?: unknown; hint?: unknown };
  return [detail.message, detail.details, detail.hint].filter(Boolean).join(' | ');
}

export function isMissingScalevOrderIdColumnError(error: unknown) {
  const text = getRpcErrorText(error).toLowerCase();
  return text.includes('scalev_order_id') && text.includes('column');
}

export function isMissingScalevOrderIdParamError(error: unknown, functionName: string) {
  const text = getRpcErrorText(error).toLowerCase();
  return text.includes(functionName.toLowerCase()) && text.includes('p_scalev_order_id');
}

export function isMissingRpcFunctionError(error: unknown, functionName: string) {
  const text = getRpcErrorText(error).toLowerCase();
  return (
    text.includes(functionName.toLowerCase()) &&
    (text.includes('function') || text.includes('schema cache')) &&
    (text.includes('not find') || text.includes('does not exist') || text.includes('find the function'))
  );
}
