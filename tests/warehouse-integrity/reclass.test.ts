import assert from 'node:assert/strict';
import test from 'node:test';
import { OTHER_WORKSPACE, WORKSPACE } from '../helpers/warehouse-actions-harness';
import { WEB, TELEGRAM, installMigration, startDatabase, failWrite, fixture, duringBatchReceipt, overlap, sql, state } from './database';

startDatabase(() => {
  const signature = 'warehouse_apply_reclassification(uuid,bigint,uuid)';
  installMigration('20261215002501_warehouse_apply_reclassification.sql', signature);
  installMigration('20261215122404_warehouse_reclass_batch_guards.sql', signature);
});

function setup() {
  const h = fixture();
  const telegram = h.load('warehouse-reclass-internal') as typeof import('../../lib/warehouse-reclass-internal');
  return { ...h, actions: { ...h.actions, ...telegram } };
}

const table = 'warehouse_stock_reclass_requests';
const expected = (actor: string) => ({
  batches: [8, 2, 40], ledger: [[1, -2, actor], [2, 2, actor]],
  request: ['applied', actor, actor], return: ['pending', null], received: null,
});

test('web permission, Telegram membership and role, and foreign workspace reject without writes', async () => {
  const { actions, control, permissions } = setup();
  const before = state();
  control.denyPermission = true;
  await assert.rejects(actions.approveStockReclassRequest(7), /Forbidden/);
  assert.deepEqual(permissions, ['warehouse', 'wh:reclass_approve']);
  control.denyPermission = false;
  control.workspaceId = OTHER_WORKSPACE;
  await assert.rejects(actions.approveStockReclassRequest(7), /tidak ditemukan/);
  await assert.rejects(actions.approveStockReclassRequestViaTelegram(OTHER_WORKSPACE, 7, 'chat'), /bukan anggota/);
  sql('DELETE FROM workspace_role_permissions');
  await assert.rejects(actions.approveStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat'), /tidak memiliki izin/);
  assert.deepEqual(state(), before);
});

for (const actor of [WEB, TELEGRAM]) {
  test('completed reclassification blocks repeat approval via ' + (actor === WEB ? 'web' : 'Telegram'), async () => {
    const { actions } = setup();
    const approve = () => actor === TELEGRAM ? actions.approveStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat')
      : actions.approveStockReclassRequest(7);
    await approve();
    await assert.rejects(approve(), /tidak siap/);
    assert.deepEqual(state(), expected(actor));
  });
}

test('simultaneous web and Telegram approvals post exactly one pair for the recorded actor', async t => {
  const { actions } = setup();
  const results = await overlap(table, () => actions.approveStockReclassRequest(7),
    () => actions.approveStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat'));
  const after = state();
  t.diagnostic(JSON.stringify({ results, after }));
  assert.deepEqual(after, expected(after.request[1]));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
});

for (const [target, condition] of [[table, 'true'], ['warehouse_stock_ledger', "NEW.movement_type = 'IN'"]]) {
  test('reclassification rolls back and retries exactly once after failure at ' + target, async t => {
    const { actions } = setup();
    const before = state();
    const restore = failWrite(target, condition);
    try {
      await assert.rejects(actions.approveStockReclassRequest(7), {message: 'injected write failure'});
    } finally { restore(); }
    const partial = state();
    await actions.approveStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat');
    t.diagnostic(JSON.stringify({ partial, retry: state() }));
    assert.deepEqual({ partial, retry: state() }, { partial: before, retry: expected(TELEGRAM) });
  });
}

test('only one simultaneous approve or reject succeeds', async () => {
  const { actions } = setup();
  const results = await overlap(table, () => actions.approveStockReclassRequest(7),
    () => actions.rejectStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat'));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  if (results[0].status === 'fulfilled') {
    assert.deepEqual(state(), expected(WEB));
  } else {
    assert.equal(sql('SELECT rejected_by FROM warehouse_stock_reclass_requests'), TELEGRAM);
    assert.deepEqual(state().request, ['rejected', null, null]);
    assert.deepEqual(state().batches, [10, 0, 40]);
    assert.deepEqual(state().ledger, []);
  }
});

test('FIFO creates a matching lot, preserves cost and posts paired fractional movements by expiry', async () => {
  const { actions } = setup();
  sql(`UPDATE warehouse_stock_reclass_requests SET source_batch_id=NULL;
    UPDATE warehouse_batches SET current_qty=8.5 WHERE id=1;
    INSERT INTO warehouse_batches(id,warehouse_product_id,workspace_id,current_qty,batch_code,expired_date,cost_per_unit)
      VALUES (4,1,:'a',1.5,'EARLY','2027-01-01',25);
    SELECT setval('warehouse_batches_id_seq',4);`);
  await actions.approveStockReclassRequest(7);
  assert.deepEqual(state().batches, [8,0.5,40,0,1.5]);
  assert.deepEqual(state().ledger, [[1,-1.5,WEB],[2,1.5,WEB],[1,-0.5,WEB],[2,0.5,WEB]]);
  assert.equal(sql('SELECT batch_code,expired_date,cost_per_unit,initial_qty FROM warehouse_batches WHERE id=5'), 'EARLY|2027-01-01|25|0');
  assert.equal(sql("SELECT string_agg(running_balance::text,',' ORDER BY id) FROM warehouse_stock_ledger WHERE reference_type='reclass'"), '8.5,1.5,8.0,2.0');
});

test('insufficient active lots cannot fall back to a larger ledger balance', async () => {
  const { actions } = setup();
  sql('UPDATE warehouse_stock_reclass_requests SET source_batch_id=NULL; UPDATE warehouse_batches SET current_qty=1 WHERE id=1');
  const before = state();
  await assert.rejects(actions.approveStockReclassRequest(7), /melebihi total stok batch/);
  assert.deepEqual(state(), before);
});

test('ledger-only source checks workspace balance and never creates a batch', async () => {
  const { actions } = setup();
  sql('UPDATE warehouse_stock_reclass_requests SET source_batch_id=NULL,quantity=11; UPDATE warehouse_batches SET current_qty=0 WHERE id=1');
  await assert.rejects(actions.approveStockReclassRequest(7), /melebihi saldo/);
  sql('UPDATE warehouse_stock_reclass_requests SET quantity=2');
  await actions.approveStockReclassRequest(7);
  assert.deepEqual(state(), { ...expected(WEB), batches: [0,0,40] });
  assert.equal(sql("SELECT count(batch_id) FROM warehouse_stock_ledger WHERE reference_type='reclass'"), '0');
});

test('a stale foreign target or existing legacy posting cannot move stock', async () => {
  const { actions } = setup();
  sql('UPDATE warehouse_stock_reclass_requests SET target_warehouse_product_id=3');
  const before = state();
  await assert.rejects(actions.approveStockReclassRequest(7), /target tidak ditemukan/);
  assert.deepEqual(state(), before);
  sql(`UPDATE warehouse_stock_reclass_requests SET target_warehouse_product_id=2;
    INSERT INTO warehouse_stock_ledger(workspace_id,warehouse_product_id,quantity,reference_type,reference_id)
      VALUES (:'a',1,-2,'reclass','reclass-7')`);
  const legacy = state();
  await assert.rejects(actions.approveStockReclassRequest(7), /Mutasi reklasifikasi sudah ada/);
  assert.deepEqual(state(), legacy);
});

test('new target lot defaults missing cost to zero and preserves an existing positive cost', async () => {
  const { actions } = setup();
  sql("UPDATE warehouse_batches SET batch_code='NEW' WHERE id=1");
  await actions.approveStockReclassRequest(7);
  assert.equal(sql("SELECT cost_per_unit FROM warehouse_batches WHERE warehouse_product_id=2 AND batch_code='NEW'"), '0');
  sql(`UPDATE warehouse_batches SET cost_per_unit=25 WHERE id=2;
    UPDATE warehouse_batches SET batch_code='LOT',cost_per_unit=30 WHERE id=1;
    INSERT INTO warehouse_stock_reclass_requests(id,workspace_id,source_warehouse_product_id,source_batch_id,
      target_warehouse_product_id,quantity,reason) VALUES (8,:'a',1,1,2,1,'next');`);
  await actions.approveStockReclassRequest(8);
  assert.equal(sql('SELECT cost_per_unit FROM warehouse_batches WHERE id=2'), '25');
});

function approvalSnapshot() {
  return sql(`SELECT json_build_array(
    (SELECT json_agg(b ORDER BY id) FROM warehouse_batches b),
    (SELECT json_agg(l ORDER BY id) FROM warehouse_stock_ledger l),
    (SELECT json_agg(r ORDER BY id) FROM warehouse_stock_reclass_requests r))`);
}

for (const actor of [WEB, TELEGRAM]) {
  const channel = actor === WEB ? 'web' : 'Telegram';
  for (const [label, arrange, error] of [
    ['inactive selected source', 'UPDATE warehouse_batches SET is_active=false WHERE id=1', /batch sumber.*nonaktif/i],
    ['inactive destination', 'UPDATE warehouse_batches SET is_active=false WHERE id=2', /batch tujuan.*nonaktif/i],
    ['different expiry dates', `UPDATE warehouse_batches SET expired_date='2028-02-01' WHERE id=1;
      UPDATE warehouse_batches SET current_qty=6, expired_date='2027-01-01' WHERE id=2`, /kedaluwarsa/i],
  ] as const) {
    test(channel + ' rejects ' + label + ' without changing stock or request', async () => {
      const { actions } = setup();
      sql(arrange);
      const before = approvalSnapshot();
      await assert.rejects(actor === WEB ? actions.approveStockReclassRequest(7)
        : actions.approveStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat'), error);
      assert.equal(approvalSnapshot(), before);
    });
  }
}

test('FIFO rolls back the earlier pair if a later target conflicts', async () => {
  const { actions } = setup();
  sql(`UPDATE warehouse_stock_reclass_requests SET source_batch_id=NULL;
    UPDATE warehouse_batches SET current_qty=9, expired_date='2028-02-01' WHERE id=1;
    UPDATE warehouse_batches SET expired_date='2027-01-01' WHERE id=2;
    INSERT INTO warehouse_batches(id,warehouse_product_id,workspace_id,current_qty,batch_code,expired_date)
      VALUES (4,1,:'a',1,'EARLY','2026-12-31');
    SELECT setval('warehouse_batches_id_seq',4);`);
  const before = approvalSnapshot();
  await assert.rejects(actions.approveStockReclassRequest(7), /kedaluwarsa/i);
  assert.equal(approvalSnapshot(), before);
});

test('FIFO cannot use ledger-only fallback to bypass inactive positive stock', async () => {
  const { actions } = setup();
  sql(`UPDATE warehouse_stock_reclass_requests SET source_batch_id=NULL;
    UPDATE warehouse_batches SET is_active=false WHERE id=1`);
  const before = approvalSnapshot();
  await assert.rejects(actions.approveStockReclassRequest(7), /nonaktif/i);
  assert.equal(approvalSnapshot(), before);
});

for (const [source, target] of [['NULL', "'2027-02-01'"], ["'2027-02-01'", 'NULL'], ["'2027-02-01'", "'2027-02-01'"]]) {
  test('compatible expiry dates preserve known date ' + source + ' to ' + target, async () => {
    const { actions } = setup();
    sql(`UPDATE warehouse_batches SET expired_date=${source} WHERE id=1;
      UPDATE warehouse_batches SET expired_date=${target} WHERE id=2`);
    await actions.approveStockReclassRequest(7);
    assert.deepEqual(state(), expected(WEB));
    assert.equal(sql('SELECT expired_date FROM warehouse_batches WHERE id=2'), '2027-02-01');
  });
}

test('FIFO skips inactive lots when active stock covers the request', async () => {
  const { actions } = setup();
  sql(`UPDATE warehouse_stock_reclass_requests SET source_batch_id=NULL;
    UPDATE warehouse_batches SET current_qty=7, is_active=false, expired_date='2027-01-01' WHERE id=1;
    INSERT INTO warehouse_batches(id,warehouse_product_id,workspace_id,current_qty,batch_code,expired_date)
      VALUES (4,1,:'a',3,'ACTIVE','2027-02-01');
    SELECT setval('warehouse_batches_id_seq',4);`);
  await actions.approveStockReclassRequest(7);
  assert.deepEqual(state().batches, [7,0,40,1,2]);
  assert.equal(sql("SELECT batch_code FROM warehouse_batches WHERE id=5"), 'ACTIVE');
});

test('after a blocked approval, a compatible retry posts exactly once across channels', async () => {
  const { actions } = setup();
  sql('UPDATE warehouse_batches SET is_active=false WHERE id=2');
  await assert.rejects(actions.approveStockReclassRequest(7), /nonaktif/i);
  sql('UPDATE warehouse_batches SET is_active=true WHERE id=2');
  await actions.approveStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat');
  await assert.rejects(actions.approveStockReclassRequest(7), /tidak siap/i);
  assert.deepEqual(state(), expected(TELEGRAM));
});

test('concurrent web and Telegram attempts both reject a conflicting destination', async () => {
  const { actions } = setup();
  sql(`UPDATE warehouse_batches SET expired_date='2027-01-01' WHERE id=1;
    UPDATE warehouse_batches SET expired_date='2028-02-01' WHERE id=2`);
  const before = approvalSnapshot();
  const results = await overlap(table, () => actions.approveStockReclassRequest(7),
    () => actions.approveStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat'));
  for (const result of results) {
    assert.equal(result.status, 'rejected');
    assert.match(String(result.reason), /kedaluwarsa/i);
  }
  assert.equal(approvalSnapshot(), before);
});

for (const [label, change, message] of [
  ['blank source code', "UPDATE warehouse_batches SET batch_code='  ' WHERE id=1", /kode batch/i],
  ['empty source code', "UPDATE warehouse_batches SET batch_code='' WHERE id=1", /kode batch/i],
  ['negative target', 'UPDATE warehouse_batches SET current_qty=-2 WHERE id=2', /negatif/i],
  ['missing destination quantity', 'UPDATE warehouse_batches SET current_qty=NULL WHERE id=2', /saldo/i],
  ['missing selected quantity', 'UPDATE warehouse_batches SET current_qty=NULL WHERE id=1', /saldo/i],
] as const) {
  test('approval rejects ' + label + ' without a partial posting', async () => {
    const { actions } = setup();
    sql(change);
    const before = approvalSnapshot();
    await assert.rejects(actions.approveStockReclassRequest(7), message);
    assert.equal(approvalSnapshot(), before);
  });
}

for (const initial of [10, 0]) {
  test('FIFO rechecks a reactivated batch after waiting for a concurrent receipt from ' + initial, async () => {
    const { actions } = setup();
    sql(`UPDATE warehouse_stock_reclass_requests SET source_batch_id=NULL;
      UPDATE warehouse_batches SET is_active=false, current_qty=${initial} WHERE id=1`);
    const before = state();
    const [result] = await duringBatchReceipt(() => actions.approveStockReclassRequest(7));
    assert.equal(result.status, 'rejected');
    assert.match(String(result.reason), /berubah/i);
    assert.deepEqual(state(), { ...before, batches: [initial + 1, 0, 40] });
  });
}
