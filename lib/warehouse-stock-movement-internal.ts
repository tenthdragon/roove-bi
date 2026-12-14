// Internal stock receipt/batch primitives for already-authorized server callers.
// No 'use server' directive; permission and workspace checks remain at the caller.
import { createServiceSupabase } from './supabase-server';
import type { ReferenceType } from './warehouse-ledger-types';
import { getCurrentUserId, insertLedgerEntry, incrementBatchQuantityOrThrow, findOrCreateTargetBatch } from './warehouse-ledger-internal';
import { getCurrentUserName, notifyDirekturs, formatNotification } from './warehouse-notifications';

export async function recordStockInInternal(
  workspaceId: string,
  productId: number,
  batchId: number | null,
  quantity: number,
  referenceType: ReferenceType = 'manual',
  referenceId?: string,
  notes?: string,
) {
  if (quantity <= 0) throw new Error('Stock IN quantity must be positive');
  const svc = createServiceSupabase();
  const userId = await getCurrentUserId();

  // Update batch qty if batch specified
  if (batchId) {
    await incrementBatchQuantityOrThrow(svc, batchId, productId, quantity);
  }

  const result = await insertLedgerEntry(svc, {
    workspace_id: workspaceId,
    warehouse_product_id: productId,
    batch_id: batchId,
    movement_type: 'IN',
    quantity: quantity,
    reference_type: referenceType,
    reference_id: referenceId,
    notes,
    created_by: userId,
  });

  // Notify direktur (fire-and-forget)
  const { data: prod } = await svc.from('warehouse_products').select('name, warehouse, entity').eq('id', productId).single();
  if (prod) {
    const userName = await getCurrentUserName();
    notifyDirekturs(workspaceId, formatNotification('Stock Masuk', prod.name, quantity, `${prod.warehouse} - ${prod.entity}`, userName));
  }

  return result;
}

export async function createBatchInternal(
  workspaceId: string,
  productId: number,
  batchCode: string,
  expiredDate: string | null,
  initialQty: number = 0,
  notes?: string,
) {
  const svc = createServiceSupabase();
  const normalizedBatchCode = batchCode.trim();
  const normalizedNotes = notes?.trim();
  if (!normalizedBatchCode) throw new Error('Kode batch wajib diisi');

  const batch = await findOrCreateTargetBatch(
    svc,
    productId,
    normalizedBatchCode,
    expiredDate || undefined,
  );

  // If initial qty > 0, create ledger entry
  if (initialQty > 0) {
    if (batch.created) {
      const { error } = await svc
        .from('warehouse_batches')
        .update({ initial_qty: initialQty })
        .eq('id', batch.id);
      if (error) throw error;
    }

    await recordStockInInternal(
      workspaceId,
      productId,
      batch.id,
      initialQty,
      'manual',
      undefined,
      normalizedNotes || (
        batch.created
          ? `Initial stock for batch ${normalizedBatchCode}`
          : `Stock masuk tambahan untuk batch ${normalizedBatchCode}`
      ),
    );
  }

  return batch;
}
