import { requireExplicitWorkspaceId } from '@/lib/workspace-scope';
import { reconcileScalevOrderWarehouse } from '@/lib/warehouse-order-sync-internal';

function getWarehouseReconcileWebhookTimeoutMs() {
  const parsed = Math.trunc(Number(process.env.SCALEV_WEBHOOK_WAREHOUSE_TIMEOUT_MS));
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return 2_000;
}

export async function reconcileScalevOrderWarehouseBestEffort(
  savedOrder: { id: number; order_id: string },
  requestedWorkspaceId: string,
) {
  // The external ID may resolve a different display number than the event.
  const { id: scalevOrderDbId, order_id: orderId } = savedOrder;
  const workspaceId = requireExplicitWorkspaceId(
    requestedWorkspaceId,
    'ScaleV webhook warehouse reconciliation',
  );
  const timeoutMs = getWarehouseReconcileWebhookTimeoutMs();
  const failedResult = (err: any) => {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[scalev-webhook] warehouse reconcile failed for ${orderId}:`, message);
    return {
      action: 'warehouse_reconcile_failed',
      reversed: 0,
      deducted: 0,
      skipped: 0,
      unmapped_products: [],
      error: message,
    };
  };

  const deferredResult = () => {
    console.warn(`[scalev-webhook] warehouse reconcile deferred for ${orderId} after ${timeoutMs}ms`);
    return {
      action: 'warehouse_reconcile_deferred',
      reversed: 0,
      deducted: 0,
      skipped: 0,
      unmapped_products: [],
      error: `warehouse reconcile exceeded ${timeoutMs}ms`,
    };
  };

  let timeout: ReturnType<typeof setTimeout> | null = null;
  const reconcilePromise = reconcileScalevOrderWarehouse(
    orderId,
    scalevOrderDbId,
    workspaceId,
  )
    .catch(failedResult);

  try {
    return await Promise.race([
      reconcilePromise,
      new Promise<Awaited<typeof reconcilePromise>>((resolve) => {
        timeout = setTimeout(() => resolve(deferredResult()), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
