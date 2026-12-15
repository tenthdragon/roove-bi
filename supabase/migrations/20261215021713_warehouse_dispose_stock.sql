-- Require an explicit lot for batch-managed stock. A depleted or inactive
-- batch does not turn a managed product into a ledger-only product.
CREATE FUNCTION public.warehouse_dispose_stock(
  p_workspace_id uuid, p_product_id integer, p_batch_id integer,
  p_quantity numeric, p_actor_id uuid, p_reason text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  balance numeric;
  posted public.warehouse_stock_ledger%ROWTYPE;
BEGIN
  IF p_actor_id IS NULL THEN RAISE EXCEPTION 'Pengguna tidak ditemukan.'; END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 OR p_quantity >= 'Infinity'::numeric THEN
    RAISE EXCEPTION 'Jumlah Dispose harus positif dan valid.';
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
    workspace_id, warehouse_product_id, batch_id, movement_type, quantity, reference_type, notes, created_by
  ) VALUES (p_workspace_id, p_product_id, p_batch_id, 'DISPOSE', -p_quantity, 'dispose', p_reason, p_actor_id)
  RETURNING * INTO posted;
  RETURN to_jsonb(posted);
END;
$$;

REVOKE ALL ON FUNCTION public.warehouse_dispose_stock(uuid,integer,integer,numeric,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_dispose_stock(uuid,integer,integer,numeric,uuid,text) TO service_role;
