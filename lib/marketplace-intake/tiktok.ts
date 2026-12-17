import { aggregateCanonicalLines } from './lines';
import type { CanonicalOrder, CanonicalLine } from './types';
import {
  cleanText,
  normalizeIdentifier,
  parseInteger,
  parseNumber,
  parseWeightGrams,
  parseDateTime,
  normalizePhone,
} from './values';

function inferTikTokSku(row: Record<string, string>): string | null {
  const sellerSku = cleanText(row['Seller SKU']);
  if (sellerSku) return sellerSku;

  const productName = normalizeIdentifier(row['Product Name']);
  const variation = normalizeIdentifier(row.Variation);

  if (productName.includes('shaker mini roove collagen')) {
    return 'SMini-0';
  }

  if (productName.includes('roove collagen drink kemasan 20 sachet') || productName.includes('roove collagen drink 20 sachet')) {
    if (variation.includes('strawberry')) return 'ROVSTR20-295';
    if (variation.includes('kurma')) return 'ROVKRM20-295';
    if (variation.includes('cafe')) return 'ROVCF20-295';
    if (variation.includes('blueberry')) return 'ROV20-295';
  }

  if (productName.includes('roove collagen drink 10 sachet')) {
    return 'ROV10-155';
  }

  return cleanText(row['SKU ID']);
}

export function parseTikTokOrders(rows: Record<string, string>[]): CanonicalOrder[] {
  const orders = new Map<string, CanonicalOrder>();

  for (const row of rows) {
    const externalId = cleanText(row['Order ID']);
    if (!externalId || externalId.toLowerCase().includes('platform unique')) continue;

    const existing = orders.get(externalId);
    const rawPlatformSkuId = cleanText(row['SKU ID']);
    const rawSellerSku = cleanText(row['Seller SKU']);
    const effectiveSku = inferTikTokSku(row);
    const quantity = Math.max(parseInteger(row.Quantity) || 1, 1);
    const sellerDiscount = parseNumber(row['SKU Seller Discount']);
    const platformDiscount = parseNumber(row['SKU Platform Discount']);
    const afterDiscountSubtotal = parseNumber(row['SKU Subtotal After Discount']) || parseNumber(row['SKU Subtotal Before Discount']);
    const unitAfterDiscount = afterDiscountSubtotal > 0
      ? afterDiscountSubtotal / Math.max(quantity, 1)
      : parseNumber(row['SKU Unit Original Price']);

    const line: CanonicalLine = {
      rawPlatformSkuId,
      rawSellerSku,
      sku: rawSellerSku || effectiveSku,
      normalizedSku: effectiveSku,
      skuNormalizationSource: rawSellerSku ? 'marketplace_seller_sku' : 'tiktok_fallback_inference',
      skuNormalizationReason: rawSellerSku ? null : 'Seller SKU kosong; intake memakai fallback inference untuk melanjutkan klasifikasi.',
      productName: cleanText(row['Product Name']) || cleanText(row.Variation) || 'Produk Marketplace',
      variation: cleanText(row.Variation),
      quantity,
      unitPrice: unitAfterDiscount,
      lineSubtotal: afterDiscountSubtotal,
      lineDiscount: sellerDiscount + platformDiscount,
      priceInitial: parseNumber(row['SKU Unit Original Price']),
      priceAfterDiscount: unitAfterDiscount,
      totalDiscount: sellerDiscount + platformDiscount,
      discountSeller: sellerDiscount,
      discountShopee: platformDiscount,
      productWeightGrams: parseWeightGrams(row['Weight(kg)']) || undefined,
      totalWeightGrams: parseWeightGrams(row['Weight(kg)']) || undefined,
      rawRow: row,
    };

    if (existing) {
      existing.lines.push(line);
      if (!existing.totalWeightGrams && line.totalWeightGrams) {
        existing.totalWeightGrams = line.totalWeightGrams;
      }
      continue;
    }

    orders.set(externalId, {
      platform: 'tiktok',
      externalId,
      status: cleanText(row['Order Status']),
      substatus: cleanText(row['Order Substatus']),
      paymentMethodLabel: cleanText(row['Payment Method']),
      createdAt: parseDateTime(row['Created Time']),
      paidAt: parseDateTime(row['Paid Time']),
      rtsAt: parseDateTime(row['RTS Time']),
      shippedAt: parseDateTime(row['Shipped Time']),
      deliveredAt: parseDateTime(row['Delivered Time']),
      canceledAt: parseDateTime(row['Cancelled Time']),
      trackingNumber: cleanText(row['Tracking ID']),
      shippingProvider: cleanText(row['Shipping Provider Name']),
      deliveryOption: cleanText(row['Delivery Option']),
      customerUsername: cleanText(row['Buyer Username']),
      customerName: cleanText(row.Recipient) || cleanText(row['Buyer Username']),
      customerPhone: normalizePhone(cleanText(row['Phone #'])),
      customerEmail: null,
      country: cleanText(row.Country),
      province: cleanText(row.Province),
      city: cleanText(row['Regency and City']),
      district: cleanText(row.Districts),
      village: cleanText(row.Villages),
      postalCode: cleanText(row.Zipcode),
      address: cleanText(row['Detail Address']),
      addressNotes: cleanText(row['Additional address information']),
      rawAddress: [row['Detail Address'], row['Additional address information']]
        .map((value) => cleanText(value))
        .filter((value): value is string => Boolean(value))
        .join(', ') || null,
      shippingCost: parseNumber(row['Shipping Fee After Discount']),
      orderAmount: parseNumber(row['Order Amount']),
      totalWeightGrams: parseWeightGrams(row['Weight(kg)']),
      lines: [line],
      rawMeta: {
        warehouseName: cleanText(row['Warehouse Name']) || '',
        packageId: cleanText(row['Package ID']) || '',
        purchaseChannel: cleanText(row['Purchase Channel']) || '',
        shippingProviderName: cleanText(row['Shipping Provider Name']) || '',
        buyerServiceFee: parseNumber(row['Buyer Service Fee']),
        handlingFee: parseNumber(row['Handling Fee']),
        shippingInsurance: parseNumber(row['Shipping Insurance']),
        itemInsurance: parseNumber(row['Item Insurance']),
        originalShippingFee: parseNumber(row['Original Shipping Fee']),
        shippingFeeAfterDiscount: parseNumber(row['Shipping Fee After Discount']),
        shippingFeeSellerDiscount: parseNumber(row['Shipping Fee Seller Discount']),
        shippingFeePlatformDiscount: parseNumber(row['Shipping Fee Platform Discount']),
      },
    });
  }

  return Array.from(orders.values()).map((order) => ({
    ...order,
    lines: aggregateCanonicalLines(order.lines),
  }));
}
