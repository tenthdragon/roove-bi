import type { createServiceSupabase } from './supabase-server';
import { requireExplicitWorkspaceId } from './workspace-scope';
import { type WarehouseLedgerRow } from './warehouse-ledger-types';

export const WAREHOUSE_GO_LIVE_BASELINE_DATE = '2026-04-21';
export const WAREHOUSE_GO_LIVE_BASELINE_LABEL = '21 Apr 2026';
export const WAREHOUSE_GO_LIVE_NOT_BEFORE_LABEL = '21 Apr 2026 14:00 WIB';
export const WAREHOUSE_GO_LIVE_NOT_BEFORE_AT = new Date('2026-04-21T14:00:00+07:00').toISOString();

export function formatJakartaDateValue(value: string) {
  const parsed = new Date(value);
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

export async function loadWarehouseGoLiveAt(
  svc: ReturnType<typeof createServiceSupabase>,
  requestedWorkspaceId: string,
) {
  const workspaceId = requireExplicitWorkspaceId(requestedWorkspaceId, 'Warehouse go-live');
  const { data: workspace, error: workspaceError } = await svc
    .from('workspaces')
    .select('settings')
    .eq('id', workspaceId)
    .maybeSingle();
  if (workspaceError) throw workspaceError;

  const configuredGoLiveAt = String(
    (workspace?.settings as any)?.warehouse_go_live_at || '',
  ).trim();
  if (configuredGoLiveAt) {
    const parsed = new Date(configuredGoLiveAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error('Konfigurasi tanggal go-live warehouse tidak valid.');
    }
    return parsed.toISOString();
  }

  const { data, error } = await svc
    .from('warehouse_stock_opname_sessions')
    .select('completed_at')
    .eq('workspace_id', workspaceId)
    .eq('status', 'completed')
    .eq('opname_date', WAREHOUSE_GO_LIVE_BASELINE_DATE)
    .not('completed_at', 'is', null)
    .order('completed_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!data?.completed_at) return null;
  const approvedAt = new Date(data.completed_at);
  const notBeforeAt = new Date(WAREHOUSE_GO_LIVE_NOT_BEFORE_AT);
  if (Number.isNaN(approvedAt.getTime()) || Number.isNaN(notBeforeAt.getTime())) {
    return data.completed_at;
  }
  return approvedAt.getTime() > notBeforeAt.getTime()
    ? approvedAt.toISOString()
    : notBeforeAt.toISOString();
}

export function isWarehouseGoLiveActive(goLiveAt: string | null, now: Date = new Date()) {
  if (!goLiveAt) return false;
  const parsed = new Date(goLiveAt);
  if (Number.isNaN(parsed.getTime())) return false;
  return now.getTime() >= parsed.getTime();
}

export function getWarehouseGoLiveDateValue(goLiveAt: string | null) {
  return formatJakartaDateValue(goLiveAt || '') || WAREHOUSE_GO_LIVE_BASELINE_DATE;
}

export function isDateBeforeWarehouseGoLive(date: string, goLiveAt: string | null) {
  return date < getWarehouseGoLiveDateValue(goLiveAt);
}

export function isWarehouseGoLiveDate(date: string, goLiveAt: string | null) {
  return date === getWarehouseGoLiveDateValue(goLiveAt);
}

export function shouldHidePreGoLiveSystemLedgerRow(
  row: Pick<WarehouseLedgerRow, 'reference_type' | 'created_at'>,
  goLiveAt: string | null,
) {
  const referenceType = String(row.reference_type || '').toLowerCase();
  if (referenceType !== 'scalev_order' && referenceType !== 'rts') return false;
  if (!goLiveAt) return true;

  const createdAt = new Date(row.created_at || '');
  const goLiveParsed = new Date(goLiveAt);
  if (Number.isNaN(createdAt.getTime()) || Number.isNaN(goLiveParsed.getTime())) return false;
  return createdAt.getTime() < goLiveParsed.getTime();
}
