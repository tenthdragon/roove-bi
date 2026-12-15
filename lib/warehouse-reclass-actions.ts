'use server';

import { createServiceSupabase } from './supabase-server';
import { requireWarehouseAccess, requireWarehousePermission } from './warehouse-access';
import { getCurrentUserId } from './warehouse-ledger-internal';
import { getCurrentUserName, notifyDirektursWithMarkup } from './warehouse-notifications';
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
  source_expired_date_snapshot: string | null;
  requested_target_category: string | null;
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

  const category = input.targetCategory?.trim().toLowerCase() || null;
  if (!input.targetProductId && !category) throw new Error('Kategori tujuan reklasifikasi wajib dipilih.');

  // Both inserts must commit together. Never retry a failed RPC as separate writes.
  const { data, error } = await svc.rpc('warehouse_create_reclassification', {
    p_workspace_id: workspaceId,
    p_actor_id: userId,
    p_source_product_id: input.sourceProductId,
    p_source_batch_id: input.sourceBatchId ?? null,
    p_target_product_id: input.targetProductId ?? null,
    p_target_category: category,
    p_quantity: quantity,
    p_reason: input.reason.trim(),
    p_notes: input.notes?.trim() || null,
  });
  if (error) throw new Error(error.message);
  const request: RequestRecord = data;
  if (!request?.id) throw new Error('Respons penyimpanan tidak lengkap. Periksa daftar permintaan sebelum mengulangi.');

  const userName = await getCurrentUserName();
  const time = new Date(request.requested_at).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  await notifyDirektursWithMarkup(workspaceId,
    `📌 <b>Request Reklasifikasi Stock</b>\n` +
    `Request ID: ${request.id}\n` +
    `Dari: ${request.source_product_name_snapshot} (${request.source_category_snapshot})\n` +
    `Ke: ${request.target_product_name_snapshot} (${request.target_category_snapshot})\n` +
    `Gudang: ${request.source_warehouse_snapshot} - ${request.source_entity_snapshot}\n` +
    `Qty: ${Number(request.quantity).toLocaleString('id-ID')}\n` +
    `Batch: ${request.source_batch_code_snapshot || '-'}\n` +
    `Auto-create target: ${request.target_product_auto_created ? 'ya' : 'tidak'}\n` +
    `Alasan: ${request.reason}\n` +
    `Oleh: ${userName}\n` +
    `Waktu: ${time}`,
    {
      inline_keyboard: [[
        { text: '✅ Approve', callback_data: `reclass:approve:${request.id}` },
        { text: '❌ Reject', callback_data: `reclass:reject:${request.id}` },
      ]],
    }
  );

  return request;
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
