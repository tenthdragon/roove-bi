// Trusted webhook and worker entry point. Manual sync checks the user's
// permission and resolves the workspace in the dashboard action before calling.
import { createServiceSupabase } from './supabase-server';
import type { ScalevOrderWarehouseSnapshot } from './warehouse-daily-orders-internal';
import { requireExplicitWorkspaceId } from './workspace-scope';
import { isWarehouseGoLiveActive, loadWarehouseGoLiveAt } from './warehouse-go-live';
import { isMissingWarehouseTableError } from './warehouse-catalog-reads-internal';
import { loadOutstandingGroups, mapsEqualWithTolerance, postOrderReconciliation } from './warehouse-reconciliation-internal';
import { cancelPendingWarehouseRtsVerification, queueWarehouseRtsVerification } from './warehouse-rts-dispatch-internal';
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
      svc, workspaceId, order, outstandingGroups, [], `status changed to ${order.status || 'unknown'}`, 'strict',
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
    `reconcile before ${order.status || 'unknown'} deduction`, 'strict',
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
  const { reversed } = await postOrderReconciliation(svc, workspaceId, order, groups, [], reason, 'legacy');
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
    const { reversed } = await postOrderReconciliation(
      svc, workspaceId, order, assessment.outstandingGroups, [], `status changed to ${order.status || 'unknown'}`, 'legacy',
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
      const { deducted } = await postOrderReconciliation(
        svc, workspaceId, order, [], assessment.targets, '', 'legacy',
      );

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

  const { reversed, deducted } = await postOrderReconciliation(
    svc, workspaceId, order, assessment.outstandingGroups, assessment.targets,
    `reconcile before ${order.status || 'unknown'} deduction`, 'legacy',
  );

  return {
    action: 'deducted',
    reversed,
    deducted,
    skipped: assessment.skippedIgnored,
    unmapped_products: [],
  };
}
