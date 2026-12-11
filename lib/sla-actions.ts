// lib/sla-actions.ts
'use server';

import { requireDashboardTabAccess } from '@/lib/dashboard-access';
import { createServiceSupabase } from '@/lib/supabase-server';

export interface SlaRow {
  sales_channel: string;
  payment_type: string;
  orders: number;
  avg_days: number;
  median_days: number;
  p90_days: number;
  min_days: number;
  max_days: number;
}

export async function fetchChannelSla(from: string, to: string): Promise<SlaRow[]> {
  const { workspaceId } = await requireDashboardTabAccess('channels', 'Sales Channel');

  const svc = createServiceSupabase();

  const { data, error } = await svc.rpc('get_workspace_channel_sla', {
    p_workspace_id: workspaceId,
    p_from: from,
    p_to: to,
  });

  if (error) {
    console.error('[sla-actions] RPC error:', error.message);
    throw new Error('Gagal memuat data SLA.', { cause: error });
  }

  return (data || []) as SlaRow[];
}
