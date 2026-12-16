import type { MarketplaceIntakePreviewOrder, MarketplaceIntakePreviewSummary } from './types';

export function buildPreviewSummary(orders: MarketplaceIntakePreviewOrder[]): MarketplaceIntakePreviewSummary {
  const totalLines = orders.reduce((sum, order) => sum + order.lineCount, 0);
  const identifiedLines = orders.reduce((sum, order) => sum + order.identifiedLineCount, 0);
  const classifiedLines = orders.reduce((sum, order) => sum + order.classifiedLineCount, 0);
  const unidentifiedLines = orders.reduce(
    (sum, order) => sum + order.lines.filter((line) => line.lineStatus === 'not_identified').length,
    0,
  );
  const unresolvedStoreLines = orders.reduce(
    (sum, order) => sum + order.lines.filter((line) => line.lineStatus === 'store_unmapped' || line.lineStatus === 'entity_mismatch').length,
    0,
  );

  return {
    totalOrders: orders.length,
    totalLines,
    readyOrders: orders.filter((order) => order.orderStatus === 'ready').length,
    needsReviewOrders: orders.filter((order) => order.orderStatus === 'needs_review').length,
    mixedStoreOrders: orders.filter((order) => order.isMixedStore).length,
    identifiedLines,
    classifiedLines,
    unidentifiedLines,
    unresolvedStoreLines,
  };
}
