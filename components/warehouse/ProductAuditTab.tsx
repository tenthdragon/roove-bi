'use client';

import { useEffect, useMemo, useState } from 'react';
import { toneText } from '@/lib/theme-tones';
import { getProducts } from '@/lib/warehouse-product-actions';
import { getLedgerHistory, getLedgerQuantitySum, getStockBalance } from '@/lib/warehouse-stock-read-actions';
import {
  CATEGORY_COLORS, DEFAULT_WAREHOUSE_GO_LIVE_STATE, MOVEMENT_LABELS,
  buildJakartaDayRange, formatWarehouseLedgerNote, fullDateID,
  getWarehouseGoLiveDateValue, isWarehouseGoLiveActive, type WarehouseGoLiveState,
} from '@/lib/warehouse-display';
import type { WarehouseLedgerRow } from './LedgerTab';
import { KPICard, PreCutoffNotice } from './WarehousePrimitives';
import { buildAuditRows, filterAuditRows, summarizeAuditPeriod } from './product-audit';

interface AuditProduct {
  id: number;
  name: string;
  category: string;
  entity: string | null;
  warehouse: string | null;
  unit: string | null;
}

function errorMessage(error: unknown, fallback: string) {
  return error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
    ? error.message || fallback
    : fallback;
}

function fmtDateTimeDetailed(d: string) {
  return new Date(d).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatDateInputValue(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function ProductAuditTab({ warehouseGoLive }: { warehouseGoLive: WarehouseGoLiveState }) {
  const AUDIT_ROW_LIMIT = 10000;
  const [products, setProducts] = useState<AuditProduct[]>([]);
  const [productsLoading, setProductsLoading] = useState(true);
  const [productsError, setProductsError] = useState('');
  const [selectedProductId, setSelectedProductId] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [movementFilter, setMovementFilter] = useState('all');
  const [rowSearch, setRowSearch] = useState('');
  const [historyRows, setHistoryRows] = useState<WarehouseLedgerRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [openingBalance, setOpeningBalance] = useState(0);
  const [stockSnapshot, setStockSnapshot] = useState<{ current_stock: number | string | null } | null>(null);
  const [stockLoading, setStockLoading] = useState(false);
  const [dateFrom, setDateFrom] = useState(() => DEFAULT_WAREHOUSE_GO_LIVE_STATE.baselineDate);
  const [dateTo, setDateTo] = useState(() => DEFAULT_WAREHOUSE_GO_LIVE_STATE.baselineDate);
  const warehouseGoLiveDate = getWarehouseGoLiveDateValue(warehouseGoLive);
  const auditUsesPreGoLiveWindow = !isWarehouseGoLiveActive(warehouseGoLive) || String(dateFrom || '') <= warehouseGoLiveDate;

  useEffect(() => {
    if (warehouseGoLiveDate === DEFAULT_WAREHOUSE_GO_LIVE_STATE.baselineDate) return;
    setDateFrom((prev) => prev === DEFAULT_WAREHOUSE_GO_LIVE_STATE.baselineDate ? warehouseGoLiveDate : prev);
    setDateTo((prev) => prev === DEFAULT_WAREHOUSE_GO_LIVE_STATE.baselineDate ? warehouseGoLiveDate : prev);
  }, [warehouseGoLiveDate]);

  useEffect(() => {
    let isActive = true;

    (async () => {
      setProductsLoading(true);
      setProductsError('');
      try {
        const rows = await getProducts({ activeOnly: true });
        if (isActive) setProducts(rows || []);
      } catch (e) {
        if (isActive) {
          setProducts([]);
          setProductsError(errorMessage(e, 'Gagal memuat daftar produk.'));
        }
      } finally {
        if (isActive) setProductsLoading(false);
      }
    })();

    return () => {
      isActive = false;
    };
  }, []);

  useEffect(() => {
    let isActive = true;

    if (!selectedProductId) {
      setStockSnapshot(null);
      return () => {
        isActive = false;
      };
    }

    (async () => {
      setStockLoading(true);
      try {
        const rows = await getStockBalance(Number(selectedProductId));
        if (isActive) setStockSnapshot(rows?.[0] || null);
      } catch {
        if (isActive) setStockSnapshot(null);
      } finally {
        if (isActive) setStockLoading(false);
      }
    })();

    return () => {
      isActive = false;
    };
  }, [selectedProductId]);

  useEffect(() => {
    let isActive = true;

    if (!selectedProductId) {
      setHistoryRows([]);
      setHistoryError('');
      setOpeningBalance(0);
      return () => {
        isActive = false;
      };
    }

    if (dateFrom && dateTo && dateFrom > dateTo) {
      setHistoryRows([]);
      setHistoryError('Tanggal awal tidak boleh lebih besar dari tanggal akhir.');
      setOpeningBalance(0);
      return () => {
        isActive = false;
      };
    }

    (async () => {
      setHistoryLoading(true);
      setHistoryError('');
      try {
        const dateFromIso = dateFrom ? buildJakartaDayRange(dateFrom).from : undefined;
        const dateToIso = dateTo ? buildJakartaDayRange(dateTo).to : undefined;
        const [rows, opening] = await Promise.all([
          getLedgerHistory({
            productId: Number(selectedProductId),
            dateFrom: dateFromIso,
            dateTo: dateToIso,
            limit: AUDIT_ROW_LIMIT,
            shipmentGoLiveAt: warehouseGoLive.goLiveAt,
          }),
          dateFromIso
            ? getLedgerQuantitySum({
                productId: Number(selectedProductId),
                beforeDateExclusive: dateFromIso,
                shipmentGoLiveAt: warehouseGoLive.goLiveAt,
              })
            : Promise.resolve(0),
        ]);
        if (isActive) {
          setHistoryRows(rows || []);
          setOpeningBalance(Number(opening || 0));
        }
      } catch (e) {
        if (isActive) {
          setHistoryRows([]);
          setHistoryError(errorMessage(e, 'Gagal memuat history ledger produk.'));
          setOpeningBalance(0);
        }
      } finally {
        if (isActive) setHistoryLoading(false);
      }
    })();

    return () => {
      isActive = false;
    };
  }, [selectedProductId, dateFrom, dateTo, warehouseGoLive.goLiveAt]);

  const selectedProduct = useMemo(
    () => products.find(row => String(row.id) === selectedProductId) || null,
    [products, selectedProductId],
  );

  const filteredProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    let result = products;
    if (q) {
      result = products.filter(row => {
        const haystack = [
          row.name,
          row.category,
          row.entity,
          row.warehouse,
          row.unit,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return haystack.includes(q);
      });
    } else {
      result = products.slice(0, 300);
    }

    if (selectedProductId && !result.some(row => String(row.id) === selectedProductId)) {
      const picked = products.find(row => String(row.id) === selectedProductId);
      if (picked) result = [picked, ...result];
    }

    return result;
  }, [products, productSearch, selectedProductId]);

  const periodRows = useMemo(
    () => buildAuditRows(historyRows, openingBalance, auditUsesPreGoLiveWindow),
    [historyRows, openingBalance, auditUsesPreGoLiveWindow],
  );

  const displayedRows = useMemo(
    () => filterAuditRows(periodRows, movementFilter, rowSearch),
    [periodRows, movementFilter, rowSearch],
  );

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    historyRows.forEach(row => {
      counts[row.movement_type] = (counts[row.movement_type] || 0) + 1;
    });
    return counts;
  }, [historyRows]);

  const periodSummary = useMemo(
    () => summarizeAuditPeriod(periodRows, openingBalance),
    [periodRows, openingBalance],
  );

  const locationLabel = selectedProduct
    ? `${selectedProduct.warehouse || '-'} - ${selectedProduct.entity || '-'}`
    : '-';
  const currentStock = Number(stockSnapshot?.current_stock || 0);
  const hasNegativeBalance = currentStock < 0 || periodSummary.negativeRows > 0;

  const applyPreset = (days: number) => {
    const now = new Date();
    const to = new Date(now);
    const from = new Date(to);
    from.setDate(from.getDate() - (days - 1));
    setDateFrom(formatDateInputValue(from));
    setDateTo(formatDateInputValue(to));
  };

  return (
    <>
      <div style={{ marginBottom: 16 }}>
        <PreCutoffNotice
          title={auditUsesPreGoLiveWindow ? 'Mode Operasional Pra-SO' : 'Audit Produk Warehouse'}
          body={auditUsesPreGoLiveWindow
            ? `Range yang dipilih masih menyentuh periode sebelum warehouse go-live. Pada mode ini, Audit Produk tetap menampilkan jejak kerja WH seperti WIP, manual, transfer, reclass, dan disposal, tetapi shipment serta rekonsiliasi sistem sebelum go-live disembunyikan agar hasil stock opname tidak tercampur histori lama.`
            : 'Range yang dipilih sudah berada di era warehouse go-live. Deduction shipment dan activity warehouse dibaca bersama sebagai history audit yang normal.'}
        />
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          type="text"
          placeholder="Cari produk, kategori, gudang, entity..."
          value={productSearch}
          onChange={(e) => setProductSearch(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px', color: 'var(--text)', fontSize: 13, outline: 'none', minWidth: 260, flex: 1 }}
        />
        <select
          value={selectedProductId}
          onChange={(e) => setSelectedProductId(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px', color: 'var(--text)', fontSize: 13, outline: 'none', minWidth: 320, flex: 1 }}
        >
          <option value="">Pilih stok untuk diaudit</option>
          {filteredProducts.map(row => (
            <option key={row.id} value={row.id}>
              {row.name} ({row.category}) [{row.warehouse}-{row.entity}]
            </option>
          ))}
        </select>
        <input
          type="date"
          value={dateFrom}
          onChange={(e) => setDateFrom(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px', color: 'var(--text)', fontSize: 12, outline: 'none' }}
        />
        <input
          type="date"
          value={dateTo}
          onChange={(e) => setDateTo(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px', color: 'var(--text)', fontSize: 12, outline: 'none' }}
        />
        {[7, 30, 90].map((days) => (
          <button
            key={days}
            onClick={() => applyPreset(days)}
            style={{
              padding: '7px 10px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'transparent',
              color: 'var(--dim)',
              fontSize: 12,
              cursor: 'pointer',
              fontWeight: 600,
            }}
          >
            {days} hari
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          type="text"
          placeholder="Cari referensi, batch, user, catatan..."
          value={rowSearch}
          onChange={(e) => setRowSearch(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 12, outline: 'none', minWidth: 260, flex: 1 }}
        />
        <button
          onClick={() => setMovementFilter('all')}
          style={{
            padding: '4px 12px',
            borderRadius: 6,
            border: `1px solid ${movementFilter === 'all' ? 'var(--accent)' : 'var(--border)'}`,
            background: movementFilter === 'all' ? 'var(--accent-solid)' : 'transparent',
            color: movementFilter === 'all' ? '#fff' : 'var(--dim)',
            fontSize: 11,
            cursor: 'pointer',
            fontWeight: 600,
          }}
        >
          Semua ({historyRows.length})
        </button>
        {Object.entries(MOVEMENT_LABELS).map(([key, cfg]) => (
          <button
            key={key}
            onClick={() => setMovementFilter(movementFilter === key ? 'all' : key)}
            style={{
              padding: '4px 12px',
              borderRadius: 6,
              border: `1px solid ${movementFilter === key ? cfg.color : 'var(--border)'}`,
              background: movementFilter === key ? `color-mix(in srgb, ${cfg.color} 12%, transparent)` : 'transparent',
              color: toneText(movementFilter === key ? cfg.color : 'var(--dim)'),
              fontSize: 11,
              cursor: 'pointer',
              fontWeight: 600,
            }}
          >
            {cfg.label} ({typeCounts[key] || 0})
          </button>
        ))}
        {(productSearch || rowSearch || movementFilter !== 'all') && (
          <button
            onClick={() => {
              setProductSearch('');
              setRowSearch('');
              setMovementFilter('all');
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
            Reset Filter Lokal
          </button>
        )}
      </div>

      <div style={{ marginBottom: 12, fontSize: 11, color: 'var(--dim)' }}>
        {productsLoading
          ? 'Memuat daftar stok...'
          : productsError
            ? productsError
            : !productSearch && products.length > filteredProducts.length
              ? `Menampilkan ${filteredProducts.length} dari ${products.length} produk. Gunakan pencarian untuk menemukan SKU tertentu lebih cepat.`
              : `${filteredProducts.length} produk siap dipilih untuk audit.`}
      </div>

      {selectedProduct && (
        <div style={{
          marginBottom: 16,
          padding: 14,
          borderRadius: 12,
          border: '1px solid var(--border)',
          background: 'var(--card)',
          display: 'flex',
          gap: 14,
          flexWrap: 'wrap',
          alignItems: 'center',
        }}>
          <div style={{ flex: 1, minWidth: 260 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>{selectedProduct.name}</div>
            <div style={{ marginTop: 4, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: `color-mix(in srgb, ${CATEGORY_COLORS[selectedProduct.category] || '#94a3b8'} 12%, transparent)`, color: toneText(CATEGORY_COLORS[selectedProduct.category] || 'var(--dim)') }}>
                {selectedProduct.category}
              </span>
              <span style={{ fontSize: 11, color: 'var(--dim)' }}>{locationLabel}</span>
              <span style={{ fontSize: 11, color: 'var(--dim)' }}>Satuan: {selectedProduct.unit || '-'}</span>
            </div>
          </div>
          <div style={{ minWidth: 220 }}>
            <div style={{ fontSize: 11, color: 'var(--dim)', textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 }}>
              Saldo Sekarang
            </div>
            <div style={{ fontSize: 26, fontWeight: 700, fontFamily: 'monospace', color: currentStock < 0 ? 'var(--red)' : 'var(--text)' }}>
              {stockLoading ? '...' : currentStock.toLocaleString('id-ID')}
            </div>
          </div>
        </div>
      )}

      {hasNegativeBalance && selectedProduct && (
        <div style={{
          marginBottom: 16,
          padding: '12px 14px',
          borderRadius: 12,
          border: '1px solid #ef444440',
          background: 'rgba(127, 29, 29, 0.16)',
          color: 'var(--tone-red)',
          fontSize: 12,
          lineHeight: 1.55,
        }}>
          {currentStock < 0
            ? `Saldo saat ini untuk ${selectedProduct.name} sedang minus ${Math.abs(currentStock).toLocaleString('id-ID')} unit.`
            : `Pada periode terpilih ada ${periodSummary.negativeRows} movement yang membuat running balance sempat minus.`}
          {' '}Tab ini bisa dipakai untuk menelusuri titik waktu dan referensi transaksi yang menyebabkan saldo turun.
        </div>
      )}

      {!auditUsesPreGoLiveWindow && periodSummary.mismatchCount > 0 && (
        <div style={{
          marginBottom: 16,
          padding: '12px 14px',
          borderRadius: 12,
          border: '1px solid rgba(245, 158, 11, 0.25)',
          background: 'rgba(120, 53, 15, 0.18)',
          color: 'var(--tone-amber)',
          fontSize: 12,
          lineHeight: 1.55,
        }}>
          Terdeteksi {periodSummary.mismatchCount.toLocaleString('id-ID')} row dengan `running balance` tersimpan yang tidak sinkron.
          {' '}Untuk audit ini, kolom saldo dihitung ulang dari urutan transaksi aktual agar penelusuran lebih akurat.
        </div>
      )}

      <div style={{ display: 'flex', gap: 12, marginBottom: 18, flexWrap: 'wrap' }}>
        <KPICard label="Saldo Awal Periode" value={periodSummary.openingBalance.toLocaleString('id-ID')} color="#8b5cf6" sub={dateFrom ? `Sejak ${fullDateID(dateFrom)}` : 'Awal data'} />
        <KPICard label="Total Masuk" value={periodSummary.totalIn.toLocaleString('id-ID')} color="var(--green)" sub={`${periodRows.length} row ledger`} />
        <KPICard label="Total Keluar" value={periodSummary.totalOut.toLocaleString('id-ID')} color="#f97316" sub={dateTo ? `Sampai ${fullDateID(dateTo)}` : 'Sampai data terbaru'} />
        <KPICard label="Saldo Akhir Periode" value={periodSummary.closingBalance.toLocaleString('id-ID')} color={periodSummary.closingBalance < 0 ? 'var(--red)' : 'var(--accent)'} sub={`Net ${periodSummary.netMovement >= 0 ? '+' : ''}${periodSummary.netMovement.toLocaleString('id-ID')}`} />
        <KPICard label="Saldo Terendah" value={periodSummary.lowestBalance.toLocaleString('id-ID')} color={periodSummary.lowestBalance < 0 ? 'var(--red)' : '#06b6d4'} sub={periodSummary.negativeRows > 0 ? `${periodSummary.negativeRows} row balance minus` : 'Tidak pernah minus'} />
      </div>

      {historyLoading && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--dim)', fontSize: 12 }}>
          Memuat history ledger untuk produk terpilih...
        </div>
      )}

      {!!historyError && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid #ef444440', background: 'var(--card)', color: 'var(--tone-red)', fontSize: 12 }}>
          {historyError}
        </div>
      )}

      <div style={{ marginBottom: 10, fontSize: 11, color: 'var(--dim)' }}>
        {!selectedProductId
          ? 'Pilih satu produk dulu untuk melihat audit movement-nya.'
          : displayedRows.length !== periodRows.length
            ? `Menampilkan ${displayedRows.length} dari ${periodRows.length} row ledger dalam periode terpilih.`
            : periodRows.length >= AUDIT_ROW_LIMIT
              ? `Menampilkan ${AUDIT_ROW_LIMIT.toLocaleString('id-ID')} row terbaru. Sempitkan periode bila histori produk masih lebih panjang.`
              : `Menampilkan ${periodRows.length} row ledger dalam periode terpilih.`}
      </div>

      {selectedProductId && (
        <div style={{ marginBottom: 10, fontSize: 11, color: 'var(--dim)' }}>
          {auditUsesPreGoLiveWindow
            ? 'Mode operasional pra-SO aktif. `Qty` dihitung dari row yang terlihat, dan `Saldo` dibangun ulang setelah shipment/rekonsiliasi sistem pra-go-live disembunyikan.'
            : 'Urutan default: transaksi terbaru di paling atas. `Qty` adalah perubahan pada row itu, dan `Saldo` adalah posisi stok sesudah row tersebut dibukukan.'}
        </div>
      )}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {['Waktu', 'Tipe', 'Qty', 'Saldo', 'Batch', 'Referensi', 'Oleh', 'Catatan'].map((label) => (
                <th
                  key={label}
                  style={{
                    padding: '8px 10px',
                    textAlign: ['Tipe', 'Batch', 'Referensi', 'Catatan'].includes(label) ? 'left' : 'right',
                    color: 'var(--dim)',
                    fontWeight: 600,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {displayedRows.map(row => {
              const moveCfg = MOVEMENT_LABELS[row.movement_type] || { label: row.movement_type, color: 'var(--text)' };
              const qty = Number(row.quantity || 0);
              const balance = Number(row.balance_after || 0);
              const noteLabel = formatWarehouseLedgerNote(row);
              return (
                <tr key={row.id} style={{ borderBottom: '1px solid var(--bg-deep)', background: balance < 0 ? 'rgba(239, 68, 68, 0.08)' : 'transparent' }}>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11, whiteSpace: 'nowrap' }}>
                    {fmtDateTimeDetailed(row.created_at)}
                  </td>
                  <td style={{ padding: '6px 10px' }}>
                    <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: `color-mix(in srgb, ${moveCfg.color} 12%, transparent)`, color: toneText(moveCfg.color) }}>
                      {moveCfg.label}
                    </span>
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: qty > 0 ? 'var(--green)' : qty < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                    {qty > 0 ? '+' : ''}{qty.toLocaleString('id-ID')}
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: balance < 0 ? 'var(--red)' : 'var(--text)' }}>
                    {balance.toLocaleString('id-ID')}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11 }}>
                    {row.warehouse_batches?.batch_code || '-'}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11, whiteSpace: 'nowrap' }}>
                    {row.reference_type ? `${row.reference_type}${row.reference_id ? ` #${row.reference_id}` : ''}` : '-'}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11, whiteSpace: 'nowrap' }}>
                    {row.profiles?.full_name || row.profiles?.email || (row.created_by ? '...' : 'System')}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-muted)', fontSize: 11, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {noteLabel || '-'}
                  </td>
                </tr>
              );
            })}
            {!historyLoading && selectedProductId && displayedRows.length === 0 && (
              <tr>
                <td colSpan={8} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>
                  {rowSearch
                    ? `Tidak ditemukan row ledger yang cocok dengan "${rowSearch}".`
                    : 'Tidak ada movement untuk produk ini pada periode yang dipilih.'}
                </td>
              </tr>
            )}
            {!historyLoading && !selectedProductId && (
              <tr>
                <td colSpan={8} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>
                  Pilih satu produk untuk mulai audit saldo dan pergerakannya.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
