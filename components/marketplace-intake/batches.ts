import type { MarketplaceIntakeWorkspaceOrderRow as Order } from '@/lib/marketplace-intake';

function firstBatchOrder(order: Order) {
  return {
    batchId: order.batchId,
    batchFilename: order.batchFilename,
    uploadedAt: order.uploadedAt,
    uploadedByEmail: order.uploadedByEmail,
    appLastPromoteStatus: order.batchAppLastPromoteStatus || null,
    appLastPromoteAt: order.batchAppLastPromoteAt || null,
    appLastPromoteOrderCount: Number(order.batchAppLastPromoteOrderCount || 0),
    appLastPromoteInsertedCount: Number(order.batchAppLastPromoteInsertedCount || 0),
    appLastPromoteUpdatedCount: Number(order.batchAppLastPromoteUpdatedCount || 0),
    appLastPromoteUpdatedWebhookCount: Number(order.batchAppLastPromoteUpdatedWebhookCount || 0),
    appLastPromoteUpdatedAuthoritativeCount: Number(order.batchAppLastPromoteUpdatedAuthoritativeCount || 0),
    appLastPromoteMatchedExternalIdCount: Number(order.batchAppLastPromoteMatchedExternalIdCount || 0),
    appLastPromoteMatchedTrackingCount: Number(order.batchAppLastPromoteMatchedTrackingCount || 0),
    appLastPromoteSkippedCount: Number(order.batchAppLastPromoteSkippedCount || 0),
    appLastPromoteError: order.batchAppLastPromoteError || null,
    scalevLastSendStatus: order.batchScalevLastSendStatus || null,
    scalevLastSendAt: order.batchScalevLastSendAt || null,
    scalevLastSendRowCount: Number(order.batchScalevLastSendRowCount || 0),
    scalevLastSendError: order.batchScalevLastSendError || null,
    scalevLastReconcileStatus: order.batchScalevLastReconcileStatus || null,
    scalevLastReconcileAt: order.batchScalevLastReconcileAt || null,
    scalevLastReconcileTargetCount: Number(order.batchScalevLastReconcileTargetCount || 0),
    scalevLastReconcileMatchedCount: Number(order.batchScalevLastReconcileMatchedCount || 0),
    scalevLastReconcileUpdatedCount: Number(order.batchScalevLastReconcileUpdatedCount || 0),
    scalevLastReconcileAlreadyLinkedCount: Number(order.batchScalevLastReconcileAlreadyLinkedCount || 0),
    scalevLastReconcileUnmatchedCount: Number(order.batchScalevLastReconcileUnmatchedCount || 0),
    scalevLastReconcileConflictCount: Number(order.batchScalevLastReconcileConflictCount || 0),
    scalevLastReconcileErrorCount: Number(order.batchScalevLastReconcileErrorCount || 0),
    scalevLastReconcileError: order.batchScalevLastReconcileError || null,
    orders: [order],
    orderIds: [order.id],
    totalOrders: 1,
    totalLines: Number(order.lineCount || 0),
    totalAmount: Number(order.orderAmount || 0),
    statusCounts: {
      staged: order.warehouseStatus === 'staged' ? 1 : 0,
      scheduled: order.warehouseStatus === 'scheduled' ? 1 : 0,
      hold: order.warehouseStatus === 'hold' ? 1 : 0,
      canceled: order.warehouseStatus === 'canceled' ? 1 : 0,
    },
  };
}

export function groupOrdersByBatch(orders: Order[]) {
  const grouped = new Map<string, ReturnType<typeof firstBatchOrder>>();

  for (const order of orders || []) {
    const key = String(order.batchId || '');
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, firstBatchOrder(order));
      continue;
    }

    existing.orders.push(order);
    existing.orderIds.push(order.id);
    existing.totalOrders += 1;
    existing.totalLines += Number(order.lineCount || 0);
    existing.totalAmount += Number(order.orderAmount || 0);
    existing.statusCounts[order.warehouseStatus] = (existing.statusCounts[order.warehouseStatus] || 0) + 1;
  }

  return Array.from(grouped.values()).sort((left, right) => {
    const leftTime = new Date(left.uploadedAt || 0).getTime();
    const rightTime = new Date(right.uploadedAt || 0).getTime();
    if (rightTime !== leftTime) return rightTime - leftTime;
    return Number(right.batchId || 0) - Number(left.batchId || 0);
  });
}
