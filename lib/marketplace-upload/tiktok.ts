import { aggregateCanonicalLines } from './lines';
import type { CanonicalOrder, CanonicalLine } from './types';
import {
  cleanText,
  parseInteger,
  parseNumber,
  parseWeightGrams,
  parseDateTime,
  normalizePhone,
} from './values';

export function parseTikTokOrders(rows: Record<string, string>[]): CanonicalOrder[] {
  const orders = new Map<string, CanonicalOrder>();

  for (const row of rows) {
    const externalId = cleanText(row['Order ID']);
    if (!externalId || String(externalId).toLowerCase().includes('platform unique')) continue;

    const existing = orders.get(externalId);
    const line: CanonicalLine = {
      sku: cleanText(row['Seller SKU']) || cleanText(row['SKU ID']),
      productName: cleanText(row['Product Name']) || cleanText(row['Variation']) || 'Produk Marketplace',
      variation: cleanText(row['Variation']),
      quantity: Math.max(parseInteger(row.Quantity) || 1, 1),
      unitPrice: parseNumber(row['SKU Subtotal After Discount']) > 0 && (parseInteger(row.Quantity) || 0) > 0
        ? parseNumber(row['SKU Subtotal After Discount']) / Math.max(parseInteger(row.Quantity), 1)
        : parseNumber(row['SKU Unit Original Price']),
      lineSubtotal: parseNumber(row['SKU Subtotal After Discount']) || parseNumber(row['SKU Subtotal Before Discount']),
      lineDiscount: parseNumber(row['SKU Platform Discount']) + parseNumber(row['SKU Seller Discount']),
      weightGrams: parseWeightGrams(row['Weight(kg)']),
      rawRow: row,
    };

    if (existing) {
      existing.lines.push(line);
      existing.totalWeightGrams = existing.totalWeightGrams || line.weightGrams;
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
      postalCode: cleanText(row.Zipcode),
      country: cleanText(row.Country),
      province: cleanText(row.Province),
      city: cleanText(row['Regency and City']),
      district: cleanText(row.Districts),
      village: cleanText(row.Villages),
      address: cleanText(row['Detail Address']),
      addressNotes: cleanText(row['Additional address information']),
      rawAddress: [row['Detail Address'], row['Additional address information']].filter((value) => cleanText(value)).join(', ') || null,
      shippingCost: parseNumber(row['Shipping Fee After Discount']),
      orderAmount: parseNumber(row['Order Amount']),
      totalWeightGrams: parseWeightGrams(row['Weight(kg)']),
      lines: [line],
      rawMeta: {
        WarehouseName: cleanText(row['Warehouse Name']) || '',
        StoreName: cleanText(row['Warehouse Name']) || '',
      },
    });
  }

  return Array.from(orders.values()).map((order) => ({
    ...order,
    lines: aggregateCanonicalLines(order.lines),
  }));
}
