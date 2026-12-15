'use server';

import {
  type WarehouseRtsAllocationSnapshot, type WarehouseRtsReturnMode,
  buildWarehouseRtsItemStoredNotes, sanitizeWarehouseRtsReturnMode,
} from './warehouse-rts-notes';
import {
  fetchScalevOrdersForDate, fetchOutstandingLedgerByOrderProduct, readDailyQueuePage,
  type ScalevOrderWarehouseSnapshot, type ScalevOrderLineForWarehouse,
  type WarehouseUndeductedOrderIssue, type WarehouseUndeductedOrdersResult,
} from './warehouse-daily-orders-internal';
import { readDailyDeductionLog } from './warehouse-deduction-log-internal';
export type { WarehouseUndeductedOrderIssue, WarehouseUndeductedOrdersResult } from './warehouse-daily-orders-internal';
import { loadWarehouseProductsByIds } from './warehouse-products-internal';
import {
  getStockReclassRequests as getStockReclassRequestsAction,
  getWarehouseProductOperationalProfiles as getWarehouseProductOperationalProfilesAction,
  createStockReclassRequest as createStockReclassRequestAction,
  approveStockReclassRequest as approveStockReclassRequestAction,
  rejectStockReclassRequest as rejectStockReclassRequestAction,
} from './warehouse-reclass-actions';

import {
  recordStockIn as recordStockInAction,
  recordStockOut as recordStockOutAction,
  recordStockRTS as recordStockRTSAction,
  recordStockAdjust as recordStockAdjustAction,
  recordTransfer as recordTransferAction,
  recordConversion as recordConversionAction,
  recordDispose as recordDisposeAction,
  createBatch as createBatchAction,
} from './warehouse-stock-movement-actions';
import {
  getCurrentUserName,
  formatNotification,
  notifyDirekturs,
} from './warehouse-notifications';

import {
  getActiveSOSession as getActiveSOSessionAction,
  getSOSessionItems as getSOSessionItemsAction,
  createStockOpnameSession as createStockOpnameSessionAction,
  saveStockOpnameCounts as saveStockOpnameCountsAction,
  submitSOForReview as submitSOForReviewAction,
  revertSOToCounting as revertSOToCountingAction,
  approveStockOpname as approveStockOpnameAction,
  cancelSOSession as cancelSOSessionAction,
} from './warehouse-stock-opname-actions';
import {
  QUANTITY_EPSILON, isMissingScalevOrderIdColumnError, isMissingScalevOrderIdParamError, isMissingRpcFunctionError,
  getCurrentUserId,
  getWarehouseMutationErrorMessage,
  type WarehouseMutationResult,
  incrementBatchQuantityOrThrow,
  insertLedgerEntry,
  getBatchOrThrow,
} from './warehouse-ledger-internal';

import { getWarehouseGoLiveState as getWarehouseGoLiveStateAction } from './warehouse-stock-read-actions';
import { getStockBalance as getStockBalanceAction } from './warehouse-stock-read-actions';
import { getWipEventHistory as getWipEventHistoryAction } from './warehouse-stock-read-actions';
import { getStockByBatch as getStockByBatchAction } from './warehouse-stock-read-actions';
import { getLedgerHistory as getLedgerHistoryAction } from './warehouse-stock-read-actions';
import { getLedgerQuantitySum as getLedgerQuantitySumAction } from './warehouse-stock-read-actions';
import { getDailyMovementSummary as getDailyMovementSummaryAction } from './warehouse-stock-read-actions';
import { getBatches as getBatchesAction } from './warehouse-stock-read-actions';
import { getProductsFull as getProductsFullAction } from './warehouse-product-actions';
import { getProducts as getProductsAction } from './warehouse-product-actions';
import { createProduct as createProductAction } from './warehouse-product-actions';
import { updateProduct as updateProductAction } from './warehouse-product-actions';
import { deactivateProduct as deactivateProductAction } from './warehouse-product-actions';
import { getVendors as getVendorsAction } from './warehouse-vendor-actions';
import { createVendor as createVendorAction } from './warehouse-vendor-actions';
import { updateVendor as updateVendorAction } from './warehouse-vendor-actions';
import { deleteVendor as deleteVendorAction } from './warehouse-vendor-actions';
import { getScalevMappings as getScalevMappingsAction } from './warehouse-scalev-mapping-actions';
import { getScalevFrequencies as getScalevFrequenciesAction } from './warehouse-scalev-mapping-actions';
import { getScalevPriceTiers as getScalevPriceTiersAction } from './warehouse-scalev-mapping-actions';
import { updateScalevMapping as updateScalevMappingAction } from './warehouse-scalev-mapping-actions';
import { syncScalevProductNames as syncScalevProductNamesAction } from './warehouse-scalev-mapping-actions';
import { getWarehouseBusinessMappings as getWarehouseBusinessMappingsAction } from './warehouse-business-mapping-actions';
import { updateWarehouseBusinessMapping as updateWarehouseBusinessMappingAction } from './warehouse-business-mapping-actions';
import { createWarehouseBusinessMapping as createWarehouseBusinessMappingAction } from './warehouse-business-mapping-actions';
import { removeWarehouseBusinessMapping as removeWarehouseBusinessMappingAction } from './warehouse-business-mapping-actions';

import { createServiceSupabase } from './supabase-server';
import type { ResolvedWarehouseTarget } from './warehouse-catalog-types';
import { normalizeScalevRuntimeIdentifier } from './warehouse-catalog-identifiers';
import { fetchScalevMappingsByProductNames, isMissingWarehouseTableError } from './warehouse-catalog-reads-internal';
import {
  formatBusinessTargetLabel, formatBusinessTargetSummary, isSuspiciousLegacyScalevTarget,
  resolveWarehouseTargetsForOrder,
} from './warehouse-order-targets-internal';
import { requireExplicitWorkspaceId } from './workspace-scope';
import { recordWarehouseActivityLog } from './warehouse-activity-log-actions';
import { type ReferenceType, type WarehouseLedgerRow } from './warehouse-ledger-types';
import {
  requireWarehousePermission,
  assertWarehouseProductOwnership,
  assertWarehouseBatchOwnership,
  requireWarehouseAccess,
} from './warehouse-access';
import {
  isWarehouseGoLiveActive,
  loadWarehouseGoLiveAt,
  isDateBeforeWarehouseGoLive,
  isWarehouseGoLiveDate,
} from './warehouse-go-live';

interface WarehouseDeductFifoParams {
  p_product_id: number;
  p_quantity: number;
  p_reference_type?: ReferenceType | string;
  p_reference_id?: string | null;
  p_notes?: string | null;
  p_created_at?: string | null;
  p_scalev_order_id?: number | null;
}

function formatWarehouseSystemDateLabel(value?: string | null) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
}

function buildWarehouseReversalNote(
  orderId: string,
  reason: string,
  order?: Pick<ScalevOrderWarehouseSnapshot, 'shipped_time' | 'completed_time'> | null,
) {
  const effectiveDateLabel = formatWarehouseSystemDateLabel(order?.shipped_time || order?.completed_time || null);
  const orderLabel = `Koreksi sistem untuk order ID ${orderId}${effectiveDateLabel ? ` tanggal ${effectiveDateLabel}` : ''}.`;
  const normalizedReason = String(reason || '').toLowerCase();

  if (normalizedReason.startsWith('reconcile before ')) {
    return orderLabel;
  }

  if (normalizedReason.startsWith('status changed to ')) {
    return `${orderLabel} Status order berubah sehingga deduction lama dibatalkan.`;
  }

  if (normalizedReason.includes('no longer shipped/completed')) {
    return `${orderLabel} Status order tidak lagi terminal sehingga deduction lama dibatalkan.`;
  }

  return `${orderLabel} ${reason}`.trim();
}

interface OutstandingWarehouseLedgerGroup {
  warehouse_product_id: number;
  batch_id: number | null;
  quantity: number;
}

interface ScalevOrderWarehouseAssessment {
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

type WarehouseRtsVerificationScope = 'pre_go_live' | 'post_go_live';
interface WarehouseRtsVerificationQueueItem {
  warehouse_product_id: number;
  scalev_product_summary: string;
  expected_qty: number;
}

// ============================================================
// HELPERS
// ============================================================

export async function callWarehouseDeductFifoCompat(
  svc: ReturnType<typeof createServiceSupabase>,
  params: WarehouseDeductFifoParams,
) {
  const nextParams = {
    p_product_id: params.p_product_id,
    p_quantity: params.p_quantity,
    p_reference_type: params.p_reference_type ?? 'scalev_order',
    p_reference_id: params.p_reference_id ?? null,
    p_notes: params.p_notes ?? null,
    p_created_at: params.p_created_at ?? null,
    p_scalev_order_id: params.p_scalev_order_id ?? null,
  };

  let result = await svc.rpc('warehouse_deduct_fifo', nextParams);
  if (result.error && isMissingScalevOrderIdParamError(result.error, 'warehouse_deduct_fifo')) {
    const { p_scalev_order_id: _ignored, ...legacyParams } = nextParams;
    result = await svc.rpc('warehouse_deduct_fifo', legacyParams);
  }

  return result;
}

async function callWarehouseDeductFifoForWorkspace(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  params: WarehouseDeductFifoParams,
) {
  const result = await svc.rpc('warehouse_deduct_fifo_workspace', {
    p_workspace_id: workspaceId,
    p_product_id: params.p_product_id,
    p_quantity: params.p_quantity,
    p_reference_type: params.p_reference_type ?? 'scalev_order',
    p_reference_id: params.p_reference_id ?? null,
    p_notes: params.p_notes ?? null,
    p_created_at: params.p_created_at ?? null,
    p_scalev_order_id: params.p_scalev_order_id ?? null,
  });

  if (result.error && isMissingRpcFunctionError(result.error, 'warehouse_deduct_fifo_workspace')) {
    throw new Error('Migration warehouse segregation belum diterapkan. Jalankan migration 173 terlebih dahulu.');
  }

  return result;
}

const TERMINAL_SCALEV_ORDER_STATUSES = new Set(['shipped', 'completed']);
const RETURNED_SCALEV_ORDER_STATUSES = new Set(['returned', 'rts', 'shipped_rts']);

function isTerminalScalevOrderStatus(status?: string | null) {
  return TERMINAL_SCALEV_ORDER_STATUSES.has((status || '').toLowerCase());
}

function isReturnedScalevOrderStatus(status?: string | null) {
  return RETURNED_SCALEV_ORDER_STATUSES.has((status || '').toLowerCase());
}

function getScalevOrderWarehouseEffectiveAt(order?: Pick<ScalevOrderWarehouseSnapshot, 'shipped_time' | 'completed_time'> | null) {
  return order?.shipped_time || order?.completed_time || null;
}

async function loadWarehouseReconcileMode(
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

function isScalevOrderBeforeWarehouseGoLive(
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

function isScalevOrderOnOrAfterWarehouseGoLive(
  order: Pick<ScalevOrderWarehouseSnapshot, 'shipped_time' | 'completed_time'> | null | undefined,
  goLiveAt: string | null,
) {
  if (!goLiveAt) return false;
  return !isScalevOrderBeforeWarehouseGoLive(order, goLiveAt);
}

function quantitiesEqual(a: number, b: number) {
  return Math.abs(a - b) <= QUANTITY_EPSILON;
}

function mapsEqualWithTolerance(a: Map<number, number>, b: Map<number, number>) {
  const keys = new Set<number>([...Array.from(a.keys()), ...Array.from(b.keys())]);
  for (const key of Array.from(keys)) {
    const left = a.get(key) || 0;
    const right = b.get(key) || 0;
    if (!quantitiesEqual(left, right)) return false;
  }
  return true;
}

function aggregateOutstandingByProduct(groups: OutstandingWarehouseLedgerGroup[]) {
  const grouped = new Map<number, number>();
  for (const group of groups) {
    grouped.set(
      group.warehouse_product_id,
      (grouped.get(group.warehouse_product_id) || 0) + Number(group.quantity || 0),
    );
  }
  return grouped;
}

async function loadScalevOrderWarehouseSnapshot(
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
        shipped_time,
        completed_time
      `)
      .eq('id', scalevOrderDbId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (error) throw error;
    if (data) return data as ScalevOrderWarehouseSnapshot;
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
      shipped_time,
      completed_time
    `)
    .eq('order_id', orderId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw error;
  return (data as ScalevOrderWarehouseSnapshot | null) || null;
}

async function getScalevOrderLedgerRowsDetailed(
  svc: ReturnType<typeof createServiceSupabase>,
  orderId: string,
  scalevOrderDbId?: number | null,
) {
  const selectFields = 'id, warehouse_product_id, batch_id, quantity, movement_type, notes, created_at, reference_id, scalev_order_id';

  if (scalevOrderDbId != null) {
    const { data, error } = await svc
      .from('warehouse_stock_ledger')
      .select(selectFields)
      .eq('reference_type', 'scalev_order')
      .eq('scalev_order_id', scalevOrderDbId)
      .order('created_at', { ascending: true });
    if (error && !isMissingScalevOrderIdColumnError(error)) {
      throw error;
    }
    if (data && data.length > 0) {
      return (data as any[]).map((row) => ({
        ...row,
        warehouse_product_id: Number(row.warehouse_product_id),
        batch_id: row.batch_id == null ? null : Number(row.batch_id),
        quantity: Number(row.quantity),
      })) as WarehouseLedgerRow[];
    }
  }

  const { data, error } = await svc
    .from('warehouse_stock_ledger')
    .select('id, warehouse_product_id, batch_id, quantity, movement_type, notes, created_at, reference_id')
    .eq('reference_type', 'scalev_order')
    .eq('reference_id', orderId)
    .order('created_at', { ascending: true });
  if (error) throw error;

  return (data || []).map((row: any) => ({
    ...row,
    warehouse_product_id: Number(row.warehouse_product_id),
    batch_id: row.batch_id == null ? null : Number(row.batch_id),
    quantity: Number(row.quantity),
  })) as WarehouseLedgerRow[];
}

function summarizeOutstandingLedgerGroups(rows: WarehouseLedgerRow[]) {
  const grouped = new Map<string, OutstandingWarehouseLedgerGroup & { netQty: number }>();

  for (const row of rows) {
    const key = `${row.warehouse_product_id}::${row.batch_id ?? 'null'}`;
    const current = grouped.get(key) || {
      warehouse_product_id: row.warehouse_product_id,
      batch_id: row.batch_id ?? null,
      quantity: 0,
      netQty: 0,
    };
    current.netQty += Number(row.quantity || 0);
    grouped.set(key, current);
  }

  return Array.from(grouped.values())
    .filter(group => group.netQty < -QUANTITY_EPSILON)
    .map(group => ({
      warehouse_product_id: group.warehouse_product_id,
      batch_id: group.batch_id,
      quantity: Math.abs(group.netQty),
    }));
}

async function assessScalevOrderWarehouseState(
  svc: ReturnType<typeof createServiceSupabase>,
  order: ScalevOrderWarehouseSnapshot,
  workspaceId: string,
): Promise<ScalevOrderWarehouseAssessment> {
  const resolved = await resolveWarehouseTargetsForOrder(svc, order, workspaceId);
  const ledgerRows = await getScalevOrderLedgerRowsDetailed(svc, order.order_id, order.id);
  const outstandingGroups = summarizeOutstandingLedgerGroups(ledgerRows);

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

function buildWarehouseIssueSummary(assessment: ScalevOrderWarehouseAssessment) {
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

function buildWarehouseRtsVerificationQueueItems(
  assessment: ScalevOrderWarehouseAssessment,
): WarehouseRtsVerificationQueueItem[] {
  const grouped = new Map<number, { expected_qty: number; labels: Set<string> }>();

  for (const target of assessment.targets) {
    const productId = Number(target.warehouse_product_id || 0);
    if (!productId) continue;
    if (!grouped.has(productId)) {
      grouped.set(productId, {
        expected_qty: 0,
        labels: new Set<string>(),
      });
    }

    const bucket = grouped.get(productId)!;
    bucket.expected_qty += Number(target.quantity || 0);
    if (target.scalev_product_name) {
      bucket.labels.add(String(target.scalev_product_name).trim());
    }
  }

  return Array.from(grouped.entries())
    .map(([warehouse_product_id, value]) => ({
      warehouse_product_id,
      scalev_product_summary: Array.from(value.labels).filter(Boolean).join(', '),
      expected_qty: Number(value.expected_qty || 0),
    }))
    .filter((item) => item.expected_qty > QUANTITY_EPSILON);
}

async function cancelPendingWarehouseRtsVerification(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  scalevOrderId: number,
  orderStatus?: string | null,
) {
  const { data, error } = await svc
    .from('warehouse_rts_verifications')
    .update({
      status: 'cancelled',
      order_status: orderStatus || null,
      updated_at: new Date().toISOString(),
    })
    .eq('workspace_id', workspaceId)
    .eq('scalev_order_id', scalevOrderId)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return data ? Number(data.id) : null;
}

async function upsertPendingWarehouseRtsVerification(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  input: {
    assessment: ScalevOrderWarehouseAssessment;
    scope: WarehouseRtsVerificationScope;
    expectedTotalQty: number;
    notes?: string | null;
    items: WarehouseRtsVerificationQueueItem[];
  },
): Promise<{ verificationId: number; existingCompleted: boolean; existingId?: number | null }> {
  const { order } = input.assessment;
  const { data, error } = await svc.rpc('warehouse_refresh_rts_queue', {
    p_workspace_id: workspaceId,
    p_order_key: order.id,
    p_header: {
      order_id: order.order_id,
      business_code: order.business_code || null,
      order_status: order.status || null,
      scope: input.scope,
      expected_total_qty: Number(input.expectedTotalQty || 0),
      notes: input.notes?.trim() || null,
    },
    p_items: input.items,
  });
  if (error) throw error;
  if (!data?.verificationId) throw new Error('Antrean verifikasi RTS tidak tersedia.');
  return data;
}

async function queueWarehouseRtsVerification(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  assessment: ScalevOrderWarehouseAssessment,
  scope: WarehouseRtsVerificationScope,
) {
  const issueSummary = buildWarehouseIssueSummary(assessment);
  if (!assessment.mapping || assessment.productLines.length === 0) {
    const header = await upsertPendingWarehouseRtsVerification(svc, workspaceId, {
      assessment,
      scope,
      items: [],
      expectedTotalQty: assessment.productLines.reduce((sum, line) => sum + Number(line.quantity || 0), 0),
      notes: issueSummary.problem_detail,
    });

    if (header.existingCompleted) {
      return {
        action: 'rts_already_verified',
        reversed: 0,
        deducted: 0,
        skipped: assessment.skippedIgnored,
        unmapped_products: assessment.unmappedProducts,
        verification_id: header.verificationId,
      };
    }

    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      verification_id: header.verificationId,
      ...issueSummary,
    };
  }

  const items = buildWarehouseRtsVerificationQueueItems(assessment);
  if (items.length === 0) {
    const header = await upsertPendingWarehouseRtsVerification(svc, workspaceId, {
      assessment,
      scope,
      items: [],
      expectedTotalQty: assessment.productLines.reduce((sum, line) => sum + Number(line.quantity || 0), 0),
      notes: issueSummary.problem_detail,
    });

    if (header.existingCompleted) {
      return {
        action: 'rts_already_verified',
        reversed: 0,
        deducted: 0,
        skipped: assessment.skippedIgnored,
        unmapped_products: assessment.unmappedProducts,
        verification_id: header.verificationId,
      };
    }

    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      verification_id: header.verificationId,
      ...issueSummary,
    };
  }

  const expectedTotalQty = items.reduce((sum, item) => sum + Number(item.expected_qty || 0), 0);
  const header = await upsertPendingWarehouseRtsVerification(svc, workspaceId, {
    assessment,
    scope,
    items,
    expectedTotalQty,
    notes: assessment.unmappedProducts.length > 0 ? issueSummary.problem_detail : null,
  });
  if (header.existingCompleted) {
    return {
      action: 'rts_already_verified',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      verification_id: header.verificationId,
    };
  }
  const verificationId = header.verificationId;

  const action = assessment.unmappedProducts.length > 0
    ? 'rts_verification_partial'
    : header.existingId
      ? 'rts_verification_pending'
      : 'rts_verification_needed';

  return {
    action,
    reversed: 0,
    deducted: 0,
    skipped: assessment.skippedIgnored,
    unmapped_products: assessment.unmappedProducts,
    verification_id: verificationId,
    ...(assessment.unmappedProducts.length > 0 ? buildWarehouseIssueSummary(assessment) : {}),
  };
}

const WAREHOUSE_RETURN_TARGET_TOKEN_STOPWORDS = new Set([
  'fg',
  'sachet',
  'packaging',
  'wip',
  'material',
  'bonus',
  'other',
  'non',
  'stiker',
  'sticker',
  'pcs',
  'box',
]);

function tokenizeWarehouseReturnTargetName(value: string | null | undefined) {
  return normalizeScalevRuntimeIdentifier(value)
    .split(' ')
    .map((token) => token.trim())
    .filter((token) => token && !WAREHOUSE_RETURN_TARGET_TOKEN_STOPWORDS.has(token));
}

function scoreWarehouseRtsReturnTarget(source: any, candidate: any) {
  if (!source || !candidate) return 0;
  if (Number(source.id) === Number(candidate.id)) return 10000;

  const sourceTokens = tokenizeWarehouseReturnTargetName(source.name);
  const candidateTokens = tokenizeWarehouseReturnTargetName(candidate.name);
  const candidateSet = new Set(candidateTokens);
  let score = 0;

  for (const token of sourceTokens) {
    if (candidateSet.has(token)) score += /^\d+$/.test(token) ? 40 : 90;
  }

  if (candidate.category === source.category) score += 15;
  if (candidate.category === 'wip') score += 18;
  if (candidate.category === 'wip_material') score += 16;
  if (candidate.category === 'packaging') score += 10;
  if (candidate.category === 'sachet') score += 12;

  return score;
}

function buildWarehouseIssueSummaryFromState(args: {
  orderId: string;
  businessCode?: string | null;
  productLines: ScalevOrderLineForWarehouse[];
  unmappedProducts: string[];
  mapping: { deduct_entity: string; deduct_warehouse: string } | null;
  allowedMappings?: Array<{ deduct_entity: string; deduct_warehouse: string }> | null;
}) {
  if (args.productLines.length === 0) {
    return {
      problem: 'no_order_lines',
      problem_detail: `Order ${args.orderId} tidak punya order lines`,
    };
  }

  if (!args.mapping) {
    return {
      problem: 'no_business_mapping',
      problem_detail: `Order ${args.orderId} belum punya seller/origin registry yang lengkap untuk deduction owner-aware.`,
    };
  }

  if (args.unmappedProducts.length > 0) {
    const allowedSummary = (args.allowedMappings || []).length > 0
      ? ` Target diizinkan: ${(args.allowedMappings || []).map(formatBusinessTargetLabel).join(', ')}.`
      : '';
    return {
      problem: 'no_product_mapping',
      problem_detail: `Produk belum punya owner item mapping atau origin registry yang valid: ${args.unmappedProducts.join(', ')}.${allowedSummary}`.replace(/\.\s+Target/, '. Target'),
    };
  }

  return {
    problem: 'unknown',
    problem_detail: 'Deduction warehouse belum sinkron dengan shipment Scalev',
  };
}

export async function getStockReclassRequests(...args: Parameters<typeof getStockReclassRequestsAction>) {
  return getStockReclassRequestsAction(...args);
}

export async function getWarehouseProductOperationalProfiles(...args: Parameters<typeof getWarehouseProductOperationalProfilesAction>) {
  return getWarehouseProductOperationalProfilesAction(...args);
}

export async function createStockReclassRequest(...args: Parameters<typeof createStockReclassRequestAction>) {
  return createStockReclassRequestAction(...args);
}

export async function approveStockReclassRequest(...args: Parameters<typeof approveStockReclassRequestAction>) {
  return approveStockReclassRequestAction(...args);
}

export async function rejectStockReclassRequest(...args: Parameters<typeof rejectStockReclassRequestAction>) {
  return rejectStockReclassRequestAction(...args);
}

export async function getScalevAttributionProfiles(scalevProductNames?: string[]) {
  await requireWarehouseAccess('Mapping Scalev Attribution');
  const svc = createServiceSupabase();
  let query = svc
    .from('v_warehouse_scalev_attribution_profiles')
    .select('*')
    .order('scalev_product_name');

  if (scalevProductNames && scalevProductNames.length > 0) {
    query = query.in('scalev_product_name', Array.from(new Set(scalevProductNames.filter(Boolean))));
  }

  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function getWarehouseRTSReturnTargets(sourceProductId: number) {
  const { workspaceId } = await requireWarehouseAccess('Verifikasi RTS');
  const svc = createServiceSupabase();
  const { data: sourceProduct, error: sourceErr } = await svc
    .from('warehouse_products')
    .select('id, name, category, entity, warehouse, unit, is_active')
    .eq('id', sourceProductId)
    .eq('owner_workspace_id', workspaceId)
    .maybeSingle();
  if (sourceErr) throw sourceErr;
  if (!sourceProduct) throw new Error('Produk sumber RTS tidak ditemukan.');

  const { data: candidateRows, error: candidateErr } = await svc
    .from('warehouse_products')
    .select('id, name, category, entity, warehouse, unit, is_active')
    .eq('owner_workspace_id', workspaceId)
    .eq('entity', sourceProduct.entity)
    .eq('warehouse', sourceProduct.warehouse)
    .eq('is_active', true)
    .in('category', ['wip', 'wip_material'])
    .order('category')
    .order('name');
  if (candidateErr) throw candidateErr;

  return (candidateRows || [])
    .map((row: any) => ({
      ...row,
      id: Number(row.id),
      related_score: scoreWarehouseRtsReturnTarget(sourceProduct, row),
      is_source_product: Number(row.id) === Number(sourceProduct.id),
    }))
    .sort((left: any, right: any) =>
      Number(right.related_score || 0) - Number(left.related_score || 0)
      || Number(right.is_source_product ? 1 : 0) - Number(left.is_source_product ? 1 : 0)
      || String(left.category || '').localeCompare(String(right.category || ''))
      || String(left.name || '').localeCompare(String(right.name || '')),
    );
}

export async function completeWarehouseRTSVerification(
  verificationId: number,
  payload: {
    items: Array<{
      itemId: number;
      expectedQty: number;
      mode?: WarehouseRtsReturnMode | null;
      restockQty?: number;
      targetBatchId?: number | null;
      allocations?: Array<{
        targetProductId: number;
        quantity: number;
        targetBatchId?: number | null;
        notes?: string | null;
      }>;
      notes?: string | null;
    }>;
    notes?: string | null;
  },
) : Promise<WarehouseMutationResult<{ verificationId: number }>> {
  try {
    const { workspaceId } = await requireWarehousePermission('wh:stock_masuk', 'Verifikasi RTS');
    const svc = createServiceSupabase();
    const userId = await getCurrentUserId();
    if (!userId) throw new Error('Pengguna tidak ditemukan.');

    const { data: verification, error: verificationErr } = await svc
      .from('warehouse_rts_verifications')
      .select('id, order_id, business_code, order_status, scope, status')
      .eq('id', verificationId)
      .eq('workspace_id', workspaceId)
      .single();
    if (verificationErr || !verification) throw new Error('Verifikasi RTS tidak ditemukan.');
    if (verification.status !== 'pending') {
      throw new Error('Verifikasi RTS ini tidak lagi berstatus pending.');
    }

    const { data: itemRows, error: itemsErr } = await svc
      .from('warehouse_rts_verification_items')
      .select(`
        id,
        warehouse_product_id,
        expected_qty,
        warehouse_products(id, name, category, entity, warehouse, unit)
      `)
      .eq('workspace_id', workspaceId)
      .eq('verification_id', verificationId)
      .order('id', { ascending: true });
    if (itemsErr) throw itemsErr;
    if (!itemRows || itemRows.length === 0) {
      throw new Error('Verifikasi RTS ini belum punya item yang bisa diproses. Benahi mapping produk/business lalu refresh queue RTS.');
    }

    const submittedById = new Map<number, {
      mode: WarehouseRtsReturnMode;
      restockQty: number;
      targetBatchId?: number | null;
      notes?: string | null;
      allocations: Array<{
        targetProductId: number;
        quantity: number;
        targetBatchId?: number | null;
        notes?: string | null;
      }>;
    }>();
    const stale = 'Daftar atau jumlah item RTS berubah. Muat ulang verifikasi.';
    if (!Array.isArray(payload.items) || payload.items.length !== itemRows.length) throw new Error(stale);
    const expected = new Map(itemRows.map(row => [Number(row.id), Number(row.expected_qty)]));
    for (const item of payload.items) {
      if (submittedById.has(item.itemId) || !Number.isFinite(item.expectedQty)
          || expected.get(item.itemId) !== item.expectedQty) throw new Error(stale);
      if (item.mode === 'decompose' ? !Array.isArray(item.allocations) : item.restockQty == null) {
        throw new Error('Jumlah hasil verifikasi RTS wajib diisi.');
      }
      submittedById.set(item.itemId, {
        mode: sanitizeWarehouseRtsReturnMode(item.mode),
        restockQty: Number(item.restockQty ?? 0),
        targetBatchId: item.targetBatchId == null ? null : Number(item.targetBatchId),
        notes: item.notes?.trim() || null,
        allocations: Array.isArray(item.allocations)
          ? item.allocations.map((allocation) => ({
              targetProductId: Number(allocation.targetProductId || 0),
              quantity: Number(allocation.quantity ?? 0),
              targetBatchId: allocation.targetBatchId == null ? null : Number(allocation.targetBatchId),
              notes: allocation.notes?.trim() || null,
            }))
          : [],
      });
    }

    const verificationItems = itemRows || [];
    const requestedTargetProductIds = new Set<number>();
    for (const submitted of Array.from(submittedById.values())) {
      if (submitted.mode === 'same_product') continue;
      for (const allocation of submitted.allocations) {
        if (allocation.targetProductId > 0 && allocation.quantity > QUANTITY_EPSILON) {
          requestedTargetProductIds.add(Number(allocation.targetProductId));
        }
      }
    }

    const targetProducts = await loadWarehouseProductsByIds(
      svc,
      Array.from(requestedTargetProductIds),
      workspaceId,
    );
    // Validate the entire verification before any batch, ledger or review writes.
    if (payload.notes != null && typeof payload.notes !== 'string') {
      throw new Error('Catatan verifikasi RTS harus berupa teks.');
    }
    const verificationNotes = payload.notes?.trim() || null;
    const plans = [];
    for (const item of verificationItems) {
      const receipts: Array<{
        productId: number; batchId: number; batchCode: string | null; quantity: number; notes: string;
      }> = [];
      const sourceProduct = item.warehouse_products as any;
      if (!sourceProduct) throw new Error('Produk sumber RTS tidak ditemukan.');

      const submitted = submittedById.get(Number(item.id));
      if (!submitted) throw new Error(stale);
      const expectedQty = Number(item.expected_qty || 0);
      const mode = sanitizeWarehouseRtsReturnMode(submitted.mode);
      const persistedAllocations: WarehouseRtsAllocationSnapshot[] = [];
      let restockQty = 0;
      let targetBatchCodeSnapshot: string | null = null;

      if (mode === 'same_product') {
        restockQty = Number(submitted.restockQty ?? 0);
        if (!Number.isFinite(restockQty)) throw new Error('Qty layak masuk tidak valid.');
        if (restockQty < 0) {
          throw new Error('Qty layak masuk tidak boleh negatif.');
        }
        if (restockQty - expectedQty > QUANTITY_EPSILON) {
          throw new Error('Qty layak masuk tidak boleh melebihi qty expected.');
        }
        if (restockQty > QUANTITY_EPSILON && !submitted.targetBatchId) {
          throw new Error('Batch tujuan wajib dipilih jika ada qty yang dikembalikan ke stok.');
        }

        if (restockQty > QUANTITY_EPSILON && submitted.targetBatchId) {
          const batch = await getBatchOrThrow(svc, Number(submitted.targetBatchId), Number(item.warehouse_product_id));
          targetBatchCodeSnapshot = batch.batch_code || null;
          receipts.push({
            productId: Number(item.warehouse_product_id),
            batchId: Number(submitted.targetBatchId),
            batchCode: targetBatchCodeSnapshot,
            quantity: restockQty,
            notes: [
              `RTS verified untuk order ${verification.order_id}`,
              verification.business_code ? `business ${verification.business_code}` : null,
              submitted.notes?.trim() || null,
            ].filter(Boolean).join(' • '),
          });

          persistedAllocations.push({
            warehouse_product_id: Number(item.warehouse_product_id),
            warehouse_product_name: sourceProduct.name || null,
            warehouse_product_category: sourceProduct.category || null,
            quantity: restockQty,
            target_batch_id: Number(submitted.targetBatchId),
            target_batch_code_snapshot: targetBatchCodeSnapshot,
            notes: submitted.notes?.trim() || null,
          });
        }
      } else {
        for (const allocation of submitted.allocations || []) {
          const quantity = Number(allocation.quantity ?? 0);
          if (!Number.isFinite(quantity)) throw new Error('Qty alokasi RTS tidak valid.');
          if (quantity < 0) {
            throw new Error('Qty alokasi RTS tidak boleh negatif.');
          }
          if (quantity <= QUANTITY_EPSILON) continue;
          if (!allocation.targetProductId) {
            throw new Error('Produk tujuan alokasi RTS wajib dipilih.');
          }
          if (!allocation.targetBatchId) {
            throw new Error('Batch tujuan wajib dipilih untuk setiap alokasi RTS.');
          }

          const targetProduct = targetProducts.get(Number(allocation.targetProductId));
          if (!targetProduct) {
            throw new Error('Produk tujuan alokasi RTS tidak ditemukan.');
          }
          if (
            targetProduct.entity !== sourceProduct.entity
            || targetProduct.warehouse !== sourceProduct.warehouse
          ) {
            throw new Error('Produk tujuan alokasi RTS harus berada di gudang/entity yang sama.');
          }

          const batch = await getBatchOrThrow(svc, Number(allocation.targetBatchId), Number(allocation.targetProductId));
          receipts.push({
            productId: Number(allocation.targetProductId),
            batchId: Number(allocation.targetBatchId),
            batchCode: batch.batch_code || null,
            quantity,
            notes: [
              `RTS decomposed untuk order ${verification.order_id}`,
              verification.business_code ? `business ${verification.business_code}` : null,
              `source ${sourceProduct.name || item.warehouse_product_id}`,
              allocation.notes?.trim() || submitted.notes?.trim() || null,
            ].filter(Boolean).join(' • '),
          });

          persistedAllocations.push({
            warehouse_product_id: Number(allocation.targetProductId),
            warehouse_product_name: targetProduct.name || null,
            warehouse_product_category: targetProduct.category || null,
            quantity,
            target_batch_id: Number(allocation.targetBatchId),
            target_batch_code_snapshot: batch.batch_code || null,
            notes: allocation.notes?.trim() || null,
          });
          restockQty += quantity;
        }

        if (restockQty - expectedQty > QUANTITY_EPSILON) {
          throw new Error('Total alokasi RTS tidak boleh melebihi qty expected.');
        }
      }

      const storedNotes = buildWarehouseRtsItemStoredNotes({
        userNotes: submitted.notes?.trim() || null,
        mode,
        allocations: persistedAllocations,
      });

      plans.push({
        itemId: Number(item.id),
        productId: Number(item.warehouse_product_id),
        expectedQty,
        mode,
        receipts,
        notes: storedNotes,
      });
    }

    const { data, error } = await svc.rpc('warehouse_complete_rts', {
      p_workspace_id: workspaceId,
      p_verification_id: verificationId,
      p_actor_id: userId,
      p_order_id: String(verification.order_id),
      p_notes: verificationNotes,
      p_plans: plans,
    });
    if (error) throw error;
    if (data?.verificationId !== verificationId || !Array.isArray(data.receipts)) {
      throw new Error('Hasil verifikasi RTS tidak tersedia.');
    }

    // Notify only for receipts that the database has committed.
    if (data.receipts.length) {
      const userName = await getCurrentUserName();
      for (const receipt of data.receipts) {
        void notifyDirekturs(workspaceId, formatNotification('Stock Masuk', receipt.name,
          receipt.quantity, `${receipt.warehouse} - ${receipt.entity}`, userName));
      }
    }

    return {
      success: true,
      data: { verificationId },
    };
  } catch (error) {
    return {
      success: false,
      error: getWarehouseMutationErrorMessage(error, 'Gagal menyelesaikan verifikasi RTS.'),
    };
  }
}

// ============================================================
// SCALEV FIFO DEDUCTION (called from webhook)
// ============================================================

export async function deductStockFifo(
  workspaceId: string,
  scalevProductName: string,
  quantity: number,
  scalevOrderId: string,
  scalevOrderDbId?: number,
) {
  const svc = createServiceSupabase();

  // Deprecated compatibility helper: only allow an exact legacy mapping.
  const legacyMappings = await fetchScalevMappingsByProductNames(svc, workspaceId, [scalevProductName]);
  const mapping = legacyMappings.find((row) =>
    row.scalev_product_name === scalevProductName
    && row.warehouse_product_id != null
    && !row.is_ignored
    && !isSuspiciousLegacyScalevTarget({
      scalevProductName,
      mapping: row,
    })
  );
  if (!mapping?.warehouse_product_id) return null;

  // Call FIFO deduction function
  const { data, error } = await callWarehouseDeductFifoCompat(svc, {
    p_product_id: Number(mapping.warehouse_product_id),
    p_quantity: quantity,
    p_reference_type: 'scalev_order',
    p_reference_id: scalevOrderId,
    p_notes: `Auto-deduct: ${scalevProductName} x${quantity}`,
    p_scalev_order_id: scalevOrderDbId ?? null,
  });
  if (error) throw error;
  return { product: mapping.warehouse_products?.name || scalevProductName, deductions: data };
}

// ============================================================
// ORDER REVERSAL (for deleted/canceled orders)
// ============================================================

async function reverseOutstandingWarehouseDeductions(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  orderId: string,
  scalevOrderDbId?: number | null,
  reason: string = 'order no longer shipped/completed',
  orderSnapshot?: ScalevOrderWarehouseSnapshot | null,
) {
  const ledgerRows = await getScalevOrderLedgerRowsDetailed(svc, orderId, scalevOrderDbId);
  const outstandingGroups = summarizeOutstandingLedgerGroups(ledgerRows);
  if (outstandingGroups.length === 0) return 0;
  const orderContext = orderSnapshot === undefined
    ? await loadScalevOrderWarehouseSnapshot(svc, orderId, scalevOrderDbId, workspaceId)
    : orderSnapshot;
  const reversalNote = buildWarehouseReversalNote(orderId, reason, orderContext);

  let reversed = 0;
  for (const group of outstandingGroups) {
    if (group.batch_id != null) {
      await incrementBatchQuantityOrThrow(
        svc,
        group.batch_id,
        group.warehouse_product_id,
        Number(group.quantity),
      );
    }

    await insertLedgerEntry(svc, {
      workspace_id: workspaceId,
      warehouse_product_id: group.warehouse_product_id,
      batch_id: group.batch_id,
      movement_type: 'IN',
      quantity: Number(group.quantity),
      reference_type: 'scalev_order',
      reference_id: orderId,
      scalev_order_id: scalevOrderDbId ?? null,
      notes: reversalNote,
    });
    reversed++;
  }

  return reversed;
}

function buildScalevWarehouseLedgerNote(
  target: ResolvedWarehouseTarget,
  prefix: string = 'Auto',
) {
  return `${prefix}: ${target.scalev_product_name} x${target.quantity} [${target.note_context}]`;
}

async function applyScalevWarehouseTargets(
  svc: ReturnType<typeof createServiceSupabase>,
  order: ScalevOrderWarehouseSnapshot,
  targets: ResolvedWarehouseTarget[],
  notePrefix: string = 'Auto',
) {
  let deducted = 0;
  const deductAt = order.shipped_time || order.completed_time || new Date().toISOString();

  for (const target of targets) {
    const { error } = await callWarehouseDeductFifoCompat(svc, {
      p_product_id: target.warehouse_product_id,
      p_quantity: target.quantity,
      p_reference_type: 'scalev_order',
      p_reference_id: order.order_id,
      p_notes: buildScalevWarehouseLedgerNote(target, notePrefix),
      p_created_at: deductAt,
      p_scalev_order_id: order.id,
    });
    if (error) throw error;
    deducted++;
  }

  return deducted;
}

async function getIndependentWorkspaceOrderLedgerRows(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  orderId: string,
  scalevOrderDbId?: number | null,
) {
  const selectFields = 'id, warehouse_product_id, batch_id, quantity, movement_type, notes, created_at, reference_id, scalev_order_id';

  if (scalevOrderDbId != null) {
    const { data, error } = await svc
      .from('warehouse_stock_ledger')
      .select(selectFields)
      .eq('workspace_id', workspaceId)
      .eq('reference_type', 'scalev_order')
      .eq('scalev_order_id', scalevOrderDbId)
      .order('created_at', { ascending: true });
    if (error) throw error;
    if (data && data.length > 0) {
      return (data as any[]).map((row) => ({
        ...row,
        warehouse_product_id: Number(row.warehouse_product_id),
        batch_id: row.batch_id == null ? null : Number(row.batch_id),
        quantity: Number(row.quantity),
      })) as WarehouseLedgerRow[];
    }
  }

  const { data, error } = await svc
    .from('warehouse_stock_ledger')
    .select(selectFields)
    .eq('workspace_id', workspaceId)
    .eq('reference_type', 'scalev_order')
    .eq('reference_id', orderId)
    .order('created_at', { ascending: true });
  if (error) throw error;

  return (data || []).map((row: any) => ({
    ...row,
    warehouse_product_id: Number(row.warehouse_product_id),
    batch_id: row.batch_id == null ? null : Number(row.batch_id),
    quantity: Number(row.quantity),
  })) as WarehouseLedgerRow[];
}

async function reverseIndependentWorkspaceDeductions(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  order: ScalevOrderWarehouseSnapshot,
  reason: string,
) {
  const rows = await getIndependentWorkspaceOrderLedgerRows(
    svc,
    workspaceId,
    order.order_id,
    order.id,
  );
  const groups = summarizeOutstandingLedgerGroups(rows);
  let reversed = 0;

  for (const group of groups) {
    if (group.batch_id != null) {
      const { data: batch, error: batchError } = await svc
        .from('warehouse_batches')
        .select('id, current_qty')
        .eq('id', group.batch_id)
        .eq('workspace_id', workspaceId)
        .eq('warehouse_product_id', group.warehouse_product_id)
        .maybeSingle();
      if (batchError) throw batchError;
      if (!batch) throw new Error('Batch reversal tidak ditemukan di workspace order.');

      const { error: updateError } = await svc
        .from('warehouse_batches')
        .update({
          current_qty: Number(batch.current_qty || 0) + Number(group.quantity),
          is_active: true,
        })
        .eq('id', batch.id)
        .eq('workspace_id', workspaceId);
      if (updateError) throw updateError;
    }

    await insertLedgerEntry(svc, {
      workspace_id: workspaceId,
      warehouse_product_id: group.warehouse_product_id,
      batch_id: group.batch_id,
      movement_type: 'IN',
      quantity: Number(group.quantity),
      reference_type: 'scalev_order',
      reference_id: order.order_id,
      scalev_order_id: order.id,
      notes: `Reversal workspace: ${reason}`,
    });
    reversed += 1;
  }

  return reversed;
}

async function resolveIndependentWorkspaceOrderState(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  order: ScalevOrderWarehouseSnapshot,
) {
  // Every workspace uses this same canonical-first resolver. Product activity
  // and workspace ownership are enforced inside it; the old name mapping is
  // retained only as an internal compatibility fallback.
  const canonical = await resolveWarehouseTargetsForOrder(svc, order, workspaceId);
  const resolved = {
    targets: canonical.targets,
    desiredByProduct: canonical.desiredByProduct,
    unmappedProducts: canonical.unmappedProducts,
    skippedIgnored: canonical.skippedIgnored,
  };
  const existingRows = await getIndependentWorkspaceOrderLedgerRows(
    svc,
    workspaceId,
    order.order_id,
    order.id,
  );
  const outstandingGroups = summarizeOutstandingLedgerGroups(existingRows);
  const outstandingByProduct = aggregateOutstandingByProduct(outstandingGroups);

  return {
    businessMapping: canonical.mapping,
    lines: canonical.productLines,
    resolved,
    outstandingGroups,
    outstandingByProduct,
  };
}

async function reconcileIndependentWorkspaceScalevOrder(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  order: ScalevOrderWarehouseSnapshot,
  goLiveAt: string | null,
) {
  if (!isWarehouseGoLiveActive(goLiveAt) || isScalevOrderBeforeWarehouseGoLive(order, goLiveAt)) {
    return {
      action: 'skipped_pre_go_live',
      reversed: 0,
      deducted: 0,
      skipped: 0,
      unmapped_products: [],
    };
  }

  const {
    businessMapping,
    lines,
    resolved,
    outstandingGroups,
    outstandingByProduct,
  } = await resolveIndependentWorkspaceOrderState(svc, workspaceId, order);

  if (isReturnedScalevOrderStatus(order.status)) {
    return {
      action: 'rts_pending_manual',
      reversed: 0,
      deducted: 0,
      skipped: resolved.skippedIgnored,
      unmapped_products: resolved.unmappedProducts,
    };
  }

  if (!isTerminalScalevOrderStatus(order.status)) {
    const reversed = await reverseIndependentWorkspaceDeductions(
      svc,
      workspaceId,
      order,
      `status changed to ${order.status || 'unknown'}`,
    );
    return {
      action: reversed > 0 ? 'reversed' : 'unchanged',
      reversed,
      deducted: 0,
      skipped: resolved.skippedIgnored,
      unmapped_products: resolved.unmappedProducts,
    };
  }

  if (!businessMapping) {
    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: resolved.skippedIgnored,
      unmapped_products: resolved.unmappedProducts,
      problem: 'no_business_mapping',
      problem_detail: `Business ${order.business_code || '-'} tidak memiliki warehouse milik workspace ini.`,
    };
  }

  if (lines.length === 0) {
    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: resolved.skippedIgnored,
      unmapped_products: [],
      problem: 'no_order_lines',
      problem_detail: `Order ${order.order_id} tidak memiliki order lines di workspace ini.`,
    };
  }

  if (resolved.unmappedProducts.length > 0 && outstandingGroups.length > 0) {
    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: resolved.skippedIgnored,
      unmapped_products: resolved.unmappedProducts,
      problem: 'no_product_mapping',
      problem_detail: `Mapping produk workspace belum lengkap: ${resolved.unmappedProducts.join(', ')}`,
    };
  }

  if (
    resolved.unmappedProducts.length === 0
    && mapsEqualWithTolerance(outstandingByProduct, resolved.desiredByProduct)
  ) {
    return {
      action: 'unchanged',
      reversed: 0,
      deducted: 0,
      skipped: resolved.skippedIgnored,
      unmapped_products: [],
    };
  }

  let reversed = 0;
  if (resolved.unmappedProducts.length === 0 && outstandingGroups.length > 0) {
    reversed = await reverseIndependentWorkspaceDeductions(
      svc,
      workspaceId,
      order,
      `reconcile before ${order.status || 'unknown'} deduction`,
    );
  }

  const deductAt = order.shipped_time || order.completed_time || new Date().toISOString();
  let deducted = 0;
  for (const target of resolved.targets) {
    const { error } = await callWarehouseDeductFifoForWorkspace(svc, workspaceId, {
      p_product_id: target.warehouse_product_id,
      p_quantity: target.quantity,
      p_reference_type: 'scalev_order',
      p_reference_id: order.order_id,
      p_scalev_order_id: order.id,
      p_created_at: deductAt,
      p_notes: `Auto workspace: ${target.scalev_product_name} x${target.quantity} [workspace:${workspaceId}]`,
    });
    if (error) throw error;
    deducted += 1;
  }

  return {
    action: resolved.unmappedProducts.length > 0 ? 'partial' : 'deducted',
    reversed,
    deducted,
    skipped: resolved.skippedIgnored,
    unmapped_products: resolved.unmappedProducts,
    ...(resolved.unmappedProducts.length > 0
      ? {
          problem: 'no_product_mapping',
          problem_detail: `Mapping produk workspace belum lengkap: ${resolved.unmappedProducts.join(', ')}`,
        }
      : {}),
  };
}

export async function reverseWarehouseDeductions(
  requestedWorkspaceId: string,
  orderId: string,
  scalevOrderDbId?: number | null,
  reason: string = 'order no longer shipped/completed',
): Promise<number> {
  const svc = createServiceSupabase();
  const workspaceId = requireExplicitWorkspaceId(requestedWorkspaceId, 'Warehouse reversal');
  return reverseOutstandingWarehouseDeductions(svc, workspaceId, orderId, scalevOrderDbId, reason);
}

export async function reconcileScalevOrderWarehouse(
  orderId: string,
  scalevOrderDbId?: number | null,
  requestedWorkspaceId?: string,
) {
  const svc = createServiceSupabase();
  const workspaceId = requireExplicitWorkspaceId(
    requestedWorkspaceId,
    'Warehouse reconciliation',
  );
  const order = await loadScalevOrderWarehouseSnapshot(
    svc,
    orderId,
    scalevOrderDbId,
    workspaceId,
  );
  if (!order) throw new Error(`Order ${orderId} tidak ditemukan`);
  const goLiveAt = await loadWarehouseGoLiveAt(svc, workspaceId);

  const reconcileMode = await loadWarehouseReconcileMode(svc, workspaceId);

  if (reconcileMode === 'strict_mapping') {
    return reconcileIndependentWorkspaceScalevOrder(
      svc,
      workspaceId,
      order,
      goLiveAt,
    );
  }

  if (!isWarehouseGoLiveActive(goLiveAt)) {
    return {
      action: 'skipped_pre_go_live',
      reversed: 0,
      deducted: 0,
      skipped: 0,
      unmapped_products: [],
    };
  }

  if (isScalevOrderBeforeWarehouseGoLive(order, goLiveAt)) {
    if (isReturnedScalevOrderStatus(order.status)) {
      const assessment = await assessScalevOrderWarehouseState(svc, order, workspaceId);
      // A missing queue RPC is an operational failure, never authorization to restock.
      return queueWarehouseRtsVerification(svc, workspaceId, assessment, 'pre_go_live');
    }

    try {
      await cancelPendingWarehouseRtsVerification(svc, workspaceId, order.id, order.status || null);
    } catch (error) {
      if (!isMissingWarehouseTableError(error)) throw error;
    }
    return {
      action: 'skipped_pre_go_live',
      reversed: 0,
      deducted: 0,
      skipped: 0,
      unmapped_products: [],
    };
  }

  const assessment = await assessScalevOrderWarehouseState(svc, order, workspaceId);
  const isTerminal = isTerminalScalevOrderStatus(order.status);

  if (isReturnedScalevOrderStatus(order.status)) {
    return queueWarehouseRtsVerification(svc, workspaceId, assessment, 'post_go_live');
  }

  try {
    await cancelPendingWarehouseRtsVerification(svc, workspaceId, order.id, order.status || null);
  } catch (error) {
    if (!isMissingWarehouseTableError(error)) throw error;
  }

  if (!isTerminal) {
    const reversed = await reverseOutstandingWarehouseDeductions(
      svc,
      workspaceId,
      order.order_id,
      order.id,
      `status changed to ${order.status || 'unknown'}`,
      order,
    );
    return {
      action: reversed > 0 ? 'reversed' : 'unchanged',
      reversed,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
    };
  }

  if (!assessment.mapping || assessment.productLines.length === 0) {
    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      ...buildWarehouseIssueSummary(assessment),
    };
  }

  if (assessment.unmappedProducts.length > 0) {
    if (assessment.outstandingGroups.length === 0 && assessment.targets.length > 0) {
      const deducted = await applyScalevWarehouseTargets(svc, order, assessment.targets);

      return {
        action: 'partial',
        reversed: 0,
        deducted,
        skipped: assessment.skippedIgnored,
        unmapped_products: assessment.unmappedProducts,
        ...buildWarehouseIssueSummary(assessment),
      };
    }

    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      ...buildWarehouseIssueSummary(assessment),
    };
  }

  if (assessment.targets.length === 0) {
    return {
      action: 'unchanged',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: [],
    };
  }

  const alreadyMatched = mapsEqualWithTolerance(assessment.outstandingByProduct, assessment.desiredByProduct);
  if (alreadyMatched) {
    return {
      action: 'unchanged',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: [],
    };
  }

  const reversed = await reverseOutstandingWarehouseDeductions(
    svc,
    workspaceId,
    order.order_id,
    order.id,
    `reconcile before ${order.status || 'unknown'} deduction`,
    order,
  );

  const deducted = await applyScalevWarehouseTargets(svc, order, assessment.targets);

  return {
    action: 'deducted',
    reversed,
    deducted,
    skipped: assessment.skippedIgnored,
    unmapped_products: [],
  };
}

export async function repairPreGoLiveWrongAttributionOrder(orderId: string, scalevOrderDbId?: number | null) {
  const { workspaceId } = await requireWarehousePermission('wh:mapping_sync', 'Sync Deduction Gudang');
  const svc = createServiceSupabase();
  const order = await loadScalevOrderWarehouseSnapshot(svc, orderId, scalevOrderDbId, workspaceId);
  if (!order) throw new Error(`Order ${orderId} tidak ditemukan`);

  const goLiveAt = await loadWarehouseGoLiveAt(svc, workspaceId);
  if (isWarehouseGoLiveActive(goLiveAt) && !isScalevOrderBeforeWarehouseGoLive(order, goLiveAt)) {
    throw new Error(`Order ${orderId} bukan order pra-go-live.`);
  }

  const assessment = await assessScalevOrderWarehouseState(svc, order, workspaceId);
  const isTerminal = isTerminalScalevOrderStatus(order.status);
  if (!isTerminal) {
    return {
      action: 'skipped_non_terminal',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
    };
  }

  if (!assessment.mapping || assessment.productLines.length === 0) {
    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      ...buildWarehouseIssueSummary(assessment),
    };
  }

  if (assessment.unmappedProducts.length > 0) {
    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      ...buildWarehouseIssueSummary(assessment),
    };
  }

  if (assessment.targets.length === 0) {
    return {
      action: 'unchanged',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: [],
    };
  }

  if (assessment.outstandingGroups.length === 0) {
    return {
      action: 'skipped_no_existing_ledger',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: [],
    };
  }

  const alreadyMatched = mapsEqualWithTolerance(assessment.outstandingByProduct, assessment.desiredByProduct);
  if (alreadyMatched) {
    return {
      action: 'unchanged',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: [],
    };
  }

  const reversed = await reverseOutstandingWarehouseDeductions(
    svc,
    workspaceId,
    order.order_id,
    order.id,
    'Deduction lama dibatalkan karena target produk warehouse salah.',
    order,
  );
  const deducted = await applyScalevWarehouseTargets(svc, order, assessment.targets, 'Repair pra-go-live');

  await recordWarehouseActivityLog({
    scope: 'pre_go_live_ledger_repair',
    action: 'repair_wrong_attribution',
    screen: 'Daily Summary',
    summary: `Memperbaiki salah atribusi deduction order ${order.order_id}`,
    targetType: 'scalev_order',
    targetId: String(order.id),
    targetLabel: order.order_id,
    businessCode: order.business_code || null,
    changedFields: ['warehouse_deduction'],
    beforeState: {
      outstanding_by_product: Object.fromEntries(assessment.outstandingByProduct.entries()),
    },
    afterState: {
      desired_by_product: Object.fromEntries(assessment.desiredByProduct.entries()),
    },
    context: {
      reversed,
      deducted,
      shipped_time: order.shipped_time || null,
      completed_time: order.completed_time || null,
      targets: assessment.targets.map((target) => ({
        warehouse_product_id: target.warehouse_product_id,
        scalev_product_name: target.scalev_product_name,
        quantity: target.quantity,
        note_context: target.note_context,
      })),
    },
  });

  return {
    action: 'repaired_pre_go_live',
    reversed,
    deducted,
    skipped: assessment.skippedIgnored,
    unmapped_products: [],
  };
}

// ── Backfill warehouse deductions for shipped orders missing deductions ──
export async function backfillWarehouseDeductions(date: string) {
  const { workspaceId } = await requireWarehousePermission('wh:mapping_sync', 'Sync Deduction Gudang');
  const svc = createServiceSupabase();
  const goLiveAt = await loadWarehouseGoLiveAt(svc, workspaceId);
  const reconcileMode = await loadWarehouseReconcileMode(svc, workspaceId);
  if (!isWarehouseGoLiveActive(goLiveAt) || isDateBeforeWarehouseGoLive(date, goLiveAt)) {
    return { checked: 0, deducted: 0, reversed: 0, skipped: 0 };
  }

  const isGoLiveDay = isWarehouseGoLiveDate(date, goLiveAt);
  const dayStart = `${date}T00:00:00+07:00`;
  const dayEnd = `${date}T23:59:59.999+07:00`;

  let orders: Array<{
    id: number;
    order_id: string;
    business_code: string | null;
    status?: string | null;
    shipped_time: string | null;
    completed_time?: string | null;
  }> = [];
  let usedBacklogQueue = false;

  // Prefer the backlog queue so repair only touches orders that are actually mismatched.
  const backlogLimit = 500;
  let backlogOffset = 0;
  const backlogOrderIds: string[] = [];
  if (!isGoLiveDay && reconcileMode === 'legacy_attribution') {
    while (true) {
      const backlogResult = await svc.rpc('warehouse_daily_undeducted_orders', {
        p_workspace_id: workspaceId,
        p_date: date,
        p_limit: backlogLimit,
        p_offset: backlogOffset,
      });
      if (backlogResult.error && !isMissingRpcFunctionError(backlogResult.error, 'warehouse_daily_undeducted_orders')) {
        throw backlogResult.error;
      }
      if (backlogResult.error) break;
      if (!Array.isArray(backlogResult.data)) break;

      const page = (backlogResult.data || [])
        .map((row: any) => String(row.order_id || '').trim())
        .filter(Boolean);
      if (page.length === 0) {
        usedBacklogQueue = true;
        break;
      }

      backlogOrderIds.push(...page);
      usedBacklogQueue = true;
      const totalCount = Number((backlogResult.data || [])[0]?.total_count || 0);
      backlogOffset += page.length;
      if (backlogOffset >= totalCount) break;
    }
  }

  if (usedBacklogQueue) {
    const uniqueOrderIds = Array.from(new Set(backlogOrderIds));
    if (uniqueOrderIds.length === 0) {
      return { checked: 0, deducted: 0, reversed: 0, skipped: 0 };
    }

    for (let i = 0; i < uniqueOrderIds.length; i += 200) {
      const chunk = uniqueOrderIds.slice(i, i + 200);
      const { data: pageOrders, error: ordErr } = await svc
        .from('scalev_orders')
        .select('id, order_id, business_code, status, shipped_time, completed_time')
        .eq('workspace_id', workspaceId)
        .in('order_id', chunk)
        .in('status', ['shipped', 'completed']);
      if (ordErr) throw ordErr;
      orders.push(...((pageOrders || []) as any[]));
    }
  } else {
    if (isGoLiveDay) {
      orders = (await fetchScalevOrdersForDate(svc, date, workspaceId)) as any[];
    } else {
      // Fallback for older databases without the backlog RPC.
      const { data: allOrders, error: ordErr } = await svc
        .from('scalev_orders')
        .select('id, order_id, business_code, status, shipped_time, completed_time')
        .eq('workspace_id', workspaceId)
        .in('status', ['shipped', 'completed'])
        .gte('shipped_time', dayStart)
        .lt('shipped_time', dayEnd)
        .limit(5000);
      if (ordErr) throw ordErr;
      orders = (allOrders || []) as any[];
    }
  }

  if (isGoLiveDay) {
    orders = orders.filter((order) => isScalevOrderOnOrAfterWarehouseGoLive(order, goLiveAt));
  }

  if (!orders || orders.length === 0) return { checked: 0, deducted: 0, reversed: 0, skipped: 0 };

  let totalDeducted = 0;
  let totalSkipped = 0;
  let totalReversed = 0;
  let checked = 0;

  for (const order of orders) {
    checked++;

    const result = await reconcileScalevOrderWarehouse(order.order_id, order.id, workspaceId);
    totalDeducted += Number(result.deducted || 0);
    totalReversed += Number(result.reversed || 0);
    totalSkipped += Number(result.skipped || 0) + Number((result.unmapped_products || []).length);
  }

  return { checked, deducted: totalDeducted, reversed: totalReversed, skipped: totalSkipped };
}

// ── Get shipped orders that have NO warehouse deduction for a date ──
export async function getUndeductedOrders(
  date: string,
  options?: { limit?: number; offset?: number },
): Promise<WarehouseUndeductedOrdersResult> {
  const { workspaceId } = await requireWarehouseAccess('Daily Summary');
  const svc = createServiceSupabase();
  const limit = Math.min(Math.max(Number(options?.limit || 100), 1), 500);
  const offset = Math.max(Number(options?.offset || 0), 0);
  const emptyResult = { rows: [], totalCount: 0, limit, offset, hasMore: false };
  const goLiveAt = await loadWarehouseGoLiveAt(svc, workspaceId);
  const reconcileMode = await loadWarehouseReconcileMode(svc, workspaceId);
  if (!isWarehouseGoLiveActive(goLiveAt) || isDateBeforeWarehouseGoLive(date, goLiveAt)) {
    return emptyResult;
  }

  const isGoLiveDay = isWarehouseGoLiveDate(date, goLiveAt);

  if (!isGoLiveDay && reconcileMode === 'legacy_attribution') {
    const page = await readDailyQueuePage(svc, workspaceId, date, limit, offset);
    if (page) return page;
  }

  const orders = (await fetchScalevOrdersForDate(svc, date, workspaceId))
    .filter((order) => !isGoLiveDay || isScalevOrderOnOrAfterWarehouseGoLive(order, goLiveAt));
  if (orders.length === 0) {
    return emptyResult;
  }

  const outstandingByOrder = reconcileMode === 'legacy_attribution'
    ? await fetchOutstandingLedgerByOrderProduct(svc, orders, workspaceId)
    : new Map<string, Map<number, number>>();

  const results: WarehouseUndeductedOrderIssue[] = [];

  for (const order of orders) {
    if (reconcileMode === 'strict_mapping') {
      const state = await resolveIndependentWorkspaceOrderState(svc, workspaceId, order);
      const hasIssue = state.lines.length === 0
        || !state.businessMapping
        || state.resolved.unmappedProducts.length > 0
        || !mapsEqualWithTolerance(state.outstandingByProduct, state.resolved.desiredByProduct);
      if (!hasIssue) continue;

      let problem = 'unknown';
      let problemDetail = `Deduction order ${order.order_id} tidak sesuai mapping workspace.`;
      if (!state.businessMapping) {
        problem = 'no_business_mapping';
        problemDetail = `Business ${order.business_code || '-'} belum memiliki mapping warehouse.`;
      } else if (state.lines.length === 0) {
        problem = 'no_order_lines';
        problemDetail = `Order ${order.order_id} tidak memiliki order lines di workspace ini.`;
      } else if (state.resolved.unmappedProducts.length > 0) {
        problem = 'no_product_mapping';
        problemDetail = `Mapping produk belum lengkap: ${state.resolved.unmappedProducts.join(', ')}`;
      }

      results.push({
        order_id: order.order_id,
        business_code: order.business_code || null,
        product_lines: state.lines,
        problem,
        problem_detail: problemDetail,
      });
      continue;
    }

    const resolved = await resolveWarehouseTargetsForOrder(svc, order, workspaceId);
    const outstanding = outstandingByOrder.get(order.order_id) || new Map<number, number>();
    const hasIssue = resolved.productLines.length === 0
      || resolved.unmappedProducts.length > 0
      || !mapsEqualWithTolerance(outstanding, resolved.desiredByProduct);
    if (!hasIssue) continue;

    const issue = buildWarehouseIssueSummaryFromState({
      orderId: order.order_id,
      businessCode: order.seller_business_code || order.business_code,
      productLines: resolved.productLines,
      unmappedProducts: resolved.unmappedProducts,
      mapping: resolved.mapping,
      allowedMappings: resolved.allowedMappings,
    });

    results.push({
      order_id: order.order_id,
      business_code: order.seller_business_code || order.business_code,
      product_lines: resolved.productLines,
      problem: issue.problem,
      problem_detail: issue.problem_detail,
    });
  }

  const problemRank: Record<string, number> = {
    no_business_mapping: 1,
    no_product_mapping: 2,
    no_order_lines: 3,
    unknown: 4,
  };

  results.sort((a, b) => {
    const rankDiff = (problemRank[a.problem] || 99) - (problemRank[b.problem] || 99);
    if (rankDiff !== 0) return rankDiff;
    return b.order_id.localeCompare(a.order_id);
  });

  const rows = results.slice(offset, offset + limit);
  return {
    rows,
    totalCount: results.length,
    limit,
    offset,
    hasMore: offset + rows.length < results.length,
  };
}

// ── Backfill a single order's warehouse deduction ──
export async function backfillSingleOrder(orderId: string) {
  const { workspaceId } = await requireWarehousePermission('wh:mapping_sync', 'Sync Deduction Gudang');
  const svc = createServiceSupabase();

  // Get order
  const { data: order, error: ordErr } = await svc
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
      status,
      shipped_time,
      completed_time
    `)
    .eq('order_id', orderId)
    .eq('workspace_id', workspaceId)
    .single();
  if (ordErr || !order) throw new Error(`Order ${orderId} tidak ditemukan`);
  const result = await reconcileScalevOrderWarehouse(order.order_id, order.id, workspaceId);
  return {
    deducted: Number(result.deducted || 0),
    reversed: Number(result.reversed || 0),
    skipped: Number(result.skipped || 0) + Number((result.unmapped_products || []).length),
    action: result.action,
    ...(('problem' in result && result.problem) ? { problem: result.problem, problem_detail: result.problem_detail } : {}),
  };
}

// ── Get deduction log for a date (side-by-side scalev vs warehouse product) ──
export async function getDeductionLog(date: string) {
  const { workspaceId } = await requireWarehouseAccess('Daily Summary');
  const svc = createServiceSupabase();
  return readDailyDeductionLog(svc, workspaceId, date);
}

// Next.js requires explicit async exports in a use-server module. These wrappers
// preserve the legacy API; new callers import the focused action modules directly.
export async function getWarehouseGoLiveState(...args: Parameters<typeof getWarehouseGoLiveStateAction>) {
  return getWarehouseGoLiveStateAction(...args);
}

export async function getStockBalance(...args: Parameters<typeof getStockBalanceAction>) {
  return getStockBalanceAction(...args);
}

export async function getWipEventHistory(...args: Parameters<typeof getWipEventHistoryAction>) {
  return getWipEventHistoryAction(...args);
}

export async function getStockByBatch(...args: Parameters<typeof getStockByBatchAction>) {
  return getStockByBatchAction(...args);
}

export async function getLedgerHistory(...args: Parameters<typeof getLedgerHistoryAction>) {
  return getLedgerHistoryAction(...args);
}

export async function getLedgerQuantitySum(...args: Parameters<typeof getLedgerQuantitySumAction>) {
  return getLedgerQuantitySumAction(...args);
}

export async function getDailyMovementSummary(...args: Parameters<typeof getDailyMovementSummaryAction>) {
  return getDailyMovementSummaryAction(...args);
}

export async function getBatches(...args: Parameters<typeof getBatchesAction>) {
  return getBatchesAction(...args);
}

export async function getProductsFull(...args: Parameters<typeof getProductsFullAction>) {
  return getProductsFullAction(...args);
}

export async function getProducts(...args: Parameters<typeof getProductsAction>) {
  return getProductsAction(...args);
}

export async function createProduct(...args: Parameters<typeof createProductAction>) {
  return createProductAction(...args);
}

export async function updateProduct(...args: Parameters<typeof updateProductAction>) {
  return updateProductAction(...args);
}

export async function deactivateProduct(...args: Parameters<typeof deactivateProductAction>) {
  return deactivateProductAction(...args);
}

export async function getVendors(...args: Parameters<typeof getVendorsAction>) {
  return getVendorsAction(...args);
}

export async function createVendor(...args: Parameters<typeof createVendorAction>) {
  return createVendorAction(...args);
}

export async function updateVendor(...args: Parameters<typeof updateVendorAction>) {
  return updateVendorAction(...args);
}

export async function deleteVendor(...args: Parameters<typeof deleteVendorAction>) {
  return deleteVendorAction(...args);
}

export async function getScalevMappings(...args: Parameters<typeof getScalevMappingsAction>) {
  return getScalevMappingsAction(...args);
}

export async function getScalevFrequencies(...args: Parameters<typeof getScalevFrequenciesAction>) {
  return getScalevFrequenciesAction(...args);
}

export async function getScalevPriceTiers(...args: Parameters<typeof getScalevPriceTiersAction>) {
  return getScalevPriceTiersAction(...args);
}

export async function updateScalevMapping(...args: Parameters<typeof updateScalevMappingAction>) {
  return updateScalevMappingAction(...args);
}

export async function syncScalevProductNames(...args: Parameters<typeof syncScalevProductNamesAction>) {
  return syncScalevProductNamesAction(...args);
}

export async function getWarehouseBusinessMappings(...args: Parameters<typeof getWarehouseBusinessMappingsAction>) {
  return getWarehouseBusinessMappingsAction(...args);
}

export async function updateWarehouseBusinessMapping(...args: Parameters<typeof updateWarehouseBusinessMappingAction>) {
  return updateWarehouseBusinessMappingAction(...args);
}

export async function createWarehouseBusinessMapping(...args: Parameters<typeof createWarehouseBusinessMappingAction>) {
  return createWarehouseBusinessMappingAction(...args);
}

export async function removeWarehouseBusinessMapping(...args: Parameters<typeof removeWarehouseBusinessMappingAction>) {
  return removeWarehouseBusinessMappingAction(...args);
}

export type { MovementType } from './warehouse-ledger-types';
export type { ReferenceType } from './warehouse-ledger-types';
export type { LedgerEntry } from './warehouse-ledger-types';

export async function getActiveSOSession(...args: Parameters<typeof getActiveSOSessionAction>) {
  return getActiveSOSessionAction(...args);
}

export async function getSOSessionItems(...args: Parameters<typeof getSOSessionItemsAction>) {
  return getSOSessionItemsAction(...args);
}

export async function createStockOpnameSession(...args: Parameters<typeof createStockOpnameSessionAction>) {
  return createStockOpnameSessionAction(...args);
}

export async function saveStockOpnameCounts(...args: Parameters<typeof saveStockOpnameCountsAction>) {
  return saveStockOpnameCountsAction(...args);
}

export async function submitSOForReview(...args: Parameters<typeof submitSOForReviewAction>) {
  return submitSOForReviewAction(...args);
}

export async function revertSOToCounting(...args: Parameters<typeof revertSOToCountingAction>) {
  return revertSOToCountingAction(...args);
}

export async function approveStockOpname(...args: Parameters<typeof approveStockOpnameAction>) {
  return approveStockOpnameAction(...args);
}

export async function cancelSOSession(...args: Parameters<typeof cancelSOSessionAction>) {
  return cancelSOSessionAction(...args);
}

export type { ConversionSource } from './warehouse-ledger-types';

export async function recordStockIn(...args: Parameters<typeof recordStockInAction>) {
  return recordStockInAction(...args);
}

export async function recordStockOut(...args: Parameters<typeof recordStockOutAction>) {
  return recordStockOutAction(...args);
}

export async function recordStockRTS(...args: Parameters<typeof recordStockRTSAction>) {
  return recordStockRTSAction(...args);
}

export async function recordStockAdjust(...args: Parameters<typeof recordStockAdjustAction>) {
  return recordStockAdjustAction(...args);
}

export async function recordTransfer(...args: Parameters<typeof recordTransferAction>) {
  return recordTransferAction(...args);
}

export async function recordConversion(...args: Parameters<typeof recordConversionAction>) {
  return recordConversionAction(...args);
}

export async function recordDispose(...args: Parameters<typeof recordDisposeAction>) {
  return recordDisposeAction(...args);
}

export async function createBatch(...args: Parameters<typeof createBatchAction>) {
  return createBatchAction(...args);
}
