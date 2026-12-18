import { getServiceSupabase } from '@/lib/scalev-webhook/database';
import { NextResponse } from 'next/server';
import { buildOrderSourceClassFields } from '@/lib/scalev-webhook/stores';
import { extractMarketplaceTrackingFromWebhookData } from '@/lib/marketplace-tracking';
import { lookupOrderForBusinessConnector } from '@/lib/scalev-webhook/lookup';
import { buildMarketplaceAuthoritativeUpdateBase, maybeQuarantineMarketplaceWebhook } from '@/lib/scalev-webhook/marketplace';
import { isMarketplaceAuthoritativeSource } from '@/lib/scalev-webhook/fields';
import { reconcileScalevOrderWarehouseBestEffort } from '@/lib/scalev-webhook/warehouse';

// ── Handle order.deleted: soft-delete by marking as canceled ──
export async function handleOrderDeleted(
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
  const quarantineResponse = await maybeQuarantineMarketplaceWebhook({
    svc,
    eventType: 'order.deleted',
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
    console.error(`[scalev-webhook][${businessCode}] order.deleted lookup error for ${orderId}:`, lookupErr.message);
    return NextResponse.json({ error: 'DB lookup failed' }, { status: 500 });
  }

  if (!existing) {
    console.log(`[scalev-webhook][${businessCode}] order.deleted: ${orderId} not found in DB, skipping`);
    return NextResponse.json({ ok: true, skipped: true, reason: 'order_not_found' });
  }

  const updateData = isMarketplaceAuthoritativeSource(existing.source)
    ? buildMarketplaceAuthoritativeUpdateBase({
        existing,
        orderId,
        data,
        businessCode,
        trackingNumber,
        sourceClassFields,
      })
    : {
        status: 'deleted',
        business_code: businessCode,
        ...sourceClassFields,
        canceled_time: new Date().toISOString(),
        synced_at: new Date().toISOString(),
      };
  if (trackingNumber) updateData.marketplace_tracking_number = trackingNumber;

  updateData.status = 'deleted';
  updateData.canceled_time = new Date().toISOString();

  // Soft-delete: mark status as 'deleted' and record the timestamp
  const { data: savedOrder, error: updateErr } = await svc
    .from('scalev_orders')
    .update(updateData)
    .eq('id', existing.id)
    .eq('workspace_id', workspaceId)
    .select('id, order_id').single();

  if (updateErr || !savedOrder) {
    console.error(`[scalev-webhook][${businessCode}] order.deleted update error for ${orderId}:`, updateErr?.message);
    return NextResponse.json({ error: 'DB update failed' }, { status: 500 });
  }
  const warehouseResult = await reconcileScalevOrderWarehouseBestEffort(
    savedOrder,
    workspaceId,
  );

  // Log
  await svc.from('scalev_sync_log').insert({
    workspace_id: workspaceId,
    status: 'success',
    sync_type: 'webhook_deleted',
    business_code: businessCode,
    orders_fetched: 1,
    orders_updated: 1,
    orders_inserted: 0,
    error_message: null,
    completed_at: new Date().toISOString(),
  });

  console.log(`[scalev-webhook][${businessCode}] order.deleted: ${orderId} marked as deleted (was ${existing.status})`);

  return NextResponse.json({
    ok: true,
    order_id: orderId,
    business_code: businessCode,
    action: 'deleted',
    old_status: existing.status,
    warehouse_action: warehouseResult.action,
    ...(warehouseResult.reversed > 0 && { warehouse_reversed: warehouseResult.reversed }),
  });
}
