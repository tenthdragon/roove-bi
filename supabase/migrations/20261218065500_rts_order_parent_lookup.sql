-- Replace only the function body from 20261214081351. Keep the existing
-- triggers, grants, invoker permissions and generic reference checks.
CREATE OR REPLACE FUNCTION public.enforce_workspace_parent_reference()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_parent_key text;
  v_parent_exists boolean;
  v_workspace_matches boolean;
BEGIN
  v_parent_key := to_jsonb(NEW) ->> TG_ARGV[1];
  IF v_parent_key IS NULL OR btrim(v_parent_key) = '' THEN
    RETURN NEW;
  END IF;

  -- RTS uses integer and lines use bigint. Keep the bigint PK
  -- uncast and check the workspace on that same row, including on upsert.
  IF TG_TABLE_SCHEMA = 'public' AND TG_TABLE_NAME IN ('scalev_order_lines', 'warehouse_rts_verifications')
     AND TG_ARGV[1] = 'scalev_order_id' AND TG_ARGV[2] = 'scalev_orders'
     AND TG_ARGV[3] = 'id' AND TG_ARGV[4] = 'workspace_id' THEN
    SELECT o.workspace_id = NEW.workspace_id
    INTO v_workspace_matches
    FROM public.scalev_orders AS o
    WHERE o.id = NEW.scalev_order_id;
    v_parent_exists := FOUND;
  ELSE
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM public.%I WHERE %I::text = $1), EXISTS (SELECT 1 FROM public.%I WHERE %I::text = $1 AND %I = $2)',
      TG_ARGV[2],
      TG_ARGV[3],
      TG_ARGV[2],
      TG_ARGV[3],
      TG_ARGV[4]
    )
    INTO v_parent_exists, v_workspace_matches
    USING v_parent_key, NEW.workspace_id;
  END IF;

  IF NOT v_parent_exists THEN
    RAISE EXCEPTION '% parent % was not found', TG_TABLE_NAME, v_parent_key;
  END IF;
  IF v_workspace_matches IS NOT TRUE THEN
    RAISE EXCEPTION '% workspace does not match its % parent',
      TG_TABLE_NAME,
      TG_ARGV[2];
  END IF;
  RETURN NEW;
END;
$$;
