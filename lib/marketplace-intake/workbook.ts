import type { MarketplaceIntakeParserFamily } from '../marketplace-intake-sources';
import type { MarketplaceSheet } from '../marketplace-sheet';
import { parseBlibliOrders } from './blibli';
import { parseLazadaOrders } from './lazada';
import { parseShopeeOrders } from './shopee';
import { parseTikTokOrders } from './tiktok';
import type { CanonicalOrder } from './types';

export function detectParserFamilyFromHeaders(headers: string[]): MarketplaceIntakeParserFamily {
  const headerSet = new Set(headers);
  if (headerSet.has('No. Pesanan')) return 'shopee';
  if (headerSet.has('Order ID')) return 'tiktok';
  if (headerSet.has('No. Order') && headerSet.has('Merchant Sku')) return 'blibli';
  if (headerSet.has('orderNumber') && headerSet.has('sellerSku')) return 'lazada';
  return 'none';
}

export function parseIntakeSheet(
  { rows, headers }: MarketplaceSheet,
  family: Exclude<MarketplaceIntakeParserFamily, 'none'>,
): { orders: CanonicalOrder[]; rowCount: number; headers: string[] } {
  const rowCount = rows.length;
  switch (family) {
    case 'shopee':
      if (!headers.includes('No. Pesanan')) {
        throw new Error('Halaman ini saat ini hanya menerima export Shopee/SPX yang memiliki kolom "No. Pesanan".');
      }
      return { orders: parseShopeeOrders(rows), rowCount, headers };
    case 'blibli':
      if (!headers.includes('No. Order') || !headers.includes('Merchant Sku')) {
        throw new Error('Halaman ini saat ini hanya menerima export Blibli yang memiliki kolom "No. Order" dan "Merchant Sku".');
      }
      return { orders: parseBlibliOrders(rows), rowCount, headers };
    case 'lazada':
      if (!headers.includes('orderNumber') || !headers.includes('sellerSku')) {
        throw new Error('Halaman ini saat ini hanya menerima export Lazada yang memiliki kolom "orderNumber" dan "sellerSku".');
      }
      return { orders: parseLazadaOrders(rows), rowCount, headers };
    case 'tiktok': {
      if (!headers.includes('Order ID')) {
        throw new Error('Halaman ini saat ini hanya menerima export TikTok/Tokopedia seller center yang memiliki kolom "Order ID".');
      }
      const dataRows = rows.filter(row => !row['Order ID']?.toLowerCase().includes('platform unique'));
      return { orders: parseTikTokOrders(dataRows), rowCount: dataRows.length, headers };
    }
  }
}
