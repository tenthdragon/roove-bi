import { NextResponse } from 'next/server';
import { getServiceSupabase } from '@/lib/scalev-webhook/database';
import { buildOrderSourceClassFields, deriveChannelWithDbLookup } from '@/lib/scalev-webhook/stores';
import { extractMarketplaceTrackingFromWebhookData } from '@/lib/marketplace-tracking';
import { lookupOrderForBusinessConnector } from '@/lib/scalev-webhook/lookup';
import { parseScalevHeaderFinancialFields } from '@/lib/scalev-header-financials';
import { buildMarketplaceAuthoritativeUpdateBase, maybeQuarantineMarketplaceWebhook } from '@/lib/scalev-webhook/marketplace';
import { handleOrderUpdated } from '@/lib/scalev-webhook/order-upsert';
import {
  applyWebhookTimestampsToUpdate,
  extractWebhookScalevId,
  isMarketplaceAuthoritativeSource,
  num,
  txt,
} from '@/lib/scalev-webhook/fields';
import { reconcileScalevOrderWarehouseBestEffort } from '@/lib/scalev-webhook/warehouse';
import { buildEnrichedLines, persistWebhookOrderLines, selfHealMissingWebhookOrderLines } from '@/lib/scalev-webhook/lines';
import { resolveWarehouseOrderContext } from '@/lib/warehouse-order-context';
import { derivePlatformFromStore } from '@/lib/scalev-webhook/enrichment';

// ── Handle order.status_changed: update existing order ──
export async function handleStatusChanged(
  data: any,
  businessCode: string,
  businessId: number,
  workspaceId: string,
  taxRateName = 'PPN',
): Promise<NextResponse> {
  const svc = getServiceSupabase();

  const orderId = data.order_id;
  const newStatus = data.status;

  if (!orderId || !newStatus) {
    return NextResponse.json({ error: 'Missing order_id or status' }, { status: 400 });
  }

  const preliminarySourceClassFields = await buildOrderSourceClassFields({
    data,
    businessId,
    source: 'webhook',
  });
  const trackingNumber = extractMarketplaceTrackingFromWebhookData(data);

  // Lookup order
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

  const sourceClassFields = await buildOrderSourceClassFields({
    data,
    existing,
    businessId,
  });
  const parsedHeaderFinancials = parseScalevHeaderFinancialFields(data);
  const quarantineResponse = await maybeQuarantineMarketplaceWebhook({
    svc,
    eventType: 'order.status_changed',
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
    console.error(`[scalev-webhook][${businessCode}] status_changed lookup error for ${orderId}:`, lookupErr.message);
    return NextResponse.json({ error: 'DB lookup failed' }, { status: 500 });
  }

  if (!existing) {
    console.log(`[scalev-webhook][${businessCode}] status_changed: ${orderId} not found, retrying via order.updated fallback`);
    return handleOrderUpdated(
      data,
      businessCode,
      businessId,
      workspaceId,
      taxRateName,
    );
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
    updateData.status = newStatus;
    applyWebhookTimestampsToUpdate(updateData, data, {
      preserveMarketplaceAuthoritativeTimeline: true,
    });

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
      console.error(`[scalev-webhook][${businessCode}] status_changed marketplace update error for ${orderId}:`, updateErr?.message);
      return NextResponse.json({ error: 'DB update failed' }, { status: 500 });
    }

    const warehouseResult = await reconcileScalevOrderWarehouseBestEffort(
      savedOrder,
      workspaceId,
    );

    await svc.from('scalev_sync_log').insert({
      workspace_id: workspaceId,
      status: 'success',
      sync_type: 'webhook_status_changed',
      business_code: businessCode,
      orders_fetched: 1,
      orders_updated: 1,
      orders_inserted: 0,
      error_message: null,
      completed_at: new Date().toISOString(),
    });

    console.log(`[scalev-webhook][${businessCode}] status_changed: ${orderId} applied as marketplace authoritative update`);

    return NextResponse.json({
      ok: true,
      order_id: orderId,
      business_code: businessCode,
      action: 'status_changed_marketplace_authoritative',
      old_status: existing.status,
      new_status: newStatus,
      warehouse_action: warehouseResult.action,
      ...(warehouseResult.reversed > 0 && { warehouse_reversed: warehouseResult.reversed }),
      ...(warehouseResult.deducted > 0 && { warehouse_deducted: warehouseResult.deducted }),
    });
  }

  // Skip if status hasn't actually changed
  if (existing.status === newStatus) {
    const webhookScalevId = extractWebhookScalevId(data);
    if (webhookScalevId && webhookScalevId !== txt(existing.scalev_id)) {
      const { error: scalevIdError } = await svc
        .from('scalev_orders')
        .update({ scalev_id: webhookScalevId, synced_at: new Date().toISOString() })
        .eq('id', existing.id)
        .eq('workspace_id', workspaceId);
      if (scalevIdError) throw scalevIdError;
    }

    const repairedLines = await selfHealMissingWebhookOrderLines({
      svc,
      workspaceId,
      businessCode,
      businessId,
      taxRateName,
      orderId,
      existing,
      data,
      syncType: 'webhook_status_unchanged_lines',
    });
    const warehouseResult = await reconcileScalevOrderWarehouseBestEffort(
      existing,
      workspaceId,
    );
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: repairedLines > 0 ? 'status_unchanged_lines_repaired' : 'status_unchanged',
      ...(repairedLines > 0 ? { lines_repaired: repairedLines } : {}),
      ...(warehouseResult ? { warehouse_action: warehouseResult.action } : {}),
    });
  }

  // Build update
  const warehouseOrderContext = await resolveWarehouseOrderContext(
    svc,
    data,
    businessCode,
    workspaceId,
  );
  const updateData: Record<string, any> = {
    status: newStatus,
    business_code: businessCode,
    business_name_raw: warehouseOrderContext.businessNameRaw,
    origin_business_name_raw: warehouseOrderContext.originBusinessNameRaw,
    origin_raw: warehouseOrderContext.originRaw,
    seller_business_code: warehouseOrderContext.sellerBusinessCode,
    origin_operator_business_code: warehouseOrderContext.originOperatorBusinessCode,
    origin_registry_id: warehouseOrderContext.originRegistryId,
    ...sourceClassFields,
    synced_at: new Date().toISOString(),
  };
  if (trackingNumber) updateData.marketplace_tracking_number = trackingNumber;
  const webhookScalevId = extractWebhookScalevId(data);
  if (webhookScalevId) updateData.scalev_id = webhookScalevId;

  if (existing.order_id !== orderId) {
    updateData.order_id = orderId;
  }

  applyWebhookTimestampsToUpdate(updateData, data);

  if (data.gross_revenue != null) updateData.gross_revenue = num(data.gross_revenue);
  if (data.net_revenue != null) updateData.net_revenue = num(data.net_revenue);
  if (data.shipping_cost != null) updateData.shipping_cost = num(data.shipping_cost);
  if (data.unique_code_discount != null) updateData.unique_code_discount = num(data.unique_code_discount);
  if (parsedHeaderFinancials.shippingDiscountPresent) updateData.shipping_discount = parsedHeaderFinancials.shippingDiscount;
  if (parsedHeaderFinancials.discountCodeDiscountPresent) updateData.discount_code_discount = parsedHeaderFinancials.discountCodeDiscount;

  // Update order
  const { data: savedOrder, error: updateErr } = await svc
    .from('scalev_orders')
    .update(updateData)
    .eq('id', existing.id)
    .eq('workspace_id', workspaceId)
    .select('id, order_id').single();

  if (updateErr || !savedOrder) {
    console.error(`[scalev-webhook][${businessCode}] status_changed update error for ${orderId}:`, updateErr?.message);
    return NextResponse.json({ error: 'DB update failed' }, { status: 500 });
  }

  console.log(`[scalev-webhook][${businessCode}] status_changed: ${orderId} updated ${existing.status} → ${newStatus}`);

  // When order becomes shipped/completed, re-enrich lines that still have generic 'Marketplace' sales_channel
  if (newStatus === 'shipped' || newStatus === 'completed') {
    try {
      // Fetch current order data (with external_id and store_name)
      const { data: orderData } = await svc
        .from('scalev_orders')
        .select('id, external_id, store_name, is_purchase_fb, is_purchase_tiktok, is_purchase_kwai, raw_data')
        .eq('id', existing.id)
        .eq('workspace_id', workspaceId)
        .single();

      if (orderData) {
        // Check if any lines have generic 'Marketplace' channel
        const { data: genericLines } = await svc
          .from('scalev_order_lines')
          .select('id')
          .eq('workspace_id', workspaceId)
          .eq('scalev_order_id', existing.id)
          .eq('sales_channel', 'Marketplace');

        if (genericLines && genericLines.length > 0) {
          const platform = derivePlatformFromStore(orderData.store_name || '', orderData.external_id, orderData.raw_data);
          let resolvedChannel = 'Marketplace';
          if (platform === 'shopee') resolvedChannel = 'Shopee';
          else if (platform === 'tiktokshop') resolvedChannel = 'TikTok Shop';
          else if (platform === 'lazada') resolvedChannel = 'Lazada';
          else if (platform === 'tokopedia') resolvedChannel = 'Tokopedia';
          else if (platform === 'blibli') resolvedChannel = 'BliBli';

          if (resolvedChannel !== 'Marketplace') {
            await svc
              .from('scalev_order_lines')
              .update({ sales_channel: resolvedChannel })
              .eq('workspace_id', workspaceId)
              .eq('scalev_order_id', existing.id)
              .eq('sales_channel', 'Marketplace');

            // Also update the platform on the order itself
            await svc
              .from('scalev_orders')
              .update({ platform })
              .eq('id', existing.id)
              .eq('workspace_id', workspaceId);

            console.log(`[scalev-webhook][${businessCode}] status_changed: ${orderId} re-derived channel → ${resolvedChannel} (from external_id)`);
          }
        }

        // Re-derive sales_channel for lines that don't match current purchase flags
        // (handles misclassification from prior order.updated that changed flags without updating lines)
        const correctChannel = await deriveChannelWithDbLookup({
          store: { name: orderData.store_name },
          external_id: orderData.external_id,
          is_purchase_fb: orderData.is_purchase_fb,
          is_purchase_tiktok: orderData.is_purchase_tiktok,
          is_purchase_kwai: orderData.is_purchase_kwai,
          financial_entity: orderData.raw_data?.financial_entity,
          reseller_product_price: orderData.raw_data?.reseller_product_price,
          message_variables: orderData.raw_data?.message_variables,
        }, businessId);

        const { data: mismatchedLines } = await svc
          .from('scalev_order_lines')
          .select('id')
          .eq('workspace_id', workspaceId)
          .eq('scalev_order_id', existing.id)
          .neq('sales_channel', correctChannel);

        if (mismatchedLines && mismatchedLines.length > 0) {
          await svc
            .from('scalev_order_lines')
            .update({
              sales_channel: correctChannel,
              is_purchase_fb: orderData.is_purchase_fb,
              is_purchase_tiktok: orderData.is_purchase_tiktok,
              is_purchase_kwai: orderData.is_purchase_kwai,
            })
            .eq('workspace_id', workspaceId)
            .eq('scalev_order_id', existing.id);

          console.log(`[scalev-webhook][${businessCode}] status_changed: ${orderId} re-classified ${mismatchedLines.length} lines → ${correctChannel}`);
        }

        // Also check if lines are missing financial data (product_price_bt = 0 or null)
        // and raw_data has orderlines — re-enrich them
        const { data: emptyLines } = await svc
          .from('scalev_order_lines')
          .select('id')
          .eq('workspace_id', workspaceId)
          .eq('scalev_order_id', existing.id)
          .or('product_price_bt.is.null,product_price_bt.eq.0');

        if (emptyLines && emptyLines.length > 0 && orderData.raw_data?.orderlines?.length > 0) {
          const enrichedLines = await buildEnrichedLines(orderId, existing.id, {
            ...orderData.raw_data,
            external_id: orderData.external_id,
            store: { name: orderData.store_name },
            is_purchase_fb: orderData.is_purchase_fb,
            is_purchase_tiktok: orderData.is_purchase_tiktok,
            is_purchase_kwai: orderData.is_purchase_kwai,
          }, businessId, workspaceId, taxRateName, warehouseOrderContext.businessDirectoryRows);
          if (enrichedLines.length > 0) {
            await persistWebhookOrderLines({
              svc,
              workspaceId,
              businessCode,
              syncType: 'webhook_status_reenrich_lines',
              orderId,
              dbOrderId: existing.id,
              lines: enrichedLines,
              replaceExisting: true,
            });
            console.log(`[scalev-webhook][${businessCode}] status_changed: ${orderId} re-enriched ${enrichedLines.length} lines with financial data`);
          }
        }

        // Safety net: if NO lines exist at all but raw_data has orderlines, insert them
        const { count: lineCount } = await svc
          .from('scalev_order_lines')
          .select('id', { count: 'exact', head: true })
          .eq('workspace_id', workspaceId)
          .eq('scalev_order_id', existing.id);

        if ((lineCount === 0 || lineCount === null) && orderData.raw_data?.orderlines?.length > 0) {
          const newLines = await buildEnrichedLines(orderId, existing.id, {
            ...orderData.raw_data,
            external_id: orderData.external_id,
            store: { name: orderData.store_name },
            is_purchase_fb: orderData.is_purchase_fb,
            is_purchase_tiktok: orderData.is_purchase_tiktok,
            is_purchase_kwai: orderData.is_purchase_kwai,
          }, businessId, workspaceId, taxRateName, warehouseOrderContext.businessDirectoryRows);
          if (newLines.length > 0) {
            await persistWebhookOrderLines({
              svc,
              workspaceId,
              businessCode,
              syncType: 'webhook_status_missing_lines',
              orderId,
              dbOrderId: existing.id,
              lines: newLines,
            });
            console.log(`[scalev-webhook][${businessCode}] status_changed: ${orderId} inserted ${newLines.length} missing lines from raw_data`);
          }
        }
      }
    } catch (enrichErr: any) {
      console.error(`[scalev-webhook][${businessCode}] status_changed: re-enrich failed for ${orderId}:`, enrichErr.message);
      throw enrichErr;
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
    sync_type: 'webhook_status_changed',
    business_code: businessCode,
    orders_fetched: 1,
    orders_updated: 1,
    orders_inserted: 0,
    error_message: null,
    completed_at: new Date().toISOString(),
  });

  return NextResponse.json({
    ok: true,
    order_id: orderId,
    business_code: businessCode,
    old_status: existing.status,
    new_status: newStatus,
    warehouse_action: warehouseResult.action,
    ...(warehouseResult.reversed > 0 && { warehouse_reversed: warehouseResult.reversed }),
    ...(warehouseResult.deducted > 0 && { warehouse_deducted: warehouseResult.deducted }),
  });
}
