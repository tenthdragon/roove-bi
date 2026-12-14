// Integration tests use only a random disposable database and synthetic stock.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const database = `warehouse_fifo_test_${randomBytes(6).toString('hex')}`;
const container = process.argv.includes('--ci') ? 'roove-access-requests-test' : 'supabase_db_roove-bi-local';
const args = (command, rest) => ['exec', '-i', container, 'sh', '-c',
  'export PGPASSWORD="$POSTGRES_PASSWORD"; exec "$@"', 'warehouse-test', command, '-U', 'supabase_admin', ...rest];
const docker = (command, rest, input) => execFileSync('docker', args(command, rest), { input, encoding: 'utf8', timeout: 30000 });
const psql = ['-X', '-Atq', '-v', 'ON_ERROR_STOP=1', '-d', database];
const sql = input => docker('psql', psql, input).trim();
const migration = name => readFileSync(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const legacy = migration('100_warehouse_schema_alignment.sql');
const ownership = migration('167_workspace_inventory_ledger.sql');
const scoped = migration('173_independent_workspace_warehouses.sql');
const change = migration('20261214120408_warehouse_fifo_running_balance.sql');
const section = (source, from, to) => {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
};

function session() {
  const child = spawn('docker', args('psql', psql), { stdio: 'pipe' });
  let output = '', errors = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { errors += data; });
  const done = once(child, 'close');
  child.stdin.write("SET statement_timeout='15s'; SET idle_in_transaction_session_timeout='20s'; SET ROLE service_role;\n");
  return {
    write: text => child.stdin.write(text + '\n'),
    output: () => output.trim(),
    async close(text = '') {
      if (child.stdin.writable) child.stdin.end(text + '\n');
      const [code] = await done;
      assert.equal(code, 0, errors);
      return output.trim();
    },
  };
}

async function waitFor(condition, message) {
  const deadline = Date.now() + 10000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, message);
    await delay(40);
  }
}

// Keep the first transaction open until pg_stat_activity confirms the
// competing writer is waiting. A sequential run cannot accidentally pass.
async function overlap(first, second, finish = 'COMMIT') {
  const a = session(), b = session();
  try {
    a.write(`BEGIN; ${first}; SELECT 'READY';`);
    await waitFor(() => a.output().endsWith('READY'), 'first writer not ready');
    b.write(`SET application_name = 'fifo_waiter'; ${second};`);
    await waitFor(() => sql(`SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
      AND application_name='fifo_waiter' AND wait_event_type='Lock';`) === '1', 'second writer did not block');
    // Unrelated products should not be serialized.
    sql("SET lock_timeout='1s'; INSERT INTO warehouse_stock_ledger(warehouse_product_id,quantity) VALUES (99,1);");
    a.write(finish + ';');
  } finally {
    const results = await Promise.allSettled([a.close(), b.close()]);
    for (const r of results) if (r.status === 'rejected') throw r.reason;
  }
  return b.output();
}

docker('createdb', [database]);
try {
  sql(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
    END $$;
    CREATE TABLE warehouse_products(id int PRIMARY KEY, owner_workspace_id uuid, is_active boolean DEFAULT true);
    CREATE TABLE scalev_orders(id int PRIMARY KEY, workspace_id uuid);
    CREATE TABLE warehouse_batches(id int PRIMARY KEY, warehouse_product_id int, current_qty numeric,
      expired_date date, created_at timestamptz DEFAULT now(), workspace_id uuid NOT NULL, is_active boolean DEFAULT true);
    CREATE TABLE warehouse_stock_ledger(id bigserial PRIMARY KEY, workspace_id uuid NOT NULL, warehouse_product_id int,
      batch_id int, movement_type text, quantity numeric NOT NULL, running_balance numeric NOT NULL DEFAULT 0,
      reference_type text, reference_id text, scalev_order_id int, notes text, created_at timestamptz DEFAULT now());
    CREATE INDEX idx_wsl_workspace_product_quantity ON warehouse_stock_ledger(workspace_id,warehouse_product_id) INCLUDE (quantity);
    GRANT USAGE ON SCHEMA public TO service_role, anon, authenticated;
    GRANT SELECT, UPDATE, INSERT ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO service_role;
    ${section(legacy, 'CREATE OR REPLACE FUNCTION public.warehouse_deduct_fifo(', 'DROP FUNCTION IF EXISTS public.warehouse_reverse_order')}
    ${section(ownership, 'CREATE OR REPLACE FUNCTION public.set_inventory_workspace_from_product()', 'DROP TRIGGER IF EXISTS set_workspace_warehouse_transfers')}
    ${section(scoped, 'CREATE OR REPLACE FUNCTION public.warehouse_deduct_fifo_workspace(', '-- Atomic manual adjustment')}
    INSERT INTO warehouse_products(id,owner_workspace_id) SELECT n,'${A}' FROM generate_series(1,9) n;
    INSERT INTO warehouse_products(id,owner_workspace_id) VALUES (99,'${B}');
    INSERT INTO scalev_orders VALUES (101,'${A}'),(102,'${B}');
    INSERT INTO warehouse_stock_ledger(warehouse_product_id,quantity,running_balance)
      SELECT 1,0.25,-999 FROM generate_series(1,4001);
    INSERT INTO warehouse_stock_ledger(warehouse_product_id,quantity) VALUES (99,1000);
  `);
  const grants = () => sql(`SELECT proname,prosecdef,proacl::text FROM pg_proc WHERE proname IN
    ('warehouse_deduct_fifo','warehouse_deduct_fifo_workspace') ORDER BY proname;`);
  const before = grants();
  sql(change);
  assert.equal(grants(), before);
  for (const role of ['authenticated', 'anon']) {
    assert.equal(sql(`SELECT has_function_privilege('${role}',
      'warehouse_deduct_fifo_workspace(uuid,integer,numeric,text,text,text,timestamptz,integer)','execute');`), 'f');
  }
  assert.equal(sql("SELECT count(*) FROM warehouse_stock_ledger WHERE running_balance=-999;"), '4001');
  assert.equal(sql(`SET ROLE service_role;
    INSERT INTO warehouse_stock_ledger(warehouse_product_id,quantity,running_balance,created_at)
      VALUES (1,0.25,123,'2001-01-01'),(1,-0.50,555,'2000-01-01') RETURNING running_balance;`), '1000.50\n1000.00');
  console.log('PASS: existing grants and history, complete numeric balance, bulk and backdated entries');

  sql(`INSERT INTO warehouse_batches(id,warehouse_product_id,current_qty,expired_date) VALUES
      (15,2,7,NULL),(14,2,3,'2027-01-01'),(13,2,2,'2027-01-01'),(12,2,1,'2026-01-01'),
      (11,2,99,'2025-01-01'),(10,2,-1,'2024-01-01');
    UPDATE warehouse_batches SET is_active=false WHERE id=11;
    INSERT INTO warehouse_stock_ledger(warehouse_product_id,quantity) VALUES (2,13);`);
  assert.equal(sql(`SET ROLE service_role; SELECT * FROM warehouse_deduct_fifo(2,4.5,'scalev_order','R1','note','2026-06-01',101);`),
    '12|1\n13|2\n14|1.5');
  assert.equal(sql(`SELECT batch_id,quantity,running_balance FROM warehouse_stock_ledger WHERE
    reference_id='R1' AND workspace_id='${A}' AND notes='note' AND scalev_order_id=101 AND created_at='2026-06-01'
    ORDER BY id;`), '12|-1|12\n13|-2|10\n14|-1.5|8.5');
  assert.equal(sql('SELECT current_qty FROM warehouse_batches WHERE warehouse_product_id=2 ORDER BY id;'), '-1\n99\n0\n0\n1.5\n7');
  sql(`DO $$ BEGIN
    BEGIN PERFORM warehouse_deduct_fifo_workspace('${B}',2,1); RAISE EXCEPTION 'accepted foreign product';
      EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'Warehouse product does not belong%' THEN RAISE; END IF; END;
    BEGIN PERFORM warehouse_deduct_fifo(2,1,p_scalev_order_id=>102); RAISE EXCEPTION 'accepted foreign order';
      EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'Scalev order does not belong%' THEN RAISE; END IF; END;
    BEGIN PERFORM warehouse_deduct_fifo(2,-1); RAISE EXCEPTION 'accepted invalid quantity';
      EXCEPTION WHEN OTHERS THEN IF SQLERRM NOT LIKE 'Deduction quantity%' THEN RAISE; END IF; END;
  END $$;`);
  console.log('PASS: FIFO order, tie breaker, expiry, metadata, fractional quantities and tenant boundaries');

  sql(`INSERT INTO warehouse_batches(id,warehouse_product_id,current_qty) VALUES (31,3,1),(32,3,1),(41,4,1);
    INSERT INTO warehouse_stock_ledger(warehouse_product_id,quantity) VALUES (3,2),(4,1);`);
  const second = await overlap('SELECT * FROM warehouse_deduct_fifo(3,1)',
    `SELECT * FROM warehouse_deduct_fifo_workspace('${A}',3,1)`);
  assert.equal(second, '32|1');
  assert.equal(sql('SELECT current_qty FROM warehouse_batches WHERE warehouse_product_id=3 ORDER BY id;'), '0\n0');
  assert.equal(sql("SELECT running_balance FROM warehouse_stock_ledger WHERE warehouse_product_id=3 AND movement_type='OUT' ORDER BY id;"), '1\n0');
  assert.equal(await overlap(`SELECT * FROM warehouse_deduct_fifo_workspace('${A}',4,1)`,
    'SELECT * FROM warehouse_deduct_fifo(4,1)', 'ROLLBACK'), '41|1');
  assert.equal(sql('SELECT sum(quantity) FROM warehouse_stock_ledger WHERE warehouse_product_id=4;'), '0');
  assert.equal(await overlap(
    'INSERT INTO warehouse_stock_ledger(warehouse_product_id,quantity) VALUES(5,13)',
    'INSERT INTO warehouse_stock_ledger(warehouse_product_id,quantity) VALUES(5,7) RETURNING running_balance'), '20');
  sql(`INSERT INTO warehouse_batches(id,warehouse_product_id,current_qty) VALUES (61,6,1);
    INSERT INTO warehouse_stock_ledger(warehouse_product_id,quantity) VALUES (6,1);`);
  const shortage = await overlap(`SELECT * FROM warehouse_deduct_fifo_workspace('${A}',6,1)`,
    "SELECT * FROM warehouse_deduct_fifo(6,1,'scalev_order','short')");
  assert.equal(shortage, '|1');
  assert.equal(sql('SELECT current_qty FROM warehouse_batches WHERE id=61;'), '0');
  assert.equal(sql(`SELECT count(*) FILTER (WHERE batch_id=61),count(*) FILTER
      (WHERE batch_id IS NULL AND notes LIKE '%STOCK INSUFFICIENT%' AND running_balance=-1)
    FROM warehouse_stock_ledger WHERE warehouse_product_id=6 AND movement_type='OUT';`), '1|1');
  console.log('PASS: last unit allocated once, unbatched shortage explicitly recorded');
  console.log('PASS: concurrent FIFO across both APIs, rollback and concurrent ledger-only postings');
} finally {
  docker('dropdb', ['--if-exists', database]);
}
