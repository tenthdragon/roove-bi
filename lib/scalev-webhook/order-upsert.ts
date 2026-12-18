import { NextResponse } from 'next/server';
import { getServiceSupabase } from '@/lib/scalev-webhook/database';
import { autoRegisterStore, buildOrderSourceClassFields, deriveChannelWithDbLookup } from '@/lib/scalev-webhook/stores';
import { extractMarketplaceTrackingFromWebhookData } from '@/lib/marketplace-tracking';
import { lookupOrderForBusinessConnector } from '@/lib/scalev-webhook/lookup';
import { buildMarketplaceAuthoritativeUpdateBase, maybeQuarantineMarketplaceWebhook } from '@/lib/scalev-webhook/marketplace';
import { resolveWarehouseOrderContext } from '@/lib/warehouse-order-context';
import { parseScalevHeaderFinancialFields } from '@/lib/scalev-header-financials';
import { derivePlatformFromStore } from '@/lib/scalev-webhook/enrichment';
import {
  applyWebhookTimestampsToUpdate,
  extractWebhookScalevId,
  isMarketplaceAuthoritativeSource,
  num,
  ts,
} from '@/lib/scalev-webhook/fields';
import { buildEnrichedLines, persistWebhookOrderLines } from '@/lib/scalev-webhook/lines';
import { reconcileScalevOrderWarehouseBestEffort } from '@/lib/scalev-webhook/warehouse';

// ── Handle order.created: insert new order into scalev_orders ──
export async function handleOrderCreated(
  data: any,
  businessCode: string,
  businessId: number,
  workspaceId: string,
  taxRateName = 'PPN',
): Promise<NextResponse> {
  const svc = getServiceSupabase();

  const orderId = data.order_id;
  if (!orderId) {
    return NextResponse.json({ ok: true, skipped: true, reason: 'no_order_id' });
  }

  const sourceClassFields = await buildOrderSourceClassFields({
    data,
    businessId,
    source: 'webhook',
  });
  const trackingNumber = extractMarketplaceTrackingFromWebhookData(data);

  // Check if order already exists
  const { data: existing, error: lookupErr } = await lookupOrderForBusinessConnector(svc, {
    orderId,
    businessCode,
    workspaceId,
    externalId: data.external_id,
    trackingNumber,
    storeName: data.store?.name || data.store_name || null,
    columns: 'id, business_code, order_id, external_id, source, scalev_id',
    sourceClassFields,
  });

  const quarantineResponse = await maybeQuarantineMarketplaceWebhook({
    svc,
    eventType: 'order.created',
    workspaceId,
    businessId,
    businessCode,
    data,
    trackingNumber,
    lookupError: lookupErr,
    sourceClassFields,
    existing,
  });

  if (quarantineResponse) {
    return quarantineResponse;
  }

  if (lookupErr) {
    console.error(`[scalev-webhook][${businessCode}] order.created lookup error for ${orderId}:`, lookupErr.message);
    return NextResponse.json({ error: 'DB lookup failed' }, { status: 500 });
  }

  if (existing) {
    console.log(`[scalev-webhook][${businessCode}] order.created: ${orderId} already exists, treating as upsert`);
    return handleOrderUpdated(
      data,
      businessCode,
      businessId,
      workspaceId,
      taxRateName,
    );
  }

  // Extract customer info from destination_address
  const dest = data.destination_address || {};
  const storeName = data.store?.name || null;
  const financialEntity = data.financial_entity?.name || data.financial_entity?.code || null;
  const warehouseOrderContext = await resolveWarehouseOrderContext(
    svc,
    data,
    businessCode,
    workspaceId,
  );
  const parsedHeaderFinancials = parseScalevHeaderFinancialFields(data);

  // Build order row
  const derivedPlatform = derivePlatformFromStore(storeName || '', data.external_id, data);
  const orderRow: Record<string, any> = {
    workspace_id: workspaceId,
    scalev_id: extractWebhookScalevId(data),
    order_id: orderId,
    external_id: data.external_id || null,
    marketplace_tracking_number: trackingNumber,
    customer_type: null,
    status: data.status || 'pending',
    platform: derivedPlatform,
    store_name: storeName,
    utm_source: null,
    financial_entity: financialEntity,
    payment_method: data.payment_method || null,
    unique_code_discount: num(data.unique_code_discount),
    is_purchase_fb: data.is_purchase_fb === true || data.is_purchase_fb === 'true' || !!(data.message_variables?.advertiser || '').trim(),
    is_purchase_tiktok: data.is_purchase_tiktok === true || data.is_purchase_tiktok === 'true',
    is_purchase_kwai: data.is_purchase_kwai === true || data.is_purchase_kwai === 'true',
    gross_revenue: num(data.gross_revenue),
    net_revenue: num(data.net_revenue),
    shipping_cost: num(data.shipping_cost),
    shipping_discount: parsedHeaderFinancials.shippingDiscountPresent ? parsedHeaderFinancials.shippingDiscount : null,
    discount_code_discount: parsedHeaderFinancials.discountCodeDiscountPresent ? parsedHeaderFinancials.discountCodeDiscount : null,
    total_quantity: data.total_quantity || 0,
    customer_name: dest.name || null,
    customer_phone: dest.phone || null,
    customer_email: dest.email || null,
    province: dest.province || null,
    city: dest.city || null,
    subdistrict: dest.subdistrict || null,
    handler: null,
    draft_time: ts(data.draft_time),
    pending_time: ts(data.pending_time),
    confirmed_time: ts(data.confirmed_time),
    paid_time: ts(data.paid_time),
    shipped_time: ts(data.shipped_time),
    completed_time: ts(data.completed_time),
    canceled_time: ts(data.canceled_time),
    source: 'webhook',
    business_code: businessCode,
    business_name_raw: warehouseOrderContext.businessNameRaw,
    origin_business_name_raw: warehouseOrderContext.originBusinessNameRaw,
    origin_raw: warehouseOrderContext.originRaw,
    seller_business_code: warehouseOrderContext.sellerBusinessCode,
    origin_operator_business_code: warehouseOrderContext.originOperatorBusinessCode,
    origin_registry_id: warehouseOrderContext.originRegistryId,
    ...sourceClassFields,
    raw_data: data,
    synced_at: new Date().toISOString(),
  };

  // Insert order
  const { data: inserted, error: insertErr } = await svc
    .from('scalev_orders')
    .insert(orderRow)
    .select('id, order_id')
    .single();

  if (insertErr) {
    console.error(`[scalev-webhook][${businessCode}] order.created insert error for ${orderId}:`, insertErr.message);
    return NextResponse.json({ error: 'DB insert failed' }, { status: 500 });
  }

  // Auto-register unknown store
  await autoRegisterStore(
    storeName || '',
    businessCode,
    businessId,
    workspaceId,
  );

  // Insert enriched order lines (with financial data) if present
  if (inserted) {
    const lines = await buildEnrichedLines(
      orderId,
      inserted.id,
      data,
      businessId,
      workspaceId,
      taxRateName,
      warehouseOrderContext.businessDirectoryRows,
    );
    if (lines.length > 0) {
      await persistWebhookOrderLines({
        svc,
        workspaceId,
        businessCode,
        syncType: 'webhook_created_lines',
        orderId,
        dbOrderId: inserted.id,
        lines,
      });
    }
  }

  const warehouseResult = inserted
    ? await reconcileScalevOrderWarehouseBestEffort(
        inserted,
        workspaceId,
      )
    : null;

  // Log
  await svc.from('scalev_sync_log').insert({
    workspace_id: workspaceId,
    status: 'success',
    sync_type: 'webhook_created',
    business_code: businessCode,
    orders_fetched: 1,
    orders_updated: 0,
    orders_inserted: 1,
    error_message: null,
    completed_at: new Date().toISOString(),
  });

  console.log(`[scalev-webhook][${businessCode}] order.created: ${orderId} inserted successfully`);

  return NextResponse.json({
    ok: true,
    order_id: orderId,
    business_code: businessCode,
    action: 'created',
    ...(warehouseResult ? { warehouse_action: warehouseResult.action } : {}),
  });
}

// ── Handle order.updated: full update of order data ──
export async function handleOrderUpdated(
  data: any,
  businessCode: string,
  businessId: number,
  workspaceId: string,
  taxRateName = 'PPN',
): Promise<NextResponse> {
  const svc = getServiceSupabase();

  const orderId = data.order_id;
  if (!orderId) {
    return NextResponse.json({ ok: true, skipped: true, reason: 'no_order_id' });
  }

  // Lookup existing order
  const preliminarySourceClassFields = await buildOrderSourceClassFields({
    data,
    businessId,
    source: 'webhook',
  });
  const trackingNumber = extractMarketplaceTrackingFromWebhookData(data);

  const { data: existing, error: lookupErr } = await lookupOrderForBusinessConnector(svc, {
    orderId,
    businessCode,
    workspaceId,
    externalId: data.external_id,
    trackingNumber,
    storeName: data.store?.name || data.store_name || null,
    columns: 'id, order_id, status, source, scalev_id, store_name, platform, external_id, financial_entity, is_purchase_fb, is_purchase_tiktok, is_purchase_kwai, raw_data',
    sourceClassFields: preliminarySourceClassFields,
  });

  if (!existing) {
    const sourceClassFields = await buildOrderSourceClassFields({
      data,
      existing,
      businessId,
    });
    const quarantineResponse = await maybeQuarantineMarketplaceWebhook({
      svc,
      eventType: 'order.updated',
      workspaceId,
      businessId,
      businessCode,
      data,
      trackingNumber,
      lookupError: lookupErr,
      sourceClassFields,
      existing,
    });

    if (quarantineResponse) {
      return quarantineResponse;
    }

    if (lookupErr) {
      console.error(`[scalev-webhook][${businessCode}] order.updated lookup error for ${orderId}:`, lookupErr.message);
      return NextResponse.json({ error: 'DB lookup failed' }, { status: 500 });
    }

    // Order not in DB yet — treat as create
    console.log(`[scalev-webhook][${businessCode}] order.updated: ${orderId} not found, treating as create`);
    return handleOrderCreated(
      data,
      businessCode,
      businessId,
      workspaceId,
      taxRateName,
    );
  }

  // Build update with all available fields
  const dest = data.destination_address || {};
  const storeName = data.store?.name || null;
  const financialEntity = data.financial_entity?.name || data.financial_entity?.code || null;
  const warehouseOrderContext = await resolveWarehouseOrderContext(
    svc,
    data,
    businessCode,
    workspaceId,
  );
  const sourceClassFields = await buildOrderSourceClassFields({
    data,
    existing,
    businessId,
  });
  const parsedHeaderFinancials = parseScalevHeaderFinancialFields(data);
  const quarantineResponse = await maybeQuarantineMarketplaceWebhook({
    svc,
    eventType: 'order.updated',
    workspaceId,
    businessId,
    businessCode,
    data,
    trackingNumber,
    lookupError: lookupErr,
    sourceClassFields,
    existing,
  });

  if (quarantineResponse) {
    return quarantineResponse;
  }

  if (lookupErr) {
    console.error(`[scalev-webhook][${businessCode}] order.updated lookup error for ${orderId}:`, lookupErr.message);
    return NextResponse.json({ error: 'DB lookup failed' }, { status: 500 });
  }

  if (isMarketplaceAuthoritativeSource(existing.source)) {
    const updateData = buildMarketplaceAuthoritativeUpdateBase({
      existing,
      orderId,
      data,
      businessCode,
      trackingNumber,
      sourceClassFields,
    });

    if (data.status) updateData.status = data.status;
    if (data.payment_method) updateData.payment_method = data.payment_method;
    if (financialEntity) updateData.financial_entity = financialEntity;
    if (data.gross_revenue != null) updateData.gross_revenue = num(data.gross_revenue);
    if (data.net_revenue != null) updateData.net_revenue = num(data.net_revenue);
    if (data.shipping_cost != null) updateData.shipping_cost = num(data.shipping_cost);
    if (data.total_quantity != null) updateData.total_quantity = data.total_quantity;
    if (data.unique_code_discount != null) updateData.unique_code_discount = num(data.unique_code_discount);
    if (parsedHeaderFinancials.shippingDiscountPresent) updateData.shipping_discount = parsedHeaderFinancials.shippingDiscount;
    if (parsedHeaderFinancials.discountCodeDiscountPresent) updateData.discount_code_discount = parsedHeaderFinancials.discountCodeDiscount;
    applyWebhookTimestampsToUpdate(updateData, data, {
      preserveMarketplaceAuthoritativeTimeline: true,
    });

    const { data: savedOrder, error: updateErr } = await svc
      .from('scalev_orders')
      .update(updateData)
      .eq('id', existing.id)
      .eq('workspace_id', workspaceId)
      .select('id, order_id').single();

    if (updateErr || !savedOrder) {
      console.error(`[scalev-webhook][${businessCode}] order.updated marketplace update error for ${orderId}:`, updateErr?.message);
      return NextResponse.json({ error: 'DB update failed' }, { status: 500 });
    }

    const warehouseResult = await reconcileScalevOrderWarehouseBestEffort(
      savedOrder,
      workspaceId,
    );

    await svc.from('scalev_sync_log').insert({
      workspace_id: workspaceId,
      status: 'success',
      sync_type: 'webhook_updated',
      business_code: businessCode,
      orders_fetched: 1,
      orders_updated: 1,
      orders_inserted: 0,
      error_message: null,
      completed_at: new Date().toISOString(),
    });

    console.log(`[scalev-webhook][${businessCode}] order.updated: ${orderId} applied as marketplace authoritative update`);

    return NextResponse.json({
      ok: true,
      order_id: orderId,
      business_code: businessCode,
      action: 'updated_marketplace_authoritative',
      warehouse_action: warehouseResult.action,
      ...(warehouseResult.reversed > 0 && { warehouse_reversed: warehouseResult.reversed }),
      ...(warehouseResult.deducted > 0 && { warehouse_deducted: warehouseResult.deducted }),
    });
  }

  const updateData: Record<string, any> = {
    synced_at: new Date().toISOString(),
    business_code: businessCode,
    business_name_raw: warehouseOrderContext.businessNameRaw,
    origin_business_name_raw: warehouseOrderContext.originBusinessNameRaw,
    origin_raw: warehouseOrderContext.originRaw,
    seller_business_code: warehouseOrderContext.sellerBusinessCode,
    origin_operator_business_code: warehouseOrderContext.originOperatorBusinessCode,
    origin_registry_id: warehouseOrderContext.originRegistryId,
    ...sourceClassFields,
    raw_data: data,
  };
  if (trackingNumber) updateData.marketplace_tracking_number = trackingNumber;
  const webhookScalevId = extractWebhookScalevId(data);
  if (webhookScalevId) updateData.scalev_id = webhookScalevId;

  if (existing.order_id !== orderId) updateData.order_id = orderId;
  if (data.status) updateData.status = data.status;
  if (data.external_id) updateData.external_id = data.external_id;
  if (storeName) updateData.store_name = storeName;
  if (financialEntity) updateData.financial_entity = financialEntity;
  if (data.payment_method) updateData.payment_method = data.payment_method;
  if (data.gross_revenue != null) updateData.gross_revenue = num(data.gross_revenue);
  if (data.net_revenue != null) updateData.net_revenue = num(data.net_revenue);
  if (data.shipping_cost != null) updateData.shipping_cost = num(data.shipping_cost);
  if (data.total_quantity != null) updateData.total_quantity = data.total_quantity;
  if (data.unique_code_discount != null) updateData.unique_code_discount = num(data.unique_code_discount);
  if (parsedHeaderFinancials.shippingDiscountPresent) updateData.shipping_discount = parsedHeaderFinancials.shippingDiscount;
  if (parsedHeaderFinancials.discountCodeDiscountPresent) updateData.discount_code_discount = parsedHeaderFinancials.discountCodeDiscount;
  // Derive platform from store name if not already set
  if (storeName) updateData.platform = derivePlatformFromStore(storeName, data.external_id, data);
  // Update purchase flags from webhook data (only if explicitly sent).
  // Don't use advertiser fallback here — CSV may have already set is_purchase_fb.
  // Advertiser-based derivation only happens in handleOrderCreated (new orders).
  if (data.is_purchase_fb != null) {
    updateData.is_purchase_fb = data.is_purchase_fb === true || data.is_purchase_fb === 'true';
  }
  if (data.is_purchase_tiktok != null) updateData.is_purchase_tiktok = data.is_purchase_tiktok === true || data.is_purchase_tiktok === 'true';
  if (data.is_purchase_kwai != null) updateData.is_purchase_kwai = data.is_purchase_kwai === true || data.is_purchase_kwai === 'true';

  // Customer info (don't overwrite if source is ops_upload — ops is source of truth for customer)
  if (existing.source !== 'ops_upload' && existing.source !== 'marketplace_api_upload') {
    if (dest.name) updateData.customer_name = dest.name;
    if (dest.phone) updateData.customer_phone = dest.phone;
    if (dest.email) updateData.customer_email = dest.email;
  }
  if (dest.province) updateData.province = dest.province;
  if (dest.city) updateData.city = dest.city;
  if (dest.subdistrict) updateData.subdistrict = dest.subdistrict;

  // Timestamps
  applyWebhookTimestampsToUpdate(updateData, data);

  const { data: savedOrder, error: updateErr } = await svc
    .from('scalev_orders')
    .update(updateData)
    .eq('id', existing.id)
    .eq('workspace_id', workspaceId)
    .select('id, order_id').single();

  if (updateErr || !savedOrder) {
    console.error(`[scalev-webhook][${businessCode}] order.updated update error for ${orderId}:`, updateErr?.message);
    return NextResponse.json({ error: 'DB update failed' }, { status: 500 });
  }

  // Replace order lines with enriched data (including financial fields)
  if (data.orderlines && Array.isArray(data.orderlines) && data.orderlines.length > 0) {
    const lines = await buildEnrichedLines(
      orderId,
      existing.id,
      data,
      businessId,
      workspaceId,
      taxRateName,
      warehouseOrderContext.businessDirectoryRows,
    );
    if (lines.length > 0) {
      await persistWebhookOrderLines({
        svc,
        workspaceId,
        businessCode,
        syncType: 'webhook_updated_lines',
        orderId,
        dbOrderId: existing.id,
        lines,
        replaceExisting: true,
      });
    }
  } else if (data.is_purchase_fb != null || data.is_purchase_tiktok != null) {
    // Orderlines weren't replaced but purchase flags may have changed.
    // Re-derive sales_channel on existing lines to prevent misclassification
    // (e.g. is_purchase_fb changed from true→false but lines still say 'Scalev Ads').
    const { data: updatedOrder } = await svc
      .from('scalev_orders')
      .select('id, store_name, external_id, is_purchase_fb, is_purchase_tiktok, is_purchase_kwai, raw_data')
      .eq('id', existing.id)
      .eq('workspace_id', workspaceId)
      .single();

    if (updatedOrder) {
      const correctChannel = await deriveChannelWithDbLookup({
        store: { name: updatedOrder.store_name },
        external_id: updatedOrder.external_id,
        is_purchase_fb: updatedOrder.is_purchase_fb,
        is_purchase_tiktok: updatedOrder.is_purchase_tiktok,
        is_purchase_kwai: updatedOrder.is_purchase_kwai,
        financial_entity: updatedOrder.raw_data?.financial_entity,
        reseller_product_price: updatedOrder.raw_data?.reseller_product_price,
        message_variables: updatedOrder.raw_data?.message_variables,
      }, businessId);

      const { error: channelErr } = await svc
        .from('scalev_order_lines')
        .update({
          sales_channel: correctChannel,
          is_purchase_fb: updatedOrder.is_purchase_fb,
          is_purchase_tiktok: updatedOrder.is_purchase_tiktok,
          is_purchase_kwai: updatedOrder.is_purchase_kwai,
        })
        .eq('workspace_id', workspaceId)
        .eq('scalev_order_id', existing.id);

      if (channelErr) {
        console.warn(`[scalev-webhook][${businessCode}] order.updated: channel re-derive failed for ${orderId}:`, channelErr.message);
      } else {
        console.log(`[scalev-webhook][${businessCode}] order.updated: ${orderId} lines sales_channel re-derived → ${correctChannel}`);
      }
    }
  }

  const warehouseResult = await reconcileScalevOrderWarehouseBestEffort(
    savedOrder,
    workspaceId,
  );

  // Log
  await svc.from('scalev_sync_log').insert({
    workspace_id: workspaceId,
    status: 'success',
    sync_type: 'webhook_updated',
    business_code: businessCode,
    orders_fetched: 1,
    orders_updated: 1,
    orders_inserted: 0,
    error_message: null,
    completed_at: new Date().toISOString(),
  });

  console.log(`[scalev-webhook][${businessCode}] order.updated: ${orderId} updated successfully`);

  return NextResponse.json({
    ok: true,
    order_id: orderId,
    business_code: businessCode,
    action: 'updated',
    warehouse_action: warehouseResult.action,
    ...(warehouseResult.reversed > 0 && { warehouse_reversed: warehouseResult.reversed }),
    ...(warehouseResult.deducted > 0 && { warehouse_deducted: warehouseResult.deducted }),
  });
}
