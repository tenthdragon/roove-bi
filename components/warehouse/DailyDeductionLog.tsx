import { useState } from 'react';
import type { DailyReport } from './useDailySummary';

const DEDUCTION_MATCH_STOP_WORDS = new Set([
  'roove',
  'sc',
  'sachet',
  'box',
  'pcs',
  'pc',
  'free',
  'bonus',
]);

function normalizeDeductionLabel(value: string) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function tokenizeDeductionLabel(value: string) {
  return normalizeDeductionLabel(value)
    .split(' ')
    .map(token => token.trim())
    .filter(token => token.length >= 2 && !DEDUCTION_MATCH_STOP_WORDS.has(token) && !/^\d+$/.test(token));
}

function deductionLabelsLookConsistent(scalevProduct: string, warehouseProduct: string) {
  const scalevTokens = tokenizeDeductionLabel(scalevProduct);
  const warehouseTokens = tokenizeDeductionLabel(warehouseProduct);
  if (scalevTokens.length === 0 || warehouseTokens.length === 0) return false;

  return scalevTokens.some(scalevToken =>
    warehouseTokens.some(warehouseToken =>
      warehouseToken.includes(scalevToken) || scalevToken.includes(warehouseToken)
    )
  );
}

export function DailyDeductionLog({ report }: { report: DailyReport }) {
  const { log, isGoLiveDate, operational: showOperationalMovementSummary } = report;
  const { loading: deductLogLoading, error: deductLogError } = log;
  const deductLogLoaded = !!log.data;
  const deductLog = log.data?.rows ?? [];
  const totalDeductedOrders = log.data?.totalUniqueOrders ?? 0;
  const [showDeductLog, setShowDeductLog] = useState(false);
  return (
    <div style={{ marginTop: 20 }}>
      {!showOperationalMovementSummary && (
        <div style={{ marginBottom: 10, padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(96,165,250,0.22)', background: 'rgba(96,165,250,0.08)', color: 'var(--tone-blue)', fontSize: 11, lineHeight: 1.55 }}>
          Untuk {isGoLiveDate ? 'hari go-live ini' : 'periode pra-go-live'}, yang ditampilkan di bawah hanya deduction shipment `OUT` per tanggal kirim. Koreksi sistem bertipe `Masuk` tidak dimasukkan ke ringkasan ini.
        </div>
      )}
      <button onClick={async () => {
        const next = !showDeductLog;
        setShowDeductLog(next);
        if (next && !deductLogLoaded && !deductLogLoading) {
          await log.load();
        }
      }}
        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center', gap: 6, color: 'var(--dim)', fontSize: 12, fontWeight: 600 }}>
        <span style={{ transform: showDeductLog ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s', fontSize: 10 }}>&#9660;</span>
        {deductLogLoaded
          ? `Deduction Summary (${totalDeductedOrders} orders, ${deductLog.length} produk)`
          : 'Deduction Summary (muat saat dibuka)'}
      </button>
      {showDeductLog && deductLogLoading && (
        <div style={{ marginTop: 10, fontSize: 12, color: 'var(--dim)' }}>Memuat deduction summary...</div>
      )}
      {showDeductLog && !!deductLogError && (
        <div style={{ marginTop: 10, fontSize: 12, color: 'var(--tone-red)' }}>{deductLogError}</div>
      )}
      {showDeductLog && deductLogLoaded && deductLog.length > 0 && (() => {
        // Group by entity
        const byEntity = new Map<string, typeof deductLog>();
        deductLog.forEach(d => {
          if (!byEntity.has(d.entity)) byEntity.set(d.entity, []);
          byEntity.get(d.entity)!.push(d);
        });
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 10 }}>
            {Array.from(byEntity.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([entity, rows]) => {
              const totalQty = rows.reduce((s, r) => s + r.total_qty, 0);
              return (
                <div key={entity} style={{ background: 'var(--bg)', borderRadius: 10, border: '1px solid var(--border)', overflow: 'hidden' }}>
                  <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text)' }}>{entity}</span>
                    <span style={{ fontSize: 11, color: 'var(--dim)' }}>{rows.length} produk &middot; {totalQty.toLocaleString('id-ID')} unit</span>
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                      <thead>
                        <tr style={{ borderBottom: '1px solid var(--border)' }}>
                          {['Scalev Product', 'Warehouse Product', 'Business', 'Total Qty', 'Orders'].map(h => (
                            <th key={h} style={{ padding: '6px 10px', textAlign: ['Total Qty', 'Orders'].includes(h) ? 'right' : 'left', color: 'var(--dim)', fontWeight: 600, fontSize: 10, textTransform: 'uppercase' }}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((d, i) => (
                          <tr key={i} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                            <td style={{ padding: '5px 10px', fontSize: 11, color: 'var(--text-secondary)' }}>{d.scalev_product}</td>
                            <td style={{
                              padding: '5px 10px',
                              fontSize: 11,
                              fontWeight: 600,
                              color: deductionLabelsLookConsistent(d.scalev_product, d.warehouse_product) ? 'var(--text)' : 'var(--tone-amber)'
                            }}>{d.warehouse_product}</td>
                            <td style={{ padding: '5px 10px', fontFamily: 'monospace', fontSize: 10 }}>{d.business_codes}</td>
                            <td style={{ padding: '5px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, fontSize: 12 }}>{d.total_qty.toLocaleString('id-ID')}</td>
                            <td style={{ padding: '5px 10px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--dim)', fontSize: 11 }}>{d.order_count}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>
        );
      })()}
      {showDeductLog && deductLogLoaded && deductLog.length === 0 && !deductLogLoading && !deductLogError && (
        <div style={{ marginTop: 10, fontSize: 12, color: 'var(--dim)' }}>Tidak ada deduction tercatat untuk tanggal ini.</div>
      )}
    </div>
  );
}
