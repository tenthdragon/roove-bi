-- Reserve every external order before the HTTP boundary. A missing receipt
-- never expires automatically. Only the service backend can call these RPCs.
create table public.marketplace_scalev_dispatch (
  workspace_id uuid not null,
  business_id integer not null,
  external_id text not null check (external_id <> '' and external_id = btrim(external_id)),
  batch_id bigint not null,
  attempt_id uuid not null,
  outcome text not null default 'pending' check (outcome in ('pending','accepted','uncertain')),
  reserved_at timestamptz not null default now(),
  finished_at timestamptz,
  primary key (workspace_id, business_id, external_id)
);
create index marketplace_scalev_dispatch_attempt_idx
  on public.marketplace_scalev_dispatch (workspace_id, batch_id, attempt_id);
alter table public.marketplace_scalev_dispatch enable row level security;
revoke all on public.marketplace_scalev_dispatch from public, anon, authenticated, service_role;
grant select, insert, update on public.marketplace_scalev_dispatch to service_role;

-- Only the latest projection exists for legacy sends. All their members
-- remain on hold until an operator can establish the historical outcome.
create function public.marketplace_scalev_dispatch_states(p_workspace uuid, p_order_ids bigint[])
returns jsonb language sql stable security invoker set search_path = '' as $$
  with selected as (
    select o.id, b.business_id, o.external_order_id
    from public.marketplace_intake_orders o join public.marketplace_intake_batches b
      on b.id = o.batch_id and b.workspace_id = o.workspace_id
    where o.workspace_id = p_workspace and o.id = any(p_order_ids)
  ), legacy as (
    select distinct b.business_id, o.external_order_id
    from public.marketplace_intake_orders o join public.marketplace_intake_batches b
      on b.id = o.batch_id and b.workspace_id = o.workspace_id
    join selected s on s.business_id = b.business_id and s.external_order_id = o.external_order_id
    where b.workspace_id = p_workspace
      and (b.scalev_last_send_status is not null or b.scalev_last_send_at is not null
        or b.scalev_projection_generated_at is not null or b.scalev_projection_csv is not null
        or b.scalev_projection_snapshot <> '{}'::jsonb)
      and not exists (
        select 1 from public.marketplace_scalev_dispatch d
        where d.workspace_id = b.workspace_id and d.batch_id = b.id
          and d.attempt_id::text = b.scalev_projection_snapshot->>'dispatchId'
      )
  )
  select coalesce(jsonb_object_agg(s.id, coalesce(d.outcome,
    case when l.external_order_id is not null then 'legacy' else 'available' end)), '{}'::jsonb)
  from selected s left join legacy l using (business_id, external_order_id)
  left join public.marketplace_scalev_dispatch d on d.workspace_id = p_workspace
    and d.business_id = s.business_id and d.external_id = s.external_order_id;
$$;

create function public.claim_marketplace_scalev_dispatch(
  p_workspace uuid, p_batch bigint, p_business integer, p_source text,
  p_snapshot jsonb, p_csv text
) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  v_attempt uuid := gen_random_uuid();
  v_date date := (p_snapshot->>'shipmentDate')::date;
  v_ids text[];
  v_expected text[];
  v_count integer;
  v_orders bigint[];
  v_states jsonb;
  v_batch public.marketplace_intake_batches%rowtype;
begin
  select * into strict v_batch from public.marketplace_intake_batches
    where workspace_id = p_workspace and id = p_batch and business_id = p_business
      and source_key = p_source for update;

  select array_agg(id order by id) into v_ids
  from (select btrim(r->>'external_id') as id from jsonb_array_elements(p_snapshot->'rows') r) items
  where id <> '';

  -- Lock matching orders and require the CSV to cover every eligible row.
  select array_agg(id) into v_orders from (
    select id from public.marketplace_intake_orders
    where workspace_id = p_workspace and batch_id = p_batch
      and (v_date is null or shipment_date = v_date)
      and (p_snapshot->'includeWarehouseStatuses') ? warehouse_status
    order by id for update
  ) selected;
  v_states := public.marketplace_scalev_dispatch_states(p_workspace, v_orders);
  select array_agg(external_order_id order by external_order_id), sum(line_count)
    into v_expected, v_count from public.marketplace_intake_orders
    where workspace_id = p_workspace and batch_id = p_batch and id = any(v_orders)
      and v_states->>id::text = 'available';
  if v_ids is null or v_ids is distinct from v_expected
     or v_count is distinct from jsonb_array_length(p_snapshot->'rows')
     or nullif(p_csv, '') is null then
    raise exception 'stale_marketplace_selection' using errcode = 'P0001';
  end if;

  -- Sorted unique keys serialize overlapping batches without partial claims.
  insert into public.marketplace_scalev_dispatch(workspace_id, business_id, external_id, batch_id, attempt_id)
    select p_workspace, p_business, id, p_batch, v_attempt from unnest(v_ids) id order by id;

  update public.marketplace_intake_batches set
    scalev_projection_snapshot = p_snapshot || jsonb_build_object('dispatchId', v_attempt),
    scalev_projection_csv = p_csv, scalev_projection_generated_at = now(),
    scalev_last_send_status = null, scalev_last_send_at = now(),
    scalev_last_send_mode = p_snapshot->>'createType',
    scalev_last_send_shipment_date = v_date, scalev_last_send_row_count = v_count,
    scalev_last_send_error = 'Hasil pengiriman belum diketahui. Periksa ScaleV sebelum mengirim ulang.',
    scalev_last_response = '{}'::jsonb
  where workspace_id = p_workspace and id = p_batch;
  return v_attempt;
end;
$$;

create function public.finish_marketplace_scalev_dispatch(
  p_workspace uuid, p_batch bigint, p_attempt uuid, p_accepted boolean, p_response jsonb
) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.marketplace_intake_batches
    where workspace_id = p_workspace and id = p_batch for update;
  if not found then raise exception 'missing_marketplace_batch'; end if;
  update public.marketplace_scalev_dispatch set
    outcome = case when p_accepted then 'accepted' else 'uncertain' end,
    finished_at = now()
  where workspace_id = p_workspace and batch_id = p_batch and attempt_id = p_attempt and outcome = 'pending';
  if not found then raise exception 'invalid_marketplace_attempt'; end if;
  -- An older receipt must not overwrite the latest, disjoint selection.
  update public.marketplace_intake_batches set
    scalev_last_send_status = case when p_accepted then 'success' else null end,
    scalev_last_send_error = case when p_accepted then null else
      'Hasil pengiriman belum pasti. Periksa ScaleV sebelum mengirim ulang.' end,
    scalev_last_response = coalesce(p_response, '{}'::jsonb)
  where workspace_id = p_workspace and id = p_batch
    and scalev_projection_snapshot->>'dispatchId' = p_attempt::text;
  return found;
end;
$$;
revoke all on function public.marketplace_scalev_dispatch_states(uuid,bigint[]),
  public.claim_marketplace_scalev_dispatch(uuid,bigint,integer,text,jsonb,text),
  public.finish_marketplace_scalev_dispatch(uuid,bigint,uuid,boolean,jsonb) from public, anon, authenticated;
grant execute on function public.marketplace_scalev_dispatch_states(uuid,bigint[]),
  public.claim_marketplace_scalev_dispatch(uuid,bigint,integer,text,jsonb,text),
  public.finish_marketplace_scalev_dispatch(uuid,bigint,uuid,boolean,jsonb) to service_role;
