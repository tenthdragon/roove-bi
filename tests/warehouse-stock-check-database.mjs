// Run only in a newly created, disposable PostgreSQL database.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const database = `stock_check_test_${randomBytes(6).toString('hex')}`;
const container = process.argv.includes('--ci') ? 'roove-access-requests-test' : 'supabase_db_roove-bi-local';
const docker = (command, args, input) => execFileSync('docker', [
  'exec', '-i', container, 'sh', '-c', 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec "$@"',
  'stock_check-test', command, '-U', 'supabase_admin', ...args,
], { input, encoding: 'utf8', timeout: 60000 });
const sql = text => docker('psql', ['-X', '-Atq', '-v', 'ON_ERROR_STOP=1', '-d', database], text).trim();
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';

const migration = readFileSync(new URL('../supabase/migrations/20261214131619_warehouse_stock_checks.sql', import.meta.url), 'utf8');
const run = (tenant = A) => JSON.parse(sql(`SET ROLE service_role; SELECT public.check_warehouse_stock('${tenant}');`));
const report = (tenant = A) => JSON.parse(sql(`SET ROLE service_role;
  SELECT to_jsonb(s) FROM public.warehouse_stock_checks s WHERE workspace_id='${tenant}'`));
const inventory = () => sql(`SELECT md5(string_agg(to_jsonb(b)::text, ',' ORDER BY id)) FROM warehouse_batches b;
  SELECT count(*), sum(quantity) FROM warehouse_stock_ledger;`);

docker('createdb', [database]);
try {
  sql(`DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  END $$;
  CREATE TABLE public.workspaces(id uuid PRIMARY KEY, status text);
  CREATE TABLE public.warehouse_products(id int PRIMARY KEY, owner_workspace_id uuid, name text,
    is_active boolean, warehouse text DEFAULT 'BTN', entity text DEFAULT 'A', unit text DEFAULT 'pcs');
  CREATE TABLE public.warehouse_batches(id int PRIMARY KEY, workspace_id uuid, warehouse_product_id int,
    current_qty numeric, is_active boolean DEFAULT true);
  CREATE TABLE public.warehouse_stock_ledger(workspace_id uuid, warehouse_product_id int, quantity numeric, running_balance numeric DEFAULT 999);
  GRANT USAGE ON SCHEMA public TO service_role;
  GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;
  INSERT INTO workspaces VALUES ('${A}','active'), ('${B}','active');
  INSERT INTO warehouse_products VALUES
    (1,'${A}','Many movements',true),(2,'${A}','Negative only',true),
    (3,'${A}','Missing lot',true),(4,'${A}','Rounding',true),
    (5,'${A}','Inactive',false),(6,'${B}','Private',true),(7,'${A}','No history',true);
  INSERT INTO warehouse_stock_ledger SELECT '${A}',1,1 FROM generate_series(1,225000);
  INSERT INTO warehouse_stock_ledger VALUES
    ('${A}',2,10), ('${A}',3,2), ('${A}',4,0.000001), ('${A}',5,99),
    ('${B}',6,1), ('${B}',2,999), ('${A}',6,999);
  INSERT INTO warehouse_batches VALUES
    (1,'${A}',1,200000),(2,'${A}',1,25000),(3,'${A}',2,10),(4,'${A}',2,-3),
    (6,'${B}',6,7),(7,'${B}',1,200),(8,'${A}',6,300);
  INSERT INTO warehouse_batches VALUES (5,'${A}',2,77,false);
  ${migration}`);

  for (const role of ['anon','authenticated']) {
    assert.equal(sql(`SELECT has_function_privilege('${role}','public.check_warehouse_stock(uuid)','EXECUTE'),
      has_table_privilege('${role}','public.warehouse_stock_checks','SELECT'),
      has_table_privilege('${role}','public.warehouse_stock_checks','UPDATE')`), 'f|f|f');
  }
  assert.equal(sql("SELECT relrowsecurity FROM pg_class WHERE oid='public.warehouse_stock_checks'::regclass"), 't');
  const before = inventory();
  const initial = run();
  assert.equal(initial.products, 5);
  assert.equal(initial.flagged, 2);
  assert.equal(initial.new_or_changed, 0);
  const first = report();
  assert.deepEqual(first.issues.map(i => [i.product_id,i.batch_qty,i.ledger_qty,i.gap,i.has_gap,i.negative_count,i.negative_qty,i.status]), [
    [3,0,2,-2,true,0,0,'baseline'], [2,10,10,0,false,1,-3,'baseline'],
  ]);
  assert.equal(run(B).flagged, 1);
  assert.equal(report(B).issues[0].gap, 6);
  assert.equal(run().new_or_changed, 0);
  assert.deepEqual(report().issues, first.issues);
  assert.equal(inventory(), before);
  console.log('PASS: 225k movements, rounding, separate negatives, permissions and tenant isolation');

  sql(`UPDATE warehouse_batches SET current_qty=-4 WHERE id=4;
    INSERT INTO warehouse_batches VALUES (9,'${A}',7,9);
    INSERT INTO warehouse_stock_ledger VALUES ('${A}',3,-2), ('${A}',4,0.0000001);`);
  assert.equal(run().new_or_changed, 3);
  const second = report();
  assert.equal(second.baseline_at, first.baseline_at);
  assert.deepEqual(second.issues.map(i => [i.product_id,i.status]), [[7,'new'],[4,'new'],[2,'changed']]);
  assert.equal(second.issues[2].first_seen_at, first.checked_at);
  assert.equal(second.issues[2].changed_at, second.checked_at);
  assert.equal(run().new_or_changed, 0);
  assert.deepEqual(report().issues, second.issues);
  sql(`INSERT INTO warehouse_stock_ledger VALUES ('${A}',7,9), ('${A}',4,-0.0000011);
    UPDATE warehouse_batches SET current_qty=0 WHERE id=4;`);
  assert.equal(run().flagged, 0);
  assert.deepEqual(report().issues, []);
  sql(`INSERT INTO warehouse_stock_ledger VALUES ('${A}',3,-2);`);
  assert.equal(run().new_or_changed, 1);
  const reopened = report();
  assert.equal(reopened.issues[0].status,'new');
  assert.equal(reopened.issues[0].gap,2);
  sql(`UPDATE workspaces SET status='inactive' WHERE id='${A}';
    DO $$ BEGIN
      PERFORM public.check_warehouse_stock('${A}');
      RAISE EXCEPTION 'inactive workspace accepted';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'Active workspace required' THEN RAISE; END IF;
    END $$;`);
  assert.deepEqual(report(), reopened);
  assert.equal(sql('SELECT count(*) FROM warehouse_stock_checks'), '2');
  console.log('PASS: detection, changes, resolution, recurrence and last successful report retained');
} finally {
  docker('dropdb', ['--if-exists', database]);
}
