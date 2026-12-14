-- Aggregate shipped quantities by Jakarta month and Scalev name before
-- joining live mappings. This keeps mapping fan-out out of the order scan
-- without adding a cache, triggers or indexes on the webhook write path.
CREATE OR REPLACE FUNCTION public.ppic_monthly_movements_scalev(
  p_workspace_id uuid,
  p_months int DEFAULT 6
)
RETURNS TABLE (
  warehouse_product_id int,
  product_name text,
  entity text,
  category text,
  yr int,
  mn int,
  total_in numeric,
  total_out numeric
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public
-- A generic plan estimates the average tenant and can walk the workspace
-- index for nearly every line. Let this statement plan for the actual
-- workspace and period on each call. The setting ends at function exit.
SET plan_cache_mode = force_custom_plan
AS $$
BEGIN
  RETURN QUERY
  WITH monthly_lines AS (
    SELECT
      date_trunc('month', orders.shipped_time AT TIME ZONE 'Asia/Jakarta') AS shipped_month,
      line.product_name,
      SUM(COALESCE(line.quantity, 0)) AS quantity
    FROM public.scalev_orders orders
    JOIN public.scalev_order_lines line
      ON line.workspace_id = p_workspace_id
     AND line.scalev_order_id = orders.id
    WHERE orders.workspace_id = p_workspace_id
      AND orders.status IN ('shipped', 'completed')
      AND orders.shipped_time IS NOT NULL
      -- Preserve the existing cutoff month in the session timezone, including
      -- p_months <= 0 / NULL, then interpret that month's start in Jakarta.
      -- Compare the indexed column directly; do not EXTRACT per order row.
      AND orders.shipped_time >= (
        make_date(
          EXTRACT(YEAR FROM NOW() - (GREATEST(p_months, 1) || ' months')::interval)::int,
          EXTRACT(MONTH FROM NOW() - (GREATEST(p_months, 1) || ' months')::interval)::int,
          1
        )::timestamp AT TIME ZONE 'Asia/Jakarta'
      )
    GROUP BY 1, line.product_name
  )
  SELECT
    mapping.warehouse_product_id,
    product.name,
    product.entity,
    product.category,
    EXTRACT(YEAR FROM line.shipped_month)::int,
    EXTRACT(MONTH FROM line.shipped_month)::int,
    0::numeric,
    SUM(line.quantity * COALESCE(mapping.deduct_qty_multiplier, 1))
  FROM monthly_lines line
  JOIN public.warehouse_scalev_mapping mapping
    ON mapping.workspace_id = p_workspace_id
   AND mapping.scalev_product_name = line.product_name
   AND mapping.warehouse_product_id IS NOT NULL
   AND mapping.is_ignored = false
  JOIN public.warehouse_products product
    ON product.id = mapping.warehouse_product_id
   AND product.owner_workspace_id = p_workspace_id
  GROUP BY mapping.warehouse_product_id, product.name, product.entity, product.category, line.shipped_month
  ORDER BY 5 DESC, 6 DESC, product.name;

END;
$$;

REVOKE ALL ON FUNCTION public.ppic_monthly_movements_scalev(uuid, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ppic_monthly_movements_scalev(uuid, int) TO service_role;
