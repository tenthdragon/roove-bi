-- Serialize admission and handoff, never hold the lock across provider calls.
-- Additive, service-only RPCs. The previous application uses neither function.
CREATE FUNCTION public.start_scalev_sync_cycle(
  p_workspace uuid, p_request text, p_payload jsonb, p_key text, p_priority integer, p_attempts integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  current_job public.sync_jobs;
BEGIN
  IF p_workspace IS NULL OR p_payload->>'mode' IS DISTINCT FROM 'full'
     OR p_payload->>'after_id' IS NOT NULL OR p_payload ?| ARRAY['date','order_ids'] THEN
    RAISE EXCEPTION 'Expected a scheduled full ScaleV root';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('scalev-full:' || p_workspace::text, 0));
  SELECT * INTO current_job FROM public.sync_jobs
    WHERE workspace_id = p_workspace AND job_name = 'scalev_sync' AND mode = 'cron'
      AND status IN ('queued','running') AND coalesce(payload->>'mode','') IN ('','full')
    ORDER BY created_at DESC, id LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('job', current_job, 'duplicate', true);
  END IF;
  INSERT INTO public.sync_jobs(workspace_id, job_name, route, mode, payload, request_id,
      dedupe_key, priority, max_attempts)
    VALUES (p_workspace, 'scalev_sync', '/api/scalev-sync', 'cron', p_payload, p_request,
      p_key, p_priority, p_attempts)
    RETURNING * INTO current_job;
  RETURN jsonb_build_object('job', current_job, 'duplicate', false);
END;
$$;

CREATE FUNCTION public.finish_scalev_sync_page(
  p_workspace uuid, p_job uuid, p_worker text, p_attempt integer,
  p_status text, p_result jsonb, p_rows integer, p_duration integer, p_next_key text
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  parent public.sync_jobs;
  next_id bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('scalev-full:' || p_workspace::text, 0));
  SELECT * INTO parent FROM public.sync_jobs
    WHERE id = p_job AND workspace_id = p_workspace AND job_name = 'scalev_sync'
      AND status = 'running' AND attempt_count = p_attempt AND locked_by = p_worker
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_status IS NULL OR p_status NOT IN ('success','partial','failed')
     OR jsonb_typeof(p_result->'has_more') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'Invalid ScaleV page result';
  END IF;
  IF p_result->'has_more' = 'true'::jsonb THEN
    IF coalesce(parent.payload->>'mode','') NOT IN ('','full')
       OR nullif(p_next_key,'') IS NULL
       OR coalesce(p_result->>'next_after_id','') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Invalid ScaleV continuation';
    END IF;
    next_id := (p_result->>'next_after_id')::bigint;
    IF next_id <= greatest(0, (parent.payload->>'after_id')::bigint) OR next_id > 9007199254740991 THEN
      RAISE EXCEPTION 'Invalid ScaleV cursor';
    END IF;
    INSERT INTO public.sync_jobs(workspace_id, job_name, route, mode, payload, request_id, dedupe_key,
      requested_by, requested_by_name, max_attempts, priority)
    VALUES (parent.workspace_id, parent.job_name, parent.route, parent.mode,
      parent.payload || jsonb_build_object('mode','full','after_id',next_id),
      coalesce(parent.request_id,parent.id::text), p_next_key,
      parent.requested_by, parent.requested_by_name, parent.max_attempts, parent.priority)
    ON CONFLICT (workspace_id, dedupe_key)
      WHERE dedupe_key IS NOT NULL AND status IN ('queued','running') DO NOTHING;
  END IF;
  UPDATE public.sync_jobs SET status = p_status, result_summary = p_result,
    rows_processed = p_rows, duration_ms = p_duration, completed_at = clock_timestamp(),
    locked_at = NULL, locked_by = NULL, error_message = NULL WHERE id = parent.id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.start_scalev_sync_cycle(uuid,text,jsonb,text,integer,integer),
  public.finish_scalev_sync_page(uuid,uuid,text,integer,text,jsonb,integer,integer,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_scalev_sync_cycle(uuid,text,jsonb,text,integer,integer),
  public.finish_scalev_sync_page(uuid,uuid,text,integer,text,jsonb,integer,integer,text)
  TO service_role;
NOTIFY pgrst, 'reload schema';
