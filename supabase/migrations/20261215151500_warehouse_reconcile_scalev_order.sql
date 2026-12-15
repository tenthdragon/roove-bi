-- One order, one transaction for reversal and every FIFO target.
-- A second caller must re-read if another write changed its starting ledger.
CREATE FUNCTION public.warehouse_reconcile_scalev_order(
  p_workspace_id uuid, p_scalev_order_id integer, p_order_id text,
  p_status text, p_effective_at timestamptz, p_expected jsonb,
  p_targets jsonb, p_reversal_note text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_order record;
  v_product integer;
  v_entry record;
  v_current jsonb;
  v_reversed integer := 0;
  v_deducted integer := 0;
BEGIN
  IF jsonb_typeof(p_expected) IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_targets) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid reconciliation payload';
  END IF;

  SELECT o.status, coalesce(o.shipped_time, o.completed_time) AS effective_at
    INTO v_order FROM public.scalev_orders o
    WHERE o.id = p_scalev_order_id AND o.order_id = p_order_id AND o.workspace_id = p_workspace_id
    FOR UPDATE;
  IF NOT FOUND OR v_order.status IS DISTINCT FROM p_status
     OR v_order.effective_at IS DISTINCT FROM p_effective_at THEN
    RAISE EXCEPTION 'Order berubah. Muat ulang sebelum rekonsiliasi.';
  END IF;
  IF lower(coalesce(p_status, '')) IN ('returned','rts','shipped_rts')
     OR (jsonb_array_length(p_targets) > 0 AND lower(coalesce(p_status,'')) NOT IN ('shipped','completed')) THEN
    RAISE EXCEPTION 'Status order tidak mengizinkan rekonsiliasi ini.';
  END IF;

  -- Acquire all product locks in a common order before batch and running balance writes.
  FOR v_product IN
    SELECT DISTINCT x.warehouse_product_id
    FROM jsonb_to_recordset(p_expected || p_targets) AS x(warehouse_product_id int)
    ORDER BY 1
  LOOP
    PERFORM 1 FROM public.warehouse_products p
      WHERE p.id = v_product AND p.owner_workspace_id = p_workspace_id
      FOR NO KEY UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produk di luar workspace order.'; END IF;
  END LOOP;

  -- Include unlinked historical entries even after a new linked posting.
  -- Never attribute a different order's linked rows by their display reference.
  IF EXISTS (
    SELECT 1 FROM public.warehouse_stock_ledger l
    WHERE l.workspace_id = p_workspace_id AND l.reference_type = 'scalev_order'
      AND l.reference_id = p_order_id AND l.scalev_order_id IS NULL
  ) AND EXISTS (
    SELECT 1 FROM public.scalev_orders o WHERE o.workspace_id = p_workspace_id
      AND o.order_id = p_order_id AND o.id <> p_scalev_order_id
  ) THEN RAISE EXCEPTION 'Referensi ledger lama ambigu. Perlu ditinjau.'; END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.warehouse_product_id, s.batch_id), '[]'::jsonb)
    INTO v_current FROM (
      SELECT l.warehouse_product_id, l.batch_id, -sum(l.quantity) AS quantity
      FROM public.warehouse_stock_ledger l
      WHERE l.workspace_id = p_workspace_id AND l.reference_type = 'scalev_order'
        AND (l.scalev_order_id = p_scalev_order_id OR (l.scalev_order_id IS NULL AND l.reference_id = p_order_id))
      GROUP BY l.warehouse_product_id, l.batch_id HAVING sum(l.quantity) < -0.000001
    ) s;
  -- Compare using the application tolerance for numeric sums passed through
  -- JavaScript. Restock only the exact numeric amounts read under lock.
  IF EXISTS (
    WITH actual AS (
      SELECT * FROM jsonb_to_recordset(v_current)
        AS a(warehouse_product_id int, batch_id int, quantity numeric)
    ), expected AS (
      SELECT * FROM jsonb_to_recordset(p_expected)
        AS e(warehouse_product_id int, batch_id int, quantity numeric)
    )
    SELECT 1 FROM actual a FULL JOIN expected e
      ON a.warehouse_product_id = e.warehouse_product_id
     AND a.batch_id IS NOT DISTINCT FROM e.batch_id
    WHERE a.quantity IS NULL OR e.quantity IS NULL OR abs(a.quantity - e.quantity) > 0.000001
  ) OR jsonb_array_length(v_current) <> jsonb_array_length(p_expected) THEN
    RAISE EXCEPTION 'Ledger order berubah. Muat ulang sebelum rekonsiliasi.';
  END IF;

  FOR v_entry IN SELECT * FROM jsonb_to_recordset(v_current)
    AS x(warehouse_product_id int, batch_id int, quantity numeric)
  LOOP
    IF v_entry.batch_id IS NOT NULL THEN
      UPDATE public.warehouse_batches b
        SET current_qty = b.current_qty + v_entry.quantity, is_active = true
        WHERE b.id = v_entry.batch_id AND b.workspace_id = p_workspace_id
          AND b.warehouse_product_id = v_entry.warehouse_product_id
          AND b.current_qty + v_entry.quantity >= 0;
      IF NOT FOUND THEN RAISE EXCEPTION 'Batch reversal tidak valid di workspace order.'; END IF;
    END IF;
    INSERT INTO public.warehouse_stock_ledger (
      workspace_id, warehouse_product_id, batch_id, movement_type, quantity,
      reference_type, reference_id, scalev_order_id, notes
    ) VALUES (
      p_workspace_id, v_entry.warehouse_product_id, v_entry.batch_id, 'IN', v_entry.quantity,
      'scalev_order', p_order_id, p_scalev_order_id, p_reversal_note
    );
    v_reversed := v_reversed + 1;
  END LOOP;

  FOR v_entry IN SELECT * FROM jsonb_to_recordset(p_targets)
    AS x(warehouse_product_id int, quantity numeric, notes text)
  LOOP
    PERFORM * FROM public.warehouse_deduct_fifo_workspace(
      p_workspace_id, v_entry.warehouse_product_id, v_entry.quantity,
      'scalev_order', p_order_id, v_entry.notes, p_effective_at, p_scalev_order_id
    );
    v_deducted := v_deducted + 1;
  END LOOP;
  RETURN jsonb_build_object('reversed', v_reversed, 'deducted', v_deducted);
END;
$$;
REVOKE ALL ON FUNCTION public.warehouse_reconcile_scalev_order(uuid,integer,text,text,timestamptz,jsonb,jsonb,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_reconcile_scalev_order(uuid,integer,text,text,timestamptz,jsonb,jsonb,text)
  TO service_role;
