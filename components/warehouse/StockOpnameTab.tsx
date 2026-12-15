'use client';

import { useEffect, useState } from 'react';
import { usePermissions } from '@/lib/PermissionsContext';
import { toneText } from '@/lib/theme-tones';
import { fmtCompact } from '@/lib/utils';
import { CATEGORY_COLORS, fullDateID } from '@/lib/warehouse-display';
import {
  createStockOpnameSession,
  saveStockOpnameCounts,
  submitSOForReview,
  revertSOToCounting,
  approveStockOpname,
  cancelSOSession,
} from '@/lib/warehouse-stock-opname-actions';
import { KPICard } from './WarehousePrimitives';

export interface SOSession {
  id: number;
  entity: string;
  opname_date: string;
  opname_label: string;
  status: 'counting' | 'reviewing';
}

export interface SOSessionItem {
  id: number;
  product_name: string;
  category: string;
  sebelum_so: number;
  sesudah_so: number | null;
  selisih: number | null;
  is_skipped?: boolean;
}

export interface SORow {
  id: number; warehouse: string; opname_date: string; opname_label: string;
  product_name: string; category: string;
  sebelum_so: number; sesudah_so: number | null; selisih: number; is_skipped?: boolean;
}

export interface SOSummary {
  warehouse: string; opname_date: string; opname_label: string;
  item_count: number; total_abs_selisih: number; items_with_selisih: number;
  total_surplus: number; total_deficit: number;
}

function errorMessage(error: unknown) {
  if (error && typeof error === 'object' && 'message' in error && error.message) {
    return String(error.message);
  }
  return 'Terjadi kesalahan.';
}

export function StockOpnameTab({ soData, soSummary, expandedSO, setExpandedSO, session, sessionItems, onRefresh }: {
  soData: SORow[]; soSummary: SOSummary[];
  expandedSO: string | null; setExpandedSO: (v: string | null) => void;
  session: SOSession | null; sessionItems: SOSessionItem[]; onRefresh: () => void;
}) {
  const { can } = usePermissions();
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newEntity, setNewEntity] = useState('RLB');
  const [newLabel, setNewLabel] = useState('');
  const [newDate, setNewDate] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  });
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [approving, setApproving] = useState(false);
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [skippedItems, setSkippedItems] = useState<Record<number, boolean>>({});

  // Initialize counts from session items
  useEffect(() => {
    if (sessionItems.length > 0) {
      const init: Record<number, string> = {};
      const skipped: Record<number, boolean> = {};
      sessionItems.forEach(item => {
        if (item.sesudah_so != null) init[item.id] = String(item.sesudah_so);
        skipped[item.id] = Boolean(item.is_skipped);
      });
      setCounts(init);
      setSkippedItems(skipped);
    } else {
      setCounts({});
      setSkippedItems({});
    }
  }, [sessionItems]);

  const handleCreate = async () => {
    if (!newLabel.trim()) return;
    setCreating(true);
    try {
      const result = await createStockOpnameSession(newEntity, 'BTN', newLabel.trim(), newDate);
      if (!result.success) {
        alert('Gagal membuat SO: ' + result.error);
        return;
      }
      setShowCreateForm(false);
      setNewLabel('');
      onRefresh();
    } catch (e) {
      alert('Gagal membuat SO: ' + errorMessage(e));
    } finally {
      setCreating(false);
    }
  };

  const handleSaveCounts = async (options?: { requireComplete?: boolean; skipRefresh?: boolean }) => {
    if (!session) return false;
    const requireComplete = options?.requireComplete ?? false;
    const skipRefresh = options?.skipRefresh ?? false;
    setSaving(true);
    try {
      const updates = sessionItems.map(item => {
        const isSkipped = Boolean(skippedItems[item.id]);
        const rawValue = counts[item.id];
        const trimmedValue = typeof rawValue === 'string' ? rawValue.trim() : '';

        if (isSkipped) {
          return {
            id: item.id,
            product_name: item.product_name,
            sesudah_so: null,
            sebelum_so: Number(item.sebelum_so),
            is_skipped: true,
          };
        }

        if (trimmedValue === '') {
          return {
            id: item.id,
            product_name: item.product_name,
            sesudah_so: null,
            sebelum_so: Number(item.sebelum_so),
            is_skipped: false,
          };
        }

        const parsed = Number(trimmedValue);
        return {
          id: item.id,
          product_name: item.product_name,
          sesudah_so: Number.isFinite(parsed) ? parsed : NaN,
          sebelum_so: Number(item.sebelum_so),
          is_skipped: false,
        };
      });

      const invalidItem = updates.find(item => !item.is_skipped && item.sesudah_so != null && (!Number.isFinite(item.sesudah_so) || item.sesudah_so < 0));
      if (invalidItem) {
        alert(`Stok fisik untuk ${invalidItem.product_name} harus berupa angka 0 atau lebih besar.`);
        return false;
      }

      const incompleteItem = requireComplete ? updates.find(item => !item.is_skipped && item.sesudah_so == null) : null;
      if (incompleteItem) {
        alert(`Masih ada item yang belum diisi stok fisiknya, mulai dari ${incompleteItem.product_name}.`);
        return false;
      }

      const result = await saveStockOpnameCounts(
        session.id,
        updates.map(({ id, sesudah_so, sebelum_so, is_skipped }) => ({ id, sesudah_so, sebelum_so, is_skipped }))
      );
      if (!result.success) {
        alert('Gagal menyimpan: ' + result.error);
        return false;
      }

      if (!skipRefresh) onRefresh();
      return true;
    } catch (e) {
      alert('Gagal menyimpan: ' + errorMessage(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSubmitReview = async () => {
    if (!session) return;
    const saved = await handleSaveCounts({ requireComplete: true, skipRefresh: true });
    if (!saved) return;
    try {
      const result = await submitSOForReview(session.id);
      if (!result.success) {
        alert('Gagal submit: ' + result.error);
        return;
      }
      onRefresh();
    } catch (e) {
      alert('Gagal submit: ' + errorMessage(e));
    }
  };

  const handleRevertCounting = async () => {
    if (!session) return;
    try {
      const result = await revertSOToCounting(session.id);
      if (!result.success) {
        alert('Gagal: ' + result.error);
        return;
      }
      onRefresh();
    } catch (e) {
      alert('Gagal: ' + errorMessage(e));
    }
  };

  const handleApprove = async () => {
    if (!session || !confirm('Approve stock opname ini? Stok akan di-adjust sesuai hasil hitung fisik.')) return;
    setApproving(true);
    try {
      const result = await approveStockOpname(session.id);
      if (!result.success) {
        alert('Gagal approve: ' + result.error);
        return;
      }
      const count = result.data?.adjustedCount || 0;
      alert(`Stock opname selesai. ${count} item di-adjust.`);
      onRefresh();
    } catch (e) {
      alert('Gagal approve: ' + errorMessage(e));
    } finally {
      setApproving(false);
    }
  };

  const handleCancel = async () => {
    if (!session || !confirm('Batalkan stock opname ini?')) return;
    try {
      const result = await cancelSOSession(session.id);
      if (!result.success) {
        alert('Gagal: ' + result.error);
        return;
      }
      onRefresh();
    } catch (e) {
      alert('Gagal: ' + errorMessage(e));
    }
  };

  const totalEvents = soSummary.length;
  const totalItemsWithSelisih = soSummary.reduce((s, r) => s + r.items_with_selisih, 0);
  const totalAbsSelisih = soSummary.reduce((s, r) => s + r.total_abs_selisih, 0);
  const skippedCountInCounting = sessionItems.filter(item => Boolean(skippedItems[item.id])).length;

  // ── Active session: Counting Phase ──
  if (session && session.status === 'counting') {
    return (
      <div style={{ background: 'var(--card)', border: '1px solid var(--accent)', borderRadius: 12, padding: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>Blind Count — {session.opname_label}</div>
            <div style={{ fontSize: 12, color: 'var(--dim)' }}>Entity: {session.entity} | {fullDateID(session.opname_date)}</div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {can('wh:opname_manage') && <button onClick={handleCancel} style={{ padding: '6px 14px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--dim)', cursor: 'pointer' }}>Batalkan</button>}
            {can('wh:opname_manage') && <button onClick={() => handleSaveCounts()} disabled={saving} style={{ padding: '6px 14px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', cursor: 'pointer' }}>
              {saving ? 'Menyimpan...' : 'Simpan Draft'}
            </button>}
            {can('wh:opname_manage') && <button onClick={handleSubmitReview} style={{ padding: '6px 14px', fontSize: 12, borderRadius: 6, border: 'none', background: 'var(--accent-solid)', color: '#fff', cursor: 'pointer', fontWeight: 600 }}>
              Selesai Hitung →
            </button>}
          </div>
        </div>
        <div style={{ padding: '8px 12px', background: 'var(--bg)', borderRadius: 8, marginBottom: 16, fontSize: 12, color: 'var(--yellow)' }}>
          Stok sistem sengaja disembunyikan. Masukkan jumlah stok fisik untuk setiap produk, atau centang item yang memang tidak ikut SO.
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 12, color: 'var(--dim)' }}>
            {skippedCountInCounting} / {sessionItems.length} item ditandai tidak ikut SO
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setSkippedItems(Object.fromEntries(sessionItems.map(item => [item.id, true])))}
              style={{ padding: '6px 12px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text)', cursor: 'pointer' }}
            >
              Check All Tidak ikut SO
            </button>
            <button
              type="button"
              onClick={() => setSkippedItems(Object.fromEntries(sessionItems.map(item => [item.id, false])))}
              style={{ padding: '6px 12px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--dim)', cursor: 'pointer' }}
            >
              Reset Pilihan
            </button>
          </div>
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '2px solid var(--border)' }}>
              <th style={{ padding: '8px', textAlign: 'left', color: 'var(--dim)', fontWeight: 600 }}>Produk</th>
              <th style={{ padding: '8px', textAlign: 'left', color: 'var(--dim)', fontWeight: 600, width: 80 }}>Kategori</th>
              <th style={{ padding: '8px', textAlign: 'center', color: 'var(--dim)', fontWeight: 600, width: 120 }}>Tidak ikut SO</th>
              <th style={{ padding: '8px', textAlign: 'right', color: 'var(--dim)', fontWeight: 600, width: 120 }}>Stok Fisik</th>
            </tr>
          </thead>
          <tbody>
            {sessionItems.map(item => {
              const isSkipped = Boolean(skippedItems[item.id]);
              return (
              <tr key={item.id} style={{ borderBottom: '1px solid var(--border)', opacity: isSkipped ? 0.7 : 1, background: isSkipped ? 'rgba(148,163,184,0.08)' : 'transparent' }}>
                <td style={{ padding: '6px 8px', fontWeight: 500 }}>{item.product_name}</td>
                <td style={{ padding: '6px 8px' }}>
                  <span style={{ padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: 'var(--bg-deep)', color: toneText(CATEGORY_COLORS[item.category] || 'var(--text-secondary)') }}>{item.category}</span>
                </td>
                <td style={{ padding: '4px 8px', textAlign: 'center' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--dim)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={isSkipped}
                      onChange={e => setSkippedItems(prev => ({ ...prev, [item.id]: e.target.checked }))}
                    />
                    Skip
                  </label>
                </td>
                <td style={{ padding: '4px 8px', textAlign: 'right' }}>
                  <input
                    type="number"
                    value={counts[item.id] ?? ''}
                    onChange={e => setCounts(prev => ({ ...prev, [item.id]: e.target.value }))}
                    disabled={isSkipped}
                    placeholder="—"
                    style={{ width: 90, padding: '4px 8px', textAlign: 'right', fontFamily: 'monospace', fontSize: 12, background: isSkipped ? 'var(--bg-deep)' : 'var(--bg)', border: '1px solid var(--border)', borderRadius: 6, color: isSkipped ? 'var(--dim)' : 'var(--text)' }}
                  />
                </td>
              </tr>
            )})}
          </tbody>
        </table>
      </div>
    );
  }

  // ── Active session: Reviewing Phase ──
  if (session && session.status === 'reviewing') {
    const itemsWithVariance = sessionItems.filter(i => !i.is_skipped && i.selisih !== 0);
    const skippedCount = sessionItems.filter(i => i.is_skipped).length;
    return (
      <div style={{ background: 'var(--card)', border: '1px solid var(--yellow)', borderRadius: 12, padding: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>Review Variance — {session.opname_label}</div>
            <div style={{ fontSize: 12, color: 'var(--dim)' }}>Entity: {session.entity} | {fullDateID(session.opname_date)} | {itemsWithVariance.length} item berselisih{skippedCount > 0 ? ` | ${skippedCount} item dilewati` : ''}</div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            {can('wh:opname_manage') && <button onClick={handleRevertCounting} style={{ padding: '6px 14px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--dim)', cursor: 'pointer' }}>
              ← Kembali ke Hitung
            </button>}
            {can('wh:opname_approve') && <button onClick={handleApprove} disabled={approving} style={{ padding: '6px 14px', fontSize: 12, borderRadius: 6, border: 'none', background: 'var(--green-solid)', color: '#fff', cursor: 'pointer', fontWeight: 600 }}>
              {approving ? 'Memproses...' : 'Approve & Adjust'}
            </button>}
          </div>
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '2px solid var(--border)' }}>
              {['Produk', 'Kategori', 'Stok Sistem', 'Stok Fisik', 'Selisih'].map(h => (
                <th key={h} style={{ padding: '8px', textAlign: ['Produk', 'Kategori'].includes(h) ? 'left' : 'right', color: 'var(--dim)', fontWeight: 600 }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sessionItems.map(item => {
              if (item.is_skipped) {
                return (
                  <tr key={item.id} style={{ borderBottom: '1px solid var(--border)', background: 'rgba(148,163,184,0.08)' }}>
                    <td style={{ padding: '6px 8px', fontWeight: 500 }}>{item.product_name}</td>
                    <td style={{ padding: '6px 8px' }}>
                      <span style={{ padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: 'var(--bg-deep)', color: toneText(CATEGORY_COLORS[item.category] || 'var(--text-secondary)') }}>{item.category}</span>
                    </td>
                    <td style={{ padding: '6px 8px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--dim)' }}>{Number(item.sebelum_so).toLocaleString('id-ID')}</td>
                    <td style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--dim)', fontWeight: 600 }}>Dilewati</td>
                    <td style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--dim)', fontWeight: 600 }}>-</td>
                  </tr>
                );
              }
              const sel = Number(item.selisih) || 0;
              return (
                <tr key={item.id} style={{ borderBottom: '1px solid var(--border)', background: sel !== 0 ? (sel > 0 ? 'rgba(34,197,94,0.05)' : 'rgba(239,68,68,0.05)') : 'transparent' }}>
                  <td style={{ padding: '6px 8px', fontWeight: 500 }}>{item.product_name}</td>
                  <td style={{ padding: '6px 8px' }}>
                    <span style={{ padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: 'var(--bg-deep)', color: toneText(CATEGORY_COLORS[item.category] || 'var(--text-secondary)') }}>{item.category}</span>
                  </td>
                  <td style={{ padding: '6px 8px', textAlign: 'right', fontFamily: 'monospace' }}>{Number(item.sebelum_so).toLocaleString('id-ID')}</td>
                  <td style={{ padding: '6px 8px', textAlign: 'right', fontFamily: 'monospace' }}>{item.sesudah_so != null ? Number(item.sesudah_so).toLocaleString('id-ID') : '—'}</td>
                  <td style={{ padding: '6px 8px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: sel > 0 ? 'var(--green)' : sel < 0 ? 'var(--red)' : 'var(--text-muted)' }}>
                    {sel > 0 ? '+' : ''}{sel.toLocaleString('id-ID')}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  // ── Default: History + Create Button ──
  return (
    <>
      <div style={{ display: 'flex', gap: 12, marginBottom: 20, flexWrap: 'wrap', alignItems: 'center' }}>
        <KPICard label="Total SO Events" value={String(totalEvents)} color="var(--accent)" />
        <KPICard label="Item dengan Selisih" value={String(totalItemsWithSelisih)} color="var(--yellow)" />
        <KPICard label="Total |Selisih|" value={fmtCompact(totalAbsSelisih)} color="var(--red)" />
      </div>

      {/* Create new SO */}
      {can('wh:opname_manage') && !showCreateForm ? (
        <button onClick={() => setShowCreateForm(true)} style={{ marginBottom: 16, padding: '10px 20px', fontSize: 13, fontWeight: 600, borderRadius: 8, border: '1px dashed var(--accent)', background: 'transparent', color: 'var(--accent)', cursor: 'pointer', width: '100%' }}>
          + Mulai Stock Opname Baru
        </button>
      ) : (
        <div style={{ background: 'var(--card)', border: '1px solid var(--accent)', borderRadius: 12, padding: 16, marginBottom: 16 }}>
          <div style={{ fontSize: 14, fontWeight: 700, marginBottom: 12 }}>Buat Stock Opname Baru</div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>
              <div style={{ fontSize: 11, color: 'var(--dim)', marginBottom: 4 }}>Entity</div>
              <select value={newEntity} onChange={e => setNewEntity(e.target.value)} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 12 }}>
                {['RLB', 'JHN', 'RLT', 'RTI'].map(e => <option key={e} value={e}>{e}</option>)}
              </select>
            </div>
            <div>
              <div style={{ fontSize: 11, color: 'var(--dim)', marginBottom: 4 }}>Tanggal</div>
              <input type="date" value={newDate} onChange={e => setNewDate(e.target.value)} style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 12 }} />
            </div>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontSize: 11, color: 'var(--dim)', marginBottom: 4 }}>Label</div>
              <input value={newLabel} onChange={e => setNewLabel(e.target.value)} placeholder="cth: SO April Minggu 1" style={{ width: '100%', padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontSize: 12 }} />
            </div>
            <button onClick={handleCreate} disabled={creating || !newLabel.trim()} style={{ padding: '6px 16px', borderRadius: 6, border: 'none', background: 'var(--accent-solid)', color: '#fff', cursor: 'pointer', fontWeight: 600, fontSize: 12, opacity: creating || !newLabel.trim() ? 0.5 : 1 }}>
              {creating ? 'Membuat...' : 'Mulai SO'}
            </button>
            <button onClick={() => setShowCreateForm(false)} style={{ padding: '6px 14px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--dim)', cursor: 'pointer', fontSize: 12 }}>Batal</button>
          </div>
        </div>
      )}

      {/* History */}
      {soSummary.length === 0 ? (
        <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12 }}>Belum ada data stock opname</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {soSummary.map(so => {
            const key = `${so.opname_date}|${so.opname_label}`;
            const isExpanded = expandedSO === key;
            const details = soData.filter(r => r.opname_date === so.opname_date && r.opname_label === so.opname_label);
            const hasSelisih = so.items_with_selisih > 0;

            return (
              <div key={key} style={{ background: 'var(--card)', border: `1px solid ${hasSelisih ? '#92400e' : 'var(--border)'}`, borderRadius: 12, overflow: 'hidden' }}>
                <button onClick={() => setExpandedSO(isExpanded ? null : key)}
                  style={{ width: '100%', padding: '12px 16px', border: 'none', cursor: 'pointer', background: 'transparent', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ color: 'var(--text)', fontSize: 13, fontWeight: 600 }}>{so.opname_label}</span>
                    <span style={{ color: 'var(--dim)', fontSize: 11 }}>{fullDateID(so.opname_date)}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{so.item_count} item</span>
                    {hasSelisih && (
                      <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: 'var(--badge-red-bg)', color: 'var(--tone-red)' }}>{so.items_with_selisih} selisih</span>
                    )}
                    <span style={{ color: 'var(--dim)', fontSize: 14, transition: 'transform 0.2s', transform: isExpanded ? 'rotate(180deg)' : 'rotate(0)' }}>&#9660;</span>
                  </div>
                </button>

                {isExpanded && (
                  <div style={{ borderTop: '1px solid var(--border)', padding: '0 16px 12px' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, marginTop: 8 }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--border)' }}>
                          {['Produk', 'Kategori', 'Sebelum SO', 'Sesudah SO', 'Selisih'].map(h => (
                            <th key={h} style={{ padding: '6px 8px', textAlign: ['Produk', 'Kategori'].includes(h) ? 'left' : 'right', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {details.map(d => (
                          <tr key={d.id} style={{ borderBottom: '1px solid var(--bg-deep)', background: d.is_skipped ? 'rgba(148,163,184,0.08)' : d.selisih !== 0 ? 'var(--red-subtle)' : 'transparent' }}>
                            <td style={{ padding: '5px 8px', color: 'var(--text)', fontWeight: 500, whiteSpace: 'nowrap' }}>{d.product_name}</td>
                            <td style={{ padding: '5px 8px' }}>
                              <span style={{ padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: 'var(--bg-deep)', color: 'var(--text-secondary)' }}>{d.category}</span>
                            </td>
                            <td style={{ padding: '5px 8px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--text)' }}>{d.sebelum_so.toLocaleString('id-ID')}</td>
                            <td style={{ padding: '5px 8px', textAlign: 'right', fontFamily: 'monospace', color: d.is_skipped ? 'var(--dim)' : 'var(--text)' }}>
                              {d.is_skipped ? 'Dilewati' : d.sesudah_so != null ? d.sesudah_so.toLocaleString('id-ID') : '—'}
                            </td>
                            <td style={{ padding: '5px 8px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: d.is_skipped ? 'var(--dim)' : d.selisih > 0 ? 'var(--green)' : d.selisih < 0 ? 'var(--red)' : 'var(--text-muted)' }}>
                              {d.is_skipped ? '-' : `${d.selisih > 0 ? '+' : ''}${d.selisih.toLocaleString('id-ID')}`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
