-- A failed reconciliation may leave the header pending after the order changed.
-- Lock the parent first, as in warehouse_reconcile_scalev_order, then recheck
-- the header identity. Retain the existing receipt logic and access grants.
CREATE OR REPLACE FUNCTION public.warehouse_complete_rts(
  p_workspace_id uuid, p_verification_id bigint, p_actor_id uuid,
  p_order_id text, p_notes text, p_plans jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  parent_id public.scalev_orders.id%TYPE;
  parent_status public.scalev_orders.status%TYPE;
  header public.warehouse_rts_verifications%ROWTYPE;
  item public.warehouse_rts_verification_items%ROWTYPE;
  src public.warehouse_products%ROWTYPE;
  dst public.warehouse_products%ROWTYPE;
  plan jsonb;
  receipt jsonb;
  qty numeric;
  total numeric;
  batch_id_in integer;
  batch_code_in text;
  alerts jsonb := '[]';
  stamp timestamptz;
  epsilon CONSTANT numeric := 0.000001;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'Pengguna tidak ditemukan.'; END IF;
  SELECT o.id, o.status INTO parent_id, parent_status
    FROM public.scalev_orders o
    JOIN public.warehouse_rts_verifications h ON h.scalev_order_id = o.id
      AND h.workspace_id = o.workspace_id AND h.order_id = o.order_id
    WHERE h.id = p_verification_id AND o.workspace_id = p_workspace_id AND o.order_id = p_order_id
    FOR UPDATE OF o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pesanan RTS tidak sesuai. Muat ulang verifikasi.'; END IF;
  SELECT * INTO header FROM public.warehouse_rts_verifications
    WHERE workspace_id = p_workspace_id AND id = p_verification_id FOR UPDATE;
  IF NOT FOUND OR header.scalev_order_id IS DISTINCT FROM parent_id OR header.order_id IS DISTINCT FROM p_order_id THEN
    RAISE EXCEPTION 'Verifikasi RTS tidak ditemukan.';
  END IF;
  IF header.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Verifikasi RTS ini tidak lagi berstatus pending.';
  END IF;
  IF lower(coalesce(parent_status, '')) NOT IN ('returned', 'rts', 'shipped_rts') THEN
    RAISE EXCEPTION 'Pesanan tidak lagi berstatus retur. Muat ulang verifikasi RTS.';
  END IF;
  IF jsonb_typeof(p_plans) IS DISTINCT FROM 'array' OR jsonb_array_length(p_plans) = 0 THEN
    RAISE EXCEPTION 'Item RTS tidak valid.';
  END IF;
  -- Older versions could have committed a receipt without the final status.
  IF EXISTS (SELECT FROM public.warehouse_stock_ledger
      WHERE workspace_id = p_workspace_id AND reference_type = 'rts'
        AND reference_id = header.order_id AND movement_type = 'IN') THEN
    RAISE EXCEPTION 'Penerimaan RTS sudah tercatat. Periksa Ledger sebelum melanjutkan.';
  END IF;

  PERFORM id FROM public.warehouse_rts_verification_items
    WHERE workspace_id = p_workspace_id AND verification_id = header.id ORDER BY id FOR UPDATE;
  IF (SELECT count(*) FROM public.warehouse_rts_verification_items
      WHERE workspace_id = p_workspace_id AND verification_id = header.id) <> jsonb_array_length(p_plans)
     OR (SELECT count(DISTINCT (v->>'itemId')::bigint) FROM jsonb_array_elements(p_plans) v)
        <> jsonb_array_length(p_plans) THEN
    RAISE EXCEPTION 'Daftar item RTS berubah. Muat ulang verifikasi.';
  END IF;

  -- Match FIFO and reclassification lock order. No external calls while locked.
  PERFORM id FROM public.warehouse_products
    WHERE owner_workspace_id = p_workspace_id AND id IN (
      SELECT (v->>'productId')::integer FROM jsonb_array_elements(p_plans) v
      UNION
      SELECT (r->>'productId')::integer FROM jsonb_array_elements(p_plans) v,
        jsonb_array_elements(v->'receipts') r
    ) ORDER BY id FOR NO KEY UPDATE;
  stamp := clock_timestamp();
  FOR plan IN SELECT value FROM jsonb_array_elements(p_plans) LOOP
    SELECT * INTO item FROM public.warehouse_rts_verification_items
      WHERE workspace_id = p_workspace_id AND verification_id = header.id
        AND id = (plan->>'itemId')::bigint;
    IF NOT FOUND OR item.warehouse_product_id IS DISTINCT FROM (plan->>'productId')::integer
       OR item.expected_qty IS DISTINCT FROM (plan->>'expectedQty')::numeric THEN
      RAISE EXCEPTION 'Item RTS berubah. Muat ulang verifikasi.';
    END IF;
    SELECT * INTO src FROM public.warehouse_products WHERE id = item.warehouse_product_id
      AND owner_workspace_id = p_workspace_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produk sumber RTS tidak ditemukan.'; END IF;
    IF jsonb_typeof(plan->'receipts') IS DISTINCT FROM 'array'
       OR coalesce(plan->>'mode','') NOT IN ('same_product','decompose')
       OR (plan->>'mode' = 'same_product' AND jsonb_array_length(plan->'receipts') > 1) THEN
      RAISE EXCEPTION 'Alokasi RTS tidak valid.';
    END IF;
    total := 0;
    batch_id_in := NULL;
    batch_code_in := NULL;
    FOR receipt IN SELECT value FROM jsonb_array_elements(plan->'receipts') LOOP
      qty := (receipt->>'quantity')::numeric;
      IF qty IS NULL OR qty <= 0 OR qty >= 'Infinity'::numeric THEN RAISE EXCEPTION 'Qty alokasi RTS tidak valid.'; END IF;
      total := total + qty;
      IF total - item.expected_qty > epsilon THEN RAISE EXCEPTION 'Total alokasi RTS tidak boleh melebihi qty expected.'; END IF;
      SELECT * INTO dst FROM public.warehouse_products
        WHERE owner_workspace_id = p_workspace_id AND id = (receipt->>'productId')::integer;
      IF NOT FOUND OR dst.entity IS DISTINCT FROM src.entity OR dst.warehouse IS DISTINCT FROM src.warehouse
          OR (plan->>'mode' = 'same_product' AND dst.id <> src.id) THEN
        RAISE EXCEPTION 'Produk tujuan alokasi RTS tidak sesuai.';
      END IF;
      UPDATE public.warehouse_batches SET current_qty = current_qty + qty, is_active = true
        WHERE workspace_id = p_workspace_id AND warehouse_product_id = dst.id
          AND id = (receipt->>'batchId')::integer AND current_qty + qty >= 0
          AND nullif(batch_code,'') IS NOT DISTINCT FROM receipt->>'batchCode'
        RETURNING id,batch_code INTO batch_id_in,batch_code_in;
      IF NOT FOUND THEN RAISE EXCEPTION 'Batch tujuan RTS tidak sesuai atau saldo akan negatif.'; END IF;
      INSERT INTO public.warehouse_stock_ledger
        (workspace_id,warehouse_product_id,batch_id,movement_type,quantity,reference_type,reference_id,notes,created_by)
      VALUES (p_workspace_id,dst.id,batch_id_in,'IN',qty,'rts',header.order_id,receipt->>'notes',p_actor_id);
      alerts := alerts || jsonb_build_object('name',dst.name,'quantity',qty,'warehouse',dst.warehouse,'entity',dst.entity);
    END LOOP;
    UPDATE public.warehouse_rts_verification_items
      SET restock_qty = total, damaged_qty = CASE WHEN expected_qty - total < epsilon THEN 0 ELSE expected_qty - total END,
          target_batch_id = CASE WHEN plan->>'mode' = 'same_product' THEN batch_id_in END,
          target_batch_code_snapshot = CASE WHEN plan->>'mode' = 'same_product' THEN nullif(batch_code_in,'') END,
          notes = plan->>'notes', updated_at = stamp
      WHERE id = item.id AND workspace_id = p_workspace_id AND verification_id = header.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Item RTS berubah. Muat ulang verifikasi.'; END IF;
  END LOOP;
  UPDATE public.warehouse_rts_verifications SET status = 'completed', notes = p_notes,
    reviewed_by = p_actor_id, completed_at = stamp, updated_at = stamp
    WHERE workspace_id = p_workspace_id AND id = header.id AND status = 'pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Verifikasi RTS ini tidak lagi berstatus pending.'; END IF;
  RETURN jsonb_build_object('verificationId',header.id,'receipts',alerts);
END;
$$;
REVOKE ALL ON FUNCTION public.warehouse_complete_rts(uuid,bigint,uuid,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_complete_rts(uuid,bigint,uuid,text,text,jsonb) TO service_role;
