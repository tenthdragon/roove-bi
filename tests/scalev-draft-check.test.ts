import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const workspaceId = '11111111-1111-4111-8111-111111111111';
const old = '2026-01-01T12:00:00Z';
const now = Date.parse('2026-12-18T02:00:00Z');
const order = { id: 1, order_id: 'TEST001', status: 'draft', scalev_id: null,
  business_code: 'ONE', created_at: old, draft_time: old, synced_at: old };
const business = { id: 5, updated_at: old, business_code: 'ONE', api_key: 'test', scalev_business_uid: 'one' };
const businesses = [business, { ...business, business_code: 'TWO', api_key: 'other', scalev_business_uid: 'two' }];
const miss = (id: string) => ({ order_id: id, business_code: 'ONE', error: 'Order not found in Scalev (404)' });
const history = [[miss(order.order_id)], [miss(order.order_id)]];
const identity = { data: { business: { unique_id: 'one' } } };
const found = { id: 'remote-id', order_id: order.order_id, status: 'draft' };
const page = (data: unknown[], has_next = false) => ({ data, has_next });

function stub(path: string, exports: object) {
  require.cache[require.resolve(path)] = { exports } as NodeModule;
}
let remote: (key: string, url: string, init: RequestInit) => Promise<Response>;
let service: object;
stub('../lib/scalev-request-budget', { scalevFetch: (k: string, u: string, i: RequestInit) => remote(k,u,i) });
stub('../lib/service-supabase', { createServiceSupabase: () => service });
const { createDraftChecker } = require('../lib/scalev-draft-check') as typeof import('../lib/scalev-draft-check');
const { runScalevSync, scalevSyncStatus } = require('../lib/scalev-sync-runner') as typeof import('../lib/scalev-sync-runner');

test('Only inactive drafts with two exact misses in the same business enter review', async () => {
  const fail = async () => assert.fail('unexpected lookup');
  const check = createDraftChecker(workspaceId, history, businesses, now, fail);
  for (const changes of [
    { status: 'pending' }, { business_code: 'TWO' }, { order_id: 'OTHER' },
    { synced_at: new Date(now).toISOString() }, { created_at: 'bad' }, { draft_time: new Date(now).toISOString() },
    ...['pending_time','paid_time','confirmed_time','shipped_time','completed_time','canceled_time'].map(key => ({ [key]: old })),
  ]) assert.equal(await check({ ...order, ...changes }), null);
  for (const h of [[],history.slice(0,1), [history[0],[{ ...miss(order.order_id), error: 'Timeout 404' }]]]) {
    assert.equal(await createDraftChecker(workspaceId,h,businesses,now,fail)(order),null);
  }
});

test('A result must be unique, complete and still draft. Never try another business or trust changed status', async () => {
  const cases = [
    [page([found]),'confirmed_draft'],[page([]),'not_found'],[page([found],true),'ambiguous'],
    [page([found,found]),'ambiguous'],[page([{ ...found, order_id: 'wrong' }]),'ambiguous'],
    [page([{ ...found, id: null }]),'ambiguous'],[page([{ ...found, status:'shipped' }]),'changed_status'],
    [page([{ ...found, status:null }]),'lookup_failed'],[{ data: [found] },'lookup_failed'],
  ] as const;
  for (const [response,expected] of cases) {
    const paths: string[] = [];
    const check = createDraftChecker(workspaceId,history,businesses,now,async (key,path) => {
      assert.equal(key,'test');
      paths.push(path);
      return path === 'business-users/me' ? identity : response;
    });
    const result = await check({ ...order, draft_time:null });
    assert.equal(result?.draft_resolution,expected);
    assert.equal(paths.length,2);
    assert.equal(new URL('https://example.org/' + paths[1]).searchParams.get('order_id'),order.order_id);
    assert.ok(!JSON.stringify(result).includes('remote-id'));
  }
});

test('Invalid credentials, ambiguous business configuration and transient API failure fail closed', async () => {
  const paths: string[] = [];
  for (const list of [[],[business,business],businesses]) {
    const check = createDraftChecker(workspaceId,history,list,now,async (_,path) => {
      paths.push(path);
      return { business:{unique_id:'two'} };
    });
    assert.equal((await check(order))?.draft_resolution,'business_mismatch');
  }
  assert.deepEqual(paths,['business-users/me']);
  const failed = await createDraftChecker(workspaceId,history,businesses,now,async () => {throw Error('sensitive');})(order);
  assert.equal(failed?.draft_resolution,'lookup_failed');
  assert.ok(!JSON.stringify(failed).includes('sensitive'));
});

test('Cache expires from the original check and cannot be reused across changed snapshots or workspaces', async () => {
  for (const data of [[found],[]]) {
    let calls=0;
    const read = async (_:string,path:string) => {calls++;return path==='business-users/me' ? identity : page(data);};
    const first = (await createDraftChecker(workspaceId,history,businesses,now,read)(order))!;
    const check = createDraftChecker(workspaceId,[[first]],businesses,now+3600000,read);
    const second = (await check(order))!;
    assert.equal(second.reused,true);
    assert.equal(second.checked_at,first.checked_at);
    assert.equal(await check({ ...order, id: 2 }),null);
    assert.equal(await check({ ...order, scalev_id:'42' }),null);
    assert.equal(await createDraftChecker('other',[[first]],businesses,now,read)(order),null);
    assert.equal(calls,2);
    assert.equal((await createDraftChecker(workspaceId,[[second]],businesses,now+86400000,read)(order))?.reused,false);
    assert.equal(calls,4);
  }
});

test('replacing or editing business configuration invalidates cached draft results', async () => {
  for (const data of [[found], []]) {
    const first = (await createDraftChecker(workspaceId,history,businesses,now,async (_,path) =>
      path === 'business-users/me' ? identity : page(data))(order))!;
    for (const update of [{ id: 7 }, { updated_at: new Date(now).toISOString(), api_key: 'changed' }]) {
      const check = createDraftChecker(workspaceId, [[first]], [{ ...business, ...update }], now + 1,
        async () => assert.fail('fresh v2 history is required'));
      assert.equal(await check(order), null);
    }
  }
});

test('Cron page continues past 404s and holds anomalies without calling order writes or warehouse RPCs', async () => {
  const orders = [order,{ ...order, id: 2, order_id: 'TEST002', scalev_id: '199' },
    { ...order, id: 3, order_id: 'TEST003' }];
  const events: string[] = [];
  const updates: Record<string, unknown>[] = [];
  const entries = orders.map(o=>miss(o.order_id));
  const rows: Record<string, unknown[]> = {
    scalev_webhook_businesses:businesses,tax_rates:[],scalev_store_channels:[],
    scalev_orders:orders,sync_jobs:[1,2].map(()=>({result_summary:{ details:entries }})),
  };
  let historyUnavailable = false;
  service = {from(table:string) {
    const builder = {
      select(){return builder;},
      eq(key:string,value:unknown){events.push(table+':'+key+'='+value);return builder;},
      is(key:string,value:unknown){events.push(table+':'+key+'='+value);return builder;},
      not(){return builder;},gt(){return builder;},gte(){return builder;},order(){return builder;},
      in(){return builder;}, limit(){return builder;},
      insert(){events.push('insert:'+table);return builder;},
      update(v:Record<string,unknown>){events.push('update:'+table);updates.push(v);return builder;},
      maybeSingle(){return {data:{id:'job'}};},
      single(){return {data:{id:7}};},
      then(resolve:(r:object)=>void){resolve({data:rows[table]||[],error:table==='sync_jobs' && historyUnavailable ? {message:'timeout'} : null});},
    };
    return builder;
  }};
  remote=async(key,url,init)=>{
    assert.equal(key,'test');
    assert.equal(init.method,'GET');
    const path=new URL(url);
    events.push(path.pathname);
    if(path.pathname==='/v3/business-users/me')return Response.json(identity);
    return Response.json(page(path.searchParams.get('order_id')===order.order_id?[found]:[]));
  };
  const result=await runScalevSync({workspaceId,syncMode:'full',startAfterId:0,maxPendingOrders:2,checkHistoricalDrafts:true});
  assert.ok(events.includes('sync_jobs:workspace_id='+workspaceId));
  assert.ok(events.includes('sync_jobs:mode=cron'));
  assert.ok(events.includes('sync_jobs:payload->>after_id=null'));
  assert.equal(events.filter(x=>x==='/v3/business-users/me').length,1);
  assert.deepEqual(events.filter(x=>x.includes('insert:')||x.includes('update:')),['insert:scalev_sync_log','update:scalev_sync_log']);
  assert.equal(result.has_more,true);
  assert.equal(result.next_after_id,2);
  assert.equal(result.orders_updated,0);
  assert.equal(result.orders_still_pending,1);
  assert.equal(result.drafts_for_review,1);
  assert.equal(result.orders_errored,0);
  assert.equal(updates[0].status,'partial');
  assert.equal(scalevSyncStatus(0,0,1),'partial');
  assert.equal(scalevSyncStatus(0,1,0),'failed');
  assert.equal(scalevSyncStatus(1,0,0),'success');

  assert.match(String(updates[0].error_message), /tidak ditemukan 1/);
  const cron = () => runScalevSync({workspaceId,syncMode:'full',maxPendingOrders:2,checkHistoricalDrafts:true});
  const setHistory = (details: unknown[]) => { rows.sync_jobs = [{result_summary:{details}}]; };
  setHistory(result.details);
  events.length = 0;
  rows.scalev_webhook_businesses = [businesses[1]];
  const disabled = await cron();
  assert.equal(disabled.drafts_for_review,2);
  assert.match(String(updates.at(-1)?.error_message), /bisnis tidak cocok 2/);
  assert.ok(!events.some(e => e.includes('/v') || e==='update:scalev_orders'));

  rows.scalev_webhook_businesses = businesses;
  rows.sync_jobs = [1,2].map(()=>({result_summary:{ details:entries }}));
  remote = async (key,url) => {
    assert.equal(key, 'test');
    events.push(new URL(url).pathname);
    return new Response('denied',{status:403});
  };
  const failed = await cron();
  assert.equal(failed.orders_errored,2);
  assert.ok(failed.details.every(d=>d.draft_resolution==='lookup_failed'));
  setHistory(failed.details);
  const failedPage = rows.sync_jobs;
  for (const [reason, previous] of [
    ['v3 failure', failedPage], ['history outage', failedPage], ['empty history', []],
    ['one miss', [{result_summary:{details:entries}}]],
    ['shifted page', [{result_summary:{details:[miss('OTHER')]}}]],
  ] as const) {
    rows.sync_jobs = [...previous];
    historyUnavailable = reason === 'history outage';
    events.length=0;
    remote = async (key,url) => {
      assert.equal(key,'test');
      const path = new URL(url).pathname;
      events.push(path);
      const changed = path.endsWith('/199');
      return Response.json({code:200,data:{order_id:changed?'TEST002':'TEST001',status:changed?'shipped':'draft'}});
    };
    const recovered = await cron();
    assert.equal(recovered.orders_errored,0);
    assert.equal(recovered.orders_still_pending,1);
    assert.equal(recovered.drafts_for_review,1);
    assert.match(String(updates.at(-1)?.error_message), /status berubah 1/);
    assert.ok(events.includes('/v2/order/TEST001') && events.includes('/v2/order/199'));
    assert.ok(!events.some(e=>e.includes('/v3/')||e==='update:scalev_orders'));
  }
  historyUnavailable=false;
  events.length=0;
  remote=async (_key,url)=> Response.json({code:200,data:new URL(url).pathname.endsWith('/199')
    ? {...found,order_id:'TEST002',business:{unique_id:'two'}} : {...found,order_id:'wrong'}});
  const unsafe = await cron();
  assert.equal(unsafe.drafts_for_review,2);
  assert.deepEqual(unsafe.details.map(d=>d.draft_resolution).sort(),['ambiguous','business_mismatch']);
  assert.ok(!events.includes('update:scalev_orders'));

  rows.scalev_webhook_businesses = [{...business,scalev_business_uid:null},businesses[1]];
  rows.sync_jobs = [1,2].map(()=>({result_summary:{details:entries}}));
  events.length = 0;
  remote = async (key,url) => {
    assert.equal(key, 'test');
    const path = new URL(url).pathname;
    events.push(path);
    return Response.json({code:200,data:{...found,order_id:path.endsWith('/199')?'TEST002':'TEST001'}});
  };
  const legacy = await cron();
  assert.equal(legacy.orders_still_pending,2);
  assert.equal(legacy.orders_errored,0);
  assert.ok(events.includes('/v2/order/TEST001') && events.includes('/v2/order/199'));
  assert.ok(!events.some(e=>e.includes('/v3/')||e==='update:scalev_orders'));
  rows.scalev_webhook_businesses = businesses;

  // A manual run must use the existing v2 path. V3-only metadata and lookup
  // policy must not cause any change to manual sync or its error counters.
  events.length=0;
  remote = async (_key,url) => {
    events.push(new URL(url).pathname);
    return new Response('missing',{status:404});
  };
  const manual = await runScalevSync({workspaceId,syncMode:'full',maxPendingOrders:2});
  assert.equal(manual.orders_errored,2);
  assert.equal(manual.drafts_for_review,0);
  assert.ok(!events.some(e=>e.startsWith('sync_jobs:')||e.includes('/v3/')));
  assert.ok(events.includes('/v2/order/TEST001') && events.includes('/v2/order/199'));
  const { executeSyncJob } = require('../lib/sync-job-runners') as typeof import('../lib/sync-job-runners');
  for (const mode of [undefined, '', 'full']) {
    events.length = 0;
    rows.sync_jobs = [];
    const payload = mode === undefined ? {} : { mode };
    const job = { id: 'job', locked_by: 'test', attempt_count: 1, job_name: 'scalev_sync', mode: 'cron', payload, workspace_id: workspaceId };
    await executeSyncJob(job as import('../lib/sync-jobs').SyncJobRecord);
    assert.ok(events.includes('sync_jobs:workspace_id=' + workspaceId));
    assert.ok(!events.includes('update:scalev_orders'));
  }
});


test('Missing or ambiguous owners stay held even after history expires or a cursor shifts', async () => {
  const fail = async () => assert.fail('no calls');
  for (const list of [[], [business,business]]) {
    const check = createDraftChecker(workspaceId, [], list, now, fail);
    assert.equal((await check(order))?.draft_resolution, 'business_mismatch');
    assert.equal(await check({...order, status: 'paid'}), null);
    assert.equal(await check({...order, created_at: new Date(now).toISOString()}), null);
  }
  const check = createDraftChecker(workspaceId, [], businesses, now, fail);
  assert.equal((await check({...order,business_code:null}))?.draft_resolution,'business_mismatch');
  assert.equal(await check(order),null);
});

test('An active v2-only account can still check its own drafts but never sends v3 requests', async () => {
  const list = [{...business,scalev_business_uid:null}];
  const fail = async () => assert.fail('no v3 calls');
  assert.equal(await createDraftChecker(workspaceId, [], list, now, fail)(order), null);
  assert.equal(await createDraftChecker(workspaceId, history, list, now, fail)(order), null);
});

test('A conflicting source business cannot become a confirmed draft', async () => {
  const check = createDraftChecker(workspaceId,history,businesses,now,async (_,path) =>
    path === 'business-users/me' ? identity : page([found]));
  for (const raw_data of [{business_name:'Other'}, {business:{unique_id:'two'}}]) {
    assert.equal((await check({...order,raw_data}))?.draft_resolution,'business_mismatch');
  }
});

test('A changed remote status stays under review and is not cached', async () => {
  const first = await createDraftChecker(workspaceId,history,businesses,now,async (_,path) =>
    path === 'business-users/me' ? identity : page([{...found, status: 'completed'}]))(order);
  assert.equal(first?.draft_resolution, 'changed_status');
  const second = await createDraftChecker(workspaceId,[[first!]],businesses,now+1,async (_,path) =>
    path === 'business-users/me' ? identity : page([found]))(order);
  assert.equal(second?.reused, false);
  assert.equal(second?.draft_resolution, 'confirmed_draft');
});
