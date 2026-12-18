import { extractScalevNumericId } from '@/lib/scalev-id';

export type ExistingScalevWebhookOrder = {
  id: number;
  order_id?: string | null;
  external_id?: string | null;
  marketplace_tracking_number?: string | null;
  status?: string | null;
  source?: string | null;
  scalev_id?: string | null;
  store_name?: string | null;
  platform?: string | null;
  financial_entity?: string | null;
  is_purchase_fb?: boolean | null;
  is_purchase_tiktok?: boolean | null;
  is_purchase_kwai?: boolean | null;
  raw_data?: any;
};

// ── Helpers ──
export const ts = (v: any): string | null =>
  v && typeof v === 'string' && v.trim() ? v.trim() : null;

export const txt = (v: any): string => String(v ?? '').trim();

export const num = (v: any): number => {
  if (v == null) return 0;
  const n = parseFloat(String(v).replace(/,/g, ''));
  return isNaN(n) ? 0 : n;
};

export function isMarketplaceSourceClass(sourceClassFields: {
  source_class?: string | null;
}) {
  return sourceClassFields.source_class === 'marketplace';
}

export function isMarketplaceAuthoritativeSource(source: string | null | undefined) {
  return txt(source) === 'marketplace_api_upload';
}

export function extractWebhookScalevId(data: any): string | null {
  return extractScalevNumericId(data);
}

const WEBHOOK_TIMESTAMP_FIELDS = [
  'draft_time',
  'pending_time',
  'confirmed_time',
  'paid_time',
  'shipped_time',
  'completed_time',
  'canceled_time',
] as const;

const MARKETPLACE_AUTHORITATIVE_LOCKED_TIMESTAMP_FIELDS = new Set([
  'draft_time',
  'pending_time',
  'confirmed_time',
  'paid_time',
  'shipped_time',
]);

export function applyWebhookTimestampsToUpdate(
  updateData: Record<string, any>,
  data: any,
  options?: {
    preserveMarketplaceAuthoritativeTimeline?: boolean;
  },
) {
  const preserveLockedFields = options?.preserveMarketplaceAuthoritativeTimeline === true;
  for (const field of WEBHOOK_TIMESTAMP_FIELDS) {
    if (preserveLockedFields && MARKETPLACE_AUTHORITATIVE_LOCKED_TIMESTAMP_FIELDS.has(field)) {
      continue;
    }
    if (field in data) {
      updateData[field] = ts(data[field]);
    }
  }
}
