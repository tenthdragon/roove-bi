'use client';

import { useMemo, useState } from 'react';
import { fmtRupiah } from '@/lib/utils';
import { toneText } from '@/lib/theme-tones';
import { CATEGORY_COLORS, fullDateID } from '@/lib/warehouse-display';
import { KPICard } from './WarehousePrimitives';

export interface WarehouseBatchRow {
  batch_id: number;
  product_name: string | null;
  category: string;
  batch_code: string | null;
  current_qty: number | string;
  price_list: number | string | null;
  expired_date: string | null;
  days_remaining: number | null;
  expiry_status: string;
}

type BatchSortColumn = 'product_name' | 'category' | 'batch_code' | 'current_qty'
  | 'nilai' | 'expired_date' | 'days_remaining' | 'expiry_status';

export function BatchTab({ data, searchQuery, setSearchQuery }: {
  data: WarehouseBatchRow[]; searchQuery: string; setSearchQuery: (v: string) => void;
}) {
  const [sortCol, setSortCol] = useState<BatchSortColumn>('days_remaining');
  const [sortAsc, setSortAsc] = useState(true);

  const handleSort = (col: BatchSortColumn) => {
    if (sortCol === col) setSortAsc(!sortAsc);
    else { setSortCol(col); setSortAsc(true); }
  };

  const filtered = useMemo(() => {
    let result = data;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(r => r.product_name?.toLowerCase().includes(q) || r.batch_code?.toLowerCase().includes(q));
    }
    // Sort
    const dir = sortAsc ? 1 : -1;
    result = [...result].sort((a, b) => {
      let av = sortCol === 'nilai' ? Number(a.current_qty) * Number(a.price_list || 0) : a[sortCol];
      let bv = sortCol === 'nilai' ? Number(b.current_qty) * Number(b.price_list || 0) : b[sortCol];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'string') return av.localeCompare(String(bv)) * dir;
      return (Number(av) - Number(bv)) * dir;
    });
    return result;
  }, [data, searchQuery, sortCol, sortAsc]);

  const statusConfig: Record<string, { bg: string; color: string; label: string }> = {
    expired: { bg: 'var(--badge-red-bg)', color: 'var(--tone-red)', label: 'Expired' },
    critical: { bg: 'var(--badge-yellow-bg)', color: 'var(--tone-amber)', label: 'Critical' },
    warning: { bg: '#713f12', color: 'var(--tone-amber)', label: 'Warning' },
    safe: { bg: 'var(--badge-green-bg)', color: 'var(--tone-emerald)', label: 'Aman' },
    no_expiry: { bg: 'var(--bg-deep)', color: 'var(--text-secondary)', label: 'No Expiry' },
  };

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { expired: 0, critical: 0, warning: 0, safe: 0, no_expiry: 0 };
    data.forEach(r => { counts[r.expiry_status] = (counts[r.expiry_status] || 0) + 1; });
    return counts;
  }, [data]);

  const columns: { key: BatchSortColumn; label: string; align: 'left' | 'right' }[] = [
    { key: 'product_name', label: 'Produk', align: 'left' },
    { key: 'category', label: 'Kategori', align: 'left' },
    { key: 'batch_code', label: 'Batch', align: 'left' },
    { key: 'current_qty', label: 'Qty', align: 'right' },
    { key: 'nilai', label: 'Nilai', align: 'right' },
    { key: 'expired_date', label: 'Expired', align: 'right' },
    { key: 'days_remaining', label: 'Sisa Hari', align: 'right' },
    { key: 'expiry_status', label: 'Status', align: 'left' },
  ];

  return (
    <>
      {/* Status overview */}
      <div style={{ display: 'flex', gap: 12, marginBottom: 20, flexWrap: 'wrap' }}>
        {Object.entries(statusConfig).map(([key, cfg]) => (
          <KPICard key={key} label={cfg.label} value={String(statusCounts[key] || 0)} color={cfg.color} />
        ))}
      </div>

      {/* Search */}
      <div style={{ marginBottom: 12 }}>
        <input type="text" placeholder="Cari produk atau batch..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 13, outline: 'none', width: '100%', maxWidth: 400 }} />
      </div>

      {/* Table */}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {columns.map(c => (
                <th key={c.key} onClick={() => handleSort(c.key)}
                  style={{ padding: '8px 10px', textAlign: c.align, color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap', cursor: 'pointer', userSelect: 'none' }}>
                  {c.label} {sortCol === c.key ? (sortAsc ? '▲' : '▼') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map(r => {
              const cfg = statusConfig[r.expiry_status] || statusConfig.safe;
              const nilai = Number(r.current_qty) * Number(r.price_list || 0);
              return (
                <tr key={r.batch_id} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                  <td style={{ padding: '6px 10px', color: 'var(--text)', fontWeight: 500, whiteSpace: 'nowrap' }}>{r.product_name}</td>
                  <td style={{ padding: '6px 10px' }}>
                    <span style={{ padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: CATEGORY_COLORS[r.category] ? `color-mix(in srgb, ${CATEGORY_COLORS[r.category]} 12%, transparent)` : 'var(--bg-deep)', color: toneText(CATEGORY_COLORS[r.category] || 'var(--text-secondary)') }}>{r.category}</span>
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontFamily: 'monospace', fontSize: 11 }}>{r.batch_code}</td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: 'var(--text)' }}>
                    {Number(r.current_qty).toLocaleString('id-ID')}
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontSize: 11, color: 'var(--text-secondary)' }}>
                    {nilai > 0 ? fmtRupiah(nilai) : '-'}
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--text)' }}>
                    {r.expired_date ? fullDateID(r.expired_date) : '-'}
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: toneText(cfg.color) }}>
                    {r.days_remaining != null ? r.days_remaining : '-'}
                  </td>
                  <td style={{ padding: '6px 10px' }}>
                    <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: cfg.bg, color: toneText(cfg.color) }}>
                      {cfg.label}
                    </span>
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr><td colSpan={8} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>Belum ada batch tercatat. Buat batch dan catat stock IN untuk melihat data.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
