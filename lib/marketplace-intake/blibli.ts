import { aggregateCanonicalLines } from './lines';
import type { CanonicalOrder, CanonicalLine } from './types';
import { cleanText, parseInteger, parseNumber, parseDateTime } from './values';

export function parseBlibliOrders(rows: Record<string, string>[]): CanonicalOrder[] {
  const orders = new Map<string, CanonicalOrder>();

  for (const row of rows) {
    const externalId = cleanText(row['No. Order']);
    if (!externalId) continue;

    const existing = orders.get(externalId);
    const quantity = Math.max(parseInteger(row['Total Barang']) || 1, 1);
    const unitPrice = parseNumber(row['Harga Produk']);
    const rawSellerSku = cleanText(row['Merchant Sku']) || cleanText(row['Blibli SKU']);
    const line: CanonicalLine = {
      rawPlatformSkuId: cleanText(row['Blibli SKU']),
      rawSellerSku,
      sku: rawSellerSku,
      normalizedSku: rawSellerSku,
      skuNormalizationSource: rawSellerSku ? 'marketplace_seller_sku' : null,
      skuNormalizationReason: null,
      productName: cleanText(row['Nama Produk']) || 'Produk Marketplace',
      variation: null,
      quantity,
      unitPrice,
      lineSubtotal: unitPrice * quantity,
      lineDiscount: 0,
      priceInitial: unitPrice,
      priceAfterDiscount: unitPrice,
      rawRow: row,
    };

    if (existing) {
      existing.lines.push(line);
      existing.orderAmount += line.lineSubtotal;
      existing.buyerPaidAmount = (existing.buyerPaidAmount || 0) + line.lineSubtotal;
      existing.rawMeta = {
        ...existing.rawMeta,
        orderItemIds: Array.from(new Set([
          ...((Array.isArray(existing.rawMeta?.orderItemIds) ? existing.rawMeta.orderItemIds : []) as unknown[]),
          cleanText(row['No. Order Item']),
        ].filter(Boolean))),
      };
      continue;
    }

    orders.set(externalId, {
      platform: 'blibli',
      externalId,
      status: cleanText(row['Order Status']),
      substatus: null,
      paymentMethodLabel: 'marketplace',
      createdAt: parseDateTime(row['Tanggal Order']),
      paidAt: parseDateTime(row['Tanggal Order']),
      rtsAt: null,
      deliveredAt: null,
      trackingNumber: cleanText(row['No. Awb']),
      shippingProvider: cleanText(row['Merchant Delivery Type']),
      deliveryOption: cleanText(row['Merchant Delivery Type']),
      customerUsername: cleanText(row['Nama Pemesan']),
      customerName: cleanText(row['Nama Pemesan']),
      customerPhone: null,
      customerEmail: null,
      country: 'Indonesia',
      province: null,
      city: null,
      district: null,
      village: null,
      postalCode: null,
      address: null,
      addressNotes: null,
      rawAddress: null,
      shippingCost: 0,
      orderAmount: line.lineSubtotal,
      buyerPaidAmount: line.lineSubtotal,
      totalPaymentAmount: undefined,
      lines: [line],
      rawMeta: {
        orderItemIds: [cleanText(row['No. Order Item'])].filter(Boolean),
        marketplaceOrderNumber: externalId,
        packageNumber: cleanText(row['No. Paket']),
        deliveryType: cleanText(row['Merchant Delivery Type']),
        pickupPointCode: cleanText(row['Pickup Point Code']),
        blibliSku: cleanText(row['Blibli SKU']),
      },
    });
  }

  return Array.from(orders.values()).map((order) => ({
    ...order,
    lines: aggregateCanonicalLines(order.lines),
  }));
}
