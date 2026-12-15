'use client';

import { useMemo, useState } from 'react';
import { CATEGORY_COLORS } from '@/lib/warehouse-display';
import { usePermissions } from '@/lib/PermissionsContext';
import { fmtCompact, fmtRupiah } from '@/lib/utils';
import { toneText } from '@/lib/theme-tones';
import { KPICard } from './WarehousePrimitives';
import type { StockBalanceRow } from './stock-types';
import { StockMovementModal } from './StockMovementModal';

export function StockBalanceTab({ data, searchQuery, setSearchQuery, categoryFilter, setCategoryFilter, onRefresh }: {
  data: StockBalanceRow[]; searchQuery: string; setSearchQuery: (v: string) => void;
  categoryFilter: string; setCategoryFilter: (v: string) => void;
  onRefresh: () => void;
}) {
  const { can } = usePermissions();
  const [showModal, setShowModal] = useState(false);
  const [modalMode, setModalMode] = useState<'in' | 'out' | 'transfer' | 'convert' | 'dispose'>('in');
  const [hideZeroStock, setHideZeroStock] = useState(false);

  const [warehouseFilter, setWarehouseFilter] = useState('all');

  const categories = useMemo(() => {
    const cats = new Set<string>();
    data.forEach(r => r.category && cats.add(r.category));
    return Array.from(cats).sort();
  }, [data]);

  const warehouses = useMemo(() => {
    const whs = new Set<string>();
    data.forEach(r => {
      if (r.warehouse && r.entity) whs.add(`${r.warehouse} - ${r.entity}`);
    });
    return Array.from(whs).sort();
  }, [data]);

  const filtered = useMemo(() => {
    let result = data;
    if (warehouseFilter !== 'all') result = result.filter(r => `${r.warehouse} - ${r.entity}` === warehouseFilter);
    if (categoryFilter !== 'all') result = result.filter(r => r.category === categoryFilter);
    if (hideZeroStock) result = result.filter(r => Number(r.current_stock || 0) !== 0);
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      result = result.filter(r => r.product_name?.toLowerCase().includes(q));
    }
    return result;
  }, [data, categoryFilter, hideZeroStock, searchQuery, warehouseFilter]);

  const totalStock = filtered.reduce((s, r) => s + Number(r.current_stock || 0), 0);
  const totalValue = filtered.reduce((s, r) => s + Number(r.stock_value || 0), 0);
  const needsReorder = filtered.filter(r => r.needs_reorder).length;
  const productCount = filtered.length;

  return (
    <>
      <div style={{ display: 'flex', gap: 12, marginBottom: 20, flexWrap: 'wrap' }}>
        <KPICard label="Total Produk" value={String(productCount)} color="#8b5cf6" />
        <KPICard label="Total Stock" value={fmtCompact(totalStock)} color="var(--accent)" />
        <KPICard label="Nilai Stock" value={fmtRupiah(totalValue)} color="var(--green)" />
        <KPICard label="Perlu Reorder" value={String(needsReorder)} color={needsReorder > 0 ? 'var(--red)' : 'var(--green)'} />
      </div>

      {/* Action buttons + Filters */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        {can('wh:stock_masuk') && <button onClick={() => { setModalMode('in'); setShowModal(true); }}
          style={{ padding: '6px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: 'var(--green-solid)', color: '#fff' }}>
          + Stock Masuk
        </button>}
        {can('wh:transfer') && <button onClick={() => { setModalMode('transfer'); setShowModal(true); }}
          style={{ padding: '6px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: '#0e7490', color: '#fff' }}>
          Transfer
        </button>}
        {can('wh:stock_keluar') && <button onClick={() => { setModalMode('out'); setShowModal(true); }}
          style={{ padding: '6px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: '#c2410c', color: '#fff' }}>
          Stock Keluar
        </button>}
        {can('wh:dispose') && <button onClick={() => { setModalMode('dispose'); setShowModal(true); }}
          style={{ padding: '6px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: 'var(--red-solid)', color: '#fff' }}>
          Dispose
        </button>}
        <div style={{ flex: 1 }} />
        <input type="text" placeholder="Cari produk..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 13, outline: 'none', minWidth: 200 }} />
        <select value={warehouseFilter} onChange={(e) => setWarehouseFilter(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 13, outline: 'none' }}>
          <option value="all">Semua Gudang</option>
          {warehouses.map(w => <option key={w} value={w}>{w}</option>)}
        </select>
        <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 13, outline: 'none' }}>
          <option value="all">Semua Kategori</option>
          {categories.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 12, cursor: 'pointer', userSelect: 'none' }}>
          <input
            type="checkbox"
            checked={hideZeroStock}
            onChange={(e) => setHideZeroStock(e.target.checked)}
            style={{ margin: 0 }}
          />
          Sembunyikan saldo 0
        </label>
      </div>

      {/* Stock Movement Modal */}
      {showModal && (
        <StockMovementModal mode={modalMode} onClose={() => setShowModal(false)} onSuccess={() => { setShowModal(false); onRefresh(); }} />
      )}

      {/* Table */}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {['No', 'Produk', 'Kategori', 'Gudang', 'Stock', 'Satuan', 'Harga', 'Nilai', 'Status'].map(h => (
                <th key={h} style={{ padding: '8px 10px', textAlign: ['Produk', 'Kategori', 'Gudang', 'Satuan', 'Status'].includes(h) ? 'left' : 'right', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map((r, i) => (
              <tr key={r.product_id} style={{ borderBottom: '1px solid var(--bg-deep)', background: r.needs_reorder ? 'rgba(239,68,68,0.05)' : 'transparent' }}>
                <td style={{ padding: '6px 10px', textAlign: 'right', color: 'var(--text-muted)', fontFamily: 'monospace' }}>{i + 1}</td>
                <td style={{ padding: '6px 10px', color: 'var(--text)', fontWeight: 500, whiteSpace: 'nowrap' }}>{r.product_name}</td>
                <td style={{ padding: '6px 10px' }}>
                  <span style={{ padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: CATEGORY_COLORS[r.category] ? `color-mix(in srgb, ${CATEGORY_COLORS[r.category]} 12%, transparent)` : 'var(--bg-deep)', color: toneText(CATEGORY_COLORS[r.category] || 'var(--text-secondary)') }}>{r.category}</span>
                </td>
                <td style={{ padding: '6px 10px', fontSize: 11 }}>
                  <span style={{ padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: 'var(--bg-deep)', color: 'var(--text)' }}>{r.warehouse} - {r.entity}</span>
                </td>
                <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: Number(r.current_stock) < 0 ? 'var(--red)' : 'var(--text)' }}>
                  {Number(r.current_stock).toLocaleString('id-ID')}
                </td>
                <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11 }}>{r.unit}</td>
                <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--text-secondary)' }}>{r.price_list > 0 ? fmtRupiah(r.price_list) : '-'}</td>
                <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--text)' }}>{r.stock_value > 0 ? fmtRupiah(r.stock_value) : '-'}</td>
                <td style={{ padding: '6px 10px' }}>
                  {r.needs_reorder ? (
                    <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: 'var(--badge-red-bg)', color: 'var(--tone-red)' }}>Reorder</span>
                  ) : (
                    <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: 'var(--badge-green-bg)', color: 'var(--tone-emerald)' }}>OK</span>
                  )}
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr><td colSpan={9} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>Belum ada data stock. Tambahkan batch dan catat movement untuk melihat saldo.</td></tr>
            )}
          </tbody>
          {filtered.length > 0 && (
            <tfoot>
              <tr style={{ borderTop: '2px solid var(--border)' }}>
                <td colSpan={4} style={{ padding: '8px 10px', fontWeight: 700, color: 'var(--text)' }}>Total</td>
                <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--text)' }}>{totalStock.toLocaleString('id-ID')}</td>
                <td /><td />
                <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--text)' }}>{fmtRupiah(totalValue)}</td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </>
  );
}
