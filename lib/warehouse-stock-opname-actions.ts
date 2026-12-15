'use server';

import { createServiceSupabase } from './supabase-server';
import { requireWarehouseAccess, requireWarehousePermission } from './warehouse-access';
import {
  getWarehouseMutationErrorMessage,
  isUniqueViolation,
  type WarehouseMutationResult,
} from './warehouse-ledger-internal';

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
    // Never delete legacy empty sessions or their items from a read.
  }

  return null;
}

export async function createStockOpnameSession(
  entity: string,
  warehouse: string,
  label: string,
  date: string,
) : Promise<WarehouseMutationResult<{ id: number }>> {
  try {
    const { workspaceId, profile } = await requireWarehousePermission('wh:opname_manage', 'Stock Opname');
    const { data: id, error } = await createServiceSupabase().rpc('warehouse_create_opname', {
      p_workspace_id: workspaceId,
      p_actor_id: profile.id,
      p_entity: entity,
      p_warehouse: warehouse,
      p_label: label,
      p_date: date,
    });
    if (error) throw error;
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error('Pembuatan sesi belum terkonfirmasi. Muat ulang sebelum mencoba lagi.');
    }
    return { success: true, data: { id } };
  } catch (error) {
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

    for (const c of counts) {
      if (!c.is_skipped && c.sesudah_so != null && (!Number.isFinite(c.sesudah_so) || c.sesudah_so < 0)) {
        throw new Error('Stok fisik harus berupa angka 0 atau lebih besar.');
      }
      if (!Number.isFinite(c.sebelum_so)) {
        throw new Error('Saldo sistem untuk stock opname tidak valid. Silakan reload halaman lalu coba lagi.');
      }
    }

    const { data, error } = await svc.rpc('warehouse_save_opname_counts', {
      p_workspace_id: workspaceId,
      p_session_id: sessionId,
      p_counts: counts.map(c => ({
        id: c.id,
        sebelum_so: c.sebelum_so,
        sesudah_so: c.is_skipped ? null : c.sesudah_so,
        is_skipped: Boolean(c.is_skipped),
      })),
    });
    if (error) throw error;
    if (data !== counts.length) throw new Error('Penyimpanan hasil hitung belum terkonfirmasi. Muat ulang sesi.');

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

    const { data, error } = await svc.rpc('warehouse_submit_opname', {
      p_workspace_id: workspaceId,
      p_session_id: sessionId,
    });
    if (error) throw error;
    if (data !== true) throw new Error('Pengajuan stock opname belum terkonfirmasi. Muat ulang sesi.');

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

export type OpnameReview = Record<string, [
  productId: number | null, before: number, counted: number | null, skipped: boolean,
]>;

export async function approveStockOpname(
  sessionId: number,
  reviewed: OpnameReview,
): Promise<WarehouseMutationResult<{ adjustedCount: number }>> {
  try {
    const { workspaceId, profile } = await requireWarehousePermission('wh:opname_approve', 'Approve Stock Opname');
    const svc = createServiceSupabase();
    const { data, error } = await svc.rpc('warehouse_approve_opname', {
      p_workspace_id: workspaceId,
      p_session_id: sessionId,
      p_actor_id: profile.id,
      p_reviewed: reviewed ?? null,
    });
    if (error) throw error;
    if (!Number.isSafeInteger(data) || data < 0) {
      throw new Error('Persetujuan belum terkonfirmasi. Muat ulang sesi sebelum mencoba lagi.');
    }
    return { success: true, data: { adjustedCount: data } };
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
