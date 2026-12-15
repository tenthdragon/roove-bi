'use client';

import { toneText } from '@/lib/theme-tones';
import { useMemo, useState } from 'react';
import { usePermissions } from '@/lib/PermissionsContext';
import { approveStockReclassRequest, rejectStockReclassRequest } from '@/lib/warehouse-reclass-actions';
import type { OperationalProfile, StockReclassRow } from '@/lib/warehouse-reclass-types';
import { fmtDateTime } from '@/lib/warehouse-display';
import { KPICard } from './WarehousePrimitives';
import { stockErrorMessage } from './stock-form';
import { StockReclassRequestModal } from './StockReclassRequestModal';

export function StockReclassTab({ data, onRefresh }: { data: StockReclassRow[]; onRefresh: () => void }) {
  const { can } = usePermissions();
  const [showModal, setShowModal] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [actioningId, setActioningId] = useState<number | null>(null);

  const filtered = useMemo(() => {
    if (statusFilter === 'all') return data;
    return data.filter(r => r.status === statusFilter);
  }, [data, statusFilter]);

  const requestedCount = data.filter(r => r.status === 'requested').length;
  const appliedCount = data.filter(r => r.status === 'applied').length;
  const rejectedCount = data.filter(r => r.status === 'rejected').length;

  const statusColor = (status: string) => {
    if (status === 'requested') return { bg: 'rgba(245,158,11,0.15)', fg: 'var(--tone-amber)', label: 'Menunggu Approval' };
    if (status === 'applied') return { bg: 'rgba(16,185,129,0.15)', fg: 'var(--tone-emerald)', label: 'Applied' };
    return { bg: 'rgba(239,68,68,0.15)', fg: 'var(--tone-red)', label: 'Rejected' };
  };

  const readinessSummary = (profile: OperationalProfile | null) => {
    if (!profile) return { brandReady: false, mappingReady: false };
    return {
      brandReady: Boolean(profile.brand_id),
      mappingReady: Number(profile.active_scalev_mapping_count || 0) > 0,
    };
  };

  const handleApprove = async (id: number) => {
    if (!confirm('Approve dan apply reklasifikasi stock ini sekarang?')) return;
    setActioningId(id);
    try {
      await approveStockReclassRequest(id);
      onRefresh();
    } catch (e) {
      alert('Gagal approve: ' + stockErrorMessage(e, 'Unknown error'));
    } finally {
      setActioningId(null);
    }
  };

  const handleReject = async (id: number) => {
    const reason = prompt('Alasan reject (opsional):', '');
    if (reason === null) return;
    setActioningId(id);
    try {
      await rejectStockReclassRequest(id, reason || undefined);
      onRefresh();
    } catch (e) {
      alert('Gagal reject: ' + stockErrorMessage(e, 'Unknown error'));
    } finally {
      setActioningId(null);
    }
  };

  return (
    <>
      <div style={{ display: 'flex', gap: 12, marginBottom: 20, flexWrap: 'wrap' }}>
        <KPICard label="Pending" value={String(requestedCount)} color="#f59e0b" />
        <KPICard label="Applied" value={String(appliedCount)} color="var(--green)" />
        <KPICard label="Rejected" value={String(rejectedCount)} color="var(--red)" />
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        {can('wh:reclass_request') && (
          <button
            onClick={() => setShowModal(true)}
            style={{ padding: '6px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: '#7c3aed', color: '#fff' }}
          >
            + Request Reklasifikasi
          </button>
        )}
        <div style={{ flex: 1 }} />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 13, outline: 'none' }}
        >
          <option value="all">Semua Status</option>
          <option value="requested">Pending</option>
          <option value="applied">Applied</option>
          <option value="rejected">Rejected</option>
        </select>
      </div>

      {showModal && (
        <StockReclassRequestModal
          onClose={() => setShowModal(false)}
          onSuccess={() => {
            setShowModal(false);
            onRefresh();
          }}
        />
      )}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {['No', 'Status', 'Dari', 'Ke', 'Qty', 'Batch', 'Readiness', 'Diminta Oleh', 'Waktu', 'Catatan', 'Aksi'].map(h => (
                <th key={h} style={{ padding: '8px 10px', textAlign: ['No', 'Qty'].includes(h) ? 'right' : 'left', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map((row, i) => {
              const badge = statusColor(row.status);
              const requester = row.requested_by_profile?.full_name || row.requested_by_profile?.email || '-';
              const decidedBy = row.status === 'applied'
                ? (row.approved_by_profile?.full_name || row.approved_by_profile?.email || '-')
                : row.status === 'rejected'
                  ? (row.rejected_by_profile?.full_name || row.rejected_by_profile?.email || '-')
                  : '-';
              const sourceReady = readinessSummary(row.source_operational_profile);
              const targetReady = readinessSummary(row.target_operational_profile);
              return (
                <tr key={row.id} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                  <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)', fontFamily: 'monospace' }}>{i + 1}</td>
                  <td style={{ padding: '8px 10px' }}>
                    <span style={{ padding: '3px 8px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: badge.bg, color: toneText(badge.fg) }}>{badge.label}</span>
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 220 }}>
                    <div style={{ fontWeight: 600, color: 'var(--text)' }}>{row.source_product_name_snapshot}</div>
                    <div style={{ fontSize: 11, color: 'var(--dim)' }}>{row.source_warehouse_snapshot} - {row.source_entity_snapshot} • {row.source_category_snapshot}</div>
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 220 }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 2 }}>
                      <div style={{ fontWeight: 600, color: 'var(--text)' }}>{row.target_product_name_snapshot}</div>
                      {row.target_product_auto_created && (
                        <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: 'rgba(139,92,246,0.18)', color: 'var(--tone-violet)' }}>
                          Auto-created
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--dim)' }}>{row.target_warehouse_snapshot} - {row.target_entity_snapshot} • {row.target_category_snapshot}</div>
                  </td>
                  <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700 }}>{Number(row.quantity || 0).toLocaleString('id-ID')}</td>
                  <td style={{ padding: '8px 10px', color: 'var(--text-secondary)' }}>{row.source_batch_code_snapshot || '-'}</td>
                  <td style={{ padding: '8px 10px', minWidth: 170 }}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                      <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: sourceReady.brandReady ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: sourceReady.brandReady ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
                        Src Brand {sourceReady.brandReady ? 'OK' : 'Missing'}
                      </span>
                      <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: sourceReady.mappingReady ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: sourceReady.mappingReady ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
                        Src Map {sourceReady.mappingReady ? 'OK' : 'Missing'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: targetReady.brandReady ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: targetReady.brandReady ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
                        Tgt Brand {targetReady.brandReady ? 'OK' : 'Missing'}
                      </span>
                      <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: targetReady.mappingReady ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: targetReady.mappingReady ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
                        Tgt Map {targetReady.mappingReady ? 'OK' : 'Missing'}
                      </span>
                    </div>
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 180 }}>
                    <div style={{ color: 'var(--text)' }}>{requester}</div>
                    {row.status !== 'requested' && <div style={{ fontSize: 11, color: 'var(--dim)' }}>Diproses: {decidedBy}</div>}
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 150 }}>
                    <div style={{ color: 'var(--text)' }}>{fmtDateTime(row.requested_at)}</div>
                    {row.applied_at && <div style={{ fontSize: 11, color: 'var(--dim)' }}>Apply: {fmtDateTime(row.applied_at)}</div>}
                    {row.rejected_at && <div style={{ fontSize: 11, color: 'var(--dim)' }}>Reject: {fmtDateTime(row.rejected_at)}</div>}
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 220 }}>
                    <div style={{ color: 'var(--text)' }}>{row.reason}</div>
                    {row.notes && <div style={{ fontSize: 11, color: 'var(--dim)' }}>{row.notes}</div>}
                    {row.target_product_auto_created && <div style={{ fontSize: 11, color: 'var(--tone-violet)' }}>Identity target dibuat otomatis saat request.</div>}
                    {row.rejection_reason && <div style={{ fontSize: 11, color: 'var(--tone-red)' }}>Reject note: {row.rejection_reason}</div>}
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 160 }}>
                    {row.status === 'requested' && can('wh:reclass_approve') ? (
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          onClick={() => handleApprove(row.id)}
                          disabled={actioningId === row.id}
                          style={{ padding: '6px 10px', borderRadius: 6, border: 'none', background: 'var(--green-solid)', color: '#fff', cursor: 'pointer', fontSize: 11, fontWeight: 700, opacity: actioningId === row.id ? 0.7 : 1 }}
                        >
                          Approve
                        </button>
                        <button
                          onClick={() => handleReject(row.id)}
                          disabled={actioningId === row.id}
                          style={{ padding: '6px 10px', borderRadius: 6, border: 'none', background: 'var(--red-solid)', color: '#fff', cursor: 'pointer', fontSize: 11, fontWeight: 700, opacity: actioningId === row.id ? 0.7 : 1 }}
                        >
                          Reject
                        </button>
                      </div>
                    ) : row.ledger_reference_id ? (
                      <span style={{ fontSize: 11, color: 'var(--dim)' }}>{row.ledger_reference_id}</span>
                    ) : (
                      <span style={{ fontSize: 11, color: 'var(--dim)' }}>-</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr><td colSpan={11} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>Belum ada request reklasifikasi.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
