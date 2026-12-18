import { getServiceSupabase } from '@/lib/scalev-webhook/database';
import { NextResponse } from 'next/server';
import { buildOrderSourceClassFields } from '@/lib/scalev-webhook/stores';
import { extractMarketplaceTrackingFromWebhookData } from '@/lib/marketplace-tracking';
import { lookupOrderForBusinessConnector } from '@/lib/scalev-webhook/lookup';
import { parseScalevHeaderFinancialFields } from '@/lib/scalev-header-financials';
import {
  buildMarketplaceAuthoritativeUpdateBase,
  maybeQuarantineMarketplaceWebhook,
  shouldFallbackMissingMarketplaceOrder,
} from '@/lib/scalev-webhook/marketplace';
import { handleOrderUpdated } from '@/lib/scalev-webhook/order-upsert';
import { isMarketplaceAuthoritativeSource, num, ts } from '@/lib/scalev-webhook/fields';
import { reconcileScalevOrderWarehouseBestEffort } from '@/lib/scalev-webhook/warehouse';

// ── Handle order.payment_status_changed: update payment-related fields ──
export async function handlePaymentStatusChanged(
  data: any,
  businessCode: string,
  businessId: number,
  workspaceId: string,
) {
  const svc = getServiceSupabase();

  const orderId = data.order_id;
  if (!orderId) {
    return NextResponse.json({ ok: true, skipped: true, reason: 'no_order_id' });
  }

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
    columns: 'id, order_id, status, source, scalev_id, store_name, platform, external_id, financial_entity, raw_data',
    sourceClassFields: preliminarySourceClassFields,
  });

  const sourceClassFields = await buildOrderSourceClassFields({
    data,
    existing,
    businessId,
  });
  const parsedHeaderFinancials = parseScalevHeaderFinancialFields(data);
  const quarantineResponse = await maybeQuarantineMarketplaceWebhook({
    svc,
    eventType: 'order.payment_status_changed',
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
    console.error(`[scalev-webhook][${businessCode}] payment_status_changed lookup error for ${orderId}:`, lookupErr.message);
    return NextResponse.json({ error: 'DB lookup failed' }, { status: 500 });
  }

  if (!existing) {
    if (shouldFallbackMissingMarketplaceOrder(sourceClassFields)) {
      console.log(`[scalev-webhook][${businessCode}] payment_status_changed: ${orderId} not found, retrying via order.updated fallback`);
      return handleOrderUpdated(
        data,
        businessCode,
        businessId,
        workspaceId,
        'PPN',
      );
    }
    console.log(`[scalev-webhook][${businessCode}] payment_status_changed: ${orderId} not found, skipping`);
    return NextResponse.json({ ok: true, skipped: true, reason: 'order_not_found' });
  }

  const updateData: Record<string, any> = isMarketplaceAuthoritativeSource(existing.source)
    ? buildMarketplaceAuthoritativeUpdateBase({
        existing,
        orderId,
        data,
        businessCode,
        trackingNumber,
        sourceClassFields,
      })
    : {
        business_code: businessCode,
        ...sourceClassFields,
        synced_at: new Date().toISOString(),
      };
  if (trackingNumber) updateData.marketplace_tracking_number = trackingNumber;

  if (data.payment_method) updateData.payment_method = data.payment_method;
  if (data.status) updateData.status = data.status;
  if (data.paid_time && !isMarketplaceAuthoritativeSource(existing.source)) updateData.paid_time = ts(data.paid_time);
  if (data.gross_revenue != null) updateData.gross_revenue = num(data.gross_revenue);
  if (data.net_revenue != null) updateData.net_revenue = num(data.net_revenue);
  if (data.shipping_cost != null) updateData.shipping_cost = num(data.shipping_cost);
  if (data.unique_code_discount != null) updateData.unique_code_discount = num(data.unique_code_discount);
  if (parsedHeaderFinancials.shippingDiscountPresent) updateData.shipping_discount = parsedHeaderFinancials.shippingDiscount;
  if (parsedHeaderFinancials.discountCodeDiscountPresent) updateData.discount_code_discount = parsedHeaderFinancials.discountCodeDiscount;

  const { data: savedOrder, error: updateErr } = await svc
    .from('scalev_orders')
    .update(updateData)
    .eq('id', existing.id)
    .eq('workspace_id', workspaceId)
    .select('id, order_id').single();

  if (updateErr || !savedOrder) {
    console.error(`[scalev-webhook][${businessCode}] payment_status_changed update error for ${orderId}:`, updateErr?.message);
    return NextResponse.json({ error: 'DB update failed' }, { status: 500 });
  }

  const warehouseResult = data.status
    ? await reconcileScalevOrderWarehouseBestEffort(
        savedOrder,
        workspaceId,
      )
    : null;

  // Log
  await svc.from('scalev_sync_log').insert({
    workspace_id: workspaceId,
    status: 'success',
    sync_type: 'webhook_payment_changed',
    business_code: businessCode,
    orders_fetched: 1,
    orders_updated: 1,
    orders_inserted: 0,
    error_message: null,
    completed_at: new Date().toISOString(),
  });

  console.log(`[scalev-webhook][${businessCode}] payment_status_changed: ${orderId} payment updated`);

  return NextResponse.json({
    ok: true,
    order_id: orderId,
    business_code: businessCode,
    action: 'payment_status_changed',
    ...(warehouseResult ? { warehouse_action: warehouseResult.action } : {}),
  });
}

// ── Handle order.e_payment_created: record e-payment info on order ──
export async function handleEPaymentCreated(
  data: any,
  businessCode: string,
  businessId: number,
  workspaceId: string,
) {
  const svc = getServiceSupabase();

  const orderId = data.order_id;
  if (!orderId) {
    return NextResponse.json({ ok: true, skipped: true, reason: 'no_order_id' });
  }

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
    columns: 'id, order_id, source, scalev_id, store_name, platform, external_id, financial_entity, raw_data',
    sourceClassFields: preliminarySourceClassFields,
  });

  const sourceClassFields = await buildOrderSourceClassFields({
    data,
    existing,
    businessId,
  });
  const parsedHeaderFinancials = parseScalevHeaderFinancialFields(data);
  const quarantineResponse = await maybeQuarantineMarketplaceWebhook({
    svc,
    eventType: 'order.e_payment_created',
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
    console.error(`[scalev-webhook][${businessCode}] e_payment_created lookup error for ${orderId}:`, lookupErr.message);
    return NextResponse.json({ error: 'DB lookup failed' }, { status: 500 });
  }

  if (!existing) {
    if (shouldFallbackMissingMarketplaceOrder(sourceClassFields)) {
      console.log(`[scalev-webhook][${businessCode}] e_payment_created: ${orderId} not found, retrying via order.updated fallback`);
      return handleOrderUpdated(
        data,
        businessCode,
        businessId,
        workspaceId,
        'PPN',
      );
    }
    console.log(`[scalev-webhook][${businessCode}] e_payment_created: ${orderId} not found, skipping`);
    return NextResponse.json({ ok: true, skipped: true, reason: 'order_not_found' });
  }

  const updateData: Record<string, any> = isMarketplaceAuthoritativeSource(existing.source)
    ? buildMarketplaceAuthoritativeUpdateBase({
        existing,
        orderId,
        data,
        businessCode,
        trackingNumber,
        sourceClassFields,
      })
    : {
        business_code: businessCode,
        ...sourceClassFields,
        synced_at: new Date().toISOString(),
      };
  if (trackingNumber) updateData.marketplace_tracking_number = trackingNumber;

  if (data.payment_method) updateData.payment_method = data.payment_method;
  if (data.financial_entity) {
    updateData.financial_entity = data.financial_entity?.name || data.financial_entity?.code || data.financial_entity;
  }
  if (data.gross_revenue != null) updateData.gross_revenue = num(data.gross_revenue);
  if (data.net_revenue != null) updateData.net_revenue = num(data.net_revenue);
  if (data.shipping_cost != null) updateData.shipping_cost = num(data.shipping_cost);
  if (data.unique_code_discount != null) updateData.unique_code_discount = num(data.unique_code_discount);
  if (parsedHeaderFinancials.shippingDiscountPresent) updateData.shipping_discount = parsedHeaderFinancials.shippingDiscount;
  if (parsedHeaderFinancials.discountCodeDiscountPresent) updateData.discount_code_discount = parsedHeaderFinancials.discountCodeDiscount;

  const { error: updateErr } = await svc
    .from('scalev_orders')
    .update(updateData)
    .eq('id', existing.id)
    .eq('workspace_id', workspaceId);

  if (updateErr) {
    console.error(`[scalev-webhook][${businessCode}] e_payment_created update error for ${orderId}:`, updateErr.message);
    return NextResponse.json({ error: 'DB update failed' }, { status: 500 });
  }

  // Log
  await svc.from('scalev_sync_log').insert({
    workspace_id: workspaceId,
    status: 'success',
    sync_type: 'webhook_epayment',
    business_code: businessCode,
    orders_fetched: 1,
    orders_updated: 1,
    orders_inserted: 0,
    error_message: null,
    completed_at: new Date().toISOString(),
  });

  console.log(`[scalev-webhook][${businessCode}] e_payment_created: ${orderId} e-payment recorded`);

  return NextResponse.json({ ok: true, order_id: orderId, business_code: businessCode, action: 'e_payment_created' });
}
