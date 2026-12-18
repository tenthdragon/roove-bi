import { extractScalevNumericId, normalizeScalevNumericId } from './scalev-id';
import type { createServiceSupabase } from './service-supabase';

export type ScalevSyncAccount = {
  id: number;
  updated_at: string | null;
  business_code: string;
  business_name?: string | null;
  scalev_business_uid: string | null;
  api_key: string;
};
type Store = { store_name: string | null; business_id: number | null };
type Identity = {
  business?: { unique_id?: string } | null;
  business_name?: string | null;
  order_id?: string | null;
};
type LocalOrder = {
  id: number;
  order_id: string;
  business_code: string | null;
  store_name: string | null;
  status: string;
  synced_at?: string | null;
  scalev_id?: string | null;
  raw_data?: Identity | null;
};
type RemoteOrder = Identity & { status?: string; store?: { name?: string } };
const storeKey = (value: string | null | undefined) => String(value ?? '').trim().toLowerCase();

// A store can belong to multiple businesses. Never discover ownership by
// attempting writes with one API key after another.
export function createSyncAccountResolver(accounts: ScalevSyncAccount[], stores: Store[]) {
  const mapped = new Map<string, Set<number | null>>();
  for (const store of stores) {
    const name = storeKey(store.store_name);
    if (!name) continue;
    const ids = mapped.get(name) ?? new Set();
    ids.add(store.business_id);
    mapped.set(name, ids);
  }
  return (row: LocalOrder, repair: boolean) => {
    const code = row.business_code;
    if (!row.order_id?.trim()) throw new Error('Missing ScaleV order reference');
    if (repair && !code) throw new Error('Repair requires a configured order business');
    const ids = mapped.get(storeKey(row.store_name));
    if (!code && ids && ids.size > 1) throw new Error('Ambiguous ScaleV store mapping');
    const candidates = code ? accounts.filter(b => b.business_code === code)
      : ids ? accounts.filter(b => ids.has(b.id)) : accounts;
    const owner = candidates[0];
    if (candidates.length !== 1 || !owner?.business_code?.trim() || !owner.api_key ||
        accounts.some(b => b.id !== owner.id && b.business_code === owner.business_code)) {
      throw new Error('ScaleV business unavailable or ambiguous');
    }
    return owner;
  };
}

export function verifySyncIdentity(row: LocalOrder, owner: ScalevSyncAccount, detail: RemoteOrder) {
  if (!row.order_id?.trim() || detail?.order_id !== row.order_id ||
      typeof detail?.status !== 'string' || !detail.status.trim()) {
    throw new Error('ScaleV order reference or status mismatch');
  }
  if (row.raw_data?.order_id && row.raw_data.order_id !== row.order_id) {
    throw new Error('Stored ScaleV order reference mismatch');
  }
  const originalUid = row.raw_data?.business?.unique_id;
  const remoteUid = detail.business?.unique_id;
  if (originalUid && remoteUid && originalUid !== remoteUid) throw new Error('ScaleV business UID mismatch');
  for (const value of [row.raw_data, detail]) {
    const numeric = value as { id?: unknown; scalev_id?: unknown } | null;
    const id = normalizeScalevNumericId(numeric?.id);
    const explicit = normalizeScalevNumericId(numeric?.scalev_id);
    if (id && explicit && id !== explicit) throw new Error('Conflicting ScaleV numeric IDs');
  }
  const stored = normalizeScalevNumericId(row.scalev_id);
  const raw = extractScalevNumericId(row.raw_data);
  if (stored && raw && stored !== raw) throw new Error('Stored ScaleV numeric ID mismatch');
  const expected = stored || raw;
  const received = extractScalevNumericId(detail);
  if (expected && received && expected !== received) throw new Error('ScaleV numeric ID mismatch');
  for (const data of [row.raw_data, detail]) {
    const uid = data?.business?.unique_id;
    if (uid && owner.scalev_business_uid && uid !== owner.scalev_business_uid) {
      throw new Error('ScaleV business identity mismatch');
    }
    if (!row.business_code && data?.business_name && data.business_name !== owner.business_name) {
      throw new Error('ScaleV business name mismatch');
    }
  }
  if (!row.business_code && row.store_name && storeKey(row.store_name) !== storeKey(detail.store?.name)) {
    throw new Error('ScaleV store identity mismatch');
  }
}

// Check the actual affected row. PostgREST can return success with no rows
// when the snapshot has changed since selection.
export async function writeSyncIdentity(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  row: LocalOrder,
  owner: ScalevSyncAccount,
) {
  const patch: { business_code?: string; scalev_id?: string } = {};
  if (!row.business_code) patch.business_code = owner.business_code;
  const id = extractScalevNumericId(row.raw_data);
  if (!row.scalev_id && id) patch.scalev_id = id;
  if (!patch.business_code && !patch.scalev_id) return row;
  let query = svc.from('scalev_orders').update(patch)
    .eq('workspace_id', workspaceId).eq('id', row.id)
    .eq('order_id', row.order_id).eq('status', row.status);
  query = row.business_code == null ? query.is('business_code', null) : query.eq('business_code', row.business_code);
  query = row.scalev_id == null ? query.is('scalev_id', null) : query.eq('scalev_id', row.scalev_id);
  query = row.synced_at == null ? query.is('synced_at', null) : query.eq('synced_at', row.synced_at);
  const { data, error } = await query.select('id, business_code, synced_at').maybeSingle();
  if (error) throw error;
  if (data?.id !== row.id || data.business_code !== owner.business_code) {
    throw new Error('ScaleV order changed before identity update');
  }
  return { ...row, ...patch, synced_at: data.synced_at };
}
