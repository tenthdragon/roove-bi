'use server';

import { createServiceSupabase } from './supabase-server';
import { requireDashboardTabAccess } from './dashboard-access';
import { recordWarehouseActivityLog } from './warehouse-activity-log-actions';
import {
  getWarehouseActivityLogChangedFields as getAuditChangedFields,
} from './warehouse-activity-log-utils';
import { normalizeBusinessTargetWarehouse } from './warehouse-mapping-targets';

// ============================================================
// WAREHOUSE BUSINESS MAPPING
// ============================================================

type WarehouseBusinessMappingAuditRow = {
  id: number;
  business_code: string;
  deduct_entity: string;
  deduct_warehouse: string | null;
  is_active: boolean | null;
  is_primary: boolean | null;
  notes: string | null;
};

function normalizeWarehouseBusinessAuditRow(row: Partial<WarehouseBusinessMappingAuditRow> | null | undefined) {
  return {
    business_code: row?.business_code || null,
    deduct_entity: row?.deduct_entity || null,
    deduct_warehouse: row?.deduct_warehouse || null,
    is_active: Boolean(row?.is_active),
    is_primary: Boolean(row?.is_primary),
    notes: row?.notes || null,
  };
}

async function listWarehouseBusinessMappingsForCode(
  svc: ReturnType<typeof createServiceSupabase>,
  businessCode: string,
  workspaceId: string,
): Promise<WarehouseBusinessMappingAuditRow[]> {
  const { data, error } = await svc
    .from('warehouse_business_mapping')
    .select('id, business_code, deduct_entity, deduct_warehouse, is_active, is_primary, notes')
    .eq('workspace_id', workspaceId)
    .eq('business_code', businessCode)
    .order('is_primary', { ascending: false })
    .order('is_active', { ascending: false })
    .order('id', { ascending: true });
  if (error) throw error;
  return (data || []) as WarehouseBusinessMappingAuditRow[];
}

async function ensurePrimaryWarehouseBusinessMapping(
  svc: ReturnType<typeof createServiceSupabase>,
  businessCode: string,
  workspaceId: string,
  preferredId?: number | null,
) {
  const rows = await listWarehouseBusinessMappingsForCode(svc, businessCode, workspaceId);
  const activeRows = rows.filter((row) => Boolean(row.is_active));

  if (activeRows.length === 0) {
    const primaryIds = rows.filter((row) => Boolean(row.is_primary)).map((row) => Number(row.id));
    if (primaryIds.length > 0) {
      const { error } = await svc
        .from('warehouse_business_mapping')
        .update({ is_primary: false })
        .eq('workspace_id', workspaceId)
        .in('id', primaryIds);
      if (error) throw error;
    }
    return null;
  }

  const preferredRow = preferredId
    ? activeRows.find((row) => Number(row.id) === Number(preferredId)) || null
    : null;
  const existingPrimary = activeRows.find((row) => Boolean(row.is_primary)) || null;
  const desiredPrimary = preferredRow || existingPrimary || activeRows[0];

  const idsToClear = rows
    .filter((row) => Number(row.id) !== Number(desiredPrimary.id) && Boolean(row.is_primary))
    .map((row) => Number(row.id));
  if (idsToClear.length > 0) {
    const { error } = await svc
      .from('warehouse_business_mapping')
      .update({ is_primary: false })
      .eq('workspace_id', workspaceId)
      .in('id', idsToClear);
    if (error) throw error;
  }

  if (!desiredPrimary.is_primary) {
    const { error } = await svc
      .from('warehouse_business_mapping')
      .update({ is_primary: true })
      .eq('workspace_id', workspaceId)
      .eq('id', desiredPrimary.id);
    if (error) throw error;
  }

  return desiredPrimary;
}

export async function getWarehouseBusinessMappings() {
  const { workspaceId } = await requireDashboardTabAccess('business-settings', 'Mapping Business Warehouse');
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('warehouse_business_mapping')
    .select('*, scalev_webhook_businesses!inner(business_name)')
    .eq('workspace_id', workspaceId)
    .order('business_code', { ascending: true })
    .order('is_primary', { ascending: false })
    .order('is_active', { ascending: false })
    .order('id', { ascending: true });
  if (error) throw error;
  return data || [];
}

export async function updateWarehouseBusinessMapping(id: number, field: string, value: any) {
  const { workspaceId } = await requireDashboardTabAccess('business-settings', 'Mapping Business Warehouse');
  const svc = createServiceSupabase();
  const { data: beforeRow, error: beforeError } = await svc
    .from('warehouse_business_mapping')
    .select('id, business_code, deduct_entity, deduct_warehouse, is_active, is_primary, notes')
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (beforeError) throw beforeError;
  if (!beforeRow) throw new Error('Business mapping tidak ditemukan.');

  const normalizedValue = field === 'deduct_warehouse'
    ? String(value || 'BTN').trim().toUpperCase() || 'BTN'
    : field === 'deduct_entity'
      ? String(value || '').trim().toUpperCase()
      : value;

  if (field === 'is_primary') {
    if (normalizedValue) {
      const existingPrimaryIds = (await listWarehouseBusinessMappingsForCode(svc, beforeRow.business_code, workspaceId))
        .filter((row) => Number(row.id) !== Number(id) && Boolean(row.is_primary))
        .map((row) => Number(row.id));
      if (existingPrimaryIds.length > 0) {
        const { error } = await svc
          .from('warehouse_business_mapping')
          .update({ is_primary: false })
          .eq('workspace_id', workspaceId)
          .in('id', existingPrimaryIds);
        if (error) throw error;
      }
      const { error } = await svc
        .from('warehouse_business_mapping')
        .update({ is_primary: true, is_active: true })
        .eq('workspace_id', workspaceId)
        .eq('id', id);
      if (error) throw error;
      await ensurePrimaryWarehouseBusinessMapping(svc, beforeRow.business_code, workspaceId, id);
    } else {
      const { error } = await svc
        .from('warehouse_business_mapping')
        .update({ is_primary: false })
        .eq('workspace_id', workspaceId)
        .eq('id', id);
      if (error) throw error;
      await ensurePrimaryWarehouseBusinessMapping(svc, beforeRow.business_code, workspaceId);
    }
  } else {
    const updatePayload: Record<string, any> = { [field]: normalizedValue };
    const { error } = await svc
      .from('warehouse_business_mapping')
      .update(updatePayload)
      .eq('workspace_id', workspaceId)
      .eq('id', id);
    if (error) throw error;

    if (field === 'is_active' && !normalizedValue && beforeRow.is_primary) {
      await ensurePrimaryWarehouseBusinessMapping(svc, beforeRow.business_code, workspaceId);
    } else if (field === 'is_active' && normalizedValue) {
      await ensurePrimaryWarehouseBusinessMapping(svc, beforeRow.business_code, workspaceId, beforeRow.is_primary ? id : null);
    } else if (field === 'deduct_entity' || field === 'deduct_warehouse') {
      await ensurePrimaryWarehouseBusinessMapping(svc, beforeRow.business_code, workspaceId, beforeRow.is_primary ? id : null);
    }
  }

  const { data: afterRow, error: afterError } = await svc
    .from('warehouse_business_mapping')
    .select('id, business_code, deduct_entity, deduct_warehouse, is_active, is_primary, notes')
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (afterError) throw afterError;
  if (!afterRow) return;

  const beforeState = normalizeWarehouseBusinessAuditRow(beforeRow);
  const afterState = normalizeWarehouseBusinessAuditRow(afterRow);
  const changedFields = getAuditChangedFields(beforeState, afterState, [
    'deduct_entity',
    'deduct_warehouse',
    'is_active',
    'is_primary',
    'notes',
  ]);
  if (changedFields.length === 0) return;

  await recordWarehouseActivityLog({
    scope: 'warehouse_business_mapping',
    action: 'update',
    screen: 'Mapping Business Warehouse',
    summary: `Memperbarui mapping business ${afterRow.business_code}`,
    targetType: 'business_code',
    targetId: String(afterRow.id),
    targetLabel: afterRow.business_code,
    businessCode: afterRow.business_code,
    changedFields,
    beforeState,
    afterState,
    context: {
      updated_field: field,
    },
  });
}

export async function createWarehouseBusinessMapping(businessCode: string, deductEntity: string, deductWarehouse = 'BTN') {
  const { workspaceId } = await requireDashboardTabAccess('business-settings', 'Mapping Business Warehouse');
  const svc = createServiceSupabase();
  const normalizedBusinessCode = String(businessCode || '').trim().toUpperCase();
  const normalizedEntity = String(deductEntity || '').trim().toUpperCase();
  const normalizedWarehouse = String(deductWarehouse || 'BTN').trim().toUpperCase() || 'BTN';

  if (!normalizedBusinessCode) {
    throw new Error('Business code tidak valid.');
  }
  if (!normalizedEntity) {
    throw new Error('Entity gudang tidak valid.');
  }

  const beforeRows = await listWarehouseBusinessMappingsForCode(svc, normalizedBusinessCode, workspaceId);
  const beforeRow = beforeRows.find((row) => (
    row.deduct_entity === normalizedEntity
    && normalizeBusinessTargetWarehouse(row.deduct_warehouse) === normalizedWarehouse
  )) || null;
  const shouldBecomePrimary = beforeRows.filter((row) => Boolean(row.is_active)).length === 0;

  const { error } = await svc
    .from('warehouse_business_mapping')
    .upsert({
      workspace_id: workspaceId,
      business_code: normalizedBusinessCode,
      deduct_entity: normalizedEntity,
      deduct_warehouse: normalizedWarehouse,
      is_active: true,
      is_primary: beforeRow ? beforeRow.is_primary : shouldBecomePrimary,
    }, { onConflict: 'workspace_id,business_code,deduct_entity,deduct_warehouse' });
  if (error) throw error;

  const { data: afterRow, error: afterError } = await svc
    .from('warehouse_business_mapping')
    .select('id, business_code, deduct_entity, deduct_warehouse, is_active, is_primary, notes')
    .eq('workspace_id', workspaceId)
    .eq('business_code', normalizedBusinessCode)
    .eq('deduct_entity', normalizedEntity)
    .eq('deduct_warehouse', normalizedWarehouse)
    .maybeSingle();
  if (afterError) throw afterError;
  if (!afterRow) return;

  if (shouldBecomePrimary || beforeRow?.is_primary) {
    await ensurePrimaryWarehouseBusinessMapping(svc, normalizedBusinessCode, workspaceId, Number(afterRow.id));
  } else {
    await ensurePrimaryWarehouseBusinessMapping(svc, normalizedBusinessCode, workspaceId);
  }

  const { data: refreshedAfterRow, error: refreshedAfterError } = await svc
    .from('warehouse_business_mapping')
    .select('id, business_code, deduct_entity, deduct_warehouse, is_active, is_primary, notes')
    .eq('id', afterRow.id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (refreshedAfterError) throw refreshedAfterError;
  if (!refreshedAfterRow) return;

  await recordWarehouseActivityLog({
    scope: 'warehouse_business_mapping',
    action: beforeRow ? 'upsert' : 'create',
    screen: 'Mapping Business Warehouse',
    summary: beforeRow
      ? `Memastikan mapping business ${normalizedBusinessCode} tetap aktif`
      : `Menambahkan gudang ${normalizedEntity} • ${normalizedWarehouse} untuk business ${normalizedBusinessCode}`,
    targetType: 'business_code',
    targetId: String(refreshedAfterRow.id),
    targetLabel: normalizedBusinessCode,
    businessCode: normalizedBusinessCode,
    changedFields: beforeRow
      ? getAuditChangedFields(
          normalizeWarehouseBusinessAuditRow(beforeRow),
          normalizeWarehouseBusinessAuditRow(refreshedAfterRow),
          ['deduct_entity', 'deduct_warehouse', 'is_active', 'is_primary'],
        )
      : ['deduct_entity', 'deduct_warehouse', 'is_active', 'is_primary'],
    beforeState: normalizeWarehouseBusinessAuditRow(beforeRow),
    afterState: normalizeWarehouseBusinessAuditRow(refreshedAfterRow),
    context: {},
  });
}

export async function removeWarehouseBusinessMapping(id: number) {
  const { workspaceId } = await requireDashboardTabAccess('business-settings', 'Mapping Business Warehouse');
  const svc = createServiceSupabase();

  const { data: beforeRow, error: beforeError } = await svc
    .from('warehouse_business_mapping')
    .select('id, business_code, deduct_entity, deduct_warehouse, is_active, is_primary, notes')
    .eq('id', id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (beforeError) throw beforeError;
  if (!beforeRow) throw new Error('Business mapping tidak ditemukan.');

  const { error } = await svc
    .from('warehouse_business_mapping')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('id', id);
  if (error) throw error;

  await ensurePrimaryWarehouseBusinessMapping(svc, beforeRow.business_code, workspaceId);

  await recordWarehouseActivityLog({
    scope: 'warehouse_business_mapping',
    action: 'delete',
    screen: 'Mapping Business Warehouse',
    summary: `Menghapus gudang ${beforeRow.deduct_entity} • ${normalizeBusinessTargetWarehouse(beforeRow.deduct_warehouse)} dari business ${beforeRow.business_code}`,
    targetType: 'business_code',
    targetId: String(beforeRow.id),
    targetLabel: beforeRow.business_code,
    businessCode: beforeRow.business_code,
    changedFields: ['deduct_entity', 'deduct_warehouse', 'is_active', 'is_primary'],
    beforeState: normalizeWarehouseBusinessAuditRow(beforeRow),
    afterState: null,
    context: {},
  });
}
