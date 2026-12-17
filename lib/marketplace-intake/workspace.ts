import { resolveMarketplaceIntakeSourceConfig } from '../marketplace-intake-source-store-scopes';
import type { MarketplaceIntakeSourceConfig } from '../marketplace-intake-sources';
import { listWorkspaceMarketplaceIntakeSourceConfigs } from '../marketplace-intake-workspace-sources';
import { createServiceSupabase } from '../service-supabase';
import { isMissingTableError, getMissingSchemaMessage } from './schema';
import { cleanText } from './values';

export type MarketplaceIntakeWarehouseStatus = 'staged' | 'scheduled' | 'hold' | 'canceled';

export type MarketplaceIntakeWorkspaceLineRow = {
  lineIndex: number;
  rawPlatformSkuId: string | null;
  rawSellerSku: string | null;
  mpSku: string | null;
  normalizedSku: string | null;
  skuNormalizationSource: string | null;
  skuNormalizationReason: string | null;
  mpProductName: string;
  mpVariation: string | null;
  quantity: number;
  lineSubtotal: number;
  detectedCustomId: string | null;
  matchedEntityLabel: string | null;
  mappedStoreName: string | null;
  lineStatus: string;
  issueCodes: string[];
};

export type MarketplaceIntakeWorkspaceOrderRow = {
  dispatchState?: 'accepted' | 'uncertain' | 'pending' | 'legacy' | 'available';
  id: number;
  batchId: number;
  batchFilename: string;
  uploadedAt: string | null;
  uploadedByEmail: string | null;
  batchAppLastPromoteStatus: string | null;
  batchAppLastPromoteAt: string | null;
  batchAppLastPromoteOrderCount: number;
  batchAppLastPromoteInsertedCount: number;
  batchAppLastPromoteUpdatedCount: number;
  batchAppLastPromoteUpdatedWebhookCount: number;
  batchAppLastPromoteUpdatedAuthoritativeCount: number;
  batchAppLastPromoteMatchedExternalIdCount: number;
  batchAppLastPromoteMatchedTrackingCount: number;
  batchAppLastPromoteSkippedCount: number;
  batchAppLastPromoteError: string | null;
  batchScalevLastSendStatus: string | null;
  batchScalevLastSendAt: string | null;
  batchScalevLastSendRowCount: number;
  batchScalevLastSendError: string | null;
  batchScalevLastReconcileStatus: string | null;
  batchScalevLastReconcileAt: string | null;
  batchScalevLastReconcileTargetCount: number;
  batchScalevLastReconcileMatchedCount: number;
  batchScalevLastReconcileUpdatedCount: number;
  batchScalevLastReconcileAlreadyLinkedCount: number;
  batchScalevLastReconcileUnmatchedCount: number;
  batchScalevLastReconcileConflictCount: number;
  batchScalevLastReconcileErrorCount: number;
  batchScalevLastReconcileError: string | null;
  externalOrderId: string;
  customerLabel: string | null;
  recipientName: string | null;
  finalStoreName: string | null;
  lineCount: number;
  orderAmount: number;
  orderStatus: string;
  trackingNumber: string | null;
  issueCodes: string[];
  shipmentDate: string | null;
  warehouseStatus: MarketplaceIntakeWarehouseStatus;
  warehouseNote: string | null;
  warehouseUpdatedAt: string | null;
  warehouseUpdatedByEmail: string | null;
  lines: MarketplaceIntakeWorkspaceLineRow[];
};

export type MarketplaceIntakeWorkspaceResponse = {
  shipmentDate: string;
  summary: {
    stagedCount: number;
    scheduledCount: number;
    holdCount: number;
    canceledCount: number;
  };
  stagedOrders: MarketplaceIntakeWorkspaceOrderRow[];
  shipmentOrders: MarketplaceIntakeWorkspaceOrderRow[];
};

export type MarketplaceIntakeWorkspaceUpdateInput = {
  workspaceId: string;
  orderIds: number[];
  shipmentDate: string | null;
  warehouseStatus: MarketplaceIntakeWarehouseStatus;
  sourceKey?: string | null;
  warehouseNote?: string | null;
  updatedByEmail: string | null;
};

type MarketplaceIntakeBatchMetaRow = {
  id: number;
  filename: string;
  confirmedAt: string | null;
  uploadedByEmail: string | null;
  appLastPromoteStatus: string | null;
  appLastPromoteAt: string | null;
  appLastPromoteOrderCount: number;
  appLastPromoteInsertedCount: number;
  appLastPromoteUpdatedCount: number;
  appLastPromoteUpdatedWebhookCount: number;
  appLastPromoteUpdatedAuthoritativeCount: number;
  appLastPromoteMatchedExternalIdCount: number;
  appLastPromoteMatchedTrackingCount: number;
  appLastPromoteSkippedCount: number;
  appLastPromoteError: string | null;
  scalevLastSendStatus: string | null;
  scalevLastSendAt: string | null;
  scalevLastSendRowCount: number;
  scalevLastSendError: string | null;
  scalevLastReconcileStatus: string | null;
  scalevLastReconcileAt: string | null;
  scalevLastReconcileTargetCount: number;
  scalevLastReconcileMatchedCount: number;
  scalevLastReconcileUpdatedCount: number;
  scalevLastReconcileAlreadyLinkedCount: number;
  scalevLastReconcileUnmatchedCount: number;
  scalevLastReconcileConflictCount: number;
  scalevLastReconcileErrorCount: number;
  scalevLastReconcileError: string | null;
};

function normalizeShipmentDate(value: string): string {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    throw new Error('Format tanggal tidak valid. Gunakan YYYY-MM-DD.');
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00+07:00`);
  if (
    !Number.isFinite(year)
    || !Number.isFinite(month)
    || !Number.isFinite(day)
    || Number.isNaN(parsed.getTime())
  ) {
    throw new Error('Format tanggal tidak valid. Gunakan YYYY-MM-DD.');
  }

  return `${match[1]}-${match[2]}-${match[3]}`;
}

async function loadWorkspaceBatchMeta(
  workspaceId: string,
  sourceConfigs: MarketplaceIntakeSourceConfig[],
): Promise<Map<number, MarketplaceIntakeBatchMetaRow>> {
  const svc = createServiceSupabase();
  const sourceKeys = Array.from(new Set(sourceConfigs.map((config) => config.sourceKey)));
  let data: any[] | null = null;
  let error: any = null;

  let primaryQuery: any = svc
    .from('marketplace_intake_batches')
    .select(`
      id,
      filename,
      confirmed_at,
      uploaded_by_email,
      app_last_promote_status,
      app_last_promote_at,
      app_last_promote_order_count,
      app_last_promote_inserted_count,
      app_last_promote_updated_count,
      app_last_promote_updated_webhook_count,
      app_last_promote_updated_authoritative_count,
      app_last_promote_matched_external_id_count,
      app_last_promote_matched_tracking_count,
      app_last_promote_skipped_count,
      app_last_promote_error,
      scalev_last_send_status,
      scalev_last_send_at,
      scalev_last_send_row_count,
      scalev_last_send_error,
      scalev_last_reconcile_status,
      scalev_last_reconcile_at,
      scalev_last_reconcile_target_count,
      scalev_last_reconcile_matched_count,
      scalev_last_reconcile_updated_count,
      scalev_last_reconcile_already_linked_count,
      scalev_last_reconcile_unmatched_count,
      scalev_last_reconcile_conflict_count,
      scalev_last_reconcile_error_count,
      scalev_last_reconcile_error
    `)
    .eq('workspace_id', workspaceId)
    .order('confirmed_at', { ascending: false })
    .order('id', { ascending: false });
  primaryQuery = sourceKeys.length === 1
    ? primaryQuery.eq('source_key', sourceKeys[0])
    : primaryQuery.in('source_key', sourceKeys);

  const primaryRes = await primaryQuery;

  data = primaryRes.data;
  error = primaryRes.error;

  if (error) {
    let fallbackQuery: any = svc
      .from('marketplace_intake_batches')
      .select(`
        id,
        filename,
        confirmed_at,
        uploaded_by_email,
        app_last_promote_status,
        app_last_promote_at,
        app_last_promote_order_count,
        app_last_promote_inserted_count,
        app_last_promote_updated_count,
        app_last_promote_updated_webhook_count,
        app_last_promote_updated_authoritative_count,
        app_last_promote_matched_external_id_count,
        app_last_promote_matched_tracking_count,
        app_last_promote_skipped_count,
        app_last_promote_error,
        scalev_last_send_status,
        scalev_last_send_at,
        scalev_last_send_row_count,
        scalev_last_send_error
      `)
      .eq('workspace_id', workspaceId)
      .order('confirmed_at', { ascending: false })
      .order('id', { ascending: false });
    fallbackQuery = sourceKeys.length === 1
      ? fallbackQuery.eq('source_key', sourceKeys[0])
      : fallbackQuery.in('source_key', sourceKeys);

    const fallbackRes = await fallbackQuery;

    data = fallbackRes.data;
    error = fallbackRes.error;
  }

  if (error) {
    let fallbackQuery: any = svc
      .from('marketplace_intake_batches')
      .select(`
        id,
        filename,
        confirmed_at,
        uploaded_by_email,
        scalev_last_send_status,
        scalev_last_send_at,
        scalev_last_send_row_count,
        scalev_last_send_error
      `)
      .eq('workspace_id', workspaceId)
      .order('confirmed_at', { ascending: false })
      .order('id', { ascending: false });
    fallbackQuery = sourceKeys.length === 1
      ? fallbackQuery.eq('source_key', sourceKeys[0])
      : fallbackQuery.in('source_key', sourceKeys);

    const fallbackRes = await fallbackQuery;

    data = fallbackRes.data;
    error = fallbackRes.error;
  }

  if (error) {
    if (isMissingTableError(error)) throw new Error(getMissingSchemaMessage());
    throw error;
  }

  const batchMetaById = new Map<number, MarketplaceIntakeBatchMetaRow>();
  for (const row of data || []) {
    const id = Number((row as any).id || 0);
    if (!Number.isFinite(id) || id <= 0) continue;
    batchMetaById.set(id, {
      id,
      filename: String((row as any).filename || ''),
      confirmedAt: (row as any).confirmed_at || null,
      uploadedByEmail: (row as any).uploaded_by_email || null,
      appLastPromoteStatus: (row as any).app_last_promote_status || null,
      appLastPromoteAt: (row as any).app_last_promote_at || null,
      appLastPromoteOrderCount: Number((row as any).app_last_promote_order_count || 0),
      appLastPromoteInsertedCount: Number((row as any).app_last_promote_inserted_count || 0),
      appLastPromoteUpdatedCount: Number((row as any).app_last_promote_updated_count || 0),
      appLastPromoteUpdatedWebhookCount: Number((row as any).app_last_promote_updated_webhook_count || 0),
      appLastPromoteUpdatedAuthoritativeCount: Number((row as any).app_last_promote_updated_authoritative_count || 0),
      appLastPromoteMatchedExternalIdCount: Number((row as any).app_last_promote_matched_external_id_count || 0),
      appLastPromoteMatchedTrackingCount: Number((row as any).app_last_promote_matched_tracking_count || 0),
      appLastPromoteSkippedCount: Number((row as any).app_last_promote_skipped_count || 0),
      appLastPromoteError: (row as any).app_last_promote_error || null,
      scalevLastSendStatus: (row as any).scalev_last_send_status || null,
      scalevLastSendAt: (row as any).scalev_last_send_at || null,
      scalevLastSendRowCount: Number((row as any).scalev_last_send_row_count || 0),
      scalevLastSendError: (row as any).scalev_last_send_error || null,
      scalevLastReconcileStatus: (row as any).scalev_last_reconcile_status || null,
      scalevLastReconcileAt: (row as any).scalev_last_reconcile_at || null,
      scalevLastReconcileTargetCount: Number((row as any).scalev_last_reconcile_target_count || 0),
      scalevLastReconcileMatchedCount: Number((row as any).scalev_last_reconcile_matched_count || 0),
      scalevLastReconcileUpdatedCount: Number((row as any).scalev_last_reconcile_updated_count || 0),
      scalevLastReconcileAlreadyLinkedCount: Number((row as any).scalev_last_reconcile_already_linked_count || 0),
      scalevLastReconcileUnmatchedCount: Number((row as any).scalev_last_reconcile_unmatched_count || 0),
      scalevLastReconcileConflictCount: Number((row as any).scalev_last_reconcile_conflict_count || 0),
      scalevLastReconcileErrorCount: Number((row as any).scalev_last_reconcile_error_count || 0),
      scalevLastReconcileError: (row as any).scalev_last_reconcile_error || null,
    });
  }

  return batchMetaById;
}

function mapWorkspaceLineRow(row: any): MarketplaceIntakeWorkspaceLineRow {
  return {
    lineIndex: Number(row.line_index || 0),
    rawPlatformSkuId: row.raw_platform_sku_id || null,
    rawSellerSku: row.raw_seller_sku || null,
    mpSku: row.mp_sku || null,
    normalizedSku: row.normalized_sku || null,
    skuNormalizationSource: row.sku_normalization_source || null,
    skuNormalizationReason: row.sku_normalization_reason || null,
    mpProductName: String(row.mp_product_name || ''),
    mpVariation: row.mp_variation || null,
    quantity: Number(row.quantity || 0),
    lineSubtotal: Number(row.line_subtotal || 0),
    detectedCustomId: row.detected_custom_id || null,
    matchedEntityLabel: row.matched_entity_label || null,
    mappedStoreName: row.mapped_store_name || null,
    lineStatus: String(row.line_status || ''),
    issueCodes: Array.isArray(row.issue_codes) ? row.issue_codes : [],
  };
}

async function loadWorkspaceLinesByOrderIds(workspaceId: string, orderIds: number[]): Promise<Map<number, MarketplaceIntakeWorkspaceLineRow[]>> {
  const linesByOrderId = new Map<number, MarketplaceIntakeWorkspaceLineRow[]>();
  if (orderIds.length === 0) return linesByOrderId;

  const svc = createServiceSupabase();
  let linesRes: any = await svc
    .from('marketplace_intake_order_lines')
    .select(`
      intake_order_id,
      line_index,
      raw_platform_sku_id,
      raw_seller_sku,
      mp_sku,
      normalized_sku,
      sku_normalization_source,
      sku_normalization_reason,
      mp_product_name,
      mp_variation,
      quantity,
      line_subtotal,
      detected_custom_id,
      matched_entity_label,
      mapped_store_name,
      line_status,
      issue_codes
    `)
    .eq('workspace_id', workspaceId)
    .in('intake_order_id', orderIds)
    .order('intake_order_id', { ascending: true })
    .order('line_index', { ascending: true });

  if (linesRes.error && isMissingTableError(linesRes.error)) {
    linesRes = await svc
      .from('marketplace_intake_order_lines')
      .select(`
        intake_order_id,
        line_index,
        mp_sku,
        mp_product_name,
        mp_variation,
        quantity,
        line_subtotal,
        detected_custom_id,
        matched_entity_label,
        mapped_store_name,
        line_status,
        issue_codes
      `)
      .eq('workspace_id', workspaceId)
      .in('intake_order_id', orderIds)
      .order('intake_order_id', { ascending: true })
      .order('line_index', { ascending: true });
  }

  if (linesRes.error) {
    if (isMissingTableError(linesRes.error)) throw new Error(getMissingSchemaMessage());
    throw linesRes.error;
  }

  for (const row of linesRes.data || []) {
    const orderId = Number((row as any).intake_order_id || 0);
    if (!linesByOrderId.has(orderId)) linesByOrderId.set(orderId, []);
    linesByOrderId.get(orderId)!.push(mapWorkspaceLineRow(row));
  }

  return linesByOrderId;
}

function mapWorkspaceOrderRow(
  row: any,
  batchMetaById: Map<number, MarketplaceIntakeBatchMetaRow>,
  linesByOrderId: Map<number, MarketplaceIntakeWorkspaceLineRow[]>,
): MarketplaceIntakeWorkspaceOrderRow | null {
  const id = Number(row.id || 0);
  const batchId = Number(row.batch_id || 0);
  const batchMeta = batchMetaById.get(batchId);
  if (!Number.isFinite(id) || id <= 0 || !batchMeta) return null;

  return {
    id,
    batchId,
    batchFilename: batchMeta.filename,
    uploadedAt: batchMeta.confirmedAt,
    uploadedByEmail: batchMeta.uploadedByEmail,
    batchAppLastPromoteStatus: batchMeta.appLastPromoteStatus,
    batchAppLastPromoteAt: batchMeta.appLastPromoteAt,
    batchAppLastPromoteOrderCount: batchMeta.appLastPromoteOrderCount,
    batchAppLastPromoteInsertedCount: batchMeta.appLastPromoteInsertedCount,
    batchAppLastPromoteUpdatedCount: batchMeta.appLastPromoteUpdatedCount,
    batchAppLastPromoteUpdatedWebhookCount: batchMeta.appLastPromoteUpdatedWebhookCount,
    batchAppLastPromoteUpdatedAuthoritativeCount: batchMeta.appLastPromoteUpdatedAuthoritativeCount,
    batchAppLastPromoteMatchedExternalIdCount: batchMeta.appLastPromoteMatchedExternalIdCount,
    batchAppLastPromoteMatchedTrackingCount: batchMeta.appLastPromoteMatchedTrackingCount,
    batchAppLastPromoteSkippedCount: batchMeta.appLastPromoteSkippedCount,
    batchAppLastPromoteError: batchMeta.appLastPromoteError,
    batchScalevLastSendStatus: batchMeta.scalevLastSendStatus,
    batchScalevLastSendAt: batchMeta.scalevLastSendAt,
    batchScalevLastSendRowCount: batchMeta.scalevLastSendRowCount,
    batchScalevLastSendError: batchMeta.scalevLastSendError,
    batchScalevLastReconcileStatus: batchMeta.scalevLastReconcileStatus,
    batchScalevLastReconcileAt: batchMeta.scalevLastReconcileAt,
    batchScalevLastReconcileTargetCount: batchMeta.scalevLastReconcileTargetCount,
    batchScalevLastReconcileMatchedCount: batchMeta.scalevLastReconcileMatchedCount,
    batchScalevLastReconcileUpdatedCount: batchMeta.scalevLastReconcileUpdatedCount,
    batchScalevLastReconcileAlreadyLinkedCount: batchMeta.scalevLastReconcileAlreadyLinkedCount,
    batchScalevLastReconcileUnmatchedCount: batchMeta.scalevLastReconcileUnmatchedCount,
    batchScalevLastReconcileConflictCount: batchMeta.scalevLastReconcileConflictCount,
    batchScalevLastReconcileErrorCount: batchMeta.scalevLastReconcileErrorCount,
    batchScalevLastReconcileError: batchMeta.scalevLastReconcileError,
    externalOrderId: String(row.external_order_id || ''),
    customerLabel: row.customer_label || null,
    recipientName: row.recipient_name || null,
    finalStoreName: row.final_store_name || null,
    lineCount: Number(row.line_count || 0),
    orderAmount: Number(row.order_amount || 0),
    orderStatus: String(row.order_status || ''),
    trackingNumber: row.tracking_number || null,
    issueCodes: Array.isArray(row.issue_codes) ? row.issue_codes : [],
    shipmentDate: row.shipment_date || null,
    warehouseStatus: String(row.warehouse_status || 'staged') as MarketplaceIntakeWarehouseStatus,
    warehouseNote: row.warehouse_note || null,
    warehouseUpdatedAt: row.warehouse_updated_at || null,
    warehouseUpdatedByEmail: row.warehouse_updated_by_email || null,
    lines: linesByOrderId.get(id) || [],
  };
}

async function loadWorkspaceOrders(input: {
  workspaceId: string;
  batchIds: number[];
  stagedOnly?: boolean;
  shipmentDate?: string;
  batchMetaById: Map<number, MarketplaceIntakeBatchMetaRow>;
}): Promise<MarketplaceIntakeWorkspaceOrderRow[]> {
  if (input.batchIds.length === 0) return [];

  const svc = createServiceSupabase();
  let query = svc
    .from('marketplace_intake_orders')
    .select(`
      id,
      batch_id,
      external_order_id,
      customer_label,
      recipient_name,
      final_store_name,
      line_count,
      order_amount,
      order_status,
      tracking_number,
      issue_codes,
      shipment_date,
      warehouse_status,
      warehouse_note,
      warehouse_updated_at,
      warehouse_updated_by_email
    `)
    .eq('workspace_id', input.workspaceId)
    .in('batch_id', input.batchIds);

  if (input.stagedOnly) {
    query = query
      .is('shipment_date', null)
      .eq('warehouse_status', 'staged')
      .order('created_at', { ascending: false })
      .order('external_order_id', { ascending: true });
  } else if (input.shipmentDate) {
    query = query
      .eq('shipment_date', input.shipmentDate)
      .order('warehouse_status', { ascending: true })
      .order('updated_at', { ascending: false })
      .order('external_order_id', { ascending: true });
  }

  const ordersRes = await query;
  if (ordersRes.error) {
    if (isMissingTableError(ordersRes.error)) throw new Error(getMissingSchemaMessage());
    throw ordersRes.error;
  }

  const orderIds = (ordersRes.data || [])
    .map((row: any) => Number(row.id || 0))
    .filter((id) => Number.isFinite(id) && id > 0);
  const linesByOrderId = await loadWorkspaceLinesByOrderIds(input.workspaceId, orderIds);

  return (ordersRes.data || [])
    .map((row: any) => mapWorkspaceOrderRow(row, input.batchMetaById, linesByOrderId))
    .filter((row): row is MarketplaceIntakeWorkspaceOrderRow => Boolean(row));
}

export async function listMarketplaceIntakeWorkspace(input: {
  workspaceId: string;
  shipmentDate: string;
  sourceKey?: string | null;
}): Promise<MarketplaceIntakeWorkspaceResponse> {
  const shipmentDate = normalizeShipmentDate(input.shipmentDate);
  const normalizedSourceKey = cleanText(input.sourceKey);
  const sourceConfigs = !normalizedSourceKey || normalizedSourceKey === 'all'
    ? await listWorkspaceMarketplaceIntakeSourceConfigs(input.workspaceId)
    : [await resolveMarketplaceIntakeSourceConfig(input.workspaceId, normalizedSourceKey)];
  const batchMetaById = await loadWorkspaceBatchMeta(input.workspaceId, sourceConfigs);
  const batchIds = Array.from(batchMetaById.keys());

  const [stagedOrders, shipmentOrders] = await Promise.all([
    loadWorkspaceOrders({
      workspaceId: input.workspaceId,
      batchIds,
      stagedOnly: true,
      batchMetaById,
    }),
    loadWorkspaceOrders({
      workspaceId: input.workspaceId,
      batchIds,
      shipmentDate,
      batchMetaById,
    }),
  ]);

  const scheduled = shipmentOrders.filter(order => order.warehouseStatus === 'scheduled');
  if (scheduled.length) {
    const { data, error } = await createServiceSupabase().rpc('marketplace_scalev_dispatch_states', {
      p_workspace: input.workspaceId,
      p_order_ids: scheduled.map(order => order.id),
    });
    if (error) throw error;
    for (const order of scheduled) order.dispatchState = data?.[order.id] ?? 'uncertain';
  }
  return {
    shipmentDate,
    summary: {
      stagedCount: stagedOrders.length,
      scheduledCount: shipmentOrders.filter((order) => order.warehouseStatus === 'scheduled').length,
      holdCount: shipmentOrders.filter((order) => order.warehouseStatus === 'hold').length,
      canceledCount: shipmentOrders.filter((order) => order.warehouseStatus === 'canceled').length,
    },
    stagedOrders,
    shipmentOrders,
  };
}

export async function updateMarketplaceIntakeWorkspace(input: MarketplaceIntakeWorkspaceUpdateInput) {
  const orderIds = Array.from(new Set(
    (input.orderIds || [])
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id) && id > 0),
  ));
  if (orderIds.length === 0) {
    throw new Error('Pilih minimal satu order untuk diubah.');
  }

  if (!['staged', 'scheduled', 'hold', 'canceled'].includes(String(input.warehouseStatus || ''))) {
    throw new Error('Status warehouse tidak valid.');
  }

  const shipmentDate = input.warehouseStatus === 'staged'
    ? null
    : normalizeShipmentDate(String(input.shipmentDate || ''));

  const normalizedSourceKey = cleanText(input.sourceKey);
  const sourceConfigs = !normalizedSourceKey || normalizedSourceKey === 'all'
    ? await listWorkspaceMarketplaceIntakeSourceConfigs(input.workspaceId)
    : [await resolveMarketplaceIntakeSourceConfig(input.workspaceId, normalizedSourceKey)];
  const batchMetaById = await loadWorkspaceBatchMeta(input.workspaceId, sourceConfigs);
  const allowedBatchIds = new Set<number>(batchMetaById.keys());
  const svc = createServiceSupabase();
  const existingRes = await svc
    .from('marketplace_intake_orders')
    .select('id, batch_id')
    .eq('workspace_id', input.workspaceId)
    .in('id', orderIds);

  if (existingRes.error) {
    if (isMissingTableError(existingRes.error)) throw new Error(getMissingSchemaMessage());
    throw existingRes.error;
  }

  const rows = existingRes.data || [];
  if (rows.length !== orderIds.length) {
    throw new Error('Sebagian order workspace tidak ditemukan.');
  }

  for (const row of rows) {
    const batchId = Number((row as any).batch_id || 0);
    if (!allowedBatchIds.has(batchId)) {
      throw new Error('Ada order yang tidak termasuk workspace marketplace yang sedang aktif.');
    }
  }

  const updateRes = await svc
    .from('marketplace_intake_orders')
    .update({
      shipment_date: shipmentDate,
      warehouse_status: input.warehouseStatus,
      warehouse_note: cleanText(input.warehouseNote),
      warehouse_updated_at: new Date().toISOString(),
      warehouse_updated_by_email: input.updatedByEmail,
    })
    .eq('workspace_id', input.workspaceId)
    .in('id', orderIds);

  if (updateRes.error) {
    if (isMissingTableError(updateRes.error)) throw new Error(getMissingSchemaMessage());
    throw updateRes.error;
  }

  return {
    updatedCount: orderIds.length,
    shipmentDate,
    warehouseStatus: input.warehouseStatus,
  };
}
