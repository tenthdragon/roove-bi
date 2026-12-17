import type { CanonicalLine } from './types';
import { normalizeIdentifier } from './values';

export function aggregateCanonicalLines(lines: CanonicalLine[]): CanonicalLine[] {
  const grouped = new Map<string, CanonicalLine>();
  for (const line of lines) {
    const key = [
      normalizeIdentifier(line.referenceSku || line.sku),
      normalizeIdentifier(line.productName),
      normalizeIdentifier(line.variation),
    ].join('|');
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, { ...line });
      continue;
    }
    existing.quantity += line.quantity;
    existing.lineSubtotal += line.lineSubtotal;
    existing.lineDiscount += line.lineDiscount;
    existing.returnedQuantity = (existing.returnedQuantity || 0) + (line.returnedQuantity || 0);
    existing.totalDiscount = (existing.totalDiscount || 0) + (line.totalDiscount || 0);
    existing.discountSeller = (existing.discountSeller || 0) + (line.discountSeller || 0);
    existing.discountShopee = (existing.discountShopee || 0) + (line.discountShopee || 0);
    existing.productWeightGrams = (existing.productWeightGrams || 0) + (line.productWeightGrams || 0);
    existing.orderProductCount = (existing.orderProductCount || 0) + (line.orderProductCount || 0);
    existing.totalWeightGrams = (existing.totalWeightGrams || 0) + (line.totalWeightGrams || 0);
    existing.voucherSeller = (existing.voucherSeller || 0) + (line.voucherSeller || 0);
    existing.cashbackCoin = (existing.cashbackCoin || 0) + (line.cashbackCoin || 0);
    existing.voucherShopee = (existing.voucherShopee || 0) + (line.voucherShopee || 0);
    existing.bundleDiscount = (existing.bundleDiscount || 0) + (line.bundleDiscount || 0);
    existing.bundleDiscountShopee = (existing.bundleDiscountShopee || 0) + (line.bundleDiscountShopee || 0);
    existing.bundleDiscountSeller = (existing.bundleDiscountSeller || 0) + (line.bundleDiscountSeller || 0);
    existing.shopeeCoinDiscount = (existing.shopeeCoinDiscount || 0) + (line.shopeeCoinDiscount || 0);
    existing.creditCardDiscount = (existing.creditCardDiscount || 0) + (line.creditCardDiscount || 0);
    existing.unitPrice = existing.quantity > 0 ? existing.lineSubtotal / existing.quantity : existing.unitPrice;
    existing.priceAfterDiscount = existing.unitPrice;
  }
  return Array.from(grouped.values());
}
