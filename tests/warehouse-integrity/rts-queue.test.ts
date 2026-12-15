import assert from 'node:assert/strict';
import test from 'node:test';
import { OTHER_WORKSPACE } from '../helpers/warehouse-actions-harness';
import { fixture, installMigration, sql, startDatabase } from './database';
import type { RtsQuery } from '../../lib/warehouse-rts-queue-actions';

startDatabase(() => {
  sql(`ALTER TABLE warehouse_rts_verifications ADD COLUMN scalev_order_id int,
    ADD COLUMN expected_total_qty numeric NOT NULL DEFAULT 2,
    ADD COLUMN triggered_at timestamptz NOT NULL DEFAULT '2026-01-01';
    ALTER TABLE warehouse_rts_verification_items ADD COLUMN scalev_product_summary text;`);
  installMigration('20261215020809_warehouse_rts_queue_page.sql', 'warehouse_rts_queue_page(uuid,text,text,timestamptz,bigint)');
});

const query: RtsQuery = { status: 'pending', search: '', before: null };

test('RTS totals, status and search cover older orders beyond the first 1,000 headers', async () => {
  const { rts } = fixture();
  sql(`INSERT INTO warehouse_rts_verifications (id, workspace_id, order_id, status, expected_total_qty, triggered_at)
    SELECT i, :'a', 'R-' || i, 'completed', 8, '2026-03-01' FROM generate_series(100,3474) i;
    INSERT INTO warehouse_rts_verifications (id, workspace_id, order_id, expected_total_qty, triggered_at)
    SELECT i, :'a', 'P-' || i, CASE WHEN i <= 39 THEN 2 ELSE 1 END, '2026-02-01 00:00:00.123456+00'
      FROM generate_series(10,61) i;
    INSERT INTO warehouse_rts_verifications (id, workspace_id, order_id, status)
      VALUES (62, :'a', 'Cancelled', 'cancelled'), (63, :'b', 'Foreign', 'pending');`);
  const first = await rts.getWarehouseRtsQueue(query);
  assert.deepEqual([first.pendingCount, first.pendingQty, first.completedCount], [53, 84, 3375]);
  assert.equal(first.rows.length, 25);
  assert.match(first.next!.at, /123456/);
  sql(`INSERT INTO warehouse_rts_verifications(id,workspace_id,order_id,triggered_at)
    VALUES (64,:'a','NEW','2026-04-01');`);
  const second = await rts.getWarehouseRtsQueue({ ...query, before: first.next });
  const third = await rts.getWarehouseRtsQueue({ ...query, before: second.next });
  assert.equal(third.next, null);
  assert.deepEqual([...first.rows, ...second.rows, ...third.rows].map(r => r.id),
    [...Array.from({length: 52}, (_, i) => 61 - i), 8]);
  const old = await rts.getWarehouseRtsQueue({ ...query, status: 'all', search: ' rTs-8 ' });
  assert.deepEqual(old.rows.map(r => r.id), [8]);
  assert.deepEqual([old.pendingCount, old.completedCount], [54, 3375]);
  const cancelled = await rts.getWarehouseRtsQueue({ ...query, status: 'cancelled' });
  assert.deepEqual(cancelled.rows.map(r => r.id), [62]);
  assert.deepEqual((await rts.getWarehouseRtsQueue({ ...query, status: 'completed', search: 'RTS-8' })).rows, []);
});

test('RTS searches literal product names and allocations and preserves the whole review', async () => {
  const { rts } = fixture();
  sql(`UPDATE warehouse_rts_verification_items SET scalev_product_summary='20%_off',
      notes='secret [RTS_META]{"mode":"decompose","allocations":[{"warehouse_product_id":2,"warehouse_product_name":"Sample WIP","quantity":1}]}';
    INSERT INTO warehouse_rts_verification_items(id,workspace_id,verification_id,warehouse_product_id,expected_qty,notes,target_batch_id,restock_qty)
      VALUES(12,:'a',8,2,1,'[RTS_META]bad',2,1);`);
  for (const search of ['alpha','20%_', 'SAMPLE wip', 'post_go_live']) {
    const page = await rts.getWarehouseRtsQueue({...query, search});
    assert.equal(page.rows.length, 1);
    const items = page.rows[0].items;
    assert.equal(items.length, 2);
    assert.equal(items[0].allocations[0].warehouse_product_name, 'Sample WIP');
    assert.equal(items[1].allocations[0].target_batch_code_snapshot, 'LOT');
  }
  for (const search of ['secret', '20___off', 'not-found']) {
    assert.deepEqual((await rts.getWarehouseRtsQueue({...query, search})).rows, []);
  }
});

test('RTS requires Warehouse access and scopes headers, items, joined records and totals', async () => {
  const { rts, control, permissions } = fixture();
  control.denyTab = true;
  await assert.rejects(rts.getWarehouseRtsQueue(query), /Forbidden tab/);
  assert.deepEqual(permissions, ['warehouse']);
  control.denyTab = false;
  await assert.rejects(rts.getWarehouseRtsQueue({...query, search:'x'.repeat(201)}), /tidak valid/);
  await assert.rejects(rts.getWarehouseRtsQueue({...query, before:{at:'bad',id:'0'}}), /tidak valid/);
  sql(`UPDATE warehouse_rts_verification_items SET warehouse_product_id=3,target_batch_id=3;
    INSERT INTO warehouse_rts_verification_items(id,workspace_id,verification_id,warehouse_product_id,scalev_product_summary)
      VALUES(12,:'b',8,1,'hidden');`);
  const { rows } = await rts.getWarehouseRtsQueue(query);
  assert.equal(rows[0].items.length, 1);
  assert.equal(rows[0].items[0].warehouse_products, null);
  assert.equal(rows[0].items[0].warehouse_batches, null);
  for (const search of ['Beta','hidden']) assert.deepEqual((await rts.getWarehouseRtsQueue({...query, search})).rows, []);
  control.workspaceId = OTHER_WORKSPACE;
  assert.deepEqual(await rts.getWarehouseRtsQueue(query),
    {pendingCount:0, completedCount:0, pendingQty:0, rows:[], next:null});
});

test('RTS batch preflight returns only owned lot fields including inactive lots via PostgREST', async () => {
  const { reads } = fixture();
  sql(`ALTER TABLE warehouse_batches ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now();
    INSERT INTO warehouse_batches(warehouse_product_id,workspace_id,batch_code,current_qty,is_active)
    VALUES (1,:'a','INACTIVE',-2,false),(1,:'b','OTHER',9,true);`);
  const lots = await reads.getRtsBatches([1, 2, 1]);
  assert.deepEqual(lots[1].map(b => b.batch_code), ['LOT', 'INACTIVE']);
  assert.equal(lots[1][1].current_qty, -2);
  assert.deepEqual(lots[2], [{ id: 2, batch_code: 'LOT', current_qty: 0, is_active: true, expired_date: null }]);
  await assert.rejects(reads.getRtsBatches([1, 3]), /workspace aktif/);
});
