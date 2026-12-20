import { isScalevNotFound, verifyMissingNumericOrder } from './scalev-reference-check';
import { normalizeFullSyncBatchLimit, parseScalevCursor, parseScalevTarget, selectScalevSyncPage, type ScalevSyncMode } from './scalev-sync-selection';
import { createSyncAccountResolver, verifySyncIdentity, writeSyncIdentity } from './scalev-sync-account';
import { fetchOrderDetail, clearProductMappingCache, type StoreType } from './scalev-api';
import { createServiceSupabase } from './service-supabase';
import { requireExplicitWorkspaceId } from './workspace-scope';
import { processScalevSyncOrder } from './scalev-sync-order';
import { createDraftChecker, draftOwnerConflict, draftReviewSummary, isInactiveDraft, recentDraftHistory } from './scalev-draft-check';
import { extractScalevNumericId, normalizeScalevNumericId } from './scalev-id';

export { buildScalevIdUpdate } from './scalev-sync-order';

export { DEFAULT_FULL_SYNC_BATCH_LIMIT, normalizeFullSyncBatchLimit, trimFullSyncBatch } from './scalev-sync-selection';
export type { ScalevSyncMode } from './scalev-sync-selection';

export type ScalevSyncOptions = {
  checkLease?: () => Promise<void>;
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

export function scalevSyncStatus(succeeded: number, errors: number, reviews: number) {
  if (errors > 0 && succeeded === 0 && reviews === 0) return 'failed';
  return errors > 0 || reviews > 0 ? 'partial' : 'success';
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
  const target = parseScalevTarget(options.syncMode, options.targetDate, options.targetOrderIds);
  const { syncMode } = target;
  const startAfterId = parseScalevCursor(options.startAfterId);
  const maxPendingOrders = normalizeFullSyncBatchLimit(options.maxPendingOrders);
  const skipWarehouseReconcile = options.skipWarehouseReconcile === true;
  const checkDrafts = syncMode === 'full' && options.checkHistoricalDrafts === true;
  const svc = createServiceSupabase();
  const workspaceId = requireExplicitWorkspaceId(options.workspaceId, 'ScaleV sync');

  let pendingOrdersCount = 0;
  let logId: number | null = null;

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

    const page = await selectScalevSyncPage(
      svc, workspaceId, target, startAfterId, maxPendingOrders,
    );
    const { rows: pendingOrders, hasMore, nextAfterId } = page;
    pendingOrdersCount = pendingOrders.length;
    const history = checkDrafts && page.full
      ? await recentDraftHistory(svc, workspaceId, startAfterId, page.rows, startTime).catch(() => null)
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

    const resolveAccount = createSyncAccountResolver(businesses, storeRes.data || []);
    const bizCodeToId = new Map<string, number>();
    const bizCodeToTaxRateName = new Map<string, string>();
    for (const business of businesses) {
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
      checkLease: options.checkLease, svc, workspaceId, storeTypeMap, channelOverrideMap, bizCodeToId, bizCodeToTaxRateName,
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

        const owner = resolveAccount(dbOrder, syncMode === 'repair');
        const bizCode = owner.business_code;
        let apiOrder: any = repairPayload;
        try {
          if (!apiOrder) {
            apiOrder = await fetchOrderDetail(owner.api_key, 'https://api.scalev.id/v2', String(scalevId));
          }
        } catch (apiErr: any) {
          if (isScalevNotFound(apiErr)) {
            if (syncMode === 'full' && await verifyMissingNumericOrder(dbOrder, owner, String(scalevId), options.checkLease)) {
              details.push({ order_id: dbOrder.order_id, business_code: bizCode, action: 'reference_verified' });
              stillPendingCount++;
              return;
            }
            details.push({
              order_id: dbOrder.order_id,
              store_name: dbOrder.store_name,
              business_code: bizCode,
              error: 'Order not found in Scalev (404)',
            });
          } else if (apiErr.message.includes('429')) {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            try {
              apiOrder = await fetchOrderDetail(owner.api_key, 'https://api.scalev.id/v2', String(scalevId));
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
          const mismatch = draftOwnerConflict(dbOrder, owner, apiOrder);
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
        verifySyncIdentity(dbOrder, owner, apiOrder);
        await options.checkLease?.();
        const scopedOrder = await writeSyncIdentity(svc, workspaceId, dbOrder, owner);
        const result = await processScalevSyncOrder(processing, scopedOrder, apiOrder);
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
      await options.checkLease?.();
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
