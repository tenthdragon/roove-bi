import { moneyCents } from './marketplace-parser/money';

export const shopeeMoneyFields = [
  'Harga Awal', 'Harga Setelah Diskon', 'Diskon Dari Penjual', 'Diskon Dari Shopee',
  'Ongkos Kirim Dibayar oleh Pembeli', 'Perkiraan Ongkos Kirim', 'Total Pembayaran', 'Dibayar Pembeli',
] as const;
type Field = typeof shopeeMoneyFields[number];

function cents(row: Record<string, unknown>, field: Field) {
  try {
    return moneyCents(row[field]);
  } catch {
    throw new Error(`Nominal Shopee tidak valid pada kolom "${field}". Periksa format angka dan pecahan desimal.`);
  }
}

// Excel numbers have no thousands separator. Check before conversion to text
// so a numeric 12.345 cannot be mistaken for the string "12.345" (12345 IDR).
export function validateShopeeNumbers(row: Record<string, unknown>) {
  if (!String(row['No. Pesanan'] ?? '').trim()) return;
  for (const field of shopeeMoneyFields) {
    if (typeof row[field] === 'number') cents(row, field);
  }
}

export function shopeeQuantity(value: string | undefined): number {
  const text = value?.trim();
  if (!text) return 1;
  const quantity = Number(text.replace(',', '.'));
  if (!/^\d+(?:[.,]0{1,2})?$/.test(text) || !Number.isSafeInteger(quantity) || quantity < 1) {
    throw new Error('Jumlah Shopee harus bilangan bulat positif.');
  }
  return quantity;
}

// An explicit zero buyer charge must not be replaced by a courier quote.
export function hasShopeeBuyerCharge(row?: Record<string, string> | null): boolean {
  return !!String(row?.['No. Pesanan'] ?? '').trim()
    && !!String(row?.['Ongkos Kirim Dibayar oleh Pembeli'] ?? '').trim();
}

export function shopeeAmounts(row: Record<string, string>, quantity: number) {
  const initial = cents(row, 'Harga Awal') ?? 0;
  const unit = cents(row, 'Harga Setelah Diskon') ?? initial;
  const seller = cents(row, 'Diskon Dari Penjual') ?? 0;
  const platform = cents(row, 'Diskon Dari Shopee') ?? 0;
  const subtotal = unit * quantity;
  if (!Number.isSafeInteger(subtotal) || !Number.isSafeInteger(seller + platform)) {
    throw new Error('Subtotal atau diskon Shopee terlalu besar.');
  }
  const buyerPaid = cents(row, 'Dibayar Pembeli');
  const totalPayment = cents(row, 'Total Pembayaran');
  const estimatedShipping = cents(row, 'Perkiraan Ongkos Kirim');
  const shipping = cents(row, 'Ongkos Kirim Dibayar oleh Pembeli');
  if ((shipping ?? 0) < 0 || (estimatedShipping ?? 0) < 0) {
    throw new Error('Ongkos kirim Shopee tidak boleh negatif.');
  }
  return {
    initialUnitPrice: initial / 100,
    unitPrice: unit / 100,
    lineSubtotal: subtotal / 100,
    lineDiscount: (seller + platform) / 100,
    discountSeller: seller / 100,
    discountShopee: platform / 100,
    orderAmount: (totalPayment ?? buyerPaid ?? 0) / 100,
    buyerPaidAmount: (buyerPaid ?? 0) / 100,
    totalPaymentAmount: (totalPayment ?? 0) / 100,
    shippingCost: (shipping ?? estimatedShipping ?? 0) / 100,
    estimatedShippingCost: (estimatedShipping ?? 0) / 100,
  };
}
