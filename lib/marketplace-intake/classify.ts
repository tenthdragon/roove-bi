import { LAZADA_REVIEW, needsLazadaReview } from '../marketplace-lazada-identity';
import { resolveMarketplaceIntakeShippingFinancials } from '../marketplace-intake-shipping';
import type { MarketplaceIntakeSourceConfig } from '../marketplace-intake-sources';
import {
  buildSkuNormalizationIssueCodes,
  buildMatchSignature,
  buildSuggestionCandidates,
  buildSuggestionCandidateFromBundle,
} from './sku';
import type {
  CanonicalLine,
  MarketplaceIntakeSuggestionCandidate,
  MarketplaceIntakePreviewLine,
  BundleIdentifierRow,
  CanonicalOrder,
  MarketplaceIntakePreviewOrder,
  PreviewStoreResolution,
  PreviewOrderStatus,
  BundleCatalogRow,
  ManualMemoryRow,
  BusinessRow,
} from './types';
import { cleanText, normalizeIdentifier } from './values';

export function buildLineFromBundleCandidate(
  line: CanonicalLine,
  lineIndex: number,
  candidate: MarketplaceIntakeSuggestionCandidate,
  source: 'direct' | 'remembered' | 'manual' | 'companion',
): MarketplaceIntakePreviewLine {
  const issueCodes = [
    ...buildSkuNormalizationIssueCodes(line),
    ...(source === 'remembered'
      ? ['remembered_manual_match']
      : source === 'manual'
        ? ['manual_match_confirmed']
        : []),
  ];

  return {
    lineIndex,
    lineStatus: 'identified',
    issueCodes,
    rawPlatformSkuId: line.rawPlatformSkuId || null,
    rawSellerSku: line.rawSellerSku || null,
    mpSku: line.sku,
    normalizedSku: line.normalizedSku || line.sku,
    skuNormalizationSource: line.skuNormalizationSource || null,
    skuNormalizationReason: line.skuNormalizationReason || null,
    mpProductName: line.productName,
    mpVariation: line.variation,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    lineSubtotal: line.lineSubtotal,
    lineDiscount: line.lineDiscount,
    detectedCustomId: candidate.customId,
    matchedEntityType: 'bundle',
    matchedEntityKey: candidate.entityKey,
    matchedEntityLabel: candidate.entityLabel,
    matchedEntitySource: source === 'direct'
      ? 'bundle.custom_id'
      : source === 'remembered'
        ? 'manual.memory'
        : source === 'manual'
          ? 'manual.selection'
          : 'order.companion_store',
    matchedScalevProductId: null,
    matchedScalevVariantId: null,
    matchedScalevBundleId: candidate.scalevBundleId,
    matchedRuleId: null,
    matchedRuleLabel: candidate.classifierLabel,
    mappedSourceStoreId: null,
    mappedStoreName: candidate.storeName,
    matchSignature: buildMatchSignature(line),
    suggestionCandidates: [candidate],
    selectedSuggestion: candidate,
    rawRow: line.rawRow,
  };
}

export function mapSuggestionSourceToLineSource(
  source: MarketplaceIntakeSuggestionCandidate['source'] | null | undefined,
): 'direct' | 'remembered' | 'manual' | 'companion' {
  if (source === 'remembered') return 'remembered';
  if (source === 'manual') return 'manual';
  if (source === 'companion') return 'companion';
  return 'direct';
}

export function buildCanonicalLineFromPreviewLine(line: MarketplaceIntakePreviewLine): CanonicalLine {
  return {
    rawPlatformSkuId: line.rawPlatformSkuId,
    rawSellerSku: line.rawSellerSku,
    sku: line.mpSku,
    normalizedSku: line.normalizedSku,
    skuNormalizationSource: line.skuNormalizationSource,
    skuNormalizationReason: line.skuNormalizationReason,
    productName: line.mpProductName,
    variation: line.mpVariation,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    lineSubtotal: line.lineSubtotal,
    lineDiscount: line.lineDiscount,
    rawRow: line.rawRow,
  };
}

function inheritCompanionStoreForOrder(
  lines: MarketplaceIntakePreviewLine[],
): MarketplaceIntakePreviewLine[] {
  return lines.map((line, index) => {
    if (line.lineStatus !== 'store_unmapped') return line;

    const candidate = line.selectedSuggestion;
    if (!candidate || candidate.storeName || candidate.storeCandidates.length === 0) {
      return line;
    }

    const companionStores = Array.from(new Set(
      lines
        .filter((otherLine, otherIndex) => otherIndex !== index && otherLine.lineStatus === 'identified' && otherLine.mappedStoreName)
        .map((otherLine) => String(otherLine.mappedStoreName || ''))
        .filter(Boolean),
    ));
    if (companionStores.length !== 1) return line;

    const companionStoreName = companionStores[0];
    if (!candidate.storeCandidates.includes(companionStoreName)) return line;

    return buildLineFromBundleCandidate({
      rawPlatformSkuId: line.rawPlatformSkuId,
      rawSellerSku: line.rawSellerSku,
      sku: line.mpSku,
      normalizedSku: line.normalizedSku,
      skuNormalizationSource: line.skuNormalizationSource,
      skuNormalizationReason: line.skuNormalizationReason,
      productName: line.mpProductName,
      variation: line.mpVariation,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      lineSubtotal: line.lineSubtotal,
      lineDiscount: line.lineDiscount,
      rawRow: line.rawRow,
    }, line.lineIndex, {
      ...candidate,
      storeName: companionStoreName,
      classifierLabel: 'Inherited from companion order line',
      source: 'companion',
    }, 'companion');
  });
}

function resolveBundleIdentifierForSku(
  sku: string | null,
  identifierLookup: Map<string, BundleIdentifierRow[]>,
): { status: 'matched'; row: BundleIdentifierRow } | { status: 'missing' } | { status: 'ambiguous'; rows: BundleIdentifierRow[] } {
  const normalized = normalizeIdentifier(sku);
  if (!normalized) return { status: 'missing' };

  const rows = (identifierLookup.get(normalized) || []).slice().sort((left, right) => {
    return String(left.entity_key || '').localeCompare(String(right.entity_key || ''));
  });
  if (rows.length === 0) return { status: 'missing' };

  const distinctEntityKeys = Array.from(new Set(rows.map((row) => row.entity_key)));
  if (distinctEntityKeys.length === 1) return { status: 'matched', row: rows[0] };
  return { status: 'ambiguous', rows };
}

function buildOrderCustomerLabel(order: CanonicalOrder): string | null {
  return order.customerName || order.customerUsername || null;
}

export function summarizeOrderFromLines(
  order: CanonicalOrder,
  lines: MarketplaceIntakePreviewLine[],
  extraIssueCodes: string[] = [],
): MarketplaceIntakePreviewOrder {
  const issueCodes = new Set<string>(extraIssueCodes);
  const shipping = resolveMarketplaceIntakeShippingFinancials({
    rawMeta: order.rawMeta || {},
    rawRows: order.lines.map((line) => line.rawRow || {}),
  });

  const identifiedLineCount = lines.filter((line) => line.lineStatus !== 'not_identified').length;
  const classifiedLineCount = lines.filter((line) => line.lineStatus === 'identified').length;
  const hasUnidentified = lines.some((line) => line.lineStatus === 'not_identified');

  const storeTotals = new Map<string, number>();
  for (const line of lines) {
    (line.issueCodes || []).forEach((code) => issueCodes.add(code));
    if (!line.mappedStoreName || line.lineStatus !== 'identified') continue;
    storeTotals.set(line.mappedStoreName, (storeTotals.get(line.mappedStoreName) || 0) + line.lineSubtotal);
  }

  let finalStoreName: string | null = null;
  let finalStoreResolution: PreviewStoreResolution = 'unclassified';
  let orderStatus: PreviewOrderStatus = 'needs_review';

  if (classifiedLineCount === lines.length && storeTotals.size === 1) {
    finalStoreName = Array.from(storeTotals.keys())[0];
    finalStoreResolution = 'single_store';
    orderStatus = 'ready';
  } else if (classifiedLineCount === lines.length && storeTotals.size > 1) {
    const ranked = Array.from(storeTotals.entries()).sort((left, right) => right[1] - left[1]);
    if (ranked[0] && ranked[1] && ranked[0][1] === ranked[1][1]) {
      issueCodes.add('store_amount_tie');
      finalStoreResolution = 'ambiguous';
    } else if (ranked[0]) {
      finalStoreName = ranked[0][0];
      finalStoreResolution = 'dominant_amount';
      orderStatus = 'ready';
    }
  }

  if (lines.some((line) => line.lineStatus === 'store_unmapped')) {
    issueCodes.add('store_classifier_missing');
  }

  if (order.platform === 'lazada' && needsLazadaReview(lines, order.rawMeta.orderItemIds)) {
    issueCodes.add(LAZADA_REVIEW);
    orderStatus = 'needs_review';
  }

  const firstRow = order.lines[0]?.rawRow;
  const explicitShopeePayment = firstRow?.['No. Pesanan'] &&
    (cleanText(firstRow['Total Pembayaran']) || cleanText(firstRow['Dibayar Pembeli']));
  const computedOrderAmount = order.orderAmount > 0 || explicitShopeePayment
    ? order.orderAmount
    : order.lines.reduce((sum, line) => sum + line.lineSubtotal, 0);

  return {
    externalOrderId: order.externalId,
    orderStatus,
    finalSourceStoreId: null,
    finalStoreName,
    finalStoreResolution,
    issueCodes: Array.from(issueCodes),
    lineCount: lines.length,
    identifiedLineCount,
    classifiedLineCount,
    issueCount: issueCodes.size,
    isMixedStore: storeTotals.size > 1,
    hasUnidentified,
    customerLabel: buildOrderCustomerLabel(order),
    recipientName: order.customerName,
    trackingNumber: order.trackingNumber,
    paymentMethodLabel: order.paymentMethodLabel,
    shippingProvider: order.shippingProvider,
    deliveryOption: order.deliveryOption,
    orderAmount: computedOrderAmount,
    rawMeta: {
      platform: order.platform,
      status: order.status,
      substatus: order.substatus,
      shipByDeadlineAt: order.shipByDeadlineAt,
      createdAt: order.createdAt,
      paidAt: order.paidAt,
      rtsAt: order.rtsAt,
      shippedAt: order.shippedAt,
      deliveredAt: order.deliveredAt,
      canceledAt: order.canceledAt,
      customerUsername: order.customerUsername,
      customerPhone: order.customerPhone,
      customerEmail: order.customerEmail,
      country: order.country,
      province: order.province,
      city: order.city,
      district: order.district,
      village: order.village,
      postalCode: order.postalCode,
      address: order.address,
      buyerNote: order.buyerNote,
      addressNotes: order.addressNotes,
      rawAddress: order.rawAddress,
      buyerPaidAmount: order.buyerPaidAmount,
      totalPaymentAmount: order.totalPaymentAmount,
      returnShippingCost: order.returnShippingCost,
      ...order.rawMeta,
      shippingCost: shipping.grossPresent ? shipping.grossAmount : order.shippingCost,
      shippingCostBuyer: shipping.buyerPresent ? shipping.buyerAmount : order.shippingCost,
      shippingCostGross: shipping.grossPresent ? shipping.grossAmount : order.shippingCost,
      shippingDiscountCompany: shipping.companyDiscountPresent ? shipping.companyDiscountAmount : 0,
      shippingDiscountPlatform: shipping.platformDiscountPresent ? shipping.platformDiscountAmount : 0,
      estimatedShippingCost: shipping.estimatedGrossPresent
        ? shipping.estimatedGrossAmount
        : Number(order.rawMeta?.estimatedShippingCost ?? order.estimatedShippingCost ?? 0) || 0,
      shippingFeeEstimatedDeduction: shipping.platform === 'shopee'
        ? (shipping.companyDiscountPresent ? shipping.companyDiscountAmount : 0)
        : Number(order.rawMeta?.shippingFeeEstimatedDeduction ?? order.shippingFeeEstimatedDeduction ?? 0) || 0,
    },
    lines,
  };
}

export async function classifyOrder(
  order: CanonicalOrder,
  identifierLookup: Map<string, BundleIdentifierRow[]>,
  bundleCatalog: BundleCatalogRow[],
  manualMemoryMap: Map<string, ManualMemoryRow>,
  business: BusinessRow,
  sourceConfig: MarketplaceIntakeSourceConfig,
): Promise<MarketplaceIntakePreviewOrder> {
  const issueCodes = new Set<string>();

  const lines: MarketplaceIntakePreviewLine[] = [];
  for (const [index, line] of order.lines.entries()) {
    const matchSignature = buildMatchSignature(line);
    const normalizedSku = line.normalizedSku || line.sku;
    const baseIssueCodes = buildSkuNormalizationIssueCodes(line);
    const identifier = resolveBundleIdentifierForSku(normalizedSku, identifierLookup);
    if (identifier.status === 'missing') {
      const { suggestions, selected } = await buildSuggestionCandidates(
        line,
        bundleCatalog,
        manualMemoryMap.get(matchSignature) || null,
        sourceConfig,
      );
      if (selected && selected.storeName) {
        lines.push(buildLineFromBundleCandidate(line, index, selected, 'remembered'));
        continue;
      }
      issueCodes.add('custom_id_not_found');
      lines.push({
        lineIndex: index,
        lineStatus: 'not_identified',
        issueCodes: [...baseIssueCodes, 'custom_id_not_found'],
        rawPlatformSkuId: line.rawPlatformSkuId || null,
        rawSellerSku: line.rawSellerSku || null,
        mpSku: line.sku,
        normalizedSku,
        skuNormalizationSource: line.skuNormalizationSource || null,
        skuNormalizationReason: line.skuNormalizationReason || null,
        mpProductName: line.productName,
        mpVariation: line.variation,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        lineSubtotal: line.lineSubtotal,
        lineDiscount: line.lineDiscount,
        detectedCustomId: normalizedSku,
        matchedEntityType: null,
        matchedEntityKey: null,
        matchedEntityLabel: null,
        matchedEntitySource: null,
        matchedScalevProductId: null,
        matchedScalevVariantId: null,
        matchedScalevBundleId: null,
        matchedRuleId: null,
        matchedRuleLabel: null,
        mappedSourceStoreId: null,
        mappedStoreName: null,
        matchSignature,
        suggestionCandidates: suggestions,
        selectedSuggestion: selected,
        rawRow: line.rawRow,
      });
      continue;
    }

    if (identifier.status === 'ambiguous') {
      const { suggestions, selected } = await buildSuggestionCandidates(
        line,
        bundleCatalog,
        manualMemoryMap.get(matchSignature) || null,
        sourceConfig,
      );
      if (selected && selected.storeName) {
        lines.push(buildLineFromBundleCandidate(line, index, selected, 'remembered'));
        continue;
      }
      issueCodes.add('custom_id_ambiguous');
      lines.push({
        lineIndex: index,
        lineStatus: 'not_identified',
        issueCodes: [...baseIssueCodes, 'custom_id_ambiguous'],
        rawPlatformSkuId: line.rawPlatformSkuId || null,
        rawSellerSku: line.rawSellerSku || null,
        mpSku: line.sku,
        normalizedSku,
        skuNormalizationSource: line.skuNormalizationSource || null,
        skuNormalizationReason: line.skuNormalizationReason || null,
        mpProductName: line.productName,
        mpVariation: line.variation,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        lineSubtotal: line.lineSubtotal,
        lineDiscount: line.lineDiscount,
        detectedCustomId: normalizedSku,
        matchedEntityType: null,
        matchedEntityKey: null,
        matchedEntityLabel: null,
        matchedEntitySource: null,
        matchedScalevProductId: null,
        matchedScalevVariantId: null,
        matchedScalevBundleId: null,
        matchedRuleId: null,
        matchedRuleLabel: null,
        mappedSourceStoreId: null,
        mappedStoreName: null,
        matchSignature,
        suggestionCandidates: suggestions,
        selectedSuggestion: selected,
        rawRow: line.rawRow,
      });
      continue;
    }

    const match = identifier.row;
    const matchedBundle = bundleCatalog.find((bundle) => bundle.scalev_bundle_id === Number(match.scalev_bundle_id || 0)) || {
      business_id: business.id,
      scalev_bundle_id: Number(match.scalev_bundle_id || String(match.entity_key).split(':')[1] || 0),
      name: match.entity_label,
      public_name: match.entity_label,
      display: match.entity_label,
      custom_id: match.identifier,
    };
    const directCandidate = await buildSuggestionCandidateFromBundle(
      matchedBundle,
      sourceConfig,
      'catalog',
      9999,
      {
        textHints: [line.productName, line.variation],
        fallbackStoreCandidates: sourceConfig.allowedStores,
      },
    );

    if (!directCandidate.storeName || !sourceConfig.allowedStores.includes(directCandidate.storeName)) {
      issueCodes.add('store_classifier_missing');
      lines.push({
        lineIndex: index,
        lineStatus: 'store_unmapped',
        issueCodes: [...baseIssueCodes, 'store_classifier_missing'],
        rawPlatformSkuId: line.rawPlatformSkuId || null,
        rawSellerSku: line.rawSellerSku || null,
        mpSku: line.sku,
        normalizedSku,
        skuNormalizationSource: line.skuNormalizationSource || null,
        skuNormalizationReason: line.skuNormalizationReason || null,
        mpProductName: line.productName,
        mpVariation: line.variation,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        lineSubtotal: line.lineSubtotal,
        lineDiscount: line.lineDiscount,
        detectedCustomId: match.identifier,
        matchedEntityType: 'bundle',
        matchedEntityKey: match.entity_key,
        matchedEntityLabel: match.entity_label,
        matchedEntitySource: match.source,
        matchedScalevProductId: null,
        matchedScalevVariantId: null,
        matchedScalevBundleId: match.scalev_bundle_id,
        matchedRuleId: null,
        matchedRuleLabel: null,
        mappedSourceStoreId: null,
        mappedStoreName: null,
        matchSignature,
        suggestionCandidates: [directCandidate],
        selectedSuggestion: directCandidate,
        rawRow: line.rawRow,
      });
      continue;
    }

    lines.push(buildLineFromBundleCandidate(line, index, directCandidate, 'direct'));
  }

  const normalizedLines = inheritCompanionStoreForOrder(lines);
  return summarizeOrderFromLines(order, normalizedLines, Array.from(issueCodes));
}
