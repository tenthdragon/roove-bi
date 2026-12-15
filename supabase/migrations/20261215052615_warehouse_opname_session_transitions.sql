-- Session creation and its blind counts commit together. Serialize only openers
-- in the same workspace, including when there is no existing session to lock.
CREATE FUNCTION public.warehouse_create_opname(
  p_workspace_id uuid, p_actor_id uuid, p_entity text, p_warehouse text, p_label text, p_date date
) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  active_session public.warehouse_stock_opname_sessions%ROWTYPE;
  new_id integer;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'Pengguna tidak ditemukan.'; END IF;
  PERFORM 1 FROM public.workspaces WHERE id = p_workspace_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Workspace tidak ditemukan.'; END IF;

  -- A new statement sees any session committed while waiting for the lock.
  SELECT * INTO active_session FROM public.warehouse_stock_opname_sessions
    WHERE workspace_id = p_workspace_id AND status IN ('counting', 'reviewing')
    ORDER BY created_at DESC, id DESC LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Masih ada stock opname aktif (% - % %)',
      active_session.opname_label, active_session.entity, active_session.opname_date;
  END IF;

  INSERT INTO public.warehouse_stock_opname_sessions
    (workspace_id, entity, warehouse, opname_date, opname_label, created_by)
    VALUES (p_workspace_id, p_entity, p_warehouse, p_date, p_label, p_actor_id)
    RETURNING id INTO new_id;

  INSERT INTO public.warehouse_stock_opname
    (workspace_id, session_id, warehouse, opname_date, opname_label, product_name,
     category, warehouse_product_id, sebelum_so, sesudah_so, selisih, is_skipped)
    SELECT p_workspace_id, new_id, p_warehouse, p_date, p_label, p.name,
           p.category, p.id, coalesce(b.current_stock, 0), NULL, 0, false
      FROM public.warehouse_products p
      LEFT JOIN public.v_warehouse_stock_balance b
        ON b.workspace_id = p_workspace_id AND b.product_id = p.id
       AND b.entity = p_entity AND b.warehouse = p_warehouse
      WHERE p.owner_workspace_id = p_workspace_id AND p.entity = p_entity
        AND p.warehouse = p_warehouse AND p.is_active
      ORDER BY p.category, p.name, p.id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Belum ada produk aktif untuk %-%, jadi SO tidak bisa dibuat.', p_entity, p_warehouse;
  END IF;
  RETURN new_id;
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

REVOKE ALL ON FUNCTION public.warehouse_create_opname(uuid,uuid,text,text,text,date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.warehouse_submit_opname(uuid,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_create_opname(uuid,uuid,text,text,text,date) TO service_role;
GRANT EXECUTE ON FUNCTION public.warehouse_submit_opname(uuid,integer) TO service_role;
