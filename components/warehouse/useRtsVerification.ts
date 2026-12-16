import { useRef, useState } from 'react';
import { getRtsBatches } from '@/lib/warehouse-stock-read-actions';
import { backfillSingleOrder } from '@/lib/warehouse-deduction-actions';
import { completeWarehouseRTSVerification, getWarehouseRTSReturnTargets } from '@/lib/warehouse-rts-verification-actions';
import {
  blankRtsAllocation, editRtsAllocation, prepareRtsDraft, prepareRtsSubmission, recheckRtsDraft, rtsReceiptProducts,
  type RtsAllocation, type RtsDraft, type RtsItem, type RtsItemDraft, type RtsRow,
} from '@/lib/warehouse-rts-allocation';
import { useRtsQueue } from './useRtsQueue';

type ReturnTarget = Awaited<ReturnType<typeof getWarehouseRTSReturnTargets>>[number];

function errorMessage(error: unknown, fallback: string) {
  return error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message || fallback : fallback;
}

export function useRtsVerification(onRefresh: () => void) {
  const queue = useRtsQueue();
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [batchOptionsByProduct, setBatchOptionsByProduct] = useState<Awaited<ReturnType<typeof getRtsBatches>>>({});
  const [failedBatchLoads, setFailedBatchLoads] = useState<Record<number, boolean>>({});
  const [returnTargetsBySourceProduct, setReturnTargetsBySourceProduct] = useState<Record<number, ReturnTarget[]>>({});
  const [formByVerification, setFormByVerification] = useState<Record<number, RtsDraft>>({});
  const [contextStatus, setContextStatus] = useState<Record<number, 'loading' | 'failed' | 'ready'>>({});
  const submitting = useRef(false);
  const [submittingId, setSubmittingId] = useState<number | null>(null);
  const [syncingVerificationId, setSyncingVerificationId] = useState<number | null>(null);
  const [errorByVerification, setErrorByVerification] = useState<Record<number, string>>({});

  const ensureProductBatches = async (productIds: number[], refresh = false) => {
    const missing = Array.from(new Set(productIds.filter((productId) => productId > 0 && (refresh || batchOptionsByProduct[productId] === undefined))));
    if (missing.length === 0) return {};

    const next = await getRtsBatches(missing);
    setBatchOptionsByProduct((current) => ({ ...current, ...next }));
    return next;
  };

  const ensureReturnTargets = async (sourceProductIds: number[]) => {
    const missing = Array.from(new Set(sourceProductIds.filter((productId) => productId > 0 && returnTargetsBySourceProduct[productId] === undefined)));
    if (missing.length === 0) return {};

    const entries = await Promise.all(
      missing.map(async (productId) => ([productId, await getWarehouseRTSReturnTargets(productId)] as const)),
    );
    const next: Record<number, ReturnTarget[]> = {};
    entries.forEach(([productId, rows]) => {
      next[Number(productId)] = rows;
    });
    setReturnTargetsBySourceProduct((current) => ({ ...current, ...next }));
    return next;
  };

  const loadVerificationContext = async (row: RtsRow) => {
    const verificationId = Number(row.id);
    const sources = row.items.map(item => Number(item.warehouse_product_id));
    const targets = row.items.flatMap(item => (item.allocations || []).map(line => Number(line.warehouse_product_id)));
    if (contextStatus[verificationId] === 'loading') return;
    setContextStatus(current => ({ ...current, [verificationId]: 'loading' }));
    setErrorByVerification(current => ({ ...current, [verificationId]: '' }));
    try {
      const [loaded] = await Promise.all([
        ensureProductBatches([...sources, ...targets]),
        ensureReturnTargets(sources),
      ]);
      setFormByVerification(current => ({
        ...current,
        [verificationId]: prepareRtsDraft(row, current[verificationId], { ...batchOptionsByProduct, ...loaded }),
      }));
      setContextStatus(current => ({ ...current, [verificationId]: 'ready' }));
    } catch {
      setContextStatus(current => ({ ...current, [verificationId]: 'failed' }));
      setErrorByVerification(current => ({
        ...current, [verificationId]: 'Gagal memuat produk atau batch. Tutup lalu buka kembali verifikasi.',
      }));
    }
  };

  const toggleExpanded = async (row: RtsRow) => {
    const nextId = expandedId === Number(row.id) ? null : Number(row.id);
    setExpandedId(nextId);
    if (nextId != null) {
      await loadVerificationContext(row);
    }
  };

  const updateVerificationItem = (
    verificationId: number, itemId: number,
    patch: Partial<RtsItemDraft> | ((item: RtsItemDraft) => RtsItemDraft),
  ) => {
    setFormByVerification(current => {
      const draft = current[verificationId];
      const item = draft?.items[itemId];
      if (!item) return current;
      const next = typeof patch === 'function' ? patch(item) : { ...item, ...patch };
      return {
        ...current,
        [verificationId]: { ...draft, items: { ...draft.items, [itemId]: next } },
      };
    });
  };

  const updateVerificationNotes = (verificationId: number, notes: string) => {
    setFormByVerification(current => ({
      ...current,
      [verificationId]: { ...current[verificationId], notes },
    }));
  };

  const updateAllocation = async (verificationId: number, item: RtsItem, index: number, patch: Partial<RtsAllocation>) => {
    // Only user input changes the draft. Late requests may populate the cache, never overwrite a line.
    updateVerificationItem(verificationId, item.id, state => editRtsAllocation(state, index, patch, batchOptionsByProduct));
    const productId = patch.targetProductId;
    if (productId && !batchOptionsByProduct[productId]) {
      setFailedBatchLoads(current => ({ ...current, [productId]: false }));
      try {
        await ensureProductBatches([productId]);
      } catch {
        setFailedBatchLoads(current => ({ ...current, [productId]: true }));
      }
    }
  };

  const addAllocation = (verificationId: number, item: RtsItem) => {
    updateVerificationItem(verificationId, item.id, state => ({
      ...state, allocations: [...state.allocations, blankRtsAllocation()],
    }));
  };

  const removeAllocation = (verificationId: number, itemId: number, index: number) => {
    updateVerificationItem(verificationId, itemId, state => ({
      ...state, allocations: state.allocations.filter((_, i) => i !== index),
    }));
  };

  const handleComplete = async (row: RtsRow) => {
    const verificationId = Number(row.id);
    const form = formByVerification[verificationId] || { notes: '', items: {} };
    if (contextStatus[verificationId] !== 'ready' || submitting.current) return;

    const submission = prepareRtsSubmission(row, form, batchOptionsByProduct, returnTargetsBySourceProduct);
    if (!submission.ok) {
      setErrorByVerification(current => ({ ...current, [verificationId]: submission.error }));
      return;
    }

    submitting.current = true;
    setSubmittingId(verificationId);
    setErrorByVerification(current => ({ ...current, [verificationId]: '' }));
    try {
      const fresh = await ensureProductBatches(rtsReceiptProducts(form), true).catch(() => {
        throw new Error('Gagal memeriksa ulang batch. Belum ada data yang disimpan. Silakan coba lagi.');
      });
      const checked = recheckRtsDraft(form, fresh);
      if (checked !== form) {
        setFormByVerification(current => ({ ...current, [verificationId]: checked }));
        setErrorByVerification(current => ({
          ...current, [verificationId]: 'Data batch berubah. Pilih ulang batch yang sesuai dengan barang fisik.',
        }));
        return;
      }
      const result = await completeWarehouseRTSVerification(verificationId, submission.payload);
      if (!result?.success) {
        setErrorByVerification((current) => ({
          ...current,
          [verificationId]: result?.error || 'Gagal menyelesaikan verifikasi RTS.',
        }));
        return;
      }
      setExpandedId(current => current === verificationId ? null : current);
      queue.reload();
      onRefresh();
    } catch (e) {
      setErrorByVerification((current) => ({
        ...current,
        [verificationId]: errorMessage(e, 'Gagal menyelesaikan verifikasi RTS.'),
      }));
    } finally {
      submitting.current = false;
      setSubmittingId(null);
    }
  };

  const handleResyncVerification = async (row: RtsRow) => {
    const verificationId = Number(row.id);
    setSyncingVerificationId(verificationId);
    setErrorByVerification((current) => ({ ...current, [verificationId]: '' }));
    try {
      const result = await backfillSingleOrder(row.order_id);
      const stillBlocked = result.action === 'partial' || result.action === 'unchanged';
      if (stillBlocked) {
        setErrorByVerification((current) => ({
          ...current,
          [verificationId]: result.problem_detail || result.problem || 'RTS masih belum bisa dibentuk. Cek mapping produk / business lagi.',
        }));
      } else {
        // Reopen with fresh product and batch options after the empty row gains items.
        setExpandedId(current => current === verificationId ? null : current);
      }
      queue.reload();
      onRefresh();
    } catch (e) {
      setErrorByVerification((current) => ({
        ...current,
        [verificationId]: errorMessage(e, 'Gagal sync ulang RTS.'),
      }));
    } finally {
      setSyncingVerificationId(null);
    }
  };
  return {
    queue, expandedId, formByVerification, contextStatus, errorByVerification, submittingId, syncingVerificationId,
    toggleExpanded, updateVerificationNotes, handleComplete, handleResyncVerification,
    itemEditor: {
      batchOptionsByProduct, failedBatchLoads, returnTargetsBySourceProduct, updateVerificationItem,
      updateAllocation, addAllocation, removeAllocation,
    },
  };
}
