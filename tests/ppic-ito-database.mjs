// Disposable database only; never mutates the local snapshot or production.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const database = `ito_scalev_test_${randomBytes(6).toString('hex')}`;
const container = process.argv.includes('--ci') ? 'roove-access-requests-test' : 'supabase_db_roove-bi-local';
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const read = file => readFileSync(new URL(file, import.meta.url), 'utf8');
const dateRange = read('../supabase/migrations/20261211141448_ito_scalev_date_range.sql');
const migration = read('../supabase/migrations/20261214091442_optimize_scalev_ito_order_lines.sql');
const historical = read('../supabase/migrations/175_generic_workspace_provisioning.sql');
const original = historical.match(/CREATE OR REPLACE FUNCTION public\.ppic_monthly_movements_scalev\([\s\S]+?\$\$;/)[0];
const reference = original.replace('public.ppic_monthly_movements_scalev(', 'public.ito_reference(');
const body = definition => definition.match(/AS \$\$([\s\S]+?)\$\$/)[1];
const predicate = definition => body(definition).split('WHERE orders.workspace_id = p_workspace_id')[1].split('GROUP BY')[0];
const cutoff = "make_date(EXTRACT(YEAR FROM NOW() - interval '6 months')::int, EXTRACT(MONTH FROM NOW() - interval '6 months')::int, 1)::timestamp AT TIME ZONE 'Asia/Jakarta'";
const docker = (command, args, input) => execFileSync('docker', [
  'exec', '-i', container, 'sh', '-c', 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec "$@"',
  'ito-test', command, '-U', 'supabase_admin', ...args,
], { input, encoding: 'utf8', timeout: 60000 });
const sql = text => docker('psql', ['-X', '-Atq', '-v', 'ON_ERROR_STOP=1', '-d', database], text).trim();
const json = text => JSON.parse(sql(text));
const rows = (fn, tenant = A, months = '6') => json(`SET ROLE service_role;
  SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]') FROM public.${fn}('${tenant}', ${months}) r;`);

docker('createdb', [database]);
try {
  // Supabase roles already exist locally; create them only on the disposable CI cluster.
  sql(`DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  END $$;
  CREATE TABLE public.scalev_orders (id bigint PRIMARY KEY, workspace_id uuid, status text, shipped_time timestamptz);
  CREATE TABLE public.scalev_order_lines (workspace_id uuid, scalev_order_id bigint, product_name text, quantity integer);
  CREATE TABLE public.warehouse_products (id int PRIMARY KEY, owner_workspace_id uuid, name text, entity text, category text);
  CREATE TABLE public.warehouse_scalev_mapping (workspace_id uuid, scalev_product_name text, warehouse_product_id int, is_ignored boolean, deduct_qty_multiplier numeric);
  CREATE INDEX idx_scalev_orders_workspace_shipped_completed ON public.scalev_orders (workspace_id, shipped_time) INCLUDE (id)
    WHERE status IN ('shipped','completed') AND shipped_time IS NOT NULL;
  GRANT USAGE ON SCHEMA public TO service_role;
  GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;
  ${original}
  REVOKE ALL ON FUNCTION public.ppic_monthly_movements_scalev(uuid,int) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.ppic_monthly_movements_scalev(uuid,int) TO service_role;
  ${reference}
  REVOKE ALL ON FUNCTION public.ito_reference(uuid,int) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.ito_reference(uuid,int) TO service_role;
  INSERT INTO public.warehouse_products VALUES (1,'${A}','Alpha','RTI','fg'),(2,'${A}','Beta','RLB','bonus'),(3,'${B}','Other tenant','RTI','fg');
  INSERT INTO public.warehouse_scalev_mapping VALUES
    ('${A}','bundle',1,false,2.5), ('${A}','single',1,false,NULL),
    ('${A}','ignored',1,true,1000), ('${A}','unmapped',NULL,false,1000),
    ('${A}','zero',2,false,0), ('${A}','cross-product',3,false,1000),
    ('${B}','bundle',3,false,7), ('${B}','foreign-map',1,false,1000);
  INSERT INTO public.scalev_orders VALUES
    (1,'${A}','shipped',(${cutoff}) - interval '1 microsecond'),
    (2,'${A}','shipped',${cutoff}),
    (3,'${A}','completed',(${cutoff}) + interval '1 microsecond'),
    (4,'${A}','cancelled',NOW()), (5,'${A}','shipped',NULL),
    (6,'${B}','shipped',${cutoff}), (7,'${A}','shipped',NOW() + interval '2 years');
  INSERT INTO public.scalev_order_lines VALUES
    ('${A}',1,'bundle',1000), ('${A}',2,'bundle',4), ('${A}',2,'single',3),
    ('${A}',3,'bundle',2), ('${A}',3,'single',NULL), ('${A}',3,'zero',9),
    ('${A}',3,'ignored',1000), ('${A}',3,'unmapped',1000),
    ('${A}',3,'cross-product',1000), ('${A}',3,'foreign-map',1000),
    ('${B}',3,'bundle',1000), ('${A}',6,'bundle',1000),
    ('${A}',4,'bundle',1000), ('${A}',5,'bundle',1000),
    ('${B}',6,'bundle',2), ('${A}',7,'single',1);
  `);
  sql(dateRange);
  const before = rows('ppic_monthly_movements_scalev');
  assert.equal(before.reduce((n, r) => n + Number(r.total_out), 0), 19, 'boundary, quantities, multiplier and exclusions');
  assert.ok(before.every(r => r.warehouse_product_id !== 3));
  assert.equal(rows('ito_reference', B)[0].total_out, 14);
  const metadata = () => sql(`SELECT proacl::text,prosecdef,provolatile,array_remove(proconfig,'plan_cache_mode=force_custom_plan')::text FROM pg_proc WHERE oid='public.ppic_monthly_movements_scalev(uuid,integer)'::regprocedure;`);
  const beforeMetadata = metadata();
  sql(migration);
  assert.equal(metadata(), beforeMetadata, 'grants, invoker, volatility, search_path preserved');
  assert.equal(sql(`SET plan_cache_mode=force_generic_plan;
    SELECT 'plan_cache_mode=force_custom_plan'=ANY(proconfig) FROM pg_proc
      WHERE oid='public.ppic_monthly_movements_scalev(uuid,integer)'::regprocedure;
    DO $$ BEGIN PERFORM * FROM public.ppic_monthly_movements_scalev('${A}',6); END $$;
    SHOW plan_cache_mode;`), 't\nforce_generic_plan', 'plan selection is local to the RPC');
  assert.deepEqual(rows('ppic_monthly_movements_scalev'), before);
  for (const tenant of [A, B, '00000000-0000-4000-8000-000000000099']) {
    for (const months of ['3','6','12','0','-1','NULL']) {
      assert.deepEqual(rows('ppic_monthly_movements_scalev', tenant, months), rows('ito_reference', tenant, months), `${tenant}, ${months}`);
    }
  }
  for (const role of ['anon', 'authenticated']) {
    assert.equal(sql(`SELECT has_function_privilege('${role}', 'public.ppic_monthly_movements_scalev(uuid,integer)', 'EXECUTE');`), 'f');
  }
  assert.equal(sql("SELECT has_function_privilege('service_role', 'public.ppic_monthly_movements_scalev(uuid,integer)', 'EXECUTE');"), 't');
  // Production has explicit grants beyond PUBLIC. Replacing this function must
  // preserve that deployed ACL as well as the service-only baseline above.
  sql('GRANT EXECUTE ON FUNCTION public.ppic_monthly_movements_scalev(uuid,int) TO anon, authenticated;');
  const deployedMetadata = metadata();
  sql(migration);
  assert.equal(metadata(), deployedMetadata, 'existing explicit production grants preserved');
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(sql(`SELECT has_function_privilege('${role}', 'public.ppic_monthly_movements_scalev(uuid,integer)', 'EXECUTE');`), 't');
  }
  console.log('PASS: function parity, inclusive month boundary, future rows, mappings, workspace isolation, and both ACL configurations');

  // Multiple source names can feed one product, and a name can be split
  // across products. Apply each live multiplier after summing raw quantities.
  sql(`INSERT INTO public.warehouse_scalev_mapping VALUES ('${A}','bundle',2,false,0.25);
    INSERT INTO public.scalev_order_lines VALUES ('${A}',7,'bundle',-3);`);
  assert.deepEqual(rows('ppic_monthly_movements_scalev'), rows('ito_reference'));
  sql(`UPDATE public.warehouse_scalev_mapping SET deduct_qty_multiplier=1.125
    WHERE workspace_id='${A}' AND scalev_product_name='bundle' AND warehouse_product_id=1;`);
  assert.deepEqual(rows('ppic_monthly_movements_scalev'), rows('ito_reference'));
  sql(`UPDATE public.scalev_orders SET status='cancelled' WHERE id=2;`);
  assert.deepEqual(rows('ppic_monthly_movements_scalev'), rows('ito_reference'));
  sql(`UPDATE public.scalev_orders SET status='shipped' WHERE id=2;`);
  console.log('PASS: mapping fan-out, fractional multiplier edits, negative quantities and status changes');

  // Exercise the actual old/new predicates at fixed calendar boundaries, using
  // multiple session timezones (the old RHS does not use Jakarta explicitly).
  for (const timezone of ['UTC','Asia/Jakarta','America/Los_Angeles']) {
    const oldPredicate = predicate(original).replaceAll('NOW()', 'as_of');
    const newPredicate = predicate(migration).replaceAll('NOW()', 'as_of');
    const mismatches = sql(`SET TIME ZONE '${timezone}';
      WITH scenarios AS (
        SELECT as_of, p_months FROM unnest(ARRAY[
          '2026-12-31 17:00:00+00'::timestamptz, '2027-01-01 00:00:00+00',
          '2024-03-31 23:30:00+00', '2024-02-29 17:00:00+00', '2026-12-11 14:00:00+00'
        ]) as_of CROSS JOIN unnest(ARRAY[3,6,12,0,-1,NULL]) p_months
      ), samples AS (
        SELECT *, date_trunc('month', as_of - (GREATEST(p_months,1)||' months')::interval)::date::timestamp
          AT TIME ZONE 'Asia/Jakarta' AS boundary FROM scenarios
      )
      SELECT count(*) FROM samples
      CROSS JOIN LATERAL (VALUES (boundary-interval '1 microsecond'), (boundary),
        (boundary+interval '1 microsecond'), (boundary+interval '1 month'), (NULL::timestamptz)) t(shipped_time)
      CROSS JOIN LATERAL (SELECT t.shipped_time, 'shipped'::text AS status) orders
      WHERE (true ${oldPredicate}) IS DISTINCT FROM (true ${newPredicate});`);
    assert.equal(mismatches, '0', `calendar parity in ${timezone}`);
  }
  console.log('PASS: cutoff parity across UTC/Jakarta/Los Angeles, year/leap-month boundaries, and NULL/nonpositive periods');

  // A sparse recent period makes the access-path regression deterministic without
  // asserting fragile wall-clock timings. Test parameterized generic/custom plans.
  sql(`INSERT INTO public.scalev_orders
    SELECT n+100, '${A}', 'completed', (${cutoff}) + CASE WHEN n<=200 THEN interval '1 day' ELSE interval '-2 years' END
    FROM generate_series(1,120000) n;
    INSERT INTO public.scalev_order_lines
      SELECT '${A}',n+100,'bundle',2 FROM generate_series(1,120000) n;
    CREATE INDEX idx_scalev_order_lines_product_name ON public.scalev_order_lines(product_name);
    CREATE INDEX idx_scalev_order_lines_order_id ON public.scalev_order_lines(scalev_order_id);
    VACUUM ANALYZE public.scalev_order_lines;
    VACUUM ANALYZE public.scalev_orders;
    ANALYZE public.warehouse_scalev_mapping;
    ANALYZE public.warehouse_products;`);
  const nodes = plan => [plan, ...(plan.Plans ?? []).flatMap(nodes)];
  for (const mode of ['force_generic_plan', 'force_custom_plan']) {
    const plan = json(`SET plan_cache_mode=${mode}; SET max_parallel_workers_per_gather=0;
      PREPARE recent(uuid,int) AS SELECT orders.id FROM public.scalev_orders orders
      WHERE orders.workspace_id=$1 ${predicate(migration).replaceAll('p_months','$2')};
      EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON,TIMING OFF) EXECUTE recent('${A}',6);`)[0];
    const scan = nodes(plan.Plan).find(n => n['Index Name'] === 'idx_scalev_orders_workspace_shipped_completed');
    assert.ok(scan, `existing partial index used in ${mode}`);
    assert.match(scan['Index Cond'], /workspace_id/);
    assert.match(scan['Index Cond'], /shipped_time >=/);
    assert.equal(scan['Rows Removed by Filter'] ?? 0, 0, 'historical orders must be excluded by index');
    assert.equal(plan.Plan['Actual Rows'], 203);
    console.log(`PASS: ${mode}: date in index condition; ${plan.Plan['Actual Rows']} recent rows, no historical post-filter scan`);
  }
  const query = body(migration).split('RETURN QUERY')[1].split(';\n')[0]
    .replaceAll('p_workspace_id', '$1').replaceAll('p_months', '$2');
  const plan = json(`SET plan_cache_mode=force_custom_plan; SET max_parallel_workers_per_gather=0;
    PREPARE movements(uuid,int) AS ${query};
    EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON,TIMING OFF) EXECUTE movements('${A}',6);`)[0];
  const scans = nodes(plan.Plan);
  const lineScan = scans.find(n => n['Relation Name'] === 'scalev_order_lines');
  assert.ok(lineScan && lineScan['Actual Loops'] * lineScan['Actual Rows'] < 1000,
    'a narrow period must avoid scanning historical lines for mapped names');
  const grouped = scans.find(n => n['Node Type'] === 'Aggregate' &&
    nodes(n).some(child => child === lineScan) &&
    !nodes(n).some(child => child['Relation Name'] === 'warehouse_scalev_mapping'));
  assert.ok(grouped && grouped['Actual Rows'] < 20, 'group by month and name before mapping');
  assert.deepEqual(rows('ppic_monthly_movements_scalev'), rows('ito_reference'));
  console.log('PASS: full query groups recent lines before mapping across 120,000 orders');
} finally {
  docker('dropdb', ['--if-exists', database]);
}
