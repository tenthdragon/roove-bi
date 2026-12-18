import { createHash } from 'node:crypto';
import type { createServiceSupabase } from './service-supabase';
import { scalevFetch } from './scalev-request-budget';

type Service = ReturnType<typeof createServiceSupabase>;
type DraftRow = {
  id: number;
  order_id: string;
  business_code: string | null;
  status: string;
  scalev_id?: string | null;
  raw_data?: { business?: { unique_id?: string }; business_name?: string } | null;
  created_at: string;
  synced_at: string;
  draft_time?: string | null;
  pending_time?: string | null;
  paid_time?: string | null;
  confirmed_time?: string | null;
  shipped_time?: string | null;
  completed_time?: string | null;
  canceled_time?: string | null;
};
type Business = {
  id: number;
  updated_at: string | null;
  business_code: string;
  business_name?: string;
  api_key: string;
  scalev_business_uid: string | null;
};
type DraftOutcome = 'confirmed_draft' | 'not_found' | 'ambiguous' | 'changed_status' | 'business_mismatch' | 'lookup_failed';
type Check = {
  order_id: string;
  business_code: string;
  draft_resolution: DraftOutcome;
  snapshot: string;
  checked_at: string;
  reused: boolean;
};
type Prior = Partial<Check> & { error?: string };
// Two adjacent full cron results qualify a draft. The scan can move pages
// as orders change, so never carry an old check across cursors.
const day = 86_400_000;
const inactiveAge = 90 * day;
const historyWindow = 2 * day;
const reuseWindow = day;
const missing = 'Order not found in Scalev (404)';

export function isInactiveDraft(row: DraftRow, now: number) {
  return row.status === 'draft' && !!row.order_id
    && ![row.pending_time,row.paid_time,row.confirmed_time,row.shipped_time,row.completed_time,row.canceled_time].some(Boolean)
    && [row.created_at,row.synced_at,row.draft_time ?? row.created_at]
      .every(time => Date.parse(time) <= now - inactiveAge);
}

// The previous job is a hint, never authorization to update an order. A shifted
// cursor or missing history simply leaves the ordinary sync path in charge.
export async function recentDraftHistory(
  svc: Service, workspaceId: string, cursor: number | null, orders: DraftRow[], now: number,
): Promise<Prior[][]> {
  if (!orders.some(order => isInactiveDraft(order, now))) return [];
  let query = svc.from('sync_jobs').select('result_summary')
    .eq('workspace_id', workspaceId).eq('job_name', 'scalev_sync')
    .eq('mode', 'cron').eq('payload->>mode', 'full')
    .in('status', ['success','partial','failed'])
    .gte('created_at', new Date(now - historyWindow).toISOString());
  query = cursor === null ? query.is('payload->>after_id', null) : query.eq('payload->>after_id', String(cursor));
  const { data, error } = await query.order('created_at', { ascending: false }).limit(2);
  if (error) throw new Error('Riwayat pemeriksaan draf ScaleV tidak tersedia.');
  return (data ?? []).map(row => Array.isArray(row.result_summary?.details) ? row.result_summary.details : []);
}

type Read = (key: string, path: string) => Promise<unknown>;
const get: Read = async (key, path) => {
  const response = await scalevFetch(key, 'https://api.scalev.id/v3/' + path, {
    method: 'GET', headers: { Authorization: 'Bearer ' + key }, cache: 'no-store', timeoutMs: 15000,
  });
  if (!response.ok) throw new Error('ScaleV draft check unavailable');
  return response.json();
};

export function draftOwnerConflict(row: DraftRow, biz: Business, detail?: DraftRow['raw_data']) {
  return [row.raw_data, detail].some(data => {
    const uid = data?.business?.unique_id;
    const name = data?.business_name;
    return (uid && biz.scalev_business_uid && uid !== biz.scalev_business_uid) || (name && name !== biz.business_name);
  });
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

async function verifyBusiness(biz: Business, read: Read) {
  if (!biz.scalev_business_uid || !biz.api_key) return false;
  const result = await read(biz.api_key, 'business-users/me');
  if (!isObject(result)) throw new Error('Invalid ScaleV identity');
  const value = isObject(result.data) ? result.data : result;
  return isObject(value.business) && value.business.unique_id === biz.scalev_business_uid;
}

async function lookup(biz: Business, orderId: string, read: Read): Promise<DraftOutcome> {
  const params = new URLSearchParams({ order_id: orderId, columns: 'order_id,status,draft_time', page_size: '2' });
  const page = await read(biz.api_key, 'orders?' + params);
  if (!isObject(page) || !Array.isArray(page.data) || typeof page.has_next !== 'boolean') return 'lookup_failed';
  if (page.has_next || page.has_previous || page.data.length > 1) return 'ambiguous';
  if (!page.data.length) return 'not_found';
  const item = page.data[0];
  if (!isObject(item) || item.order_id !== orderId || typeof item.id !== 'string' || !item.id.trim()) return 'ambiguous';
  if (typeof item.status !== 'string' || !item.status) return 'lookup_failed';
  return item.status === 'draft' ? 'confirmed_draft' : 'changed_status';
}

// Create one checker per workspace and job. Do not probe another business,
// rewrite a numeric ID with a UUID, or pass a v3 listing to processOrder.
export function createDraftChecker(
  workspaceId: string, history: Prior[][], businesses: Business[], now: number, read: Read = get,
) {
  const identities = new Map<string, Promise<boolean>>();
  return async (row: DraftRow): Promise<Check | null> => {
    if (!isInactiveDraft(row, now)) return null;
    // Check ownership before using history. A shifted cursor or a disabled
    // account must not let a stale draft reach the multi-key discovery path.
    const code = row.business_code ?? '';
    const owners = businesses.filter(b => b.business_code === code);
    const biz = owners.length === 1 ? owners[0] : null;
    if (!code.trim() || !biz?.api_key) return {
      order_id: row.order_id, business_code: code, draft_resolution: 'business_mismatch',
      checked_at: new Date(now).toISOString(), snapshot: '', reused: false,
    };
    // A unique v2-only account keeps using its own key even after repeated
    // misses. A missing UID never authorizes a v3 or multi-key lookup.
    if (!biz.scalev_business_uid) return null;
    const [last, previous] = history.map(details => details.find(d =>
      d?.order_id === row.order_id && d.business_code === code));
    if (!last) return null;
    const snapshot = createHash('sha256').update(JSON.stringify([
      workspaceId, row.id, row.order_id, code, biz.id, biz.updated_at, biz.scalev_business_uid, row.scalev_id,
      row.created_at, row.synced_at, row.draft_time, draftOwnerConflict(row, biz),
    ])).digest('hex');
    // A transport or permissions failure is not evidence that v2 still
    // returns 404. Retry the configured account's ordinary lookup next run.
    const continuing = last.snapshot === snapshot && !!last.draft_resolution
      && last.draft_resolution !== 'lookup_failed';
    if (!continuing && !(last.error === missing && previous?.error === missing)) return null;
    const result = (draft_resolution: DraftOutcome): Check => ({
      order_id: row.order_id, business_code: code, snapshot, draft_resolution,
      checked_at: new Date(now).toISOString(), reused: false,
    });
    const age = now - Date.parse(last.checked_at ?? '');
    if (continuing && biz.updated_at && last.checked_at && age >= 0 && age < reuseWindow &&
        (last.draft_resolution === 'confirmed_draft' || last.draft_resolution === 'not_found')) {
      return { ...result(last.draft_resolution), checked_at: last.checked_at, reused: true };
    }
    try {
      let sameBusiness = identities.get(code);
      if (!sameBusiness) {
        sameBusiness = verifyBusiness(biz, read);
        identities.set(code, sameBusiness);
      }
      if (!await sameBusiness) return result('business_mismatch');
      const outcome = await lookup(biz, row.order_id, read);
      return result(outcome === 'confirmed_draft' && draftOwnerConflict(row, biz)
        ? 'business_mismatch' : outcome);
    } catch {
      return result('lookup_failed');
    }
  };
}

const reviewLabels = {
  changed_status: 'status berubah',
  business_mismatch: 'bisnis tidak cocok',
  ambiguous: 'hasil ambigu',
  not_found: 'tidak ditemukan',
} as const;

export function draftReviewSummary(details: { draft_resolution?: DraftOutcome }[]) {
  return Object.entries(reviewLabels).flatMap(([reason, label]) => {
    const count = details.filter(item => item.draft_resolution === reason).length;
    return count ? [label + ' ' + count] : [];
  }).join(', ');
}
