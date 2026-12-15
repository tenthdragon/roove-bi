-- Service callers resolve the dashboard or Telegram actor before entering this
-- transaction. The request is the idempotency key for both entry points.
CREATE OR REPLACE FUNCTION public.warehouse_apply_reclassification(
  p_workspace_id uuid, p_request_id bigint, p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  req public.warehouse_stock_reclass_requests%ROWTYPE;
  src public.warehouse_products%ROWTYPE;
  dst public.warehouse_products%ROWTYPE;
  lot public.warehouse_batches%ROWTYPE;
  target_batch integer;
  remaining numeric;
  qty numeric;
  available numeric := 0;
  ref text;
  memo text;
  acted_at timestamptz;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'Pengguna tidak ditemukan.'; END IF;
  SELECT * INTO req FROM public.warehouse_stock_reclass_requests
    WHERE workspace_id = p_workspace_id AND id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request reklasifikasi #% tidak ditemukan.', p_request_id; END IF;
  IF req.status IS DISTINCT FROM 'requested' THEN
    RAISE EXCEPTION 'Request reklasifikasi ini tidak siap di-approve.';
  END IF;

  -- Same product-before-batch ordering as FIFO and the running balance trigger.
  PERFORM id FROM public.warehouse_products
    WHERE owner_workspace_id = p_workspace_id
      AND id IN (req.source_warehouse_product_id, req.target_warehouse_product_id)
    ORDER BY id FOR NO KEY UPDATE;
  SELECT * INTO src FROM public.warehouse_products
    WHERE owner_workspace_id = p_workspace_id AND id = req.source_warehouse_product_id;
  SELECT * INTO dst FROM public.warehouse_products
    WHERE owner_workspace_id = p_workspace_id AND id = req.target_warehouse_product_id;
  IF src.id IS NULL THEN RAISE EXCEPTION 'Produk sumber tidak ditemukan.'; END IF;
  IF dst.id IS NULL THEN RAISE EXCEPTION 'Produk target tidak ditemukan.'; END IF;
  IF src.is_active IS NOT TRUE THEN RAISE EXCEPTION 'Produk sumber sudah nonaktif.'; END IF;
  IF dst.is_active IS NOT TRUE THEN RAISE EXCEPTION 'Produk target sudah nonaktif.'; END IF;
  IF src.id = dst.id THEN RAISE EXCEPTION 'Produk sumber dan target harus berbeda.'; END IF;
  IF nullif(trim(src.category), '') IS NULL OR nullif(trim(dst.category), '') IS NULL THEN
    RAISE EXCEPTION 'Kategori produk sumber dan target wajib terisi.';
  END IF;
  IF lower(trim(src.category)) = lower(trim(dst.category)) THEN
    RAISE EXCEPTION 'Reklasifikasi harus mengubah kategori produk.';
  END IF;
  IF src.entity IS DISTINCT FROM dst.entity OR src.warehouse IS DISTINCT FROM dst.warehouse THEN
    RAISE EXCEPTION 'Produk sumber dan target harus berada di gudang/entity yang sama.';
  END IF;
  remaining := req.quantity;
  IF remaining IS NULL OR remaining <= 0 OR remaining >= 'Infinity'::numeric THEN
    RAISE EXCEPTION 'Quantity reklasifikasi tidak valid.';
  END IF;
  ref := coalesce(nullif(req.ledger_reference_id,''), 'reclass-' || req.id);
  IF EXISTS (SELECT FROM public.warehouse_stock_ledger WHERE workspace_id = p_workspace_id
             AND reference_type = 'reclass' AND reference_id = ref) THEN
    RAISE EXCEPTION 'Mutasi reklasifikasi sudah ada. Periksa Ledger sebelum melanjutkan.';
  END IF;
  memo := format('[RECLASS#%s] %s (%s) -> %s (%s) | %s', req.id, src.name, src.category, dst.name, dst.category, req.reason);

  FOR lot IN
    SELECT * FROM public.warehouse_batches
    WHERE workspace_id = p_workspace_id AND warehouse_product_id = src.id
      AND (id = req.source_batch_id OR (req.source_batch_id IS NULL AND is_active AND current_qty > 0))
    ORDER BY expired_date ASC NULLS LAST, id FOR UPDATE
  LOOP
    IF lot.is_active IS NOT TRUE THEN
      RAISE EXCEPTION 'Batch sumber % nonaktif. Periksa kembali permintaan reklasifikasi.', lot.batch_code;
    END IF;
    IF nullif(btrim(lot.batch_code), '') IS NULL THEN
      RAISE EXCEPTION 'Kode batch sumber kosong. Periksa batch sebelum menyetujui reklasifikasi.';
    END IF;
    IF lot.current_qty IS NULL OR lot.current_qty >= 'Infinity'::numeric THEN
      RAISE EXCEPTION 'Saldo batch sumber tidak valid.';
    END IF;
    IF req.source_batch_id IS NOT NULL AND lot.current_qty < remaining THEN
      RAISE EXCEPTION 'Qty melebihi stok batch % (%).', lot.batch_code, lot.current_qty;
    END IF;
    qty := least(remaining, lot.current_qty);
    available := available + qty;
    UPDATE public.warehouse_batches SET current_qty = current_qty - qty
      WHERE id = lot.id AND workspace_id = p_workspace_id;
    INSERT INTO public.warehouse_batches AS b
      (workspace_id, warehouse_product_id, batch_code, expired_date, cost_per_unit, initial_qty, current_qty)
    VALUES (p_workspace_id, dst.id, lot.batch_code, lot.expired_date, coalesce(lot.cost_per_unit,0), 0, qty)
    ON CONFLICT (warehouse_product_id, batch_code) DO UPDATE
      SET current_qty = b.current_qty + EXCLUDED.current_qty,
          expired_date = coalesce(b.expired_date, EXCLUDED.expired_date),
          cost_per_unit = CASE WHEN coalesce(b.cost_per_unit,0) <= 0
            THEN coalesce(lot.cost_per_unit, b.cost_per_unit) ELSE b.cost_per_unit END
      -- Check the locked conflict row, including a destination created concurrently.
      WHERE b.workspace_id = p_workspace_id AND b.is_active IS TRUE
        AND b.current_qty >= 0 AND b.current_qty < 'Infinity'::numeric
        AND (b.expired_date IS NULL OR EXCLUDED.expired_date IS NULL OR b.expired_date = EXCLUDED.expired_date)
    RETURNING id INTO target_batch;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Batch tujuan % tidak tersedia, nonaktif, memiliki saldo negatif atau tidak valid, atau tanggal kedaluwarsa berbeda.', lot.batch_code;
    END IF;
    INSERT INTO public.warehouse_stock_ledger
      (workspace_id, warehouse_product_id, batch_id, movement_type, quantity, reference_type, reference_id, notes, created_by)
    VALUES
      (p_workspace_id, src.id, lot.id, 'OUT', -qty, 'reclass', ref, memo, p_actor_id),
      (p_workspace_id, dst.id, target_batch, 'IN', qty, 'reclass', ref, memo, p_actor_id);
    remaining := remaining - qty;
    EXIT WHEN remaining = 0;
  END LOOP;

  IF remaining > 0 THEN
    IF req.source_batch_id IS NOT NULL THEN RAISE EXCEPTION 'Batch tidak cocok dengan produk yang dipilih'; END IF;
    IF available > 0 THEN RAISE EXCEPTION 'Qty melebihi total stok batch produk sumber (%).', available; END IF;
    -- A receipt can reactivate a lot or refill an empty one while we wait.
    -- Lock without an activity/quantity predicate, then recheck before using the ledger.
    PERFORM id FROM public.warehouse_batches
      WHERE workspace_id = p_workspace_id AND warehouse_product_id = src.id
      ORDER BY expired_date ASC NULLS LAST, id FOR UPDATE;
    IF EXISTS (SELECT FROM public.warehouse_batches
      WHERE workspace_id = p_workspace_id AND warehouse_product_id = src.id
        AND (current_qty > 0 OR current_qty IS NULL)) THEN
      RAISE EXCEPTION 'Saldo batch sumber berubah, tidak valid, atau masih ada stok nonaktif. Periksa kembali batch.';
    END IF;
    SELECT coalesce(sum(quantity),0) INTO available FROM public.warehouse_stock_ledger
      WHERE workspace_id = p_workspace_id AND warehouse_product_id = src.id;
    IF remaining > available THEN RAISE EXCEPTION 'Qty melebihi saldo produk sumber (%).', available; END IF;
    INSERT INTO public.warehouse_stock_ledger
      (workspace_id, warehouse_product_id, movement_type, quantity, reference_type, reference_id, notes, created_by)
    VALUES
      (p_workspace_id, src.id, 'OUT', -remaining, 'reclass', ref, memo, p_actor_id),
      (p_workspace_id, dst.id, 'IN', remaining, 'reclass', ref, memo, p_actor_id);
  END IF;
  acted_at := clock_timestamp();
  UPDATE public.warehouse_stock_reclass_requests
    SET status = 'applied', approved_by = p_actor_id, approved_at = acted_at,
        applied_by = p_actor_id, applied_at = acted_at, ledger_reference_id = ref, updated_at = acted_at
    WHERE id = req.id AND workspace_id = p_workspace_id AND status = 'requested';
  IF NOT FOUND THEN RAISE EXCEPTION 'Request reklasifikasi ini tidak siap di-approve.'; END IF;
  RETURN jsonb_build_object('referenceId',ref,'appliedAt',acted_at,'quantity',req.quantity,
    'sourceName',src.name,'sourceCategory',src.category,'targetName',dst.name,'targetCategory',dst.category);
END;
$$;

REVOKE ALL ON FUNCTION public.warehouse_apply_reclassification(uuid,bigint,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_apply_reclassification(uuid,bigint,uuid) TO service_role;
