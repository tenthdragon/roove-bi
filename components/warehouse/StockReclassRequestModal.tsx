'use client';

import { useEffect, useMemo, useState } from 'react';
import { createStockReclassRequest, getWarehouseProductOperationalProfiles } from '@/lib/warehouse-reclass-actions';
import { getProducts } from '@/lib/warehouse-product-actions';
import { getBatches, getStockBalance } from '@/lib/warehouse-stock-read-actions';
import type { OperationalProfile } from '@/lib/warehouse-reclass-types';
import type { StockProduct, StockBalanceRow, StockBatch } from './stock-types';
import { inputStyle, labelStyle, stockErrorMessage } from './stock-form';

type ReclassProduct = StockProduct & { sku?: string | null; is_active?: boolean };

const DEFAULT_RECLASS_CATEGORIES = ['fg', 'sachet', 'packaging', 'bonus', 'wip', 'wip_material', 'other'];

function compareReclassCategoryOption(a: string, b: string) {
  const left = String(a || '').trim().toLowerCase();
  const right = String(b || '').trim().toLowerCase();
  const leftIndex = DEFAULT_RECLASS_CATEGORIES.indexOf(left);
  const rightIndex = DEFAULT_RECLASS_CATEGORIES.indexOf(right);
  const leftKnown = leftIndex !== -1;
  const rightKnown = rightIndex !== -1;

  if (leftKnown && rightKnown) return leftIndex - rightIndex;
  if (leftKnown) return -1;
  if (rightKnown) return 1;
  return left.localeCompare(right, 'id');
}

function matchesReclassProductSearch(product: ReclassProduct, query: string) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return [
    product?.name,
    product?.sku,
    product?.category,
    product?.entity,
    product?.warehouse,
  ].some((value) => String(value || '').toLowerCase().includes(q));
}

export function StockReclassRequestModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: () => void }) {
  const [products, setProducts] = useState<ReclassProduct[]>([]);
  const [stockRows, setStockRows] = useState<StockBalanceRow[]>([]);
  const [operationalProfiles, setOperationalProfiles] = useState<OperationalProfile[]>([]);
  const [batches, setBatches] = useState<StockBatch[]>([]);
  const [sourceProductId, setSourceProductId] = useState('');
  const [sourceSearch, setSourceSearch] = useState('');
  const [sourceBatchId, setSourceBatchId] = useState('');
  const [targetCategory, setTargetCategory] = useState('');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const [prods, stock] = await Promise.all([
          getProducts({ activeOnly: true }),
          getStockBalance(),
        ]);
        setProducts(prods);
        setStockRows(stock);
        if (prods.length) {
          setOperationalProfiles(await getWarehouseProductOperationalProfiles(prods.map(product => product.id)));
        }
      } catch (e) {
        setError(stockErrorMessage(e, 'Gagal memuat master produk.'));
      }
    })();
  }, []);

  useEffect(() => {
    if (!sourceProductId) return;
    let active = true;
    getBatches(Number(sourceProductId))
      .then((rows: StockBatch[]) => {
        if (active) setBatches(rows.filter(row => Number(row.current_qty || 0) > 0));
      })
      .catch(() => { if (active) setBatches([]); });
    return () => { active = false; };
  }, [sourceProductId]);

  const stockMap = useMemo(() => {
    const map = new Map<number, number>();
    stockRows.forEach((row) => map.set(Number(row.product_id), Number(row.current_stock || 0)));
    return map;
  }, [stockRows]);

  const sourceProduct = products.find((p) => String(p.id) === sourceProductId);
  const sourceOptions = useMemo(() => (
    products
      .filter((p) => Number(stockMap.get(Number(p.id)) || 0) > 0)
      .sort((left, right) => (
        String(left.warehouse || '').localeCompare(String(right.warehouse || ''), 'id')
        || String(left.entity || '').localeCompare(String(right.entity || ''), 'id')
        || compareReclassCategoryOption(left.category, right.category)
        || String(left.name || '').localeCompare(String(right.name || ''), 'id')
      ))
  ), [products, stockMap]);
  const filteredSourceOptions = useMemo(() => {
    const filtered = sourceOptions.filter((product) => matchesReclassProductSearch(product, sourceSearch));
    if (sourceProduct && !filtered.some((product) => Number(product.id) === Number(sourceProduct.id))) {
      return [sourceProduct, ...filtered];
    }
    return filtered;
  }, [sourceOptions, sourceSearch, sourceProduct]);
  const profileMap = useMemo(() => {
    const map = new Map<number, OperationalProfile>();
    operationalProfiles.forEach((row) => map.set(Number(row.product_id), row));
    return map;
  }, [operationalProfiles]);
  const allCategories = useMemo(() => {
    const set = new Set(DEFAULT_RECLASS_CATEGORIES);
    products.forEach((product) => {
      const category = String(product?.category || '').trim().toLowerCase();
      if (category) set.add(category);
    });
    return Array.from(set).sort(compareReclassCategoryOption);
  }, [products]);
  const targetCategoryOptions = useMemo(() => (
    sourceProduct
      ? allCategories.filter((category) => category !== String(sourceProduct.category || '').trim().toLowerCase())
      : []
  ), [allCategories, sourceProduct]);
  const targetProduct = useMemo(() => {
    if (!sourceProduct || !targetCategory) return null;
    return products.find((p) =>
      p.id !== sourceProduct.id &&
      p.name === sourceProduct.name &&
      p.category === targetCategory &&
      p.entity === sourceProduct.entity &&
      p.warehouse === sourceProduct.warehouse &&
      p.is_active !== false
    ) || null;
  }, [products, sourceProduct, targetCategory]);

  const selectedBatch = batches.find((batch) => String(batch.id) === sourceBatchId);
  const sourceStock = sourceProduct ? Number(stockMap.get(Number(sourceProduct.id)) || 0) : 0;
  const sourceProfile = sourceProduct ? profileMap.get(Number(sourceProduct.id)) : null;
  const targetProfile = targetProduct ? profileMap.get(Number(targetProduct.id)) : null;
  const willAutoCreateTarget = Boolean(sourceProduct && targetCategory && !targetProduct);

  const renderOperationalCard = (label: string, profile: OperationalProfile | null | undefined) => {
    if (!profile) return null;
    const hasBrand = Boolean(profile.brand_id);
    const mappingCount = Number(profile.active_scalev_mapping_count || 0);
    const mappingNames = Array.isArray(profile.active_scalev_product_names) ? profile.active_scalev_product_names : [];

    return (
      <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-deep)', marginBottom: 12 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>{label}</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
          <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: hasBrand ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: hasBrand ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
            Brand {hasBrand ? profile.brand_name || 'OK' : 'Missing'}
          </span>
          <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: mappingCount > 0 ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: mappingCount > 0 ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
            Scalev Mapping {mappingCount > 0 ? `${mappingCount}x` : 'Missing'}
          </span>
        </div>
        <div style={{ fontSize: 11, color: 'var(--dim)' }}>
          {mappingCount > 0
            ? `Contoh mapping: ${mappingNames.slice(0, 3).join(', ')}${mappingNames.length > 3 ? '…' : ''}`
            : 'Belum ada nama produk Scalev yang terhubung ke identity ini.'}
        </div>
      </div>
    );
  };

  const handleSourceChange = (value: string) => {
    setSourceProductId(value);
    setBatches([]);
    setSourceBatchId('');
    setTargetCategory('');
  };

  const handleSubmit = async () => {
    setError('');
    const qty = Number(quantity || 0);
    if (!sourceProductId) { setError('Pilih produk sumber.'); return; }
    if (!targetCategory) { setError('Pilih kategori tujuan.'); return; }
    if (qty <= 0) { setError('Quantity harus lebih besar dari 0.'); return; }
    if (!reason.trim()) { setError('Alasan reklasifikasi wajib diisi.'); return; }

    if (selectedBatch && qty > Number(selectedBatch.current_qty || 0)) {
      setError(`Qty melebihi stok batch ${selectedBatch.batch_code}.`);
      return;
    }
    if (!selectedBatch && qty > sourceStock) {
      setError('Qty melebihi saldo produk sumber.');
      return;
    }

    setSubmitting(true);
    try {
      await createStockReclassRequest({
        sourceProductId: Number(sourceProductId),
        sourceBatchId: sourceBatchId ? Number(sourceBatchId) : null,
        targetCategory,
        quantity: qty,
        reason: reason.trim(),
        notes: notes.trim() || undefined,
      });
      onSuccess();
    } catch (e) {
      setError(stockErrorMessage(e, 'Gagal membuat request reklasifikasi.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 16, padding: 24, width: '100%', maxWidth: 560, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--tone-violet)' }}>Request Reklasifikasi Stock</h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--dim)', fontSize: 18, cursor: 'pointer', padding: 4 }}>&#10005;</button>
        </div>
        <div style={{ fontSize: 11, color: 'var(--dim)', marginBottom: 16 }}>Pindahkan stok antar kategori identity produk pada gudang dan entity yang sama. Produk sumber bisa dicari dari kategori apa pun, lalu dipindahkan ke kategori tujuan lain.</div>

        <div style={{ marginBottom: 14 }}>
          <label style={labelStyle}>Cari Produk Sumber</label>
          <input
            type="text"
            value={sourceSearch}
            onChange={(e) => setSourceSearch(e.target.value)}
            placeholder="Cari nama, SKU, kategori, gudang, atau entity"
            style={{ ...inputStyle, marginBottom: 8 }}
          />
          <label style={labelStyle}>Produk Sumber *</label>
          <select value={sourceProductId} onChange={(e) => handleSourceChange(e.target.value)} style={inputStyle}>
            <option value="">-- Pilih Produk Sumber --</option>
            {filteredSourceOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.category}) [{p.warehouse}-{p.entity}] • saldo {Number(stockMap.get(Number(p.id)) || 0).toLocaleString('id-ID')}
              </option>
            ))}
          </select>
          <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 6 }}>
            {filteredSourceOptions.length > 0
              ? `${filteredSourceOptions.length.toLocaleString('id-ID')} produk siap dipilih untuk reklasifikasi.`
              : 'Tidak ada produk sumber yang cocok dengan pencarian ini.'}
          </div>
        </div>

        {sourceProduct && (
          <>
            {renderOperationalCard('Kesiapan Produk Sumber', sourceProfile)}
            <div style={{ marginBottom: 14 }}>
              <label style={labelStyle}>Batch Sumber (opsional)</label>
              <select value={sourceBatchId} onChange={(e) => setSourceBatchId(e.target.value)} style={inputStyle}>
                <option value="">-- Gunakan saldo produk / FIFO batch --</option>
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.batch_code} • qty {Number(b.current_qty || 0).toLocaleString('id-ID')}{b.expired_date ? ` • exp ${b.expired_date}` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ marginBottom: 14 }}>
              <label style={labelStyle}>Kategori Tujuan *</label>
              <select value={targetCategory} onChange={(e) => setTargetCategory(e.target.value)} style={inputStyle}>
                <option value="">-- Pilih Kategori Tujuan --</option>
                {targetCategoryOptions.map((category) => (
                  <option key={category} value={category}>
                    {category.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>

            {targetCategory && (
              <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-deep)', marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>Preview Target Reklasifikasi</div>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', marginBottom: 6 }}>
                  {sourceProduct.name} ({targetCategory}) [{sourceProduct.warehouse}-{sourceProduct.entity}]
                </div>
                <div style={{ fontSize: 11, color: 'var(--dim)' }}>
                  {targetProduct
                    ? 'Identity target sudah ada dan akan dipakai sebagai tujuan reklasifikasi.'
                    : 'Identity target belum ada. Sistem akan membuat counterpart baru dengan nama yang sama, gudang/entity yang sama, kategori tujuan, dan mapping Scalev kosong saat request dibuat.'}
                </div>
                {willAutoCreateTarget && (
                  <div style={{ fontSize: 11, color: 'var(--tone-violet)', marginTop: 6 }}>
                    Field utama seperti brand, vendor, unit, HPP, dan harga dasar akan diwariskan dari produk sumber agar jejak operasional tetap konsisten.
                  </div>
                )}
              </div>
            )}

            {targetProfile && renderOperationalCard('Kesiapan Produk Target', targetProfile)}

            <div style={{ marginBottom: 14 }}>
              <label style={labelStyle}>Quantity *</label>
              <input type="number" min="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} style={inputStyle} />
              <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 6 }}>
                Saldo sumber: {sourceBatchId && selectedBatch
                  ? `${Number(selectedBatch.current_qty || 0).toLocaleString('id-ID')} pada batch ${selectedBatch.batch_code}`
                  : `${sourceStock.toLocaleString('id-ID')} unit`}
              </div>
            </div>
          </>
        )}

        <div style={{ marginBottom: 14 }}>
          <label style={labelStyle}>Alasan *</label>
          <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Contoh: Salah kategori, perlu dipindahkan ke identity yang benar" style={inputStyle} />
        </div>

        <div style={{ marginBottom: 14 }}>
          <label style={labelStyle}>Catatan</label>
          <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Opsional" style={inputStyle} />
        </div>

        {error && <div style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.1)', color: 'var(--tone-red)', fontSize: 12, marginBottom: 12 }}>{error}</div>}

        <button
          onClick={handleSubmit}
          disabled={submitting}
          style={{ width: '100%', padding: '10px 16px', borderRadius: 8, border: 'none', cursor: submitting ? 'wait' : 'pointer', fontSize: 13, fontWeight: 700, background: '#7c3aed', color: '#fff', opacity: submitting ? 0.7 : 1 }}
        >
          {submitting ? 'Mengirim Request...' : 'Kirim Request'}
        </button>
      </div>
    </div>
  );
}
