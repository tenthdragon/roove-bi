import { unstable_cache } from 'next/cache';

import { runWithConcurrency } from './run-with-concurrency';
import { createServiceSupabase } from './supabase-server';

export interface ShippingFeeRow {
  date: string;
  product: string | null;
  channel: string | null;
  shipping_charge: number | string | null;
}

interface DateRangeChunk {
  from: string;
  to: string;
}

const DEFAULT_CHUNK_DAYS = 7;
const DIRECT_QUERY_DAY_THRESHOLD = 14;
const RPC_CONCURRENCY = 4;

// Share one FIFO across server bundles in this process. A range can split
// recursively, so only an actual RPC may hold a slot.
interface ShippingPool {
  active: number;
  waiting: Array<() => void>;
  pending: Map<string, Promise<ShippingFeeRow[]>>;
}

const server = globalThis as typeof globalThis & { shippingFeePool?: ShippingPool };
const pool: ShippingPool = server.shippingFeePool ??= {
  active: 0,
  waiting: [],
  pending: new Map(),
};

function parseIsoDate(value: string) {
  return new Date(`${value}T00:00:00Z`);
}

function formatIsoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function countDaysInclusive(from: string, to: string) {
  const start = parseIsoDate(from);
  const end = parseIsoDate(to);
  const diffMs = end.getTime() - start.getTime();
  return Math.floor(diffMs / 86400000) + 1;
}

function addDays(value: string, days: number) {
  const date = parseIsoDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return formatIsoDate(date);
}

export function splitIsoDateRange(from: string, to: string, maxDays = DEFAULT_CHUNK_DAYS): DateRangeChunk[] {
  const totalDays = countDaysInclusive(from, to);
  if (totalDays <= 0) return [];

  const chunks: DateRangeChunk[] = [];
  let cursor = from;

  while (cursor <= to) {
    const remainingDays = countDaysInclusive(cursor, to);
    const chunkDays = Math.min(maxDays, remainingDays);
    const chunkTo = addDays(cursor, chunkDays - 1);
    chunks.push({ from: cursor, to: chunkTo });
    cursor = addDays(chunkTo, 1);
  }

  return chunks;
}

function normalizeMoney(value: number | string | null | undefined) {
  return Number(value || 0);
}

export function mergeShippingFeeRows(groups: ShippingFeeRow[][]) {
  const merged = new Map<string, ShippingFeeRow>();

  groups.flat().forEach((row) => {
    const date = row.date;
    const product = row.product || 'Unknown';
    const channel = row.channel || 'Unknown';
    const key = `${date}|${product}|${channel}`;
    const existing = merged.get(key);

    if (!existing) {
      merged.set(key, {
        date,
        product,
        channel,
        shipping_charge: normalizeMoney(row.shipping_charge),
      });
      return;
    }

    existing.shipping_charge = normalizeMoney(existing.shipping_charge) + normalizeMoney(row.shipping_charge);
  });

  return Array.from(merged.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
      || (a.product || '').localeCompare(b.product || '')
      || (a.channel || '').localeCompare(b.channel || '')
  );
}

function isStatementTimeoutError(error: unknown) {
  if (!(error instanceof Error)) return false;
  return /statement timeout|canceling statement due to statement timeout/i.test(error.message);
}

async function fetchShippingFeeChunk(workspaceId: string, from: string, to: string, revision: number) {
  const key = JSON.stringify([workspaceId, from, to, revision]);
  const pending = pool.pending.get(key);
  if (pending) return pending;

  const request = queryShippingFees(workspaceId, from, to);
  pool.pending.set(key, request);
  try {
    return await request;
  } finally {
    pool.pending.delete(key);
  }
}

async function queryShippingFees(workspaceId: string, from: string, to: string) {
  if (pool.active < RPC_CONCURRENCY) {
    pool.active++;
  } else {
    await new Promise<void>((resolve) => pool.waiting.push(resolve));
  }

  try {
    const svc = createServiceSupabase();
    const result = await svc.rpc('get_workspace_daily_shipping_charge_data', {
      p_workspace_id: workspaceId,
      p_from: from,
      p_to: to,
    });

    if (result.error) {
      throw new Error(result.error.message);
    }

    return (result.data ?? []) as ShippingFeeRow[];
  } finally {
    const next = pool.waiting.shift();
    if (next) next(); // Transfer the slot directly to the oldest waiter.
    else pool.active--;
  }
}

async function fetchShippingFeeRangeUncached(
  workspaceId: string,
  from: string,
  to: string,
  revision: number,
): Promise<ShippingFeeRow[]> {
  const totalDays = countDaysInclusive(from, to);
  if (totalDays <= 0) return [];

  if (totalDays <= DIRECT_QUERY_DAY_THRESHOLD) {
    try {
      return await fetchShippingFeeChunk(workspaceId, from, to, revision);
    } catch (error) {
      if (!isStatementTimeoutError(error) || totalDays === 1) throw error;
    }
  }

  // A timed-out chunk retries as two disjoint halves (7 days -> 4 + 3).
  const chunkSize = totalDays > DIRECT_QUERY_DAY_THRESHOLD ? DEFAULT_CHUNK_DAYS : Math.ceil(totalDays / 2);
  const chunks = splitIsoDateRange(from, to, chunkSize);
  const chunkRows = await runWithConcurrency(
    chunks,
    RPC_CONCURRENCY,
    async (chunk) =>
      fetchShippingFeeRangeUncached(workspaceId, chunk.from, chunk.to, revision),
  );

  return mergeShippingFeeRows(chunkRows);
}

const getCachedShippingFeeRange = unstable_cache(
  async (workspaceId: string, from: string, to: string, financialRevision: number) =>
    fetchShippingFeeRangeUncached(workspaceId, from, to, financialRevision),
  ['shipping-fee-range-v2-workspace'],
  {
    revalidate: 300,
    tags: ['shipping-fee-range'],
  },
);

export async function getShippingFeeRange(
  workspaceId: string,
  from: string,
  to: string,
  financialRevision = 0,
) {
  return getCachedShippingFeeRange(workspaceId, from, to, financialRevision);
}
