-- Use the existing workspace/shipped_time index for ITO ScaleV.
-- No summary cache, new index, timeout change, or data rewrite is required.
-- Keep the workspace overload's signature, invoker security, and grants.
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
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT
    mapping.warehouse_product_id,
    product.name,
    product.entity,
    product.category,
    EXTRACT(YEAR FROM orders.shipped_time AT TIME ZONE 'Asia/Jakarta')::int,
    EXTRACT(MONTH FROM orders.shipped_time AT TIME ZONE 'Asia/Jakarta')::int,
    0::numeric,
    SUM(COALESCE(line.quantity, 0) * COALESCE(mapping.deduct_qty_multiplier, 1))
  FROM public.scalev_orders orders
  JOIN public.scalev_order_lines line
    ON line.workspace_id = p_workspace_id
   AND line.scalev_order_id = orders.id
  JOIN public.warehouse_scalev_mapping mapping
    ON mapping.workspace_id = p_workspace_id
   AND mapping.scalev_product_name = line.product_name
   AND mapping.warehouse_product_id IS NOT NULL
   AND mapping.is_ignored = false
  JOIN public.warehouse_products product
    ON product.id = mapping.warehouse_product_id
   AND product.owner_workspace_id = p_workspace_id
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
  GROUP BY mapping.warehouse_product_id, product.name, product.entity, product.category,
    EXTRACT(YEAR FROM orders.shipped_time AT TIME ZONE 'Asia/Jakarta'),
    EXTRACT(MONTH FROM orders.shipped_time AT TIME ZONE 'Asia/Jakarta')
  ORDER BY 5 DESC, 6 DESC, product.name;
$$;

REVOKE ALL ON FUNCTION public.ppic_monthly_movements_scalev(uuid, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ppic_monthly_movements_scalev(uuid, int) TO service_role;
