-- Require an explicit lot for batch-managed stock. A depleted or inactive
-- batch does not turn a managed product into a ledger-only product.
CREATE FUNCTION public.warehouse_dispose_stock(
  p_workspace_id uuid, p_product_id integer, p_batch_id integer,
  p_quantity numeric, p_actor_id uuid, p_reason text, p_operation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  balance numeric;
  operation_ref text := 'dispose-' || p_operation_id::text;
  posted public.warehouse_stock_ledger%ROWTYPE;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'Pengguna tidak ditemukan.'; END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 OR p_quantity >= 'Infinity'::numeric THEN
    RAISE EXCEPTION 'Jumlah Dispose harus positif dan valid.';
  END IF;

  IF p_operation_id IS NULL THEN RAISE EXCEPTION 'ID operasi Dispose wajib diisi.'; END IF;
  -- Serialize replays even if a caller changes the product. Check before
  -- availability so a lost response can be retried after the last unit.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_workspace_id::text || ':' || operation_ref, 0));
  SELECT * INTO posted FROM public.warehouse_stock_ledger
    WHERE workspace_id = p_workspace_id AND reference_type = 'dispose' AND reference_id = operation_ref;
  IF FOUND THEN
    IF posted.created_by IS DISTINCT FROM p_actor_id
       OR posted.warehouse_product_id IS DISTINCT FROM p_product_id
       OR posted.batch_id IS DISTINCT FROM p_batch_id
       OR posted.quantity IS DISTINCT FROM -p_quantity
       OR posted.notes IS DISTINCT FROM p_reason
       OR posted.movement_type IS DISTINCT FROM 'DISPOSE' THEN
      RAISE EXCEPTION 'ID Dispose sudah digunakan dengan data berbeda. Periksa Ledger.';
    END IF;
    RETURN jsonb_build_object('entry', to_jsonb(posted), 'replayed', true);
  END IF;

  -- Same product-before-batch order as FIFO. FOR UPDATE also serializes the
  -- no-batch check against FK checks when the first batch is created.
  PERFORM 1 FROM public.warehouse_products
    WHERE id = p_product_id AND owner_workspace_id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produk gudang tidak ditemukan di workspace aktif.'; END IF;

  IF p_batch_id IS NULL AND EXISTS (
    SELECT FROM public.warehouse_batches
    WHERE workspace_id = p_workspace_id AND warehouse_product_id = p_product_id
  ) THEN
    RAISE EXCEPTION 'Pilih batch aktif yang memiliki stok untuk Dispose.';
  END IF;

  SELECT coalesce(sum(quantity), 0) INTO balance FROM public.warehouse_stock_ledger
    WHERE workspace_id = p_workspace_id AND warehouse_product_id = p_product_id;
  IF balance < p_quantity THEN RAISE EXCEPTION 'Qty melebihi saldo Ledger.'; END IF;

  IF p_batch_id IS NOT NULL THEN
    UPDATE public.warehouse_batches SET current_qty = current_qty - p_quantity
    WHERE id = p_batch_id AND workspace_id = p_workspace_id AND warehouse_product_id = p_product_id
      AND is_active AND current_qty >= p_quantity;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Batch tidak tersedia atau qty melebihi stok batch.';
    END IF;
  END IF;

  -- The existing running-balance trigger handles the serialized Ledger total.
  INSERT INTO public.warehouse_stock_ledger (
    workspace_id, warehouse_product_id, batch_id, movement_type, quantity, reference_type, reference_id, notes, created_by
  ) VALUES (p_workspace_id, p_product_id, p_batch_id, 'DISPOSE', -p_quantity, 'dispose', operation_ref, p_reason, p_actor_id)
  RETURNING * INTO posted;
  RETURN jsonb_build_object('entry', to_jsonb(posted), 'replayed', false);
END;
$$;

REVOKE ALL ON FUNCTION public.warehouse_dispose_stock(uuid,integer,integer,numeric,uuid,text,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_dispose_stock(uuid,integer,integer,numeric,uuid,text,uuid) TO service_role;
