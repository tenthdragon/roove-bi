'use server';

import { createServiceSupabase } from './supabase-server';
import { recordWarehouseActivityLog } from './warehouse-activity-log-actions';
import {
  requireAnyWarehouseSettingsPermission,
  requireWarehouseSettingsPermission,
  requireWarehouseReadForSharedProducts,
} from './warehouse-access';
import {
  normalizeWarehouseActivityLogArray as normalizeAuditArray,
  getWarehouseActivityLogChangedFields as getAuditChangedFields,
} from './warehouse-activity-log-utils';

// ============================================================
// QUERIES
// ============================================================

export async function getProductsFull(filters?: {
  category?: string;
  entity?: string;
  warehouse?: string;
  brand_id?: number;
  includeInactive?: boolean;
}) {
  const { workspaceId } = await requireAnyWarehouseSettingsPermission(['whs:products', 'whs:warehouses'], 'Master Produk Gudang');
  const svc = createServiceSupabase();
  let query = svc
    .from('warehouse_products')
    .select('*, brands(id, name), warehouse_vendors(id, name)')
    .eq('owner_workspace_id', workspaceId);

  if (filters?.category) query = query.eq('category', filters.category);
  if (filters?.entity) query = query.eq('entity', filters.entity);
  if (filters?.warehouse) query = query.eq('warehouse', filters.warehouse);
  if (filters?.brand_id) query = query.eq('brand_id', filters.brand_id);
  if (!filters?.includeInactive) query = query.eq('is_active', true);

  const { data, error } = await query.order('entity').order('category').order('name');
  if (error) throw error;
  return data || [];
}

export async function createProduct(product: {
  name: string; sku?: string | null; category: string; unit: string; entity: string; warehouse: string;
  price_list?: number; hpp?: number; vendor_id?: number | null; brand_id?: number;
  reorder_threshold?: number; scalev_product_names?: string[];
}) {
  const { workspaceId } = await requireWarehouseSettingsPermission('whs:products', 'Master Produk Gudang');
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('warehouse_products')
    .insert({ ...product, owner_workspace_id: workspaceId, is_active: true })
    .select()
    .single();
  if (error) throw error;

  await recordWarehouseActivityLog({
    scope: 'warehouse_product_config',
    action: 'create',
    screen: 'Master Produk Gudang',
    summary: `Membuat produk ${data.name}`,
    targetType: 'warehouse_product',
    targetId: String(data.id),
    targetLabel: `${data.name} [${data.warehouse || '-'}-${data.entity || '-'}]`,
    changedFields: [
      'name',
      'sku',
      'category',
      'unit',
      'entity',
      'warehouse',
      'price_list',
      'hpp',
      'vendor_id',
      'brand_id',
      'reorder_threshold',
      'scalev_product_names',
      'is_active',
    ],
    beforeState: {},
    afterState: {
      id: Number(data.id),
      name: data.name,
      sku: data.sku || null,
      category: data.category || null,
      unit: data.unit || null,
      entity: data.entity || null,
      warehouse: data.warehouse || null,
      price_list: data.price_list ?? null,
      hpp: data.hpp ?? null,
      vendor_id: data.vendor_id ?? null,
      brand_id: data.brand_id ?? null,
      reorder_threshold: data.reorder_threshold ?? null,
      scalev_product_names: normalizeAuditArray(data.scalev_product_names),
      is_active: Boolean(data.is_active),
    },
    context: {},
  });

  return data;
}

export async function updateProduct(id: number, updates: Record<string, any>) {
  const { workspaceId } = await requireWarehouseSettingsPermission('whs:products', 'Master Produk Gudang');
  const svc = createServiceSupabase();
  const { data: beforeRow, error: beforeError } = await svc
    .from('warehouse_products')
    .select('id, name, sku, category, unit, entity, warehouse, price_list, hpp, vendor_id, brand_id, reorder_threshold, scalev_product_names, is_active')
    .eq('id', id)
    .eq('owner_workspace_id', workspaceId)
    .maybeSingle();
  if (beforeError) throw beforeError;
  if (!beforeRow) throw new Error('Produk gudang tidak ditemukan.');

  const { error } = await svc
    .from('warehouse_products')
    .update(updates)
    .eq('id', id)
    .eq('owner_workspace_id', workspaceId);
  if (error) throw error;

  const { data: afterRow, error: afterError } = await svc
    .from('warehouse_products')
    .select('id, name, sku, category, unit, entity, warehouse, price_list, hpp, vendor_id, brand_id, reorder_threshold, scalev_product_names, is_active')
    .eq('id', id)
    .eq('owner_workspace_id', workspaceId)
    .maybeSingle();
  if (afterError) throw afterError;
  if (!afterRow) return;

  const beforeState = {
    name: beforeRow.name,
    sku: beforeRow.sku || null,
    category: beforeRow.category || null,
    unit: beforeRow.unit || null,
    entity: beforeRow.entity || null,
    warehouse: beforeRow.warehouse || null,
    price_list: beforeRow.price_list ?? null,
    hpp: beforeRow.hpp ?? null,
    vendor_id: beforeRow.vendor_id ?? null,
    brand_id: beforeRow.brand_id ?? null,
    reorder_threshold: beforeRow.reorder_threshold ?? null,
    scalev_product_names: normalizeAuditArray(beforeRow.scalev_product_names),
    is_active: Boolean(beforeRow.is_active),
  };
  const afterState = {
    name: afterRow.name,
    sku: afterRow.sku || null,
    category: afterRow.category || null,
    unit: afterRow.unit || null,
    entity: afterRow.entity || null,
    warehouse: afterRow.warehouse || null,
    price_list: afterRow.price_list ?? null,
    hpp: afterRow.hpp ?? null,
    vendor_id: afterRow.vendor_id ?? null,
    brand_id: afterRow.brand_id ?? null,
    reorder_threshold: afterRow.reorder_threshold ?? null,
    scalev_product_names: normalizeAuditArray(afterRow.scalev_product_names),
    is_active: Boolean(afterRow.is_active),
  };
  const changedFields = getAuditChangedFields(beforeState, afterState, [
    'name',
    'sku',
    'category',
    'unit',
    'entity',
    'warehouse',
    'price_list',
    'hpp',
    'vendor_id',
    'brand_id',
    'reorder_threshold',
    'scalev_product_names',
    'is_active',
  ]);
  if (changedFields.length === 0) return;

  await recordWarehouseActivityLog({
    scope: 'warehouse_product_config',
    action: 'update',
    screen: 'Master Produk Gudang',
    summary: `Memperbarui produk ${afterRow.name}`,
    targetType: 'warehouse_product',
    targetId: String(afterRow.id),
    targetLabel: `${afterRow.name} [${afterRow.warehouse || '-'}-${afterRow.entity || '-'}]`,
    changedFields,
    beforeState,
    afterState,
    context: {},
  });
}

export async function deactivateProduct(id: number) {
  const { workspaceId } = await requireWarehouseSettingsPermission('whs:products', 'Master Produk Gudang');
  const svc = createServiceSupabase();
  const { data: beforeRow, error: beforeError } = await svc
    .from('warehouse_products')
    .select('id, name, category, unit, entity, warehouse, is_active')
    .eq('id', id)
    .eq('owner_workspace_id', workspaceId)
    .maybeSingle();
  if (beforeError) throw beforeError;
  if (!beforeRow) throw new Error('Produk gudang tidak ditemukan.');

  const { error } = await svc
    .from('warehouse_products')
    .update({ is_active: false })
    .eq('id', id)
    .eq('owner_workspace_id', workspaceId);
  if (error) throw error;

  await recordWarehouseActivityLog({
    scope: 'warehouse_product_config',
    action: beforeRow.is_active ? 'deactivate' : 'update',
    screen: 'Master Produk Gudang',
    summary: `Menonaktifkan produk ${beforeRow.name}`,
    targetType: 'warehouse_product',
    targetId: String(beforeRow.id),
    targetLabel: `${beforeRow.name} [${beforeRow.warehouse || '-'}-${beforeRow.entity || '-'}]`,
    changedFields: ['is_active'],
    beforeState: {
      is_active: Boolean(beforeRow.is_active),
      name: beforeRow.name,
      category: beforeRow.category || null,
      unit: beforeRow.unit || null,
      entity: beforeRow.entity || null,
      warehouse: beforeRow.warehouse || null,
    },
    afterState: {
      is_active: false,
      name: beforeRow.name,
      category: beforeRow.category || null,
      unit: beforeRow.unit || null,
      entity: beforeRow.entity || null,
      warehouse: beforeRow.warehouse || null,
    },
    context: {},
  });
}

export async function getProducts(filters?: {
  category?: string;
  entity?: string;
  warehouse?: string;
  activeOnly?: boolean;
}) {
  const { workspaceId } = await requireWarehouseReadForSharedProducts('Produk Gudang');
  const svc = createServiceSupabase();
  let query = svc
    .from('warehouse_products')
    .select('*')
    .eq('owner_workspace_id', workspaceId);

  if (filters?.category) query = query.eq('category', filters.category);
  if (filters?.entity) query = query.eq('entity', filters.entity);
  if (filters?.warehouse) query = query.eq('warehouse', filters.warehouse);
  if (filters?.activeOnly !== false) query = query.eq('is_active', true);

  const { data, error } = await query.order('category').order('name');
  if (error) throw error;
  return data || [];
}
