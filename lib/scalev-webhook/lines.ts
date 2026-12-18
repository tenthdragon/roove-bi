import {
  extractScalevLineItemNameRaw,
  extractScalevLineItemOwnerRaw,
  fetchWarehouseBusinessDirectoryRows,
  resolveWarehouseBusinessCode,
} from '@/lib/warehouse-domain-helpers';
import { deriveChannelWithDbLookup } from '@/lib/scalev-webhook/stores';
import { num, ts, type ExistingScalevWebhookOrder } from '@/lib/scalev-webhook/fields';
import { calcBeforeTax, deriveBrandFromProduct, getTaxRate } from '@/lib/scalev-webhook/enrichment';
import { getServiceSupabase } from '@/lib/scalev-webhook/database';
import { persistScalevOrderLines, withScalevLineRetry } from '@/lib/scalev-line-persistence';
import { resolveWarehouseOrderContext } from '@/lib/warehouse-order-context';

// ── Build enriched order lines from webhook orderlines payload ──
export async function buildEnrichedLines(
  orderId: string,
  dbOrderId: number,
  data: any,
  businessId: number,
  workspaceId: string,
  taxRateName = 'PPN',
  businessDirectoryRows?: Awaited<ReturnType<typeof fetchWarehouseBusinessDirectoryRows>>,
): Promise<any[]> {
  if (!data.orderlines || !Array.isArray(data.orderlines) || data.orderlines.length === 0) {
    return [];
  }

  const salesChannel = await deriveChannelWithDbLookup(data, businessId);
  const shippedTime = ts(data.shipped_time) || ts(data.completed_time) || null;
  const tax = taxRateName === 'NONE'
    ? { rate: 0, divisor: 1.0 }
    : await getTaxRate(taxRateName || 'PPN', workspaceId);

  const lines: any[] = [];
  const directoryRows = businessDirectoryRows || [];
  for (const line of data.orderlines) {
    const qty = line.quantity || 1;
    const productPrice = num(line.product_price);
    const discount = num(line.discount);
    const cogs = num(line.cogs || line.variant_cogs);
    const itemNameRaw = extractScalevLineItemNameRaw(line);
    const itemOwnerRaw = extractScalevLineItemOwnerRaw(line);
    const brand = await deriveBrandFromProduct(
      line.product_name || itemNameRaw || '',
      workspaceId,
    );
    const ownerResolution = resolveWarehouseBusinessCode({
      rawValue: itemOwnerRaw,
      fallbackBusinessCode: null,
      directoryRows,
    });

    lines.push({
      workspace_id: workspaceId,
      scalev_order_id: dbOrderId,
      order_id: orderId,
      product_name: line.product_name || itemNameRaw || null,
      product_type: brand,
      variant_sku: line.variant_unique_id || null,
      quantity: qty,
      item_name_raw: itemNameRaw || line.product_name || null,
      item_owner_raw: itemOwnerRaw,
      stock_owner_business_code: ownerResolution.business_code || null,
      // Financial fields: all values from webhook are line totals incl. tax
      product_price_bt: calcBeforeTax(productPrice, tax),
      discount_bt: calcBeforeTax(discount, tax),
      cogs_bt: calcBeforeTax(cogs, tax),
      tax_rate: tax.rate,
      sales_channel: salesChannel,
      is_purchase_fb: data.is_purchase_fb === true || data.is_purchase_fb === 'true' || !!(data.message_variables?.advertiser || '').trim(),
      is_purchase_tiktok: data.is_purchase_tiktok === true || data.is_purchase_tiktok === 'true',
      is_purchase_kwai: data.is_purchase_kwai === true || data.is_purchase_kwai === 'true',
      synced_at: new Date().toISOString(),
    });
  }
  return lines;
}

function mergeWebhookOrderLinePayload(
  data: any,
  existing?: ExistingScalevWebhookOrder | null,
) {
  const rawData = existing?.raw_data && typeof existing.raw_data === 'object'
    ? existing.raw_data
    : {};
  const incoming = data && typeof data === 'object' ? data : {};

  return {
    ...rawData,
    ...incoming,
    order_id: incoming.order_id || rawData.order_id || existing?.order_id || null,
    external_id: incoming.external_id || rawData.external_id || existing?.external_id || null,
    store: incoming.store || rawData.store || (existing?.store_name
      ? { name: existing.store_name }
      : null),
    financial_entity: incoming.financial_entity || rawData.financial_entity || existing?.financial_entity || null,
    orderlines: Array.isArray(incoming.orderlines) && incoming.orderlines.length > 0
      ? incoming.orderlines
      : Array.isArray(rawData.orderlines)
        ? rawData.orderlines
        : [],
    is_purchase_fb: incoming.is_purchase_fb ?? rawData.is_purchase_fb ?? existing?.is_purchase_fb ?? false,
    is_purchase_tiktok: incoming.is_purchase_tiktok ?? rawData.is_purchase_tiktok ?? existing?.is_purchase_tiktok ?? false,
    is_purchase_kwai: incoming.is_purchase_kwai ?? rawData.is_purchase_kwai ?? existing?.is_purchase_kwai ?? false,
  };
}

async function recordWebhookLineFailure(args: {
  svc: ReturnType<typeof getServiceSupabase>;
  workspaceId: string;
  businessCode: string;
  syncType: string;
  orderId: string;
  error: unknown;
}) {
  const message = args.error instanceof Error ? args.error.message : String(args.error);
  const { error: logError } = await args.svc.from('scalev_sync_log').insert({
    workspace_id: args.workspaceId,
    status: 'failed',
    sync_type: args.syncType,
    business_code: args.businessCode,
    orders_fetched: 1,
    orders_updated: 0,
    orders_inserted: 0,
    error_message: `${args.orderId}: ${message}`,
    completed_at: new Date().toISOString(),
  });

  if (logError) {
    console.error(
      `[scalev-webhook][${args.businessCode}] failed to persist line failure log for ${args.orderId}:`,
      logError.message,
    );
  }
}

export async function persistWebhookOrderLines(args: {
  svc: ReturnType<typeof getServiceSupabase>;
  workspaceId: string;
  businessCode: string;
  syncType: string;
  orderId: string;
  dbOrderId: number;
  lines: any[];
  replaceExisting?: boolean;
}) {
  if (args.lines.length === 0) return 0;

  try {
    await persistScalevOrderLines(args.svc, {
      workspaceId: args.workspaceId,
      dbOrderId: args.dbOrderId,
      lines: args.lines,
      replaceExisting: args.replaceExisting,
      retry: {
        onRetry: ({ attempt, delayMs, error }) => {
          const message = error instanceof Error ? error.message : String((error as any)?.message || error);
          console.warn(
            `[scalev-webhook][${args.businessCode}] ${args.syncType}: retrying lines for ${args.orderId}`
            + ` after attempt ${attempt} in ${delayMs}ms: ${message}`,
          );
        },
      },
    });

    return args.lines.length;
  } catch (error) {
    console.error(
      `[scalev-webhook][${args.businessCode}] ${args.syncType}: line persistence failed for ${args.orderId}:`,
      error,
    );
    await recordWebhookLineFailure({
      svc: args.svc,
      workspaceId: args.workspaceId,
      businessCode: args.businessCode,
      syncType: args.syncType,
      orderId: args.orderId,
      error,
    });
    throw error;
  }
}

export async function selfHealMissingWebhookOrderLines(args: {
  svc: ReturnType<typeof getServiceSupabase>;
  workspaceId: string;
  businessCode: string;
  businessId: number;
  taxRateName: string;
  orderId: string;
  existing: ExistingScalevWebhookOrder;
  data: any;
  syncType: string;
}) {
  if (!['shipped', 'completed'].includes(String(args.data?.status || args.existing.status || ''))) {
    return 0;
  }

  const payload = mergeWebhookOrderLinePayload(args.data, args.existing);
  if (!Array.isArray(payload.orderlines) || payload.orderlines.length === 0) return 0;

  const lineCount = await withScalevLineRetry(async () => {
    const { count, error } = await args.svc
      .from('scalev_order_lines')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', args.workspaceId)
      .eq('scalev_order_id', args.existing.id);
    if (error) throw error;
    return count || 0;
  });
  if (lineCount > 0) return 0;

  const warehouseOrderContext = await resolveWarehouseOrderContext(
    args.svc,
    payload,
    args.businessCode,
    args.workspaceId,
  );
  const lines = await buildEnrichedLines(
    args.orderId,
    args.existing.id,
    payload,
    args.businessId,
    args.workspaceId,
    args.taxRateName,
    warehouseOrderContext.businessDirectoryRows,
  );

  return persistWebhookOrderLines({
    svc: args.svc,
    workspaceId: args.workspaceId,
    businessCode: args.businessCode,
    syncType: args.syncType,
    orderId: args.orderId,
    dbOrderId: args.existing.id,
    lines,
  });
}
