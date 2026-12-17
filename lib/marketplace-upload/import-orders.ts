import { assertLazadaSingleItem } from '../marketplace-lazada-identity';
import { hasShopeeBuyerCharge } from '../marketplace-shopee-amounts';
import { describeUnknownError } from './errors';
import { createServiceSupabase } from '../service-supabase';
import { aggregateCanonicalLines } from './lines';
import {
  loadImportContext,
  resolveOrderBusinessAndStore,
  resolveFromExistingAuthoritativeOrder,
} from './matching';
import { maybePersistResolvedStore, upsertLocalMarketplaceOrder } from './save';
import { buildScalevPayload, createScalevOrder } from './scalev';
import { MARKETPLACE_API_SYNC_TYPE } from './settings';
import type {
  SingleMarketplaceOrderImportResult,
  IntakeOrderCreateRow,
  IntakeLineCreateRow,
  CanonicalOrder,
  CanonicalLine,
  ImportContext,
  BusinessRow,
  ResolvedStore,
  ResolvedLine,
  ScalevCreateResponse,
  ImportResult,
  ImportStats,
} from './types';
import { cleanText, parseWeightGrams, normalizePhone, shouldSkipOrderStatus } from './values';
import { parseMarketplaceWorkbook } from './workbook';

export async function importSingleMarketplaceOrderFromWorkbook(input: {
  workspaceId: string;
  file: File;
  externalId: string;
  uploadedBy: string | null;
  filenameOverride?: string | null;
}): Promise<SingleMarketplaceOrderImportResult> {
  const svc = createServiceSupabase();
  const targetExternalId = cleanText(input.externalId);
  if (!targetExternalId) {
    throw new Error('externalId wajib diisi.');
  }

  const parsed = await parseMarketplaceWorkbook(input.file);
  const order = parsed.orders.find((candidate) => candidate.externalId === targetExternalId);
  if (!order) {
    throw new Error(`Order ${targetExternalId} tidak ditemukan di workbook.`);
  }

  if (order.platform === 'lazada') assertLazadaSingleItem(order.externalId, order.lines);
  const context = await loadImportContext(svc, input.workspaceId, [order]);
  const resolved = await resolveOrderBusinessAndStore(context, order);
  await maybePersistResolvedStore(context, resolved.store);
  const built = await buildScalevPayload(context, resolved.business, resolved.store, order, resolved.resolvedLines);
  const created = await createScalevOrder(resolved.business.api_key, built.payload);
  const localState = await upsertLocalMarketplaceOrder(
    context,
    resolved.business,
    resolved.store,
    order,
    created,
    built.payload,
  );

  const responseData = created.data || created;
  await svc.from('scalev_sync_log').insert({
    workspace_id: input.workspaceId,
    status: 'success',
    sync_type: `${MARKETPLACE_API_SYNC_TYPE}_single`,
    business_code: resolved.business.business_code,
    orders_fetched: 1,
    orders_inserted: localState === 'inserted' ? 1 : 0,
    orders_updated: localState === 'updated' ? 1 : 0,
    uploaded_by: input.uploadedBy,
    filename: cleanText(input.filenameOverride) || input.file.name,
    error_message: null,
    completed_at: new Date().toISOString(),
  });

  return {
    externalId: targetExternalId,
    businessCode: resolved.business.business_code,
    storeName: resolved.store.row.store_name,
    localState,
    scalevOrderId: cleanText(responseData?.order_id),
    scalevId: cleanText(responseData?.id),
    responseStatus: cleanText(responseData?.status),
  };
}

function buildCanonicalOrderFromMarketplaceIntake(
  order: IntakeOrderCreateRow,
  lines: IntakeLineCreateRow[],
): CanonicalOrder {
  const rawMeta = (order.raw_meta || {}) as Record<string, string>;
  const normalizedLines: CanonicalLine[] = lines.map((line) => {
    const quantity = Math.max(Number(line.quantity || 0), 1);
    const unitPrice = Number(line.mp_price_after_discount || line.unit_price || 0);
    const lineSubtotal = Number(line.line_subtotal || 0) || (unitPrice * quantity);
    const rawWeight = parseWeightGrams((line.raw_row || {})['Total Berat']) || parseWeightGrams((line.raw_row || {})['Berat Produk']);
    const weightGrams = rawWeight || null;
    return {
      sku: cleanText(line.normalized_sku || line.mp_sku),
      productName: cleanText(line.mp_product_name) || 'Produk Marketplace',
      variation: cleanText(line.mp_variation),
      quantity,
      unitPrice,
      lineSubtotal,
      lineDiscount: Number(line.line_discount || 0),
      weightGrams,
      rawRow: line.raw_row || {},
    };
  });

  const totalWeightGrams = normalizedLines.reduce((sum, line) => sum + Number(line.weightGrams || 0), 0) || null;

  return {
    platform: 'shopee',
    externalId: cleanText(order.external_order_id) || '',
    status: cleanText(order.mp_order_status),
    substatus: cleanText(order.mp_cancel_return_status),
    paymentMethodLabel: cleanText(order.payment_method_label),
    createdAt: cleanText(order.mp_order_created_at),
    paidAt: cleanText(order.mp_payment_paid_at),
    rtsAt: cleanText(order.mp_ready_to_ship_at),
    shippedAt: null,
    deliveredAt: cleanText(order.mp_order_completed_at),
    canceledAt: null,
    trackingNumber: cleanText(order.tracking_number),
    shippingProvider: cleanText(order.shipping_provider),
    deliveryOption: cleanText(order.delivery_option),
    customerUsername: cleanText(order.mp_customer_username),
    customerName: cleanText(order.recipient_name) || cleanText(order.customer_label) || cleanText(order.mp_customer_username),
    customerPhone: normalizePhone(cleanText(order.mp_customer_phone)),
    customerEmail: null,
    postalCode: cleanText(order.mp_shipping_postal_code),
    country: 'Indonesia',
    province: cleanText(order.mp_shipping_province),
    city: cleanText(order.mp_shipping_city),
    district: cleanText(order.mp_shipping_district),
    village: null,
    address: cleanText(order.mp_shipping_address),
    addressNotes: cleanText(order.mp_buyer_note),
    rawAddress: cleanText(order.mp_raw_shipping_address),
    shippingCost: hasShopeeBuyerCharge(lines[0]?.raw_row)
      ? Number(order.mp_shipping_cost_buyer ?? 0)
      : Number(order.mp_shipping_cost_buyer || order.mp_estimated_shipping_cost || 0),
    orderAmount: Number(order.order_amount || 0),
    totalWeightGrams,
    lines: aggregateCanonicalLines(normalizedLines),
    rawMeta,
  };
}

export async function importSingleMarketplaceIntakeOrder(input: {
  workspaceId: string;
  intakeOrderId: number;
  uploadedBy: string | null;
  debug?: boolean;
  dryRun?: boolean;
}): Promise<SingleMarketplaceOrderImportResult> {
  const svc = createServiceSupabase();
  const intakeOrderId = Number(input.intakeOrderId || 0);
  if (!Number.isFinite(intakeOrderId) || intakeOrderId <= 0) {
    throw new Error('intakeOrderId tidak valid.');
  }

  const { data: orderRow, error: orderError } = await svc
    .from('marketplace_intake_orders')
    .select(`
      id,
      external_order_id,
      line_count,
      recipient_name,
      customer_label,
      tracking_number,
      payment_method_label,
      shipping_provider,
      delivery_option,
      order_amount,
      raw_meta,
      mp_order_status,
      mp_cancel_return_status,
      mp_order_created_at,
      mp_payment_paid_at,
      mp_ready_to_ship_at,
      mp_order_completed_at,
      mp_customer_username,
      mp_customer_phone,
      mp_shipping_address,
      mp_shipping_district,
      mp_shipping_city,
      mp_shipping_province,
      mp_shipping_postal_code,
      mp_raw_shipping_address,
      mp_buyer_note,
      mp_shipping_cost_buyer,
      mp_estimated_shipping_cost
    `)
    .eq('workspace_id', input.workspaceId)
    .eq('id', intakeOrderId)
    .single<IntakeOrderCreateRow>();
  if (orderError) throw orderError;

  let lineRes: any = await svc
    .from('marketplace_intake_order_lines')
    .select(`
      intake_order_id,
      normalized_sku,
      mp_sku,
      mp_product_name,
      mp_variation,
      quantity,
      unit_price,
      line_subtotal,
      line_discount,
      mp_price_after_discount,
      raw_row
    `)
    .eq('workspace_id', input.workspaceId)
    .eq('intake_order_id', intakeOrderId)
    .order('line_index', { ascending: true });
  if (lineRes.error && String(lineRes.error?.message || '').toLowerCase().includes('column')) {
    lineRes = await svc
      .from('marketplace_intake_order_lines')
      .select(`
        intake_order_id,
        mp_sku,
        mp_product_name,
        mp_variation,
        quantity,
        unit_price,
        line_subtotal,
        line_discount,
        mp_price_after_discount,
        raw_row
      `)
      .eq('workspace_id', input.workspaceId)
      .eq('intake_order_id', intakeOrderId)
      .order('line_index', { ascending: true });
  }
  const { data: lineRows, error: lineError } = lineRes;
  if (lineError) throw lineError;

  const storedLines = (lineRows || []) as IntakeLineCreateRow[];
  const lazadaNumber = storedLines[0]?.raw_row?.orderNumber;
  if (orderRow.raw_meta?.platform === 'lazada' || lazadaNumber) {
    assertLazadaSingleItem(lazadaNumber || orderRow.external_order_id, storedLines, orderRow.raw_meta?.orderItemIds, orderRow.line_count);
  }
  const canonicalOrder = buildCanonicalOrderFromMarketplaceIntake(
    orderRow as IntakeOrderCreateRow,
    storedLines,
  );
  if (input.debug) {
    console.log('[single-intake] canonical-order', JSON.stringify({
      intakeOrderId,
      externalId: canonicalOrder.externalId,
      platform: canonicalOrder.platform,
      lineCount: canonicalOrder.lines.length,
      shippingProvider: canonicalOrder.shippingProvider,
      orderAmount: canonicalOrder.orderAmount,
    }));
  }
  let context: ImportContext;
  try {
    context = await loadImportContext(svc, input.workspaceId, [canonicalOrder]);
  } catch (error) {
    throw new Error(`Load import context gagal untuk order ${canonicalOrder.externalId}: ${describeUnknownError(error)}`);
  }
  if (input.debug) {
    console.log('[single-intake] context-loaded', JSON.stringify({
      businessCount: context.businesses.length,
      existingOrderCount: context.existingByExternalId.size,
      productMappingCount: context.productMappings.length,
    }));
  }
  let resolved: { business: BusinessRow; store: ResolvedStore; resolvedLines: ResolvedLine[] };
  try {
    resolved = (await resolveFromExistingAuthoritativeOrder(context, canonicalOrder))
      || await resolveOrderBusinessAndStore(context, canonicalOrder);
  } catch (error) {
    throw new Error(`Resolve business/store gagal untuk order ${canonicalOrder.externalId}: ${describeUnknownError(error)}`);
  }
  if (input.debug) {
    console.log('[single-intake] resolved-store', JSON.stringify({
      businessCode: resolved.business.business_code,
      storeName: resolved.store.row.store_name,
      storeType: resolved.store.row.store_type,
      lineCount: resolved.resolvedLines.length,
    }));
  }
  await maybePersistResolvedStore(context, resolved.store);
  const built = await buildScalevPayload(context, resolved.business, resolved.store, canonicalOrder, resolved.resolvedLines);
  if (input.debug) {
    const orderVariants = Array.isArray((built.payload as any).ordervariants)
      ? (built.payload as any).ordervariants
      : [];
    const orderBundles = Array.isArray((built.payload as any).orderbundles)
      ? (built.payload as any).orderbundles
      : [];
    console.log('[single-intake] payload-summary', JSON.stringify({
      externalId: canonicalOrder.externalId,
      orderVariantCount: orderVariants.length,
      orderBundleCount: orderBundles.length,
      totalWeightGrams: built.totalWeightGrams,
      storeId: built.payload.store_id,
      courierCode: built.payload.courier_code,
    }));
  }
  if (input.dryRun) {
    return {
      externalId: canonicalOrder.externalId,
      businessCode: resolved.business.business_code,
      storeName: resolved.store.row.store_name,
      localState: context.existingByExternalId.has(canonicalOrder.externalId) ? 'updated' : 'inserted',
      scalevOrderId: null,
      scalevId: null,
      responseStatus: 'dry_run',
    };
  }
  let created: ScalevCreateResponse;
  try {
    created = await createScalevOrder(resolved.business.api_key, built.payload);
  } catch (error) {
    throw new Error(`ScaleV create gagal untuk order ${canonicalOrder.externalId}: ${describeUnknownError(error)}`);
  }
  if (input.debug) {
    const responseData = created.data || created;
    console.log('[single-intake] create-response', JSON.stringify({
      orderId: cleanText(responseData?.order_id),
      scalevId: cleanText(responseData?.id),
      status: cleanText(responseData?.status),
    }));
  }
  const localState = await upsertLocalMarketplaceOrder(
    context,
    resolved.business,
    resolved.store,
    canonicalOrder,
    created,
    built.payload,
  );

  const responseData = created.data || created;
  await svc.from('scalev_sync_log').insert({
    workspace_id: input.workspaceId,
    status: 'success',
    sync_type: `${MARKETPLACE_API_SYNC_TYPE}_single_intake`,
    business_code: resolved.business.business_code,
    orders_fetched: 1,
    orders_inserted: localState === 'inserted' ? 1 : 0,
    orders_updated: localState === 'updated' ? 1 : 0,
    uploaded_by: input.uploadedBy,
    filename: `marketplace_intake_order:${intakeOrderId}`,
    error_message: null,
    completed_at: new Date().toISOString(),
  });

  return {
    externalId: canonicalOrder.externalId,
    businessCode: resolved.business.business_code,
    storeName: resolved.store.row.store_name,
    localState,
    scalevOrderId: cleanText(responseData?.order_id),
    scalevId: cleanText(responseData?.id),
    responseStatus: cleanText(responseData?.status),
  };
}

export async function importMarketplaceWorkbook(input: {
  workspaceId: string;
  file: File;
  uploadedBy: string | null;
  filenameOverride?: string | null;
}): Promise<ImportResult> {
  const svc = createServiceSupabase();
  const filename = cleanText(input.filenameOverride) || input.file.name;
  const parsed = await parseMarketplaceWorkbook(input.file);
  const stats: ImportStats = {
    totalRows: parsed.rowCount,
    totalOrders: parsed.orders.length,
    newInserted: 0,
    updated: 0,
    errors: [],
    skipped: 0,
    lineItems: parsed.orders.reduce((sum, order) => sum + order.lines.length, 0),
    scalevCreated: 0,
    format: 'marketplace-api',
  };

  const importableOrders = parsed.orders.filter((order) => !shouldSkipOrderStatus(order.status));
  // Check the full selection before the first external submission.
  for (const order of importableOrders) {
    if (order.platform === 'lazada') assertLazadaSingleItem(order.externalId, order.lines);
  }
  const context = await loadImportContext(svc, input.workspaceId, importableOrders);
  const businessesTouched = new Set<string>();

  for (const order of importableOrders) {
    try {
      const existing = context.existingByExternalId.get(order.externalId);
      if (existing) {
        stats.updated++;
        continue;
      }

      const resolved = await resolveOrderBusinessAndStore(context, order);
      businessesTouched.add(resolved.business.business_code);
      await maybePersistResolvedStore(context, resolved.store);
      const built = await buildScalevPayload(context, resolved.business, resolved.store, order, resolved.resolvedLines);
      const created = await createScalevOrder(resolved.business.api_key, built.payload);
      stats.scalevCreated++;
      const localState = await upsertLocalMarketplaceOrder(
        context,
        resolved.business,
        resolved.store,
        order,
        created,
        built.payload,
      );
      if (localState === 'inserted') stats.newInserted++;
      else stats.updated++;
    } catch (error: any) {
      stats.errors.push(`${order.externalId}: ${error?.message || 'Unknown error'}`);
    }
  }

  stats.skipped = parsed.orders.length - importableOrders.length;

  await svc.from('scalev_sync_log').insert({
    workspace_id: input.workspaceId,
    status: stats.errors.length > 0 ? (stats.scalevCreated > 0 ? 'partial' : 'failed') : 'success',
    sync_type: MARKETPLACE_API_SYNC_TYPE,
    business_code: businessesTouched.size === 1 ? Array.from(businessesTouched)[0] : null,
    orders_fetched: stats.totalOrders,
    orders_inserted: stats.newInserted,
    orders_updated: stats.updated,
    uploaded_by: input.uploadedBy,
    filename,
    error_message: stats.errors.length > 0 ? stats.errors.slice(0, 10).join('; ') : null,
    completed_at: new Date().toISOString(),
  });

  return {
    success: true,
    filename,
    stats: {
      totalRows: stats.totalRows,
      totalOrders: stats.totalOrders,
      newInserted: stats.newInserted,
      updated: stats.updated,
      errors: stats.errors.length,
      errorDetails: stats.errors.slice(0, 10),
      skipped: stats.skipped,
      lineItems: stats.lineItems,
      scalevCreated: stats.scalevCreated,
      format: stats.format,
    },
    message: `Upload marketplace selesai. ${stats.scalevCreated} order berhasil dibuat di Scalev, ${stats.newInserted} order masuk ke app, ${stats.errors.length} error.`,
  };
}
