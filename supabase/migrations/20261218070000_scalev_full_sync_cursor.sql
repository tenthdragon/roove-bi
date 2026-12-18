-- Build as a standalone statement outside a transaction. Record the migration
-- only after verifying indisready, indisvalid and the predicate on scalev_orders.
-- Match the full-sync status list in lib/scalev-sync-runner.ts.
CREATE INDEX CONCURRENTLY idx_scalev_orders_workspace_full_sync_id
  ON public.scalev_orders (workspace_id, id)
  WHERE status IN ('pending', 'ready', 'draft', 'confirmed', 'paid', 'processing', 'in_process');
