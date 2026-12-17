import type { MarketplaceIntakeScalevReconcileResult } from '@/lib/marketplace-intake-scalev-reconcile';
import type { groupOrdersByBatch } from './batches';
import { fmtNumber, fmtShortDateTime } from './format';

type Batch = ReturnType<typeof groupOrdersByBatch>[number];

export function getAppButtonMeta(status: string | null) {
  if (status === 'success') {
    return { label: 'Sync Ulang App', tone: 'default' };
  }
  if (status === 'failed') {
    return { label: 'Coba Lagi App', tone: 'warn' };
  }
  return { label: 'Masuk ke App', tone: 'primary' };
}

export function getScalevButtonMeta(status: string | null) {
  if (status === 'success') {
    return { label: 'Push Ulang Scalev', tone: 'default' };
  }
  if (status === 'failed') {
    return { label: 'Coba Lagi Scalev', tone: 'warn' };
  }
  return { label: 'Push ke Scalev', tone: 'primary' };
}

export function getScalevReconcileButtonMeta(status: string | null) {
  if (status === 'success') {
    return { label: 'Tarik Ulang ID', tone: 'default' };
  }
  if (status === 'partial') {
    return { label: 'Lanjut Tarik ID', tone: 'warn' };
  }
  if (status === 'failed') {
    return { label: 'Coba Lagi ID', tone: 'warn' };
  }
  return { label: 'Tarik ID Scalev', tone: 'primary' };
}

export function formatReconcileStatusText(batch: Batch) {
  if (batch.scalevLastReconcileStatus === 'success') {
    return `${fmtShortDateTime(batch.scalevLastReconcileAt)} • ${fmtNumber(batch.scalevLastReconcileMatchedCount || 0)} cocok • ${fmtNumber(batch.scalevLastReconcileUpdatedCount || 0)} update • ${fmtNumber(batch.scalevLastReconcileAlreadyLinkedCount || 0)} sudah linked`;
  }
  if (batch.scalevLastReconcileStatus === 'partial') {
    return `${fmtShortDateTime(batch.scalevLastReconcileAt)} • ${fmtNumber(batch.scalevLastReconcileMatchedCount || 0)} cocok • ${fmtNumber(batch.scalevLastReconcileUnmatchedCount || 0)} belum ketemu • ${fmtNumber(batch.scalevLastReconcileConflictCount || 0)} conflict`;
  }
  if (batch.scalevLastReconcileStatus === 'failed') {
    return batch.scalevLastReconcileError || 'Tarik Scalev ID gagal.';
  }
  return 'Belum ada percobaan tarik Scalev ID.';
}

export function formatAppPromoteStatusText(batch: Batch) {
  if (batch.appLastPromoteStatus === 'success') {
    const parts = [
      fmtShortDateTime(batch.appLastPromoteAt),
      `${fmtNumber(batch.appLastPromoteInsertedCount || 0)} baru`,
      `${fmtNumber(batch.appLastPromoteUpdatedCount || 0)} update`,
    ];

    const detailParts = [];
    if (Number(batch.appLastPromoteUpdatedWebhookCount || 0) > 0) {
      detailParts.push(`${fmtNumber(batch.appLastPromoteUpdatedWebhookCount || 0)} bind webhook`);
    }
    if (Number(batch.appLastPromoteUpdatedAuthoritativeCount || 0) > 0) {
      detailParts.push(`${fmtNumber(batch.appLastPromoteUpdatedAuthoritativeCount || 0)} update authoritative`);
    }
    if (Number(batch.appLastPromoteMatchedTrackingCount || 0) > 0) {
      detailParts.push(`${fmtNumber(batch.appLastPromoteMatchedTrackingCount || 0)} via tracking`);
    }
    if (Number(batch.appLastPromoteMatchedExternalIdCount || 0) > 0) {
      detailParts.push(`${fmtNumber(batch.appLastPromoteMatchedExternalIdCount || 0)} via external ID`);
    }

    return detailParts.length ? `${parts.join(' • ')} • ${detailParts.join(' • ')}` : parts.join(' • ');
  }
  if (batch.appLastPromoteStatus === 'failed') {
    return batch.appLastPromoteError || 'Promosi ke app gagal.';
  }
  return 'Batch ini belum pernah dipromosikan ke app.';
}

export function formatReconcileSuccessText(summary: MarketplaceIntakeScalevReconcileResult | null) {
  if (!summary) return '';
  const base = `${fmtNumber(summary.matchedCount || 0)} cocok • ${fmtNumber(summary.updatedCount || 0)} update • ${fmtNumber(summary.alreadyLinkedCount || 0)} sudah linked`;
  if (summary.status === 'success') return base;
  return `${base} • ${fmtNumber(summary.unmatchedCount || 0)} belum ketemu • ${fmtNumber(summary.conflictCount || 0)} conflict`;
}
