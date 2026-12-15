-- Only the Warehouse action can supply the authorized workspace and actor.
-- This creates a pending request. Stock is posted separately at approval.
CREATE OR REPLACE FUNCTION public.warehouse_create_reclassification(
  p_workspace_id uuid, p_actor_id uuid, p_source_product_id integer,
  p_source_batch_id integer, p_target_product_id integer, p_target_category text,
  p_quantity numeric, p_reason text, p_notes text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  src public.warehouse_products%ROWTYPE;
  dst public.warehouse_products%ROWTYPE;
  lot public.warehouse_batches%ROWTYPE;
  req public.warehouse_stock_reclass_requests%ROWTYPE;
  category_to text := nullif(lower(btrim(p_target_category)), '');
  target_id integer := p_target_product_id;
  created boolean := false;
  available numeric;
  requested timestamptz := statement_timestamp();
BEGIN
  IF p_workspace_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Pengguna tidak ditemukan.';
  END IF;
  IF p_quantity IS NULL OR p_quantity <= 0 OR p_quantity >= 'Infinity'::numeric THEN
    RAISE EXCEPTION 'Quantity harus lebih besar dari 0.';
  END IF;
  IF nullif(btrim(p_reason), '') IS NULL THEN
    RAISE EXCEPTION 'Alasan reklasifikasi wajib diisi.';
  END IF;

  -- Identify an existing counterpart, then lock products in approval order.
  IF target_id IS NULL THEN
    SELECT t.id INTO target_id
    FROM public.warehouse_products s
    JOIN public.warehouse_products t ON t.owner_workspace_id = s.owner_workspace_id
      AND t.name = s.name AND t.entity = s.entity AND t.warehouse = s.warehouse
    WHERE s.owner_workspace_id = p_workspace_id AND s.id = p_source_product_id
      AND t.category = category_to;
  END IF;
  PERFORM id FROM public.warehouse_products
    WHERE owner_workspace_id = p_workspace_id AND id IN (p_source_product_id, target_id)
    ORDER BY id FOR SHARE;
  SELECT * INTO src FROM public.warehouse_products
    WHERE owner_workspace_id = p_workspace_id AND id = p_source_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Produk sumber tidak ditemukan.'; END IF;
  IF src.is_active IS NOT TRUE THEN RAISE EXCEPTION 'Produk sumber sudah nonaktif.'; END IF;
  IF nullif(btrim(src.category), '') IS NULL THEN RAISE EXCEPTION 'Kategori produk sumber belum terisi.'; END IF;

  IF p_target_product_id IS NULL THEN
    IF category_to IS NULL THEN RAISE EXCEPTION 'Kategori tujuan reklasifikasi wajib dipilih.'; END IF;
    IF category_to = lower(btrim(src.category)) THEN
      RAISE EXCEPTION 'Kategori tujuan harus berbeda dari kategori sumber.';
    END IF;
  END IF;
  IF target_id IS NOT NULL THEN
    SELECT * INTO dst FROM public.warehouse_products
      WHERE owner_workspace_id = p_workspace_id AND id = target_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Produk target tidak ditemukan.'; END IF;
    IF category_to IS NOT NULL AND category_to IS DISTINCT FROM dst.category THEN
      RAISE EXCEPTION 'Kategori tujuan tidak cocok dengan produk target yang dipilih.';
    END IF;
    IF p_target_product_id IS NULL AND dst.name IS DISTINCT FROM src.name THEN
      RAISE EXCEPTION 'Produk target berubah. Muat ulang sebelum melanjutkan.';
    END IF;
  END IF;

  -- Check availability without reserving stock. Approval checks it again.
  IF p_source_batch_id IS NOT NULL THEN
    SELECT * INTO lot FROM public.warehouse_batches
      WHERE workspace_id = p_workspace_id AND id = p_source_batch_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Batch tidak ditemukan'; END IF;
    IF lot.warehouse_product_id IS DISTINCT FROM src.id THEN
      RAISE EXCEPTION 'Batch tidak cocok dengan produk yang dipilih';
    END IF;
    IF p_quantity > coalesce(lot.current_qty, 0) THEN
      RAISE EXCEPTION 'Qty melebihi stok batch % (%).', lot.batch_code, lot.current_qty;
    END IF;
  ELSE
    SELECT current_stock INTO STRICT available FROM public.v_warehouse_stock_balance
      WHERE workspace_id = p_workspace_id AND product_id = src.id;
    IF p_quantity > coalesce(available, 0) THEN
      RAISE EXCEPTION 'Qty melebihi saldo produk sumber (%).', available;
    END IF;
  END IF;

  IF target_id IS NULL THEN
    INSERT INTO public.warehouse_products (
      owner_workspace_id, name, sku, category, unit, price_list, reorder_threshold, entity, warehouse,
      scalev_product_names, is_active, hpp, vendor, vendor_id, brand_id
    ) VALUES (
      p_workspace_id, src.name, nullif(src.sku, ''), category_to, coalesce(nullif(src.unit, ''), 'pcs'),
      coalesce(src.price_list, 0), coalesce(src.reorder_threshold, 0), src.entity, src.warehouse,
      '{}'::text[], true, coalesce(src.hpp, 0), nullif(src.vendor, ''), src.vendor_id, src.brand_id
    )
    ON CONFLICT (owner_workspace_id, name, entity, warehouse, category) DO NOTHING
    RETURNING * INTO dst;
    created := FOUND;
    IF NOT created THEN
      -- A concurrent creator won. Never overwrite its master data.
      SELECT * INTO STRICT dst FROM public.warehouse_products
        WHERE owner_workspace_id = p_workspace_id AND name = src.name AND entity = src.entity
          AND warehouse = src.warehouse AND category = category_to FOR SHARE;
    END IF;
  END IF;
  IF dst.is_active IS NOT TRUE THEN RAISE EXCEPTION 'Produk target sudah nonaktif.'; END IF;
  IF src.id = dst.id THEN RAISE EXCEPTION 'Produk sumber dan target harus berbeda.'; END IF;
  IF nullif(btrim(dst.category), '') IS NULL THEN RAISE EXCEPTION 'Kategori produk sumber dan target wajib terisi.'; END IF;
  IF lower(btrim(src.category)) = lower(btrim(dst.category)) THEN
    RAISE EXCEPTION 'Reklasifikasi harus mengubah kategori produk.';
  END IF;
  IF src.entity IS DISTINCT FROM dst.entity OR src.warehouse IS DISTINCT FROM dst.warehouse THEN
    RAISE EXCEPTION 'Produk sumber dan target harus berada di gudang/entity yang sama.';
  END IF;

  INSERT INTO public.warehouse_stock_reclass_requests (
    workspace_id, source_warehouse_product_id, source_batch_id, target_warehouse_product_id,
    requested_target_category, target_product_auto_created, quantity, reason, notes,
    requested_by, requested_at, updated_at, source_product_name_snapshot, source_category_snapshot,
    source_entity_snapshot, source_warehouse_snapshot, target_product_name_snapshot, target_category_snapshot,
    target_entity_snapshot, target_warehouse_snapshot, source_batch_code_snapshot, source_expired_date_snapshot
  ) VALUES (
    p_workspace_id, src.id, lot.id, dst.id, dst.category, created, p_quantity, btrim(p_reason), nullif(btrim(p_notes), ''),
    p_actor_id, requested, requested, src.name, src.category, src.entity, src.warehouse,
    dst.name, dst.category, dst.entity, dst.warehouse, lot.batch_code, lot.expired_date
  ) RETURNING * INTO STRICT req;
  RETURN to_jsonb(req);
END;
$$;

REVOKE ALL ON FUNCTION public.warehouse_create_reclassification(uuid,uuid,integer,integer,integer,text,numeric,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_create_reclassification(uuid,uuid,integer,integer,integer,text,numeric,text,text)
  TO service_role;
