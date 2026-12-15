-- One order, one transaction for reversal and every FIFO target.
-- A second caller must re-read if another write changed its starting ledger.
CREATE FUNCTION public.warehouse_reconcile_scalev_order(
  p_workspace_id uuid, p_scalev_order_id integer, p_order_id text,
  p_status text, p_effective_at timestamptz, p_expected jsonb,
  p_targets jsonb, p_reversal_note text, p_guard jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_order record;
  v_rts public.warehouse_rts_verifications%ROWTYPE;
  v_queue text := p_guard->>'queue';
  v_lines jsonb;
  v_post boolean;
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

  SELECT o.status, o.synced_at, coalesce(o.shipped_time, o.completed_time) AS effective_at
    INTO v_order FROM public.scalev_orders o
    WHERE o.id = p_scalev_order_id AND o.order_id = p_order_id AND o.workspace_id = p_workspace_id
    FOR UPDATE;
  IF NOT FOUND OR v_order.status IS DISTINCT FROM p_status
     OR v_order.synced_at IS DISTINCT FROM (p_guard->>'synced_at')::timestamptz
     OR v_order.effective_at IS DISTINCT FROM p_effective_at THEN
    RAISE EXCEPTION 'Order berubah. Muat ulang sebelum rekonsiliasi.';
  END IF;
  v_post := jsonb_array_length(p_expected) > 0 OR jsonb_array_length(p_targets) > 0;
  IF jsonb_typeof(p_guard) IS DISTINCT FROM 'object'
     OR v_queue NOT IN ('refresh', 'cancel', 'keep')
     OR v_queue IS NULL
     OR (v_queue = 'refresh' AND v_post)
     OR (v_queue = 'refresh') <> (lower(coalesce(p_status,'')) IN ('returned','rts','shipped_rts'))
     OR (jsonb_array_length(p_targets) > 0 AND lower(coalesce(p_status,'')) NOT IN ('shipped','completed')) THEN
    RAISE EXCEPTION 'Status order tidak mengizinkan rekonsiliasi ini.';
  END IF;

  -- The order lock blocks new FK references. Lock existing lines too so
  -- updates and deletes cannot change the inputs between validation and FIFO.
  -- Match the positive lines and normalized fields used by the resolver.
  IF v_post OR v_queue = 'refresh' THEN
    PERFORM 1 FROM public.scalev_order_lines l
      WHERE l.workspace_id = p_workspace_id AND l.scalev_order_id = p_scalev_order_id
      ORDER BY l.id FOR UPDATE;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'product_name', l.product_name, 'quantity', l.quantity,
      'variant_sku', nullif(l.variant_sku, ''),
      'item_name_raw', coalesce(nullif(l.item_name_raw, ''), l.product_name),
      'item_owner_raw', nullif(l.item_owner_raw, ''),
      'stock_owner_business_code', nullif(l.stock_owner_business_code, '')
    ) ORDER BY l.id), '[]'::jsonb) INTO v_lines
    FROM public.scalev_order_lines l
    WHERE l.workspace_id = p_workspace_id AND l.scalev_order_id = p_scalev_order_id
      AND nullif(l.product_name, '') IS NOT NULL AND l.quantity > 0;
    IF v_lines IS DISTINCT FROM p_guard->'lines' THEN
      RAISE EXCEPTION 'Rincian order berubah. Muat ulang sebelum rekonsiliasi.';
    END IF;
  END IF;

  -- Same header lock as warehouse_complete_rts, before any product lock.
  SELECT * INTO v_rts FROM public.warehouse_rts_verifications h
    WHERE h.workspace_id = p_workspace_id AND h.scalev_order_id = p_scalev_order_id
    FOR UPDATE;
  IF v_queue = 'refresh' THEN
    IF p_guard#>>'{header,order_id}' IS DISTINCT FROM p_order_id
       OR p_guard#>>'{header,order_status}' IS DISTINCT FROM p_status
       OR jsonb_typeof(p_guard->'items') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Antrean RTS tidak sesuai dengan pesanan.';
    END IF;
    RETURN public.warehouse_refresh_rts_queue(
      p_workspace_id, p_scalev_order_id, p_guard->'header', p_guard->'items'
    );
  END IF;

  -- A completed verification can represent decomposition or damaged goods.
  -- Never infer the quantity to restore by netting it against a finished SKU.
  IF v_post AND (v_rts.status = 'completed' OR EXISTS (
    SELECT 1 FROM public.warehouse_stock_ledger l
    WHERE l.workspace_id = p_workspace_id AND l.reference_type = 'rts'
      AND l.movement_type = 'IN' AND (l.scalev_order_id = p_scalev_order_id
        OR l.reference_id IN (p_order_id, v_rts.order_id)
        OR l.reference_id IN (
          SELECT old.reference_id FROM public.warehouse_stock_ledger old
          WHERE old.workspace_id = p_workspace_id AND old.reference_type = 'scalev_order'
            AND old.scalev_order_id = p_scalev_order_id
        ))
  )) THEN
    RAISE EXCEPTION USING ERRCODE = 'PWR01',
      MESSAGE = 'RTS sudah diverifikasi atau diterima. Tinjau pesanan sebelum mengubah stok.';
  END IF;
  IF v_queue = 'cancel' AND v_rts.status = 'pending' THEN
    UPDATE public.warehouse_rts_verifications SET status = 'cancelled',
      order_status = p_status, updated_at = now()
      WHERE id = v_rts.id AND workspace_id = p_workspace_id AND status = 'pending';
  END IF;
  IF NOT v_post THEN
    RETURN jsonb_build_object('reversed', 0, 'deducted', 0);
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
REVOKE ALL ON FUNCTION public.warehouse_reconcile_scalev_order(uuid,integer,text,text,timestamptz,jsonb,jsonb,text,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_reconcile_scalev_order(uuid,integer,text,text,timestamptz,jsonb,jsonb,text,jsonb)
  TO service_role;
