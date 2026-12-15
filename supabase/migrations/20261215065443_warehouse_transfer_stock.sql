-- A retry must return the original result even if its batch is depleted or the
-- product has since changed. No backfill and no changes to historical transfers.
CREATE TABLE public.warehouse_transfer_receipts (
  workspace_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  request jsonb NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, operation_id)
);
ALTER TABLE public.warehouse_transfer_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.warehouse_transfer_receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.warehouse_transfer_receipts TO service_role;
CREATE POLICY transfer_receipts_read ON public.warehouse_transfer_receipts FOR SELECT TO service_role USING (true);
CREATE POLICY transfer_receipts_insert ON public.warehouse_transfer_receipts FOR INSERT TO service_role WITH CHECK (true);

CREATE FUNCTION public.warehouse_transfer_stock(
  p_workspace_id uuid, p_actor_id uuid, p_operation_id uuid,
  p_product_id integer, p_batch_id integer, p_quantity numeric,
  p_from_entity text, p_to_entity text, p_from_warehouse text, p_to_warehouse text, p_notes text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  payload jsonb;
  receipt public.warehouse_transfer_receipts%ROWTYPE;
  source_product public.warehouse_products%ROWTYPE;
  target_product public.warehouse_products%ROWTYPE;
  source_batch public.warehouse_batches%ROWTYPE;
  target_batch_id integer;
  transfer_row public.warehouse_transfers%ROWTYPE;
  locked_products integer;
  balance numeric;
  response jsonb;
BEGIN
  IF p_workspace_id IS NULL OR p_actor_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Identitas Transfer tidak lengkap.';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 OR p_quantity >= 'Infinity'::numeric THEN
    RAISE EXCEPTION 'Jumlah Transfer harus positif dan valid.';
  END IF;
  IF (p_from_warehouse, p_from_entity) IS NOT DISTINCT FROM (p_to_warehouse, p_to_entity) THEN
    RAISE EXCEPTION 'Tujuan Transfer harus berbeda dari asal.';
  END IF;
  payload := jsonb_build_array(p_actor_id, p_product_id, p_batch_id, p_quantity,
    p_from_entity, p_to_entity, p_from_warehouse, p_to_warehouse, p_notes);
  PERFORM pg_advisory_xact_lock(hashtextextended(p_workspace_id::text || ':transfer:' || p_operation_id::text, 0));
  SELECT * INTO receipt FROM public.warehouse_transfer_receipts
    WHERE workspace_id = p_workspace_id AND operation_id = p_operation_id;
  IF FOUND THEN
    IF receipt.request IS DISTINCT FROM payload THEN
      RAISE EXCEPTION 'ID Transfer sudah digunakan dengan data berbeda. Periksa Ledger.';
    END IF;
    RETURN receipt.result || jsonb_build_object('replayed', true);
  END IF;

  -- Match the unique product identity in both locations. Always lock the two
  -- products in the same order, including transfers in opposite directions.
  SELECT * INTO source_product FROM public.warehouse_products
    WHERE id=p_product_id AND owner_workspace_id=p_workspace_id AND is_active
      AND entity=p_from_entity AND warehouse=p_from_warehouse;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produk atau lokasi asal tidak sesuai workspace aktif.'; END IF;
  SELECT * INTO target_product FROM public.warehouse_products
    WHERE owner_workspace_id=p_workspace_id AND is_active
      AND name=source_product.name AND category=source_product.category
      AND entity=p_to_entity AND warehouse=p_to_warehouse;
  IF NOT FOUND OR target_product.unit IS DISTINCT FROM source_product.unit THEN
    RAISE EXCEPTION 'Produk dengan kategori dan satuan yang sama belum tersedia di % - %.', p_to_warehouse, p_to_entity;
  END IF;
  PERFORM id FROM public.warehouse_products WHERE owner_workspace_id=p_workspace_id
    AND name=source_product.name AND category=source_product.category AND unit=source_product.unit AND is_active
    AND ((id=source_product.id AND entity=p_from_entity AND warehouse=p_from_warehouse)
      OR (id=target_product.id AND entity=p_to_entity AND warehouse=p_to_warehouse))
    ORDER BY id FOR UPDATE;
  GET DIAGNOSTICS locked_products = ROW_COUNT;
  IF locked_products <> 2 THEN
    RAISE EXCEPTION 'Produk berubah. Muat ulang sebelum Transfer.';
  END IF;

  IF p_batch_id IS NULL AND EXISTS (
    SELECT FROM public.warehouse_batches WHERE workspace_id=p_workspace_id
      AND warehouse_product_id IN (source_product.id, target_product.id)
  ) THEN
    RAISE EXCEPTION 'Transfer memerlukan batch karena produk asal atau tujuan memiliki riwayat batch.';
  END IF;

  SELECT coalesce(sum(quantity),0) INTO balance FROM public.warehouse_stock_ledger
    WHERE workspace_id=p_workspace_id AND warehouse_product_id=p_product_id;
  IF balance < p_quantity THEN RAISE EXCEPTION 'Qty melebihi saldo Ledger.'; END IF;

  IF p_batch_id IS NOT NULL THEN
    UPDATE public.warehouse_batches SET current_qty=current_qty-p_quantity
      WHERE workspace_id=p_workspace_id AND id=p_batch_id AND warehouse_product_id=p_product_id
        AND is_active AND current_qty>=p_quantity
      RETURNING * INTO source_batch;
    IF NOT FOUND THEN RAISE EXCEPTION 'Batch tidak tersedia atau qty melebihi stok batch.'; END IF;

    INSERT INTO public.warehouse_batches AS b (
      workspace_id, warehouse_product_id, batch_code, initial_qty, current_qty, expired_date, cost_per_unit
    ) VALUES (
      p_workspace_id, target_product.id, source_batch.batch_code, 0, p_quantity, source_batch.expired_date, source_batch.cost_per_unit
    )
    ON CONFLICT (warehouse_product_id, batch_code) DO UPDATE SET
      current_qty=b.current_qty + excluded.current_qty,
      expired_date=coalesce(b.expired_date, excluded.expired_date),
      cost_per_unit=CASE WHEN coalesce(b.cost_per_unit,0)<=0 AND excluded.cost_per_unit IS NOT NULL
        THEN excluded.cost_per_unit ELSE b.cost_per_unit END
    -- Guard the row locked by ON CONFLICT, including a concurrently created lot.
    WHERE b.workspace_id=p_workspace_id AND b.is_active AND b.current_qty >= 0
      AND (b.expired_date IS NULL OR excluded.expired_date IS NULL OR b.expired_date=excluded.expired_date)
    RETURNING id INTO target_batch_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Batch tujuan tidak tersedia, tidak aktif, bersaldo negatif, atau tanggal kedaluwarsa berbeda. Transfer dibatalkan.';
    END IF;
  END IF;

  INSERT INTO public.warehouse_transfers (
    workspace_id, warehouse_product_id, batch_id, quantity, from_entity, to_entity, from_warehouse, to_warehouse, notes, created_by
  ) VALUES (
    p_workspace_id, p_product_id, p_batch_id, p_quantity, p_from_entity, p_to_entity, p_from_warehouse, p_to_warehouse, p_notes, p_actor_id
  ) RETURNING * INTO transfer_row;

  -- The existing running-balance trigger sees both product locks.
  INSERT INTO public.warehouse_stock_ledger (
    workspace_id, warehouse_product_id, batch_id, movement_type, quantity, reference_type, reference_id, notes, created_by
  ) VALUES
    (p_workspace_id, p_product_id, p_batch_id, 'TRANSFER_OUT', -p_quantity, 'transfer', transfer_row.id::text,
      'Transfer to ' || p_to_entity || ' (' || p_to_warehouse || ')', p_actor_id),
    (p_workspace_id, target_product.id, target_batch_id, 'TRANSFER_IN', p_quantity, 'transfer', transfer_row.id::text,
      'Transfer from ' || p_from_entity || ' (' || p_from_warehouse || ')' ||
        coalesce(' — batch ' || source_batch.batch_code, ''), p_actor_id);

  response := jsonb_build_object('transfer', to_jsonb(transfer_row), 'product_name', source_product.name, 'replayed', false);
  INSERT INTO public.warehouse_transfer_receipts(workspace_id, operation_id, request, result)
    VALUES (p_workspace_id, p_operation_id, payload, response);
  RETURN response;
END;
$$;

REVOKE ALL ON FUNCTION public.warehouse_transfer_stock(uuid,uuid,uuid,integer,integer,numeric,text,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_transfer_stock(uuid,uuid,uuid,integer,integer,numeric,text,text,text,text,text)
  TO service_role;
