import { aggregateCanonicalLines } from './lines';
import type { CanonicalOrder, CanonicalLine } from './types';
import { cleanText, parseNumber, parseDateTime, normalizePhone } from './values';

export function parseLazadaOrders(rows: Record<string, string>[]): CanonicalOrder[] {
  const orders = new Map<string, CanonicalOrder>();
  const orderKeyToExternalIdCandidates = new Map<string, string[]>();

  for (const row of rows) {
    const orderNumber = cleanText(row.orderNumber);
    if (!orderNumber) continue;

    const orderKey = orderNumber;
    const externalIdCandidates = [
      cleanText(row.orderItemId),
      cleanText(row.lazadaId),
      orderNumber,
    ].filter((value): value is string => Boolean(value));
    const knownCandidates = orderKeyToExternalIdCandidates.get(orderKey) || [];
    for (const candidate of externalIdCandidates) {
      if (!knownCandidates.includes(candidate)) knownCandidates.push(candidate);
    }
    knownCandidates.sort((left, right) => left.localeCompare(right, 'en', { numeric: true }));
    orderKeyToExternalIdCandidates.set(orderKey, knownCandidates);
    const externalId = knownCandidates[0] || orderNumber;

    const existing = orders.get(orderKey);
    const quantity = 1;
    const unitPrice = parseNumber(row.unitPrice);
    const paidPrice = parseNumber(row.paidPrice) || unitPrice;
    const sellerDiscount = parseNumber(row.sellerDiscountTotal);
    const bundleDiscount = parseNumber(row.bundleDiscount);
    const platformDiscount = Math.abs(parseNumber(row.platformDiscountTotal));
    const rawSellerSku = cleanText(row.sellerSku) || cleanText(row.lazadaSku);
    const line: CanonicalLine = {
      rawPlatformSkuId: cleanText(row.orderItemId) || cleanText(row.lazadaId),
      rawSellerSku,
      sku: rawSellerSku,
      normalizedSku: rawSellerSku,
      skuNormalizationSource: rawSellerSku ? 'marketplace_seller_sku' : null,
      skuNormalizationReason: null,
      productName: cleanText(row.itemName) || 'Produk Marketplace',
      variation: cleanText(row.variation),
      quantity,
      unitPrice,
      lineSubtotal: unitPrice * quantity,
      lineDiscount: sellerDiscount + bundleDiscount + platformDiscount,
      priceInitial: unitPrice,
      priceAfterDiscount: paidPrice,
      totalDiscount: sellerDiscount + bundleDiscount + platformDiscount,
      rawRow: row,
    };

    if (existing) {
      existing.lines.push(line);
      existing.orderAmount += paidPrice;
      existing.buyerPaidAmount = (existing.buyerPaidAmount || 0) + paidPrice;
      existing.rawMeta = {
        ...existing.rawMeta,
        orderItemIds: Array.from(new Set([
          ...((Array.isArray(existing.rawMeta?.orderItemIds) ? existing.rawMeta.orderItemIds : []) as unknown[]),
          cleanText(row.orderItemId) || cleanText(row.lazadaId),
        ].filter(Boolean))),
        unitPriceTotal: Number(existing.rawMeta?.unitPriceTotal || 0) + unitPrice,
        paidPriceTotal: Number(existing.rawMeta?.paidPriceTotal || 0) + paidPrice,
        platformDiscountTotal: Number(existing.rawMeta?.platformDiscountTotal || 0) + platformDiscount,
        sellerDiscountTotal: Number(existing.rawMeta?.sellerDiscountTotal || 0) + sellerDiscount,
        bundleDiscountTotal: Number(existing.rawMeta?.bundleDiscountTotal || 0) + bundleDiscount,
      };
      continue;
    }

    const addressParts = [
      cleanText(row.shippingAddress),
      cleanText(row.shippingAddress2),
      cleanText(row.shippingAddress3),
      cleanText(row.shippingAddress4),
      cleanText(row.shippingAddress5),
    ].filter((part): part is string => Boolean(part));

    orders.set(orderKey, {
      platform: 'lazada',
      externalId,
      status: cleanText(row.status),
      substatus: cleanText(row.buyerFailedDeliveryReason),
      paymentMethodLabel: cleanText(row.payMethod),
      createdAt: parseDateTime(row.createTime),
      paidAt: parseDateTime(row.createTime),
      rtsAt: parseDateTime(row.updateTime),
      deliveredAt: parseDateTime(row.deliveredDate),
      trackingNumber: cleanText(row.trackingCode) || cleanText(row.cdTrackingCode),
      shippingProvider: cleanText(row.shippingProvider) || cleanText(row.shippingProviderFM),
      deliveryOption: cleanText(row.shipmentTypeName) || cleanText(row.deliveryType),
      customerUsername: cleanText(row.customerName),
      customerName: cleanText(row.shippingName) || cleanText(row.customerName),
      customerPhone: normalizePhone(cleanText(row.shippingPhone) || cleanText(row.shippingPhone2)),
      customerEmail: cleanText(row.customerEmail),
      country: cleanText(row.shippingCountry) || 'Indonesia',
      province: cleanText(row.shippingRegion) || cleanText(row.shippingAddress5),
      city: cleanText(row.shippingCity),
      district: cleanText(row.shippingAddress4),
      village: cleanText(row.shippingAddress3),
      postalCode: cleanText(row.shippingPostCode),
      address: cleanText(row.shippingAddress),
      addressNotes: cleanText(row.sellerNote),
      rawAddress: addressParts.join(', ') || null,
      shippingCost: 0,
      orderAmount: paidPrice,
      buyerPaidAmount: paidPrice,
      totalPaymentAmount: undefined,
      lines: [line],
      rawMeta: {
        marketplaceOrderNumber: orderNumber,
        orderItemIds: [cleanText(row.orderItemId) || cleanText(row.lazadaId)].filter(Boolean),
        lazadaSku: cleanText(row.lazadaSku),
        shippingFeeRaw: parseNumber(row.shippingFee),
        unitPriceTotal: unitPrice,
        paidPriceTotal: paidPrice,
        platformDiscountTotal: platformDiscount,
        sellerDiscountTotal: sellerDiscount,
        bundleDiscountTotal: bundleDiscount,
        walletCredit: parseNumber(row.walletCredit),
      },
    });
  }

  return Array.from(orders.values()).map((order) => ({
    ...order,
    lines: aggregateCanonicalLines(order.lines),
  }));
}
