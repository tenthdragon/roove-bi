import { aggregateCanonicalLines } from './lines';
import type { CanonicalOrder, CanonicalLine } from './types';
import { cleanText, parseNumber, parseDateTime, normalizePhone } from './values';

export function parseLazadaOrders(rows: Record<string, string>[]): CanonicalOrder[] {
  const orders = new Map<string, CanonicalOrder>();

  for (const row of rows) {
    const externalId = cleanText(row.orderNumber);
    if (!externalId) throw new Error('Nomor pesanan Lazada kosong. Periksa file sebelum memproses.');
    const existing = orders.get(externalId);
    const line: CanonicalLine = {
      sku: cleanText(row.sellerSku) || cleanText(row.lazadaSku),
      productName: cleanText(row.itemName) || 'Produk Marketplace',
      variation: cleanText(row.variation),
      quantity: 1,
      unitPrice: parseNumber(row.unitPrice),
      lineSubtotal: parseNumber(row.paidPrice) || parseNumber(row.unitPrice),
      lineDiscount: parseNumber(row.sellerDiscountTotal) + parseNumber(row.bundleDiscount),
      weightGrams: null,
      rawRow: row,
    };

    if (existing) {
      existing.lines.push(line);
      continue;
    }

    const addressParts = [
      cleanText(row.shippingAddress),
      cleanText(row.shippingAddress2),
      cleanText(row.shippingAddress3),
      cleanText(row.shippingAddress4),
      cleanText(row.shippingAddress5),
    ].filter((part): part is string => Boolean(part));

    orders.set(externalId, {
      platform: 'lazada',
      externalId,
      status: cleanText(row.status),
      substatus: cleanText(row.buyerFailedDeliveryReason),
      paymentMethodLabel: cleanText(row.payMethod),
      createdAt: parseDateTime(row.createTime),
      paidAt: parseDateTime(row.createTime),
      rtsAt: parseDateTime(row.updateTime),
      shippedAt: null,
      deliveredAt: parseDateTime(row.deliveredDate),
      canceledAt: null,
      trackingNumber: cleanText(row.trackingCode),
      shippingProvider: cleanText(row.shippingProvider) || cleanText(row.shippingProviderFM),
      deliveryOption: cleanText(row.shipmentTypeName) || cleanText(row.deliveryType),
      customerUsername: cleanText(row.customerName),
      customerName: cleanText(row.shippingName) || cleanText(row.customerName),
      customerPhone: normalizePhone(cleanText(row.shippingPhone) || cleanText(row.shippingPhone2)),
      customerEmail: cleanText(row.customerEmail),
      postalCode: cleanText(row.shippingPostCode),
      country: cleanText(row.shippingCountry),
      province: cleanText(row.shippingRegion) || cleanText(row.shippingAddress5),
      city: cleanText(row.shippingCity),
      district: cleanText(row.shippingAddress4),
      village: cleanText(row.shippingAddress3),
      address: cleanText(row.shippingAddress),
      addressNotes: cleanText(row.sellerNote),
      rawAddress: addressParts.join(', ') || null,
      shippingCost: parseNumber(row.shippingFee),
      orderAmount: parseNumber(row.paidPrice) || parseNumber(row.unitPrice),
      totalWeightGrams: null,
      lines: [line],
      rawMeta: {
        WarehouseName: cleanText(row.wareHouse) || '',
        StoreName: cleanText(row.wareHouse) || '',
      },
    });
  }

  return Array.from(orders.values()).map((order) => ({
    ...order,
    lines: aggregateCanonicalLines(order.lines),
  }));
}
