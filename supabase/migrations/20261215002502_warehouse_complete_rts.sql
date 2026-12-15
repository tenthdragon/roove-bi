-- The header is the serialization point for completion, retries and queue refresh.
CREATE OR REPLACE FUNCTION public.warehouse_complete_rts(
  p_workspace_id uuid, p_verification_id bigint, p_actor_id uuid,
  p_order_id text, p_notes text, p_plans jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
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
  SELECT * INTO header FROM public.warehouse_rts_verifications
    WHERE workspace_id = p_workspace_id AND id = p_verification_id FOR UPDATE;
  IF NOT FOUND OR header.order_id IS DISTINCT FROM p_order_id THEN
    RAISE EXCEPTION 'Verifikasi RTS tidak ditemukan.';
  END IF;
  IF header.status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Verifikasi RTS ini tidak lagi berstatus pending.';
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

-- Queue synchronization must take the same lock, otherwise an old webhook can
-- reopen a completed header or replace items after verification.
CREATE OR REPLACE FUNCTION public.warehouse_refresh_rts_queue(
  p_workspace_id uuid, p_order_key integer, p_header jsonb, p_items jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  existing public.warehouse_rts_verifications%ROWTYPE;
  verification_key bigint;
  stamp timestamptz := clock_timestamp();
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR NOT EXISTS (
    SELECT FROM public.scalev_orders WHERE id = p_order_key AND workspace_id = p_workspace_id
      AND order_id = p_header->>'order_id'
  ) THEN RAISE EXCEPTION 'Pesanan RTS tidak ditemukan.'; END IF;

  INSERT INTO public.warehouse_rts_verifications
    (workspace_id, scalev_order_id, order_id, business_code, order_status, scope, status,
     expected_total_qty, notes, triggered_at, updated_at, created_at)
  VALUES (p_workspace_id, p_order_key, p_header->>'order_id', p_header->>'business_code',
    p_header->>'order_status', p_header->>'scope', 'pending', (p_header->>'expected_total_qty')::numeric,
    p_header->>'notes', stamp, stamp, stamp)
  ON CONFLICT (scalev_order_id) DO NOTHING RETURNING id INTO verification_key;
  IF NOT FOUND THEN
    SELECT * INTO existing FROM public.warehouse_rts_verifications
      WHERE workspace_id = p_workspace_id AND scalev_order_id = p_order_key FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Verifikasi RTS tidak ditemukan.'; END IF;
    IF existing.status = 'completed' THEN
      RETURN jsonb_build_object('verificationId',existing.id,'existingCompleted',true);
    END IF;
    verification_key := existing.id;
    UPDATE public.warehouse_rts_verifications SET
      order_id = p_header->>'order_id', business_code = p_header->>'business_code',
      order_status = p_header->>'order_status', scope = p_header->>'scope',
      expected_total_qty = (p_header->>'expected_total_qty')::numeric, notes = p_header->>'notes',
      status = 'pending', triggered_at = stamp, updated_at = stamp, reviewed_by = NULL, completed_at = NULL
      WHERE workspace_id = p_workspace_id AND id = verification_key;
  END IF;

  IF EXISTS (SELECT FROM jsonb_array_elements(p_items) v WHERE NOT EXISTS (
      SELECT FROM public.warehouse_products WHERE owner_workspace_id = p_workspace_id
        AND id = (v->>'warehouse_product_id')::integer
  )) THEN RAISE EXCEPTION 'Produk sumber RTS tidak ditemukan.'; END IF;
  INSERT INTO public.warehouse_rts_verification_items AS i
    (workspace_id, verification_id, warehouse_product_id, scalev_product_summary, expected_qty, updated_at)
  SELECT p_workspace_id, verification_key, (v->>'warehouse_product_id')::integer,
    v->>'scalev_product_summary', (v->>'expected_qty')::numeric, stamp
    FROM jsonb_array_elements(p_items) v
  ON CONFLICT (verification_id,warehouse_product_id) DO UPDATE SET
    expected_qty = EXCLUDED.expected_qty, scalev_product_summary = EXCLUDED.scalev_product_summary, updated_at = stamp
    WHERE i.workspace_id = p_workspace_id;
  DELETE FROM public.warehouse_rts_verification_items i
    WHERE i.workspace_id = p_workspace_id AND i.verification_id = verification_key
      AND NOT EXISTS (SELECT FROM jsonb_array_elements(p_items) v
        WHERE (v->>'warehouse_product_id')::integer = i.warehouse_product_id);
  RETURN jsonb_build_object('verificationId',verification_key,'existingCompleted',false,'existingId',existing.id);
END;
$$;
REVOKE ALL ON FUNCTION public.warehouse_refresh_rts_queue(uuid,integer,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_refresh_rts_queue(uuid,integer,jsonb,jsonb) TO service_role;
