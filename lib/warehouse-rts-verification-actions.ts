'use server';

import { createServiceSupabase } from './supabase-server';
import { requireWarehouseAccess, requireWarehousePermission } from './warehouse-access';
import { normalizeScalevRuntimeIdentifier } from './warehouse-catalog-identifiers';
import {
  type WarehouseRtsAllocationSnapshot, type WarehouseRtsReturnMode,
  buildWarehouseRtsItemStoredNotes, sanitizeWarehouseRtsReturnMode,
} from './warehouse-rts-notes';
import { loadWarehouseProductsByIds, type WarehouseProduct } from './warehouse-products-internal';
import {
  getCurrentUserName,
  formatNotification,
  notifyDirekturs,
} from './warehouse-notifications';
import {
  QUANTITY_EPSILON,
  getCurrentUserId,
  getWarehouseMutationErrorMessage,
  type WarehouseMutationResult,
  getBatchOrThrow,
} from './warehouse-ledger-internal';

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

type RtsProduct = Pick<WarehouseProduct, 'id' | 'name' | 'category' | 'entity' | 'warehouse' | 'unit'>;
type RtsCandidate = RtsProduct & Pick<WarehouseProduct, 'is_active'>;
interface VerificationItem {
  id: number;
  warehouse_product_id: number;
  expected_qty: number;
  warehouse_products: RtsProduct | null;
}

function scoreWarehouseRtsReturnTarget(source: RtsProduct, candidate: RtsProduct) {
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

export async function getWarehouseRTSReturnTargets(sourceProductId: number) {
  const { workspaceId } = await requireWarehouseAccess('Verifikasi RTS');
  const svc = createServiceSupabase();
  const { data: sourceProduct, error: sourceErr } = await svc
    .from('warehouse_products')
    .select<string, RtsCandidate>('id, name, category, entity, warehouse, unit, is_active')
    .eq('id', sourceProductId)
    .eq('owner_workspace_id', workspaceId)
    .maybeSingle();
  if (sourceErr) throw sourceErr;
  if (!sourceProduct) throw new Error('Produk sumber RTS tidak ditemukan.');

  const { data: candidateRows, error: candidateErr } = await svc
    .from('warehouse_products')
    .select<string, RtsCandidate>('id, name, category, entity, warehouse, unit, is_active')
    .eq('owner_workspace_id', workspaceId)
    .eq('entity', sourceProduct.entity)
    .eq('warehouse', sourceProduct.warehouse)
    .eq('is_active', true)
    .in('category', ['wip', 'wip_material'])
    .order('category')
    .order('name');
  if (candidateErr) throw candidateErr;

  return (candidateRows || [])
    .map((row) => ({
      ...row,
      id: Number(row.id),
      related_score: scoreWarehouseRtsReturnTarget(sourceProduct, row),
      is_source_product: Number(row.id) === Number(sourceProduct.id),
    }))
    .sort((left, right) =>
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
      .select<string, VerificationItem>(`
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
      const sourceProduct = item.warehouse_products;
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
