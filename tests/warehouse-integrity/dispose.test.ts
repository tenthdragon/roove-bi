import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, installMigration, sql, startDatabase, failWrite, overlap, state, WEB } from './database';

startDatabase(() => {
  sql('ALTER TABLE warehouse_batches ADD COLUMN created_at timestamptz DEFAULT now()');
  installMigration('20261215021713_warehouse_dispose_stock.sql', 'warehouse_dispose_stock(uuid,integer,integer,numeric,uuid,text,uuid)');
});

function movements() {
  return fixture().load('warehouse-stock-movement-actions') as typeof import('../../lib/warehouse-stock-movement-actions');
}

test('Dispose requires an available matching batch, even after depletion or deactivation', async () => {
  const { recordDispose, getDisposeBatchOptions } = movements();
  const before = state();
  await assert.rejects(recordDispose(1,null,1,undefined,crypto.randomUUID()), /Pilih batch/);
  await assert.rejects(recordDispose(1,2,1,undefined,crypto.randomUUID()), /Batch tidak/);
  await assert.rejects(recordDispose(1,3,1,undefined,crypto.randomUUID()), /workspace aktif/);
  await assert.rejects(recordDispose(1,1,11,undefined,crypto.randomUUID()), /saldo Ledger/);
  await assert.rejects(recordDispose(2,null,1,undefined,crypto.randomUUID()), /Pilih batch/);
  assert.deepEqual(state(), before);
  sql('UPDATE warehouse_batches SET is_active = false WHERE id = 1');
  assert.deepEqual(await getDisposeBatchOptions(1), { requiresBatch:true, options:[] });
  await assert.rejects(recordDispose(1,null,1,undefined,crypto.randomUUID()), /Pilih batch/);
  await assert.rejects(recordDispose(1,1,1,undefined,crypto.randomUUID()), /Batch tidak/);
  sql('UPDATE warehouse_batches SET is_active = true, current_qty = 1 WHERE id = 1');
  await assert.rejects(recordDispose(1,1,2,undefined,crypto.randomUUID()), /melebihi stok batch/);
  assert.deepEqual(state().ledger, []);
});

test('Dispose returns the posted Ledger row and rolls back the batch on insert failure', async () => {
  const { recordDispose } = movements();
  const before = state();
  const restore = failWrite('warehouse_stock_ledger');
  try { await assert.rejects(recordDispose(1,1,3,undefined,crypto.randomUUID()), /injected write failure/); }
  finally { restore(); }
  assert.deepEqual(state(), before);
  const row = await recordDispose(1,1,2.5,'Damaged',crypto.randomUUID());
  assert.deepEqual([row.batch_id,row.movement_type,row.quantity,row.running_balance,row.notes,row.created_by],
    [1,'DISPOSE',-2.5,7.5,'Damaged',WEB]);
  assert.deepEqual(state().batches, [7.5,0,40]);
});

test('Dispose permits no batch only for products without batch history and rechecks at submit', async () => {
  const { recordDispose, getDisposeBatchOptions } = movements();
  sql(`INSERT INTO warehouse_products(id,owner_workspace_id,name) VALUES (4,:'a','Ledger');
    INSERT INTO warehouse_stock_ledger(workspace_id,warehouse_product_id,quantity,reference_type)
      VALUES (:'a',4,10,'manual');`);
  assert.deepEqual(await getDisposeBatchOptions(4), {requiresBatch:false, options:[]});
  const result = await recordDispose(4,null,7,undefined,crypto.randomUUID());
  assert.deepEqual([result.batch_id,result.quantity,result.running_balance], [null,-7,3]);
  await assert.rejects(recordDispose(4,null,4,undefined,crypto.randomUUID()), /saldo Ledger/);
  sql(`INSERT INTO warehouse_batches(workspace_id,warehouse_product_id,batch_code,current_qty) VALUES (:'a',4,'New',3)`);
  await assert.rejects(recordDispose(4,null,1,undefined,crypto.randomUUID()), /Pilih batch/);
  assert.deepEqual(state().ledger, [[4,-7,WEB]]);
});

test('Concurrent disposals cannot spend the same stock twice', async () => {
  const { recordDispose } = movements();
  const results = await overlap('warehouse_products', () => recordDispose(1,1,7,undefined,crypto.randomUUID()), () => recordDispose(1,1,7,undefined,crypto.randomUUID()));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const failure = results.find(r => r.status === 'rejected');
  assert.match(failure?.reason.message, /saldo Ledger/);
  assert.deepEqual(state().ledger, [[1,-7,WEB]]);
  assert.deepEqual(state().batches, [3,0,40]);
});

test('Duplicate Dispose with sufficient balance posts once, distinct operations both post', async () => {
  const { recordDispose } = movements();
  const key = crypto.randomUUID();
  const submit = () => recordDispose(1,1,2,'damaged',key);
  const responses = await overlap('warehouse_products', submit, submit);
  assert.ok(responses.every(r => r.status === 'fulfilled'));
  assert.deepEqual(responses[0], responses[1]);
  assert.deepEqual(state().batches, [8,0,40]);
  assert.deepEqual(state().ledger, [[1,-2,WEB]]);
  await assert.rejects(recordDispose(1,1,3,'damaged',key), /berbeda/);
  await assert.rejects(recordDispose(1,null,2,'damaged',key), /berbeda/);
  await assert.rejects(recordDispose(1,1,2,'changed',key), /berbeda/);
  await recordDispose(1,1,2,'damaged',crypto.randomUUID());
  assert.deepEqual(state().batches, [6,0,40]);
  assert.equal(state().ledger.length, 2);
});

test('Lost response can be retried after the batch is exhausted', async () => {
  const { recordDispose } = movements();
  const key = crypto.randomUUID();
  const row = await recordDispose(1,1,10,undefined,key);
  assert.deepEqual(await recordDispose(1,1,10,undefined,key), row);
  assert.deepEqual(state().batches, [0,0,40]);
  assert.deepEqual(state().ledger, [[1,-10,WEB]]);
});
