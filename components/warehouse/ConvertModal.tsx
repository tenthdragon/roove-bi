'use client';

import { useEffect, useMemo, useState } from 'react';
import type { ConversionSource } from '@/lib/warehouse-ledger-types';
import { recordConversion } from '@/lib/warehouse-stock-movement-actions';
import { getProducts } from '@/lib/warehouse-product-actions';
import { getBatches } from '@/lib/warehouse-stock-read-actions';
import type { StockBatch, StockProduct } from './stock-types';
import { inputStyle, labelStyle, stockErrorMessage } from './stock-form';

export function ConvertModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: () => void }) {
  const [products, setProducts] = useState<StockProduct[]>([]);
  const [selectedEntity, setSelectedEntity] = useState('');
  const [search, setSearch] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [sources, setSources] = useState<{ productId: number; productName: string; category: string; quantity: string; batchId: string }[]>([]);
  const [sourceBatchMap, setSourceBatchMap] = useState<Record<number, StockBatch[]>>({});
  const [sourceBatchLoading, setSourceBatchLoading] = useState<Record<number, boolean>>({});
  const [targetProduct, setTargetProduct] = useState('');
  const [targetSearch, setTargetSearch] = useState('');
  const [targetName, setTargetName] = useState('');
  const [targetQty, setTargetQty] = useState('');
  const [targetBatchCode, setTargetBatchCode] = useState('');
  const [targetExpiredDate, setTargetExpiredDate] = useState('');
  const [allowNoMaterialSupport, setAllowNoMaterialSupport] = useState(false);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const prods = await getProducts();
        setProducts(prods);
        // Default to BTN - RLB if available
        const hasRlb = prods.some(p => p.warehouse === 'BTN' && p.entity === 'RLB');
        if (hasRlb) setSelectedEntity('BTN - RLB');
      } catch {}
    })();
  }, []);

  // Available entities from products
  const entities = useMemo(() => {
    const set = new Set<string>();
    products.forEach(p => { if (p.entity && p.warehouse) set.add(`${p.warehouse} - ${p.entity}`); });
    return Array.from(set).sort();
  }, [products]);

  // Products filtered by selected entity
  const entityProducts = useMemo(() => {
    if (!selectedEntity) return [];
    const [wh, ent] = selectedEntity.split(' - ');
    return products.filter(p => p.warehouse === wh && p.entity === ent);
  }, [products, selectedEntity]);

  // Source search: only wip and wip_material
  const filteredSource = useMemo(() => {
    const wipProducts = entityProducts.filter(p => p.category === 'wip' || p.category === 'wip_material');
    if (!search) return wipProducts;
    const q = search.toLowerCase();
    return wipProducts.filter(p => p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q));
  }, [entityProducts, search]);

  // Target search: only fg
  const filteredTarget = useMemo(() => {
    if (!targetSearch) return [];
    const q = targetSearch.toLowerCase();
    return entityProducts.filter(p => p.category === 'fg' && (p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q)));
  }, [entityProducts, targetSearch]);

  const selectedTargetRow = useMemo(
    () => entityProducts.find((p) => String(p.id) === targetProduct) || null,
    [entityProducts, targetProduct],
  );
  const hasMaterialSource = useMemo(
    () => sources.some((source) => source.category === 'wip_material'),
    [sources],
  );
  const needsMaterialGuard = Boolean(selectedTargetRow?.category === 'fg' && sources.length > 0 && !hasMaterialSource);

  const ensureSourceBatches = async (productId: number) => {
    if (sourceBatchMap[productId] || sourceBatchLoading[productId]) return;

    setSourceBatchLoading((current) => ({ ...current, [productId]: true }));
    try {
      const rows: StockBatch[] = await getBatches(productId);
      const availableRows = rows.filter((row) => Number(row.current_qty || 0) > 0);
      setSourceBatchMap((current) => ({ ...current, [productId]: availableRows }));

      if (availableRows.length === 1) {
        setSources((current) => current.map((source) => (
          source.productId === productId && !source.batchId
            ? { ...source, batchId: String(availableRows[0].id) }
            : source
        )));
      }
    } catch {
      setSourceBatchMap((current) => ({ ...current, [productId]: [] }));
    } finally {
      setSourceBatchLoading((current) => ({ ...current, [productId]: false }));
    }
  };

  const addSource = (p: StockProduct) => {
    if (sources.find(s => s.productId === p.id)) return;
    setAllowNoMaterialSupport(false);
    setSources([...sources, { productId: p.id, productName: p.name, category: p.category, quantity: '', batchId: '' }]);
    void ensureSourceBatches(p.id);
  };
  const removeSource = (pid: number) => {
    setAllowNoMaterialSupport(false);
    setSources(sources.filter(s => s.productId !== pid));
  };
  const updateSourceQty = (pid: number, qty: string) => setSources(sources.map(s => s.productId === pid ? { ...s, quantity: qty } : s));
  const updateSourceBatch = (pid: number, batchId: string) => setSources(sources.map(s => s.productId === pid ? { ...s, batchId } : s));

  const selectTarget = (p: StockProduct) => {
    setAllowNoMaterialSupport(false);
    setTargetProduct(String(p.id));
    setTargetName(p.name);
    setTargetSearch('');
  };

  // Reset sources/target when entity changes
  const handleEntityChange = (val: string) => {
    setSelectedEntity(val);
    setSources([]);
    setSourceBatchMap({});
    setSourceBatchLoading({});
    setAllowNoMaterialSupport(false);
    setTargetProduct('');
    setTargetName('');
    setSearch('');
    setTargetSearch('');
  };

  // Summary text
  const summaryReady = sources.length > 0 && sources.every(s => Number(s.quantity) > 0 && s.batchId) && targetProduct && Number(targetQty) > 0;

  const handleSubmit = async () => {
    setError(''); setSuccess('');
    if (!selectedEntity) { setError('Pilih gudang/entity'); return; }
    if (sources.length === 0) { setError('Tambahkan minimal 1 bahan asal'); return; }
    const tpid = Number(targetProduct);
    const tqty = Number(targetQty);
    if (!tpid) { setError('Pilih produk tujuan'); return; }
    if (!tqty || tqty <= 0) { setError('Qty tujuan harus > 0'); return; }
    if (needsMaterialGuard && !allowNoMaterialSupport) {
      setError('Konversi ke FG biasanya butuh material pendukung. Tambahkan bahan `wip_material` atau centang override terlebih dahulu.');
      return;
    }

    const convSources: ConversionSource[] = [];
    for (const s of sources) {
      const qty = Number(s.quantity);
      if (!qty || qty <= 0) { setError(`Qty untuk ${s.productName} harus > 0`); return; }
      if (!s.batchId) { setError(`Batch untuk ${s.productName} wajib dipilih.`); return; }

      const selectedBatch = (sourceBatchMap[s.productId] || []).find((row) => String(row.id) === String(s.batchId));
      if (!selectedBatch) { setError(`Batch untuk ${s.productName} tidak ditemukan.`); return; }
      if (qty > Number(selectedBatch.current_qty || 0)) {
        setError(`Qty ${s.productName} melebihi stok batch ${selectedBatch.batch_code} (${Number(selectedBatch.current_qty || 0).toLocaleString('id-ID')}).`);
        return;
      }

      convSources.push({ productId: s.productId, batchId: Number(s.batchId), quantity: qty });
    }

    setSubmitting(true);
    try {
      await recordConversion(convSources, tpid, tqty, targetBatchCode || undefined, targetExpiredDate || null, notes || undefined);
      setSuccess('Konversi berhasil!');
      setTimeout(onSuccess, 800);
    } catch (e) { setError(stockErrorMessage(e, 'Gagal menyimpan')); }
    setSubmitting(false);
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 16, padding: 24, width: '100%', maxWidth: 560, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--tone-violet)' }}>Konversi Produk</h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--dim)', fontSize: 18, cursor: 'pointer', padding: 4 }}>&#10005;</button>
        </div>
        <div style={{ fontSize: 11, color: 'var(--dim)', marginBottom: 16 }}>Gabungkan bahan menjadi 1 produk di dalam gudang yang sama</div>

        {/* ── Entity selector ── */}
        <div style={{ marginBottom: 16 }}>
          <label style={labelStyle}>Gudang *</label>
          <select value={selectedEntity} onChange={(e) => handleEntityChange(e.target.value)} style={inputStyle}>
            <option value="">-- Pilih Gudang --</option>
            {entities.map(e => <option key={e} value={e}>{e}</option>)}
          </select>
        </div>

        {selectedEntity && (
          <>
            {/* ── Source: multi-select dropdown with checkboxes ── */}
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>Bahan Asal</div>
            <div style={{ position: 'relative', marginBottom: sources.length > 0 ? 8 : 14 }}>
              {/* Trigger button */}
              <button
                type="button"
                onClick={() => setDropdownOpen(v => !v)}
                aria-expanded={dropdownOpen}
                aria-controls="warehouse-source-options"
                style={{ ...inputStyle, cursor:'pointer', display:'flex', justifyContent:'space-between', alignItems:'center', textAlign:'left',
                  background:dropdownOpen ? 'var(--bg-deep)' : undefined, userSelect:'none' }}
              >
                <span style={{ color: sources.length > 0 ? 'var(--text)' : 'var(--dim)', fontSize: 12 }}>
                  {sources.length > 0 ? `${sources.length} bahan dipilih` : 'Pilih bahan WIP / material...'}
                </span>
                <span style={{ color: 'var(--dim)', fontSize: 10 }}>{dropdownOpen ? '▲' : '▼'}</span>
              </button>

              {/* Click-outside overlay */}
              {dropdownOpen && (
                <div onClick={() => { setDropdownOpen(false); setSearch(''); }}
                  aria-hidden="true"
                  style={{ position: 'fixed', inset: 0, zIndex: 49 }} />
              )}

              {/* Dropdown panel */}
              {dropdownOpen && (
                <div id="warehouse-source-options" role="group" aria-label="Pilihan bahan asal" style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50,
                  background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8,
                  boxShadow: '0 4px 16px rgba(0,0,0,0.2)', marginTop: 4 }}>
                  {/* Search inside dropdown */}
                  <div style={{ padding: '8px 10px', borderBottom: '1px solid var(--border)' }}>
                    <input type="text" placeholder="Cari bahan..." value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      autoFocus
                      style={{ ...inputStyle, margin: 0, fontSize: 12 }} />
                  </div>
                  {/* Items list */}
                  <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                    {filteredSource.length === 0
                      ? <div style={{ padding: 12, textAlign: 'center', color: 'var(--dim)', fontSize: 12 }}>Tidak ditemukan</div>
                      : filteredSource.map(p => {
                          const checked = sources.some(s => s.productId === p.id);
                          return (
                            <button type="button" key={p.id}
                              onClick={(e) => { e.stopPropagation(); checked ? removeSource(p.id) : addSource(p); }}
                              aria-pressed={checked}
                              style={{ width:'100%', padding:'7px 12px', display:'flex', alignItems:'center', gap:10, cursor:'pointer', textAlign:'left', border:'none', color:'inherit',
                                borderBottom: '1px solid var(--bg-deep)',
                                background: checked ? 'rgba(139,92,246,0.08)' : 'transparent' }}>
                              <div style={{ width: 16, height: 16, borderRadius: 4, border: `2px solid ${checked ? '#7c3aed' : 'var(--border)'}`,
                                background: checked ? '#7c3aed' : 'transparent', flexShrink: 0,
                                display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                {checked && <span style={{ color: '#fff', fontSize: 10, lineHeight: 1 }}>✓</span>}
                              </div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 12, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</div>
                                <div style={{ fontSize: 10, color: 'var(--dim)' }}>{p.category}</div>
                              </div>
                            </button>
                          );
                        })
                    }
                  </div>
                  {/* Footer: close */}
                  <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'flex-end' }}>
                    <button onClick={(e) => { e.stopPropagation(); setDropdownOpen(false); setSearch(''); }}
                      style={{ background: '#7c3aed', border: 'none', color: '#fff', borderRadius: 6, padding: '5px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 600 }}>
                      Selesai ({sources.length})
                    </button>
                  </div>
                </div>
              )}
            </div>

            {sources.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                {sources.map(s => (
                  <div key={s.productId} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 10, marginBottom: 8 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                      <button onClick={() => removeSource(s.productId)}
                        style={{ background: 'none', border: 'none', color: 'var(--red)', fontSize: 14, cursor: 'pointer', padding: '0 4px', flexShrink: 0 }}>&#10005;</button>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 12, color: 'var(--text)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.productName}</div>
                        <div style={{ fontSize: 10, color: 'var(--dim)' }}>{s.category}</div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                      <div style={{ flex: '1 1 240px' }}>
                        <label style={labelStyle}>Batch Sumber *</label>
                        <select
                          value={s.batchId}
                          onChange={(e) => updateSourceBatch(s.productId, e.target.value)}
                          style={inputStyle}
                          disabled={Boolean(sourceBatchLoading[s.productId])}
                        >
                          <option value="">{sourceBatchLoading[s.productId] ? 'Memuat batch...' : '-- Pilih Batch --'}</option>
                          {(sourceBatchMap[s.productId] || []).map((batch) => (
                            <option key={batch.id} value={batch.id}>
                              {batch.batch_code} (qty: {Number(batch.current_qty || 0).toLocaleString('id-ID')})
                            </option>
                          ))}
                        </select>
                        {!sourceBatchLoading[s.productId] && (sourceBatchMap[s.productId] || []).length === 0 && (
                          <div style={{ fontSize: 10, color: 'var(--tone-red)', marginTop: 4 }}>
                            Tidak ada batch aktif dengan stok untuk bahan ini.
                          </div>
                        )}
                      </div>
                      <div style={{ width: 110 }}>
                        <label style={labelStyle}>Qty *</label>
                        <input type="number" min="1" placeholder="Qty" value={s.quantity} onChange={(e) => updateSourceQty(s.productId, e.target.value)}
                          style={{ ...inputStyle, textAlign: 'right' }} />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* ── Target ── */}
            <div style={{ borderTop: '1px solid var(--border)', margin: '12px 0', paddingTop: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 10 }}>Hasil Konversi</div>
            </div>
            <div style={{ marginBottom: 14 }}>
              <label style={labelStyle}>Produk Tujuan *</label>
              {targetProduct ? (
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <div style={{ flex: 1, padding: '8px 12px', background: 'var(--bg-deep)', borderRadius: 8, fontSize: 12, color: 'var(--text)', fontWeight: 500 }}>{targetName}</div>
                  <button onClick={() => { setTargetProduct(''); setTargetName(''); }}
                    style={{ background: 'none', border: 'none', color: 'var(--red)', fontSize: 14, cursor: 'pointer', padding: '0 4px', flexShrink: 0 }}>&#10005;</button>
                </div>
              ) : (
                <>
                  <input type="text" role="combobox" aria-autocomplete="list" aria-expanded={Boolean(targetSearch)} aria-controls="warehouse-target-options" placeholder="Cari produk FG tujuan..." value={targetSearch} onChange={(e) => setTargetSearch(e.target.value)} style={inputStyle} />
                  {targetSearch && (
                    <div id="warehouse-target-options" role="listbox" aria-label="Produk tujuan" style={{ maxHeight:160, overflowY:'auto', border:'1px solid var(--border)', borderRadius:8, marginTop:4 }}>
                      {filteredTarget.slice(0, 20).map(p => (
                        <button type="button" role="option" aria-selected={targetProduct === String(p.id)} key={p.id} onClick={() => selectTarget(p)}
                          style={{ display:'block', width:'100%', padding:'6px 10px', fontSize:12, cursor:'pointer', textAlign:'left', border:'none', borderBottom:'1px solid var(--bg-deep)', background:'transparent', color:'inherit' }}>
                          <span style={{ color: 'var(--text)' }}>{p.name} <span style={{ color: 'var(--dim)', fontSize: 10 }}>({p.category})</span></span>
                        </button>
                      ))}
                      {filteredTarget.length === 0 && <div style={{ padding: 12, textAlign: 'center', color: 'var(--dim)', fontSize: 12 }}>Tidak ditemukan</div>}
                    </div>
                  )}
                </>
              )}
            </div>
            <div style={{ marginBottom: 14 }}>
              <label style={labelStyle}>Qty Hasil *</label>
              <input type="number" min="1" placeholder="Jumlah hasil" value={targetQty} onChange={(e) => setTargetQty(e.target.value)} style={inputStyle} />
            </div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
              <div style={{ flex: 2 }}>
                <label style={labelStyle}>Batch Tujuan</label>
                <input type="text" placeholder="Kode batch (opsional)" value={targetBatchCode} onChange={(e) => setTargetBatchCode(e.target.value)} style={inputStyle} />
              </div>
              <div style={{ flex: 1 }}>
                <label style={labelStyle}>Expired</label>
                <input type="date" value={targetExpiredDate} onChange={(e) => setTargetExpiredDate(e.target.value)} style={inputStyle} />
              </div>
            </div>

            <div style={{ marginBottom: 14 }}>
              <label style={labelStyle}>Catatan</label>
              <input type="text" placeholder="Opsional" value={notes} onChange={(e) => setNotes(e.target.value)} style={inputStyle} />
            </div>

            {needsMaterialGuard && (
              <div style={{ marginBottom: 14, padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(245,158,11,0.35)', background: 'rgba(245,158,11,0.08)' }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--tone-amber)', marginBottom: 6 }}>
                  Material pendukung belum dipilih
                </div>
                <div style={{ fontSize: 11, color: 'var(--dim)', lineHeight: 1.6, marginBottom: 8 }}>
                  Konversi ke FG biasanya juga memakai bahan `wip_material` seperti pouch atau hologram. Tambahkan bahan pendukung jika memang ikut terpakai.
                </div>
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 11, color: 'var(--text)' }}>
                  <input
                    type="checkbox"
                    checked={allowNoMaterialSupport}
                    onChange={(e) => setAllowNoMaterialSupport(e.target.checked)}
                    style={{ marginTop: 2 }}
                  />
                  <span>Saya yakin konversi ini memang tidak membutuhkan material pendukung tambahan.</span>
                </label>
              </div>
            )}
          </>
        )}

        {/* ── Summary ── */}
        {summaryReady && (
          <div style={{ padding: '10px 14px', borderRadius: 8, background: 'var(--bg-deep)', border: '1px solid var(--border)', marginBottom: 14, fontSize: 12 }}>
            <div style={{ fontWeight: 700, color: 'var(--tone-violet)', marginBottom: 6 }}>Ringkasan Konversi</div>
            {sources.map(s => (
              <div key={s.productId} style={{ color: 'var(--tone-orange)', marginBottom: 2 }}>
                - {s.productName}
                {(() => {
                  const selectedBatch = (sourceBatchMap[s.productId] || []).find((batch) => String(batch.id) === String(s.batchId));
                  return selectedBatch ? ` • Batch ${selectedBatch.batch_code}` : '';
                })()}
                {' '}
                <span style={{ fontFamily: 'monospace', fontWeight: 600 }}>x{Number(s.quantity).toLocaleString('id-ID')}</span>
              </div>
            ))}
            <div style={{ color: 'var(--dim)', margin: '4px 0' }}>menjadi</div>
            <div style={{ color: 'var(--green)', fontWeight: 600 }}>
              + {targetName} <span style={{ fontFamily: 'monospace' }}>x{Number(targetQty).toLocaleString('id-ID')}</span>
            </div>
            <div style={{ color: 'var(--dim)', fontSize: 10, marginTop: 4 }}>di gudang {selectedEntity}</div>
          </div>
        )}

        {error && <div style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.1)', color: 'var(--tone-red)', fontSize: 12, marginBottom: 12 }}>{error}</div>}
        {success && <div style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(16,185,129,0.1)', color: 'var(--tone-emerald)', fontSize: 12, marginBottom: 12 }}>{success}</div>}

        <button onClick={handleSubmit} disabled={submitting || !selectedEntity}
          style={{ width: '100%', padding: '10px 16px', borderRadius: 8, border: 'none', cursor: submitting || !selectedEntity ? 'not-allowed' : 'pointer', fontSize: 13, fontWeight: 700, background: '#7c3aed', color: '#fff', opacity: submitting || !selectedEntity ? 0.5 : 1 }}>
          {submitting ? 'Menyimpan...' : 'Simpan Konversi'}
        </button>
      </div>
    </div>
  );
}
