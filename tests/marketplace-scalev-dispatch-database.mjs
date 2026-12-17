import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const name = 'marketplace-test-' + randomUUID();
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' });
const args = ['exec', name, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atq', '-c'];
const sql = query => docker(...args, query).trim();
const migration = readFileSync(new URL('../supabase/migrations/20261217150500_marketplace_scalev_dispatch.sql', import.meta.url), 'utf8');
const a = randomUUID();
const b = randomUUID();
const asService = query => 'set role service_role; ' + query;
const claim = (batch, externalId, workspace = a, source = 'shop', date = '2026-12-17') => asService(`
  select claim_marketplace_scalev_dispatch('${workspace}',${batch},1,'${source}',
    '${JSON.stringify({ shipmentDate: date, includeWarehouseStatuses: ['scheduled'], createType: 'regular',
      rows: externalId.map(id => ({ external_id: id })) })}', 'csv')`);
const finish = (id, ok, workspace = a) => asService(`select finish_marketplace_scalev_dispatch('${workspace}',1,'${id}',${ok},'{}')`);
const rejects = query => assert.throws(() => execFileSync('docker', [...args, query], { stdio: 'pipe' }));

docker('run','-d','--rm','--network','none','--name',name,'-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:17');
try {
  docker('exec', name, 'sh','-c','for n in $(seq 1 40); do pg_isready -h 127.0.0.1 -U postgres >/dev/null && exit 0; sleep 1; done; exit 1');
  sql(`create role service_role bypassrls; create role anon; create role authenticated;
    create table marketplace_intake_batches(
      id bigint primary key, workspace_id uuid, business_id integer default 1, source_key text default 'shop',
      scalev_projection_snapshot jsonb default '{}', scalev_projection_generated_at timestamptz,
      scalev_projection_csv text, scalev_last_send_at timestamptz, scalev_last_send_shipment_date date,
      scalev_last_send_status text check (scalev_last_send_status in ('success','failed')),
      scalev_last_send_row_count int, scalev_last_send_error text, scalev_last_response jsonb, scalev_last_send_mode text);
    create table marketplace_intake_orders(id bigint primary key, workspace_id uuid, batch_id bigint,
      external_order_id text, shipment_date date default '2026-12-17', warehouse_status text default 'scheduled', line_count int default 1);
    grant select, update on marketplace_intake_batches, marketplace_intake_orders to service_role;
    insert into marketplace_intake_batches(id,workspace_id) values
      (1,'${a}'),(2,'${a}'),(3,'${b}'),(4,'${a}'),(5,'${a}');
    update marketplace_intake_batches set scalev_last_send_status='failed' where id=4;
    insert into marketplace_intake_orders(id,workspace_id,batch_id,external_order_id) values
      (11,'${a}',1,'A'),(12,'${a}',1,'B'),(21,'${a}',2,'B'),(22,'${a}',2,'C'),
      (31,'${b}',3,'A'),(41,'${a}',4,'OLD'),(51,'${a}',5,'OLD'),(52,'${a}',5,'NEW');
    ${migration}`);
  for (const role of ['anon','authenticated']) {
    rejects(`set role ${role}; select * from marketplace_scalev_dispatch`);
    rejects(claim(1,['A','B']).replace('service_role',role));
    rejects(`set role ${role}; select marketplace_scalev_dispatch_states('${a}',array[11]::bigint[])`);
    rejects(finish(randomUUID(),true).replace('service_role',role));
  }
  rejects(asService('delete from marketplace_scalev_dispatch'));
  rejects(claim(1,['A','B'],b));
  rejects(claim(1,['A','B'],a,'wrong'));
  rejects(claim(1,['A']));
  rejects(claim(1,['A','B'],a,'shop','2026-12-18'));
  sql('update marketplace_intake_orders set line_count=2 where id=11');
  rejects(claim(1,['A','B']));
  sql('update marketplace_intake_orders set line_count=1 where id=11');
  assert.equal(sql('select count(*) from marketplace_scalev_dispatch'),'0');
  const results = await Promise.allSettled(Array.from({length: 5}, () =>
    promisify(execFile)('docker',[...args,claim(1,['A','B'])])));
  const receipts = results.filter(x => x.status === 'fulfilled');
  assert.equal(receipts.length,1,results.find(x => x.status === 'rejected')?.reason?.message);
  const attempt = receipts[0].value.stdout.trim();
  assert.equal(sql('select count(*) from marketplace_scalev_dispatch'),'2');
  rejects(claim(1,['A','B']));
  rejects(claim(2,['B','C']));
  rejects(finish(attempt,true,b));
  assert.equal(sql(finish(attempt,false)),'t');
  rejects(finish(attempt,true));
  rejects(claim(1,['A','B']));
  assert.equal(sql('select count(*) from marketplace_scalev_dispatch'),'2');
  sql(claim(2,['C']));
  sql('update marketplace_intake_orders set line_count=2 where id=31');
  rejects(claim(3,['A'],b));
  sql(claim(3,['A',''],b));
  assert.equal(sql("select count(*) from marketplace_scalev_dispatch where workspace_id='"+b+"'"),'1');
  rejects(claim(4,['OLD']));
  rejects(claim(5,['OLD','NEW']));
  sql(claim(5,['NEW']));
  sql(`insert into marketplace_intake_orders(id,workspace_id,batch_id,external_order_id)
    values (13,'${a}',1,'D')`);
  const next = sql(claim(1,['D']));
  assert.equal(sql(finish(next,true)),'t');
  rejects(claim(1,['D']));
  const states = JSON.parse(sql(asService(`select marketplace_scalev_dispatch_states('${a}',array[11,13,21,31,41,51]::bigint[])`)));
  assert.deepEqual(states, {11:'uncertain',13:'accepted',21:'uncertain',41:'legacy',51:'legacy'});
  console.log('PASS: 5 competing connections, overlap, disjoint orders, stale scope, legacy, receipt ownership, role and workspace isolation');
} finally {
  docker('stop','--time','2',name);
}
