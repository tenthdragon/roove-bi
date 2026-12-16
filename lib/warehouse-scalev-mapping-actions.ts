'use server';

import { createServiceSupabase } from './supabase-server';
import { recordWarehouseActivityLog } from './warehouse-activity-log-actions';
import { requireWarehouseAccess, requireWarehouseSettingsPermission, assertWarehouseProductOwnership } from './warehouse-access';
import {
  getWarehouseActivityLogChangedFields as getAuditChangedFields,
  areWarehouseActivityLogValuesEqual as areAuditValuesEqual,
} from './warehouse-activity-log-utils';

function formatAuditWarehouseProductLabel(product: any) {
  if (!product?.id) return null;
  return `${product.name} [${product.warehouse || '-'}-${product.entity || '-'}]`;
}

// ============================================================
// SCALEV PRODUCT MAPPING
// ============================================================

export async function getScalevMappings(filter?: 'all' | 'mapped' | 'unmapped' | 'ignored') {
  const { workspaceId } = await requireWarehouseSettingsPermission('whs:mapping', 'Mapping Scalev');
  const svc = createServiceSupabase();
  let query = svc
    .from('warehouse_scalev_mapping')
    .select(`
      *,
      warehouse_products(id, name, category, entity, warehouse)
    `)
    .eq('workspace_id', workspaceId);

  if (filter === 'mapped') query = query.not('warehouse_product_id', 'is', null).eq('is_ignored', false);
  if (filter === 'unmapped') query = query.is('warehouse_product_id', null).eq('is_ignored', false);
  if (filter === 'ignored') query = query.eq('is_ignored', true);

  const { data, error } = await query.order('scalev_product_name');
  if (error) throw error;

  return (data || []).map(r => ({
    ...r,
    frequency: 0, // Frequency loaded separately via getScalevFrequencies()
  }));
}

export async function getScalevFrequencies(): Promise<Record<string, number>> {
  const { workspaceId } = await requireWarehouseSettingsPermission('whs:mapping', 'Mapping Scalev');
  const svc = createServiceSupabase();
  try {
    const { data } = await svc.rpc('warehouse_scalev_mapping_frequencies', {
      p_workspace_id: workspaceId,
    });
    const map: Record<string, number> = {};
    if (data) for (const r of data) map[r.product_name] = r.cnt;
    return map;
  } catch {
    return {};
  }
}

export async function getScalevPriceTiers(): Promise<Record<string, { price: number; count: number }[]>> {
  const { workspaceId } = await requireWarehouseSettingsPermission('whs:mapping', 'Mapping Scalev');
  const svc = createServiceSupabase();
  try {
    const { data } = await svc.rpc('warehouse_scalev_price_tiers', {
      p_workspace_id: workspaceId,
    });
    const map: Record<string, { price: number; count: number }[]> = {};
    if (data) {
      for (const r of data) {
        if (!map[r.product_name]) map[r.product_name] = [];
        map[r.product_name].push({ price: r.price_tier, count: r.cnt });
      }
    }
    return map;
  } catch {
    return {};
  }
}

export async function updateScalevMapping(
  id: number,
  warehouseProductId: number | null,
  multiplier?: number,
  isIgnored?: boolean,
  notes?: string,
) {
  const { workspaceId } = await requireWarehouseSettingsPermission('whs:mapping', 'Mapping Scalev');
  const svc = createServiceSupabase();
  if (warehouseProductId !== undefined && warehouseProductId !== null) {
    await assertWarehouseProductOwnership(svc, workspaceId, warehouseProductId);
  }
  const { data: beforeRow, error: beforeError } = await svc
    .from('warehouse_scalev_mapping')
    .select(`
      id,
      scalev_product_name,
      warehouse_product_id,
      deduct_qty_multiplier,
      is_ignored,
      notes,
      warehouse_products(id, name, entity, warehouse, category)
    `)
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (beforeError) throw beforeError;
  if (!beforeRow) throw new Error('Mapping Scalev tidak ditemukan.');

  const update: Record<string, any> = {};
  if (warehouseProductId !== undefined) update.warehouse_product_id = warehouseProductId;
  if (multiplier !== undefined) update.deduct_qty_multiplier = multiplier;
  if (isIgnored !== undefined) update.is_ignored = isIgnored;
  if (notes !== undefined) update.notes = notes;

  const { error } = await svc
    .from('warehouse_scalev_mapping')
    .update(update)
    .eq('id', id)
    .eq('workspace_id', workspaceId);
  if (error) throw error;

  const { data: afterRow, error: afterError } = await svc
    .from('warehouse_scalev_mapping')
    .select(`
      id,
      scalev_product_name,
      warehouse_product_id,
      deduct_qty_multiplier,
      is_ignored,
      notes,
      warehouse_products(id, name, entity, warehouse, category)
    `)
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (afterError) throw afterError;
  if (!afterRow) return;

  const beforeState = {
    scalev_product_name: beforeRow.scalev_product_name,
    warehouse_product_id: beforeRow.warehouse_product_id,
    warehouse_product_label: formatAuditWarehouseProductLabel(beforeRow.warehouse_products),
    deduct_qty_multiplier: beforeRow.deduct_qty_multiplier,
    is_ignored: Boolean(beforeRow.is_ignored),
    notes: beforeRow.notes || null,
  };
  const afterState = {
    scalev_product_name: afterRow.scalev_product_name,
    warehouse_product_id: afterRow.warehouse_product_id,
    warehouse_product_label: formatAuditWarehouseProductLabel(afterRow.warehouse_products),
    deduct_qty_multiplier: afterRow.deduct_qty_multiplier,
    is_ignored: Boolean(afterRow.is_ignored),
    notes: afterRow.notes || null,
  };
  const changedFields = getAuditChangedFields(beforeState, afterState, [
    'warehouse_product_id',
    'deduct_qty_multiplier',
    'is_ignored',
    'notes',
  ]);

  if (changedFields.length === 0) return;

  let action = 'update';
  let summary = `Memperbarui mapping ${afterRow.scalev_product_name}`;

  if (!beforeState.is_ignored && afterState.is_ignored) {
    action = 'ignore';
    summary = `Meng-ignore ${afterRow.scalev_product_name}`;
  } else if (beforeState.is_ignored && !afterState.is_ignored) {
    action = 'unignore';
    summary = `Membuka ignore ${afterRow.scalev_product_name}`;
  } else if (!beforeState.warehouse_product_id && afterState.warehouse_product_id) {
    action = 'map';
    summary = `Memetakan ${afterRow.scalev_product_name} ke ${afterState.warehouse_product_label}`;
  } else if (beforeState.warehouse_product_id && !afterState.warehouse_product_id) {
    action = 'unmap';
    summary = `Melepas mapping ${afterRow.scalev_product_name} dari ${beforeState.warehouse_product_label}`;
  } else if (
    beforeState.warehouse_product_id
    && afterState.warehouse_product_id
    && beforeState.warehouse_product_id !== afterState.warehouse_product_id
  ) {
    action = 'remap';
    summary = `Mengubah mapping ${afterRow.scalev_product_name} dari ${beforeState.warehouse_product_label} ke ${afterState.warehouse_product_label}`;
  } else if (!areAuditValuesEqual(beforeState.deduct_qty_multiplier, afterState.deduct_qty_multiplier)) {
    action = 'update_multiplier';
    summary = `Mengubah multiplier ${afterRow.scalev_product_name} menjadi ${afterState.deduct_qty_multiplier}`;
  } else if (!areAuditValuesEqual(beforeState.notes, afterState.notes)) {
    action = 'update_notes';
    summary = `Memperbarui catatan mapping ${afterRow.scalev_product_name}`;
  }

  await recordWarehouseActivityLog({
    scope: 'legacy_scalev_mapping',
    action,
    screen: 'Mapping Scalev',
    summary,
    targetType: 'scalev_product_name',
    targetId: String(afterRow.id),
    targetLabel: afterRow.scalev_product_name,
    changedFields,
    beforeState,
    afterState,
    context: {
      mapping_id: Number(afterRow.id),
      warehouse_product_before: beforeState.warehouse_product_label,
      warehouse_product_after: afterState.warehouse_product_label,
    },
  });
}

export async function syncScalevProductNames() {
  const { workspaceId } = await requireWarehouseSettingsPermission('whs:mapping', 'Mapping Scalev');
  const svc = createServiceSupabase();
  // Insert any new product_names not yet in mapping table
  const { error } = await svc.rpc('warehouse_sync_scalev_names', {
    p_workspace_id: workspaceId,
  });
  if (error) throw error;

  await recordWarehouseActivityLog({
    scope: 'legacy_scalev_mapping',
    action: 'sync_names',
    screen: 'Mapping Scalev',
    summary: 'Menjalankan sync nama produk Scalev ke mapping legacy',
    targetType: 'rpc',
    targetId: 'warehouse_sync_scalev_names',
    targetLabel: 'warehouse_sync_scalev_names',
  });
}

interface AttributionMapping {
  id: number;
  scalev_product_name: string;
  deduct_qty_multiplier: number | null;
  is_ignored: boolean | null;
  notes: string | null;
  warehouse_products: {
    id: number;
    owner_workspace_id: string;
    name: string;
    category: string | null;
    entity: string;
    warehouse: string;
    brands: { id: number; workspace_id: string; name: string } | null;
  } | null;
}

// Compatibility only. The legacy view omits the workspace of all three records.
export async function getScalevAttributionProfiles(scalevProductNames?: string[]) {
  const { workspaceId } = await requireWarehouseAccess('Mapping Scalev Attribution');
  let query = createServiceSupabase()
    .from('warehouse_scalev_mapping')
    .select<string, AttributionMapping>(`
      id, scalev_product_name, deduct_qty_multiplier, is_ignored, notes,
      warehouse_products(id, owner_workspace_id, name, category, entity, warehouse,
        brands(id, workspace_id, name))
    `)
    .eq('workspace_id', workspaceId)
    .order('scalev_product_name');

  if (scalevProductNames && scalevProductNames.length > 0) {
    query = query.in('scalev_product_name', Array.from(new Set(scalevProductNames.filter(Boolean))));
  }

  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).map(row => {
    const product = row.warehouse_products?.owner_workspace_id === workspaceId ? row.warehouse_products : null;
    const brand = product?.brands?.workspace_id === workspaceId ? product.brands : null;
    return {
      mapping_id: row.id,
      scalev_product_name: row.scalev_product_name,
      warehouse_product_id: product?.id ?? null,
      deduct_qty_multiplier: row.deduct_qty_multiplier,
      is_ignored: row.is_ignored,
      notes: row.notes,
      warehouse_product_name: product?.name ?? null,
      stock_category: product?.category ?? null,
      entity: product?.entity ?? null,
      warehouse: product?.warehouse ?? null,
      brand_id: brand?.id ?? null,
      brand_name: brand?.name ?? null,
    };
  });
}
