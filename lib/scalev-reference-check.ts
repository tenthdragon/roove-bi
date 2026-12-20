import { fetchOrderDetail } from './scalev-api';
import { normalizeScalevNumericId } from './scalev-id';
import { verifySyncIdentity, type ScalevSyncAccount } from './scalev-sync-account';

type Order = Parameters<typeof verifySyncIdentity>[0] & {
  raw_data?: { id?: unknown; store?: { id?: unknown } } | null;
};

export function isScalevNotFound(error: unknown) {
  return error instanceof Error && /^Scalev API (?:error|returned code) 404:/.test(error.message);
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function validId(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value);
  return typeof value === 'string' && (/^[1-9][0-9]*$/.test(value) || uuid.test(value)) ? value : null;
}

// A reference lookup may return a UUID instead of the historic numeric ID.
// Return only a verdict. Never feed this payload into the order writer.
export async function verifyMissingNumericOrder(
  row: Order, owner: ScalevSyncAccount, attempted: string, checkLease?: () => Promise<void>,
): Promise<boolean> {
  const raw = row.raw_data;
  const uid = owner.scalev_business_uid;
  const store = validId(raw?.store?.id);
  if (!['pending', 'confirmed', 'ready', 'paid', 'processing', 'in_process'].includes(row.status)
      || !row.business_code || row.business_code !== owner.business_code
      || !uid?.trim() || raw?.business?.unique_id !== uid || !store
      || !/^(?=.*[A-Z])[A-Z0-9]{1,19}$/.test(row.order_id) || raw.order_id !== row.order_id
      || normalizeScalevNumericId(row.scalev_id) !== attempted
      || validId(raw.id) !== attempted) return false;

  await checkLease?.();
  let detail;
  try {
    detail = await fetchOrderDetail(owner.api_key, 'https://api.scalev.id/v2', row.order_id);
  } catch (error) {
    if (isScalevNotFound(error)) return false;
    throw new Error('ScaleV reference lookup failed');
  }
  try {
    verifySyncIdentity(row, owner, detail);
  } catch {
    throw new Error('ScaleV reference identity requires review');
  }
  if (!validId(detail.id) || detail.business?.unique_id !== uid || validId(detail.store?.id) !== store ||
      detail.deleted_at || detail.duplicate_of_order_id || detail.is_possible_duplicate) {
    throw new Error('ScaleV reference identity requires review');
  }
  if (detail.status !== row.status) throw new Error('ScaleV reference status changed, review required');
  return true;
}
