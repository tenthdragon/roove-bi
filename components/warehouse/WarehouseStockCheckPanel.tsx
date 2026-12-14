'use client';

import { useEffect, useState } from 'react';
import { useWorkspace } from '@/lib/WorkspaceContext';
import { getWarehouseStockCheck } from '@/lib/warehouse-stock-read-actions';
import type { WarehouseStockCheck } from '@/lib/warehouse-stock-check';

const date = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});
const qty = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 8 });
const signed = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 8, signDisplay: 'exceptZero' });
const status = { baseline: 'Sejak awal', new: 'Baru', changed: 'Berubah' };
const cell = { padding: '8px 12px', borderBottom: '1px solid var(--border)' };

export function WarehouseStockCheckPanel() {
  const { activeWorkspace, switching } = useWorkspace();
  if (switching) return null;
  return <StockCheck key={activeWorkspace.id} workspaceId={activeWorkspace.id} />;
}

function StockCheck({ workspaceId }: { workspaceId: string }) {
  const [report, setReport] = useState<WarehouseStockCheck | null>();
  const [stale, setStale] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let busy = false;
    async function read() {
      if (busy) return;
      busy = true;
      try {
        const result = await getWarehouseStockCheck();
        if (cancelled) return;
        if (result && result.workspace_id !== workspaceId) throw new Error('Workspace berubah');
        setStale(Boolean(result && Date.now() - Date.parse(result.checked_at) > 35 * 60_000));
        setReport(result);
        setFailed(false);
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        busy = false;
      }
    }
    void read();
    // Read only the saved result, never start an inventory scan from the browser.
    if (typeof document === 'undefined') return () => { cancelled = true; };
    const refresh = () => { if (!document.hidden) void read(); };
    const timer = setInterval(refresh, 5 * 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [workspaceId, attempt]);

  if (!failed && report === undefined) return null;
  if (failed || !report) {
    return (
      <div role="status" style={{ marginBottom: 14, fontSize: 12, color: 'var(--tone-red)' }}>
        {failed ? 'Hasil pemeriksaan stok tidak dapat dimuat.' : 'Belum ada hasil pemeriksaan Batch dan Ledger.'}
        {' '}<button type="button" onClick={() => setAttempt(value => value + 1)}>Muat ulang</button>
      </div>
    );
  }
  const issues = report.issues;
  const changed = issues.filter(row => row.status !== 'baseline').length;
  const gaps = issues.filter(row => row.has_gap).length;
  const negative = issues.reduce((total, row) => total + row.negative_count, 0);


  return (
    <section aria-label="Pemeriksaan stok" style={{
      marginBottom: 16, border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card)',
      fontSize: 12, padding: '12px 14px',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <strong>Batch dan Ledger</strong>
        {issues.length > 0 ? (
          <>
            <span style={{ color: 'var(--tone-red)' }}>{gaps} produk berselisih · {negative} batch negatif</span>
            {changed > 0 && <strong>{changed} produk baru atau berubah sejak pemeriksaan awal</strong>}
          </>
        ) : <span>{report.products_checked ? 'Tidak ada selisih atau batch negatif saat diperiksa' : 'Tidak ada produk aktif'}</span>}
        <span style={{ color: 'var(--dim)' }}>
          {report.products_checked} produk · {date.format(new Date(report.checked_at))} WIB
        </span>
        {issues.length > 0 && (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
            style={{ marginLeft: 'auto', cursor: 'pointer', border: 0, color: 'var(--tone-blue)', background: 'transparent', fontWeight: 600 }}>
            {expanded ? 'Tutup rincian' : 'Lihat rincian'}
          </button>
        )}
      </div>
      {stale && <div role="alert" style={{ marginTop: 8, color: 'var(--tone-red)' }}>Hasil lebih dari 35 menit. Periksa jadwal pemeriksaan stok sebelum menggunakan angka ini.</div>}
      {expanded && issues.length > 0 && (
        <>
          <p style={{ color: 'var(--dim)', lineHeight: 1.6 }}>
            Selisih = Batch aktif positif − Ledger. Batch negatif ditampilkan terpisah.
            {' '}Acuan awal {date.format(new Date(report.baseline_at))} WIB. Periksa fisik sebelum melakukan koreksi.
          </p>
          <div style={{ overflowX: 'auto', maxHeight: 340 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', whiteSpace: 'nowrap', textAlign: 'right' }}>
              <thead style={{ background: 'var(--bg)', position: 'sticky', top: 0 }}>
                <tr>{['Produk', 'Gudang · Entitas', 'Satuan', 'Batch', 'Ledger', 'Selisih', 'Batch negatif (qty)', 'Status', 'Perubahan WIB'].map((label, i) =>
                  <th key={label} scope="col" style={{ ...cell, textAlign: i < 3 ? 'left' : 'right' }}>{label}</th>)}</tr>
              </thead>
              <tbody>
                {issues.map(row => (
                  <tr key={row.product_id}>
                    <th scope="row" style={{ ...cell, textAlign: 'left' }}>{row.product_name} · #{row.product_id}</th>
                    <td style={{ ...cell, textAlign: 'left' }}>{[row.warehouse, row.entity].filter(Boolean).join(' · ')}</td>
                    <td style={{ ...cell, textAlign: 'left' }}>{row.unit}</td>
                    <td style={cell}>{qty.format(row.batch_qty)}</td>
                    <td style={cell}>{qty.format(row.ledger_qty)}</td>
                    <td style={{ ...cell, fontWeight: 600 }}>{row.has_gap ? signed.format(row.gap) : '—'}</td>
                    <td style={cell}>{row.negative_count ? `${row.negative_count} (${qty.format(row.negative_qty)})` : '—'}</td>
                    <td style={cell}>{status[row.status]}</td>
                    <td style={cell}>{date.format(new Date(row.changed_at))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
