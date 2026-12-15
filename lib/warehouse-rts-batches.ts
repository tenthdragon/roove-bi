import { formatJakartaDateValue } from './warehouse-display';

export interface RtsBatch {
  id: number;
  batch_code: string;
  is_active: boolean;
  current_qty: number | string | null;
  expired_date?: string | null;
}

export function rtsBatchWarnings(batch: RtsBatch, today = formatJakartaDateValue(new Date())) {
  const warnings: string[] = [];
  if (batch.is_active !== true) warnings.push('nonaktif');
  const qty = batch.current_qty;
  if (qty == null || !String(qty).trim() || !Number.isFinite(Number(qty))) warnings.push('saldo tidak diketahui');
  else if (Number(qty) < 0) warnings.push('saldo negatif');
  if (!batch.batch_code?.trim()) warnings.push('kode batch kosong');
  if (batch.expired_date != null) {
    const expiry = batch.expired_date;
    const date = new Date(expiry);
    if (!today || !/^\d{4}-\d{2}-\d{2}$/.test(expiry) || !Number.isFinite(date.getTime())
        || date.toISOString().slice(0, 10) !== expiry) {
      warnings.push('tanggal kedaluwarsa tidak valid');
    } else if (expiry < today) warnings.push('kedaluwarsa');
  }
  return warnings;
}

// A stored request is not a physical check. Never substitute another lot for its saved ID.
export function automaticRtsBatchId(batches: RtsBatch[] = [], savedId?: number | null) {
  const active = batches.filter(batch => batch.is_active === true);
  if (active.length !== 1 || rtsBatchWarnings(active[0]).length) return null;
  const id = Number(active[0].id);
  return savedId == null || Number(savedId) === id ? id : null;
}

export interface RtsBatchChoice {
  targetBatchId: number | null;
  batchReview?: { manual: boolean; code: string; expiry?: string | null; warnings: string[] };
}

export function manualRtsBatchChoice(batch: RtsBatch | undefined): RtsBatchChoice {
  if (!batch) return { targetBatchId: null, batchReview: undefined };
  return {
    targetBatchId: Number(batch.id),
    batchReview: { manual: true, code: batch.batch_code, expiry: batch.expired_date, warnings: rtsBatchWarnings(batch) },
  };
}

// A shared product cache can be refreshed by another order. Keep the identity
// of the original lot on this line until the operator makes a new choice.
export function automaticRtsBatchChoice(batches: RtsBatch[] = [], savedId?: number | null): RtsBatchChoice {
  const id = automaticRtsBatchId(batches, savedId);
  const batch = batches.find(row => Number(row.id) === id);
  if (!batch) return { targetBatchId: null, batchReview: undefined };
  return {
    targetBatchId: id,
    batchReview: { manual: false, code: batch.batch_code, expiry: batch.expired_date, warnings: [] },
  };
}
