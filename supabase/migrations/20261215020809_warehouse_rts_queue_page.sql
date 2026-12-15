-- One snapshot for workspace totals and a bounded page. Only load details for displayed headers.
CREATE FUNCTION public.warehouse_rts_queue_page(
  p_workspace_id uuid, p_status text, p_search text, p_before_at timestamptz, p_before_id bigint
) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH params AS (
    SELECT lower(btrim(coalesce(p_search, ''))) AS term
  ), totals AS (
    SELECT count(*) FILTER (WHERE status = 'pending') AS pending,
           count(*) FILTER (WHERE status = 'completed') AS completed,
           coalesce(sum(expected_total_qty) FILTER (WHERE status = 'pending'), 0) AS qty
    FROM public.warehouse_rts_verifications WHERE workspace_id = p_workspace_id
  ), candidates AS MATERIALIZED (
    SELECT h.id, h.triggered_at
    FROM public.warehouse_rts_verifications h CROSS JOIN params
    WHERE h.workspace_id = p_workspace_id
      AND (p_status = 'all' OR h.status = p_status)
      AND (p_before_at IS NULL OR (h.triggered_at, h.id) < (p_before_at, p_before_id))
      AND (term = '' OR strpos(lower(concat_ws(' ', h.order_id, h.business_code, h.order_status, h.scope)), term) > 0
        OR h.id IN (
          SELECT i.verification_id
          FROM public.warehouse_rts_verification_items i
          LEFT JOIN public.warehouse_products p ON p.id = i.warehouse_product_id AND p.owner_workspace_id = p_workspace_id
          CROSS JOIN params search
          CROSS JOIN LATERAL (SELECT split_part(i.notes, '[RTS_META]', -1) AS meta) m
          WHERE i.workspace_id = p_workspace_id AND search.term <> ''
            AND (strpos(lower(p.name), search.term) > 0
              OR strpos(lower(i.scalev_product_summary), search.term) > 0
              -- Only search allocation names, never user notes. Tolerate malformed legacy metadata.
              OR CASE WHEN strpos(i.notes, '[RTS_META]') > 0 AND pg_input_is_valid(m.meta, 'jsonb')
                 THEN EXISTS (
                   SELECT FROM jsonb_path_query(m.meta::jsonb, '$.allocations[*].warehouse_product_name') AS a(name)
                   WHERE strpos(lower(a.name #>> '{}'), search.term) > 0
                 ) ELSE false END)
        ))
    ORDER BY h.triggered_at DESC, h.id DESC LIMIT 26
  ), page AS (
    SELECT * FROM candidates ORDER BY triggered_at DESC, id DESC LIMIT 25
  ), details AS (
    SELECT h.id, h.scalev_order_id, h.order_id, h.business_code, h.order_status, h.scope,
           h.status, h.expected_total_qty, h.notes, h.triggered_at, h.completed_at,
           coalesce((
             SELECT jsonb_agg(to_jsonb(item) ORDER BY item.id)
             FROM (
               SELECT i.id, i.warehouse_product_id, i.scalev_product_summary, i.expected_qty,
                      i.restock_qty, i.damaged_qty, i.target_batch_id, i.target_batch_code_snapshot, i.notes,
                      CASE WHEN p.id IS NOT NULL THEN jsonb_build_object('id',p.id,'name',p.name,
                        'category',p.category,'entity',p.entity,'warehouse',p.warehouse,'unit',p.unit) END AS warehouse_products,
                      CASE WHEN b.id IS NOT NULL THEN jsonb_build_object('id',b.id,'batch_code',b.batch_code,
                        'expired_date',b.expired_date,'current_qty',b.current_qty,'is_active',b.is_active) END AS warehouse_batches
               FROM public.warehouse_rts_verification_items i
               LEFT JOIN public.warehouse_products p ON p.id = i.warehouse_product_id AND p.owner_workspace_id = p_workspace_id
               LEFT JOIN public.warehouse_batches b ON b.id = i.target_batch_id AND b.workspace_id = p_workspace_id
               WHERE i.workspace_id = p_workspace_id AND i.verification_id = h.id
             ) item
           ), '[]'::jsonb) AS items
    FROM page JOIN public.warehouse_rts_verifications h ON h.id = page.id AND h.workspace_id = p_workspace_id
  )
  SELECT jsonb_build_object(
    'pendingCount', totals.pending, 'completedCount', totals.completed, 'pendingQty', totals.qty,
    'rows', coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.triggered_at DESC, d.id DESC) FROM details d), '[]'::jsonb),
    'next', CASE WHEN (SELECT count(*) FROM candidates) > 25 THEN
      (SELECT jsonb_build_object('at', triggered_at, 'id', id::text) FROM page ORDER BY triggered_at, id LIMIT 1)
    END
  ) FROM totals;
$$;

REVOKE ALL ON FUNCTION public.warehouse_rts_queue_page(uuid,text,text,timestamptz,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.warehouse_rts_queue_page(uuid,text,text,timestamptz,bigint) TO service_role;
