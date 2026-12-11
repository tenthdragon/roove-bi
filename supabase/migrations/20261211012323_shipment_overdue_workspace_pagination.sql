-- Let Shipment Status page through open shipments in workspace and ID order.
-- Run outside a transaction. Verify pg_index.indisvalid before recording this migration.
CREATE INDEX CONCURRENTLY idx_scalev_orders_workspace_open_shipment_id
  ON public.scalev_orders (workspace_id, id)
  INCLUDE (shipped_time, completed_time, status)
  WHERE shipped_time IS NOT NULL AND completed_time IS NULL;
