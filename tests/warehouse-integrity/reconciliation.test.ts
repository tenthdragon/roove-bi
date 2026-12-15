import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { failWrite, fixture, installMigration, overlap, sql, startDatabase, state } from './database';
import { WORKSPACE as W, OTHER_WORKSPACE as B } from '../helpers/warehouse-actions-harness';

startDatabase(() => {
  sql(`CREATE TABLE scalev_orders(id bigint PRIMARY KEY, workspace_id uuid, order_id text,
       status text, shipped_time timestamptz, completed_time timestamptz);
    ALTER TABLE warehouse_stock_ledger ADD scalev_order_id int, ADD created_at timestamptz DEFAULT now();
    ALTER TABLE warehouse_batches ADD created_at timestamptz DEFAULT now();
    GRANT SELECT, UPDATE ON scalev_orders TO warehouse_test;`);
  const fifo = readFileSync(new URL('../../supabase/migrations/20261214120408_warehouse_fifo_running_balance.sql', import.meta.url), 'utf8');
  sql(fifo.slice(fifo.indexOf('CREATE OR REPLACE FUNCTION public.warehouse_deduct_fifo(')));
  installMigration('20261215151500_warehouse_reconcile_scalev_order.sql',
    'warehouse_reconcile_scalev_order(uuid,integer,text,text,timestamptz,jsonb,jsonb,text)');
});

const when = '2026-05-01T12:00:00Z';
beforeEach(() => {
  sql(`TRUNCATE scalev_orders;
    INSERT INTO scalev_orders VALUES (42,:'a','A','shipped','${when}',null),(43,:'b','A','shipped','${when}',null);`);
});
const target = { warehouse_product_id: 1, quantity: 3, notes: 'Auto test' };
const existing = [{ warehouse_product_id: 1, batch_id: 1, quantity: 3 }];
async function post(extra: Record<string, unknown> = {}) {
  const { data, error } = await fixture().client.rpc('warehouse_reconcile_scalev_order', {
    p_workspace_id: W, p_order_id: 'A', p_scalev_order_id: 42, p_status: 'shipped', p_effective_at: when,
    p_expected: [], p_targets: [target], p_reversal_note: 'Reversal test', ...extra,
  });
  if (error) throw new Error(error.message);
  return data;
}
const reverse = () => post({ p_expected: existing, p_targets: [], p_status: 'cancelled' });

test('overlapping deliveries and cancellations only post once per order state', async () => {
  const deliveries = await overlap('warehouse_products', () => post(), () => post());
  assert.equal(deliveries.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(String(deliveries.find(r => r.status === 'rejected')?.reason), /Ledger order berubah/);
  assert.deepEqual(state().batches, [7, 0, 40]);
  sql("UPDATE scalev_orders SET status='cancelled' WHERE id=42");
  const cancellations = await overlap('warehouse_products', reverse, reverse);
  assert.equal(cancellations.filter(r => r.status === 'fulfilled').length, 1);
  assert.match(String(cancellations.find(r => r.status === 'rejected')?.reason), /Ledger order berubah/);
  assert.deepEqual(state().batches, [10, 0, 40]);
  assert.deepEqual(state().ledger, [[1, -3, null], [1, 3, null]]);
  assert.equal(sql("SELECT running_balance FROM warehouse_stock_ledger WHERE scalev_order_id=42 ORDER BY id DESC LIMIT 1"), '10');
});

test('a failed reversal insert rolls back the batch increment and permits a retry', async () => {
  await post();
  sql("UPDATE scalev_orders SET status='cancelled' WHERE id=42");
  const before = state();
  const restore = failWrite('warehouse_stock_ledger', "NEW.movement_type='IN'");
  try { await assert.rejects(reverse, /injected write failure/); } finally { restore(); }
  assert.deepEqual(state(), before);
  assert.deepEqual(await reverse(), { reversed: 1, deducted: 0 });
});

test('failure on the final component undoes both the reversal and earlier FIFO targets', async () => {
  await post();
  const before = state();
  const restore = failWrite('warehouse_stock_ledger', "NEW.warehouse_product_id=2");
  const change = { p_expected: existing, p_targets: [{ ...target, quantity: 2 }, { ...target, warehouse_product_id: 2 }] };
  try { await assert.rejects(post(change), /injected write failure/); } finally { restore(); }
  assert.deepEqual(state(), before);
  assert.deepEqual(await post(change), { reversed: 1, deducted: 2 });
  assert.deepEqual(state().batches, [8, 0, 40]);
  assert.deepEqual(state().ledger, [[1, -3, null], [1, 3, null], [1, -2, null], [2, -3, null]]);
});

test('foreign orders, mismatched identities, inactive products, stale snapshots and RTS cannot post', async () => {
  const before = state();
  for (const extra of [{ p_workspace_id: B }, { p_scalev_order_id: 43 }, { p_order_id: 'B' },
    { p_status: 'cancelled' }, { p_effective_at: null }, { p_expected: existing },
    { p_targets: [{ ...target, warehouse_product_id: 3 }] }, { p_targets: [{ ...target, quantity: 0 }] }]) {
    await assert.rejects(post(extra));
  }
  sql('UPDATE warehouse_products SET is_active=false WHERE id=1');
  await assert.rejects(post());
  sql("UPDATE warehouse_products SET is_active=true; UPDATE scalev_orders SET status='shipped_rts'");
  await assert.rejects(post({ p_status: 'shipped_rts' }), /Status order/);
  assert.deepEqual(state(), before);
});

test('unlinked legacy deductions are counted together with linked reversals on retry', async () => {
  await post();
  sql("UPDATE warehouse_stock_ledger SET scalev_order_id=NULL WHERE scalev_order_id=42");
  await assert.rejects(post(), /Ledger order berubah/);
  sql("UPDATE scalev_orders SET status='cancelled' WHERE id=42");
  await reverse();
  await assert.rejects(reverse(), /Ledger order berubah/);
  assert.deepEqual(state().batches, [10, 0, 40]);
});

test('TypeScript reader and RPC handle split FIFO, decimal sums and unbatched shortages end-to-end', async () => {
  const h = fixture();
  const api = h.load('warehouse-reconciliation-internal') as typeof import('../../lib/warehouse-reconciliation-internal');
  const svc = h.client as unknown as Parameters<typeof api.loadOutstandingGroups>[0];
  const order = { id: 42, order_id: 'A', business_code: 'RTI', status: 'shipped', shipped_time: when };
  const targets = [0.1, 0.2, 11].map(quantity => ({
    warehouse_product_id: 1, quantity, scalev_product_name: 'Tea', note_context: 'test',
  }));
  const initial = await api.loadOutstandingGroups(svc, W, order);
  assert.deepEqual(initial, []);
  const posted = await api.postOrderReconciliation(svc, W, order, initial, targets, '', 'legacy');
  assert.deepEqual(posted, { reversed: 0, deducted: 3 });
  assert.deepEqual(state().batches, [0, 0, 40]);
  const groups = await api.loadOutstandingGroups(svc, W, order);
  assert.deepEqual(groups, [...existing.map(x => ({ ...x, quantity: 10 })), { warehouse_product_id: 1, batch_id: null, quantity: 1.3 }]);
  assert.equal(sql("SELECT count(*) FROM warehouse_stock_ledger WHERE scalev_order_id=42 AND created_at='2026-05-01 12:00Z' AND notes LIKE 'Auto: Tea %'"), '4');
  sql("UPDATE scalev_orders SET status='cancelled' WHERE id=42");
  order.status = 'cancelled';
  assert.deepEqual(await api.postOrderReconciliation(svc, W, order, groups, [], 'status changed to cancelled', 'legacy'),
    { reversed: 2, deducted: 0 });
  assert.deepEqual(await api.loadOutstandingGroups(svc, W, order), []);
  assert.deepEqual(state().batches, [10, 0, 40]);
});

test('floating point comparison restores the exact database quantity, rejecting a stale batch or quantity', async () => {
  await post({ p_targets: [{ ...target, quantity: 0.1 }, { ...target, quantity: 0.2 }] });
  sql("UPDATE scalev_orders SET status='cancelled' WHERE id=42");
  const before = state();
  for (const snapshot of [[{ ...existing[0], quantity: 0.301 }], [{ ...existing[0], quantity: 0.3, batch_id: null }], [...existing, ...existing]]) {
    await assert.rejects(post({ p_status: 'cancelled', p_expected: snapshot, p_targets: [] }), /Ledger order berubah/);
    assert.deepEqual(state(), before);
  }
  await post({ p_status: 'cancelled', p_expected: [{ ...existing[0], quantity: 0.1 + 0.2 }], p_targets: [] });
  assert.equal(sql('SELECT current_qty=10 FROM warehouse_batches WHERE id=1'), 't');
  assert.equal(sql('SELECT sum(quantity)=0 FROM warehouse_stock_ledger WHERE scalev_order_id=42'), 't');
});

test('an ambiguous unlinked reference or a batch from another workspace blocks the whole reversal', async () => {
  await post();
  sql(`UPDATE scalev_orders SET status='cancelled' WHERE id=42;
    UPDATE warehouse_stock_ledger SET scalev_order_id=NULL WHERE scalev_order_id=42;
    INSERT INTO scalev_orders VALUES (44,:'a','A','shipped','${when}',null);`);
  const before = state();
  await assert.rejects(reverse(), /ambigu/);
  assert.deepEqual(state(), before);
  sql("UPDATE warehouse_stock_ledger SET scalev_order_id=42, batch_id=3 WHERE reference_id='A'");
  await assert.rejects(post({ p_status: 'cancelled', p_expected: [{ ...existing[0], batch_id: 3 }], p_targets: [] }), /Batch reversal/);
  assert.deepEqual(state(), before);
});
