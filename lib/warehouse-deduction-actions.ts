'use server';

import { createServiceSupabase } from './supabase-server';
import { requireWarehouseAccess, requireWarehousePermission } from './warehouse-access';
import {
  fetchScalevOrdersForDate, fetchOutstandingLedgerByOrderProduct, readDailyQueuePage,
  type ScalevOrderLineForWarehouse,
  type WarehouseUndeductedOrderIssue, type WarehouseUndeductedOrdersResult,
} from './warehouse-daily-orders-internal';
import {
  mapsEqualWithTolerance, postOrderReconciliation,
} from './warehouse-reconciliation-internal';
import {
  assessScalevOrderWarehouseState, buildWarehouseIssueSummary, isScalevOrderBeforeWarehouseGoLive,
  isScalevOrderOnOrAfterWarehouseGoLive, isTerminalScalevOrderStatus, loadScalevOrderWarehouseSnapshot,
  loadWarehouseReconcileMode, resolveIndependentWorkspaceOrderState,
} from './warehouse-order-state-internal';
import { reconcileScalevOrderWarehouse } from './warehouse-order-sync-internal';
import { loadBackfillOrders } from './warehouse-backfill-internal';
import { readDailyDeductionLog } from './warehouse-deduction-log-internal';
import { formatBusinessTargetLabel, resolveWarehouseTargetsForOrder } from './warehouse-order-targets-internal';
import { recordWarehouseActivityLog } from './warehouse-activity-log-actions';
import {
  isWarehouseGoLiveActive,
  loadWarehouseGoLiveAt,
  isDateBeforeWarehouseGoLive,
  isWarehouseGoLiveDate,
} from './warehouse-go-live';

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

  const { reversed, deducted } = await postOrderReconciliation(
    svc, workspaceId, order, assessment.outstandingGroups, assessment.targets,
    'Deduction lama dibatalkan karena target produk warehouse salah.', 'repair', assessment.productLines,
  );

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
  let orders = await loadBackfillOrders(svc, workspaceId, date, isGoLiveDay, reconcileMode);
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
