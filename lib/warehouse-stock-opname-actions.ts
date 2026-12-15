'use server';

import { createServiceSupabase } from './supabase-server';
import { requireWarehouseAccess, requireWarehousePermission } from './warehouse-access';
import {
  getCurrentUserId,
  getWarehouseMutationErrorMessage,
  isUniqueViolation,
  findOrCreateTargetBatch,
  recordStockAdjustInternal,
  type WarehouseMutationResult,
} from './warehouse-ledger-internal';

async function recordStockOpnameAdjustInternal(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  item: {
    warehouse_product_id?: number | null;
    selisih?: number | null;
    opname_label?: string | null;
    product_name?: string | null;
    sebelum_so?: number | null;
    sesudah_so?: number | null;
  },
  sessionId: number,
) {
  const productId = Number(item.warehouse_product_id || 0);
  const adjustmentQty = Number(item.selisih || 0);
  if (!productId || adjustmentQty === 0) return;

  const baseNote = `[SO#${sessionId}] Stock Opname: ${item.opname_label} — ${item.product_name} (${item.sebelum_so} → ${item.sesudah_so})`;
  const { data: batchRows, error: batchErr } = await svc
    .from('warehouse_batches')
    .select('id, batch_code, current_qty, created_at')
    .eq('warehouse_product_id', productId)
    .eq('is_active', true)
    .order('expired_date', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true });
  if (batchErr) throw batchErr;

  const activeBatches = batchRows || [];
  const positiveBatches = activeBatches.filter((batch: any) => Number(batch.current_qty || 0) > 0);

  if (adjustmentQty < 0 && positiveBatches.length > 0) {
    let remaining = Math.abs(adjustmentQty);
    const availableQty = positiveBatches.reduce((sum: number, batch: any) => sum + Number(batch.current_qty || 0), 0);
    if (availableQty < remaining) {
      throw new Error(
        `Stok batch ${item.product_name} tidak cukup untuk sync hasil SO. Batch tersedia ${availableQty}, sedangkan koreksi SO ${remaining}.`
      );
    }

    for (const batch of positiveBatches) {
      if (remaining <= 0) break;
      const batchQty = Number(batch.current_qty || 0);
      if (batchQty <= 0) continue;

      const deductedQty = Math.min(batchQty, remaining);
      await recordStockAdjustInternal(workspaceId,
        productId,
        Number(batch.id),
        -deductedQty,
        `${baseNote} • Batch ${batch.batch_code}`,
      );
      remaining -= deductedQty;
    }
    return;
  }

  if (adjustmentQty > 0 && activeBatches.length > 0) {
    const adjustmentBatchCode = `SO-ADJ-${sessionId}`;
    const adjustmentBatch = await findOrCreateTargetBatch(svc, productId, adjustmentBatchCode, null);
    await recordStockAdjustInternal(workspaceId,
      productId,
      Number(adjustmentBatch.id),
      adjustmentQty,
      `${baseNote} • Batch ${adjustmentBatchCode}`,
    );
    return;
  }

  await recordStockAdjustInternal(workspaceId, productId, null, adjustmentQty, baseNote);
}

export async function getActiveSOSession() {
  const { workspaceId } = await requireWarehouseAccess('Stock Opname');
  const svc = createServiceSupabase();
  return getLatestUsableActiveSOSession(svc, workspaceId);
}

export async function getSOSessionItems(sessionId: number) {
  const { workspaceId } = await requireWarehouseAccess('Stock Opname');
  const svc = createServiceSupabase();
  const { data, error, count } = await svc
    .from('warehouse_stock_opname')
    .select('*', { count: 'exact' })
    .eq('workspace_id', workspaceId)
    .eq('session_id', sessionId)
    .order('product_name');
  if (error) throw error;
  if (!data || count !== data.length) throw new Error('Daftar item stock opname tidak lengkap.');
  return data;
}

async function getSOSessionItemCount(
  svc: ReturnType<typeof createServiceSupabase>,
  sessionId: number,
  workspaceId: string,
) {
  const { count, error } = await svc
    .from('warehouse_stock_opname')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId)
    .eq('session_id', sessionId);
  if (error) throw error;
  return count || 0;
}

async function deleteEmptySOSession(
  svc: ReturnType<typeof createServiceSupabase>,
  sessionId: number,
  workspaceId: string,
) {
  const { error: deleteRowsErr } = await svc
    .from('warehouse_stock_opname')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('session_id', sessionId);
  if (deleteRowsErr) throw deleteRowsErr;

  const { error: deleteSessionErr } = await svc
    .from('warehouse_stock_opname_sessions')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('id', sessionId)
    .in('status', ['counting', 'reviewing']);
  if (deleteSessionErr) throw deleteSessionErr;
}

async function getLatestUsableActiveSOSession(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
) {
  const { data: sessions, error } = await svc
    .from('warehouse_stock_opname_sessions')
    .select('*')
    .eq('workspace_id', workspaceId)
    .in('status', ['counting', 'reviewing'])
    .order('created_at', { ascending: false });
  if (error) throw error;

  for (const session of (sessions || [])) {
    const itemCount = await getSOSessionItemCount(svc, Number(session.id), workspaceId);
    if (itemCount > 0) return session;
    await deleteEmptySOSession(svc, Number(session.id), workspaceId);
  }

  return null;
}

export async function createStockOpnameSession(
  entity: string,
  warehouse: string,
  label: string,
  date: string,
) : Promise<WarehouseMutationResult<{ id: number }>> {
  let sessionId: number | null = null;
  let activeWorkspaceId: string | null = null;
  try {
    const { workspaceId } = await requireWarehousePermission('wh:opname_manage', 'Stock Opname');
    activeWorkspaceId = workspaceId;
    const svc = createServiceSupabase();
    const userId = await getCurrentUserId();

    const existingSession = await getLatestUsableActiveSOSession(svc, workspaceId);
    if (existingSession) {
      throw new Error(`Masih ada stock opname aktif (${existingSession.opname_label} - ${existingSession.entity} ${existingSession.opname_date})`);
    }

    // Create session
    const { data: session, error: sessErr } = await svc
      .from('warehouse_stock_opname_sessions')
      .insert({ workspace_id: workspaceId, entity, warehouse, opname_date: date, opname_label: label, created_by: userId })
      .select('id')
      .single();
    if (sessErr) throw sessErr;
    sessionId = Number(session.id);

    // Get all active products for this entity + warehouse
    const { data: products, error: prodErr } = await svc
      .from('warehouse_products')
      .select('id, name, category')
      .eq('owner_workspace_id', workspaceId)
      .eq('entity', entity)
      .eq('warehouse', warehouse)
      .eq('is_active', true)
      .order('category')
      .order('name');
    if (prodErr) throw prodErr;
    if (!products || products.length === 0) {
      throw new Error(`Belum ada produk aktif untuk ${entity}-${warehouse}, jadi SO tidak bisa dibuat.`);
    }

    // Get current stock balances
    const { data: balances, error: balErr } = await svc
      .from('v_warehouse_stock_balance')
      .select('product_id, current_stock')
      .eq('workspace_id', workspaceId)
      .eq('entity', entity)
      .eq('warehouse', warehouse);
    if (balErr) throw balErr;

    const balMap: Record<number, number> = {};
    (balances || []).forEach((b: any) => { balMap[b.product_id] = Number(b.current_stock) || 0; });

    // Pre-populate opname rows (blind count — sesudah_so starts null)
    const rows = (products || []).map(p => ({
      workspace_id: workspaceId,
      session_id: sessionId,
      warehouse: warehouse,
      opname_date: date,
      opname_label: label,
      product_name: p.name,
      category: p.category,
      warehouse_product_id: p.id,
      sebelum_so: balMap[p.id] || 0,
      sesudah_so: null,
      selisih: 0,
      is_skipped: false,
    }));

    const { error: insErr } = await svc.from('warehouse_stock_opname').insert(rows);
    if (insErr) throw insErr;

    return { success: true, data: { id: sessionId } };
  } catch (error) {
    if (sessionId != null) {
      try {
        const svc = createServiceSupabase();
        if (activeWorkspaceId) {
          await deleteEmptySOSession(svc, sessionId, activeWorkspaceId);
        }
      } catch {}
    }

    const rawMessage = getWarehouseMutationErrorMessage(error, 'Gagal membuat sesi stock opname.');
    if (isUniqueViolation(error) && rawMessage.includes('warehouse_stock_opname_warehouse_opname_date_opname_label')) {
      return {
        success: false,
        error: 'Schema database SO masih memakai unique key lama. Jalankan migration/session uniqueness terbaru dulu, lalu coba buat SO lagi.',
      };
    }

    return {
      success: false,
      error: rawMessage,
    };
  }
}

export async function saveStockOpnameCounts(
  sessionId: number,
  counts: { id: number; sesudah_so: number | null; sebelum_so: number; is_skipped?: boolean }[],
) : Promise<WarehouseMutationResult> {
  try {
    const { workspaceId } = await requireWarehousePermission('wh:opname_manage', 'Stock Opname');
    const svc = createServiceSupabase();

    const { data: session, error: sessionErr } = await svc
      .from('warehouse_stock_opname_sessions')
      .select('status')
      .eq('id', sessionId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (sessionErr) throw sessionErr;
    if (!session || session.status !== 'counting') {
      throw new Error('Stock opname ini tidak sedang dalam fase hitung');
    }

    for (const c of counts) {
      if (!c.is_skipped && c.sesudah_so != null && (!Number.isFinite(c.sesudah_so) || c.sesudah_so < 0)) {
        throw new Error('Stok fisik harus berupa angka 0 atau lebih besar.');
      }
      if (!Number.isFinite(c.sebelum_so)) {
        throw new Error('Saldo sistem untuk stock opname tidak valid. Silakan reload halaman lalu coba lagi.');
      }
    }

    for (const c of counts) {
      const isSkipped = Boolean(c.is_skipped);
      const sesudahSo = isSkipped ? null : c.sesudah_so;
      const selisih = !isSkipped && sesudahSo != null ? sesudahSo - c.sebelum_so : 0;
      const { error } = await svc
        .from('warehouse_stock_opname')
        .update({ sesudah_so: sesudahSo, selisih, is_skipped: isSkipped })
        .eq('id', c.id)
        .eq('workspace_id', workspaceId)
        .eq('session_id', sessionId);
      if (error) throw error;
    }

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: getWarehouseMutationErrorMessage(error, 'Gagal menyimpan hasil stock opname.'),
    };
  }
}

export async function submitSOForReview(sessionId: number): Promise<WarehouseMutationResult> {
  try {
    const { workspaceId } = await requireWarehousePermission('wh:opname_manage', 'Stock Opname');
    const svc = createServiceSupabase();

    const { data: session, error: sessionErr } = await svc
      .from('warehouse_stock_opname_sessions')
      .select('status')
      .eq('id', sessionId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (sessionErr) throw sessionErr;
    if (!session || session.status !== 'counting') {
      throw new Error('Stock opname ini tidak sedang dalam fase hitung');
    }

    const { count: incompleteCount, error: incompleteErr } = await svc
      .from('warehouse_stock_opname')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .eq('session_id', sessionId)
      .eq('is_skipped', false)
      .is('sesudah_so', null);
    if (incompleteErr) throw incompleteErr;
    if ((incompleteCount || 0) > 0) {
      throw new Error('Masih ada item yang belum diisi stok fisiknya.');
    }

    const { error } = await svc
      .from('warehouse_stock_opname_sessions')
      .update({ status: 'reviewing' })
      .eq('id', sessionId)
      .eq('workspace_id', workspaceId)
      .eq('status', 'counting');
    if (error) throw error;

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: getWarehouseMutationErrorMessage(error, 'Gagal submit stock opname untuk direview.'),
    };
  }
}

export async function revertSOToCounting(sessionId: number): Promise<WarehouseMutationResult> {
  try {
    const { workspaceId } = await requireWarehousePermission('wh:opname_manage', 'Stock Opname');
    const svc = createServiceSupabase();
    const { error } = await svc
      .from('warehouse_stock_opname_sessions')
      .update({ status: 'counting' })
      .eq('id', sessionId)
      .eq('workspace_id', workspaceId)
      .eq('status', 'reviewing');
    if (error) throw error;
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: getWarehouseMutationErrorMessage(error, 'Gagal mengembalikan stock opname ke fase hitung.'),
    };
  }
}

export async function approveStockOpname(sessionId: number): Promise<WarehouseMutationResult<{ adjustedCount: number }>> {
  try {
    const { workspaceId } = await requireWarehousePermission('wh:opname_approve', 'Approve Stock Opname');
    const svc = createServiceSupabase();

    const { data: session, error: sessionErr } = await svc
      .from('warehouse_stock_opname_sessions')
      .select('status')
      .eq('id', sessionId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (sessionErr) throw sessionErr;
    if (!session || session.status !== 'reviewing') {
      throw new Error('Stock opname ini tidak siap di-approve');
    }

    const { count: incompleteCount, error: incompleteErr } = await svc
      .from('warehouse_stock_opname')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .eq('session_id', sessionId)
      .eq('is_skipped', false)
      .is('sesudah_so', null);
    if (incompleteErr) throw incompleteErr;
    if ((incompleteCount || 0) > 0) {
      throw new Error('Masih ada item stock opname yang belum dihitung');
    }

    const { data: existingAdjustments, error: adjustmentErr } = await svc
      .from('warehouse_stock_ledger')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('reference_type', 'opname')
      .like('notes', `[SO#${sessionId}]%`)
      .limit(1);
    if (adjustmentErr) throw adjustmentErr;
    if (existingAdjustments && existingAdjustments.length > 0) {
      throw new Error('Stock opname ini sudah pernah di-adjust');
    }

    // Get all items with variance
    const { data: items, error: itemErr } = await svc
      .from('warehouse_stock_opname')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('session_id', sessionId)
      .eq('is_skipped', false)
      .neq('selisih', 0);
    if (itemErr) throw itemErr;

    // Create ADJUST entries for each variance
    for (const item of (items || [])) {
      if (!item.warehouse_product_id || item.selisih === 0) continue;
      await recordStockOpnameAdjustInternal(svc, workspaceId, item, sessionId);
    }

    // Mark session completed
    const { error } = await svc
      .from('warehouse_stock_opname_sessions')
      .update({ status: 'completed', completed_at: new Date().toISOString() })
      .eq('id', sessionId)
      .eq('workspace_id', workspaceId)
      .eq('status', 'reviewing');
    if (error) throw error;

    return { success: true, data: { adjustedCount: (items || []).length } };
  } catch (error) {
    return {
      success: false,
      error: getWarehouseMutationErrorMessage(error, 'Gagal approve stock opname.'),
    };
  }
}

export async function cancelSOSession(sessionId: number): Promise<WarehouseMutationResult> {
  try {
    const { workspaceId } = await requireWarehousePermission('wh:opname_manage', 'Stock Opname');
    const svc = createServiceSupabase();
    const { error } = await svc
      .from('warehouse_stock_opname_sessions')
      .update({ status: 'canceled' })
      .eq('id', sessionId)
      .eq('workspace_id', workspaceId)
      .eq('status', 'counting');
    if (error) throw error;
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: getWarehouseMutationErrorMessage(error, 'Gagal membatalkan stock opname.'),
    };
  }
}
