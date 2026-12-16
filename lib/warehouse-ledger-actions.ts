'use server';

import {
  type WarehouseRtsAllocationSnapshot, type WarehouseRtsReturnMode,
  buildWarehouseRtsItemStoredNotes, sanitizeWarehouseRtsReturnMode,
} from './warehouse-rts-notes';
import {
  fetchScalevOrdersForDate, fetchOutstandingLedgerByOrderProduct, readDailyQueuePage,
  type ScalevOrderLineForWarehouse,
  type WarehouseUndeductedOrderIssue, type WarehouseUndeductedOrdersResult,
} from './warehouse-daily-orders-internal';
import {
  mapsEqualWithTolerance, postOrderReconciliation,
} from './warehouse-reconciliation-internal';
import {
  assessScalevOrderWarehouseState, buildWarehouseIssueSummary, isScalevOrderBeforeWarehouseGoLive,
  isScalevOrderOnOrAfterWarehouseGoLive, isTerminalScalevOrderStatus, loadScalevOrderWarehouseSnapshot,
  loadWarehouseReconcileMode, resolveIndependentWorkspaceOrderState,
} from './warehouse-order-state-internal';
import { reconcileScalevOrderWarehouse } from './warehouse-order-sync-internal';
import { loadBackfillOrders } from './warehouse-backfill-internal';
import { readDailyDeductionLog } from './warehouse-deduction-log-internal';
export type { WarehouseUndeductedOrderIssue, WarehouseUndeductedOrdersResult } from './warehouse-daily-orders-internal';
import { loadWarehouseProductsByIds } from './warehouse-products-internal';
import {
  getStockReclassRequests as getStockReclassRequestsAction,
  getWarehouseProductOperationalProfiles as getWarehouseProductOperationalProfilesAction,
  createStockReclassRequest as createStockReclassRequestAction,
  approveStockReclassRequest as approveStockReclassRequestAction,
  rejectStockReclassRequest as rejectStockReclassRequestAction,
} from './warehouse-reclass-actions';

import {
  recordStockIn as recordStockInAction,
  recordStockOut as recordStockOutAction,
  recordStockRTS as recordStockRTSAction,
  recordStockAdjust as recordStockAdjustAction,
  recordTransfer as recordTransferAction,
  recordConversion as recordConversionAction,
  recordDispose as recordDisposeAction,
  createBatch as createBatchAction,
} from './warehouse-stock-movement-actions';
import {
  getCurrentUserName,
  formatNotification,
  notifyDirekturs,
} from './warehouse-notifications';

import {
  getActiveSOSession as getActiveSOSessionAction,
  getSOSessionItems as getSOSessionItemsAction,
  createStockOpnameSession as createStockOpnameSessionAction,
  saveStockOpnameCounts as saveStockOpnameCountsAction,
  submitSOForReview as submitSOForReviewAction,
  revertSOToCounting as revertSOToCountingAction,
  approveStockOpname as approveStockOpnameAction,
  cancelSOSession as cancelSOSessionAction,
} from './warehouse-stock-opname-actions';
import {
  QUANTITY_EPSILON,
  getCurrentUserId,
  getWarehouseMutationErrorMessage,
  type WarehouseMutationResult,
  getBatchOrThrow,
} from './warehouse-ledger-internal';

import { getWarehouseGoLiveState as getWarehouseGoLiveStateAction } from './warehouse-stock-read-actions';
import { getStockBalance as getStockBalanceAction } from './warehouse-stock-read-actions';
import { getWipEventHistory as getWipEventHistoryAction } from './warehouse-stock-read-actions';
import { getStockByBatch as getStockByBatchAction } from './warehouse-stock-read-actions';
import { getLedgerHistory as getLedgerHistoryAction } from './warehouse-stock-read-actions';
import { getLedgerQuantitySum as getLedgerQuantitySumAction } from './warehouse-stock-read-actions';
import { getDailyMovementSummary as getDailyMovementSummaryAction } from './warehouse-stock-read-actions';
import { getBatches as getBatchesAction } from './warehouse-stock-read-actions';
import { getProductsFull as getProductsFullAction } from './warehouse-product-actions';
import { getProducts as getProductsAction } from './warehouse-product-actions';
import { createProduct as createProductAction } from './warehouse-product-actions';
import { updateProduct as updateProductAction } from './warehouse-product-actions';
import { deactivateProduct as deactivateProductAction } from './warehouse-product-actions';
import { getVendors as getVendorsAction } from './warehouse-vendor-actions';
import { createVendor as createVendorAction } from './warehouse-vendor-actions';
import { updateVendor as updateVendorAction } from './warehouse-vendor-actions';
import { deleteVendor as deleteVendorAction } from './warehouse-vendor-actions';
import { getScalevMappings as getScalevMappingsAction } from './warehouse-scalev-mapping-actions';
import { getScalevFrequencies as getScalevFrequenciesAction } from './warehouse-scalev-mapping-actions';
import { getScalevPriceTiers as getScalevPriceTiersAction } from './warehouse-scalev-mapping-actions';
import { updateScalevMapping as updateScalevMappingAction } from './warehouse-scalev-mapping-actions';
import { syncScalevProductNames as syncScalevProductNamesAction } from './warehouse-scalev-mapping-actions';
import { getWarehouseBusinessMappings as getWarehouseBusinessMappingsAction } from './warehouse-business-mapping-actions';
import { updateWarehouseBusinessMapping as updateWarehouseBusinessMappingAction } from './warehouse-business-mapping-actions';
import { createWarehouseBusinessMapping as createWarehouseBusinessMappingAction } from './warehouse-business-mapping-actions';
import { removeWarehouseBusinessMapping as removeWarehouseBusinessMappingAction } from './warehouse-business-mapping-actions';

import { createServiceSupabase } from './supabase-server';
import { normalizeScalevRuntimeIdentifier } from './warehouse-catalog-identifiers';
import { formatBusinessTargetLabel, resolveWarehouseTargetsForOrder } from './warehouse-order-targets-internal';
import { recordWarehouseActivityLog } from './warehouse-activity-log-actions';
import {
  requireWarehousePermission,
  assertWarehouseProductOwnership,
  assertWarehouseBatchOwnership,
  requireWarehouseAccess,
} from './warehouse-access';
import {
  isWarehouseGoLiveActive,
  loadWarehouseGoLiveAt,
  isDateBeforeWarehouseGoLive,
  isWarehouseGoLiveDate,
} from './warehouse-go-live';

const WAREHOUSE_RETURN_TARGET_TOKEN_STOPWORDS = new Set([
  'fg',
  'sachet',
  'packaging',
  'wip',
  'material',
  'bonus',
  'other',
  'non',
  'stiker',
  'sticker',
  'pcs',
  'box',
]);

function tokenizeWarehouseReturnTargetName(value: string | null | undefined) {
  return normalizeScalevRuntimeIdentifier(value)
    .split(' ')
    .map((token) => token.trim())
    .filter((token) => token && !WAREHOUSE_RETURN_TARGET_TOKEN_STOPWORDS.has(token));
}

function scoreWarehouseRtsReturnTarget(source: any, candidate: any) {
  if (!source || !candidate) return 0;
  if (Number(source.id) === Number(candidate.id)) return 10000;

  const sourceTokens = tokenizeWarehouseReturnTargetName(source.name);
  const candidateTokens = tokenizeWarehouseReturnTargetName(candidate.name);
  const candidateSet = new Set(candidateTokens);
  let score = 0;

  for (const token of sourceTokens) {
    if (candidateSet.has(token)) score += /^\d+$/.test(token) ? 40 : 90;
  }

  if (candidate.category === source.category) score += 15;
  if (candidate.category === 'wip') score += 18;
  if (candidate.category === 'wip_material') score += 16;
  if (candidate.category === 'packaging') score += 10;
  if (candidate.category === 'sachet') score += 12;

  return score;
}

function buildWarehouseIssueSummaryFromState(args: {
  orderId: string;
  businessCode?: string | null;
  productLines: ScalevOrderLineForWarehouse[];
  unmappedProducts: string[];
  mapping: { deduct_entity: string; deduct_warehouse: string } | null;
  allowedMappings?: Array<{ deduct_entity: string; deduct_warehouse: string }> | null;
}) {
  if (args.productLines.length === 0) {
    return {
      problem: 'no_order_lines',
      problem_detail: `Order ${args.orderId} tidak punya order lines`,
    };
  }

  if (!args.mapping) {
    return {
      problem: 'no_business_mapping',
      problem_detail: `Order ${args.orderId} belum punya seller/origin registry yang lengkap untuk deduction owner-aware.`,
    };
  }

  if (args.unmappedProducts.length > 0) {
    const allowedSummary = (args.allowedMappings || []).length > 0
      ? ` Target diizinkan: ${(args.allowedMappings || []).map(formatBusinessTargetLabel).join(', ')}.`
      : '';
    return {
      problem: 'no_product_mapping',
      problem_detail: `Produk belum punya owner item mapping atau origin registry yang valid: ${args.unmappedProducts.join(', ')}.${allowedSummary}`.replace(/\.\s+Target/, '. Target'),
    };
  }

  return {
    problem: 'unknown',
    problem_detail: 'Deduction warehouse belum sinkron dengan shipment Scalev',
  };
}

export async function getStockReclassRequests(...args: Parameters<typeof getStockReclassRequestsAction>) {
  return getStockReclassRequestsAction(...args);
}

export async function getWarehouseProductOperationalProfiles(...args: Parameters<typeof getWarehouseProductOperationalProfilesAction>) {
  return getWarehouseProductOperationalProfilesAction(...args);
}

export async function createStockReclassRequest(...args: Parameters<typeof createStockReclassRequestAction>) {
  return createStockReclassRequestAction(...args);
}

export async function approveStockReclassRequest(...args: Parameters<typeof approveStockReclassRequestAction>) {
  return approveStockReclassRequestAction(...args);
}

export async function rejectStockReclassRequest(...args: Parameters<typeof rejectStockReclassRequestAction>) {
  return rejectStockReclassRequestAction(...args);
}

export async function getScalevAttributionProfiles(scalevProductNames?: string[]) {
  await requireWarehouseAccess('Mapping Scalev Attribution');
  const svc = createServiceSupabase();
  let query = svc
    .from('v_warehouse_scalev_attribution_profiles')
    .select('*')
    .order('scalev_product_name');

  if (scalevProductNames && scalevProductNames.length > 0) {
    query = query.in('scalev_product_name', Array.from(new Set(scalevProductNames.filter(Boolean))));
  }

  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

export async function getWarehouseRTSReturnTargets(sourceProductId: number) {
  const { workspaceId } = await requireWarehouseAccess('Verifikasi RTS');
  const svc = createServiceSupabase();
  const { data: sourceProduct, error: sourceErr } = await svc
    .from('warehouse_products')
    .select('id, name, category, entity, warehouse, unit, is_active')
    .eq('id', sourceProductId)
    .eq('owner_workspace_id', workspaceId)
    .maybeSingle();
  if (sourceErr) throw sourceErr;
  if (!sourceProduct) throw new Error('Produk sumber RTS tidak ditemukan.');

  const { data: candidateRows, error: candidateErr } = await svc
    .from('warehouse_products')
    .select('id, name, category, entity, warehouse, unit, is_active')
    .eq('owner_workspace_id', workspaceId)
    .eq('entity', sourceProduct.entity)
    .eq('warehouse', sourceProduct.warehouse)
    .eq('is_active', true)
    .in('category', ['wip', 'wip_material'])
    .order('category')
    .order('name');
  if (candidateErr) throw candidateErr;

  return (candidateRows || [])
    .map((row: any) => ({
      ...row,
      id: Number(row.id),
      related_score: scoreWarehouseRtsReturnTarget(sourceProduct, row),
      is_source_product: Number(row.id) === Number(sourceProduct.id),
    }))
    .sort((left: any, right: any) =>
      Number(right.related_score || 0) - Number(left.related_score || 0)
      || Number(right.is_source_product ? 1 : 0) - Number(left.is_source_product ? 1 : 0)
      || String(left.category || '').localeCompare(String(right.category || ''))
      || String(left.name || '').localeCompare(String(right.name || '')),
    );
}

export async function completeWarehouseRTSVerification(
  verificationId: number,
  payload: {
    items: Array<{
      itemId: number;
      expectedQty: number;
      mode?: WarehouseRtsReturnMode | null;
      restockQty?: number;
      targetBatchId?: number | null;
      allocations?: Array<{
        targetProductId: number;
        quantity: number;
        targetBatchId?: number | null;
        notes?: string | null;
      }>;
      notes?: string | null;
    }>;
    notes?: string | null;
  },
) : Promise<WarehouseMutationResult<{ verificationId: number }>> {
  try {
    const { workspaceId } = await requireWarehousePermission('wh:stock_masuk', 'Verifikasi RTS');
    const svc = createServiceSupabase();
    const userId = await getCurrentUserId();
    if (!userId) throw new Error('Pengguna tidak ditemukan.');

    const { data: verification, error: verificationErr } = await svc
      .from('warehouse_rts_verifications')
      .select('id, order_id, business_code, order_status, scope, status')
      .eq('id', verificationId)
      .eq('workspace_id', workspaceId)
      .single();
    if (verificationErr || !verification) throw new Error('Verifikasi RTS tidak ditemukan.');
    if (verification.status !== 'pending') {
      throw new Error('Verifikasi RTS ini tidak lagi berstatus pending.');
    }

    const { data: itemRows, error: itemsErr } = await svc
      .from('warehouse_rts_verification_items')
      .select(`
        id,
        warehouse_product_id,
        expected_qty,
        warehouse_products(id, name, category, entity, warehouse, unit)
      `)
      .eq('workspace_id', workspaceId)
      .eq('verification_id', verificationId)
      .order('id', { ascending: true });
    if (itemsErr) throw itemsErr;
    if (!itemRows || itemRows.length === 0) {
      throw new Error('Verifikasi RTS ini belum punya item yang bisa diproses. Benahi mapping produk/business lalu refresh queue RTS.');
    }

    const submittedById = new Map<number, {
      mode: WarehouseRtsReturnMode;
      restockQty: number;
      targetBatchId?: number | null;
      notes?: string | null;
      allocations: Array<{
        targetProductId: number;
        quantity: number;
        targetBatchId?: number | null;
        notes?: string | null;
      }>;
    }>();
    const stale = 'Daftar atau jumlah item RTS berubah. Muat ulang verifikasi.';
    if (!Array.isArray(payload.items) || payload.items.length !== itemRows.length) throw new Error(stale);
    const expected = new Map(itemRows.map(row => [Number(row.id), Number(row.expected_qty)]));
    for (const item of payload.items) {
      if (submittedById.has(item.itemId) || !Number.isFinite(item.expectedQty)
          || expected.get(item.itemId) !== item.expectedQty) throw new Error(stale);
      if (item.mode === 'decompose' ? !Array.isArray(item.allocations) : item.restockQty == null) {
        throw new Error('Jumlah hasil verifikasi RTS wajib diisi.');
      }
      submittedById.set(item.itemId, {
        mode: sanitizeWarehouseRtsReturnMode(item.mode),
        restockQty: Number(item.restockQty ?? 0),
        targetBatchId: item.targetBatchId == null ? null : Number(item.targetBatchId),
        notes: item.notes?.trim() || null,
        allocations: Array.isArray(item.allocations)
          ? item.allocations.map((allocation) => ({
              targetProductId: Number(allocation.targetProductId || 0),
              quantity: Number(allocation.quantity ?? 0),
              targetBatchId: allocation.targetBatchId == null ? null : Number(allocation.targetBatchId),
              notes: allocation.notes?.trim() || null,
            }))
          : [],
      });
    }

    const verificationItems = itemRows || [];
    const requestedTargetProductIds = new Set<number>();
    for (const submitted of Array.from(submittedById.values())) {
      if (submitted.mode === 'same_product') continue;
      for (const allocation of submitted.allocations) {
        if (allocation.targetProductId > 0 && allocation.quantity > QUANTITY_EPSILON) {
          requestedTargetProductIds.add(Number(allocation.targetProductId));
        }
      }
    }

    const targetProducts = await loadWarehouseProductsByIds(
      svc,
      Array.from(requestedTargetProductIds),
      workspaceId,
    );
    // Validate the entire verification before any batch, ledger or review writes.
    if (payload.notes != null && typeof payload.notes !== 'string') {
      throw new Error('Catatan verifikasi RTS harus berupa teks.');
    }
    const verificationNotes = payload.notes?.trim() || null;
    const plans = [];
    for (const item of verificationItems) {
      const receipts: Array<{
        productId: number; batchId: number; batchCode: string | null; quantity: number; notes: string;
      }> = [];
      const sourceProduct = item.warehouse_products as any;
      if (!sourceProduct) throw new Error('Produk sumber RTS tidak ditemukan.');

      const submitted = submittedById.get(Number(item.id));
      if (!submitted) throw new Error(stale);
      const expectedQty = Number(item.expected_qty || 0);
      const mode = sanitizeWarehouseRtsReturnMode(submitted.mode);
      const persistedAllocations: WarehouseRtsAllocationSnapshot[] = [];
      let restockQty = 0;
      let targetBatchCodeSnapshot: string | null = null;

      if (mode === 'same_product') {
        restockQty = Number(submitted.restockQty ?? 0);
        if (!Number.isFinite(restockQty)) throw new Error('Qty layak masuk tidak valid.');
        if (restockQty < 0) {
          throw new Error('Qty layak masuk tidak boleh negatif.');
        }
        if (restockQty - expectedQty > QUANTITY_EPSILON) {
          throw new Error('Qty layak masuk tidak boleh melebihi qty expected.');
        }
        if (restockQty > QUANTITY_EPSILON && !submitted.targetBatchId) {
          throw new Error('Batch tujuan wajib dipilih jika ada qty yang dikembalikan ke stok.');
        }

        if (restockQty > QUANTITY_EPSILON && submitted.targetBatchId) {
          const batch = await getBatchOrThrow(svc, Number(submitted.targetBatchId), Number(item.warehouse_product_id));
          targetBatchCodeSnapshot = batch.batch_code || null;
          receipts.push({
            productId: Number(item.warehouse_product_id),
            batchId: Number(submitted.targetBatchId),
            batchCode: targetBatchCodeSnapshot,
            quantity: restockQty,
            notes: [
              `RTS verified untuk order ${verification.order_id}`,
              verification.business_code ? `business ${verification.business_code}` : null,
              submitted.notes?.trim() || null,
            ].filter(Boolean).join(' • '),
          });

          persistedAllocations.push({
            warehouse_product_id: Number(item.warehouse_product_id),
            warehouse_product_name: sourceProduct.name || null,
            warehouse_product_category: sourceProduct.category || null,
            quantity: restockQty,
            target_batch_id: Number(submitted.targetBatchId),
            target_batch_code_snapshot: targetBatchCodeSnapshot,
            notes: submitted.notes?.trim() || null,
          });
        }
      } else {
        for (const allocation of submitted.allocations || []) {
          const quantity = Number(allocation.quantity ?? 0);
          if (!Number.isFinite(quantity)) throw new Error('Qty alokasi RTS tidak valid.');
          if (quantity < 0) {
            throw new Error('Qty alokasi RTS tidak boleh negatif.');
          }
          if (quantity <= QUANTITY_EPSILON) continue;
          if (!allocation.targetProductId) {
            throw new Error('Produk tujuan alokasi RTS wajib dipilih.');
          }
          if (!allocation.targetBatchId) {
            throw new Error('Batch tujuan wajib dipilih untuk setiap alokasi RTS.');
          }

          const targetProduct = targetProducts.get(Number(allocation.targetProductId));
          if (!targetProduct) {
            throw new Error('Produk tujuan alokasi RTS tidak ditemukan.');
          }
          if (
            targetProduct.entity !== sourceProduct.entity
            || targetProduct.warehouse !== sourceProduct.warehouse
          ) {
            throw new Error('Produk tujuan alokasi RTS harus berada di gudang/entity yang sama.');
          }

          const batch = await getBatchOrThrow(svc, Number(allocation.targetBatchId), Number(allocation.targetProductId));
          receipts.push({
            productId: Number(allocation.targetProductId),
            batchId: Number(allocation.targetBatchId),
            batchCode: batch.batch_code || null,
            quantity,
            notes: [
              `RTS decomposed untuk order ${verification.order_id}`,
              verification.business_code ? `business ${verification.business_code}` : null,
              `source ${sourceProduct.name || item.warehouse_product_id}`,
              allocation.notes?.trim() || submitted.notes?.trim() || null,
            ].filter(Boolean).join(' • '),
          });

          persistedAllocations.push({
            warehouse_product_id: Number(allocation.targetProductId),
            warehouse_product_name: targetProduct.name || null,
            warehouse_product_category: targetProduct.category || null,
            quantity,
            target_batch_id: Number(allocation.targetBatchId),
            target_batch_code_snapshot: batch.batch_code || null,
            notes: allocation.notes?.trim() || null,
          });
          restockQty += quantity;
        }

        if (restockQty - expectedQty > QUANTITY_EPSILON) {
          throw new Error('Total alokasi RTS tidak boleh melebihi qty expected.');
        }
      }

      const storedNotes = buildWarehouseRtsItemStoredNotes({
        userNotes: submitted.notes?.trim() || null,
        mode,
        allocations: persistedAllocations,
      });

      plans.push({
        itemId: Number(item.id),
        productId: Number(item.warehouse_product_id),
        expectedQty,
        mode,
        receipts,
        notes: storedNotes,
      });
    }

    const { data, error } = await svc.rpc('warehouse_complete_rts', {
      p_workspace_id: workspaceId,
      p_verification_id: verificationId,
      p_actor_id: userId,
      p_order_id: String(verification.order_id),
      p_notes: verificationNotes,
      p_plans: plans,
    });
    if (error) throw error;
    if (data?.verificationId !== verificationId || !Array.isArray(data.receipts)) {
      throw new Error('Hasil verifikasi RTS tidak tersedia.');
    }

    // Notify only for receipts that the database has committed.
    if (data.receipts.length) {
      const userName = await getCurrentUserName();
      for (const receipt of data.receipts) {
        void notifyDirekturs(workspaceId, formatNotification('Stock Masuk', receipt.name,
          receipt.quantity, `${receipt.warehouse} - ${receipt.entity}`, userName));
      }
    }

    return {
      success: true,
      data: { verificationId },
    };
  } catch (error) {
    return {
      success: false,
      error: getWarehouseMutationErrorMessage(error, 'Gagal menyelesaikan verifikasi RTS.'),
    };
  }
}

export async function repairPreGoLiveWrongAttributionOrder(orderId: string, scalevOrderDbId?: number | null) {
  const { workspaceId } = await requireWarehousePermission('wh:mapping_sync', 'Sync Deduction Gudang');
  const svc = createServiceSupabase();
  const order = await loadScalevOrderWarehouseSnapshot(svc, orderId, scalevOrderDbId, workspaceId);
  if (!order) throw new Error(`Order ${orderId} tidak ditemukan`);

  const goLiveAt = await loadWarehouseGoLiveAt(svc, workspaceId);
  if (isWarehouseGoLiveActive(goLiveAt) && !isScalevOrderBeforeWarehouseGoLive(order, goLiveAt)) {
    throw new Error(`Order ${orderId} bukan order pra-go-live.`);
  }

  const assessment = await assessScalevOrderWarehouseState(svc, order, workspaceId);
  const isTerminal = isTerminalScalevOrderStatus(order.status);
  if (!isTerminal) {
    return {
      action: 'skipped_non_terminal',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
    };
  }

  if (!assessment.mapping || assessment.productLines.length === 0) {
    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      ...buildWarehouseIssueSummary(assessment),
    };
  }

  if (assessment.unmappedProducts.length > 0) {
    return {
      action: 'partial',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: assessment.unmappedProducts,
      ...buildWarehouseIssueSummary(assessment),
    };
  }

  if (assessment.targets.length === 0) {
    return {
      action: 'unchanged',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: [],
    };
  }

  if (assessment.outstandingGroups.length === 0) {
    return {
      action: 'skipped_no_existing_ledger',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: [],
    };
  }

  const alreadyMatched = mapsEqualWithTolerance(assessment.outstandingByProduct, assessment.desiredByProduct);
  if (alreadyMatched) {
    return {
      action: 'unchanged',
      reversed: 0,
      deducted: 0,
      skipped: assessment.skippedIgnored,
      unmapped_products: [],
    };
  }

  const { reversed, deducted } = await postOrderReconciliation(
    svc, workspaceId, order, assessment.outstandingGroups, assessment.targets,
    'Deduction lama dibatalkan karena target produk warehouse salah.', 'repair', assessment.productLines,
  );

  await recordWarehouseActivityLog({
    scope: 'pre_go_live_ledger_repair',
    action: 'repair_wrong_attribution',
    screen: 'Daily Summary',
    summary: `Memperbaiki salah atribusi deduction order ${order.order_id}`,
    targetType: 'scalev_order',
    targetId: String(order.id),
    targetLabel: order.order_id,
    businessCode: order.business_code || null,
    changedFields: ['warehouse_deduction'],
    beforeState: {
      outstanding_by_product: Object.fromEntries(assessment.outstandingByProduct.entries()),
    },
    afterState: {
      desired_by_product: Object.fromEntries(assessment.desiredByProduct.entries()),
    },
    context: {
      reversed,
      deducted,
      shipped_time: order.shipped_time || null,
      completed_time: order.completed_time || null,
      targets: assessment.targets.map((target) => ({
        warehouse_product_id: target.warehouse_product_id,
        scalev_product_name: target.scalev_product_name,
        quantity: target.quantity,
        note_context: target.note_context,
      })),
    },
  });

  return {
    action: 'repaired_pre_go_live',
    reversed,
    deducted,
    skipped: assessment.skippedIgnored,
    unmapped_products: [],
  };
}

// ── Backfill warehouse deductions for shipped orders missing deductions ──
export async function backfillWarehouseDeductions(date: string) {
  const { workspaceId } = await requireWarehousePermission('wh:mapping_sync', 'Sync Deduction Gudang');
  const svc = createServiceSupabase();
  const goLiveAt = await loadWarehouseGoLiveAt(svc, workspaceId);
  const reconcileMode = await loadWarehouseReconcileMode(svc, workspaceId);
  if (!isWarehouseGoLiveActive(goLiveAt) || isDateBeforeWarehouseGoLive(date, goLiveAt)) {
    return { checked: 0, deducted: 0, reversed: 0, skipped: 0 };
  }

  const isGoLiveDay = isWarehouseGoLiveDate(date, goLiveAt);
  let orders = await loadBackfillOrders(svc, workspaceId, date, isGoLiveDay, reconcileMode);
  if (isGoLiveDay) {
    orders = orders.filter((order) => isScalevOrderOnOrAfterWarehouseGoLive(order, goLiveAt));
  }

  if (!orders || orders.length === 0) return { checked: 0, deducted: 0, reversed: 0, skipped: 0 };

  let totalDeducted = 0;
  let totalSkipped = 0;
  let totalReversed = 0;
  let checked = 0;

  for (const order of orders) {
    checked++;

    const result = await reconcileScalevOrderWarehouse(order.order_id, order.id, workspaceId);
    totalDeducted += Number(result.deducted || 0);
    totalReversed += Number(result.reversed || 0);
    totalSkipped += Number(result.skipped || 0) + Number((result.unmapped_products || []).length);
  }

  return { checked, deducted: totalDeducted, reversed: totalReversed, skipped: totalSkipped };
}

// ── Get shipped orders that have NO warehouse deduction for a date ──
export async function getUndeductedOrders(
  date: string,
  options?: { limit?: number; offset?: number },
): Promise<WarehouseUndeductedOrdersResult> {
  const { workspaceId } = await requireWarehouseAccess('Daily Summary');
  const svc = createServiceSupabase();
  const limit = Math.min(Math.max(Number(options?.limit || 100), 1), 500);
  const offset = Math.max(Number(options?.offset || 0), 0);
  const emptyResult = { rows: [], totalCount: 0, limit, offset, hasMore: false };
  const goLiveAt = await loadWarehouseGoLiveAt(svc, workspaceId);
  const reconcileMode = await loadWarehouseReconcileMode(svc, workspaceId);
  if (!isWarehouseGoLiveActive(goLiveAt) || isDateBeforeWarehouseGoLive(date, goLiveAt)) {
    return emptyResult;
  }

  const isGoLiveDay = isWarehouseGoLiveDate(date, goLiveAt);

  if (!isGoLiveDay && reconcileMode === 'legacy_attribution') {
    const page = await readDailyQueuePage(svc, workspaceId, date, limit, offset);
    if (page) return page;
  }

  const orders = (await fetchScalevOrdersForDate(svc, date, workspaceId))
    .filter((order) => !isGoLiveDay || isScalevOrderOnOrAfterWarehouseGoLive(order, goLiveAt));
  if (orders.length === 0) {
    return emptyResult;
  }

  const outstandingByOrder = reconcileMode === 'legacy_attribution'
    ? await fetchOutstandingLedgerByOrderProduct(svc, orders, workspaceId)
    : new Map<string, Map<number, number>>();

  const results: WarehouseUndeductedOrderIssue[] = [];

  for (const order of orders) {
    if (reconcileMode === 'strict_mapping') {
      const state = await resolveIndependentWorkspaceOrderState(svc, workspaceId, order);
      const hasIssue = state.lines.length === 0
        || !state.businessMapping
        || state.resolved.unmappedProducts.length > 0
        || !mapsEqualWithTolerance(state.outstandingByProduct, state.resolved.desiredByProduct);
      if (!hasIssue) continue;

      let problem = 'unknown';
      let problemDetail = `Deduction order ${order.order_id} tidak sesuai mapping workspace.`;
      if (!state.businessMapping) {
        problem = 'no_business_mapping';
        problemDetail = `Business ${order.business_code || '-'} belum memiliki mapping warehouse.`;
      } else if (state.lines.length === 0) {
        problem = 'no_order_lines';
        problemDetail = `Order ${order.order_id} tidak memiliki order lines di workspace ini.`;
      } else if (state.resolved.unmappedProducts.length > 0) {
        problem = 'no_product_mapping';
        problemDetail = `Mapping produk belum lengkap: ${state.resolved.unmappedProducts.join(', ')}`;
      }

      results.push({
        order_id: order.order_id,
        business_code: order.business_code || null,
        product_lines: state.lines,
        problem,
        problem_detail: problemDetail,
      });
      continue;
    }

    const resolved = await resolveWarehouseTargetsForOrder(svc, order, workspaceId);
    const outstanding = outstandingByOrder.get(order.order_id) || new Map<number, number>();
    const hasIssue = resolved.productLines.length === 0
      || resolved.unmappedProducts.length > 0
      || !mapsEqualWithTolerance(outstanding, resolved.desiredByProduct);
    if (!hasIssue) continue;

    const issue = buildWarehouseIssueSummaryFromState({
      orderId: order.order_id,
      businessCode: order.seller_business_code || order.business_code,
      productLines: resolved.productLines,
      unmappedProducts: resolved.unmappedProducts,
      mapping: resolved.mapping,
      allowedMappings: resolved.allowedMappings,
    });

    results.push({
      order_id: order.order_id,
      business_code: order.seller_business_code || order.business_code,
      product_lines: resolved.productLines,
      problem: issue.problem,
      problem_detail: issue.problem_detail,
    });
  }

  const problemRank: Record<string, number> = {
    no_business_mapping: 1,
    no_product_mapping: 2,
    no_order_lines: 3,
    unknown: 4,
  };

  results.sort((a, b) => {
    const rankDiff = (problemRank[a.problem] || 99) - (problemRank[b.problem] || 99);
    if (rankDiff !== 0) return rankDiff;
    return b.order_id.localeCompare(a.order_id);
  });

  const rows = results.slice(offset, offset + limit);
  return {
    rows,
    totalCount: results.length,
    limit,
    offset,
    hasMore: offset + rows.length < results.length,
  };
}

// ── Backfill a single order's warehouse deduction ──
export async function backfillSingleOrder(orderId: string) {
  const { workspaceId } = await requireWarehousePermission('wh:mapping_sync', 'Sync Deduction Gudang');
  const svc = createServiceSupabase();

  // Get order
  const { data: order, error: ordErr } = await svc
    .from('scalev_orders')
    .select(`
      id,
      order_id,
      business_code,
      business_name_raw,
      origin_business_name_raw,
      origin_raw,
      seller_business_code,
      origin_operator_business_code,
      origin_registry_id,
      status,
      shipped_time,
      completed_time
    `)
    .eq('order_id', orderId)
    .eq('workspace_id', workspaceId)
    .single();
  if (ordErr || !order) throw new Error(`Order ${orderId} tidak ditemukan`);
  const result = await reconcileScalevOrderWarehouse(order.order_id, order.id, workspaceId);
  return {
    deducted: Number(result.deducted || 0),
    reversed: Number(result.reversed || 0),
    skipped: Number(result.skipped || 0) + Number((result.unmapped_products || []).length),
    action: result.action,
    ...(('problem' in result && result.problem) ? { problem: result.problem, problem_detail: result.problem_detail } : {}),
  };
}

// ── Get deduction log for a date (side-by-side scalev vs warehouse product) ──
export async function getDeductionLog(date: string) {
  const { workspaceId } = await requireWarehouseAccess('Daily Summary');
  const svc = createServiceSupabase();
  return readDailyDeductionLog(svc, workspaceId, date);
}

// Next.js requires explicit async exports in a use-server module. These wrappers
// preserve the legacy API; new callers import the focused action modules directly.
export async function getWarehouseGoLiveState(...args: Parameters<typeof getWarehouseGoLiveStateAction>) {
  return getWarehouseGoLiveStateAction(...args);
}

export async function getStockBalance(...args: Parameters<typeof getStockBalanceAction>) {
  return getStockBalanceAction(...args);
}

export async function getWipEventHistory(...args: Parameters<typeof getWipEventHistoryAction>) {
  return getWipEventHistoryAction(...args);
}

export async function getStockByBatch(...args: Parameters<typeof getStockByBatchAction>) {
  return getStockByBatchAction(...args);
}

export async function getLedgerHistory(...args: Parameters<typeof getLedgerHistoryAction>) {
  return getLedgerHistoryAction(...args);
}

export async function getLedgerQuantitySum(...args: Parameters<typeof getLedgerQuantitySumAction>) {
  return getLedgerQuantitySumAction(...args);
}

export async function getDailyMovementSummary(...args: Parameters<typeof getDailyMovementSummaryAction>) {
  return getDailyMovementSummaryAction(...args);
}

export async function getBatches(...args: Parameters<typeof getBatchesAction>) {
  return getBatchesAction(...args);
}

export async function getProductsFull(...args: Parameters<typeof getProductsFullAction>) {
  return getProductsFullAction(...args);
}

export async function getProducts(...args: Parameters<typeof getProductsAction>) {
  return getProductsAction(...args);
}

export async function createProduct(...args: Parameters<typeof createProductAction>) {
  return createProductAction(...args);
}

export async function updateProduct(...args: Parameters<typeof updateProductAction>) {
  return updateProductAction(...args);
}

export async function deactivateProduct(...args: Parameters<typeof deactivateProductAction>) {
  return deactivateProductAction(...args);
}

export async function getVendors(...args: Parameters<typeof getVendorsAction>) {
  return getVendorsAction(...args);
}

export async function createVendor(...args: Parameters<typeof createVendorAction>) {
  return createVendorAction(...args);
}

export async function updateVendor(...args: Parameters<typeof updateVendorAction>) {
  return updateVendorAction(...args);
}

export async function deleteVendor(...args: Parameters<typeof deleteVendorAction>) {
  return deleteVendorAction(...args);
}

export async function getScalevMappings(...args: Parameters<typeof getScalevMappingsAction>) {
  return getScalevMappingsAction(...args);
}

export async function getScalevFrequencies(...args: Parameters<typeof getScalevFrequenciesAction>) {
  return getScalevFrequenciesAction(...args);
}

export async function getScalevPriceTiers(...args: Parameters<typeof getScalevPriceTiersAction>) {
  return getScalevPriceTiersAction(...args);
}

export async function updateScalevMapping(...args: Parameters<typeof updateScalevMappingAction>) {
  return updateScalevMappingAction(...args);
}

export async function syncScalevProductNames(...args: Parameters<typeof syncScalevProductNamesAction>) {
  return syncScalevProductNamesAction(...args);
}

export async function getWarehouseBusinessMappings(...args: Parameters<typeof getWarehouseBusinessMappingsAction>) {
  return getWarehouseBusinessMappingsAction(...args);
}

export async function updateWarehouseBusinessMapping(...args: Parameters<typeof updateWarehouseBusinessMappingAction>) {
  return updateWarehouseBusinessMappingAction(...args);
}

export async function createWarehouseBusinessMapping(...args: Parameters<typeof createWarehouseBusinessMappingAction>) {
  return createWarehouseBusinessMappingAction(...args);
}

export async function removeWarehouseBusinessMapping(...args: Parameters<typeof removeWarehouseBusinessMappingAction>) {
  return removeWarehouseBusinessMappingAction(...args);
}

export type { MovementType } from './warehouse-ledger-types';
export type { ReferenceType } from './warehouse-ledger-types';
export type { LedgerEntry } from './warehouse-ledger-types';

export async function getActiveSOSession(...args: Parameters<typeof getActiveSOSessionAction>) {
  return getActiveSOSessionAction(...args);
}

export async function getSOSessionItems(...args: Parameters<typeof getSOSessionItemsAction>) {
  return getSOSessionItemsAction(...args);
}

export async function createStockOpnameSession(...args: Parameters<typeof createStockOpnameSessionAction>) {
  return createStockOpnameSessionAction(...args);
}

export async function saveStockOpnameCounts(...args: Parameters<typeof saveStockOpnameCountsAction>) {
  return saveStockOpnameCountsAction(...args);
}

export async function submitSOForReview(...args: Parameters<typeof submitSOForReviewAction>) {
  return submitSOForReviewAction(...args);
}

export async function revertSOToCounting(...args: Parameters<typeof revertSOToCountingAction>) {
  return revertSOToCountingAction(...args);
}

export async function approveStockOpname(...args: Parameters<typeof approveStockOpnameAction>) {
  return approveStockOpnameAction(...args);
}

export async function cancelSOSession(...args: Parameters<typeof cancelSOSessionAction>) {
  return cancelSOSessionAction(...args);
}

export type { ConversionSource } from './warehouse-ledger-types';

export async function recordStockIn(...args: Parameters<typeof recordStockInAction>) {
  return recordStockInAction(...args);
}

export async function recordStockOut(...args: Parameters<typeof recordStockOutAction>) {
  return recordStockOutAction(...args);
}

export async function recordStockRTS(...args: Parameters<typeof recordStockRTSAction>) {
  return recordStockRTSAction(...args);
}

export async function recordStockAdjust(...args: Parameters<typeof recordStockAdjustAction>) {
  return recordStockAdjustAction(...args);
}

export async function recordTransfer(...args: Parameters<typeof recordTransferAction>) {
  return recordTransferAction(...args);
}

export async function recordConversion(...args: Parameters<typeof recordConversionAction>) {
  return recordConversionAction(...args);
}

export async function recordDispose(...args: Parameters<typeof recordDisposeAction>) {
  return recordDisposeAction(...args);
}

export async function createBatch(...args: Parameters<typeof createBatchAction>) {
  return createBatchAction(...args);
}
