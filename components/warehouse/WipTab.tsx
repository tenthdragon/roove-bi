'use client';

import { Fragment, useEffect, useMemo, useState } from 'react';
import { CATEGORY_COLORS, MOVEMENT_LABELS, fmtDateTime } from '@/lib/warehouse-display';
import { getWipEventHistory } from '@/lib/warehouse-stock-read-actions';
import { usePermissions } from '@/lib/PermissionsContext';
import { fmtCompact, fmtRupiah } from '@/lib/utils';
import { toneText } from '@/lib/theme-tones';
import { KPICard } from './WarehousePrimitives';
import type { StockBalanceRow } from './stock-types';
import { stockErrorMessage } from './stock-form';
import { ConvertModal } from './ConvertModal';

export function WipTab({ data, onRefresh }: { data: StockBalanceRow[]; onRefresh: () => void }) {
  const { can } = usePermissions();
  const [showConvert, setShowConvert] = useState(false);
  const [warehouseFilter, setWarehouseFilter] = useState('BTN - RLB');
  const [search, setSearch] = useState('');
  const [eventRows, setEventRows] = useState<Awaited<ReturnType<typeof getWipEventHistory>>>([]);
  const [eventLoading, setEventLoading] = useState(true);
  const [eventError, setEventError] = useState('');
  const [expandedEventKeys, setExpandedEventKeys] = useState<string[]>([]);

  useEffect(() => {
    let isActive = true;

    (async () => {
      setEventLoading(true);
      setEventError('');
      try {
        const rows = await getWipEventHistory(120);
        if (isActive) setEventRows(rows);
      } catch (e) {
        if (isActive) {
          setEventRows([]);
          setEventError(stockErrorMessage(e, 'Gagal memuat history event WIP.'));
        }
      } finally {
        if (isActive) setEventLoading(false);
      }
    })();

    return () => {
      isActive = false;
    };
  }, [data]);

  const wipData = useMemo(() => {
    let result = data.filter(r => r.category === 'wip' || r.category === 'wip_material');
    if (warehouseFilter !== 'all') result = result.filter(r => `${r.warehouse} - ${r.entity}` === warehouseFilter);
    if (search) {
      const q = search.toLowerCase();
      result = result.filter(r => r.product_name?.toLowerCase().includes(q));
    }
    return result;
  }, [data, warehouseFilter, search]);

  const warehouses = useMemo(() => {
    const whs = new Set<string>();
    data.filter(r => r.category === 'wip' || r.category === 'wip_material')
      .forEach(r => { if (r.warehouse && r.entity) whs.add(`${r.warehouse} - ${r.entity}`); });
    return Array.from(whs).sort();
  }, [data]);

  const totalWip = wipData.filter(r => r.category === 'wip').reduce((s, r) => s + Number(r.current_stock || 0), 0);
  const totalMaterial = wipData.filter(r => r.category === 'wip_material').reduce((s, r) => s + Number(r.current_stock || 0), 0);
  const totalValue = wipData.reduce((s, r) => s + Number(r.stock_value || 0), 0);
  const allowedLocations = useMemo(() => (
    warehouseFilter === 'all' ? null : new Set([warehouseFilter])
  ), [warehouseFilter]);
  const filteredEventRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return eventRows.filter((row) => {
      if (allowedLocations && !allowedLocations.has(row.warehouse_label)) return false;
      if (!q) return true;

      const haystack = [
        row.item_label,
        row.component_summary,
        row.note,
        row.actor_name,
        row.event_label,
        row.reference_id,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return haystack.includes(q);
    });
  }, [eventRows, allowedLocations, search]);

  const toggleExpandedEvent = (eventKey: string) => {
    setExpandedEventKeys((current) => (
      current.includes(eventKey)
        ? current.filter((key) => key !== eventKey)
        : [...current, eventKey]
    ));
  };

  return (
    <>
      <div style={{ display: 'flex', gap: 12, marginBottom: 20, flexWrap: 'wrap' }}>
        <KPICard label="Sachet WIP" value={fmtCompact(totalWip)} color="#8b5cf6" />
        <KPICard label="Material WIP" value={fmtCompact(totalMaterial)} color="#06b6d4" />
        <KPICard label="Nilai WIP" value={fmtRupiah(totalValue)} color="var(--green)" />
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        {can('wh:konversi') && (
          <button onClick={() => setShowConvert(true)}
            style={{ padding: '6px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: '#7c3aed', color: '#fff' }}>
            + Konversi ke FG
          </button>
        )}
        <div style={{ flex: 1 }} />
        <input type="text" placeholder="Cari produk..." value={search} onChange={(e) => setSearch(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 13, outline: 'none', minWidth: 200 }} />
        <select value={warehouseFilter} onChange={(e) => setWarehouseFilter(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 13, outline: 'none' }}>
          <option value="all">Semua Gudang</option>
          {warehouses.map(w => <option key={w} value={w}>{w}</option>)}
        </select>
      </div>

      {showConvert && (
        <ConvertModal onClose={() => setShowConvert(false)} onSuccess={() => { setShowConvert(false); onRefresh(); }} />
      )}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {['No', 'Produk', 'Kategori', 'Gudang', 'Stock', 'Satuan', 'Harga', 'Nilai'].map(h => (
                <th key={h} style={{ padding: '8px 10px', textAlign: ['Produk', 'Kategori', 'Gudang', 'Satuan'].includes(h) ? 'left' : 'right', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {wipData.map((r, i) => (
              <tr key={r.product_id} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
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
              </tr>
            ))}
            {wipData.length === 0 && (
              <tr><td colSpan={8} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>Belum ada data WIP.</td></tr>
            )}
          </tbody>
          {wipData.length > 0 && (
            <tfoot>
              <tr style={{ borderTop: '2px solid var(--border)' }}>
                <td colSpan={4} style={{ padding: '8px 10px', fontWeight: 700, color: 'var(--text)' }}>Total</td>
                <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--text)' }}>
                  {wipData.reduce((s, r) => s + Number(r.current_stock || 0), 0).toLocaleString('id-ID')}
                </td>
                <td /><td />
                <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--text)' }}>{fmtRupiah(totalValue)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <div style={{ marginTop: 20, marginBottom: 10, display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)', marginBottom: 4 }}>History Event WIP</div>
          <div style={{ fontSize: 11, color: 'var(--dim)', lineHeight: 1.6 }}>
            Satu aksi `convert` dari modal WIP akan digabung menjadi satu event. Aktivitas WIP lain yang bukan convert tetap tampil sebagai event tunggal.
          </div>
        </div>
        <div style={{ fontSize: 11, color: 'var(--dim)' }}>
          {filteredEventRows.length} event
        </div>
      </div>

      {eventLoading && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--dim)', fontSize: 12 }}>
          Memuat history event WIP...
        </div>
      )}

      {!!eventError && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid #ef444440', background: 'var(--card)', color: 'var(--tone-red)', fontSize: 12 }}>
          {eventError}
        </div>
      )}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {['No', 'Tanggal', 'Event', 'Item / Hasil', 'Komponen', 'Gudang', 'Qty', 'Oleh', 'Catatan'].map((h) => (
                <th key={h} style={{ padding: '8px 10px', textAlign: ['No', 'Qty'].includes(h) ? 'right' : 'left', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filteredEventRows.map((row, i) => {
              const isConversion = row.event_kind === 'conversion';
              const isExpanded = expandedEventKeys.includes(row.event_key);
              const moveCfg = isConversion
                ? { label: 'Konversi', color: '#8b5cf6' }
                : (Object.entries(MOVEMENT_LABELS).find(([_, cfg]) => cfg.label === row.event_label)?.[1] || { label: row.event_label, color: 'var(--text)' });
              const qty = Number(row.quantity || 0);
              const refText = row.reference_type
                ? `${row.reference_type}${row.reference_id ? ` #${row.reference_id}` : ''}`
                : '';

              return (
                <Fragment key={row.event_key}>
                  <tr style={{ borderBottom: isExpanded ? 'none' : '1px solid var(--bg-deep)' }}>
                    <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)', fontFamily: 'monospace' }}>{i + 1}</td>
                    <td style={{ padding: '8px 10px', minWidth: 150 }}>
                      {row.event_at ? (
                        <div style={{ color: 'var(--text)' }}>{fmtDateTime(row.event_at)}</div>
                      ) : (
                        <span style={{ color: 'var(--dim)' }}>Belum pernah</span>
                      )}
                    </td>
                    <td style={{ padding: '8px 10px', minWidth: 120 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: `color-mix(in srgb, ${moveCfg.color} 12%, transparent)`, color: toneText(moveCfg.color) }}>
                          {moveCfg.label}
                        </span>
                        {isConversion && (
                          <button
                            onClick={() => toggleExpandedEvent(row.event_key)}
                            style={{
                              padding: '2px 8px',
                              borderRadius: 999,
                              border: '1px solid var(--border)',
                              background: isExpanded ? 'rgba(139,92,246,0.14)' : 'transparent',
                              color: isExpanded ? 'var(--tone-violet)' : 'var(--dim)',
                              fontSize: 10,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            {isExpanded ? 'Tutup Detail' : 'Lihat Detail'}
                          </button>
                        )}
                      </div>
                      {(refText || row.row_count > 1) && (
                        <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 4 }}>
                          {[refText, row.row_count > 1 ? `${row.row_count} ledger rows` : ''].filter(Boolean).join(' • ')}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '8px 10px', minWidth: 220 }}>
                      <div style={{ fontWeight: 600, color: 'var(--text)' }}>{row.item_label || '-'}</div>
                    </td>
                    <td style={{ padding: '8px 10px', minWidth: 260, color: row.component_summary && row.component_summary !== '-' ? 'var(--text-secondary)' : 'var(--dim)', fontSize: 11 }}>
                      {row.component_summary || '-'}
                    </td>
                    <td style={{ padding: '8px 10px', fontSize: 11 }}>
                      <span style={{ padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: 'var(--bg-deep)', color: 'var(--text)' }}>{row.warehouse_label || '-'}</span>
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: qty > 0 ? 'var(--green)' : qty < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                      {row.quantity == null ? '-' : `${qty > 0 ? '+' : ''}${qty.toLocaleString('id-ID')}`}
                    </td>
                    <td style={{ padding: '8px 10px', minWidth: 140, color: row.actor_name ? 'var(--text)' : 'var(--dim)' }}>
                      {row.actor_name || '-'}
                    </td>
                    <td style={{ padding: '8px 10px', minWidth: 240, color: row.note ? 'var(--text-secondary)' : 'var(--dim)', fontSize: 11 }}>
                      {row.note || '-'}
                    </td>
                  </tr>
                  {isConversion && isExpanded && (
                    <tr style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                      <td colSpan={9} style={{ padding: '0 10px 12px 10px' }}>
                        <div style={{ border: '1px solid rgba(139,92,246,0.25)', background: 'rgba(139,92,246,0.06)', borderRadius: 12, padding: 14, display: 'grid', gap: 14 }}>
                          <div>
                            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--tone-violet)', marginBottom: 8 }}>Bahan Dipakai</div>
                            <div style={{ display: 'grid', gap: 8 }}>
                              {(row.source_lines || []).map((detail) => (
                                <div key={`src-${detail.id}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', padding: '8px 10px', borderRadius: 10, background: 'rgba(15,23,42,0.35)', border: '1px solid rgba(255,255,255,0.04)' }}>
                                  <div>
                                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>{detail.product_name}</div>
                                    <div style={{ fontSize: 11, color: 'var(--dim)' }}>
                                      {[detail.batch_code ? `Batch ${detail.batch_code}` : '', detail.note || ''].filter(Boolean).join(' • ') || '-'}
                                    </div>
                                  </div>
                                  <div style={{ fontSize: 12, fontFamily: 'monospace', fontWeight: 700, color: 'var(--tone-orange)' }}>
                                    -{Number(detail.quantity || 0).toLocaleString('id-ID')}
                                  </div>
                                </div>
                              ))}
                              {(!row.source_lines || row.source_lines.length === 0) && (
                                <div style={{ fontSize: 11, color: 'var(--dim)' }}>Tidak ada detail bahan.</div>
                              )}
                            </div>
                          </div>

                          <div>
                            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--tone-violet)', marginBottom: 8 }}>Hasil Konversi</div>
                            <div style={{ display: 'grid', gap: 8 }}>
                              {(row.target_lines || []).map((detail) => (
                                <div key={`tgt-${detail.id}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', padding: '8px 10px', borderRadius: 10, background: 'rgba(15,23,42,0.35)', border: '1px solid rgba(255,255,255,0.04)' }}>
                                  <div>
                                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>{detail.product_name}</div>
                                    <div style={{ fontSize: 11, color: 'var(--dim)' }}>
                                      {[detail.batch_code ? `Batch ${detail.batch_code}` : '', detail.note || ''].filter(Boolean).join(' • ') || '-'}
                                    </div>
                                  </div>
                                  <div style={{ fontSize: 12, fontFamily: 'monospace', fontWeight: 700, color: 'var(--tone-emerald)' }}>
                                    +{Number(detail.quantity || 0).toLocaleString('id-ID')}
                                  </div>
                                </div>
                              ))}
                              {(!row.target_lines || row.target_lines.length === 0) && (
                                <div style={{ fontSize: 11, color: 'var(--dim)' }}>Tidak ada detail hasil.</div>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {filteredEventRows.length === 0 && (
              <tr><td colSpan={9} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>Belum ada history event WIP yang cocok.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
