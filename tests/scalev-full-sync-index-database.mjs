import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const database = 'scalev_cursor_test_' + randomBytes(6).toString('hex');
const container = process.argv.includes('--ci') ? 'roove-access-requests-test' : 'supabase_db_roove-bi-local';
const docker = (command, args, input) => execFileSync('docker', [
  'exec', '-i', container, 'sh', '-c', 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec "$@"',
  'cursor-test', command, '-U', 'supabase_admin', ...args,
], { input, encoding: 'utf8', timeout: 60000 });
const sql = text => docker('psql', ['-X', '-Atq', '-v', 'ON_ERROR_STOP=1', '-d', database], text).trim();
const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const migration = read('supabase/migrations/20261218070000_scalev_full_sync_cursor.sql');
const index = 'idx_scalev_orders_workspace_full_sync_id';
const runner = read('lib/scalev-sync-selection.ts');
const statuses = runner.match(/let query = svc\s*\.from\('scalev_orders'\)[\s\S]*?\.in\('status', \[([^\]]+)\]/)[1];
assert.ok(migration.includes('WHERE status IN (' + statuses + ');'));
const a = '00000000-0000-4000-8000-000000000001';
const b = '00000000-0000-4000-8000-000000000002';
const size = process.argv.includes('--benchmark') ? 460000 : 145000;
const pages = [
  [a, null, 101], [a, 57871, 101], [a, size - 12, 251],
  [a, size, 101], [b, 57871, 101], [b, null, 101],
];
// PostgREST binds the status list, cursor, limit and offset. A forced generic
// plan cannot assume the predicate, so assert parity there and test actual
// index usage with custom plans and repeated executions under the default.
const prepare = (cursor, mode) => `SET plan_cache_mode=${mode};
  PREPARE page(uuid,text[],bigint,bigint,bigint) AS
  SELECT id,status,raw_data FROM public.scalev_orders
  WHERE workspace_id=$1 AND status=ANY($2) ${cursor === null ? '' : 'AND id>$3'}
  ORDER BY id LIMIT $4 OFFSET $5;`;
const args = ([tenant, cursor, limit]) => `('${tenant}',ARRAY[${statuses}],${cursor ?? 'NULL'},${limit},0)`;
const rows = (page, mode) => sql(`${prepare(page[1], mode)} EXECUTE page${args(page)};`);
const plan = (page, mode) => {
  const warmup = mode === 'auto' ? pages.slice(1, 5).map(p =>
    `EXPLAIN EXECUTE page${args(p)};`).join('\n').repeat(2) : '';
  const out = sql(`${prepare(page[1], mode)}
    ${warmup}
    SELECT 'PLAN_START';
    EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) EXECUTE page${args(page)};`);
  return JSON.parse(out.split('PLAN_START')[1])[0];
};
const buffers = p => p.Plan['Shared Hit Blocks'] + p.Plan['Shared Read Blocks'];
docker('createdb', [database]);
try {
  sql(`CREATE TABLE scalev_orders(id bigint PRIMARY KEY, workspace_id uuid, status text, raw_data jsonb);
    INSERT INTO scalev_orders
    SELECT n, CASE WHEN n % 17=0 THEN '${b}' ELSE '${a}' END::uuid,
      CASE WHEN n<=57871 AND n%9=1 OR n>${size}-180 OR n IN (57871,57875)
        THEN (ARRAY[${statuses}])[n%7+1] ELSE 'completed' END, jsonb_build_object('n',n)
      FROM generate_series(1,${size}) n;
    CREATE INDEX ON scalev_orders(status);
    ANALYZE scalev_orders;`);
  const expected = pages.map(p => rows(p, 'force_custom_plan'));
  assert.equal(expected[1].split('\n').length, 101);
  assert.equal(expected[3], '');
  const before = plan(pages[1], 'force_custom_plan');
  sql(migration);
  assert.equal(sql(`SELECT indisvalid AND indisready FROM pg_index WHERE indexrelid='public.${index}'::regclass;`), 't');
  for (const [i, page] of pages.entries()) {
    for (const mode of ['force_custom_plan','auto','force_generic_plan']) {
      assert.equal(rows(page, mode), expected[i]);
      if (mode === 'force_generic_plan') continue;
      const after = plan(page, mode);
      // A tail cursor can already use the primary key in a handful of reads.
      if (page[1] === 57871) {
        assert.equal(after.Plan.Plans[0]['Index Name'], index, mode + ' page ' + i);
      } else {
        assert.ok(buffers(after) < 500, mode + ' page ' + i);
      }
      if (i === 1) {
        console.log(`${mode}: sparse page ${buffers(before)} -> ${buffers(after)} buffers, ${before['Execution Time']} -> ${after['Execution Time']} ms`);
        assert.ok(buffers(after) < buffers(before) / 4);
      }
    }
  }
  sql(`UPDATE scalev_orders SET status='shipped' WHERE id=57875;
    UPDATE scalev_orders SET status='paid' WHERE id=57876;`);
  assert.match(rows(pages[1], 'auto'), /^57876\|paid\|/);
  sql(`DROP INDEX CONCURRENTLY public.${index};`);
  assert.match(rows(pages[1], 'auto'), /^57876\|paid\|/);
  console.log('PASS first, sparse, tail and exhausted pages, tenant isolation, status changes and rollback');
} finally {
  docker('dropdb', ['--if-exists', database]);
}
