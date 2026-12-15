'use client';

import { useMemo, useState } from 'react';
import { toneText } from '@/lib/theme-tones';
import { CATEGORY_COLORS, fullDateID, type WarehouseGoLiveState } from '@/lib/warehouse-display';
import { PreCutoffNotice } from './WarehousePrimitives';
import { DailyDeductionLog } from './DailyDeductionLog';
import { DailyDeductionQueue } from './DailyDeductionQueue';
import type { DailyReport } from './useDailySummary';

interface Props {
  report: DailyReport;
  warehouseGoLive: WarehouseGoLiveState;
  onRefresh: () => void;
}

export function DailySummaryTab({ report, warehouseGoLive, onRefresh }: Props) {
  const { date, setDate, isGoLiveDate, operational: showOperationalMovementSummary, movements } = report;
  const data = useMemo(() => movements.data ?? [], [movements.data]);
  const [selectedEntity, setEntityFilter] = useState('all');
  const entities = useMemo(() => {
    const set = new Set<string>();
    data.forEach(r => set.add(r.entity));
    return Array.from(set).sort();
  }, [data]);

  const entityFilter = entities.includes(selectedEntity) ? selectedEntity : 'all';
  const filtered = useMemo(() => {
    if (entityFilter === 'all') return data;
    return data.filter(r => r.entity === entityFilter);
  }, [data, entityFilter]);

  const totals = useMemo(() => {
    return filtered.reduce((acc, r) => ({
      total_in: acc.total_in + r.total_in,
      total_out: acc.total_out + r.total_out,
      total_adjust: acc.total_adjust + r.total_adjust,
      net_change: acc.net_change + r.net_change,
    }), { total_in: 0, total_out: 0, total_adjust: 0, net_change: 0 });
  }, [filtered]);

  return (
    <>
      {/* Controls */}
      <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
        <input type="date" value={date} onChange={e => setDate(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 13 }} />
        <div style={{ flex: 1 }} />
        {!showOperationalMovementSummary ? (
          <span style={{ padding: '4px 10px', borderRadius: 999, border: '1px solid rgba(245,158,11,0.28)', background: 'rgba(245,158,11,0.08)', color: 'var(--tone-amber)', fontSize: 11, fontWeight: 700 }}>
            {isGoLiveDate ? 'Hari go-live warehouse' : 'Mode pra-go-live'}
          </span>
        ) : !movements.data ? null : (
          <>
            <button onClick={() => setEntityFilter('all')}
              style={{ padding: '4px 12px', borderRadius: 6, border: `1px solid ${entityFilter === 'all' ? 'var(--accent)' : 'var(--border)'}`, background: entityFilter === 'all' ? 'var(--accent-solid)' : 'transparent', color: entityFilter === 'all' ? '#fff' : 'var(--dim)', fontSize: 11, cursor: 'pointer', fontWeight: 600 }}>
              Semua ({data.length})
            </button>
            {entities.map(e => (
              <button key={e} onClick={() => setEntityFilter(entityFilter === e ? 'all' : e)}
                style={{ padding: '4px 12px', borderRadius: 6, border: `1px solid ${entityFilter === e ? 'var(--accent)' : 'var(--border)'}`, background: entityFilter === e ? 'var(--accent-solid)' : 'transparent', color: entityFilter === e ? '#fff' : 'var(--dim)', fontSize: 11, cursor: 'pointer', fontWeight: 600 }}>
                {e} ({data.filter(r => r.entity === e).length})
              </button>
            ))}
          </>
        )}
      </div>

      {!showOperationalMovementSummary ? (
        <PreCutoffNotice
          title={isGoLiveDate ? 'Hari Stock Opname / Go-Live' : 'Shipment Pra-Go-Live'}
          body={isGoLiveDate
            ? `Tanggal ini adalah hari stock opname warehouse. Summary movement campuran disembunyikan agar hitungan pagi sebelum SO tidak tercampur shipment yang baru boleh aktif setelah ${warehouseGoLive.notBeforeLabel}. Deduction Summary di bawah tetap bisa dipakai untuk melihat shipment keluar.`
            : `Tanggal ini masih masuk era pra-go-live warehouse. Untuk menghindari kebingungan, halaman ini tidak menampilkan summary movement ledger campuran. Yang tetap dibuka adalah shipment keluar melalui Deduction Summary, sedangkan audit shipment/rekonsiliasi baru dianggap valid mulai ${warehouseGoLive.baselineLabel}.`}
        />
      ) : (
        <>
          {isGoLiveDate && (
              <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(96,165,250,0.22)', background: 'rgba(96,165,250,0.08)', color: 'var(--tone-blue)', fontSize: 11, lineHeight: 1.55 }}>
                Summary movement untuk {fullDateID(date)} hanya menghitung ledger setelah go-live warehouse aktif pada {warehouseGoLive.notBeforeLabel}. Pergerakan sebelum cutoff tetap disembunyikan agar tidak mencampur baseline stock opname.
              </div>
          )}
          {!movements.data ? null : filtered.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)', background: 'var(--card)', borderRadius: 12, border: '1px solid var(--border)' }}>
              {isGoLiveDate ? 'Belum ada pergerakan barang setelah cutoff go-live pada ' : 'Tidak ada pergerakan barang pada '}{date}
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Produk', 'Entity', 'Kategori', 'IN', 'OUT', 'Adjust', 'Net'].map(h => (
                      <th key={h} style={{ padding: '8px 10px', textAlign: ['Produk', 'Entity', 'Kategori'].includes(h) ? 'left' : 'right', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(r => (
                    <tr key={r.product_id} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                      <td style={{ padding: '6px 10px', fontWeight: 500 }}>{r.product_name}</td>
                      <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11 }}>{r.entity}</td>
                      <td style={{ padding: '6px 10px' }}>
                        <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: `color-mix(in srgb, ${CATEGORY_COLORS[r.category] || '#94a3b8'} 12%, transparent)`, color: toneText(CATEGORY_COLORS[r.category] || 'var(--dim)') }}>
                          {r.category}
                        </span>
                      </td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: r.total_in > 0 ? 'var(--green)' : 'var(--text-muted)' }}>
                        {r.total_in > 0 ? `+${r.total_in.toLocaleString('id-ID')}` : '-'}
                      </td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: r.total_out < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                        {r.total_out < 0 ? r.total_out.toLocaleString('id-ID') : '-'}
                      </td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: r.total_adjust !== 0 ? 'var(--tone-violet)' : 'var(--text-muted)' }}>
                        {r.total_adjust !== 0 ? (r.total_adjust > 0 ? '+' : '') + r.total_adjust.toLocaleString('id-ID') : '-'}
                      </td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: r.net_change > 0 ? 'var(--green)' : r.net_change < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                        {r.net_change > 0 ? '+' : ''}{r.net_change.toLocaleString('id-ID')}
                      </td>
                    </tr>
                  ))}
                  <tr style={{ borderTop: '2px solid var(--border)', background: 'var(--bg)' }}>
                    <td colSpan={3} style={{ padding: '8px 10px', fontWeight: 700, fontSize: 11 }}>TOTAL ({filtered.length} produk)</td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--green)' }}>
                      {totals.total_in > 0 ? `+${totals.total_in.toLocaleString('id-ID')}` : '-'}
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--tone-orange)' }}>
                      {totals.total_out < 0 ? totals.total_out.toLocaleString('id-ID') : '-'}
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--tone-violet)' }}>
                      {totals.total_adjust !== 0 ? (totals.total_adjust > 0 ? '+' : '') + totals.total_adjust.toLocaleString('id-ID') : '-'}
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: totals.net_change > 0 ? 'var(--green)' : totals.net_change < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                      {totals.net_change > 0 ? '+' : ''}{totals.net_change.toLocaleString('id-ID')}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {showOperationalMovementSummary && <DailyDeductionQueue key={date} report={report} onRefresh={onRefresh} />}
      <DailyDeductionLog key={'log-' + date} report={report} />
    </>
  );
}
