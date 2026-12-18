import { deriveChannelFromStoreType, guessStoreType, lookupProductType, type StoreType } from './scalev-api';
import type { createServiceSupabase } from './service-supabase';
import type { resolveWarehouseOrderContext } from './warehouse-order-context';
import { persistScalevOrderLines, withScalevLineRetry } from './scalev-line-persistence';
import {
  extractScalevLineItemNameRaw,
  extractScalevLineItemOwnerRaw,
  resolveWarehouseBusinessCode,
} from './warehouse-domain-helpers';

type Tax = { rate: number; divisor: number };
type PurchaseFlag = boolean | string;

export type ScalevSyncPayload = Record<string, unknown> & {
  status: string;
  store?: { name?: string };
  platform?: string;
  external_id?: string;
  financial_entity?: { code?: string };
  message_variables?: { advertiser?: string };
  is_purchase_fb?: PurchaseFlag;
  is_purchase_tiktok?: PurchaseFlag;
  is_purchase_kwai?: PurchaseFlag;
  orderlines?: Array<Record<string, unknown> & { product_name?: string }>;
};

export type ScalevLineContext = {
  svc: ReturnType<typeof createServiceSupabase>;
  workspaceId: string;
  storeTypeMap: ReadonlyMap<string, StoreType>;
  channelOverrideMap: ReadonlyMap<string, string>;
  taxRatesMap: ReadonlyMap<string, Tax>;
};

type LineOrder = {
  dbOrderId: number;
  orderId: string;
  apiOrder: ScalevSyncPayload;
  businessId: number;
  taxRateName: string;
  businessDirectoryRows: Awaited<ReturnType<typeof resolveWarehouseOrderContext>>['businessDirectoryRows'];
};

export async function enrichScalevSyncLines(
  { svc, workspaceId, storeTypeMap, channelOverrideMap, taxRatesMap }: ScalevLineContext,
  { dbOrderId, orderId, apiOrder, businessId, taxRateName, businessDirectoryRows }: LineOrder,
) {
  const storeName = String(apiOrder.store?.name || '').toLowerCase();
  const overrideKey = `${businessId}:${storeName}`;
  const channelOverride = channelOverrideMap.get(overrideKey);
  let newChannel: string;
  if (channelOverride) {
    newChannel = channelOverride;
  } else {
    const isPurchaseFb = Boolean(apiOrder.is_purchase_fb);
    const storeType = storeTypeMap.get(overrideKey) ?? guessStoreType(apiOrder.store?.name || '');
    newChannel = deriveChannelFromStoreType(storeType, isPurchaseFb, {
      external_id: apiOrder.external_id,
      financial_entity: apiOrder.financial_entity,
      raw_data: apiOrder,
      courier_service: apiOrder.courier_service,
      platform: apiOrder.platform,
    });
  }

  function calcBT(price: number, tax: Tax) {
    return price / tax.divisor;
  }

  const tax = taxRateName === 'NONE'
    ? { rate: 0, divisor: 1.0 }
    : (taxRatesMap.get(taxRateName) || { rate: 11, divisor: 1.11 });

  if (apiOrder.orderlines && apiOrder.orderlines.length > 0) {
    const newLines: Record<string, unknown>[] = [];
    for (const line of apiOrder.orderlines) {
      const qty = line.quantity || 1;
      const productPrice = Number(line.product_price) || 0;
      const discount = Number(line.discount) || 0;
      const cogs = Number(line.cogs || line.variant_cogs) || 0;
      const itemNameRaw = extractScalevLineItemNameRaw(line);
      const itemOwnerRaw = extractScalevLineItemOwnerRaw(line);
      const productName = line.product_name || itemNameRaw || null;
      const brand = await lookupProductType(productName || '', workspaceId);
      const ownerResolution = resolveWarehouseBusinessCode({
        rawValue: itemOwnerRaw,
        fallbackBusinessCode: null,
        directoryRows: businessDirectoryRows,
      });

      newLines.push({
        workspace_id: workspaceId,
        scalev_order_id: dbOrderId,
        order_id: orderId,
        product_name: productName,
        product_type: brand,
        variant_sku: line.variant_unique_id || null,
        quantity: qty,
        item_name_raw: itemNameRaw || productName,
        item_owner_raw: itemOwnerRaw,
        stock_owner_business_code: ownerResolution.business_code || null,
        product_price_bt: calcBT(productPrice, tax),
        discount_bt: calcBT(discount, tax),
        cogs_bt: calcBT(cogs, tax),
        tax_rate: tax.rate,
        sales_channel: newChannel,
        is_purchase_fb: apiOrder.is_purchase_fb === true || apiOrder.is_purchase_fb === 'true' || !!String(apiOrder.message_variables?.advertiser || '').trim(),
        is_purchase_tiktok: apiOrder.is_purchase_tiktok === true || apiOrder.is_purchase_tiktok === 'true',
        is_purchase_kwai: apiOrder.is_purchase_kwai === true || apiOrder.is_purchase_kwai === 'true',
        synced_at: new Date().toISOString(),
      });
    }

    if (newLines.length > 0) {
      await persistScalevOrderLines(svc, {
        workspaceId,
        dbOrderId,
        lines: newLines,
        replaceExisting: true,
      });
    }
    return;
  }

  await withScalevLineRetry(async () => {
    const { error } = await svc
      .from('scalev_order_lines')
      .update({
        sales_channel: newChannel,
        is_purchase_fb: apiOrder.is_purchase_fb || false,
        is_purchase_tiktok: apiOrder.is_purchase_tiktok || false,
        is_purchase_kwai: apiOrder.is_purchase_kwai || false,
      })
      .eq('workspace_id', workspaceId)
      .eq('scalev_order_id', dbOrderId);
    if (error) throw error;
  });

  const { data: lines, error: linesError } = await svc
    .from('scalev_order_lines')
    .select('id, product_name')
    .eq('workspace_id', workspaceId)
    .eq('scalev_order_id', dbOrderId);
  if (linesError) throw linesError;

  for (const line of lines || []) {
    const brand = await lookupProductType(line.product_name || '', workspaceId);
    await withScalevLineRetry(async () => {
      const { error } = await svc
        .from('scalev_order_lines')
        .update({ product_type: brand })
        .eq('id', line.id)
        .eq('workspace_id', workspaceId);
      if (error) throw error;
    });
  }
}
