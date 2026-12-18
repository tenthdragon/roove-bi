// Exercise the deployed trigger wiring on an isolated PostgreSQL database.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

const database = 'line_parent_test_' + randomBytes(6).toString('hex');
const container = process.argv.includes('--ci') ? 'roove-access-requests-test' : 'supabase_db_roove-bi-local';
const docker = (command, args, input) => execFileSync('docker', [
  'exec', '-i', container, 'sh', '-c', 'export PGPASSWORD="$POSTGRES_PASSWORD"; exec "$@"',
  'line-test', command, '-U', 'supabase_admin', ...args,
], { input, encoding: 'utf8', timeout: 60000 });
const sql = text => docker('psql', ['-X', '-Atq', '-v', 'ON_ERROR_STOP=1', '-d', database], text).trim();
const read = file => readFileSync(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8');
const historical = read('175_generic_workspace_provisioning.sql');
const original = historical.slice(historical.indexOf('CREATE OR REPLACE FUNCTION public.enforce_workspace_parent_reference()'),
  historical.indexOf('CREATE OR REPLACE FUNCTION public.provision_workspace('));
const migration = read('20261214081351_scalev_order_line_parent_lookup.sql');
const rtsMigration = read('20261218065500_rts_order_parent_lookup.sql');
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const id = '9007199254740993';
const upsert = `INSERT INTO scalev_order_lines SELECT '${A}', ${id}, 'sku-' || n, 1 FROM generate_series(1,5) n
  ON CONFLICT (scalev_order_id, product_name) DO UPDATE SET workspace_id=excluded.workspace_id,
    scalev_order_id=excluded.scalev_order_id, quantity=scalev_order_lines.quantity + 1;`;
const signature = 'public.enforce_workspace_parent_reference()';
const metadata = () => sql(`SELECT oid,proowner,proacl,prosecdef,proconfig FROM pg_proc WHERE oid='${signature}'::regprocedure;`);
const check = () => {
  sql(`TRUNCATE scalev_order_lines, marketplace_intake_source_store_scopes;
    ${upsert}
    ${upsert}
    INSERT INTO scalev_order_lines VALUES ('${A}',NULL,'optional',1);
    INSERT INTO marketplace_intake_source_store_scopes VALUES ('${A}','001'), ('${A}', ' ');`);
  assert.equal(sql('SELECT count(*),sum(quantity) FROM scalev_order_lines WHERE scalev_order_id IS NOT NULL;'), '5|10');
  // Each exception block is a subtransaction. A rejected multi-row write must be atomic.
  const rejected = [
    [`INSERT INTO scalev_order_lines VALUES ('${A}', -9,'absent',1)`, 'scalev_order_lines parent -9 was not found'],
    [`INSERT INTO scalev_order_lines VALUES ('${A}',1,'first',1), ('${A}',2,'foreign',1)`],
    [`INSERT INTO scalev_order_lines VALUES (NULL,1,'null-workspace',1)`],
    [`UPDATE scalev_order_lines SET workspace_id='${B}' WHERE product_name='sku-1'`],
    [`UPDATE scalev_order_lines SET scalev_order_id=2 WHERE product_name='sku-2'`],
    [`INSERT INTO scalev_order_lines VALUES ('${B}',${id},'sku-1',9) ON CONFLICT (scalev_order_id,product_name) DO UPDATE SET quantity=9`],
    [`INSERT INTO marketplace_intake_source_store_scopes VALUES ('${B}', '001')`,
      'marketplace_intake_source_store_scopes workspace does not match its marketplace_intake_sources parent'],
    [`INSERT INTO marketplace_intake_source_store_scopes VALUES ('${A}', '1')`,
      'marketplace_intake_source_store_scopes parent 1 was not found'],
  ];
  for (const [statement, message = 'scalev_order_lines workspace does not match its scalev_orders parent'] of rejected) {
    sql(`DO $$ BEGIN
      ${statement};
      RAISE EXCEPTION 'unexpected success';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> '${message}' THEN RAISE; END IF;
    END $$;`);
  }
  assert.equal(sql('SELECT count(*),sum(quantity) FROM scalev_order_lines;'), '6|11');
};

docker('createdb', [database]);
try {
  sql(`CREATE TABLE scalev_orders(id bigint PRIMARY KEY, workspace_id uuid);
    CREATE TABLE warehouse_rts_verifications(
      workspace_id uuid, scalev_order_id integer NOT NULL UNIQUE REFERENCES scalev_orders(id), status text);
    CREATE TABLE scalev_order_lines(workspace_id uuid, scalev_order_id bigint, product_name text, quantity int,
      UNIQUE(scalev_order_id, product_name));
    CREATE TABLE marketplace_intake_sources(workspace_id uuid, source_key text);
    CREATE TABLE marketplace_intake_source_store_scopes(workspace_id uuid, source_key text, business_id bigint);
    INSERT INTO marketplace_intake_sources VALUES ('${A}', '001');
    INSERT INTO scalev_orders VALUES (1,'${A}'), (2,'${B}'), (${id},'${A}');
    ${original}
    REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC;
    ${read('188_serialize_scalev_order_line_writes.sql')}`);
  const before = metadata();
  check();
  const count = process.argv.includes('--benchmark') ? 460000 : 25000;
  // Put the target at the end of the heap, like a newly received order.
  sql(`TRUNCATE scalev_order_lines;
       DELETE FROM scalev_orders WHERE id=${id};
       INSERT INTO scalev_orders SELECT n+2,'${A}' FROM generate_series(1,${count}) n;
       INSERT INTO scalev_orders VALUES (${id},'${A}');
       ANALYZE scalev_orders;
       ${upsert}`);
  const measure = () => {
    const plan = JSON.parse(sql(`EXPLAIN (ANALYZE, FORMAT JSON) ${upsert}`))[0];
    const guard = plan.Triggers.find(t => t['Trigger Name'].startsWith('enforce_tenant_parent_'));
    assert.equal(guard.Calls, 10);
    return guard.Time;
  };
  const oldMs = measure();
  sql(migration);
  assert.equal(metadata(), before, 'function identity, owner, ACL and security must survive');
  const newMs = measure();
  check();
  const rtsOrder = count + 2;
  const insertRts = `INSERT INTO warehouse_rts_verifications VALUES ('${A}',${rtsOrder},'pending')
    ON CONFLICT (scalev_order_id) DO NOTHING`;
  const checkRts = () => {
    sql(`TRUNCATE warehouse_rts_verifications;
      ${insertRts};
      ${insertRts};
      UPDATE warehouse_rts_verifications SET workspace_id='${A}', scalev_order_id=${rtsOrder};`);
    const mismatch = 'warehouse_rts_verifications workspace does not match its scalev_orders parent';
    for (const [statement, message = mismatch] of [
      [`INSERT INTO warehouse_rts_verifications VALUES ('${A}',-1,'pending')`,
        'warehouse_rts_verifications parent -1 was not found'],
      [`INSERT INTO warehouse_rts_verifications VALUES ('${A}',1,'pending'), ('${A}',2,'pending')`],
      [`INSERT INTO warehouse_rts_verifications VALUES (NULL,1,'pending')`],
      [insertRts.replace(A, B)],
      [`UPDATE warehouse_rts_verifications SET workspace_id='${B}'`],
      [`UPDATE warehouse_rts_verifications SET scalev_order_id=2`],
    ]) {
      sql(`DO $$ BEGIN
        ${statement};
        RAISE EXCEPTION 'unexpected success';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> '${message}' THEN RAISE; END IF;
      END $$;`);
    }
    assert.equal(sql('SELECT * FROM warehouse_rts_verifications;'), `${A}|${rtsOrder}|pending`);
    const result = JSON.parse(sql(`EXPLAIN (ANALYZE, FORMAT JSON) ${insertRts};`))[0];
    const guard = result.Triggers.find(t => t['Trigger Name'].startsWith('enforce_tenant_parent_'));
    assert.equal(guard.Calls, 1);
    return guard.Time;
  };
  const beforeRts = checkRts();
  sql(rtsMigration);
  assert.equal(metadata(), before);
  const afterRts = checkRts();
  check();
  console.log(`PASS RTS parent before/after with ${count} filler orders: ${beforeRts} ms / ${afterRts} ms`);
  console.log(`PASS five-line upsert, 10 parent checks with ${count} filler orders: ${oldMs} ms before, ${newMs} ms after`);
  // Plan assertions use the actual new lookup and avoid a timing threshold on shared CI hosts.
  const lookup = rtsMigration.match(/SELECT o.workspace_id = NEW.workspace_id[\s\S]*?;/)[0]
    .replace('INTO v_workspace_matches', '').replace('NEW.workspace_id', '$1').replace('NEW.scalev_order_id', '$2');
  for (const mode of ['force_generic_plan', 'force_custom_plan']) {
    for (const [type, key] of [['bigint', id], ['integer', rtsOrder]]) {
      const plan = JSON.parse(sql(`SET plan_cache_mode=${mode};
      PREPARE guard(uuid,${type}) AS ${lookup}
      EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) EXECUTE guard('${A}',${key});`))[0].Plan;
      assert.equal(plan['Index Name'], 'scalev_orders_pkey');
      assert.match(plan['Index Cond'], /\bid = /);
      assert.equal(plan['Actual Rows'], 1);
    }
  }
  console.log('PASS primary-key lookup, tenant boundaries, legacy text references and permissions');
} finally {
  docker('dropdb', ['--if-exists', database]);
}
