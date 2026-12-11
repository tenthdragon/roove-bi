import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const database = `shipment_overdue_test_${randomBytes(6).toString('hex')}`;
const container = process.argv.includes('--ci') ? 'roove-access-requests-test' : 'supabase_db_roove-bi-local';
const workspace = '00000000-0000-4000-8000-000000000001';
const otherWorkspace = '00000000-0000-4000-8000-000000000002';
const index = 'idx_scalev_orders_workspace_open_shipment_id';
const currentIndex = 'idx_scalev_orders_workspace_shipped_time_id';
const currentMigration = new URL('../supabase/migrations/20261211015407_shipment_current_workspace_pagination.sql', import.meta.url);
const migration = new URL('../supabase/migrations/20261211012323_shipment_overdue_workspace_pagination.sql', import.meta.url);

const docker = (command, args, input) => execFileSync('docker', [
  'exec', '-i', container, 'sh', '-c', 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec "$@"',
  'shipment-overdue-test', command, '-U', 'supabase_admin', ...args,
], { input, encoding: 'utf8', timeout: 60000 });
const sql = text => docker('psql', ['-X', '-Atq', '-v', 'ON_ERROR_STOP=1', '-d', database], text).trim();

// Use the same filters, projection, and ordering as the PostgREST fallback.
const page = cursor => `
  SELECT id::text, completed_time, status FROM public.scalev_orders
  WHERE workspace_id = $1 AND shipped_time < $2 AND completed_time IS NULL
    AND status <> ALL($3)${cursor ? ' AND id > $4' : ''}
  ORDER BY scalev_orders.id ASC LIMIT 500`;
const excluded = "ARRAY['deleted','canceled','cancelled','failed','returned','rts','shipped_rts']";
const args = ({ tenant, from, cursor }) =>
  `'${tenant}', '${from}', ${excluded}${cursor ? `, ${cursor}` : ''}`;
const settings = ({ cursor }, planMode) => `
  SET plan_cache_mode = ${planMode};
  PREPARE shipment_page(uuid, timestamptz, text[]${cursor ? ', bigint' : ''}) AS ${page(cursor)};
`;
const rows = test => sql(`${settings(test, 'auto')} EXECUTE shipment_page(${args(test)});`);
const plan = (test, mode) => JSON.parse(sql(`
  ${settings(test, mode)}
  EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) EXECUTE shipment_page(${args(test)});
`))[0].Plan;
const usesIndex = (node, expected = index) =>
  node['Index Name'] === expected || node.Plans?.some(child => usesIndex(child, expected));
const sharedBuffers = node => node['Shared Hit Blocks'] + node['Shared Read Blocks'];

const checks = [
  { name: 'first page', tenant: workspace, from: '2026-12-01' },
  { name: 'middle page', tenant: workspace, from: '2026-11-01', cursor: 330000 },
  { name: 'exhausted cursor', tenant: workspace, from: '2026-12-01', cursor: 550000 },
  { name: 'other workspace', tenant: otherWorkspace, from: '2026-12-01', cursor: 330000 },
];

const tiedTime = '2026-11-15T12:00:00.000123+00:00';
const currentChecks = [
  { name: 'current first page', tenant: workspace },
  { name: 'current split timestamp', tenant: workspace, timestamp: tiedTime, cursor: 541700 },
  { name: 'current exhausted cursor', tenant: workspace, timestamp: '2026-11-30T23:59:59.999999+00:00', cursor: 550000 },
  { name: 'current other workspace', tenant: otherWorkspace },
];
const currentPage = (cursor, tupleComparison = false) => `
  SELECT id::text, shipped_time, completed_time, status FROM public.scalev_orders
  WHERE workspace_id = $1 AND shipped_time < $2 AND shipped_time >= $3
    AND status <> ALL($4)${cursor ? (tupleComparison ? ' AND (shipped_time, id) > ($3, $5)'
      : ' AND (shipped_time > $3 OR (shipped_time = $3 AND id > $5))') : ''}
  ORDER BY shipped_time ASC, scalev_orders.id ASC LIMIT 500`;
const currentArgs = ({ tenant, timestamp, cursor }) =>
  `'${tenant}', '2026-12-01', '${timestamp ?? '2026-11-01'}', ARRAY['deleted']${cursor ? `, ${cursor}` : ''}`;
const currentSettings = ({ cursor }, mode, tupleComparison = false) => `
  SET plan_cache_mode = ${mode};
  PREPARE current_page(uuid, timestamptz, timestamptz, text[]${cursor ? ', bigint' : ''})
    AS ${currentPage(cursor, tupleComparison)};
`;
const currentRows = (test, tupleComparison = false) =>
  sql(`${currentSettings(test, 'auto', tupleComparison)} EXECUTE current_page(${currentArgs(test)});`);
const currentPlan = (test, mode) => JSON.parse(sql(`
  ${currentSettings(test, mode)}
  EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) EXECUTE current_page(${currentArgs(test)});
`))[0].Plan;

docker('createdb', [database]);
try {
  sql(`
    CREATE TABLE public.scalev_orders (
      id bigint PRIMARY KEY,
      workspace_id uuid NOT NULL,
      order_id text NOT NULL,
      status text NOT NULL,
      shipped_time timestamptz,
      completed_time timestamptz
    );
    CREATE INDEX ON public.scalev_orders (shipped_time);
    CREATE UNIQUE INDEX ON public.scalev_orders (workspace_id, order_id);
    CREATE INDEX ON public.scalev_orders (shipped_time, status, completed_time)
      WHERE shipped_time IS NOT NULL AND status NOT IN ('canceled','cancelled','failed','returned');
    INSERT INTO public.scalev_orders
    SELECT id,
      CASE WHEN id % 5 = 0 THEN '${otherWorkspace}' ELSE '${workspace}' END::uuid,
      id::text,
      CASE WHEN id % 19 = 0 THEN 'shipped_rts' WHEN is_open THEN 'shipped' ELSE 'completed' END,
      CASE WHEN id % 23 <> 0 THEN TIMESTAMPTZ '2024-01-01' + id * INTERVAL '165 seconds' END,
      CASE WHEN NOT is_open THEN TIMESTAMPTZ '2024-01-03' + id * INTERVAL '165 seconds' END
    FROM generate_series(1, 550000) AS series(id)
    CROSS JOIN LATERAL (SELECT id % (CASE WHEN id < 300000 THEN 239 ELSE 83 END) = 0 AS is_open) AS states;
    UPDATE public.scalev_orders SET shipped_time = '${tiedTime}' WHERE id BETWEEN 541000 AND 542699;
    UPDATE public.scalev_orders SET status = 'deleted' WHERE id % 179 = 0;
    VACUUM ANALYZE public.scalev_orders;
  `);
  const before = checks.map(rows);
  const beforePlans = checks.map(test => plan(test, 'force_generic_plan'));
  assert.equal(before[0].split('\n').length, 500);
  assert.equal(before[1].split('\n').length, 500);
  assert.equal(before[2], '');
  assert.notEqual(before[3], '');
  assert.notEqual(before[1], before[3]);

  sql(readFileSync(migration, 'utf8'));
  assert.equal(sql(`SELECT indisready AND indisvalid FROM pg_index WHERE indexrelid = 'public.${index}'::regclass;`), 't');
  for (const [position, test] of checks.entries()) {
    assert.equal(rows(test), before[position], `Changed rows for ${test.name}`);
    for (const mode of ['force_custom_plan', 'force_generic_plan']) {
      const afterPlan = plan(test, mode);
      assert.ok(usesIndex(afterPlan), `Expected workspace index for ${test.name} with ${mode}`);
      if (mode === 'force_generic_plan') {
        console.log(`${test.name}: shared buffers ${sharedBuffers(beforePlans[position])} → ${sharedBuffers(afterPlan)}`);
      }
    }
  }
  console.log('PASS: overdue index preserves rows and supports workspace pagination');

  const currentBefore = currentChecks.map(test => currentRows(test, true));
  const currentBeforePlans = currentChecks.map(test => currentPlan(test, 'force_generic_plan'));
  assert.equal(currentBefore[0].split('\n').length, 500);
  assert.equal(currentBefore[1].split('\n').length, 500);
  assert.match(currentBefore[1], /^541701\|2026-11-15 12:00:00\.000123\+00\|/);
  assert.equal(currentBefore[2], '');
  assert.notEqual(currentBefore[3], '');

  sql(readFileSync(currentMigration, 'utf8'));
  assert.equal(sql(`SELECT indisready AND indisvalid FROM pg_index WHERE indexrelid = 'public.${currentIndex}'::regclass;`), 't');
  for (const [position, test] of currentChecks.entries()) {
    assert.equal(currentRows(test), currentBefore[position], `Current shipment cursor differs for ${test.name}`);
    for (const mode of ['force_custom_plan', 'force_generic_plan']) {
      const afterPlan = currentPlan(test, mode);
      assert.ok(usesIndex(afterPlan, currentIndex), `Expected shipped-time index for ${test.name} with ${mode}`);
      if (mode === 'force_generic_plan') {
        console.log(`${test.name}: shared buffers ${sharedBuffers(currentBeforePlans[position])} → ${sharedBuffers(afterPlan)}`);
      }
    }
  }
  assert.ok(usesIndex(plan(checks[0], 'force_generic_plan')), 'Overdue still uses its partial index');
  console.log('PASS: current-period index preserves cursor results, including equal timestamps, in both workspaces');
} finally {
  docker('dropdb', ['--if-exists', database]);
}
