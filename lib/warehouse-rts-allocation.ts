import { automaticRtsBatchId, rtsBatchWarnings, type RtsBatch, type RtsBatchChoice } from './warehouse-rts-batches';
import type { getWarehouseRtsQueue } from './warehouse-rts-queue-actions';
import type { completeWarehouseRTSVerification } from './warehouse-ledger-actions';
import type { WarehouseRtsReturnMode } from './warehouse-rts-notes';

export type RtsRow = Awaited<ReturnType<typeof getWarehouseRtsQueue>>['rows'][number];
export type RtsItem = RtsRow['items'][number];
type Payload = Parameters<typeof completeWarehouseRTSVerification>[1];
type RtsBatches = Record<number, RtsBatch[]>;
type ReturnTargets = Record<number, { id: number; category: string | null }[]>;
export interface RtsAllocation extends RtsBatchChoice {
  targetProductId: number | null;
  quantity: string | number;
  notes: string;
}
export interface RtsItemDraft extends RtsBatchChoice {
  sourceProductId: number;
  expectedQty: number;
  mode: WarehouseRtsReturnMode;
  restockQty: string | number;
  notes: string;
  allocationDefaultNotes: string;
  allocations: RtsAllocation[];
}
export interface RtsDraft {
  notes: string;
  items: Record<number, RtsItemDraft>;
}

const epsilon = 0.000001;

export function isRtsDecomposeTargetCategory(category: string | null | undefined) {
  return category === 'wip' || category === 'wip_material';
}

export function blankRtsAllocation(): RtsAllocation {
  return { targetProductId: null, targetBatchId: null, quantity: 0, notes: '' };
}

function matchesItem(draft: RtsItemDraft | undefined, item: RtsItem): draft is RtsItemDraft {
  return draft?.expectedQty === Number(item.expected_qty)
    && draft.sourceProductId === Number(item.warehouse_product_id);
}

// Defaults apply once. A cleared lot or an empty set of allocations is an edit.
export function prepareRtsDraft(row: RtsRow, previous: RtsDraft | undefined, batches: RtsBatches): RtsDraft {
  const items: RtsDraft['items'] = {};
  for (const item of row.items) {
    const draft = previous?.items[item.id];
    if (matchesItem(draft, item)) {
      items[item.id] = draft;
      continue;
    }
    const sourceProductId = Number(item.warehouse_product_id);
    const mode = item.return_mode || 'same_product';
    const allocations = (item.allocations ?? []).map(allocation => ({
      targetProductId: Number(allocation.warehouse_product_id),
      targetBatchId: mode === 'decompose'
        ? automaticRtsBatchId(batches[allocation.warehouse_product_id], allocation.target_batch_id)
        : null,
      quantity: Number(allocation.quantity || 0),
      notes: allocation.notes || '',
    }));
    items[item.id] = {
      sourceProductId,
      expectedQty: Number(item.expected_qty),
      mode,
      restockQty: Number(item.restock_qty ?? item.expected_qty ?? 0),
      targetBatchId: automaticRtsBatchId(batches[sourceProductId], item.target_batch_id),
      notes: item.notes || '',
      allocationDefaultNotes: '',
      allocations: mode === 'decompose' && allocations.length === 0 ? [blankRtsAllocation()] : allocations,
    };
  }
  return { items, notes: previous?.notes ?? row.notes ?? '' };
}

export function setRtsMode(item: RtsItemDraft, mode: WarehouseRtsReturnMode): RtsItemDraft {
  const needsLine = mode === 'decompose' && !item.allocations.length;
  return { ...item, mode, allocations: needsLine ? [blankRtsAllocation()] : item.allocations };
}

export function editRtsAllocation(item: RtsItemDraft, index: number, patch: Partial<RtsAllocation>, batches: RtsBatches) {
  const allocations = item.allocations.map((line, i) => {
    if (i !== index) return line;
    if (patch.targetProductId === undefined) return { ...line, ...patch };
    return {
      ...line, ...patch, manualReview: undefined,
      targetBatchId: patch.targetProductId ? automaticRtsBatchId(batches[patch.targetProductId]) : null,
    };
  });
  return { ...item, allocations };
}

export function rtsQuantities(item: Pick<RtsItemDraft, 'mode' | 'allocations' | 'restockQty' | 'expectedQty'>) {
  const totalAllocated = item.mode === 'decompose'
    ? item.allocations.reduce((total, line) => total + Number(line.quantity), 0)
    : Number(item.restockQty);
  return { totalAllocated, damagedQty: Math.max(item.expectedQty - totalAllocated, 0) };
}

// Compare what the operator saw with current choices. Positive quantities only.
// Never replace a changed lot silently, even when another active lot is available.
export function rtsReceiptProducts(draft: RtsDraft) {
  const ids = Object.values(draft.items).flatMap(item => item.mode === 'same_product'
    ? Number(item.restockQty) > 0 ? [item.sourceProductId] : []
    : item.allocations.flatMap(line => Number(line.quantity) > 0 && line.targetProductId ? [line.targetProductId] : []));
  return [...new Set(ids)];
}

export function recheckRtsDraft(draft: RtsDraft, previous: RtsBatches, fresh: RtsBatches): RtsDraft {
  function check<T extends RtsBatchChoice>(entry: T, productId: number): T {
    const id = entry.targetBatchId;
    if (!id) return entry;
    const old = previous[productId]?.find(b => Number(b.id) === id);
    const rows = fresh[productId];
    const current = rows?.find(b => Number(b.id) === id);
    const review = entry.manualReview;
    if (review && current && review.code === current.batch_code && review.expiry === current.expired_date
        && review.warnings.join() === rtsBatchWarnings(current).join()) return entry;
    if (!review && old && current && old.batch_code === current.batch_code && old.expired_date === current.expired_date
        && automaticRtsBatchId(rows) === id) return entry;
    return { ...entry, targetBatchId: null, manualReview: undefined };
  }

  let next = draft;
  for (const [key, item] of Object.entries(draft.items)) {
    let updated = item;
    if (item.mode === 'same_product' && Number(item.restockQty) > 0) {
      updated = check(item, item.sourceProductId);
    } else if (item.mode === 'decompose') {
      const allocations = item.allocations.map(line => Number(line.quantity) > 0 && line.targetProductId
        ? check(line, line.targetProductId) : line);
      if (allocations.some((line, index) => line !== item.allocations[index])) updated = { ...item, allocations };
    }
    if (updated !== item) {
      if (next === draft) next = { ...draft, items: { ...draft.items } };
      next.items[Number(key)] = updated;
    }
  }
  return next;
}

type Submission = { ok: true; payload: Payload } | { ok: false; error: string };

export function prepareRtsSubmission(
  row: RtsRow, draft: RtsDraft, batches: RtsBatches, targets: ReturnTargets,
): Submission {
  if (!row.items.length || Object.keys(draft.items).length !== row.items.length) {
    return { ok: false, error: 'Item RTS berubah. Muat ulang verifikasi.' };
  }
  const items: Payload['items'] = [];
  for (const item of row.items) {
    const state = draft.items[item.id];
    if (!matchesItem(state, item)) return { ok: false, error: 'Item RTS berubah. Muat ulang verifikasi.' };
    const name = item.warehouse_products?.name || `produk #${state.sourceProductId}`;
    const { totalAllocated } = rtsQuantities(state);
    if (state.mode === 'same_product') {
      if (!Number.isFinite(totalAllocated) || totalAllocated < 0) {
        return { ok: false, error: `Qty layak untuk ${name} tidak valid.` };
      }
      if (totalAllocated - state.expectedQty > epsilon) {
        return { ok: false, error: `Qty layak untuk ${name} tidak boleh melebihi qty expected.` };
      }
      if (totalAllocated > 0 && !batches[state.sourceProductId]?.some(batch => Number(batch.id) === state.targetBatchId)) {
        return { ok: false, error: batches[state.sourceProductId]?.length
          ? `Pilih batch tujuan untuk ${name}.`
          : `Belum ada batch aktif untuk ${name}.` };
      }
    } else {
      for (const line of state.allocations) {
        const quantity = Number(line.quantity);
        if (!Number.isFinite(quantity) || quantity < 0) {
          return { ok: false, error: `Qty alokasi untuk ${name} tidak valid.` };
        }
        if (quantity === 0) continue;
        if (!line.targetProductId || !targets[state.sourceProductId]?.some(target =>
          Number(target.id) === line.targetProductId && isRtsDecomposeTargetCategory(target.category)
        )) {
          return { ok: false, error: `Pilih produk tujuan alokasi untuk ${name}.` };
        }
        if (!batches[line.targetProductId]?.some(batch => Number(batch.id) === line.targetBatchId)) {
          return { ok: false, error: `Pilih batch tujuan alokasi untuk ${name}.` };
        }
      }
      if (totalAllocated - state.expectedQty > epsilon) {
        return { ok: false, error: `Total alokasi untuk ${name} tidak boleh melebihi qty expected.` };
      }
    }

    items.push({
      itemId: Number(item.id),
      expectedQty: state.expectedQty,
      mode: state.mode,
      restockQty: Number(state.restockQty),
      targetBatchId: state.targetBatchId,
      notes: state.notes,
      allocations: state.allocations.map(line => ({
        targetProductId: line.targetProductId ?? 0,
        targetBatchId: line.targetBatchId,
        quantity: Number(line.quantity),
        notes: line.notes || state.allocationDefaultNotes || '',
      })),
    });
  }
  return { ok: true, payload: { notes: draft.notes, items } };
}
