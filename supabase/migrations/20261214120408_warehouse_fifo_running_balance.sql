-- Deploy before the application starts omitting running_balance. No backfill.
-- Product locks serialize all new postings for a SKU, including ledger-only
-- movements. Acquire before batch locks in FIFO, as in warehouse_adjust_stock_workspace.
CREATE OR REPLACE FUNCTION public.warehouse_set_running_balance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM public.warehouse_products p
  WHERE p.id = NEW.warehouse_product_id AND p.owner_workspace_id = NEW.workspace_id
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Warehouse product does not belong to workspace';
  END IF;

  -- Separate statement so READ COMMITTED sees a preceding writer after waiting.
  -- The total is in posting order, even when created_at is a past shipping date.
  SELECT COALESCE(SUM(l.quantity), 0) + NEW.quantity
  INTO NEW.running_balance
  FROM public.warehouse_stock_ledger l
  WHERE l.workspace_id = NEW.workspace_id
    AND l.warehouse_product_id = NEW.warehouse_product_id;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.warehouse_set_running_balance() FROM PUBLIC, anon, authenticated;

-- PostgreSQL fires BEFORE triggers alphabetically. Resolve/validate the owner
-- via set_workspace_warehouse_stock_ledger (migration 167) before this trigger.
CREATE OR REPLACE TRIGGER warehouse_stock_ledger_running_balance
  BEFORE INSERT ON public.warehouse_stock_ledger
  FOR EACH ROW EXECUTE FUNCTION public.warehouse_set_running_balance();

-- Keep the legacy invoker's privileges and signature. Never call a privileged
-- workspace function from this entry point.
CREATE OR REPLACE FUNCTION public.warehouse_deduct_fifo(
  p_product_id integer,
  p_quantity numeric,
  p_reference_type text DEFAULT 'scalev_order',
  p_reference_id text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_created_at timestamptz DEFAULT NULL,
  p_scalev_order_id integer DEFAULT NULL
)
RETURNS TABLE(batch_id integer, deducted numeric)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, extensions, auth, pg_temp
AS $$
DECLARE
  v_workspace_id uuid;
  v_remaining numeric := p_quantity;
  v_batch record;
  v_created_at timestamptz := COALESCE(p_created_at, now());
BEGIN
  IF p_quantity IS NULL OR p_quantity <= 0 OR p_quantity >= 'Infinity'::numeric THEN
    RAISE EXCEPTION 'Deduction quantity must be positive and finite';
  END IF;

  SELECT p.owner_workspace_id INTO v_workspace_id
  FROM public.warehouse_products p
  WHERE p.id = p_product_id
  FOR NO KEY UPDATE;
  IF v_workspace_id IS NULL THEN
    RAISE EXCEPTION 'Warehouse product not found';
  END IF;
  IF p_scalev_order_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.scalev_orders o
    WHERE o.id = p_scalev_order_id AND o.workspace_id = v_workspace_id
  ) THEN
    RAISE EXCEPTION 'Scalev order does not belong to workspace';
  END IF;

  FOR v_batch IN
    SELECT b.id, b.current_qty
    FROM public.warehouse_batches b
    WHERE b.workspace_id = v_workspace_id AND b.warehouse_product_id = p_product_id
      AND b.is_active AND b.current_qty > 0
    ORDER BY b.expired_date ASC NULLS LAST, b.created_at ASC, b.id ASC
    FOR UPDATE
  LOOP
    batch_id := v_batch.id;
    deducted := LEAST(v_remaining, v_batch.current_qty);
    UPDATE public.warehouse_batches b
    SET current_qty = b.current_qty - deducted
    WHERE b.id = v_batch.id AND b.workspace_id = v_workspace_id
      AND b.warehouse_product_id = p_product_id AND b.current_qty >= deducted;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Warehouse batch no longer available';
    END IF;

    INSERT INTO public.warehouse_stock_ledger (
      workspace_id, warehouse_product_id, batch_id, movement_type, quantity,
      reference_type, reference_id, scalev_order_id, notes, created_at
    ) VALUES (
      v_workspace_id, p_product_id, v_batch.id, 'OUT', -deducted,
      p_reference_type, p_reference_id, p_scalev_order_id, p_notes, v_created_at
    );
    v_remaining := v_remaining - deducted;
    RETURN NEXT;
    EXIT WHEN v_remaining = 0;
  END LOOP;

  IF v_remaining > 0 THEN
    INSERT INTO public.warehouse_stock_ledger (
      workspace_id, warehouse_product_id, batch_id, movement_type, quantity,
      reference_type, reference_id, scalev_order_id, notes, created_at
    ) VALUES (
      v_workspace_id, p_product_id, NULL, 'OUT', -v_remaining,
      p_reference_type, p_reference_id, p_scalev_order_id,
      COALESCE(p_notes, '') || ' [STOCK INSUFFICIENT: ' || v_remaining || ' units short]',
      v_created_at
    );
    batch_id := NULL;
    deducted := v_remaining;
    RETURN NEXT;
  END IF;
END;
$$;

-- Preserve the service-only entry point and validate ownership under lock
-- before using the same FIFO implementation as the legacy path.
CREATE OR REPLACE FUNCTION public.warehouse_deduct_fifo_workspace(
  p_workspace_id uuid,
  p_product_id integer,
  p_quantity numeric,
  p_reference_type text DEFAULT 'scalev_order',
  p_reference_id text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_created_at timestamptz DEFAULT NULL,
  p_scalev_order_id integer DEFAULT NULL
)
RETURNS TABLE(batch_id integer, deducted numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM public.warehouse_products p
  WHERE p.id = p_product_id AND p.owner_workspace_id = p_workspace_id AND p.is_active
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Warehouse product does not belong to workspace';
  END IF;

  RETURN QUERY SELECT * FROM public.warehouse_deduct_fifo(
    p_product_id, p_quantity, p_reference_type, p_reference_id,
    p_notes, p_created_at, p_scalev_order_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.warehouse_deduct_fifo_workspace(uuid, integer, numeric, text, text, text, timestamptz, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_deduct_fifo_workspace(uuid, integer, numeric, text, text, text, timestamptz, integer)
  TO service_role;
