'use server';

import { createServiceSupabase } from './supabase-server';
import { requireVendorReadAccess, requireWarehouseSettingsPermission } from './warehouse-access';

// ============================================================
// VENDORS
// ============================================================

export async function getVendors() {
  const { workspaceId } = await requireVendorReadAccess('Vendor Gudang');
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('warehouse_vendors')
    .select('*')
    .eq('workspace_id', workspaceId)
    .order('name');
  if (error) throw error;
  return data || [];
}

export async function createVendor(vendor: { name: string; address?: string; phone?: string; pic_name?: string; notes?: string; is_pkp?: boolean }) {
  const { workspaceId } = await requireWarehouseSettingsPermission('whs:vendors', 'Vendor Gudang');
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('warehouse_vendors')
    .insert({ ...vendor, workspace_id: workspaceId })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateVendor(id: number, updates: Record<string, any>) {
  const { workspaceId } = await requireWarehouseSettingsPermission('whs:vendors', 'Vendor Gudang');
  const svc = createServiceSupabase();
  const { error } = await svc
    .from('warehouse_vendors')
    .update(updates)
    .eq('id', id)
    .eq('workspace_id', workspaceId);
  if (error) throw error;
}

export async function deleteVendor(id: number) {
  const { workspaceId } = await requireWarehouseSettingsPermission('whs:vendors', 'Vendor Gudang');
  const svc = createServiceSupabase();
  const { error } = await svc
    .from('warehouse_vendors')
    .delete()
    .eq('id', id)
    .eq('workspace_id', workspaceId);
  if (error) throw error;
}
