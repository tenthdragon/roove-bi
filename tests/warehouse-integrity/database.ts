import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { PostgrestClient } from '@supabase/postgrest-js';
import { warehouseHarness, WORKSPACE, OTHER_WORKSPACE } from '../helpers/warehouse-actions-harness';

const docker = (args: string[], input?: string) =>
  execFileSync('docker', args, { input, encoding: 'utf8', timeout: 30000 }).trim();
const file = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
export const WEB = '00000000-0000-4000-8000-000000000011';
export const TELEGRAM = '00000000-0000-4000-8000-000000000012';
let db = '', api = '', origin = '';
export function sql(query: string) {
  assert.match(db, /^[a-f0-9]{64}$/);
  return docker(['exec', '-i', db, 'psql', '-XAtq', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1',
    '-v', 'a=' + WORKSPACE, '-v', 'b=' + OTHER_WORKSPACE], query);
}

async function ready(check: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await check().catch(() => false)) return;
    await delay(250);
  }
  assert.fail('Disposable Warehouse fixture did not become ready');
}

export function installMigration(filename: string, signature: string) {
  assert.match(filename, /^\d+_warehouse_[a-z_]+\.sql$/);
  assert.match(signature, /^warehouse_[a-z_]+\([a-z0-9,]+\)$/);
  sql(file('../../supabase/migrations/' + filename));
  for (const role of ['anon', 'authenticated', 'service_role']) {
    assert.equal(sql(`SELECT has_function_privilege('${role}','public.${signature}','EXECUTE')`),
      role === 'service_role' ? 't' : 'f');
  }
}

export function startDatabase(install: () => void) {
  before(async () => {
    // PostgreSQL only listens inside the shared container network namespace.
    // The only published port is an ephemeral loopback port for the test API.
    db = docker(['run', '-d', '--rm', '--pull=never', '-p', '127.0.0.1::3000',
      '-e', 'POSTGRES_PASSWORD=' + randomBytes(24).toString('hex'), 'postgres:17',
      '-c', 'listen_addresses=127.0.0.1']);
    await ready(async () => docker(['exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']) !== '');
    const migration = file('../../supabase/migrations/20261214120408_warehouse_fifo_running_balance.sql');
    const trigger = migration.split('-- Keep the legacy invoker')[0];
    assert.ok(trigger.includes('EXECUTE FUNCTION public.warehouse_set_running_balance()') && !trigger.includes('warehouse_deduct_fifo('));
    const password = randomBytes(24).toString('hex');
    sql(file('schema.sql') + '\n' + trigger + "\nALTER ROLE warehouse_test PASSWORD '" + password + "';");
    install();
    api = docker(['run', '-d', '--rm', '--pull=never', '--network=container:' + db,
      '-e', 'PGRST_DB_URI=postgres://warehouse_test:' + password + '@127.0.0.1/postgres',
      '-e', 'PGRST_DB_ANON_ROLE=warehouse_test', 'public.ecr.aws/supabase/postgrest:v14.3']);
    const address = docker(['port', db, '3000/tcp']);
    assert.match(address, /^127\.0\.0\.1:\d+$/);
    origin = 'http://' + address;
    await ready(async () => (await fetch(origin + '/profiles', {signal: AbortSignal.timeout(1500)})).ok);
  });
}

after(() => {
  try { if (api) docker(['stop', '-t', '2', api]); }
  finally { if (db) docker(['stop', '-t', '2', db]); }
});
beforeEach(() => { sql(file('seed.sql')); });

export function fixture() {
  const h = warehouseHarness();
  const rest = new PostgrestClient(origin);
  h.control.userId = WEB;
  Object.assign(h.client, {from: rest.from.bind(rest), rpc: rest.rpc.bind(rest)});
  return h;
}

// Fail a specific database write while allowing earlier HTTP requests to commit.
export function failWrite(table: string, condition = 'true') {
  assert.match(table, /^warehouse_[a-z_]+$/);
  sql(`CREATE FUNCTION stop_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'injected write failure'; END $$;
    CREATE TRIGGER stop_write BEFORE INSERT OR UPDATE ON ${table}
    FOR EACH ROW WHEN (${condition}) EXECUTE FUNCTION stop_write();`);
  return () => sql(`DROP TRIGGER stop_write ON ${table}; DROP FUNCTION stop_write();`);
}

// Hold the status row, not the reads. Both callers can read the original
// request before the first status update commits.
export async function overlap<T, U = T>(table: string, first: () => Promise<T>, second: () => Promise<U>) {
  assert.match(table, /^(?:workspaces|warehouse_[a-z_]+)$/);
  return withBlockedRequests(`SELECT 1 FROM ${table} FOR UPDATE`, 2, () => Promise.allSettled([first(), second()]));
}

export function duringBatchReceipt(approve: () => Promise<unknown>) {
  return withBlockedRequests('UPDATE warehouse_batches SET is_active=true, current_qty=current_qty+1 WHERE id=1',
    1, () => Promise.allSettled([approve()]));
}

async function withBlockedRequests<T>(statement: string, waiters: number, run: () => Promise<T>) {
  const lock = spawn('docker', ['exec','-i',db,'psql','-XAtq','-U','postgres','-v','ON_ERROR_STOP=1']);
  const closed = once(lock, 'close');
  let output = '';
  lock.stdout.on('data', chunk => { output += chunk; });
  try {
    lock.stdin.write(`BEGIN; SET idle_in_transaction_session_timeout='25s'; ${statement}; SELECT 'locked';\n`);
    await ready(async () => output.includes('locked'));
    const pending = run();
    await ready(async () => Number(sql("SELECT count(*) FROM pg_stat_activity WHERE usename='warehouse_test' AND wait_event_type='Lock'")) >= waiters);
    lock.stdin.end('COMMIT;\n');
    return await pending;
  } finally {
    if (lock.stdin.writable) lock.stdin.end('ROLLBACK;\n');
    await closed;
  }
}

export function state() {
  assert.equal(sql(`SELECT count(*) FROM warehouse_stock_ledger
    WHERE workspace_id <> :'a' AND reference_type <> 'manual'`), '0');
  return JSON.parse(sql(`SELECT json_build_object(
    'batches', (SELECT json_agg(current_qty ORDER BY id) FROM warehouse_batches),
    'ledger', (SELECT coalesce(json_agg(json_build_array(warehouse_product_id,quantity,created_by) ORDER BY id),'[]')
      FROM warehouse_stock_ledger WHERE reference_type <> 'manual'),
    'request', (SELECT json_build_array(status,approved_by,applied_by) FROM warehouse_stock_reclass_requests),
    'return', (SELECT json_build_array(status,reviewed_by) FROM warehouse_rts_verifications),
    'received', (SELECT restock_qty FROM warehouse_rts_verification_items)
  )`));
}
