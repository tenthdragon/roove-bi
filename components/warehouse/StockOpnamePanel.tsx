'use client';

import { useEffect, useState } from 'react';
import { getWarehouseStockOpname, getWarehouseSOSummary } from '@/lib/warehouse-actions';
import { getActiveSOSession, getSOSessionItems } from '@/lib/warehouse-stock-opname-actions';
import { StockOpnameTab, type SORow, type SOSummary, type SOSession, type SOSessionItem } from './StockOpnameTab';

type Snapshot = {
  soData: SORow[];
  soSummary: SOSummary[];
  session: SOSession | null;
  sessionItems: SOSessionItem[];
};

async function loadSnapshot(workspaceId: string): Promise<Snapshot> {
  const [soData, soSummary, session] = await Promise.all([
    getWarehouseStockOpname(), getWarehouseSOSummary(), getActiveSOSession(),
  ]);
  if (soData.some(row => row.workspace_id !== workspaceId) ||
      soSummary.some(row => row.workspace_id !== workspaceId)) {
    throw new Error('Workspace berubah.');
  }
  if (!session) return { soData, soSummary, session: null, sessionItems: [] };
  if (session.workspace_id !== workspaceId || !['counting', 'reviewing'].includes(session.status)) {
    throw new Error('Sesi stock opname tidak sesuai.');
  }
  const sessionItems = await getSOSessionItems(session.id);
  if (!sessionItems.length || sessionItems.some(row =>
    row.session_id !== session.id || row.workspace_id !== workspaceId
  )) throw new Error('Item tidak sesuai dengan sesi stock opname.');
  return { soData, soSummary, session, sessionItems };
}

// The parent remounts this boundary on workspace changes and every refresh.
// No edit or approval control exists until the entire snapshot is available.
export function StockOpnamePanel({ workspaceId, onRefresh, expandedSO, setExpandedSO }: {
  workspaceId: string;
  onRefresh: () => void;
  expandedSO: string | null;
  setExpandedSO: (value: string | null) => void;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | 'failed' | null>(null);
  useEffect(() => {
    let active = true;
    loadSnapshot(workspaceId).then(
      data => { if (active) setSnapshot(data); },
      () => { if (active) setSnapshot('failed'); },
    );
    return () => { active = false; };
  }, [workspaceId]);

  if (!snapshot) return <div role="status">Memuat data stock opname...</div>;
  if (snapshot === 'failed') return (
    <div role="alert" style={{ color: 'var(--tone-red)' }}>
      Gagal memuat stock opname. Muat ulang sebelum melanjutkan.{' '}
      <button type="button" onClick={onRefresh}>Coba lagi</button>
    </div>
  );
  return <StockOpnameTab {...snapshot} expandedSO={expandedSO} setExpandedSO={setExpandedSO} onRefresh={onRefresh} />;
}
