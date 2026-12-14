-- One latest successful comparison per workspace. The worker never writes inventory.
CREATE TABLE public.warehouse_stock_checks (
  workspace_id uuid PRIMARY KEY REFERENCES public.workspaces(id) ON DELETE CASCADE,
  baseline_at timestamptz NOT NULL,
  checked_at timestamptz NOT NULL,
  products_checked integer NOT NULL CHECK (products_checked >= 0),
  issues jsonb NOT NULL CHECK (jsonb_typeof(issues) = 'array')
);
ALTER TABLE public.warehouse_stock_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.warehouse_stock_checks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.warehouse_stock_checks TO service_role;
CREATE POLICY warehouse_stock_checks_service ON public.warehouse_stock_checks
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE FUNCTION public.check_warehouse_stock(p_workspace_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  previous public.warehouse_stock_checks%ROWTYPE;
  checked timestamptz;
  product_count integer;
  findings jsonb;
  changes integer;
  tolerance CONSTANT numeric := 0.000001;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.workspaces WHERE id = p_workspace_id AND status = 'active') THEN
    RAISE EXCEPTION 'Active workspace required';
  END IF;
  -- Serialize overlapping runs, including the very first check. Stock writers
  -- do not acquire this lock. Read the prior result only after acquiring it.
  PERFORM pg_advisory_xact_lock(hashtextextended('warehouse-stock-check:' || p_workspace_id, 0));
  SELECT * INTO previous FROM public.warehouse_stock_checks WHERE workspace_id = p_workspace_id;
  checked := clock_timestamp();

  -- All quantities come from one statement snapshot. Aggregate separately to
  -- avoid multiplying ledger rows by the number of batches for a product.
  WITH ledger AS (
    SELECT warehouse_product_id AS id, sum(quantity) AS qty
    FROM public.warehouse_stock_ledger
    WHERE workspace_id = p_workspace_id
    GROUP BY warehouse_product_id
  ), batches AS (
    SELECT warehouse_product_id AS id,
      sum(current_qty) FILTER (WHERE current_qty > 0) AS visible,
      count(*) FILTER (WHERE current_qty < -tolerance) AS negatives,
      sum(current_qty) FILTER (WHERE current_qty < -tolerance) AS deficit
    FROM public.warehouse_batches
    WHERE workspace_id = p_workspace_id AND is_active
    GROUP BY warehouse_product_id
  ), balances AS MATERIALIZED (
    SELECT p.id AS product_id, p.name AS product_name, p.entity, p.warehouse, p.unit,
      coalesce(l.qty, 0) AS ledger_qty, coalesce(b.visible, 0) AS batch_qty,
      coalesce(b.visible, 0) - coalesce(l.qty, 0) AS gap,
      coalesce(b.negatives, 0) AS negative_count, coalesce(b.deficit, 0) AS negative_qty
    FROM public.warehouse_products p
    LEFT JOIN ledger l ON l.id = p.id
    LEFT JOIN batches b ON b.id = p.id
    WHERE p.owner_workspace_id = p_workspace_id AND p.is_active
  ), prior AS (
    SELECT * FROM jsonb_to_recordset(previous.issues) AS item(
      product_id integer, gap numeric, negative_count bigint, negative_qty numeric,
      first_seen_at timestamptz, changed_at timestamptz, status text
    )
  ), flagged AS (
    SELECT b.*, coalesce(a.first_seen_at, checked) AS first_seen_at,
      a.changed_at AS prior_change, a.status AS prior_status,
      CASE
        WHEN previous.checked_at IS NULL THEN 'baseline'
        WHEN a.product_id IS NULL THEN 'new'
        WHEN abs(b.gap - a.gap) > tolerance
          OR (abs(b.gap) > tolerance) <> (abs(a.gap) > tolerance)
          OR b.negative_count <> a.negative_count
          OR abs(b.negative_qty - a.negative_qty) > tolerance THEN 'changed'
      END AS transition
    FROM balances b LEFT JOIN prior a USING (product_id)
    WHERE abs(b.gap) > tolerance OR b.negative_count > 0
  ), report AS (
    SELECT product_id, product_name, entity, warehouse, unit, ledger_qty, batch_qty,
      gap, abs(gap) > tolerance AS has_gap, negative_count, negative_qty, first_seen_at,
      coalesce(transition, prior_status) AS status,
      CASE WHEN transition IS NULL THEN prior_change ELSE checked END AS changed_at
    FROM flagged
  )
  SELECT (SELECT count(*) FROM balances),
    coalesce(jsonb_agg(to_jsonb(r) ORDER BY changed_at DESC, abs(gap) DESC, product_id), '[]'::jsonb),
    count(*) FILTER (WHERE changed_at = checked AND status <> 'baseline')
  INTO product_count, findings, changes
  FROM report r;

  INSERT INTO public.warehouse_stock_checks(workspace_id, baseline_at, checked_at, products_checked, issues)
  VALUES (p_workspace_id, coalesce(previous.baseline_at, checked), checked, product_count, findings)
  ON CONFLICT (workspace_id) DO UPDATE SET
    checked_at = excluded.checked_at, products_checked = excluded.products_checked, issues = excluded.issues;

  RETURN jsonb_build_object('products', product_count, 'flagged', jsonb_array_length(findings),
    'new_or_changed', changes, 'checked_at', checked);
END;
$$;

REVOKE ALL ON FUNCTION public.check_warehouse_stock(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_warehouse_stock(uuid) TO service_role;
