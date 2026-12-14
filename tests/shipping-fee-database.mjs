// Run only in a newly created, disposable PostgreSQL database.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const database = `shipping_test_${randomBytes(6).toString('hex')}`;
const container = process.argv.includes('--ci') ? 'roove-access-requests-test' : 'supabase_db_roove-bi-local';
const docker = (command, args, input) => execFileSync('docker', [
  'exec', '-i', container, 'sh', '-c', 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec "$@"',
  'shipping-test', command, '-U', 'supabase_admin', ...args,
], { input, encoding: 'utf8', timeout: 60000 });
const sql = text => docker('psql', ['-X', '-Atq', '-v', 'ON_ERROR_STOP=1', '-d', database], text).trim();
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const name = 'get_workspace_daily_shipping_charge_data';
const read = file => readFileSync(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8');
const definition = (file, fn) => {
  const source = read(file);
  const start = source.indexOf('CREATE OR REPLACE FUNCTION public.' + fn + '(');
  assert.ok(start >= 0);
  return source.slice(start, source.indexOf('$$;', start) + 3);
};
const old = definition('165_workspace_read_models.sql', name);
const parser = definition('139_dashboard_shipping_charges.sql', 'parse_scalev_money_text');
const migration = read('20261214123238_optimize_workspace_shipping_charge.sql');
const acl = () => sql(`SELECT oid, proacl, prosecdef, provolatile, proconfig FROM pg_proc
  WHERE oid = 'public.${name}(uuid,date,date)'::regprocedure;`);
const rows = (tenant, role, fn = name) => sql(`
  SET test.role = '${role}';
  SELECT * FROM public.${fn}('${tenant}','2026-02-01','2026-02-07');`);

docker('createdb', [database]);
try {
  sql(`
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
      $$ SELECT current_setting('test.role',true) $$;
    CREATE FUNCTION public.workspace_can_access(uuid) RETURNS boolean LANGUAGE sql STABLE AS
      $$ SELECT auth.role() = 'member' AND $1 = '${A}' $$;
    CREATE TABLE public.scalev_orders (
      id bigint PRIMARY KEY, workspace_id uuid DEFAULT '${A}', status text DEFAULT 'shipped',
      shipped_time timestamptz DEFAULT '2026-02-01 00:00:00+07',
      shipping_cost numeric DEFAULT 9000, shipping_discount numeric, raw_data jsonb,
      source_class text, source text, payment_method text, financial_entity text, platform text
    );
    CREATE TABLE public.scalev_order_lines (
      scalev_order_id bigint, product_type text, sales_channel text, product_price_bt numeric,
      discount_bt numeric, workspace_id uuid DEFAULT '${A}'
    );
    CREATE INDEX idx_scalev_orders_workspace_shipped_completed ON public.scalev_orders(workspace_id, shipped_time)
      WHERE status IN ('shipped','completed') AND shipped_time IS NOT NULL;
    CREATE INDEX idx_scalev_order_lines_workspace_order_product
      ON public.scalev_order_lines(workspace_id, scalev_order_id, product_type);
    ${parser}
    ${old}
    REVOKE EXECUTE ON FUNCTION public.${name}(uuid,date,date) FROM PUBLIC;
    ${old.replace(name, 'shipping_reference')}
    INSERT INTO scalev_orders(id,shipping_discount,raw_data) VALUES
      (1,12000,'{"shipping_discount":50}'),
      (2,NULL,'{"shipping_discount":"Rp 1.500","message_variables":{"shipping_discount":100}}'),
      (3,NULL,'{"shipping_discount":"-","message_variables":{"shipping_discount":"500.00"}}'),
      (4,0,'{"shipping_discount":400}'), (5,-100,NULL), (6,NULL,'{}'), (7,500,NULL);
    UPDATE scalev_orders SET status='completed', shipped_time='2026-02-07 23:59:59.999999+07' WHERE id=3;
    INSERT INTO scalev_order_lines VALUES
      (1,'Alpha','Web',60,10), (1,'Alpha','Web',50,NULL), (1,'Beta','Web',200,0),
      (2,NULL,NULL,0,20), (2,NULL,NULL,NULL,NULL), (2,'Gift','Web',0,0),
      (3,'Gamma','Web',50,0);
    INSERT INTO scalev_order_lines VALUES (1,'Leak','Web',100,0,'${B}');
    INSERT INTO scalev_orders(id,shipping_discount)
      SELECT i, 100 FROM generate_series(10,20) i;
    UPDATE scalev_orders SET source_class='marketplace' WHERE id=10;
    UPDATE scalev_orders SET source='marketplace_api_upload' WHERE id=11;
    UPDATE scalev_orders SET payment_method='MARKETPLACE' WHERE id=12;
    UPDATE scalev_orders SET financial_entity='Shopee' WHERE id=13;
    UPDATE scalev_orders SET platform='TikTok' WHERE id=14;
    UPDATE scalev_orders SET status='cancelled' WHERE id=15;
    UPDATE scalev_orders SET shipping_cost=0 WHERE id=16;
    UPDATE scalev_orders SET shipped_time='2026-01-31 23:59:59.999999+07' WHERE id=17;
    UPDATE scalev_orders SET shipped_time='2026-02-08 00:00:00+07' WHERE id=18;
    UPDATE scalev_orders SET shipped_time=NULL WHERE id=19;
    UPDATE scalev_orders SET workspace_id='${B}' WHERE id=20;
    INSERT INTO scalev_order_lines SELECT id,'Other','Web',1,0,workspace_id FROM scalev_orders WHERE id>=4 AND id<>7;
  `);
  const before = acl();
  sql(migration);
  assert.equal(acl(), before);
  const result = rows(A, 'member');
  assert.equal(result, rows(A, 'member', 'shipping_reference'));
  assert.equal(result, rows(A, 'service_role'));
  assert.equal(rows(B, 'member'), '');
  assert.equal(rows(A, 'anon'), '');
  assert.match(rows(B, 'service_role'), /Other\|Web\|100/);
  assert.deepEqual(result.split('\n').map(line => {
    const [date, product, channel, amount] = line.split('|');
    return [date, product, channel, Number(amount)];
  }), [
    ['2026-02-01','Alpha','Web',3000], ['2026-02-01','Beta','Web',6000],
    ['2026-02-01','Gift','Web',500], ['2026-02-01','Unknown','Unknown',1000],
    ['2026-02-07','Gamma','Web',500],
  ]);
  console.log('PASS: workspace access, grants, WIB bounds, exclusions, JSON fallback and prorating');
  // Exercise both historical and normalized weeks with many out-of-range rows.
  sql(`
    INSERT INTO scalev_orders(id,shipped_time,shipping_discount,raw_data)
    SELECT i, '2026-01-01 00:00+07'::timestamptz + (i%200) * interval '1 day',
      CASE WHEN i%200 >= 60 THEN 3500 END,
      jsonb_build_object('shipping_discount','Rp 3.500','payload',repeat(md5(i::text),100))
    FROM generate_series(100,60099) i;
    INSERT INTO scalev_order_lines
    SELECT id,'Product '||(id%11),'Web',150,10 FROM scalev_orders WHERE id>=100
    UNION ALL SELECT id,'Extra','Web',90,0 FROM scalev_orders WHERE id>=100;
    ANALYZE scalev_orders;
    ANALYZE scalev_order_lines;
  `);
  for (const start of ['2026-02-01','2026-05-01']) {
    const args = `'${A}', date '${start}', date '${start}' + 6`;
    const times = sql(`
      SET test.role = 'service_role';
      CREATE TEMP TABLE expected AS SELECT * FROM shipping_reference(${args});
      CREATE TEMP TABLE actual AS SELECT * FROM ${name}(${args});
      SELECT count(*) FROM ((TABLE expected EXCEPT ALL TABLE actual) UNION ALL
        (TABLE actual EXCEPT ALL TABLE expected)) diff;
      EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) SELECT * FROM shipping_reference(${args});
      EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) SELECT * FROM ${name}(${args});
    `).split('\n');
    assert.equal(times[0], '0');
    console.log('PASS: exact SQL parity', start, 'reference then optimized', times.filter(t => t.includes('Execution Time')));
  }

  // Measure parser invocations independently of noisy elapsed time on CI.
  sql(`
    ALTER FUNCTION public.parse_scalev_money_text(text) RENAME TO parse_original;
    CREATE SEQUENCE parse_calls;
    CREATE FUNCTION public.parse_scalev_money_text(p_value text) RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
    BEGIN
      PERFORM nextval('parse_calls');
      RETURN parse_original(p_value);
    END $$;
  `);
  const calls = sql(`
    SET test.role = 'service_role';
    SELECT count(*) FROM ${name}('${A}','2026-02-02','2026-02-07');
    SELECT last_value FROM parse_calls;
    SELECT count(*) FROM scalev_orders WHERE shipped_time >= '2026-02-02 00:00+07'
      AND shipped_time < '2026-02-08 00:00+07' AND id>=100;
  `).split('\n').map(Number);
  assert.ok(calls[0] > 0);
  assert.equal(calls[1], calls[2] + 2, 'one parse per legacy order plus both JSON fields for order 3');
  console.log('PASS: no repeated fallback evaluation for matching orders');
} finally {
  docker('dropdb', ['--if-exists', database]);
}
