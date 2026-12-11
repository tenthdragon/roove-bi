'use client';

import { useMemo } from 'react';
import { toneText } from '@/lib/theme-tones';
import {
  MOVEMENT_LABELS, fmtDateTime, fullDateID, formatWarehouseLedgerNote,
  getWarehouseGoLiveDateValue, isWarehouseGoLiveActive,
  type WarehouseGoLiveState, type WarehouseLedgerNote,
} from '@/lib/warehouse-display';
import { PreCutoffNotice } from './WarehousePrimitives';

export interface WarehouseLedgerRow extends WarehouseLedgerNote {
  id: number;
  movement_type: string;
  quantity: number | string;
  running_balance: number | string;
  created_at: string;
  created_by?: string | null;
  warehouse_products?: { name: string | null } | null;
  warehouse_batches?: { batch_code: string | null } | null;
  profiles?: { full_name: string | null; email: string | null } | null;
}

export function LedgerTab({
  data, warehouseGoLive, typeFilter, setTypeFilter, search, setSearch, dateFilter, setDateFilter
}: {
  data: WarehouseLedgerRow[];
  warehouseGoLive: WarehouseGoLiveState;
  typeFilter: string;
  setTypeFilter: (v: string) => void;
  search: string;
  setSearch: (v: string) => void;
  dateFilter: string;
  setDateFilter: (v: string) => void;
}) {
  const warehouseGoLiveDate = getWarehouseGoLiveDateValue(warehouseGoLive);
  const usesPreGoLiveWindow = !isWarehouseGoLiveActive(warehouseGoLive) || !dateFilter || String(dateFilter) <= warehouseGoLiveDate;
  const filtered = useMemo(() => {
    let result = data;
    if (typeFilter !== 'all') {
      result = result.filter(r => r.movement_type === typeFilter);
    }
    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter(r =>
        (r.reference_id || '').toLowerCase().includes(q) ||
        (r.notes || '').toLowerCase().includes(q) ||
        formatWarehouseLedgerNote(r).toLowerCase().includes(q) ||
        (r.warehouse_products?.name || '').toLowerCase().includes(q) ||
        (r.profiles?.full_name || '').toLowerCase().includes(q) ||
        (r.profiles?.email || '').toLowerCase().includes(q)
      );
    }
    return result;
  }, [data, typeFilter, search]);

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    data.forEach(r => {
      counts[r.movement_type] = (counts[r.movement_type] || 0) + 1;
    });
    return counts;
  }, [data]);

  return (
    <>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          type="date"
          value={dateFilter}
          onChange={(e) => setDateFilter(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 12, outline: 'none' }}
        />
        <input type="text" placeholder="Cari order ID, produk, user, catatan..." value={search} onChange={e => setSearch(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 12, outline: 'none', minWidth: 260 }} />
        {(dateFilter || search) && (
          <button
            onClick={() => {
              setDateFilter('');
              setSearch('');
              setTypeFilter('all');
            }}
            style={{
              padding: '6px 12px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'transparent',
              color: 'var(--dim)',
              fontSize: 12,
              cursor: 'pointer',
              fontWeight: 600,
            }}
          >
            Reset
          </button>
        )}
        <button
          onClick={() => setTypeFilter('all')}
          style={{
            padding: '4px 12px', borderRadius: 6, border: `1px solid ${typeFilter === 'all' ? 'var(--accent)' : 'var(--border)'}`,
            background: typeFilter === 'all' ? 'var(--accent-solid)' : 'transparent',
            color: typeFilter === 'all' ? '#fff' : 'var(--dim)', fontSize: 11, cursor: 'pointer', fontWeight: 600,
          }}
        >
          Semua ({data.length})
        </button>
        {Object.entries(MOVEMENT_LABELS).map(([key, cfg]) => (
          <button
            key={key}
            onClick={() => setTypeFilter(typeFilter === key ? 'all' : key)}
            style={{
              padding: '4px 12px', borderRadius: 6, border: `1px solid ${typeFilter === key ? cfg.color : 'var(--border)'}`,
              background: typeFilter === key ? `color-mix(in srgb, ${cfg.color} 12%, transparent)` : 'transparent',
              color: toneText(typeFilter === key ? cfg.color : 'var(--dim)'), fontSize: 11, cursor: 'pointer', fontWeight: 600,
            }}
          >
            {cfg.label} ({typeCounts[key] || 0})
          </button>
        ))}
        {search && <span style={{ fontSize: 11, color: 'var(--dim)' }}>{filtered.length} hasil</span>}
      </div>

      <div style={{ marginBottom: 10, fontSize: 11, color: 'var(--dim)' }}>
        {!dateFilter
          ? 'Menampilkan movement terbaru. Shipment dan rekonsiliasi sistem sebelum warehouse go-live otomatis disembunyikan.'
          : usesPreGoLiveWindow
            ? `Menampilkan movement operasional pada ${fullDateID(dateFilter)}. Shipment dan rekonsiliasi sistem pra-go-live disaring dari tampilan ini.`
            : `Menampilkan movement pada ${fullDateID(dateFilter)}.`}
      </div>

      {usesPreGoLiveWindow && (
        <PreCutoffNotice
          title="Movement Log Operasional"
          body="Mode ini tetap menampilkan jejak kerja warehouse seperti WIP, manual, transfer, reclass, dan disposal. Shipment serta rekonsiliasi sistem sebelum warehouse go-live disembunyikan agar log lama tidak membingungkan operasional."
        />
      )}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {['Waktu', 'Produk', 'Tipe', 'Qty', 'Saldo', 'Batch', 'Referensi', 'Oleh', 'Catatan'].map(h => (
                <th key={h} style={{ padding: '8px 10px', textAlign: ['Produk', 'Tipe', 'Batch', 'Referensi', 'Catatan'].includes(h) ? 'left' : 'right', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map(r => {
              const moveCfg = MOVEMENT_LABELS[r.movement_type] || { label: r.movement_type, color: 'var(--text)' };
              const qty = Number(r.quantity);
              const noteLabel = formatWarehouseLedgerNote(r);
              return (
                <tr key={r.id} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11, whiteSpace: 'nowrap' }}>
                    {fmtDateTime(r.created_at)}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text)', fontWeight: 500, whiteSpace: 'nowrap' }}>
                    {r.warehouse_products?.name || '-'}
                  </td>
                  <td style={{ padding: '6px 10px' }}>
                    <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: `color-mix(in srgb, ${moveCfg.color} 12%, transparent)`, color: toneText(moveCfg.color) }}>
                      {moveCfg.label}
                    </span>
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: qty > 0 ? 'var(--green)' : qty < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                    {qty > 0 ? '+' : ''}{qty.toLocaleString('id-ID')}
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--text)' }}>
                    {Number(r.running_balance).toLocaleString('id-ID')}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11 }}>
                    {r.warehouse_batches?.batch_code || '-'}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11, whiteSpace: 'nowrap' }}>
                    {r.reference_type ? `${r.reference_type}${r.reference_id ? ` #${r.reference_id}` : ''}` : '-'}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11, whiteSpace: 'nowrap' }}>
                    {r.profiles?.full_name || r.profiles?.email || (r.created_by ? '...' : 'System')}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-muted)', fontSize: 11, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {noteLabel || '-'}
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr><td colSpan={9} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>
                {search ? `Tidak ditemukan hasil untuk "${search}"` : 'Belum ada movement tercatat'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
