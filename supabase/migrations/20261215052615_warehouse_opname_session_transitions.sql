-- An opener may encounter a session between creation and the first item insert.
-- Reads skip empty sessions. Only the failing creator may clean up its own shell.
CREATE FUNCTION public.warehouse_discard_empty_opname(
  p_workspace_id uuid, p_session_id integer, p_actor_id uuid
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  -- FOR UPDATE waits for the FK key-share lock of any in-flight item insert.
  PERFORM 1 FROM public.warehouse_stock_opname_sessions
    WHERE workspace_id = p_workspace_id AND id = p_session_id
      AND created_by = p_actor_id AND status = 'counting' FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  -- A separate statement sees rows committed while waiting. Never delete items.
  DELETE FROM public.warehouse_stock_opname_sessions
    WHERE workspace_id = p_workspace_id AND id = p_session_id
      AND created_by = p_actor_id AND status = 'counting'
      AND NOT EXISTS (SELECT FROM public.warehouse_stock_opname WHERE session_id = p_session_id);
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.warehouse_submit_opname(
  p_workspace_id uuid, p_session_id integer
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  -- Serialize the completeness check and transition with draft saves and approval.
  PERFORM 1 FROM public.warehouse_stock_opname_sessions
    WHERE workspace_id = p_workspace_id AND id = p_session_id AND status = 'counting' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Stock opname ini tidak sedang dalam fase hitung'; END IF;

  PERFORM 1 FROM public.warehouse_stock_opname
    WHERE workspace_id = p_workspace_id AND session_id = p_session_id ORDER BY id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sesi stock opname tidak memiliki item.'; END IF;
  IF EXISTS (SELECT FROM public.warehouse_stock_opname
    WHERE workspace_id = p_workspace_id AND session_id = p_session_id
      AND NOT is_skipped AND sesudah_so IS NULL) THEN
    RAISE EXCEPTION 'Masih ada item yang belum diisi stok fisiknya.';
  END IF;

  UPDATE public.warehouse_stock_opname_sessions SET status = 'reviewing'
    WHERE workspace_id = p_workspace_id AND id = p_session_id AND status = 'counting';
  IF NOT FOUND THEN RAISE EXCEPTION 'Stock opname ini tidak sedang dalam fase hitung'; END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.warehouse_discard_empty_opname(uuid,integer,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.warehouse_submit_opname(uuid,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_discard_empty_opname(uuid,integer,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.warehouse_submit_opname(uuid,integer) TO service_role;
