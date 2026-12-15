'use server';

import { createServiceSupabase } from './supabase-server';
import type { ReferenceType, ConversionSource } from './warehouse-ledger-types';
import { requireWarehousePermission, requireWarehouseAccess, assertWarehouseProductOwnership, assertWarehouseBatchOwnership } from './warehouse-access';
import { getCurrentUserId, insertLedgerEntry, deductBatchQuantityOrThrow, incrementBatchQuantityOrThrow, findOrCreateTargetBatch, recordStockAdjustInternal } from './warehouse-ledger-internal';
import { recordStockInInternal, createBatchInternal } from './warehouse-stock-movement-internal';
import { getCurrentUserName, notifyDirekturs, formatNotification } from './warehouse-notifications';

export async function recordStockIn(
  productId: number,
  batchId: number | null,
  quantity: number,
  referenceType: ReferenceType = 'manual',
  referenceId?: string,
  notes?: string,
) {
  const { workspaceId } = await requireWarehousePermission('wh:stock_masuk', 'Stock Masuk');
  const svc = createServiceSupabase();
  await Promise.all([
    assertWarehouseProductOwnership(svc, workspaceId, productId),
    assertWarehouseBatchOwnership(svc, workspaceId, batchId),
  ]);
  return recordStockInInternal(workspaceId, productId, batchId, quantity, referenceType, referenceId, notes);
}

export async function recordStockOut(
  productId: number,
  batchId: number | null,
  quantity: number,
  referenceType: ReferenceType = 'manual',
  referenceId?: string,
  notes?: string,
) {
  const { workspaceId } = await requireWarehousePermission('wh:stock_keluar', 'Stock Keluar');
  if (quantity <= 0) throw new Error('Stock OUT quantity must be positive');
  const svc = createServiceSupabase();
  await Promise.all([
    assertWarehouseProductOwnership(svc, workspaceId, productId),
    assertWarehouseBatchOwnership(svc, workspaceId, batchId),
  ]);
  const userId = await getCurrentUserId();

  // If no batch specified, use FIFO deduction
  if (!batchId) {
    const { data, error } = await svc
      .rpc('warehouse_deduct_fifo', {
        p_product_id: productId,
        p_quantity: quantity,
        p_reference_type: referenceType || 'manual',
        p_reference_id: referenceId || null,
        p_notes: notes || 'Manual stock out (FIFO)',
      });
    if (error) throw error;

    const { data: prod } = await svc.from('warehouse_products').select('name, warehouse, entity').eq('id', productId).single();
    if (prod) {
      const userName = await getCurrentUserName();
      notifyDirekturs(workspaceId, formatNotification('Stock Keluar', prod.name, -quantity, `${prod.warehouse} - ${prod.entity}`, userName));
    }
    return data;
  }

  // Specific batch deduction
  await deductBatchQuantityOrThrow(svc, batchId, productId, quantity);

  const result = await insertLedgerEntry(svc, {
    workspace_id: workspaceId,
    warehouse_product_id: productId,
    batch_id: batchId,
    movement_type: 'OUT',
    quantity: -quantity,
    reference_type: referenceType,
    reference_id: referenceId,
    notes,
    created_by: userId,
  });

  const { data: prod } = await svc.from('warehouse_products').select('name, warehouse, entity').eq('id', productId).single();
  if (prod) {
    const userName = await getCurrentUserName();
    notifyDirekturs(workspaceId, formatNotification('Stock Keluar', prod.name, -quantity, `${prod.warehouse} - ${prod.entity}`, userName));
  }

  return result;
}

export async function recordStockRTS(
  productId: number,
  batchId: number,
  quantity: number,
  resiNumber: string,
  notes?: string,
) {
  const { workspaceId } = await requireWarehousePermission('wh:stock_masuk', 'Stock RTS');
  if (quantity <= 0) throw new Error('RTS quantity must be positive');
  if (!resiNumber?.trim()) throw new Error('Nomor resi wajib diisi untuk RTS');
  if (!batchId) throw new Error('Batch wajib dipilih untuk RTS');
  const svc = createServiceSupabase();
  await Promise.all([
    assertWarehouseProductOwnership(svc, workspaceId, productId),
    assertWarehouseBatchOwnership(svc, workspaceId, batchId),
  ]);
  const userId = await getCurrentUserId();

  await incrementBatchQuantityOrThrow(svc, batchId, productId, quantity);

  const result = await insertLedgerEntry(svc, {
    workspace_id: workspaceId,
    warehouse_product_id: productId,
    batch_id: batchId,
    movement_type: 'IN',
    quantity: quantity,
    reference_type: 'rts',
    reference_id: resiNumber.trim(),
    notes: notes ? `RTS: ${notes}` : `RTS resi: ${resiNumber.trim()}`,
    created_by: userId,
  });

  const { data: prod } = await svc.from('warehouse_products').select('name, warehouse, entity').eq('id', productId).single();
  if (prod) {
    const userName = await getCurrentUserName();
    notifyDirekturs(workspaceId, formatNotification('Stock Masuk (RTS)', prod.name, quantity, `${prod.warehouse} - ${prod.entity}`, userName, `Resi: ${resiNumber.trim()}`));
  }

  return result;
}

export async function recordStockAdjust(
  productId: number,
  batchId: number | null,
  adjustmentQty: number,
  notes?: string,
) {
  const { workspaceId } = await requireWarehouseAccess('Adjust Stock');
  const svc = createServiceSupabase();
  await Promise.all([
    assertWarehouseProductOwnership(svc, workspaceId, productId),
    assertWarehouseBatchOwnership(svc, workspaceId, batchId),
  ]);
  return recordStockAdjustInternal(workspaceId, productId, batchId, adjustmentQty, notes);
}

export async function recordTransfer(
  productId: number,
  batchId: number | null,
  quantity: number,
  fromEntity: string,
  toEntity: string,
  fromWarehouse: string = 'BTN',
  toWarehouse: string = 'BTN',
  notes?: string,
) {
  const { workspaceId } = await requireWarehousePermission('wh:transfer', 'Transfer Stock');
  if (quantity <= 0) throw new Error('Transfer quantity must be positive');
  const svc = createServiceSupabase();
  const userId = await getCurrentUserId();

  const { data: sourceProduct, error: sourceErr } = await svc
    .from('warehouse_products')
    .select('id, name, warehouse, entity')
    .eq('id', productId)
    .eq('owner_workspace_id', workspaceId)
    .single();
  if (sourceErr || !sourceProduct) throw new Error('Produk sumber tidak ditemukan');

  const { data: targetProduct, error: targetErr } = await svc
    .from('warehouse_products')
    .select('id, name')
    .eq('name', sourceProduct.name)
    .eq('entity', toEntity)
    .eq('warehouse', toWarehouse)
    .eq('owner_workspace_id', workspaceId)
    .maybeSingle();
  if (targetErr) throw targetErr;
  if (!targetProduct) {
    throw new Error(`Produk ${sourceProduct.name} belum tersedia di ${toWarehouse} - ${toEntity}`);
  }

  // Create transfer record
  const { data: transfer, error: tErr } = await svc
    .from('warehouse_transfers')
    .insert({
      workspace_id: workspaceId,
      from_entity: fromEntity,
      to_entity: toEntity,
      from_warehouse: fromWarehouse,
      to_warehouse: toWarehouse,
      warehouse_product_id: productId,
      batch_id: batchId,
      quantity,
      notes,
    })
    .select()
    .single();
  if (tErr) throw tErr;

  let targetBatchId: number | null = null;
  let sourceBatchLabel = '';

  // Update batch qty (deduct from source) and mirror batch to target when available
  if (batchId) {
    const sourceBatch = await deductBatchQuantityOrThrow(svc, batchId, productId, quantity);
    sourceBatchLabel = sourceBatch.batch_code || '';

    const targetBatch = await findOrCreateTargetBatch(
      svc,
      targetProduct.id,
      sourceBatch.batch_code,
      sourceBatch.expired_date || null,
      sourceBatch.cost_per_unit ?? null,
    );
    targetBatchId = targetBatch.id;

    const { error: targetBatchErr } = await svc
      .from('warehouse_batches')
      .update({ current_qty: Number(targetBatch.current_qty || 0) + quantity })
      .eq('id', targetBatch.id);
    if (targetBatchErr) throw targetBatchErr;
  }

  // Ledger: OUT from source
  await insertLedgerEntry(svc, {
    workspace_id: workspaceId,
    warehouse_product_id: productId,
    batch_id: batchId,
    movement_type: 'TRANSFER_OUT',
    quantity: -quantity,
    reference_type: 'transfer',
    reference_id: String(transfer.id),
    notes: `Transfer to ${toEntity} (${toWarehouse})`,
    created_by: userId,
  });

  // Ledger: IN to target
  await insertLedgerEntry(svc, {
    workspace_id: workspaceId,
    warehouse_product_id: targetProduct.id,
    batch_id: targetBatchId,
    movement_type: 'TRANSFER_IN',
    quantity,
    reference_type: 'transfer',
    reference_id: String(transfer.id),
    notes: `Transfer from ${fromEntity} (${fromWarehouse})${sourceBatchLabel ? ` — batch ${sourceBatchLabel}` : ''}`,
    created_by: userId,
  });

  if (sourceProduct) {
    const userName = await getCurrentUserName();
    notifyDirekturs(workspaceId, formatNotification('Transfer', sourceProduct.name, quantity, `${fromEntity} → ${toEntity}`, userName, `Dari: ${fromWarehouse} - ${fromEntity}\nKe: ${toWarehouse} - ${toEntity}`));
  }

  return transfer;
}

export async function recordConversion(
  sources: ConversionSource[],
  targetProductId: number,
  targetQty: number,
  targetBatchCode?: string,
  targetExpiredDate?: string | null,
  notes?: string,
) {
  const { workspaceId } = await requireWarehousePermission('wh:konversi', 'Konversi Produk');
  if (sources.length === 0) throw new Error('At least one source required');
  if (targetQty <= 0) throw new Error('Target quantity must be positive');
  for (const s of sources) {
    if (!s.batchId) throw new Error('Batch sumber wajib dipilih untuk setiap bahan konversi.');
    if (s.quantity <= 0) throw new Error('Source quantities must be positive');
  }

  const svc = createServiceSupabase();
  await Promise.all([
    assertWarehouseProductOwnership(svc, workspaceId, targetProductId),
    ...sources.map(async (source) => {
      await assertWarehouseProductOwnership(svc, workspaceId, source.productId);
      await assertWarehouseBatchOwnership(svc, workspaceId, source.batchId);
    }),
  ]);
  const userId = await getCurrentUserId();
  const refId = `conv-${Date.now()}`;

  // Deduct each source
  for (const src of sources) {
    const batchId = src.batchId;
    if (batchId == null) throw new Error('Batch sumber wajib dipilih untuk setiap bahan konversi.');
    await deductBatchQuantityOrThrow(svc, batchId, src.productId, src.quantity);

    await insertLedgerEntry(svc, {
      workspace_id: workspaceId,
      warehouse_product_id: src.productId,
      batch_id: batchId,
      movement_type: 'OUT',
      quantity: -src.quantity,
      reference_type: 'manual',
      reference_id: refId,
      notes: `Konversi keluar: ${src.quantity} unit`,
      created_by: userId,
    });
  }

  // Create or find target batch
  let targetBatchId: number | null = null;
  if (targetBatchCode) {
    const targetBatch = await findOrCreateTargetBatch(
      svc,
      targetProductId,
      targetBatchCode,
      targetExpiredDate || null,
    );
    targetBatchId = targetBatch.id;

    const { error: targetBatchErr } = await svc
      .from('warehouse_batches')
      .update({ current_qty: Number(targetBatch.current_qty || 0) + targetQty })
      .eq('id', targetBatch.id);
    if (targetBatchErr) throw targetBatchErr;
  }

  // Ledger IN for target
  await insertLedgerEntry(svc, {
    workspace_id: workspaceId,
    warehouse_product_id: targetProductId,
    batch_id: targetBatchId,
    movement_type: 'IN',
    quantity: targetQty,
    reference_type: 'manual',
    reference_id: refId,
    notes: notes || `Konversi masuk: ${targetQty} unit dari produk lain`,
    created_by: userId,
  });

  return { reference_id: refId };
}

export async function getDisposeBatchOptions(productId: number) {
  const { workspaceId } = await requireWarehousePermission('wh:dispose', 'Dispose Stock');
  const svc = createServiceSupabase();
  await assertWarehouseProductOwnership(svc, workspaceId, productId);
  const options: { id: number; batch_code: string; current_qty: number; expired_date: string | null }[] = [];
  const pageSize = 250;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await svc.from('warehouse_batches')
      .select('id, batch_code, current_qty, expired_date')
      .eq('workspace_id', workspaceId).eq('warehouse_product_id', productId)
      .eq('is_active', true).gt('current_qty', 0)
      .order('expired_date', { ascending: true, nullsFirst: false }).order('created_at').order('id')
      .range(offset, offset + pageSize - 1);
    if (error) throw error;
    options.push(...data);
    if (data.length < pageSize) break;
  }
  if (options.length) return { requiresBatch: true, options };
  const { data: history, error } = await svc.from('warehouse_batches')
    .select('id').eq('workspace_id', workspaceId).eq('warehouse_product_id', productId).limit(1);
  if (error) throw error;
  return { requiresBatch: history.length > 0, options };
}

export async function recordDispose(
  productId: number,
  batchId: number | null,
  quantity: number,
  reason: string | undefined,
  operationId: string,
) {
  const { workspaceId } = await requireWarehousePermission('wh:dispose', 'Dispose Stock');
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Dispose quantity must be positive');
  const svc = createServiceSupabase();
  await Promise.all([
    assertWarehouseProductOwnership(svc, workspaceId, productId),
    assertWarehouseBatchOwnership(svc, workspaceId, batchId),
  ]);
  const userId = await getCurrentUserId();

  if (!userId) throw new Error('Pengguna tidak ditemukan.');
  if (typeof operationId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operationId)) {
    throw new Error('Muat ulang halaman untuk memulai Dispose.');
  }
  const { data: result, error } = await svc.rpc('warehouse_dispose_stock', {
    p_workspace_id: workspaceId,
    p_product_id: productId,
    p_batch_id: batchId ?? null,
    p_quantity: quantity,
    p_actor_id: userId,
    p_reason: reason ?? null,
    p_operation_id: operationId,
  });
  if (error) throw new Error(error.message);
  if (!result?.entry) throw new Error('Hasil Dispose tidak tersedia. Periksa Ledger sebelum mencoba lagi.');

  if (result.replayed) return result.entry;

  const { data: prod } = await svc.from('warehouse_products').select('name, warehouse, entity').eq('id', productId).single();
  if (prod) {
    const userName = await getCurrentUserName();
    notifyDirekturs(workspaceId, formatNotification('Dispose', prod.name, -quantity, `${prod.warehouse} - ${prod.entity}`, userName, reason ? `Alasan: ${reason}` : undefined));
  }

  return result.entry;
}

export async function createBatch(
  productId: number,
  batchCode: string,
  expiredDate: string | null,
  initialQty: number = 0,
  notes?: string,
) {
  const { workspaceId } = await requireWarehousePermission('wh:stock_masuk', 'Batch Stock');
  const svc = createServiceSupabase();
  await assertWarehouseProductOwnership(svc, workspaceId, productId);
  return createBatchInternal(workspaceId, productId, batchCode, expiredDate, initialQty, notes);
}
