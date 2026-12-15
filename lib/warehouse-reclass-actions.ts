'use server';

import { createServiceSupabase } from './supabase-server';
import { requireWarehouseAccess, requireWarehousePermission } from './warehouse-access';
import { getCurrentBalance, getCurrentUserId, isUniqueViolation } from './warehouse-ledger-internal';
import { getCurrentUserName, notifyDirektursWithMarkup } from './warehouse-notifications';
import { loadWarehouseProductsByIds, warehouseProductColumns, type WarehouseProduct } from './warehouse-products-internal';
import { approveStockReclassRequestAsActor, rejectStockReclassRequestAsActor } from './warehouse-reclass-internal';
import type { OperationalProfile, StockReclassRow } from './warehouse-reclass-types';

type Service = ReturnType<typeof createServiceSupabase>;
type RequestRecord = Omit<StockReclassRow,
  'requested_by_profile' | 'approved_by_profile' | 'rejected_by_profile' |
  'source_operational_profile' | 'target_operational_profile'> & {
  workspace_id: string;
  source_warehouse_product_id: number;
  target_warehouse_product_id: number;
  source_batch_id: number | null;
  requested_by: string | null;
  approved_by: string | null;
  rejected_by: string | null;
  applied_by: string | null;
};

// The view has no workspace column. Only pass IDs returned by an ownership query.
const pageSize = 200;
async function profilesForOwnedProducts(svc: Service, ownedIds: number[]) {
  const profiles: OperationalProfile[] = [];
  for (let offset = 0; offset < ownedIds.length; offset += pageSize) {
    const { data, error } = await svc.from('v_warehouse_product_operational_profiles')
      .select('*').in('product_id', ownedIds.slice(offset, offset + pageSize))
      .order('category').order('product_name');
    if (error) throw error;
    profiles.push(...(data ?? []));
  }
  if (ownedIds.length > pageSize) {
    profiles.sort((a, b) => a.category.localeCompare(b.category, 'id') || a.product_name.localeCompare(b.product_name, 'id'));
  }
  return profiles;
}

export async function getWarehouseProductOperationalProfiles(productIds?: number[]) {
  const { workspaceId } = await requireWarehouseAccess('Produk Gudang');
  const svc = createServiceSupabase();
  const ownedIds: number[] = [];
  if (productIds?.length) {
    const ids = [...new Set(productIds.filter(id => Number.isSafeInteger(id) && id > 0))];
    for (let offset = 0; offset < ids.length; offset += pageSize) {
      const { data, error } = await svc.from('warehouse_products').select('id')
        .eq('owner_workspace_id', workspaceId).in('id', ids.slice(offset, offset + pageSize));
      if (error) throw error;
      for (const row of data ?? []) ownedIds.push(Number(row.id));
    }
  } else {
    for (;;) {
      const { data, error } = await svc.from('warehouse_products').select('id')
        .eq('owner_workspace_id', workspaceId).gt('id', ownedIds.at(-1) ?? 0)
        .order('id').limit(pageSize);
      if (error) throw error;
      for (const row of data ?? []) ownedIds.push(Number(row.id));
      if (!data || data.length < pageSize) break;
    }
  }
  return profilesForOwnedProducts(svc, ownedIds);
}

export async function getStockReclassRequests(status?: StockReclassRow['status']) {
  const { workspaceId } = await requireWarehouseAccess('Reklasifikasi Stock');
  const svc = createServiceSupabase();
  let query = svc.from('warehouse_stock_reclass_requests').select('*')
    .eq('workspace_id', workspaceId).order('requested_at', { ascending: false }).limit(200);
  if (status) query = query.eq('status', status);
  const { data, error } = await query;
  if (error) throw error;
  const rows: RequestRecord[] = data ?? [];
  if (!rows.length) return [];

  const productIds = [...new Set(rows.flatMap(row => [row.source_warehouse_product_id, row.target_warehouse_product_id]))];
  const userIds = [...new Set(rows.flatMap(row => [row.requested_by, row.approved_by, row.rejected_by, row.applied_by])
    .filter((id): id is string => Boolean(id)))];
  const batchIds = [...new Set(rows.map(row => row.source_batch_id).filter((id): id is number => id != null))];

  const [productsRes, profilesRes, batchesRes] = await Promise.all([
    svc.from('warehouse_products').select('id, name, category, entity, warehouse')
      .eq('owner_workspace_id', workspaceId).in('id', productIds),
    userIds.length ? svc.from('profiles').select('id, full_name, email').in('id', userIds) : null,
    batchIds.length ? svc.from('warehouse_batches').select('id, batch_code, expired_date')
      .eq('workspace_id', workspaceId).in('id', batchIds) : null,
  ]);
  if (productsRes.error) throw productsRes.error;
  if (profilesRes?.error) throw profilesRes.error;
  if (batchesRes?.error) throw batchesRes.error;
  const productMap = new Map((productsRes.data ?? []).map(row => [Number(row.id), row]));
  const profileMap = new Map((profilesRes?.data ?? []).map(row => [row.id, row]));
  const batchMap = new Map((batchesRes?.data ?? []).map(row => [Number(row.id), row]));
  const profiles = await profilesForOwnedProducts(svc, [...productMap.keys()]);
  const operationalProfileMap = new Map(profiles.map(row => [Number(row.product_id), row]));

  return rows.map(row => ({
    ...row,
    source_product: productMap.get(Number(row.source_warehouse_product_id)) || null,
    target_product: productMap.get(Number(row.target_warehouse_product_id)) || null,
    source_operational_profile: operationalProfileMap.get(Number(row.source_warehouse_product_id)) || null,
    target_operational_profile: operationalProfileMap.get(Number(row.target_warehouse_product_id)) || null,
    source_batch: row.source_batch_id ? (batchMap.get(Number(row.source_batch_id)) || null) : null,
    requested_by_profile: row.requested_by ? (profileMap.get(row.requested_by) || null) : null,
    approved_by_profile: row.approved_by ? (profileMap.get(row.approved_by) || null) : null,
    rejected_by_profile: row.rejected_by ? (profileMap.get(row.rejected_by) || null) : null,
    applied_by_profile: row.applied_by ? (profileMap.get(row.applied_by) || null) : null,
  }));
}

interface WarehouseStockReclassRequestInput {
  sourceProductId: number;
  sourceBatchId?: number | null;
  targetProductId?: number | null;
  targetCategory?: string | null;
  quantity: number;
  reason: string;
  notes?: string | null;
}

async function resolveOrCreateStockReclassTargetProduct(
  svc: Service,
  sourceProduct: WarehouseProduct,
  targetCategory: string,
  workspaceId: string,
) {
  const normalizedTargetCategory = String(targetCategory || '').trim().toLowerCase();
  const normalizedSourceCategory = String(sourceProduct?.category || '').trim().toLowerCase();

  if (!normalizedTargetCategory) {
    throw new Error('Kategori tujuan reklasifikasi wajib dipilih.');
  }
  if (!normalizedSourceCategory) {
    throw new Error('Kategori produk sumber belum terisi.');
  }
  if (normalizedTargetCategory === normalizedSourceCategory) {
    throw new Error('Kategori tujuan harus berbeda dari kategori sumber.');
  }

  const findTarget = () => svc
    .from('warehouse_products')
    .select(warehouseProductColumns)
    .eq('name', sourceProduct.name)
    .eq('entity', sourceProduct.entity)
    .eq('warehouse', sourceProduct.warehouse)
    .eq('category', normalizedTargetCategory)
    .eq('owner_workspace_id', workspaceId)
    .maybeSingle();
  const { data: existing, error: existingErr } = await findTarget();
  if (existingErr) throw existingErr;
  if (existing) {
    return { product: existing, autoCreated: false };
  }

  const insertRow = {
    name: sourceProduct.name,
    sku: sourceProduct.sku || null,
    category: normalizedTargetCategory,
    unit: sourceProduct.unit || 'pcs',
    price_list: Number(sourceProduct.price_list || 0),
    reorder_threshold: Number(sourceProduct.reorder_threshold || 0),
    entity: sourceProduct.entity,
    warehouse: sourceProduct.warehouse,
    scalev_product_names: [],
    is_active: true,
    hpp: Number(sourceProduct.hpp || 0),
    vendor: sourceProduct.vendor || null,
    vendor_id: sourceProduct.vendor_id || null,
    brand_id: sourceProduct.brand_id || null,
    owner_workspace_id: workspaceId,
  };

  const { data: created, error: createErr } = await svc
    .from('warehouse_products')
    .insert(insertRow)
    .select(warehouseProductColumns)
    .single();
  if (createErr) {
    if (!isUniqueViolation(createErr)) throw createErr;

    const { data: existingAfterRace, error: existingAfterRaceErr } = await findTarget();
    if (existingAfterRaceErr) throw existingAfterRaceErr;
    if (!existingAfterRace) throw createErr;
    return { product: existingAfterRace, autoCreated: false };
  }

  return { product: created, autoCreated: true };
}

function validateStockReclassProducts(source: WarehouseProduct, target: WarehouseProduct) {
  if (!source) throw new Error('Produk sumber tidak ditemukan.');
  if (!target) throw new Error('Produk target tidak ditemukan.');
  if (!source.is_active) throw new Error('Produk sumber sudah nonaktif.');
  if (!target.is_active) throw new Error('Produk target sudah nonaktif.');
  if (Number(source.id) === Number(target.id)) {
    throw new Error('Produk sumber dan target harus berbeda.');
  }
  const sourceCategory = String(source.category || '').trim().toLowerCase();
  const targetCategory = String(target.category || '').trim().toLowerCase();
  if (!sourceCategory || !targetCategory) {
    throw new Error('Kategori produk sumber dan target wajib terisi.');
  }
  if (sourceCategory === targetCategory) {
    throw new Error('Reklasifikasi harus mengubah kategori produk.');
  }
  if (source.entity !== target.entity || source.warehouse !== target.warehouse) {
    throw new Error('Produk sumber dan target harus berada di gudang/entity yang sama.');
  }
}

export async function createStockReclassRequest(input: WarehouseStockReclassRequestInput) {
  const { workspaceId } = await requireWarehousePermission('wh:reclass_request', 'Reklasifikasi Stock');

  const quantity = Number(input.quantity || 0);
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Quantity harus lebih besar dari 0.');
  if (!input.reason?.trim()) throw new Error('Alasan reklasifikasi wajib diisi.');
  if (!Number.isSafeInteger(input.sourceProductId) || input.sourceProductId <= 0) {
    throw new Error('Produk sumber tidak ditemukan.');
  }
  if (input.sourceBatchId != null && (!Number.isSafeInteger(input.sourceBatchId) || input.sourceBatchId <= 0)) {
    throw new Error('Batch tidak ditemukan');
  }
  if (input.targetProductId != null && (!Number.isSafeInteger(input.targetProductId) || input.targetProductId <= 0)) {
    throw new Error('Produk target tidak ditemukan.');
  }

  const svc = createServiceSupabase();
  const userId = await getCurrentUserId();
  if (!userId) throw new Error('Pengguna tidak ditemukan.');

  const products = await loadWarehouseProductsByIds(
    svc,
    [input.sourceProductId, input.targetProductId || 0],
    workspaceId,
  );
  const sourceProduct = products.get(Number(input.sourceProductId));
  if (!sourceProduct) throw new Error('Produk sumber tidak ditemukan.');
  if (!sourceProduct.is_active) throw new Error('Produk sumber sudah nonaktif.');

  const targetCategory = input.targetCategory?.trim().toLowerCase() || '';
  let targetProduct = input.targetProductId ? products.get(input.targetProductId) : undefined;
  if (input.targetProductId && !targetProduct) throw new Error('Produk target tidak ditemukan.');
  if (targetProduct) {
    if (targetCategory && targetCategory !== targetProduct.category) {
      throw new Error('Kategori tujuan tidak cocok dengan produk target yang dipilih.');
    }
    validateStockReclassProducts(sourceProduct, targetProduct);
  } else if (!targetCategory) {
    throw new Error('Kategori tujuan reklasifikasi wajib dipilih.');
  }

  // Validate availability before a request can create a new product identity.
  let sourceBatch = null;
  if (input.sourceBatchId) {
    const { data: batch, error } = await svc.from('warehouse_batches')
      .select('batch_code, expired_date, current_qty, warehouse_product_id')
      .eq('workspace_id', workspaceId).eq('id', input.sourceBatchId).maybeSingle();
    if (error) throw error;
    if (!batch) throw new Error('Batch tidak ditemukan');
    if (Number(batch.warehouse_product_id) !== Number(sourceProduct.id)) {
      throw new Error('Batch tidak cocok dengan produk yang dipilih');
    }
    sourceBatch = batch;
    if (quantity > Number(sourceBatch.current_qty || 0)) {
      throw new Error(`Qty melebihi stok batch ${sourceBatch.batch_code} (${sourceBatch.current_qty}).`);
    }
  } else {
    const currentBalance = await getCurrentBalance(svc, workspaceId, Number(sourceProduct.id));
    if (quantity > currentBalance) {
      throw new Error(`Qty melebihi saldo produk sumber (${currentBalance}).`);
    }
  }

  let targetProductAutoCreated = false;
  if (!targetProduct) {
    const resolved = await resolveOrCreateStockReclassTargetProduct(svc, sourceProduct, targetCategory, workspaceId);
    targetProduct = resolved.product;
    targetProductAutoCreated = resolved.autoCreated;
    validateStockReclassProducts(sourceProduct, targetProduct);
  }

  const nowIso = new Date().toISOString();
  const { data, error } = await svc
    .from('warehouse_stock_reclass_requests')
    .insert({
      workspace_id: workspaceId,
      source_warehouse_product_id: Number(sourceProduct.id),
      source_batch_id: input.sourceBatchId ? Number(input.sourceBatchId) : null,
      target_warehouse_product_id: Number(targetProduct.id),
      requested_target_category: targetProduct.category,
      target_product_auto_created: targetProductAutoCreated,
      quantity,
      reason: input.reason.trim(),
      notes: input.notes?.trim() || null,
      requested_by: userId,
      requested_at: nowIso,
      source_product_name_snapshot: sourceProduct.name,
      source_category_snapshot: sourceProduct.category,
      source_entity_snapshot: sourceProduct.entity,
      source_warehouse_snapshot: sourceProduct.warehouse,
      target_product_name_snapshot: targetProduct.name,
      target_category_snapshot: targetProduct.category,
      target_entity_snapshot: targetProduct.entity,
      target_warehouse_snapshot: targetProduct.warehouse,
      source_batch_code_snapshot: sourceBatch?.batch_code || null,
      source_expired_date_snapshot: sourceBatch?.expired_date || null,
      updated_at: nowIso,
    })
    .select()
    .single();
  if (error) throw error;

  const userName = await getCurrentUserName();
  const time = new Date(nowIso).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  await notifyDirektursWithMarkup(workspaceId,
    `📌 <b>Request Reklasifikasi Stock</b>\n` +
    `Request ID: ${data.id}\n` +
    `Dari: ${sourceProduct.name} (${sourceProduct.category})\n` +
    `Ke: ${targetProduct.name} (${targetProduct.category})\n` +
    `Gudang: ${sourceProduct.warehouse} - ${sourceProduct.entity}\n` +
    `Qty: ${quantity.toLocaleString('id-ID')}\n` +
    `Batch: ${sourceBatch?.batch_code || '-'}\n` +
    `Auto-create target: ${targetProductAutoCreated ? 'ya' : 'tidak'}\n` +
    `Alasan: ${input.reason.trim()}\n` +
    `Oleh: ${userName}\n` +
    `Waktu: ${time}`,
    {
      inline_keyboard: [[
        { text: '✅ Approve', callback_data: `reclass:approve:${data.id}` },
        { text: '❌ Reject', callback_data: `reclass:reject:${data.id}` },
      ]],
    }
  );

  return data;
}

export async function approveStockReclassRequest(requestId: number) {
  const { workspaceId } = await requireWarehousePermission('wh:reclass_approve', 'Approve Reklasifikasi Stock');
  const userId = await getCurrentUserId();
  if (!userId) throw new Error('Pengguna tidak ditemukan.');
  const approverName = await getCurrentUserName();
  return approveStockReclassRequestAsActor(requestId, {
    id: userId,
    displayName: approverName,
  }, workspaceId);
}

export async function rejectStockReclassRequest(requestId: number, rejectionReason?: string | null) {
  const { workspaceId } = await requireWarehousePermission('wh:reclass_approve', 'Reject Reklasifikasi Stock');
  const userId = await getCurrentUserId();
  if (!userId) throw new Error('Pengguna tidak ditemukan.');
  const rejectorName = await getCurrentUserName();
  return rejectStockReclassRequestAsActor(requestId, {
    id: userId,
    displayName: rejectorName,
  }, rejectionReason, workspaceId);
}
