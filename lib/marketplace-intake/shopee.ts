import { shopeeAmounts, shopeeQuantity } from '../marketplace-shopee-amounts';
import { aggregateCanonicalLines } from './lines';
import type { CanonicalOrder, CanonicalLine } from './types';
import { cleanText, normalizeLoose, parseInteger, parseNumber, parseDateTime, normalizePhone } from './values';

function parseShopeeAddress(rawAddress: string | null, city: string | null, province: string | null): {
  address: string | null;
  district: string | null;
  postalCode: string | null;
} {
  const raw = cleanText(rawAddress);
  if (!raw) return { address: null, district: null, postalCode: null };
  const parts = raw.split(',').map((part) => cleanText(part)).filter((part): part is string => Boolean(part));
  const postalCode = parts.find((part) => /^\d{5}$/.test(part)) || null;
  const cityIndex = city ? parts.findIndex((part) => normalizeLoose(part) === normalizeLoose(city)) : -1;
  const provinceIndex = province ? parts.findIndex((part) => normalizeLoose(part) === normalizeLoose(province)) : -1;
  const districtIndex = provinceIndex > 0 ? provinceIndex - 1 : cityIndex > 0 ? cityIndex + 1 : -1;
  const district = districtIndex >= 0 && districtIndex < parts.length ? parts[districtIndex] : null;

  const addressParts = parts.filter((part, index) => {
    if (postalCode && part === postalCode) return false;
    if (cityIndex >= 0 && index === cityIndex) return false;
    if (provinceIndex >= 0 && index === provinceIndex) return false;
    if (districtIndex >= 0 && index === districtIndex) return false;
    if (part.toLowerCase() === 'id') return false;
    return true;
  });

  return {
    address: addressParts.join(', ') || raw,
    district,
    postalCode,
  };
}

// Only used to look up batches saved before the Shopee amount fix.
function legacyAmounts(row: Record<string, string>, quantity: number) {
  const initialUnitPrice = parseNumber(row['Harga Awal']);
  const unitPrice = parseNumber(row['Harga Setelah Diskon']) || initialUnitPrice;
  const discountSeller = parseNumber(row['Diskon Dari Penjual']);
  const discountShopee = parseNumber(row['Diskon Dari Shopee']);
  const buyerPaidAmount = parseNumber(row['Dibayar Pembeli']);
  const totalPaymentAmount = parseNumber(row['Total Pembayaran']);
  const estimatedShippingCost = parseNumber(row['Perkiraan Ongkos Kirim']);
  return {
    initialUnitPrice, unitPrice, lineSubtotal: unitPrice * quantity,
    discountSeller, discountShopee, lineDiscount: discountSeller + discountShopee,
    buyerPaidAmount, totalPaymentAmount, orderAmount: totalPaymentAmount || buyerPaidAmount,
    estimatedShippingCost, shippingCost: parseNumber(row['Ongkos Kirim Dibayar oleh Pembeli']) || estimatedShippingCost,
  };
}

export function parseShopeeOrders(rows: Record<string, string>[], mode: 'current' | 'legacyFingerprint' = 'current'): CanonicalOrder[] {
  const orders = new Map<string, CanonicalOrder>();

  for (const row of rows) {
    const externalId = cleanText(row['No. Pesanan']);
    if (!externalId) continue;

    const city = cleanText(row['Kota/Kabupaten']);
    const province = cleanText(row.Provinsi);
    const parsedAddress = parseShopeeAddress(cleanText(row['Alamat Pengiriman']), city, province);
    const existing = orders.get(externalId);
    const quantity = mode === 'legacyFingerprint' ? Math.max(parseInteger(row.Jumlah) || 1, 1) : shopeeQuantity(row.Jumlah);
    const amounts = mode === 'legacyFingerprint' ? legacyAmounts(row, quantity) : shopeeAmounts(row, quantity);
    const rawSellerSku = cleanText(row['Nomor Referensi SKU']) || cleanText(row['SKU Induk']);
    const line: CanonicalLine = {
      parentSku: cleanText(row['SKU Induk']),
      referenceSku: cleanText(row['Nomor Referensi SKU']),
      rawSellerSku,
      sku: rawSellerSku,
      normalizedSku: rawSellerSku,
      skuNormalizationSource: rawSellerSku ? 'marketplace_seller_sku' : null,
      skuNormalizationReason: null,
      productName: cleanText(row['Nama Produk']) || 'Produk Marketplace',
      variation: cleanText(row['Nama Variasi']),
      quantity,
      unitPrice: amounts.unitPrice,
      lineSubtotal: amounts.lineSubtotal,
      lineDiscount: amounts.lineDiscount,
      priceInitial: amounts.initialUnitPrice,
      priceAfterDiscount: amounts.unitPrice,
      returnedQuantity: parseInteger(row['Returned quantity']),
      totalDiscount: parseNumber(row['Total Diskon']),
      discountSeller: amounts.discountSeller,
      discountShopee: amounts.discountShopee,
      productWeightGrams: parseNumber(row['Berat Produk']),
      orderProductCount: parseInteger(row['Jumlah Produk di Pesan']),
      totalWeightGrams: parseNumber(row['Total Berat']),
      voucherSeller: parseNumber(row['Voucher Ditanggung Penjual']),
      cashbackCoin: parseNumber(row['Cashback Koin']),
      voucherShopee: parseNumber(row['Voucher Ditanggung Shopee']),
      bundleDiscount: parseNumber(row['Paket Diskon']),
      bundleDiscountShopee: parseNumber(row['Paket Diskon (Diskon dari Shopee)']),
      bundleDiscountSeller: parseNumber(row['Paket Diskon (Diskon dari Penjual)']),
      shopeeCoinDiscount: parseNumber(row['Potongan Koin Shopee']),
      creditCardDiscount: parseNumber(row['Diskon Kartu Kredit']),
      rawRow: row,
    };

    if (existing) {
      existing.lines.push(line);
      continue;
    }

    orders.set(externalId, {
      platform: 'shopee',
      externalId,
      status: cleanText(row['Status Pesanan']),
      substatus: cleanText(row['Status Pembatalan/ Pengembalian']),
      paymentMethodLabel: cleanText(row['Metode Pembayaran']),
      shipByDeadlineAt: parseDateTime(row['Pesanan Harus Dikirimkan Sebelum (Menghindari keterlambatan)']),
      createdAt: parseDateTime(row['Waktu Pesanan Dibuat']),
      paidAt: parseDateTime(row['Waktu Pembayaran Dilakukan']),
      rtsAt: parseDateTime(row['Waktu Pengiriman Diatur']),
      deliveredAt: parseDateTime(row['Waktu Pesanan Selesai']),
      trackingNumber: cleanText(row['No. Resi']),
      shippingProvider: cleanText(row['Opsi Pengiriman']),
      deliveryOption: cleanText(row['Antar ke counter/ pick-up']),
      customerUsername: cleanText(row['Username (Pembeli)']),
      customerName: cleanText(row['Nama Penerima']) || cleanText(row['Username (Pembeli)']),
      customerPhone: normalizePhone(cleanText(row['No. Telepon'])),
      province,
      city,
      district: parsedAddress.district,
      postalCode: parsedAddress.postalCode,
      address: parsedAddress.address,
      addressNotes: cleanText(row.Catatan) || cleanText(row['Catatan dari Pembeli']),
      buyerNote: cleanText(row['Catatan dari Pembeli']),
      rawAddress: cleanText(row['Alamat Pengiriman']),
      shippingCost: amounts.shippingCost,
      orderAmount: amounts.orderAmount,
      buyerPaidAmount: amounts.buyerPaidAmount,
      totalPaymentAmount: amounts.totalPaymentAmount,
      estimatedShippingCost: amounts.estimatedShippingCost,
      shippingFeeEstimatedDeduction: parseNumber(row['Estimasi Potongan Biaya Pengiriman']),
      returnShippingCost: parseNumber(row['Ongkos Kirim Pengembalian Barang']),
      lines: [line],
      rawMeta: {
        marketplaceStatus: cleanText(row['Status Pesanan']) || '',
        cancellationStatus: cleanText(row['Status Pembatalan/ Pengembalian']) || '',
      },
    });
  }

  return Array.from(orders.values()).map((order) => ({
    ...order,
    lines: aggregateCanonicalLines(order.lines),
  }));
}
