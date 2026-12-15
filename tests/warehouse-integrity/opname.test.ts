import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { fixture, sql, startDatabase, failWrite, overlap, state, WEB, installMigration } from './database';

startDatabase(() => {
  sql(`
    ALTER TABLE warehouse_batches ADD COLUMN created_at timestamptz DEFAULT now();
    ALTER TABLE warehouse_stock_opname_sessions ADD COLUMN created_by uuid REFERENCES profiles(id);
    ALTER TABLE warehouse_stock_opname_sessions ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN opname_date date;
    ALTER TABLE warehouse_stock_opname ADD COLUMN warehouse text, ADD COLUMN opname_date date, ADD COLUMN category text;
    CREATE UNIQUE INDEX session_identity ON warehouse_stock_opname_sessions(workspace_id,entity,warehouse,opname_date,opname_label);
    ALTER SEQUENCE warehouse_stock_opname_sessions_id_seq RESTART WITH 100;
    ALTER SEQUENCE warehouse_stock_opname_id_seq RESTART WITH 100;
    CREATE TABLE workspaces(id uuid PRIMARY KEY);
    INSERT INTO workspaces VALUES (:'a'), (:'b');
    GRANT SELECT, UPDATE ON workspaces TO warehouse_test;
    CREATE VIEW v_warehouse_stock_balance AS
      SELECT p.owner_workspace_id AS workspace_id, p.id AS product_id, p.entity, p.warehouse,
             coalesce(sum(l.quantity),0) AS current_stock
        FROM warehouse_products p LEFT JOIN warehouse_stock_ledger l
          ON l.warehouse_product_id=p.id AND l.workspace_id=p.owner_workspace_id
        WHERE p.is_active GROUP BY p.id;
    GRANT SELECT ON v_warehouse_stock_balance TO warehouse_test;
  `);
  installMigration('20261215043000_warehouse_opname_transactions.sql', 'warehouse_approve_opname(uuid,integer,uuid,jsonb)');
  installMigration('20261215052615_warehouse_opname_session_transitions.sql', 'warehouse_submit_opname(uuid,integer)');
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(sql(`SELECT has_function_privilege('${role}', 'warehouse_create_opname(uuid,uuid,text,text,text,date)', 'EXECUTE')`),
      role === 'service_role' ? 't' : 'f');
    assert.equal(sql(`SELECT has_function_privilege('${role}', 'warehouse_save_opname_counts(uuid,integer,jsonb)', 'EXECUTE')`),
      role === 'service_role' ? 't' : 'f');
  }
});

beforeEach(() => {
  sql(`
    INSERT INTO warehouse_stock_opname_sessions(id,workspace_id,status) VALUES (10,:'a','reviewing'),(11,:'b','reviewing');
    INSERT INTO warehouse_stock_opname(id,workspace_id,session_id,warehouse_product_id,product_name,sebelum_so,sesudah_so,selisih)
    VALUES (1,:'a',10,1,'Alpha',10,7,-3),(2,:'a',10,2,'Second',0,0,0),(3,:'b',11,3,'Foreign',40,39,-1);
  `);
});

function actions() {
  return fixture().load('warehouse-stock-opname-actions') as typeof import('../../lib/warehouse-stock-opname-actions');
}

function snapshot() {
  return { ...state(), session: sql("SELECT status,completed_at FROM warehouse_stock_opname_sessions WHERE id=10"),
    items: sql('SELECT id,sesudah_so,selisih,is_skipped FROM warehouse_stock_opname ORDER BY id') };
}

for (const table of ['warehouse_stock_ledger', 'warehouse_stock_opname_sessions']) {
  test('approval rolls back every write on failure in ' + table, async () => {
    const before = snapshot();
    const restore = failWrite(table);
    try {
      const result = await actions().approveStockOpname(10, currentReview());
      assert.deepEqual(result, { success: false, error: 'injected write failure' });
      assert.deepEqual(snapshot(), before);
    } finally { restore(); }
  });
}

const reviewed: import('../../lib/warehouse-stock-opname-actions').OpnameReview = {
  1: [1, 10, 7, false], 2: [2, 0, 0, false],
};

function currentReview(): typeof reviewed {
  return JSON.parse(sql(`SELECT coalesce(jsonb_object_agg(id,
    jsonb_build_array(warehouse_product_id, sebelum_so, sesudah_so, is_skipped)), '{}'::jsonb)
    FROM warehouse_stock_opname WHERE session_id=10 AND workspace_id=:'a'`));
}

test('an older tab submitting only the session ID must reload before approval', async () => {
  const before = snapshot();
  // @ts-expect-error Simulate a request created by an older client.
  const result = await actions().approveStockOpname(10);
  assert.equal(result.success, false);
  if (!result.success) assert.match(result.error, /Muat ulang/);
  assert.deepEqual(snapshot(), before);
});

test('parallel approval and replay after a lost response produce exactly one adjustment', async () => {
  const a = actions(), b = actions();
  const results = await overlap('warehouse_stock_opname_sessions',
    () => a.approveStockOpname(10, reviewed), () => b.approveStockOpname(10, reviewed));
  const responses = results.map(r => { assert.equal(r.status, 'fulfilled'); return r.value; });
  assert.equal(responses.filter(r => r.success).length, 1);
  assert.deepEqual(responses.find(r => r.success), { success: true, data: { adjustedCount: 1 } });
  assert.deepEqual(state().ledger, [[1, -3, WEB]]);
  assert.deepEqual(state().batches, [7, 0, 40]);
  assert.match(snapshot().session, /^completed\|\d/);
  const after = snapshot();
  assert.equal((await b.approveStockOpname(10, reviewed)).success, false);
  assert.deepEqual(snapshot(), after);
});

test('approval rolls back a surplus and all earlier batches if the last item fails', async () => {
  sql(`UPDATE warehouse_stock_opname SET sesudah_so=13,selisih=3 WHERE id=1;
       UPDATE warehouse_stock_opname SET sesudah_so=5,selisih=5 WHERE id=2;`);
  const before = snapshot();
  const restore = failWrite('warehouse_stock_ledger','NEW.warehouse_product_id=2');
  try {
    assert.deepEqual(await actions().approveStockOpname(10, currentReview()), {success:false,error:'injected write failure'});
    assert.deepEqual(snapshot(), before);
  } finally { restore(); }
  assert.deepEqual(await actions().approveStockOpname(10, currentReview()), {success:true,data:{adjustedCount:2}});
  assert.deepEqual(state().ledger, [[1,3,WEB],[2,5,WEB]]);
  assert.deepEqual(state().batches,[10,0,40,3,5]);
});

test('deductions use expiry, creation and ID order, retain the actor, and post running balances', async () => {
  sql(`UPDATE warehouse_batches SET current_qty=5 WHERE id=1;
    INSERT INTO warehouse_batches(warehouse_product_id,workspace_id,current_qty,batch_code,expired_date,created_at,is_active)
      VALUES (1,:'a',2,'Later','2026-12-20','2026-02-01',true),
             (1,:'a',3,'Earlier','2026-12-20','2026-01-01',true),
             (1,:'a',100,'Inactive','2026-11-01','2026-01-01',false);
    UPDATE warehouse_stock_opname SET sesudah_so=4,selisih=-6 WHERE id=1;`);
  assert.deepEqual(await actions().approveStockOpname(10, currentReview()), {success:true,data:{adjustedCount:1}});
  assert.deepEqual(state().batches,[4,0,40,0,0,100]);
  assert.equal(sql(`SELECT batch_id,quantity,running_balance FROM warehouse_stock_ledger
    WHERE created_by='${WEB}' AND workspace_id=:'a' AND movement_type='ADJUST'
      AND reference_type='opname' AND notes LIKE '[SO#10]%Batch %' ORDER BY id`), '5|-3|7\n4|-2|5\n1|-1|4');
});

test('insufficient positive batches roll back deductions rather than falling back to the ledger', async () => {
  sql('UPDATE warehouse_batches SET current_qty=2 WHERE id=1');
  const before = snapshot();
  const result = await actions().approveStockOpname(10, currentReview());
  assert.equal(result.success,false);
  if (!result.success) assert.match(result.error, /Batch tersedia 2/);
  assert.deepEqual(snapshot(),before);
});

for (const reuse of [true,false]) {
  test('surplus ' + (reuse ? 'reuses' : 'creates') + ' a scoped adjustment batch', async () => {
    sql('UPDATE warehouse_stock_opname SET sesudah_so=14,selisih=4 WHERE id=1');
    if (reuse) sql(`INSERT INTO warehouse_batches(warehouse_product_id,workspace_id,current_qty,batch_code,expired_date)
      VALUES (1,:'a',2,'SO-ADJ-10','2027-06-01')`);
    assert.deepEqual(await actions().approveStockOpname(10, currentReview()),{success:true,data:{adjustedCount:1}});
    assert.equal(sql(`SELECT b.current_qty,b.expired_date,l.running_balance FROM warehouse_batches b
      JOIN warehouse_stock_ledger l ON l.batch_id=b.id AND l.workspace_id=b.workspace_id
      WHERE b.workspace_id=:'a' AND b.batch_code='SO-ADJ-10'`), (reuse ? '6' : '4') + '||14');
  });
}

test('products without active batches keep ledger-only adjustments in both directions', async () => {
  sql(`UPDATE warehouse_batches SET is_active=false WHERE workspace_id=:'a';
    UPDATE warehouse_stock_opname SET sesudah_so=4,selisih=4 WHERE id=2`);
  assert.deepEqual(await actions().approveStockOpname(10, currentReview()),{success:true,data:{adjustedCount:2}});
  assert.deepEqual(state().ledger,[[1,-3,WEB],[2,4,WEB]]);
  assert.deepEqual(state().batches,[10,0,40]);
  assert.equal(sql("SELECT count(*) FROM warehouse_stock_ledger WHERE reference_type='opname' AND batch_id IS NULL"),'2');
});

test('skipped and zero rows complete without adjustments', async () => {
  sql('UPDATE warehouse_stock_opname SET is_skipped=true,sesudah_so=null WHERE id=1');
  assert.deepEqual(await actions().approveStockOpname(10, currentReview()), {success:true,data:{adjustedCount:0}});
  assert.deepEqual(state().ledger,[]);
  assert.match(snapshot().session,/^completed/);
});

for (const [label, setup] of [
  ['inactive adjustment batch', `UPDATE warehouse_stock_opname SET sesudah_so=2,selisih=2 WHERE id=2;
    INSERT INTO warehouse_batches(warehouse_product_id,workspace_id,current_qty,batch_code,is_active)
    VALUES (2,:'a',0,'SO-ADJ-10',false)`],
  ['previous partial adjustment', "INSERT INTO warehouse_stock_ledger(workspace_id,warehouse_product_id,quantity,reference_type,notes) VALUES (:'a',1,-1,'opname','[SO#10] legacy')"],
  ['foreign product', 'UPDATE warehouse_stock_opname SET warehouse_product_id=3 WHERE id=1'],
  ['missing product', 'UPDATE warehouse_stock_opname SET warehouse_product_id=null WHERE id=1'],
  ['negative count', 'UPDATE warehouse_stock_opname SET sesudah_so=-1,selisih=-11 WHERE id=1'],
  ['missing count', 'UPDATE warehouse_stock_opname SET sesudah_so=null WHERE id=2'],
  ['corrupt variance', 'UPDATE warehouse_stock_opname SET selisih=100 WHERE id=1'],
  ['empty session', 'DELETE FROM warehouse_stock_opname WHERE session_id=10'],
  ['wrong state', "UPDATE warehouse_stock_opname_sessions SET status='counting' WHERE id=10"],
] as const) {
  test('approval rejects ' + label + ' without writes', async () => {
    sql(setup);
    const before = snapshot();
    assert.equal((await actions().approveStockOpname(10, currentReview())).success,false);
    assert.deepEqual(snapshot(), before);
  });
}

test('approval rejects foreign sessions, stale review values and missing or removed review rows', async () => {
  const before = snapshot();
  const api = actions();
  assert.equal((await api.approveStockOpname(11, { 3: [3, 40, 39, false] })).success,false);
  for (const stale of [{...reviewed, 1:[1,10,9,false]}, {1: reviewed[1]}, {...reviewed, 4:reviewed[1]}] as (typeof reviewed)[]) {
    const result = await api.approveStockOpname(10, stale);
    assert.equal(result.success,false);
    if (!result.success) assert.match(result.error,/sudah berubah/);
  }
  assert.deepEqual(snapshot(),before);
});

test('a draft is scoped to counting and rolls back on foreign, duplicate or stale inputs', async () => {
  const api = actions();
  const first = {id:1,sebelum_so:10,sesudah_so:0};
  const second = {id:2,sebelum_so:0,sesudah_so:2.5};
  assert.equal((await api.saveStockOpnameCounts(10,[first])).success,false);
  assert.equal((await api.saveStockOpnameCounts(11,[first])).success,false);
  sql("UPDATE warehouse_stock_opname_sessions SET status='counting'");
  const before = snapshot();
  for (const invalid of [{...second,id:3},{...second,sebelum_so:1},first]) {
    assert.equal((await api.saveStockOpnameCounts(10,[first,invalid])).success,false);
    assert.deepEqual(snapshot(),before);
  }
  assert.deepEqual(await api.saveStockOpnameCounts(10,[first,second]),{success:true});
  assert.equal(snapshot().items,'1|0|-10|f\n2|2.5|2.5|f\n3|39|-1|f');
  assert.deepEqual(await api.saveStockOpnameCounts(10,[{...first,sesudah_so:null},{...second,is_skipped:true}]),{success:true});
  assert.equal(snapshot().items,'1||0|f\n2||0|t\n3|39|-1|f');
});

test('an overlapping draft cannot rewrite counts during approval', async () => {
  const api = actions();
  const [approval, save] = await overlap('warehouse_stock_opname_sessions',
    () => api.approveStockOpname(10, reviewed),
    () => api.saveStockOpnameCounts(10,[{id:1,sebelum_so:10,sesudah_so:1}]));
  assert.equal(approval.status,'fulfilled');
  assert.equal(save.status,'fulfilled');
  assert.equal(approval.value.success,true);
  assert.equal(save.value.success,false);
  assert.equal(sql('SELECT sesudah_so FROM warehouse_stock_opname WHERE id=1'),'7');
  assert.deepEqual(state().ledger,[[1,-3,WEB]]);
});

test('two openers with different labels in one workspace create only one complete session', async () => {
  sql("UPDATE warehouse_stock_opname_sessions SET status='completed' WHERE id=10");
  const a = actions(), b = actions();
  const results = await overlap('workspaces',
    () => a.createStockOpnameSession('RLB', 'BTN', 'First', '2026-12-15'),
    () => b.createStockOpnameSession('RLB', 'BTN', 'Second', '2026-12-15'));
  const responses = results.map(r => { assert.equal(r.status, 'fulfilled'); return r.value; });
  assert.equal(responses.filter(r => r.success).length, 1);
  const rejected = responses.find(r => !r.success);
  assert.ok(rejected && !rejected.success);
  assert.match(rejected.error, /Masih ada stock opname aktif/);
  assert.equal(sql("SELECT count(*) FROM warehouse_stock_opname_sessions WHERE workspace_id=:'a' AND status='counting'"), '1');
  assert.equal(sql('SELECT count(*) FROM warehouse_stock_opname WHERE session_id>=100'), '2');
  assert.deepEqual(state().ledger, []);
});

test('blind counts match the location and ledger in each workspace, including zeros and decimals', async () => {
  sql(`UPDATE warehouse_stock_opname_sessions SET status='completed';
    UPDATE warehouse_stock_ledger SET quantity=12.5 WHERE warehouse_product_id=1;
    INSERT INTO warehouse_products(id,owner_workspace_id,name,category,is_active,warehouse,entity)
      VALUES (4,:'a','Other site','fg',true,'OTHER','RLB'),(5,:'a','Inactive','fg',false,'BTN','RLB'),
             (6,:'a','Another entity','fg',true,'BTN','RTI')`);
  const other = fixture();
  other.control.workspaceId = sql("SELECT :'b'");
  const [x, y] = await Promise.all([
    actions().createStockOpnameSession('RLB', 'BTN', 'Count', '2026-12-15'),
    other.load('warehouse-stock-opname-actions').createStockOpnameSession('RLB', 'BTN', 'Count', '2026-12-15'),
  ]);
  assert.ok(x.success && x.data && y.success && y.data);
  assert.notEqual(x.data.id, y.data.id);
  assert.equal(sql(`SELECT o.warehouse_product_id,o.product_name,o.category,o.sebelum_so,o.sesudah_so,o.selisih,o.is_skipped
    FROM warehouse_stock_opname o JOIN warehouse_stock_opname_sessions s ON s.id=o.session_id AND s.workspace_id=o.workspace_id
    WHERE s.created_by='${WEB}' AND s.opname_label=o.opname_label AND o.opname_label='Count'
      AND s.opname_date=o.opname_date AND o.opname_date='2026-12-15' AND o.warehouse='BTN' AND s.status='counting'
    ORDER BY o.warehouse_product_id`), '1|Alpha|fg|12.5||0|f\n2|Alpha|bonus|0||0|f\n3|Beta|bonus|40||0|f');
  assert.equal((await actions().getActiveSOSession())?.id, x.data.id);
  assert.deepEqual(state().ledger, []);
});

test('failed creation rolls back the session without cleanup or inventory changes', async () => {
  const api = actions();
  assert.equal((await api.createStockOpnameSession('RLB', 'BTN', 'Review active', '2026-12-15')).success, false);
  sql("UPDATE warehouse_stock_opname_sessions SET status='canceled' WHERE id=10");
  const before = snapshot();
  const empty = await api.createStockOpnameSession('RLB', 'OTHER', 'Empty', '2026-12-15');
  assert.equal(empty.success, false);
  if (!empty.success) assert.match(empty.error, /Belum ada produk aktif/);
  for (const table of ['warehouse_stock_opname_sessions', 'warehouse_stock_opname']) {
    const restore = failWrite(table);
    try {
      assert.deepEqual(await api.createStockOpnameSession('RLB', 'BTN', 'Failure', '2026-12-15'),
        { success: false, error: 'injected write failure' });
    } finally { restore(); }
  }
  assert.equal(sql('SELECT count(*) FROM warehouse_stock_opname_sessions'), '2');
  assert.deepEqual(snapshot(), before);
});

test('submit rejects empty, incomplete, foreign or wrong-phase sessions and accepts skipped and zero counts', async () => {
  const api = actions();
  sql("UPDATE warehouse_stock_opname_sessions SET status='counting' WHERE id=11");
  for (const id of [10, 11, 999]) assert.equal((await api.submitSOForReview(id)).success, false);
  sql(`UPDATE warehouse_stock_opname_sessions SET status='counting' WHERE id=10;
       INSERT INTO warehouse_stock_opname_sessions(id,workspace_id,status) VALUES (12,:'a','counting');
       UPDATE warehouse_stock_opname SET sesudah_so=NULL WHERE id IN (1,3)`);
  const before = snapshot();
  for (const id of [10, 12]) assert.equal((await api.submitSOForReview(id)).success, false);
  assert.deepEqual(snapshot(), before);
  sql('UPDATE warehouse_stock_opname SET is_skipped=true WHERE id=1');
  assert.deepEqual(await api.submitSOForReview(10), { success: true });
  assert.equal(sql('SELECT status FROM warehouse_stock_opname_sessions ORDER BY id'), 'reviewing\ncounting\ncounting');
  assert.equal((await api.submitSOForReview(10)).success, false);
});

test('a draft clearing a quantity and submit cannot both succeed', async () => {
  sql("UPDATE warehouse_stock_opname_sessions SET status='counting' WHERE id=10");
  const api = actions();
  const [save, submit] = await overlap('warehouse_stock_opname_sessions',
    () => api.saveStockOpnameCounts(10, [{ id: 1, sebelum_so: 10, sesudah_so: null }]),
    () => api.submitSOForReview(10));
  assert.equal(save.status, 'fulfilled');
  assert.equal(submit.status, 'fulfilled');
  assert.notEqual(save.value.success, submit.value.success);
  assert.equal(sql(`SELECT s.status,o.sesudah_so FROM warehouse_stock_opname_sessions s
    JOIN warehouse_stock_opname o ON o.session_id=s.id WHERE o.id=1`),
    save.value.success ? 'counting|' : 'reviewing|7');
  assert.deepEqual(state().ledger, []);
});

test('only one of two concurrent submissions can transition to reviewing', async () => {
  sql("UPDATE warehouse_stock_opname_sessions SET status='counting' WHERE id=10");
  const api = actions();
  const results = await overlap('warehouse_stock_opname_sessions',
    () => api.submitSOForReview(10), () => api.submitSOForReview(10));
  assert.equal(results.filter(r => r.status === 'fulfilled' && r.value.success).length, 1);
  assert.equal(results.filter(r => r.status === 'fulfilled' && !r.value.success).length, 1);
  assert.match(snapshot().session, /^reviewing/);
});
