'use client';

import { useEffect, useRef, useState } from 'react';
import { createBatch, recordDispose, recordStockOut, recordTransfer } from '@/lib/warehouse-stock-movement-actions';
import { getPurchaseOrders as getPOs, receivePOItems } from '@/lib/ppic-actions';
import { toneFill, toneText } from '@/lib/theme-tones';
import { MovementBatchField } from './MovementBatchField';
import { ConvertModal } from './ConvertModal';
import { getProducts } from '@/lib/warehouse-product-actions';
import { getBatches } from '@/lib/warehouse-stock-read-actions';
import type { StockBatch, StockProduct } from './stock-types';
import { inputStyle, labelStyle, stockErrorMessage } from './stock-form';

interface PurchaseItem {
  id: number;
  warehouse_product_id: number;
  warehouse_products: { name: string } | null;
  quantity_requested: number;
  quantity_received: number;
}

interface PendingReceipt {
  id: string;
  po_id: number;
  po_item_id: number;
  po_number: string;
  product_name?: string;
  vendor_name?: string;
  warehouse_product_id: number;
  remaining: number;
}

export function StockMovementModal({ mode, onClose, onSuccess }: {
  mode: 'in' | 'out' | 'transfer' | 'convert' | 'dispose'; onClose: () => void; onSuccess: () => void;
}) {
  if (mode === 'convert') return <ConvertModal onClose={onClose} onSuccess={onSuccess} />;
  return <SimpleMovementModal mode={mode} onClose={onClose} onSuccess={onSuccess} />;
}

// ── Simple modal for IN/OUT/TRANSFER/DISPOSE ──

function SimpleMovementModal({ mode, onClose, onSuccess }: {
  mode: 'in' | 'out' | 'transfer' | 'dispose'; onClose: () => void; onSuccess: () => void;
}) {
  // One key for the lifetime of this modal, including retries after a lost response.
  const checkedBatch = mode === 'dispose' || mode === 'transfer';
  const [operationId] = useState(() => checkedBatch ? crypto.randomUUID() : '');
  const transferLocked = useRef(false);
  const [products, setProducts] = useState<StockProduct[]>([]);
  const [batches, setBatchList] = useState<StockBatch[]>([]);
  const [pos, setPos] = useState<PendingReceipt[]>([]);
  const [selectedProduct, setSelectedProduct] = useState('');
  const [selectedBatch, setSelectedBatch] = useState('');
  const [quantity, setQuantity] = useState('');
  const [notes, setNotes] = useState('');
  const [batchCode, setBatchCode] = useState('');
  const [expiredDate, setExpiredDate] = useState('');
  const [targetEntity, setTargetEntity] = useState('');
  // Stock Masuk specific
  const [inType] = useState<'new'>('new');
  const [productSearch, setProductSearch] = useState('');
  const [productDropdownOpen, setProductDropdownOpen] = useState(false);
  const [selectedPO, setSelectedPO] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const cfgMap: Record<string, { title: string; color: string; label: string; desc: string }> = {
    in: { title: 'Stock Masuk', color: 'var(--green)', label: 'Masuk', desc: '' },
    out: { title: 'Stock Keluar', color: '#f97316', label: 'Keluar', desc: 'Barang keluar (sample, lain-lain). FIFO otomatis jika tidak pilih batch.' },
    transfer: { title: 'Transfer Antar Entity', color: '#06b6d4', label: 'Transfer', desc: 'Pindahkan stock ke entity lain di gudang yang sama' },
    dispose: { title: 'Dispose Stock', color: 'var(--red)', label: 'Dispose', desc: 'Buang barang expired atau rusak' },
  };
  const cfg = cfgMap[mode];

  useEffect(() => {
    (async () => {
      try {
        const prods = await getProducts();
        setProducts(prods);
        if (mode === 'in') {
          // Load POs with submitted/partial status and flatten items
          const [submitted, partial] = await Promise.all([
            getPOs({ status: 'submitted' }),
            getPOs({ status: 'partial' }),
          ]);
          // Flatten to PO items with remaining qty > 0
          const allPOs = [...submitted, ...partial];
          const poItems = allPOs.flatMap(po =>
            (po.warehouse_po_items || [])
              .filter((item: PurchaseItem) => Number(item.quantity_requested) - Number(item.quantity_received) > 0)
              .map((item: PurchaseItem) => ({
                id: `${po.id}-${item.id}`,
                po_id: po.id,
                po_item_id: item.id,
                po_number: po.po_number,
                vendor_name: po.warehouse_vendors?.name,
                warehouse_product_id: item.warehouse_product_id,
                product_name: item.warehouse_products?.name,
                quantity_requested: Number(item.quantity_requested),
                quantity_received: Number(item.quantity_received),
                remaining: Number(item.quantity_requested) - Number(item.quantity_received),
              }))
          );
          setPos(poItems);
        }
      } catch {}
    })();
  }, [mode]);

  useEffect(() => {
    if (checkedBatch || !selectedProduct) return;
    let active = true;
    void getBatches(Number(selectedProduct)).then(
      rows => { if (active) setBatchList(rows); },
      () => { if (active) setBatchList([]); },
    );
    return () => { active = false; };
  }, [checkedBatch, selectedProduct]);

  const sourceProduct = products.find(p => String(p.id) === selectedProduct);
  const entities = ['RTI', 'RLB', 'RLT', 'JHN'].filter(e => e !== sourceProduct?.entity);
  const needsExpiry = sourceProduct && ['fg', 'sachet'].includes(sourceProduct.category);

  // When PO item selected, auto-fill product and qty
  const handlePOSelect = (poItemKey: string) => {
    setSelectedPO(poItemKey);
    if (poItemKey) {
      const poItem = pos.find(p => p.id === poItemKey);
      if (poItem) {
        setSelectedProduct(String(poItem.warehouse_product_id));
        setQuantity(String(poItem.remaining));
        const prod = products.find(p => p.id === poItem.warehouse_product_id);
        if (prod) setProductSearch(prod.name);
      }
    }
  };

  const transferBusy = mode === 'transfer' && (submitting || !!success);
  const blocked = submitting || (checkedBatch && (!selectedProduct || !selectedBatch || !!success));
  const handleSubmit = async () => {
    if (blocked || transferLocked.current) return;
    setError(''); setSuccess('');
    const qty = Number(quantity); const pid = Number(selectedProduct);
    if (!pid) { setError('Pilih produk'); return; }
    if (!qty || qty <= 0) { setError('Quantity harus > 0'); return; }

    setSubmitting(true);
    try {
      if (mode === 'in' && inType === 'new') {
        // Barang Baru — batch wajib
        if (!batchCode.trim()) { setError('Kode batch wajib diisi'); setSubmitting(false); return; }
        if (needsExpiry && !expiredDate) { setError('Expired date wajib untuk produk FG/sachet'); setSubmitting(false); return; }

        if (selectedPO) {
          // Link to PO — use new multi-item PO system
          const poItem = pos.find(p => p.id === selectedPO);
          if (poItem) {
            await receivePOItems(poItem.po_id, [{
              poItemId: poItem.po_item_id,
              quantityReceived: qty,
              batchCode: batchCode.trim(),
              expiredDate: expiredDate || null,
            }]);
            setSuccess(`Stock masuk: ${qty} unit (${poItem.po_number}, batch: ${batchCode})`);
          }
        } else {
          await createBatch(pid, batchCode.trim(), expiredDate || null, qty, notes || undefined);
          setSuccess(`Stock masuk: ${qty} unit (batch: ${batchCode})`);
        }
      } else if (mode === 'out') {
        await recordStockOut(pid, selectedBatch ? Number(selectedBatch) : null, qty, 'manual', undefined, notes || undefined);
        setSuccess(`Stock keluar: ${qty} unit${selectedBatch ? '' : ' (FIFO)'}`);
      } else if (mode === 'transfer') {
        if (!sourceProduct) { setError('Pilih produk'); setSubmitting(false); return; }
        if (!entities.includes(targetEntity)) { setError('Pilih entity tujuan yang berbeda dari asal'); setSubmitting(false); return; }
        transferLocked.current = true;
        await recordTransfer(pid, selectedBatch === 'ledger' ? null : Number(selectedBatch), qty,
          sourceProduct.entity, targetEntity, sourceProduct.warehouse, sourceProduct.warehouse, notes || undefined, operationId);
        setSuccess(`Transfer: ${qty} unit → ${targetEntity}`);
      } else if (mode === 'dispose') {
        await recordDispose(pid, selectedBatch === 'ledger' ? null : Number(selectedBatch), qty, notes || undefined, operationId);
        setSuccess(`Dispose: ${qty} unit`);
      }
      setTimeout(onSuccess, 800);
    } catch (e) {
      transferLocked.current = false;
      setError(stockErrorMessage(e, 'Gagal menyimpan'));
    }
    setSubmitting(false);
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={(e) => { if (!transferBusy && e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 16, padding: 24, width: '100%', maxWidth: 480, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: toneText(cfg.color) }}>{cfg.title}</h3>
          <button disabled={transferBusy} onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--dim)', fontSize: 18, cursor: 'pointer', padding: 4 }}>&#10005;</button>
        </div>

        <fieldset disabled={transferBusy} style={{ margin: 0, padding: 0, border: 0, minWidth: 0 }}>
            {mode === 'in' && <div style={{ fontSize: 11, color: 'var(--dim)', marginBottom: 16 }}>Barang baru dari vendor/produksi — batch wajib</div>}
            {mode !== 'in' && cfg.desc && <div style={{ fontSize: 11, color: 'var(--dim)', marginBottom: 16 }}>{cfg.desc}</div>}

            {/* PO Reference (Barang Baru only) */}
            {mode === 'in' && inType === 'new' && pos.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                <label style={labelStyle}>PO Reference (opsional)</label>
                <select value={selectedPO} onChange={(e) => handlePOSelect(e.target.value)} style={inputStyle}>
                  <option value="">-- Tanpa PO --</option>
                  {pos.map(po => (
                    <option key={po.id} value={po.id}>
                      {po.po_number} — {po.product_name} (sisa: {po.remaining}) [{po.vendor_name}]
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Produk */}
            <div style={{ marginBottom: 14, position: 'relative' }}>
              <label style={labelStyle}>Produk *</label>
              <input
                type="text"
                placeholder="Cari produk..."
                value={productSearch}
                autoComplete="off"
                onChange={(e) => {
                  setProductSearch(e.target.value);
                  setProductDropdownOpen(true);
                  if (mode === 'transfer') setTargetEntity('');
                  if (checkedBatch || !e.target.value) {
                    setSelectedProduct('');
                    setSelectedBatch('');
                    setBatchList([]);
                  }
                }}
                onFocus={() => setProductDropdownOpen(true)}
                onBlur={() => setTimeout(() => setProductDropdownOpen(false), 150)}
                style={{ ...inputStyle, borderColor: selectedProduct ? 'var(--green)' : 'var(--border)' }}
              />
              {selectedProduct && (
                <div style={{ fontSize: 11, color: 'var(--green)', marginTop: 4 }}>
                  ✓ {products.find(p => String(p.id) === selectedProduct)?.name}
                </div>
              )}
              {productDropdownOpen && (
                <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, zIndex: 50, maxHeight: 220, overflowY: 'auto', boxShadow: '0 4px 16px rgba(0,0,0,0.3)', marginTop: 2 }}>
                  {products
                    .filter(p => !productSearch || p.name.toLowerCase().includes(productSearch.toLowerCase()) || p.category.toLowerCase().includes(productSearch.toLowerCase()) || p.entity?.toLowerCase().includes(productSearch.toLowerCase()))
                    .map(p => (
                      <div
                        key={p.id}
                        onMouseDown={() => {
                          if (selectedProduct !== String(p.id)) setBatchList([]);
                          if (mode === 'transfer' && selectedProduct !== String(p.id)) setTargetEntity('');
                          if (!checkedBatch || selectedProduct !== String(p.id)) setSelectedBatch('');
                          setSelectedProduct(String(p.id));
                          setProductSearch(p.name);
                          setProductDropdownOpen(false);
                        }}
                        style={{ padding: '8px 12px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid var(--border)', background: String(p.id) === selectedProduct ? 'var(--accent-subtle)' : 'transparent' }}
                      >
                        <span style={{ fontWeight: 600 }}>{p.name}</span>
                        <span style={{ fontSize: 11, color: 'var(--dim)', marginLeft: 8 }}>({p.category}) [{p.warehouse}-{p.entity}]</span>
                      </div>
                    ))
                  }
                  {products.filter(p => !productSearch || p.name.toLowerCase().includes(productSearch.toLowerCase()) || p.category.toLowerCase().includes(productSearch.toLowerCase()) || p.entity?.toLowerCase().includes(productSearch.toLowerCase())).length === 0 && (
                    <div style={{ padding: '10px 12px', fontSize: 12, color: 'var(--dim)' }}>Produk tidak ditemukan</div>
                  )}
                </div>
              )}
            </div>

            {/* Barang Baru: batch code + expired (wajib) */}
            {mode === 'in' && inType === 'new' && (
              <div style={{ marginBottom: 14 }}>
                <label style={labelStyle}>Batch Code * (dari label produsen)</label>
                <input type="text" placeholder="e.g. LOT-20260301" value={batchCode} onChange={(e) => setBatchCode(e.target.value)} style={{ ...inputStyle, marginBottom: 8 }} />
                <label style={labelStyle}>Expired Date {needsExpiry ? '*' : '(opsional)'}</label>
                <input type="date" value={expiredDate} onChange={(e) => setExpiredDate(e.target.value)} style={inputStyle} />
              </div>
            )}

            {checkedBatch && selectedProduct && (
              <MovementBatchField key={selectedProduct} mode={mode} productId={Number(selectedProduct)}
                value={selectedBatch} onChange={setSelectedBatch} inputStyle={inputStyle} labelStyle={labelStyle} />
            )}
            {mode === 'out' && batches.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                <label style={labelStyle}>Batch (kosongkan untuk FIFO otomatis)</label>
                <select value={selectedBatch} onChange={(e) => setSelectedBatch(e.target.value)} style={inputStyle}>
                  <option value="">-- FIFO (batch terlama duluan) --</option>
                  {batches.map(b => <option key={b.id} value={b.id}>{b.batch_code} (qty: {b.current_qty}{b.expired_date ? `, exp: ${b.expired_date}` : ''})</option>)}
                </select>
              </div>
            )}

            {/* Quantity */}
            <div style={{ marginBottom: 14 }}>
              <label style={labelStyle}>Quantity *</label>
              <input type="number" min="1" placeholder="Jumlah" value={quantity} onChange={(e) => setQuantity(e.target.value)} style={inputStyle} />
            </div>

            {/* Transfer: entity tujuan */}
            {mode === 'transfer' && (
              <div style={{ marginBottom: 14 }}>
                <label style={labelStyle}>Entity Tujuan *</label>
                <select value={targetEntity} onChange={(e) => setTargetEntity(e.target.value)} style={inputStyle}>
                  <option value="">-- Pilih Entity --</option>
                  {entities.map(e => <option key={e} value={e}>{sourceProduct?.warehouse || 'BTN'} - {e}</option>)}
                </select>
              </div>
            )}

            {/* Notes */}
            <div style={{ marginBottom: 14 }}>
              <label style={labelStyle}>Catatan</label>
              <input type="text" placeholder="Opsional" value={notes} onChange={(e) => setNotes(e.target.value)} style={inputStyle} />
            </div>

            {error && <div style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.1)', color: 'var(--tone-red)', fontSize: 12, marginBottom: 12 }}>{error}</div>}
            {success && <div style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(16,185,129,0.1)', color: 'var(--tone-emerald)', fontSize: 12, marginBottom: 12 }}>{success}</div>}

            <button onClick={handleSubmit} disabled={blocked}
              style={{ width: '100%', padding: '10px 16px', borderRadius: 8, border: 'none', cursor: submitting ? 'wait' : blocked ? 'not-allowed' : 'pointer', fontSize: 13, fontWeight: 700, background: toneFill(cfg.color), color: '#fff', opacity: blocked ? 0.6 : 1 }}>
              {submitting ? 'Menyimpan...' : `Simpan ${cfg.label}`}
            </button>
        </fieldset>
      </div>
    </div>
  );
}
