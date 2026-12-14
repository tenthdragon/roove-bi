import { createServiceSupabase } from './service-supabase';
import { requireExplicitWorkspaceId } from './workspace-scope';

// Warehouse inventory exists independently of spreadsheet connections.
// Page the active set and run one comparison at a time, even on cold start.
export async function runStockChecks(service = createServiceSupabase()) {
  let cursor: string | undefined;
  let failures = 0;
  for (;;) {
    let query = service.from('workspaces').select('id').eq('status', 'active').order('id').limit(250);
    if (cursor) query = query.gt('id', cursor);
    const { data: rows, error } = await query.abortSignal(AbortSignal.timeout(30_000));
    if (error || !rows) throw new Error('Gagal memuat workspace aktif untuk pemeriksaan stok');
    if (!rows.length) break;
    for (const row of rows) {
      const workspaceId = requireExplicitWorkspaceId(row.id, 'Pemeriksaan stok');
      try {
        const result = await service.rpc('check_warehouse_stock', { p_workspace_id: workspaceId })
          .abortSignal(AbortSignal.timeout(30_000));
        if (result.error || !result.data) throw new Error(result.error?.code || 'Missing stock check result');
        console.log(JSON.stringify({ workspaceId, ...result.data }));
      } catch (error) {
        failures++;
        console.error('Warehouse stock check failed', workspaceId, error instanceof Error ? error.message : 'Unknown error');
      }
      cursor = workspaceId;
    }
  }
  if (failures) throw new Error(`Pemeriksaan stok gagal untuk ${failures} workspace`);
}
