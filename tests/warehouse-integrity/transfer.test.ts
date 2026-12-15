import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { beforeEach, test } from 'node:test';
import { failWrite, fixture, installMigration, overlap, sql, startDatabase, state, WEB } from './database';

startDatabase(() => {
  // Exercise the real inventory ownership triggers as well as the balance trigger.
  const ownership = readFileSync(new URL('../../supabase/migrations/167_workspace_inventory_ledger.sql', import.meta.url), 'utf8');
  const triggers = ownership.slice(ownership.indexOf('CREATE OR REPLACE FUNCTION public.set_inventory_workspace_from_product()')).split('DO $$')[0];
  assert.match(triggers, /CREATE TRIGGER set_workspace_warehouse_transfers/);
  sql(triggers);
  installMigration('20261215065443_warehouse_transfer_stock.sql',
    'warehouse_transfer_stock(uuid,uuid,uuid,integer,integer,numeric,text,text,text,text,text)');
  sql('ALTER TABLE warehouse_batches ADD COLUMN created_at timestamptz DEFAULT now()');
});

beforeEach(() => {
  sql(`TRUNCATE warehouse_transfer_receipts;
    UPDATE warehouse_products SET entity='JHN', category='fg' WHERE id=2;
    UPDATE warehouse_batches SET cost_per_unit=100, expired_date='2028-04-01' WHERE id=1;`);
});

function client() {
  const h = fixture();
  const actions = h.load('warehouse-stock-movement-actions') as typeof import('../../lib/warehouse-stock-movement-actions');
  return { ...h, ...actions };
}

const send = (id = crypto.randomUUID(), qty = 3) =>
  client().recordTransfer(1, 1, qty, 'RLB', 'JHN', 'BTN', 'BTN', 'sample', id);

function snapshot() {
  return { ...state(), receipts: sql('SELECT count(*) FROM warehouse_transfer_receipts'), transfers: sql('SELECT count(*) FROM warehouse_transfers'),
    lots: sql('SELECT json_agg(b ORDER BY id) FROM warehouse_batches b') };
}

for (const leg of ['TRANSFER_OUT', 'TRANSFER_IN']) {
  test('Rolls back both lots, transfer and ledger on failure of ' + leg, async () => {
    const id = crypto.randomUUID();
    const before = snapshot();
    const restore = failWrite('warehouse_stock_ledger', `NEW.movement_type='${leg}'`);
    try {
      await assert.rejects(send(id), { message: 'injected write failure' });
      assert.deepEqual(snapshot(), before);
    } finally { restore(); }
    await send(id);
    assert.deepEqual(state().batches, [7, 3, 40]);
    assert.equal(snapshot().transfers, '1');
  });
}

test('Transfer mirrors the original lot and records a balanced, attributed pair in this workspace', async () => {
  sql('DELETE FROM warehouse_batches WHERE id=2');
  const transfer = await send();
  assert.equal(transfer.created_by, WEB);
  assert.equal(transfer.notes, 'sample');
  assert.deepEqual(JSON.parse(sql(`SELECT json_build_array(batch_code,current_qty,initial_qty,cost_per_unit,expired_date)
    FROM warehouse_batches WHERE workspace_id=:'a' AND warehouse_product_id=2`)), ['LOT',3,0,100,'2028-04-01']);
  assert.deepEqual(JSON.parse(sql(`SELECT json_agg(json_build_array(l.warehouse_product_id,l.movement_type,l.quantity,
    l.running_balance,l.reference_id,l.created_by,b.warehouse_product_id,l.notes) ORDER BY l.id)
    FROM warehouse_stock_ledger l JOIN warehouse_batches b ON b.id=l.batch_id AND b.workspace_id=l.workspace_id
    WHERE l.workspace_id=:'a' AND reference_type='transfer'`)), [
    [1,'TRANSFER_OUT',-3,7,String(transfer.id),WEB,1,'Transfer to JHN (BTN)'],
    [2,'TRANSFER_IN',3,3,String(transfer.id),WEB,2,'Transfer from RLB (BTN) — batch LOT'],
  ]);
});

test('Existing target lot preserves a positive cost and adds rather than replaces quantity', async () => {
  sql(`UPDATE warehouse_batches SET current_qty=5,cost_per_unit=200 WHERE id=2;
    INSERT INTO warehouse_stock_ledger(workspace_id,warehouse_product_id,batch_id,quantity,reference_type)
    VALUES (:'a',2,2,5,'manual')`);
  await send();
  assert.deepEqual(state().batches, [7,8,40]);
  assert.equal(sql("SELECT cost_per_unit || '/' || expired_date FROM warehouse_batches WHERE id=2"), '200/2028-04-01');
  assert.equal(sql("SELECT running_balance FROM warehouse_stock_ledger WHERE movement_type='TRANSFER_IN'"), '8');
});

test('Negative target lot cannot absorb stock and a failed operation can be retried safely', async () => {
  sql('UPDATE warehouse_batches SET current_qty=-5 WHERE id=2');
  const before = snapshot();
  const id = crypto.randomUUID();
  await assert.rejects(send(id), /bersaldo negatif/);
  assert.deepEqual(snapshot(), before);
  // Retry against a different source lot in the synthetic fixture.
  sql("UPDATE warehouse_batches SET batch_code='OTHER' WHERE id=1");
  await send(id);
  assert.equal(snapshot().transfers, '1');
  assert.equal(sql('SELECT current_qty FROM warehouse_batches WHERE id=2'), '-5');
  assert.equal(sql("SELECT current_qty FROM warehouse_batches WHERE warehouse_product_id=2 AND batch_code='OTHER'"), '3');
});

test('A conflicting expiry rolls back the transfer, an unknown source expiry preserves the target date', async () => {
  sql(`UPDATE warehouse_batches SET current_qty=6, expired_date='2027-02-02' WHERE id=2;
    INSERT INTO warehouse_stock_ledger(workspace_id,warehouse_product_id,batch_id,quantity,reference_type)
    VALUES (:'a',2,2,6,'manual')`);
  const before = snapshot();
  const id = crypto.randomUUID();
  await assert.rejects(send(id), /kedaluwarsa berbeda/);
  assert.deepEqual(snapshot(), before);
  sql('UPDATE warehouse_batches SET expired_date=NULL WHERE id=1');
  await send(id);
  assert.equal(sql("SELECT current_qty || '/' || expired_date FROM warehouse_batches WHERE id=2"), '9/2027-02-02');
  assert.equal(snapshot().receipts, '1');
});

test('A lost response and concurrent repeats return one transfer even after depletion', async () => {
  const id = crypto.randomUUID();
  const results = await overlap('warehouse_products', () => send(id,10), () => send(id,10));
  const original = await send(id,10);
  for (const result of results) {
    assert.equal(result.status, 'fulfilled');
    if (result.status === 'fulfilled') assert.deepEqual(result.value, original);
  }
  assert.equal(snapshot().transfers,'1');
  assert.equal(snapshot().receipts,'1');
  assert.deepEqual(state().batches,[0,10,40]);
  assert.deepEqual(state().ledger,[[1,-10,WEB],[2,10,WEB]]);
  const after = snapshot();
  await assert.rejects(send(id,1), /data berbeda/);
  const other = client();
  other.control.userId = '00000000-0000-4000-8000-000000000012';
  await assert.rejects(other.recordTransfer(1,1,10,'RLB','JHN','BTN','BTN','sample',id), /data berbeda/);
  await assert.rejects(send(), /saldo Ledger/);
  assert.deepEqual(snapshot(),after);
});

test('Two concurrent transfers cannot spend the same units', async () => {
  const results = await overlap('warehouse_products', () => send(undefined,7), () => send(undefined,7));
  assert.equal(results.filter(r => r.status === 'fulfilled').length,1);
  assert.equal(snapshot().transfers, '1');
  assert.deepEqual(state().batches,[3,7,40]);
  assert.deepEqual(state().ledger,[[1,-7,WEB],[2,7,WEB]]);
});

test('Opposite directions use the same lock order and preserve stock', async () => {
  await send();
  const results = await overlap('warehouse_products', () => send(), () =>
    client().recordTransfer(2,2,1,'JHN','RLB','BTN','BTN',undefined,crypto.randomUUID()));
  for (const r of results) assert.equal(r.status,'fulfilled');
  assert.deepEqual(state().batches,[5,5,40]);
  assert.equal(snapshot().transfers,'3');
  assert.equal(sql("SELECT sum(quantity) FROM warehouse_stock_ledger WHERE reference_type='transfer'"),'0');
});

test('Transfer refuses foreign products and batches, stale locations and missing or incompatible targets', async () => {
  const h = client();
  const move = (pid: number, bid: number, from = 'RLB') =>
    h.recordTransfer(pid,bid,1,from,'JHN','BTN','BTN',undefined,crypto.randomUUID());
  const before = snapshot();
  await assert.rejects(move(3,3), /workspace aktif/);
  await assert.rejects(move(1,1,'RTI'), /lokasi asal/);
  await assert.rejects(move(1,3), /Batch tidak tersedia/);
  await assert.rejects(move(1,2), /Batch tidak tersedia/);
  sql("UPDATE warehouse_products SET unit='box' WHERE id=2");
  await assert.rejects(move(1,1), /belum tersedia/);
  sql("UPDATE warehouse_products SET unit='pcs',category='bonus' WHERE id=2");
  await assert.rejects(move(1,1), /belum tersedia/);
  sql("UPDATE warehouse_products SET category='fg',owner_workspace_id=:'b' WHERE id=2");
  await assert.rejects(move(1,1), /belum tersedia/);
  assert.deepEqual(snapshot(),before);
});

test('Inactive or insufficient lots cannot be spent or silently credited', async () => {
  sql('UPDATE warehouse_batches SET is_active=false WHERE id=2');
  const before = snapshot();
  await assert.rejects(send(), /tujuan tidak tersedia/);
  assert.deepEqual(snapshot(),before);
  sql('UPDATE warehouse_batches SET is_active=true,current_qty=1 WHERE id=1');
  await assert.rejects(send(), /melebihi stok batch/);
  sql('UPDATE warehouse_batches SET is_active=false,current_qty=10 WHERE id=1');
  await assert.rejects(send(), /Batch tidak tersedia/);
  assert.equal(snapshot().transfers,'0');
});

test('Only products with no batch history on either side may transfer by Ledger alone', async () => {
  const h = client();
  const move = () => h.recordTransfer(1,null,2,'RLB','JHN','BTN','BTN',undefined,crypto.randomUUID());
  await assert.rejects(move(), /riwayat batch/);
  sql(`UPDATE warehouse_stock_ledger SET batch_id=NULL WHERE warehouse_product_id=1;
    UPDATE warehouse_stock_reclass_requests SET source_batch_id=NULL;
    DELETE FROM warehouse_batches WHERE id=1;
    UPDATE warehouse_batches SET is_active=false WHERE id=2`);
  assert.deepEqual(await h.getTransferBatchOptions(1), {requiresBatch:false, options:[]});
  await assert.rejects(move(), /riwayat batch/);
  sql('DELETE FROM warehouse_batches WHERE id=2');
  await move();
  assert.deepEqual(state().ledger,[[1,-2,WEB],[2,2,WEB]]);
  assert.equal(sql("SELECT count(batch_id) FROM warehouse_stock_ledger WHERE reference_type='transfer'"),'0');
});

for (const table of ['warehouse_batches','warehouse_transfers','warehouse_transfer_receipts']) {
  test('A failed write to ' + table + ' rolls back all earlier writes', async () => {
    const before = snapshot();
    const restore = failWrite(table, table === 'warehouse_batches' ? 'NEW.warehouse_product_id=2' : 'true');
    try {
      await assert.rejects(send(), /injected write failure/);
      assert.deepEqual(snapshot(),before);
    } finally { restore(); }
  });
}

test('Transfer receipts are server-only, cannot be altered by client roles and have RLS enabled', () => {
  assert.equal(sql("SELECT relrowsecurity FROM pg_class WHERE oid='public.warehouse_transfer_receipts'::regclass"),'t');
  for (const role of ['anon','authenticated']) {
    assert.equal(sql(`SELECT has_table_privilege('${role}', 'public.warehouse_transfer_receipts', 'SELECT,INSERT,UPDATE,DELETE')`),'f');
  }
});
