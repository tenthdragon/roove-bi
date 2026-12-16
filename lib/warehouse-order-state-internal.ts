import type { createServiceSupabase } from './supabase-server';
import type { ScalevOrderWarehouseSnapshot, ScalevOrderLineForWarehouse } from './warehouse-daily-orders-internal';
import type { ResolvedWarehouseTarget } from './warehouse-catalog-types';
import {
  aggregateOutstandingByProduct, loadOutstandingGroups, type OutstandingWarehouseLedgerGroup,
} from './warehouse-reconciliation-internal';
import { formatBusinessTargetSummary, resolveWarehouseTargetsForOrder } from './warehouse-order-targets-internal';
import { requireExplicitWorkspaceId } from './workspace-scope';

export interface ScalevOrderWarehouseAssessment {
  order: ScalevOrderWarehouseSnapshot;
  productLines: ScalevOrderLineForWarehouse[];
  targets: ResolvedWarehouseTarget[];
  desiredByProduct: Map<number, number>;
  outstandingGroups: OutstandingWarehouseLedgerGroup[];
  outstandingByProduct: Map<number, number>;
  unmappedProducts: string[];
  skippedIgnored: number;
  mapping: { deduct_entity: string; deduct_warehouse: string } | null;
  allowedMappings?: Array<{ deduct_entity: string; deduct_warehouse: string }> | null;
}

const TERMINAL_SCALEV_ORDER_STATUSES = new Set(['shipped', 'completed']);
const RETURNED_SCALEV_ORDER_STATUSES = new Set(['returned', 'rts', 'shipped_rts']);

export function isTerminalScalevOrderStatus(status?: string | null) {
  return TERMINAL_SCALEV_ORDER_STATUSES.has((status || '').toLowerCase());
}

export function isReturnedScalevOrderStatus(status?: string | null) {
  return RETURNED_SCALEV_ORDER_STATUSES.has((status || '').toLowerCase());
}

function getScalevOrderWarehouseEffectiveAt(order?: Pick<ScalevOrderWarehouseSnapshot, 'shipped_time' | 'completed_time'> | null) {
  return order?.shipped_time || order?.completed_time || null;
}

export async function loadWarehouseReconcileMode(
  svc: ReturnType<typeof createServiceSupabase>,
  requestedWorkspaceId: string,
) {
  const workspaceId = requireExplicitWorkspaceId(
    requestedWorkspaceId,
    'Warehouse reconciliation mode',
  );
  const { data, error } = await svc
    .from('workspaces')
    .select('settings')
    .eq('id', workspaceId)
    .maybeSingle();
  if (error) throw error;
  const mode = String(
    (data?.settings as Record<string, unknown> | null)?.warehouse_reconcile_mode || '',
  );
  if (mode !== 'legacy_attribution' && mode !== 'strict_mapping') {
    throw new Error('Mode rekonsiliasi warehouse workspace belum dikonfigurasi.');
  }
  return mode;
}

export function isScalevOrderBeforeWarehouseGoLive(
  order: Pick<ScalevOrderWarehouseSnapshot, 'shipped_time' | 'completed_time'> | null | undefined,
  goLiveAt: string | null,
) {
  if (!goLiveAt) return true;
  const effectiveAt = getScalevOrderWarehouseEffectiveAt(order);
  if (!effectiveAt) return false;
  const effectiveParsed = new Date(effectiveAt);
  const goLiveParsed = new Date(goLiveAt);
  if (Number.isNaN(effectiveParsed.getTime()) || Number.isNaN(goLiveParsed.getTime())) return false;
  return effectiveParsed.getTime() < goLiveParsed.getTime();
}

export function isScalevOrderOnOrAfterWarehouseGoLive(
  order: Pick<ScalevOrderWarehouseSnapshot, 'shipped_time' | 'completed_time'> | null | undefined,
  goLiveAt: string | null,
) {
  if (!goLiveAt) return false;
  return !isScalevOrderBeforeWarehouseGoLive(order, goLiveAt);
}

export async function loadScalevOrderWarehouseSnapshot(
  svc: ReturnType<typeof createServiceSupabase>,
  orderId: string,
  scalevOrderDbId?: number | null,
  workspaceId = '',
): Promise<ScalevOrderWarehouseSnapshot | null> {
  workspaceId = requireExplicitWorkspaceId(workspaceId, 'Warehouse order lookup');
  if (scalevOrderDbId != null) {
    const { data, error } = await svc
      .from('scalev_orders')
      .select(`
        id,
        order_id,
        business_code,
        business_name_raw,
        origin_business_name_raw,
        origin_raw,
        seller_business_code,
        origin_operator_business_code,
        origin_registry_id,
        raw_data,
        status,
        synced_at,
        shipped_time,
        completed_time
      `)
      .eq('id', scalevOrderDbId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (error) throw error;
    if (!data || data.order_id !== orderId) return null;
    return data as ScalevOrderWarehouseSnapshot;
  }

  const { data, error } = await svc
    .from('scalev_orders')
    .select(`
      id,
      order_id,
      business_code,
      business_name_raw,
      origin_business_name_raw,
      origin_raw,
      seller_business_code,
      origin_operator_business_code,
      origin_registry_id,
      raw_data,
      status,
      synced_at,
      shipped_time,
      completed_time
    `)
    .eq('order_id', orderId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw error;
  return (data as ScalevOrderWarehouseSnapshot | null) || null;
}

export async function assessScalevOrderWarehouseState(
  svc: ReturnType<typeof createServiceSupabase>,
  order: ScalevOrderWarehouseSnapshot,
  workspaceId: string,
): Promise<ScalevOrderWarehouseAssessment> {
  const outstandingGroups = await loadOutstandingGroups(svc, workspaceId, order);
  const resolved = await resolveWarehouseTargetsForOrder(svc, order, workspaceId);

  return {
    order,
    productLines: resolved.productLines,
    targets: resolved.targets,
    desiredByProduct: resolved.desiredByProduct,
    outstandingGroups,
    outstandingByProduct: aggregateOutstandingByProduct(outstandingGroups),
    unmappedProducts: resolved.unmappedProducts,
    skippedIgnored: resolved.skippedIgnored,
    mapping: resolved.mapping,
    allowedMappings: resolved.allowedMappings,
  };
}

export function buildWarehouseIssueSummary(assessment: ScalevOrderWarehouseAssessment) {
  if (assessment.productLines.length === 0) {
    return {
      problem: 'no_order_lines',
      problem_detail: `Order ${assessment.order.order_id} tidak punya order lines`,
    };
  }

  if (assessment.unmappedProducts.length > 0) {
    const mappingSummary = formatBusinessTargetSummary(assessment.allowedMappings || []);
    return {
      problem: 'no_product_mapping',
      problem_detail: mappingSummary
        ? `Produk belum punya visible entity atau mapping processor yang valid ke gudang diizinkan (${mappingSummary}): ${assessment.unmappedProducts.join(', ')}`
        : `Produk belum punya visible entity atau mapping processor warehouse yang valid: ${assessment.unmappedProducts.join(', ')}`,
    };
  }

  if (!assessment.mapping) {
    return {
      problem: 'no_business_mapping',
      problem_detail: `Belum ada processor business dengan warehouse mapping aktif untuk order ${assessment.order.order_id}.`,
    };
  }

  return {
    problem: 'unknown',
    problem_detail: 'Deduction warehouse belum sinkron dengan shipment Scalev',
  };
}

export async function resolveIndependentWorkspaceOrderState(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  order: ScalevOrderWarehouseSnapshot,
) {
  const state = await assessScalevOrderWarehouseState(svc, order, workspaceId);
  return {
    businessMapping: state.mapping,
    lines: state.productLines,
    resolved: state,
    outstandingGroups: state.outstandingGroups,
    outstandingByProduct: state.outstandingByProduct,
  };
}
