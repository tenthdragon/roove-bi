import type { StoreType } from './scalev-api';
import { extractScalevNumericId } from './scalev-id';
import { enrichScalevSyncLines, type ScalevLineContext, type ScalevSyncPayload } from './scalev-sync-lines';
import { requireExplicitWorkspaceId } from './workspace-scope';
import { parseScalevHeaderFinancialFields } from './scalev-header-financials';
import { buildScalevSourceClassFields } from './scalev-source-class';
import { reconcileScalevOrderWarehouse } from './warehouse-order-sync-internal';
import { resolveWarehouseOrderContext } from './warehouse-order-context';
import { extractMarketplaceTrackingFromWebhookData } from './marketplace-tracking';

type StoredOrder = {
  id: number;
  order_id: string;
  synced_at?: string | null;
  scalev_id?: string | null;
  status: string;
  business_code: string | null;
  store_name: string | null;
  source?: string | null;
  platform?: string | null;
  external_id?: string | null;
  financial_entity?: unknown;
  raw_data?: Record<string, unknown> | null;
};

type ProcessingContext = ScalevLineContext & {
  checkLease?: () => Promise<void>;
  bizCodeToId: ReadonlyMap<string | null, number>;
  bizCodeToTaxRateName: ReadonlyMap<string | null, string>;
  details: Array<Record<string, unknown>>;
  forceUpdate: boolean;
  lightweight: boolean;
  skipWarehouseReconcile: boolean;
};

export function buildScalevIdUpdate(apiOrder: unknown): { scalev_id: string } | Record<string, never> {
  const scalevId = extractScalevNumericId(apiOrder);
  return scalevId ? { scalev_id: scalevId } : {};
}

function buildSyncSourceClassFields(args: {
  apiOrder: ScalevSyncPayload;
  dbOrder: StoredOrder;
  businessId: number;
  storeTypeMap: ReadonlyMap<string, StoreType>;
}) {
  const storeName = String(args.apiOrder?.store?.name || args.dbOrder?.store_name || '').trim();
  const storeType = storeName
    ? args.storeTypeMap.get(`${args.businessId}:${storeName.toLowerCase()}`) ?? null
    : null;

  return buildScalevSourceClassFields({
    source: args.dbOrder?.source || 'webhook',
    platform: args.apiOrder?.platform ?? args.dbOrder?.platform ?? null,
    externalId: args.apiOrder?.external_id ?? args.dbOrder?.external_id ?? null,
    financialEntity: args.apiOrder?.financial_entity ?? args.dbOrder?.financial_entity ?? null,
    rawData: args.apiOrder || args.dbOrder?.raw_data || null,
    courierService: args.apiOrder?.courier_service ?? args.dbOrder?.raw_data?.courier_service ?? null,
    courier: args.apiOrder?.courier ?? args.dbOrder?.raw_data?.courier ?? null,
    storeName: storeName || null,
    storeType,
  });
}

async function updateSyncHeader(
  { svc, workspaceId, checkLease }: ProcessingContext,
  order: StoredOrder,
  values: Record<string, unknown>,
) {
  if (!order.business_code) throw new Error('Missing ScaleV business');
  await checkLease?.();
  let query = svc.from('scalev_orders').update(values)
    .eq('workspace_id', workspaceId).eq('id', order.id).eq('order_id', order.order_id)
    .eq('business_code', order.business_code).eq('status', order.status);
  query = order.scalev_id == null ? query.is('scalev_id', null) : query.eq('scalev_id', order.scalev_id);
  query = order.synced_at == null ? query.is('synced_at', null) : query.eq('synced_at', order.synced_at);
  const { data, error } = await query.select('id').maybeSingle();
  if (error) throw error;
  if (data?.id !== order.id) throw new Error('ScaleV order changed before header update');
}

export async function processScalevSyncOrder(
  context: ProcessingContext,
  dbOrder: StoredOrder,
  apiOrder: ScalevSyncPayload,
): Promise<'updated' | 'still_pending'> {
  const { svc, storeTypeMap, bizCodeToId, bizCodeToTaxRateName, details,
    forceUpdate, lightweight, skipWarehouseReconcile } = context;
  const workspaceId = requireExplicitWorkspaceId(context.workspaceId, 'ScaleV order processing');
  const newStatus = apiOrder.status;
  let warehouseResult: Awaited<ReturnType<typeof reconcileScalevOrderWarehouse>> | null = null;
  const businessId = bizCodeToId.get(dbOrder.business_code) || 0;
  const warehouseOrderContext = await resolveWarehouseOrderContext(
    svc,
    apiOrder,
    dbOrder.business_code || '',
    workspaceId,
  );
  const sourceClassFields = buildSyncSourceClassFields({
    apiOrder,
    dbOrder,
    businessId,
    storeTypeMap,
  });
  const parsedHeaderFinancials = parseScalevHeaderFinancialFields(apiOrder);
  const marketplaceTrackingNumber = extractMarketplaceTrackingFromWebhookData(apiOrder);

  function enrichLines() {
    return enrichScalevSyncLines(context, {
      dbOrderId: dbOrder.id,
      orderId: dbOrder.order_id,
      apiOrder,
      businessId,
      taxRateName: bizCodeToTaxRateName.get(dbOrder.business_code) || 'PPN',
      businessDirectoryRows: warehouseOrderContext.businessDirectoryRows,
    });
  }

  if (newStatus === dbOrder.status && !forceUpdate) {
    return 'still_pending';
  }

  if (['pending', 'draft', 'ready', 'confirmed', 'paid', 'in_process'].includes(newStatus)) {
    if (!forceUpdate) return 'still_pending';

    await updateSyncHeader(context, dbOrder, {
      status: newStatus,
      ...buildScalevIdUpdate(apiOrder),
      business_name_raw: warehouseOrderContext.businessNameRaw,
      origin_business_name_raw: warehouseOrderContext.originBusinessNameRaw,
      origin_raw: warehouseOrderContext.originRaw,
      seller_business_code: warehouseOrderContext.sellerBusinessCode,
      origin_operator_business_code: warehouseOrderContext.originOperatorBusinessCode,
      origin_registry_id: warehouseOrderContext.originRegistryId,
      ...(marketplaceTrackingNumber ? { marketplace_tracking_number: marketplaceTrackingNumber } : {}),
      ...sourceClassFields,
      ...(parsedHeaderFinancials.shippingDiscountPresent ? { shipping_discount: parsedHeaderFinancials.shippingDiscount } : {}),
      ...(parsedHeaderFinancials.discountCodeDiscountPresent ? { discount_code_discount: parsedHeaderFinancials.discountCodeDiscount } : {}),
      raw_data: apiOrder,
      synced_at: new Date().toISOString(),
    });

    if (!lightweight) {
      await enrichLines();
    }

    if (!skipWarehouseReconcile) {
      warehouseResult = await reconcileScalevOrderWarehouse(
        dbOrder.order_id,
        dbOrder.id,
        workspaceId,
      );
    }

    details.push({
      order_id: dbOrder.order_id,
      store_name: dbOrder.store_name,
      business_code: dbOrder.business_code,
      old_status: dbOrder.status,
      new_status: newStatus,
      action: lightweight ? 'status_updated' : 'force_refreshed',
      ...(warehouseResult ? { warehouse_action: warehouseResult.action } : {}),
      ...(warehouseResult && warehouseResult.reversed > 0 ? { warehouse_reversed: warehouseResult.reversed } : {}),
      ...(warehouseResult && warehouseResult.deducted > 0 ? { warehouse_deducted: warehouseResult.deducted } : {}),
    });
    return 'updated';
  }

  const now = new Date().toISOString();
  const updateData: Record<string, unknown> = {
    status: newStatus,
    ...buildScalevIdUpdate(apiOrder),
    business_name_raw: warehouseOrderContext.businessNameRaw,
    origin_business_name_raw: warehouseOrderContext.originBusinessNameRaw,
    origin_raw: warehouseOrderContext.originRaw,
    seller_business_code: warehouseOrderContext.sellerBusinessCode,
    origin_operator_business_code: warehouseOrderContext.originOperatorBusinessCode,
    origin_registry_id: warehouseOrderContext.originRegistryId,
    ...sourceClassFields,
    synced_at: now,
    raw_data: apiOrder,
  };
  if (marketplaceTrackingNumber) updateData.marketplace_tracking_number = marketplaceTrackingNumber;

  const tsFields = ['draft_time', 'pending_time', 'confirmed_time', 'paid_time', 'shipped_time', 'completed_time', 'canceled_time'];
  for (const field of tsFields) {
    if (apiOrder[field]) {
      updateData[field] = apiOrder[field];
    }
  }
  if (apiOrder.gross_revenue != null) updateData.gross_revenue = apiOrder.gross_revenue;
  if (apiOrder.net_revenue != null) updateData.net_revenue = apiOrder.net_revenue;
  if (apiOrder.shipping_cost != null) updateData.shipping_cost = apiOrder.shipping_cost;
  if (apiOrder.unique_code_discount != null) updateData.unique_code_discount = apiOrder.unique_code_discount;
  if (parsedHeaderFinancials.shippingDiscountPresent) updateData.shipping_discount = parsedHeaderFinancials.shippingDiscount;
  if (parsedHeaderFinancials.discountCodeDiscountPresent) updateData.discount_code_discount = parsedHeaderFinancials.discountCodeDiscount;

  await updateSyncHeader(context, dbOrder, updateData);

  if (!lightweight && (newStatus === 'shipped' || newStatus === 'completed')) {
    await enrichLines();
  }

  if (!skipWarehouseReconcile) {
    warehouseResult = await reconcileScalevOrderWarehouse(
      dbOrder.order_id,
      dbOrder.id,
      workspaceId,
    );
  }

  details.push({
    order_id: dbOrder.order_id,
    store_name: dbOrder.store_name,
    business_code: dbOrder.business_code,
    old_status: dbOrder.status,
    new_status: newStatus,
    ...(warehouseResult ? { warehouse_action: warehouseResult.action } : {}),
    ...(warehouseResult && warehouseResult.reversed > 0 ? { warehouse_reversed: warehouseResult.reversed } : {}),
    ...(warehouseResult && warehouseResult.deducted > 0 ? { warehouse_deducted: warehouseResult.deducted } : {}),
  });

  return 'updated';
}
