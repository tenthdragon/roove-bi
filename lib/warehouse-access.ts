import {
  requireDashboardTabAccess,
  requireDashboardPermissionAccess,
  requireAnyDashboardPermissionAccess,
  requireAnyDashboardTabAccess,
} from './dashboard-access';
import type { createServiceSupabase } from './supabase-server';

export async function requireWarehouseAccess(label: string = 'Warehouse') {
  return requireDashboardTabAccess('warehouse', label);
}

export async function requireWarehousePermission(permissionKey: string, label: string) {
  const access = await requireWarehouseAccess(label);
  await requireDashboardPermissionAccess(permissionKey, label);
  return access;
}

export async function requireWarehouseSettingsPermission(permissionKey: string, label: string) {
  const access = await requireDashboardTabAccess('warehouse-settings', label);
  await requireDashboardPermissionAccess(permissionKey, label);
  return access;
}

export async function requireAnyWarehouseSettingsPermission(permissionKeys: string[], label: string) {
  const access = await requireDashboardTabAccess('warehouse-settings', label);
  await requireAnyDashboardPermissionAccess(permissionKeys, label);
  return access;
}

export async function requireWarehouseReadForSharedProducts(label: string) {
  try {
    return await requireAnyDashboardTabAccess(['warehouse', 'ppic'], label);
  } catch {}

  return requireAnyWarehouseSettingsPermission(['whs:products', 'whs:mapping', 'whs:warehouses'], label);
}

export async function requireVendorReadAccess(label: string) {
  try {
    return await requireDashboardTabAccess('ppic', label);
  } catch {}

  return requireAnyWarehouseSettingsPermission(['whs:vendors', 'whs:products'], label);
}

export async function assertWarehouseProductOwnership(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  productId: number,
) {
  const { data, error } = await svc
    .from('warehouse_products')
    .select('id')
    .eq('id', productId)
    .eq('owner_workspace_id', workspaceId)
    .maybeSingle();

  if (error) throw error;
  if (!data) throw new Error('Produk gudang tidak ditemukan di workspace aktif.');
}

export async function assertWarehouseBatchOwnership(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  batchId: number | null | undefined,
) {
  if (!batchId) return;
  const { data, error } = await svc
    .from('warehouse_batches')
    .select('id')
    .eq('id', batchId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (error) throw error;
  if (!data) throw new Error('Batch gudang tidak ditemukan di workspace aktif.');
}
