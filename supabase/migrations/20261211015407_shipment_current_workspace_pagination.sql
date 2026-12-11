-- Let the current-period Shipment Status scan stop after a page in shipment order.
-- Run outside a transaction. Verify pg_index.indisvalid before recording this migration.
CREATE INDEX CONCURRENTLY idx_scalev_orders_workspace_shipped_time_id
  ON public.scalev_orders (workspace_id, shipped_time, id)
  INCLUDE (completed_time, status)
  WHERE shipped_time IS NOT NULL;
