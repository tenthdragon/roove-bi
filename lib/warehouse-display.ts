// Shared presentation rules used by the Warehouse page and its tabs.
export interface WarehouseLedgerNote {
  notes?: string | null;
  reference_type?: string | null;
  reference_id?: string | null;
  scalev_order_effective_date?: string | null;
}

export const MOVEMENT_LABELS: Record<string, { label: string; color: string }> = {
  'IN': { label: 'Masuk', color: 'var(--green)' },
  'OUT': { label: 'Keluar', color: '#f97316' },
  'ADJUST': { label: 'Adjust', color: '#8b5cf6' },
  'TRANSFER_IN': { label: 'Transfer In', color: '#06b6d4' },
  'TRANSFER_OUT': { label: 'Transfer Out', color: '#ec4899' },
  'DISPOSE': { label: 'Dispose', color: 'var(--red)' },
};

export const CATEGORY_COLORS: Record<string, string> = {
  'fg': '#60a5fa',
  'sachet': '#f59e0b',
  'bonus': '#34d399',
  'packaging': '#fb923c',
  'other': '#94a3b8',
  'wip': '#8b5cf6',
  'wip_material': '#06b6d4',
};

export const DEFAULT_WAREHOUSE_GO_LIVE_STATE = {
  baselineDate: '2026-04-21',
  baselineLabel: '21 Apr 2026',
  notBeforeLabel: '21 Apr 2026 14:00 WIB',
  goLiveAt: null as string | null,
};

export function fullDateID(d: string) {
  const dt = new Date(d + 'T00:00:00');
  return dt.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function fmtDateTime(d: string) {
  return new Date(d).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function formatScalevOrderDateLabel(value?: string | null) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
}

export function formatWarehouseLedgerNote(row: WarehouseLedgerNote) {
  const raw = String(row?.notes || '').trim();
  if (!raw) return '';
  if (raw.startsWith('Koreksi sistem untuk order ID')) return raw;
  if (row?.reference_type !== 'scalev_order' || !row?.reference_id || !raw.startsWith('Reversal:')) return raw;

  const orderDateLabel = formatScalevOrderDateLabel(row?.scalev_order_effective_date);
  const base = `Koreksi sistem untuk order ID ${row.reference_id}${orderDateLabel ? ` tanggal ${orderDateLabel}` : ''}.`;
  const normalized = raw.toLowerCase();
  if (normalized.includes('status changed')) {
    return `${base} Status order berubah sehingga deduction lama dibatalkan.`;
  }
  if (normalized.includes('no longer shipped/completed')) {
    return `${base} Status order tidak lagi terminal sehingga deduction lama dibatalkan.`;
  }
  return base;
}

export function buildJakartaDayRange(date: string) {
  return {
    from: new Date(`${date}T00:00:00+07:00`).toISOString(),
    to: new Date(`${date}T23:59:59.999+07:00`).toISOString(),
  };
}

export function formatJakartaDateValue(value?: string | Date | null) {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(parsed);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  if (!byType.year || !byType.month || !byType.day) return null;
  return `${byType.year}-${byType.month}-${byType.day}`;
}

export function getWarehouseGoLiveDateValue(warehouseGoLive = DEFAULT_WAREHOUSE_GO_LIVE_STATE) {
  return formatJakartaDateValue(warehouseGoLive.goLiveAt) || warehouseGoLive.baselineDate;
}

export function isWarehouseGoLiveActive(warehouseGoLive = DEFAULT_WAREHOUSE_GO_LIVE_STATE) {
  if (!warehouseGoLive.goLiveAt) return false;
  const parsed = new Date(warehouseGoLive.goLiveAt);
  if (Number.isNaN(parsed.getTime())) return false;
  return Date.now() >= parsed.getTime();
}

export type WarehouseGoLiveState = typeof DEFAULT_WAREHOUSE_GO_LIVE_STATE;
