import { fetchOrderDetail, clearProductMappingCache, type StoreType } from './scalev-api';
import { createServiceSupabase } from './service-supabase';
import { requireExplicitWorkspaceId } from './workspace-scope';
import { processScalevSyncOrder } from './scalev-sync-order';
import { createDraftChecker, draftOwnerConflict, draftReviewSummary, isInactiveDraft, recentDraftHistory } from './scalev-draft-check';
import { extractScalevNumericId, normalizeScalevNumericId } from './scalev-id';

export { buildScalevIdUpdate } from './scalev-sync-order';

export type ScalevSyncMode = 'full' | 'date' | 'order_id' | 'repair';

export type ScalevSyncOptions = {
  workspaceId: string;
  syncMode?: ScalevSyncMode;
  targetDate?: string | null;
  targetOrderIds?: string[] | null;
  startAfterId?: number | null;
  maxPendingOrders?: number | null;
  skipWarehouseReconcile?: boolean;
  checkHistoricalDrafts?: boolean;
};

export type ScalevSyncResult = {
  success: boolean;
  sync_mode: ScalevSyncMode;
  pending_checked: number;
  orders_updated: number;
  orders_repaired: number;
  orders_still_pending: number;
  orders_errored: number;
  drafts_confirmed: number;
  drafts_for_review: number;
  draft_checks_reused: number;
  duration_ms: number;
  has_more: boolean;
  next_after_id: number | null;
  details: Array<Record<string, any>>;
};

export const DEFAULT_FULL_SYNC_BATCH_LIMIT = 100;
const MAX_FULL_SYNC_BATCH_LIMIT = 250;

export function scalevSyncStatus(succeeded: number, errors: number, reviews: number) {
  if (errors > 0 && succeeded === 0 && reviews === 0) return 'failed';
  return errors > 0 || reviews > 0 ? 'partial' : 'success';
}

export function normalizeFullSyncBatchLimit(value: number | null | undefined): number {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_FULL_SYNC_BATCH_LIMIT;
  return Math.min(parsed, MAX_FULL_SYNC_BATCH_LIMIT);
}

export function trimFullSyncBatch<T extends { id?: number | null }>(
  rows: T[],
  batchLimit: number,
): { rows: T[]; hasMore: boolean; nextAfterId: number | null } {
  const normalizedLimit = normalizeFullSyncBatchLimit(batchLimit);
  const hasMore = rows.length > normalizedLimit;
  const batchRows = hasMore ? rows.slice(0, normalizedLimit) : rows.slice();
  const lastRow = batchRows[batchRows.length - 1];
  const nextAfterId = Number(lastRow?.id || 0);

  return {
    rows: batchRows,
    hasMore,
    nextAfterId: Number.isFinite(nextAfterId) && nextAfterId > 0 ? nextAfterId : null,
  };
}

export function getScalevSyncConcurrency(syncMode: ScalevSyncMode): number {
  // Repair writes terminal lines and fires several summary triggers. Keeping it
  // serial avoids spending the database statement timeout waiting on our own
  // per-workspace advisory lock.
  return syncMode === 'repair' ? 1 : 5;
}

export function buildScalevRepairPayload(dbOrder: any): any | null {
  const rawData = dbOrder?.raw_data;
  if (!rawData || typeof rawData !== 'object') return null;
  if (!Array.isArray(rawData.orderlines) || rawData.orderlines.length === 0) return null;

  return {
    ...rawData,
    id: extractScalevNumericId(rawData) || normalizeScalevNumericId(dbOrder.scalev_id),
    order_id: rawData.order_id || dbOrder.order_id || null,
    status: dbOrder.status || rawData.status || null,
    store: rawData.store || (dbOrder.store_name ? { name: dbOrder.store_name } : null),
    external_id: rawData.external_id || dbOrder.external_id || null,
    platform: rawData.platform || dbOrder.platform || null,
    financial_entity: rawData.financial_entity || dbOrder.financial_entity || null,
    shipped_time: dbOrder.shipped_time || rawData.shipped_time || null,
    completed_time: dbOrder.completed_time || rawData.completed_time || null,
    pending_time: dbOrder.pending_time || rawData.pending_time || null,
    is_purchase_fb: rawData.is_purchase_fb ?? dbOrder.is_purchase_fb ?? false,
    is_purchase_tiktok: rawData.is_purchase_tiktok ?? dbOrder.is_purchase_tiktok ?? false,
    is_purchase_kwai: rawData.is_purchase_kwai ?? dbOrder.is_purchase_kwai ?? false,
  };
}

async function filterOrdersMissingLines(
  svc: any,
  workspaceId: string,
  orders: any[],
): Promise<any[]> {
  if (orders.length === 0) return [];

  const idsWithLines = new Set<number>();
  const chunkSize = 200;
  for (let i = 0; i < orders.length; i += chunkSize) {
    const chunk = orders.slice(i, i + chunkSize).map((order) => order.id);
    const { data, error } = await svc
      .from('scalev_order_lines')
      .select('scalev_order_id')
      .eq('workspace_id', workspaceId)
      .in('scalev_order_id', chunk)
      .limit(10000);
    if (error) throw error;
    (data || []).forEach((row: { scalev_order_id: number }) => idsWithLines.add(row.scalev_order_id));
  }

  return orders.filter((order) => !idsWithLines.has(order.id));
}

function getSyncLogType(syncMode: ScalevSyncMode) {
  return syncMode === 'full'
    ? 'pending_reconcile'
    : syncMode === 'repair'
      ? 'repair_missing_lines'
      : `targeted_${syncMode}`;
}

export async function runScalevSync(options: ScalevSyncOptions): Promise<ScalevSyncResult> {
  const startTime = Date.now();
  const startedAt = new Date().toISOString();
  const syncMode: ScalevSyncMode = options.syncMode || 'full';
  const targetDate = options.targetDate || null;
  const targetOrderIds = options.targetOrderIds || null;
  const startAfterId = Math.floor(Number(options.startAfterId || 0)) || null;
  const maxPendingOrders = normalizeFullSyncBatchLimit(options.maxPendingOrders);
  const skipWarehouseReconcile = options.skipWarehouseReconcile === true;
  const checkDrafts = syncMode === 'full' && options.checkHistoricalDrafts === true;
  const svc = createServiceSupabase();
  const workspaceId = requireExplicitWorkspaceId(options.workspaceId, 'ScaleV sync');

  let pendingOrdersCount = 0;
  let logId: number | null = null;
  let hasMore = false;
  let nextAfterId: number | null = null;

  try {
    const [bizRes, taxRes, storeRes] = await Promise.all([
      svc.from('scalev_webhook_businesses')
        .select('id, updated_at, business_code, business_name, api_key, tax_rate_name, scalev_business_uid')
        .eq('workspace_id', workspaceId)
        .eq('is_active', true)
        .not('api_key', 'is', null),
      svc.from('tax_rates')
        .select('name, rate')
        .eq('workspace_id', workspaceId)
        .order('effective_from', { ascending: false }),
      svc.from('scalev_store_channels')
        .select('store_name, store_type, business_id, channel_override')
        .eq('workspace_id', workspaceId)
        .eq('is_active', true),
    ]);

    if (bizRes.error) throw bizRes.error;
    if (taxRes.error) throw taxRes.error;
    if (storeRes.error) throw storeRes.error;

    const businesses = (bizRes.data || []).filter((business: { api_key: string | null }) => business.api_key);

    const taxRatesMap = new Map<string, { rate: number; divisor: number }>();
    for (const row of taxRes.data || []) {
      if (!taxRatesMap.has(row.name)) {
        const rate = Number(row.rate);
        taxRatesMap.set(row.name, { rate, divisor: 1 + rate / 100 });
      }
    }
    taxRatesMap.set('NONE', { rate: 0, divisor: 1.0 });

    if (businesses.length === 0) throw new Error('No businesses with API keys configured');

    const storeTypeMap = new Map<string, StoreType>();
    const channelOverrideMap = new Map<string, string>();
    for (const row of storeRes.data || []) {
      const key = `${row.business_id}:${String(row.store_name || '').toLowerCase()}`;
      storeTypeMap.set(key, row.store_type as StoreType);
      if (row.channel_override) {
        channelOverrideMap.set(key, row.channel_override);
      }
    }

    let pendingOrders: any[] = [];
    const lightCols = 'id, order_id, scalev_id, status, store_name, business_code, source, platform, external_id, financial_entity, shipped_time, completed_time, pending_time, is_purchase_fb, is_purchase_tiktok, is_purchase_kwai, raw_data';

    if (syncMode === 'order_id' && targetOrderIds && targetOrderIds.length > 0) {
      const { data, error } = await svc
        .from('scalev_orders')
        .select(lightCols)
        .eq('workspace_id', workspaceId)
        .in('order_id', targetOrderIds);
      if (error) throw error;
      pendingOrders = data || [];
    } else if (syncMode === 'date' && targetDate) {
      const dayStart = `${targetDate}T00:00:00+07:00`;
      const dayEnd = `${targetDate}T23:59:59+07:00`;
      const { data, error } = await svc
        .from('scalev_orders')
        .select(lightCols)
        .eq('workspace_id', workspaceId)
        .gte('pending_time', dayStart)
        .lte('pending_time', dayEnd)
        .in('status', ['pending', 'ready', 'draft', 'confirmed', 'paid', 'processing', 'in_process']);
      if (error) throw error;
      pendingOrders = data || [];
    } else if (syncMode === 'repair' && targetOrderIds && targetOrderIds.length > 0) {
      const { data, error } = await svc
        .from('scalev_orders')
        .select(lightCols)
        .eq('workspace_id', workspaceId)
        .in('order_id', targetOrderIds)
        .in('status', ['shipped', 'completed']);
      if (error) throw error;
      pendingOrders = await filterOrdersMissingLines(svc, workspaceId, data || []);
    } else if (syncMode === 'repair' && targetDate) {
      const dayStart = `${targetDate}T00:00:00+07:00`;
      const dayEnd = `${targetDate}T23:59:59+07:00`;
      const { data: shippedForDate, error } = await svc
        .from('scalev_orders')
        .select(lightCols)
        .eq('workspace_id', workspaceId)
        .gte('shipped_time', dayStart)
        .lte('shipped_time', dayEnd)
        .in('status', ['shipped', 'completed']);
      if (error) throw error;
      pendingOrders = await filterOrdersMissingLines(svc, workspaceId, shippedForDate || []);
    } else {
      const columns = `${lightCols},created_at,synced_at,draft_time,paid_time,confirmed_time,canceled_time` as const;
      let query = svc
        .from('scalev_orders')
        .select(columns)
        .eq('workspace_id', workspaceId)
        .in('status', ['pending', 'ready', 'draft', 'confirmed', 'paid', 'processing', 'in_process']);

      if (startAfterId) {
        query = query.gt('id', startAfterId);
      }

      const { data, error } = await query
        .order('id', { ascending: true })
        .limit(maxPendingOrders + 1);
      if (error) throw error;

      const fullSyncBatch = trimFullSyncBatch(data || [], maxPendingOrders);
      pendingOrders = fullSyncBatch.rows;
      hasMore = fullSyncBatch.hasMore;
      nextAfterId = fullSyncBatch.nextAfterId;
    }
    pendingOrdersCount = pendingOrders.length;
    const history = checkDrafts
      ? await recentDraftHistory(svc, workspaceId, startAfterId, pendingOrders, startTime).catch(() => null)
      : [];
    const checkDraft = checkDrafts
      ? createDraftChecker(workspaceId, history ?? [], businesses, startTime)
      : null;

    const { data: logEntry } = await svc
      .from('scalev_sync_log')
      .insert({
        workspace_id: workspaceId,
        status: 'running',
        sync_type: getSyncLogType(syncMode),
        orders_fetched: pendingOrdersCount,
        orders_updated: 0,
        orders_inserted: 0,
        started_at: startedAt,
      })
      .select('id')
      .single();
    logId = logEntry?.id ?? null;

    clearProductMappingCache(workspaceId);

    const bizApiKeys = new Map<string, { api_key: string; base_url: string }>();
    for (const business of businesses) {
      bizApiKeys.set(business.business_code, { api_key: business.api_key, base_url: 'https://api.scalev.id/v2' });
    }

    const storeToBizId = new Map<string, number>();
    for (const row of storeRes.data || []) {
      storeToBizId.set(String(row.store_name || '').toLowerCase(), row.business_id);
    }

    const bizIdToCode = new Map<number, string>();
    const bizCodeToId = new Map<string, number>();
    const bizCodeToTaxRateName = new Map<string, string>();
    for (const business of businesses) {
      bizIdToCode.set(business.id, business.business_code);
      bizCodeToId.set(business.business_code, business.id);
      bizCodeToTaxRateName.set(business.business_code, business.tax_rate_name || 'PPN');
    }

    let updatedCount = 0;
    let stillPendingCount = 0;
    let erroredCount = 0;
    let confirmedDrafts = 0;
    let draftsForReview = 0;
    let reusedChecks = 0;
    const details: Array<Record<string, any>> = [];
    const errors: string[] = [];
    if (!history) errors.push('Riwayat draf tidak tersedia. Pemeriksaan menggunakan API v2 bisnis asal.');

    const processing = {
      svc, workspaceId, storeTypeMap, channelOverrideMap, bizCodeToId, bizCodeToTaxRateName,
      taxRatesMap, details, skipWarehouseReconcile,
      forceUpdate: syncMode === 'order_id' || syncMode === 'repair',
      lightweight: syncMode === 'full' || syncMode === 'date',
    };

    async function syncOneOrder(dbOrder: any) {
      try {
        const check = await checkDraft?.(dbOrder);
        if (check) {
          details.push(check);
          if (check.reused) reusedChecks++;
          if (check.draft_resolution === 'confirmed_draft') {
            confirmedDrafts++;
            stillPendingCount++;
          } else if (check.draft_resolution === 'lookup_failed') {
            erroredCount++;
            errors.push(dbOrder.order_id + ': pemeriksaan draf ScaleV gagal');
          } else {
            draftsForReview++;
          }
          return;
        }
        const repairPayload = syncMode === 'repair'
          ? buildScalevRepairPayload(dbOrder)
          : null;
        let scalevId = normalizeScalevNumericId(dbOrder.scalev_id)
          || extractScalevNumericId(dbOrder.raw_data)
          || null;

        const scopedDraft = checkDrafts && isInactiveDraft(dbOrder, startTime);
        if (scalevId && !dbOrder.scalev_id && !scopedDraft) {
          const { error: scalevIdError } = await svc
            .from('scalev_orders')
            .update({ scalev_id: String(scalevId) })
            .eq('id', dbOrder.id)
            .eq('workspace_id', workspaceId);
          if (scalevIdError) throw scalevIdError;
          dbOrder.scalev_id = String(scalevId);
        }

        if (!scalevId && dbOrder.order_id && dbOrder.order_id.length < 20 && /[A-Z]/.test(dbOrder.order_id)) {
          scalevId = dbOrder.order_id;
        }

        if (!scalevId && !repairPayload) {
          details.push({
            order_id: dbOrder.order_id,
            store_name: dbOrder.store_name,
            business_code: dbOrder.business_code,
            error: 'No Scalev ID available',
          });
          erroredCount++;
          return;
        }

        let bizCode = dbOrder.business_code;
        if (!bizCode && dbOrder.store_name) {
          const bizId = storeToBizId.get(String(dbOrder.store_name).toLowerCase());
          if (bizId) {
            bizCode = bizIdToCode.get(bizId) || null;
          }
        }

        if (!bizCode || !bizApiKeys.has(bizCode)) {
          if (repairPayload) {
            details.push({
              order_id: dbOrder.order_id,
              store_name: dbOrder.store_name,
              business_code: dbOrder.business_code,
              error: 'No configured business available for raw-data repair',
            });
            erroredCount++;
            return;
          }

          let found = false;
          for (const [code, config] of bizApiKeys) {
            try {
              const apiOrder = await fetchOrderDetail(config.api_key, config.base_url, String(scalevId));
              if (apiOrder) {
                await svc
                  .from('scalev_orders')
                  .update({ business_code: code })
                  .eq('id', dbOrder.id)
                  .eq('workspace_id', workspaceId);
                dbOrder.business_code = code;
                await processScalevSyncOrder(processing, dbOrder, apiOrder);
                found = true;
                updatedCount++;
                break;
              }
            } catch {}
          }

          if (!found) {
            details.push({
              order_id: dbOrder.order_id,
              store_name: dbOrder.store_name,
              business_code: dbOrder.business_code,
              error: 'No matching business API key found',
            });
            erroredCount++;
          }
          return;
        }

        const config = bizApiKeys.get(bizCode);
        if (!config) {
          throw new Error(`Missing Scalev config for business ${bizCode}`);
        }

        let apiOrder: any = repairPayload;
        try {
          if (!apiOrder) {
            apiOrder = await fetchOrderDetail(config.api_key, config.base_url, String(scalevId));
          }
        } catch (apiErr: any) {
          if (/^Scalev API (?:error|returned code) 404:/.test(apiErr.message)) {
            details.push({
              order_id: dbOrder.order_id,
              store_name: dbOrder.store_name,
              business_code: bizCode,
              error: 'Order not found in Scalev (404)',
            });
          } else if (apiErr.message.includes('429')) {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            try {
              apiOrder = await fetchOrderDetail(config.api_key, config.base_url, String(scalevId));
            } catch {
              details.push({
                order_id: dbOrder.order_id,
                store_name: dbOrder.store_name,
                business_code: bizCode,
                error: `API error after retry: ${apiErr.message}`,
              });
              erroredCount++;
              return;
            }
          } else {
            details.push({
              order_id: dbOrder.order_id,
              store_name: dbOrder.store_name,
              business_code: bizCode,
              error: `API error: ${apiErr.message}`,
            });
            erroredCount++;
            return;
          }
          if (!apiOrder) {
            erroredCount++;
            return;
          }
        }

        if (scopedDraft) {
          const owner = businesses.find(b => b.business_code === bizCode);
          const mismatch = !owner || draftOwnerConflict(dbOrder, owner, apiOrder);
          const ambiguous = apiOrder?.order_id !== dbOrder.order_id || !apiOrder?.status;
          // A page shift can erase evidence of earlier holds. A stale draft
          // must never post to Warehouse on the basis of a status change.
          if (mismatch || ambiguous || apiOrder.status !== 'draft') {
            draftsForReview++;
            details.push({ order_id: dbOrder.order_id, business_code: bizCode,
              draft_resolution: mismatch ? 'business_mismatch' : ambiguous ? 'ambiguous' : 'changed_status' });
            return;
          }
          stillPendingCount++;
          return;
        }
        const result = await processScalevSyncOrder(processing, dbOrder, apiOrder);
        if (result === 'updated') updatedCount++;
        if (result === 'still_pending') stillPendingCount++;
      } catch (err: any) {
        details.push({
          order_id: dbOrder.order_id,
          store_name: dbOrder.store_name,
          business_code: dbOrder.business_code,
          error: err.message,
        });
        errors.push(`${dbOrder.order_id}: ${err.message}`);
        erroredCount++;
      }
    }

    const batchSize = getScalevSyncConcurrency(syncMode);
    for (let i = 0; i < pendingOrders.length; i += batchSize) {
      const batch = pendingOrders.slice(i, i + batchSize);
      await Promise.all(batch.map(syncOneOrder));
    }

    const repairedCount = syncMode === 'repair' ? updatedCount : 0;

    if (logId) {
      const succeededCount = updatedCount + stillPendingCount;
      if (draftsForReview) errors.unshift(draftsForReview + ' draf perlu ditinjau (' + draftReviewSummary(details) + ').');
      await svc.from('scalev_sync_log').update({
        status: scalevSyncStatus(succeededCount, erroredCount, draftsForReview),
        orders_updated: updatedCount,
        error_message: errors.length > 0 ? errors.join('; ') : null,
        completed_at: new Date().toISOString(),
      }).eq('id', logId)
        .eq('workspace_id', workspaceId);
    }

    return {
      success: true,
      sync_mode: syncMode,
      pending_checked: pendingOrders.length,
      orders_updated: updatedCount,
      orders_repaired: repairedCount,
      orders_still_pending: stillPendingCount,
      orders_errored: erroredCount,
      drafts_confirmed: confirmedDrafts,
      drafts_for_review: draftsForReview,
      draft_checks_reused: reusedChecks,
      duration_ms: Date.now() - startTime,
      has_more: syncMode === 'full' ? hasMore : false,
      next_after_id: syncMode === 'full' ? nextAfterId : null,
      details,
    };
  } catch (err: any) {
    console.error('[scalev-sync] Fatal error:', err.message);
    try {
      const failedLog = {
        workspace_id: workspaceId,
        status: 'failed',
        sync_type: getSyncLogType(syncMode),
        orders_fetched: pendingOrdersCount,
        orders_updated: 0,
        orders_inserted: 0,
        error_message: err.message || 'Unknown fatal error',
        started_at: startedAt,
        completed_at: new Date().toISOString(),
      };
      if (logId) {
        await svc
          .from('scalev_sync_log')
          .update(failedLog)
          .eq('id', logId)
          .eq('workspace_id', workspaceId);
      } else {
        await svc.from('scalev_sync_log').insert(failedLog);
      }
    } catch (logErr: any) {
      console.error('[scalev-sync] Failed to persist fatal sync log:', logErr.message);
    }

    throw err;
  }
}
