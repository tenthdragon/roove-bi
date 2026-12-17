import { aggregateCanonicalLines } from './lines';
import type { CanonicalOrder, CanonicalLine } from './types';
import {
  cleanText,
  normalizeLoose,
  parseInteger,
  parseNumber,
  parseWeightGrams,
  parseDateTime,
  normalizePhone,
} from './values';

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

export function parseShopeeOrders(rows: Record<string, string>[]): CanonicalOrder[] {
  const orders = new Map<string, CanonicalOrder>();

  for (const row of rows) {
    const externalId = cleanText(row['No. Pesanan']);
    if (!externalId) continue;

    const city = cleanText(row['Kota/Kabupaten']);
    const province = cleanText(row.Provinsi);
    const parsedAddress = parseShopeeAddress(cleanText(row['Alamat Pengiriman']), city, province);
    const existing = orders.get(externalId);
    const line: CanonicalLine = {
      sku: cleanText(row['Nomor Referensi SKU']) || cleanText(row['SKU Induk']),
      productName: cleanText(row['Nama Produk']) || 'Produk Marketplace',
      variation: cleanText(row['Nama Variasi']),
      quantity: Math.max(parseInteger(row.Jumlah) || 1, 1),
      unitPrice: parseNumber(row['Harga Setelah Diskon']) || parseNumber(row['Harga Awal']),
      lineSubtotal: (parseNumber(row['Harga Setelah Diskon']) || parseNumber(row['Harga Awal'])) * Math.max(parseInteger(row.Jumlah) || 1, 1),
      lineDiscount: parseNumber(row['Diskon Dari Penjual']) + parseNumber(row['Diskon Dari Shopee']),
      weightGrams: parseWeightGrams(row['Total Berat']) || parseWeightGrams(row['Berat Produk']),
      rawRow: row,
    };

    if (existing) {
      existing.lines.push(line);
      existing.totalWeightGrams = existing.totalWeightGrams || line.weightGrams;
      continue;
    }

    orders.set(externalId, {
      platform: 'shopee',
      externalId,
      status: cleanText(row['Status Pesanan']),
      substatus: cleanText(row['Status Pembatalan/ Pengembalian']),
      paymentMethodLabel: cleanText(row['Metode Pembayaran']),
      createdAt: parseDateTime(row['Waktu Pesanan Dibuat']),
      paidAt: parseDateTime(row['Waktu Pembayaran Dilakukan']),
      rtsAt: parseDateTime(row['Waktu Pengiriman Diatur']),
      shippedAt: null,
      deliveredAt: parseDateTime(row['Waktu Pesanan Selesai']),
      canceledAt: null,
      trackingNumber: cleanText(row['No. Resi']),
      shippingProvider: cleanText(row['Opsi Pengiriman']),
      deliveryOption: cleanText(row['Antar ke counter/ pick-up']),
      customerUsername: cleanText(row['Username (Pembeli)']),
      customerName: cleanText(row['Nama Penerima']) || cleanText(row['Username (Pembeli)']),
      customerPhone: normalizePhone(cleanText(row['No. Telepon'])),
      customerEmail: null,
      postalCode: parsedAddress.postalCode,
      country: 'Indonesia',
      province,
      city,
      district: parsedAddress.district,
      village: null,
      address: parsedAddress.address,
      addressNotes: cleanText(row.Catatan) || cleanText(row['Catatan dari Pembeli']),
      rawAddress: cleanText(row['Alamat Pengiriman']),
      shippingCost: parseNumber(row['Ongkos Kirim Dibayar oleh Pembeli']) || parseNumber(row['Perkiraan Ongkos Kirim']),
      orderAmount: parseNumber(row['Total Pembayaran']) || parseNumber(row['Dibayar Pembeli']),
      totalWeightGrams: parseWeightGrams(row['Total Berat']) || parseWeightGrams(row['Berat Produk']),
      lines: [line],
      rawMeta: {
        WarehouseName: '',
        StoreName: '',
      },
    });
  }

  return Array.from(orders.values()).map((order) => ({
    ...order,
    lines: aggregateCanonicalLines(order.lines),
  }));
}
