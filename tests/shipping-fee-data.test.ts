import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import { runWithConcurrency } from '../lib/run-with-concurrency';

import {
  countDaysInclusive,
  mergeShippingFeeRows,
  splitIsoDateRange,
} from '../lib/shipping-fee-data';

test('counts inclusive day spans correctly', () => {
  assert.equal(countDaysInclusive('2026-04-01', '2026-04-01'), 1);
  assert.equal(countDaysInclusive('2026-04-01', '2026-04-07'), 7);
  assert.equal(countDaysInclusive('2026-04-01', '2026-04-26'), 26);
});

test('splits date ranges into non-overlapping fixed-size chunks', () => {
  assert.deepEqual(
    splitIsoDateRange('2026-04-01', '2026-04-15', 7),
    [
      { from: '2026-04-01', to: '2026-04-07' },
      { from: '2026-04-08', to: '2026-04-14' },
      { from: '2026-04-15', to: '2026-04-15' },
    ],
  );
});

test('merges chunked shipping fee rows back into stable grouped totals', () => {
  const merged = mergeShippingFeeRows([
    [
      { date: '2026-04-01', product: 'Alpha', channel: 'Shopee', shipping_charge: 1000 },
      { date: '2026-04-01', product: 'Alpha', channel: 'TikTok Shop', shipping_charge: 500 },
    ],
    [
      { date: '2026-04-01', product: 'Alpha', channel: 'Shopee', shipping_charge: '250' },
      { date: '2026-04-02', product: 'Beta', channel: 'Shopee', shipping_charge: 750 },
    ],
  ]);

  assert.deepEqual(merged, [
    { date: '2026-04-01', product: 'Alpha', channel: 'Shopee', shipping_charge: 1250 },
    { date: '2026-04-01', product: 'Alpha', channel: 'TikTok Shop', shipping_charge: 500 },
    { date: '2026-04-02', product: 'Beta', channel: 'Shopee', shipping_charge: 750 },
  ]);
});

type Params = { p_workspace_id: string; p_from: string; p_to: string };
type Shipping = typeof import('../lib/shipping-fee-data');

// Separate server bundles share globalThis, but never a persistent test cache.
function shippingBundle(rpc: (params: Params) => Promise<unknown>): Shipping {
  const source = readFileSync(new URL('../lib/shipping-fee-data.ts', import.meta.url), 'utf8');
  const { outputText } = transpileModule(source, {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
  });
  const mocks: Record<string, unknown> = {
    'next/cache': { unstable_cache: (fn: unknown) => fn },
    './run-with-concurrency': { runWithConcurrency },
    './supabase-server': { createServiceSupabase: () => ({
      rpc: (name: string, params: Params) => {
        assert.equal(name, 'get_workspace_daily_shipping_charge_data');
        return rpc(params);
      },
    }) },
  };
  const api = {} as Shipping;
  new Function('require', 'exports', outputText)((id: string) => {
    assert.ok(id in mocks, id);
    return mocks[id];
  }, api);
  return api;
}

const timeout = { error: { code: '57014', message: 'canceling statement due to statement timeout' } };

test('12 concurrent months, including retries across bundles, share four slots without losing days', { timeout: 5000 }, async () => {
  let active = 0;
  let peak = 0;
  let attempts = 0;
  const rpc = async ({ p_from, p_to }: Params) => {
    attempts++;
    peak = Math.max(peak, ++active);
    await setImmediate();
    active--;
    if (countDaysInclusive(p_from, p_to) === 7) return timeout;
    return { data: splitIsoDateRange(p_from, p_to, 1).map(({ from }) => ({
      date: from, product: 'Alpha', channel: 'Web', shipping_charge: '250',
    })) };
  };
  const bundles = [shippingBundle(rpc), shippingBundle(rpc)];
  const months = Array.from({ length: 12 }, (_, i) => ({
    from: new Date(Date.UTC(2026, i, 1)).toISOString().slice(0, 10),
    to: new Date(Date.UTC(2026, i + 1, 0)).toISOString().slice(0, 10),
  }));
  const rows = (await Promise.all(months.map(({ from, to }, i) =>
    bundles[i % 2].getShippingFeeRange('a', from, to, 7)))).flat();
  assert.equal(peak, 4);
  assert.equal(attempts, 48 * 3 + 11); // 48 failed weeks, two retries each, 11 short tails
  assert.deepEqual(rows.map(row => row.date), splitIsoDateRange('2026-01-01','2026-12-31',1).map(day => day.from));
  assert.equal(rows.reduce((sum, row) => sum + Number(row.shipping_charge), 0), 365 * 250);
});

test('only simultaneous identical workspace, dates and revision share an RPC', async () => {
  let calls = 0;
  const { getShippingFeeRange } = shippingBundle(async ({ p_workspace_id, p_from }) => {
    const id = ++calls;
    await setImmediate();
    return { data: [{ date: p_from, product: p_workspace_id, shipping_charge: id }] };
  });
  const read = (w: string, rev: number, date = '2026-02-01') => getShippingFeeRange(w, date, date, rev);
  const results = await Promise.all([read('a', 1), read('a', 1), read('b', 1), read('a', 2), read('a', 1, '2026-02-02')]);
  assert.deepEqual(results.map(rows => rows[0].shipping_charge), [1, 1, 2, 3, 4]);
  assert.equal(results[2][0].product, 'b');
  await read('a', 1);
  assert.equal(calls, 5);
});

test('permission errors and one-day timeouts propagate, then a fresh request can recover', async () => {
  let calls = 0;
  const { getShippingFeeRange } = shippingBundle(async () => {
    calls++;
    if (calls === 1) return { error: { code: '42501', message: 'permission denied' } };
    if (calls === 2) return timeout;
    return { data: [] };
  });
  const read = (to: string) => getShippingFeeRange('a', '2026-02-01', to);
  await assert.rejects(read('2026-02-07'), /permission denied/);
  assert.equal(calls, 1);
  await assert.rejects(read('2026-02-01'), /statement timeout/);
  assert.deepEqual(await read('2026-02-01'), []);
  assert.equal(calls, 3);
});
