-- Preserve function identity, grants and workspace access from migration 165.
CREATE OR REPLACE FUNCTION public.get_workspace_daily_shipping_charge_data(
  p_workspace_id UUID,
  p_from DATE,
  p_to DATE
)
RETURNS TABLE(
  date DATE,
  product TEXT,
  channel TEXT,
  shipping_charge NUMERIC
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH access_check AS (
    SELECT
      auth.role() = 'service_role'
      OR public.workspace_can_access(p_workspace_id) AS allowed
  ),
  bounds AS (
    SELECT
      (p_from::TEXT || 'T00:00:00+07:00')::TIMESTAMPTZ AS v_start,
      ((p_to + INTERVAL '1 day')::DATE::TEXT || 'T00:00:00+07:00')::TIMESTAMPTZ AS v_end
  ),
  -- Resolve historical JSON discounts once per eligible order. Without this
  -- boundary PostgreSQL can inline the expression into both filter and charge.
  eligible_orders AS MATERIALIZED (
    SELECT
      so.id,
      DATE(so.shipped_time AT TIME ZONE 'Asia/Jakarta') AS ship_date,
      COALESCE(so.shipping_cost, 0) AS shipping_gross_amount,
      COALESCE(
        so.shipping_discount,
        public.parse_scalev_money_text(so.raw_data::jsonb ->> 'shipping_discount'),
        public.parse_scalev_money_text(
          so.raw_data::jsonb -> 'message_variables' ->> 'shipping_discount'
        )
      ) AS shipping_discount_resolved
    FROM public.scalev_orders so
    CROSS JOIN bounds b
    CROSS JOIN access_check ac
    WHERE ac.allowed
      AND so.workspace_id = p_workspace_id
      AND so.status IN ('shipped', 'completed')
      AND so.shipped_time IS NOT NULL
      AND so.shipped_time >= b.v_start
      AND so.shipped_time < b.v_end
      AND COALESCE(so.shipping_cost, 0) > 0
      AND NOT (
        COALESCE(so.source_class, '') = 'marketplace'
        OR COALESCE(so.source, '') = 'marketplace_api_upload'
        OR LOWER(COALESCE(so.payment_method, '')) = 'marketplace'
        OR LOWER(COALESCE(so.financial_entity, '')) IN ('shopee', 'tiktok')
        OR LOWER(COALESCE(so.platform, '')) IN ('shopee', 'tiktok')
      )
  ),
  filtered_orders AS (
    SELECT
      eo.id,
      eo.ship_date,
      LEAST(
        GREATEST(COALESCE(eo.shipping_discount_resolved, 0), 0::NUMERIC),
        eo.shipping_gross_amount
      ) AS shipping_charge_amount
    FROM eligible_orders eo
    WHERE COALESCE(eo.shipping_discount_resolved, 0) > 0
  ),
  line_rollup AS (
    SELECT
      fo.id,
      fo.ship_date,
      fo.shipping_charge_amount,
      COALESCE(sol.product_type, 'Unknown') AS product,
      COALESCE(sol.sales_channel, 'Unknown') AS channel,
      COUNT(*)::BIGINT AS line_count,
      SUM(
        GREATEST(
          COALESCE(sol.product_price_bt, 0) - COALESCE(sol.discount_bt, 0),
          0::NUMERIC
        )
      ) AS line_net_amount
    FROM public.scalev_order_lines sol
    JOIN filtered_orders fo
      ON fo.id = sol.scalev_order_id
    WHERE sol.workspace_id = p_workspace_id
    GROUP BY
      fo.id,
      fo.ship_date,
      fo.shipping_charge_amount,
      COALESCE(sol.product_type, 'Unknown'),
      COALESCE(sol.sales_channel, 'Unknown')
  ),
  -- Keep the order totals on each grouped line, avoiding two joins back
  -- to the same orders and a second scan of the grouped lines.
  allocated AS (
    SELECT
      lr.*,
      SUM(lr.line_count) OVER by_order AS order_line_count,
      SUM(lr.line_net_amount) OVER by_order AS order_line_net_total
    FROM line_rollup lr
    WINDOW by_order AS (PARTITION BY lr.id)
  )
  SELECT
    lr.ship_date,
    lr.product,
    lr.channel,
    SUM(
      CASE
        WHEN COALESCE(lr.order_line_net_total, 0) > 0
          THEN lr.shipping_charge_amount
            * (lr.line_net_amount / lr.order_line_net_total)
        WHEN COALESCE(lr.order_line_count, 0) > 0
          THEN lr.shipping_charge_amount
            * (lr.line_count::NUMERIC / lr.order_line_count::NUMERIC)
        ELSE 0::NUMERIC
      END
    )
  FROM allocated lr
  GROUP BY lr.ship_date, lr.product, lr.channel
  ORDER BY lr.ship_date, lr.product, lr.channel;
$$;
