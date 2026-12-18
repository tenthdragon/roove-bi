import { getServiceSupabase } from '@/lib/scalev-webhook/database';
import {
  extractWebhookScalevId,
  isMarketplaceSourceClass,
  txt,
  type ExistingScalevWebhookOrder,
} from '@/lib/scalev-webhook/fields';
import { extractMarketplaceTrackingFromWebhookData } from '@/lib/marketplace-tracking';
import { NextResponse } from 'next/server';

async function recordMarketplaceWebhookQuarantine(args: {
  svc: ReturnType<typeof getServiceSupabase>;
  eventType: string;
  workspaceId: string;
  businessId: number;
  businessCode: string;
  data: any;
  sourceClassFields: {
    source_class?: string | null;
    source_class_reason?: string | null;
  };
  existing?: ExistingScalevWebhookOrder | null;
  reason: string;
}) {
  const payload = {
    event: args.eventType,
    data: args.data,
  };

  const { error } = await args.svc
    .from('scalev_marketplace_webhook_quarantine')
    .insert({
      workspace_id: args.workspaceId,
      business_id: args.businessId,
      business_code: args.businessCode,
      event_type: args.eventType,
      order_id: txt(args.data?.order_id) || null,
      external_id: txt(args.data?.external_id) || null,
      scalev_id: extractWebhookScalevId(args.data),
      source_class: args.sourceClassFields.source_class ?? null,
      source_class_reason: args.sourceClassFields.source_class_reason ?? null,
      matched_scalev_order_id: args.existing?.id ?? null,
      reason: args.reason,
      payload,
    });

  if (error) {
    const message = txt(error.message).toLowerCase();
    if (message.includes('schema cache') || message.includes('does not exist') || txt(error.code) === '42P01') {
      console.warn(`[scalev-webhook][${args.businessCode}] quarantine table unavailable for ${args.eventType}/${args.data?.order_id || '-'}: ${error.message}`);
      return;
    }
    throw error;
  }
}

export async function maybeQuarantineMarketplaceWebhook(args: {
  svc: ReturnType<typeof getServiceSupabase>;
  eventType: string;
  workspaceId: string;
  businessId: number;
  businessCode: string;
  data: any;
  trackingNumber?: string | null;
  lookupError?: { message?: string | null } | null;
  sourceClassFields: {
    source_class?: string | null;
    source_class_reason?: string | null;
  };
  existing?: ExistingScalevWebhookOrder | null;
}) {
  if (!isMarketplaceSourceClass(args.sourceClassFields)) return null;

  const trackingNumber = extractMarketplaceTrackingFromWebhookData({
    tracking_number: args.trackingNumber,
  }) || extractMarketplaceTrackingFromWebhookData(args.data);

  const lookupMessage = txt(args.lookupError?.message).toLowerCase();
  if (lookupMessage.includes('matched tracking') || lookupMessage.includes('multiple marketplace')) {
    const reason = 'marketplace_webhook_ambiguous_tracking';
    await recordMarketplaceWebhookQuarantine({
      ...args,
      reason,
    });

    console.log(
      `[scalev-webhook][${args.businessCode}] ${args.eventType}: quarantined marketplace webhook for ${args.data?.order_id || '-'} (${reason})`,
    );

    return NextResponse.json({
      ok: true,
      quarantined: true,
      business_code: args.businessCode,
      event: args.eventType,
      order_id: txt(args.data?.order_id) || null,
      external_id: txt(args.data?.external_id) || null,
      source_class: args.sourceClassFields.source_class ?? null,
      source_class_reason: args.sourceClassFields.source_class_reason ?? null,
      matched_scalev_order_id: args.existing?.id ?? null,
      matched_source: args.existing?.source ?? null,
      reason,
    });
  }

  if (args.lookupError) return null;

  if (!trackingNumber) {
    const reason = 'marketplace_webhook_missing_tracking';
    await recordMarketplaceWebhookQuarantine({
      ...args,
      reason,
    });

    console.log(
      `[scalev-webhook][${args.businessCode}] ${args.eventType}: quarantined marketplace webhook for ${args.data?.order_id || '-'} (${reason})`,
    );

    return NextResponse.json({
      ok: true,
      quarantined: true,
      business_code: args.businessCode,
      event: args.eventType,
      order_id: txt(args.data?.order_id) || null,
      external_id: txt(args.data?.external_id) || null,
      source_class: args.sourceClassFields.source_class ?? null,
      source_class_reason: args.sourceClassFields.source_class_reason ?? null,
      matched_scalev_order_id: args.existing?.id ?? null,
      matched_source: args.existing?.source ?? null,
      reason,
    });
  }

  if (args.existing) {
    const existingSource = txt(args.existing.source);
    if (
      existingSource === 'webhook'
      || existingSource === 'marketplace_api_upload'
      || existingSource === 'ops_upload'
    ) {
      return null;
    }
  } else {
    return null;
  }

  const reason = args.existing
    ? 'marketplace_webhook_non_authoritative_match'
    : 'marketplace_webhook_unmatched';

  await recordMarketplaceWebhookQuarantine({
    ...args,
    reason,
  });

  console.log(
    `[scalev-webhook][${args.businessCode}] ${args.eventType}: quarantined marketplace webhook for ${args.data?.order_id || '-'} (${reason})`,
  );

  return NextResponse.json({
    ok: true,
    quarantined: true,
    business_code: args.businessCode,
    event: args.eventType,
    order_id: txt(args.data?.order_id) || null,
    external_id: txt(args.data?.external_id) || null,
    source_class: args.sourceClassFields.source_class ?? null,
    source_class_reason: args.sourceClassFields.source_class_reason ?? null,
    matched_scalev_order_id: args.existing?.id ?? null,
    matched_source: args.existing?.source ?? null,
    reason,
  });
}

export function buildMarketplaceAuthoritativeUpdateBase(args: {
  existing: ExistingScalevWebhookOrder;
  orderId: string;
  data: any;
  businessCode: string;
  trackingNumber?: string | null;
  sourceClassFields: {
    source_class?: string | null;
    source_class_reason?: string | null;
  };
}) {
  const updateData: Record<string, any> = {
    business_code: args.businessCode,
    ...args.sourceClassFields,
    synced_at: new Date().toISOString(),
  };

  if (txt(args.existing.order_id) !== txt(args.orderId)) {
    updateData.order_id = args.orderId;
  }

  const webhookScalevId = extractWebhookScalevId(args.data);
  if (webhookScalevId && webhookScalevId !== txt(args.existing.scalev_id)) {
    updateData.scalev_id = webhookScalevId;
  }

  const externalId = txt(args.data?.external_id);
  if (externalId && !txt(args.existing.external_id)) {
    updateData.external_id = externalId;
  }

  if (args.trackingNumber) {
    updateData.marketplace_tracking_number = args.trackingNumber;
  }

  return updateData;
}

export function shouldFallbackMissingMarketplaceOrder(sourceClassFields: {
  source_class?: string | null;
}) {
  return isMarketplaceSourceClass(sourceClassFields);
}
