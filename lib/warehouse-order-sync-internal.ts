// Trusted webhook and worker entry point. Manual sync checks the user's
// permission and resolves the workspace in the dashboard action before calling.
import { createServiceSupabase } from './supabase-server';
import type { ScalevOrderWarehouseSnapshot } from './warehouse-daily-orders-internal';
import { requireExplicitWorkspaceId } from './workspace-scope';
import { isWarehouseGoLiveActive, loadWarehouseGoLiveAt } from './warehouse-go-live';
import { getScalevOrderWarehouseLines } from './warehouse-order-targets-internal';
import { loadOutstandingGroups, mapsEqualWithTolerance, postOrderReconciliation } from './warehouse-reconciliation-internal';
import { queueWarehouseRtsVerification } from './warehouse-rts-dispatch-internal';
import {
  assessScalevOrderWarehouseState, buildWarehouseIssueSummary, isReturnedScalevOrderStatus,
  isScalevOrderBeforeWarehouseGoLive, isTerminalScalevOrderStatus, loadScalevOrderWarehouseSnapshot,
  loadWarehouseReconcileMode, resolveIndependentWorkspaceOrderState,
} from './warehouse-order-state-internal';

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
    const { reversed } = await postOrderReconciliation(
      svc, workspaceId, order, outstandingGroups, [], `status changed to ${order.status || 'unknown'}`, 'strict', lines,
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

  const { reversed, deducted } = await postOrderReconciliation(
    svc, workspaceId, order, outstandingGroups, resolved.targets,
    `reconcile before ${order.status || 'unknown'} deduction`, 'strict', lines,
  );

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
  const order = await loadScalevOrderWarehouseSnapshot(svc, orderId, scalevOrderDbId, workspaceId);
  if (!order) throw new Error(`Order ${orderId} tidak ditemukan`);
  const groups = await loadOutstandingGroups(svc, workspaceId, order);
  const lines = await getScalevOrderWarehouseLines(svc, order.id, workspaceId);
  const { reversed } = await postOrderReconciliation(svc, workspaceId, order, groups, [], reason, 'legacy', lines);
  return reversed;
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
  try {
    return await reconcileSnapshot(svc, workspaceId, order);
  } catch (error) {
    if ((error as { code?: string })?.code !== 'PWR01') throw error;
    return {
      action: 'partial', reversed: 0, deducted: 0, skipped: 1, unmapped_products: [],
      problem: 'rts_conflict',
      problem_detail: 'RTS sudah diverifikasi atau diterima. Tinjau pesanan sebelum mengubah stok.',
    };
  }
}

async function reconcileSnapshot(
  svc: ReturnType<typeof createServiceSupabase>, workspaceId: string, order: ScalevOrderWarehouseSnapshot,
) {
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

    await postOrderReconciliation(svc, workspaceId, order, [], [], '', 'legacy', []);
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

  // Even an unchanged order may have a pending RTS to cancel. Send the
  // cancellation and any stock movement under the same order and RTS locks.
  const { outstandingGroups, targets, productLines, unmappedProducts, skippedIgnored } = assessment;
  const post = (reverse: boolean, deduct: boolean, reason = '') => postOrderReconciliation(
    svc, workspaceId, order, reverse ? outstandingGroups : [], deduct ? targets : [],
    reason, 'legacy', productLines,
  );
  const summary = { skipped: skippedIgnored, unmapped_products: unmappedProducts };
  if (!isTerminal) {
    const counts = await post(true, false, `status changed to ${order.status || 'unknown'}`);
    return { action: counts.reversed ? 'reversed' : 'unchanged', ...counts, ...summary };
  }

  if (!assessment.mapping || !productLines.length || unmappedProducts.length) {
    const allowPartial = Boolean(assessment.mapping && productLines.length && !outstandingGroups.length);
    const counts = await post(false, allowPartial);
    return { action: 'partial', ...counts, ...summary, ...buildWarehouseIssueSummary(assessment) };
  }

  if (!targets.length || mapsEqualWithTolerance(assessment.outstandingByProduct, assessment.desiredByProduct)) {
    return { action: 'unchanged', ...await post(false, false), ...summary };
  }

  const counts = await post(true, true, `reconcile before ${order.status || 'unknown'} deduction`);
  return { action: 'deducted', ...counts, ...summary };
}
