import { isActionablePreviewIssueCode } from './preview';
import { cleanText, type ResolvedLine, type ResolvedOrder } from './sku-matching';

type IssueGroup = {
  key: string;
  issueKind: 'entity_missing' | 'store_attribution';
  matcherKind: 'platform_sku_id' | 'seller_sku' | 'marketplace_sku' | 'product_name';
  matcherValue: string;
  issueCodes: Set<string>;
  members: { orderId: string; order: ResolvedOrder; line: ResolvedLine }[];
  orderIds: Set<string>;
  productNames: Set<string>;
  sellerSkus: Set<string>;
  mpSkus: Set<string>;
  platformSkuIds: Set<string>;
  variations: Set<string>;
  currentEntities: Set<string>;
  currentStores: Set<string>;
  amount: number;
  representativeOrder: ResolvedOrder;
  representativeLine: ResolvedLine;
};

export type IssueCluster = ReturnType<typeof groupPreviewIssues>[number];

export function groupPreviewIssues(effectivePreviewOrders: ResolvedOrder[]) {
  const clusters = new Map<string, IssueGroup>();

  for (const order of effectivePreviewOrders) {
    for (const line of order.lines || []) {
      const meaningfulIssueCodes = (line.effectiveIssueCodes || []).filter((code) => isActionablePreviewIssueCode(code));
      const needsReview = line.effectiveStatus !== 'identified' || meaningfulIssueCodes.length > 0;
      if (!needsReview) continue;

      const issueKind = line.effectiveStatus === 'not_identified'
        ? 'entity_missing'
        : 'store_attribution';

      const matcherKind = cleanText(line.rawPlatformSkuId)
        ? 'platform_sku_id'
        : cleanText(line.rawSellerSku)
          ? 'seller_sku'
          : cleanText(line.mpSku)
            ? 'marketplace_sku'
            : 'product_name';

      const matcherValue = cleanText(line.rawPlatformSkuId)
        || cleanText(line.rawSellerSku)
        || cleanText(line.mpSku)
        || cleanText(line.mpProductName)
        || 'unknown';

      const issueKey = issueKind === 'entity_missing'
        ? [
          issueKind,
          matcherKind,
          cleanText(matcherValue).toLowerCase(),
          cleanText(line.mpProductName).toLowerCase(),
          cleanText(line.mpVariation).toLowerCase(),
        ].join('::')
        : [
          issueKind,
          cleanText(line.effectiveEntityLabel || line.matchedEntityLabel || line.effectiveCustomId || line.detectedCustomId || line.mpProductName).toLowerCase(),
          cleanText(line.mpVariation).toLowerCase(),
        ].join('::');

      const existing: IssueGroup = clusters.get(issueKey) || {
        key: issueKey,
        issueKind,
        matcherKind,
        matcherValue,
        issueCodes: new Set(),
        members: [],
        orderIds: new Set(),
        productNames: new Set(),
        sellerSkus: new Set(),
        mpSkus: new Set(),
        platformSkuIds: new Set(),
        variations: new Set(),
        currentEntities: new Set(),
        currentStores: new Set(),
        amount: 0,
        representativeOrder: order,
        representativeLine: line,
      };

      existing.members.push({
        orderId: order.externalOrderId,
        order,
        line,
      });
      existing.orderIds.add(order.externalOrderId);
      if (cleanText(line.mpProductName)) existing.productNames.add(cleanText(line.mpProductName));
      if (cleanText(line.rawSellerSku)) existing.sellerSkus.add(cleanText(line.rawSellerSku));
      if (cleanText(line.mpSku)) existing.mpSkus.add(cleanText(line.mpSku));
      if (cleanText(line.rawPlatformSkuId)) existing.platformSkuIds.add(cleanText(line.rawPlatformSkuId));
      if (cleanText(line.mpVariation)) existing.variations.add(cleanText(line.mpVariation));
      if (cleanText(line.effectiveEntityLabel || line.matchedEntityLabel)) existing.currentEntities.add(cleanText(line.effectiveEntityLabel || line.matchedEntityLabel));
      if (cleanText(line.effectiveStoreName || line.mappedStoreName)) existing.currentStores.add(cleanText(line.effectiveStoreName || line.mappedStoreName));
      existing.amount += Number(line.lineSubtotal || 0);
      meaningfulIssueCodes.forEach((code) => existing.issueCodes.add(code));
      clusters.set(issueKey, existing);
    }
  }

  return Array.from(clusters.values())
    .map((cluster) => {
      const line = cluster.representativeLine;
      let title = '';
      let description = '';

      if (cluster.issueKind === 'entity_missing') {
        if (!cleanText(line.rawSellerSku) && !cleanText(line.rawPlatformSkuId)) {
          title = 'Nama produk belum punya matcher SKU yang jelas';
          description = `Saya hanya punya nama produk "${line.mpProductName}"${cleanText(line.mpVariation) ? ` dengan variation "${line.mpVariation}"` : ''}. Mau dipasangkan ke bundle apa ini?`;
        } else if (!cleanText(line.rawSellerSku) && cleanText(line.rawPlatformSkuId)) {
          title = 'Seller SKU kosong, tinggal Platform SKU ID';
          description = `Saya hanya menemukan Platform SKU ID "${line.rawPlatformSkuId}" untuk "${line.mpProductName}". Mau dinormalisasi ke SKU internal apa dan dipasangkan ke bundle apa?`;
        } else {
          title = 'Matcher intake belum terhubung ke bundle';
          description = `Matcher "${cluster.matcherValue}" untuk "${line.mpProductName}" belum bisa saya sambungkan ke bundle internal. Mau dipasangkan ke bundle apa?`;
        }
      } else {
        title = 'Bundle sudah ketemu, store sales belum jelas';
        description = `Saya sudah ketemu bundle "${line.effectiveEntityLabel || line.matchedEntityLabel || line.mpProductName}", tapi sales order-nya belum tahu harus diatribusikan ke store mana. Mau masuk ke store apa?`;
      }

      return {
        ...cluster,
        issueCodes: Array.from(cluster.issueCodes),
        productNames: Array.from(cluster.productNames),
        sellerSkus: Array.from(cluster.sellerSkus),
        mpSkus: Array.from(cluster.mpSkus),
        platformSkuIds: Array.from(cluster.platformSkuIds),
        variations: Array.from(cluster.variations),
        currentEntities: Array.from(cluster.currentEntities),
        currentStores: Array.from(cluster.currentStores),
        lineCount: cluster.members.length,
        orderCount: cluster.orderIds.size,
        title,
        description,
      };
    })
    .sort((left, right) => {
      if (right.lineCount !== left.lineCount) return right.lineCount - left.lineCount;
      return right.amount - left.amount;
    });
}

export function filterPreviewIssues(issueClusters: IssueCluster[], search: string) {
  const query = cleanText(search).toLowerCase();
  return issueClusters.filter((cluster) => {
    if (!query) return true;
    const haystack = [
      cluster.matcherValue,
      cluster.representativeLine?.mpProductName,
      cluster.representativeLine?.mpVariation,
      cluster.representativeLine?.effectiveEntityLabel,
      ...(cluster.issueCodes || []),
      ...(cluster.productNames || []),
      ...(cluster.sellerSkus || []),
      ...(cluster.mpSkus || []),
      ...(cluster.platformSkuIds || []),
      ...(cluster.currentEntities || []),
      ...(cluster.currentStores || []),
      ...cluster.members.map((member) => member.orderId),
    ].join(' ').toLowerCase();
    return haystack.includes(query);
  });
}

export function filterPreviewOrders(effectivePreviewOrders: ResolvedOrder[], issuesOnly: boolean, search: string) {
  if (!effectivePreviewOrders.length) return [];
  const query = String(search || '').trim().toLowerCase();
  return effectivePreviewOrders.filter((order) => {
    if (issuesOnly && order.orderStatus === 'ready') return false;
    if (!query) return true;
    const haystack = [
      order.externalOrderId,
      order.customerLabel,
      order.finalStoreName,
      ...(order.issueCodes || []),
      ...(order.lines || []).flatMap((line) => [
        line.mpSku,
        line.mpProductName,
        line.effectiveEntityLabel,
        line.effectiveStoreName,
      ]),
    ].join(' ').toLowerCase();
    return haystack.includes(query);
  });
}
