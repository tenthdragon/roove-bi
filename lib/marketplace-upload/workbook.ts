import { readMarketplaceSheet } from '../marketplace-sheet';
import { parseLazadaOrders } from './lazada';
import { parseShopeeOrders } from './shopee';
import { parseTikTokOrders } from './tiktok';
import type { MarketplacePlatform, CanonicalOrder } from './types';

function detectWorkbookFormat(headers: string[]): MarketplacePlatform {
  const headerSet = new Set(headers);
  if (headerSet.has('Order ID')) return 'tiktok';
  if (headerSet.has('No. Pesanan')) return 'shopee';
  if (headerSet.has('orderNumber')) return 'lazada';
  throw new Error('Format marketplace tidak dikenali. Gunakan export TikTok, Shopee/SPX, atau Lazada.');
}

export async function parseMarketplaceWorkbook(file: File): Promise<{ orders: CanonicalOrder[]; rowCount: number; platform: MarketplacePlatform }> {
  const { rows: stringRows, headers } = await readMarketplaceSheet(file);
  const platform = detectWorkbookFormat(headers);
  const orders = platform === 'tiktok'
    ? parseTikTokOrders(stringRows)
    : platform === 'shopee'
      ? parseShopeeOrders(stringRows)
      : parseLazadaOrders(stringRows);

  return { orders, rowCount: stringRows.length, platform };
}
