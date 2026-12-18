import { extractMarketplaceTrackingFromWebhookData } from '@/lib/marketplace-tracking';
import { isMarketplaceSourceClass, txt, type ExistingScalevWebhookOrder } from '@/lib/scalev-webhook/fields';

async function lookupOrderForBusiness(
  svc: any,
  orderId: string,
  businessCode: string,
  workspaceId: string,
  columns: string,
) {
  const scoped = await svc
    .from('scalev_orders')
    .select(columns)
    .eq('workspace_id', workspaceId)
    .eq('order_id', orderId)
    .eq('business_code', businessCode)
    .maybeSingle();

  if (scoped.error || scoped.data) return scoped;

  return svc
    .from('scalev_orders')
    .select(columns)
    .eq('workspace_id', workspaceId)
    .eq('order_id', orderId)
    .is('business_code', null)
    .maybeSingle();
}

async function lookupOrderForBusinessOrExternal(
  svc: any,
  orderId: string,
  businessCode: string,
  workspaceId: string,
  externalId: string | null | undefined,
  columns: string,
) {
  const byOrderId = await lookupOrderForBusiness(
    svc,
    orderId,
    businessCode,
    workspaceId,
    columns,
  );
  if (byOrderId.error || byOrderId.data || !externalId) return byOrderId;

  const scoped = await svc
    .from('scalev_orders')
    .select(columns)
    .eq('workspace_id', workspaceId)
    .eq('external_id', externalId)
    .eq('business_code', businessCode)
    .maybeSingle();

  if (scoped.error || scoped.data) return scoped;

  return svc
    .from('scalev_orders')
    .select(columns)
    .eq('workspace_id', workspaceId)
    .eq('external_id', externalId)
    .is('business_code', null)
    .maybeSingle();
}

async function lookupOrderByExternalForBusiness(
  svc: any,
  externalId: string | null | undefined,
  businessCode: string,
  workspaceId: string,
  columns: string,
) {
  if (!externalId) return { data: null, error: null };

  const scoped = await svc
    .from('scalev_orders')
    .select(columns)
    .eq('workspace_id', workspaceId)
    .eq('external_id', externalId)
    .eq('business_code', businessCode)
    .maybeSingle();

  if (scoped.error || scoped.data) return scoped;

  return svc
    .from('scalev_orders')
    .select(columns)
    .eq('workspace_id', workspaceId)
    .eq('external_id', externalId)
    .is('business_code', null)
    .maybeSingle();
}

async function lookupMarketplaceOrderForBusinessTracking(
  svc: any,
  businessCode: string,
  workspaceId: string,
  storeName: string | null | undefined,
  trackingNumber: string | null | undefined,
  columns: string,
) {
  const normalizedTracking = extractMarketplaceTrackingFromWebhookData({
    tracking_number: trackingNumber,
  });
  if (!normalizedTracking) return { data: null, error: null };

  let query = svc
    .from('scalev_orders')
    .select(columns)
    .eq('workspace_id', workspaceId)
    .eq('business_code', businessCode)
    .eq('marketplace_tracking_number', normalizedTracking)
    .in('source', ['marketplace_api_upload', 'webhook', 'ops_upload'])
    .limit(2);

  const storeNameText = txt(storeName);
  if (storeNameText) {
    query = query.eq('store_name', storeNameText);
  }

  const { data, error } = await query;
  if (error) return { data: null, error };

  const matches = data || [];
  if (matches.length > 1) {
    return {
      data: null,
      error: { message: `multiple marketplace rows matched tracking ${normalizedTracking}` },
    };
  }

  return {
    data: (matches[0] as ExistingScalevWebhookOrder | undefined) || null,
    error: null,
  };
}

export async function lookupOrderForBusinessConnector(
  svc: any,
  args: {
    orderId: string;
    businessCode: string;
    workspaceId: string;
    externalId: string | null | undefined;
    trackingNumber: string | null | undefined;
    storeName: string | null | undefined;
    columns: string;
    sourceClassFields: {
      source_class?: string | null;
    };
  },
) {
  const byOrderId = await lookupOrderForBusiness(
    svc,
    args.orderId,
    args.businessCode,
    args.workspaceId,
    args.columns,
  );
  if (byOrderId.error || byOrderId.data) return byOrderId;

  if (isMarketplaceSourceClass(args.sourceClassFields)) {
    const byExternalId = await lookupOrderByExternalForBusiness(
      svc,
      args.externalId,
      args.businessCode,
      args.workspaceId,
      args.columns,
    );
    if (byExternalId.error || byExternalId.data) return byExternalId;

    return lookupMarketplaceOrderForBusinessTracking(
      svc,
      args.businessCode,
      args.workspaceId,
      args.storeName,
      args.trackingNumber,
      args.columns,
    );
  }

  return lookupOrderForBusinessOrExternal(
    svc,
    args.orderId,
    args.businessCode,
    args.workspaceId,
    args.externalId,
    args.columns,
  );
}
