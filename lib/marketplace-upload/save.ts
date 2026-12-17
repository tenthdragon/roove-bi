import { normalizeMarketplaceTracking } from '../marketplace-tracking';
import { buildScalevSourceClassFields } from '../scalev-source-class';
import { PHYSICAL_PAYMENT_METHOD, MARKETPLACE_API_SOURCE } from './settings';
import type {
  ImportContext,
  ResolvedStore,
  ProductMappingRow,
  CanonicalLine,
  BusinessRow,
  CanonicalOrder,
  ScalevCreateResponse,
  ScalevCreatePayload,
  ExistingOrderRow,
} from './types';
import { normalizeIdentifier, cleanText, platformSlug, salesChannelForPlatform } from './values';

export async function maybePersistResolvedStore(context: ImportContext, store: ResolvedStore): Promise<void> {
  try {
    await context.svc
      .from('scalev_store_channels')
      .update({
        scalev_store_id: store.live.id,
        store_unique_id: store.live.unique_id || null,
      })
      .eq('workspace_id', context.workspaceId)
      .eq('id', store.row.id);
  } catch {
    // best-effort only
  }
}

function buildProductMappingIndexes(rows: ProductMappingRow[]) {
  const bySku = new Map<string, ProductMappingRow>();
  const byName = new Map<string, ProductMappingRow>();
  for (const row of rows) {
    if (row.sku) bySku.set(String(row.sku).toUpperCase(), row);
    if (row.product_name) byName.set(normalizeIdentifier(row.product_name), row);
  }
  return { bySku, byName };
}

function lookupLineCogs(
  line: CanonicalLine,
  mappingIndexes: ReturnType<typeof buildProductMappingIndexes>,
): { cogs: number; brand: string } {
  const sku = String(line.sku || '').toUpperCase();
  const direct = sku ? mappingIndexes.bySku.get(sku) : null;
  if (direct) {
    return {
      cogs: Number(direct.cogs || 0),
      brand: String(direct.brand || direct.product_type || 'Other'),
    };
  }

  let cogs = 0;
  for (const part of sku.split(/[+,]/).map((value) => value.trim()).filter(Boolean)) {
    const normalized = part.replace(/-\d+$/, '');
    const found = mappingIndexes.bySku.get(normalized);
    if (found) cogs += Number(found.cogs || 0);
  }
  const nameMatch = mappingIndexes.byName.get(normalizeIdentifier(line.productName));
  return {
    cogs: cogs || Number(nameMatch?.cogs || 0),
    brand: String(nameMatch?.brand || nameMatch?.product_type || 'Other'),
  };
}

function inferTaxRate(business: BusinessRow): number {
  return business.tax_rate_name === 'NONE' ? 0 : 11;
}

export async function upsertLocalMarketplaceOrder(
  context: ImportContext,
  business: BusinessRow,
  store: ResolvedStore,
  order: CanonicalOrder,
  createResponse: ScalevCreateResponse,
  payload: ScalevCreatePayload,
): Promise<'inserted' | 'updated'> {
  const mappingIndexes = buildProductMappingIndexes(context.productMappings);
  const existing = context.existingByExternalId.get(order.externalId) || null;
  const responseData = createResponse.data || createResponse;
  const orderId = cleanText(responseData?.order_id) || existing?.order_id || order.externalId;
  const status = cleanText(responseData?.status) || 'pending';
  const taxRate = inferTaxRate(business);
  const taxDivisor = 1 + (taxRate / 100);

  const rowPayload: Record<string, any> = {
    workspace_id: context.workspaceId,
    order_id: orderId,
    external_id: order.externalId,
    marketplace_tracking_number: normalizeMarketplaceTracking(order.trackingNumber),
    scalev_id: cleanText(responseData?.id) || null,
    customer_type: null,
    status,
    platform: platformSlug(order.platform),
    store_name: store.row.store_name,
    utm_source: null,
    financial_entity: salesChannelForPlatform(order.platform),
    payment_method: PHYSICAL_PAYMENT_METHOD,
    unique_code_discount: 0,
    is_purchase_fb: false,
    is_purchase_tiktok: false,
    is_purchase_kwai: false,
    gross_revenue: order.orderAmount,
    net_revenue: order.orderAmount,
    shipping_cost: order.shippingCost,
    shipping_discount: null,
    discount_code_discount: null,
    total_quantity: order.lines.reduce((sum, line) => sum + line.quantity, 0),
    customer_name: order.customerName,
    customer_phone: order.customerPhone,
    customer_email: order.customerEmail,
    province: order.province,
    city: order.city,
    subdistrict: order.district,
    handler: null,
    draft_time: order.createdAt,
    pending_time: order.createdAt,
    confirmed_time: order.paidAt || order.createdAt,
    paid_time: order.paidAt,
    shipped_time: order.shippedAt,
    completed_time: order.deliveredAt,
    canceled_time: order.canceledAt,
    source: MARKETPLACE_API_SOURCE,
    business_code: business.business_code,
    business_name_raw: business.business_name,
    origin_business_name_raw: null,
    origin_raw: null,
    seller_business_code: business.business_code,
    origin_operator_business_code: null,
    origin_registry_id: null,
    ...buildScalevSourceClassFields({
      source: MARKETPLACE_API_SOURCE,
      platform: platformSlug(order.platform),
      externalId: order.externalId,
      financialEntity: salesChannelForPlatform(order.platform),
      rawData: {
        marketplace_upload: order,
        scalev_payload: payload,
        scalev_response: responseData,
      },
      storeName: store.row.store_name,
      storeType: store.row.store_type,
    }),
    raw_data: {
      marketplace_upload: order,
      scalev_payload: payload,
      scalev_response: responseData,
    },
    synced_at: new Date().toISOString(),
  };

  let dbOrderId = existing?.id || null;
  let state: 'inserted' | 'updated' = 'updated';

  if (existing) {
    const { error } = await context.svc
      .from('scalev_orders')
      .update(rowPayload)
      .eq('workspace_id', context.workspaceId)
      .eq('id', existing.id);
    if (error) throw error;
  } else {
    const { data, error } = await context.svc
      .from('scalev_orders')
      .insert(rowPayload)
      .select('id, order_id, external_id, source, business_code')
      .single();
    if (error) throw error;
    dbOrderId = Number(data.id);
    context.existingByExternalId.set(order.externalId, data as ExistingOrderRow);
    state = 'inserted';
  }

  if (!dbOrderId) throw new Error(`Order lokal ${order.externalId} gagal mendapatkan id.`);

  await context.svc
    .from('scalev_order_lines')
    .delete()
    .eq('workspace_id', context.workspaceId)
    .eq('scalev_order_id', dbOrderId);

  const lineMap = new Map<string, Record<string, any>>();
  for (const line of order.lines) {
    const cogs = lookupLineCogs(line, mappingIndexes);
    const productPriceBt = Math.round((line.lineSubtotal || (line.unitPrice * line.quantity)) / taxDivisor);
    const cogsBt = Math.round((cogs.cogs || 0) / taxDivisor);
    const key = `${normalizeIdentifier(line.productName)}|${normalizeIdentifier(line.sku)}`;
    const existingLine = lineMap.get(key);
    if (existingLine) {
      existingLine.quantity += line.quantity;
      existingLine.product_price_bt += productPriceBt;
      existingLine.discount_bt += Math.round((line.lineDiscount || 0) / taxDivisor);
      continue;
    }
    lineMap.set(key, {
      workspace_id: context.workspaceId,
      scalev_order_id: dbOrderId,
      order_id: orderId,
      product_name: line.productName,
      item_name_raw: line.productName,
      item_owner_raw: null,
      stock_owner_business_code: null,
      product_type: cogs.brand,
      variant_sku: line.sku,
      quantity: line.quantity,
      product_price_bt: productPriceBt,
      discount_bt: Math.round((line.lineDiscount || 0) / taxDivisor),
      cogs_bt: cogsBt,
      tax_rate: taxRate,
      sales_channel: salesChannelForPlatform(order.platform),
      is_purchase_fb: false,
      is_purchase_tiktok: false,
      is_purchase_kwai: false,
      synced_at: new Date().toISOString(),
    });
  }

  const lines = Array.from(lineMap.values());
  if (lines.length > 0) {
    const { error } = await context.svc
      .from('scalev_order_lines')
      .upsert(lines, { onConflict: 'scalev_order_id,product_name' });
    if (error) throw error;
  }

  return state;
}
