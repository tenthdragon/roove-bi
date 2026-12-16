import { useMemo, useState } from 'react';
import { usePermissions } from '@/lib/PermissionsContext';
import { fullDateID } from '@/lib/warehouse-display';
import { backfillSingleOrder } from '@/lib/warehouse-deduction-actions';
import { toneText } from '@/lib/theme-tones';
import { KPICard } from './WarehousePrimitives';
import { dailyError, type DailyReport } from './useDailySummary';

interface Props {
  report: DailyReport;
  onRefresh: () => void;
}

export function DailyDeductionQueue({ report, onRefresh }: Props) {
  const { date, queue, repairs, beginRepair } = report;
  const bulkRepairRunning = repairs.some(job => job.orderId === null);
  const bulkDisabled = repairs.length > 0;
  const { can } = usePermissions();
  const alerts = useMemo(() => queue.data?.rows ?? [], [queue.data]);
  const totalAlertsCount = queue.data?.totalCount ?? 0;
  const alertsOffset = queue.data?.offset ?? 0;
  const alertsPageSize = queue.data?.limit ?? 100;
  const alertsHasMore = queue.data?.hasMore;
  const alertsLoaded = !!queue.data;
  const { loading: alertsLoading, error: alertsError } = queue;
  const [syncResults, setSyncResults] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [bulkRepairResult, setBulkRepairResult] = useState<null | {
    date: string;
    checked: number;
    deducted: number;
    reversed: number;
    skipped: number;
  }>(null);
  const [bulkRepairError, setBulkRepairError] = useState('');
  const visibleAlertsStart = alerts.length > 0 ? alertsOffset + 1 : 0;
  const visibleAlertsEnd = alertsOffset + alerts.length;
  const queuePageStats = useMemo(() => {
    return alerts.reduce((acc, alert) => {
      acc.loaded += 1;
      if (alert.problem === 'unknown') acc.readyToRepair += 1;
      else if (alert.problem === 'no_product_mapping') acc.needsProductMapping += 1;
      else if (alert.problem === 'no_business_mapping') acc.needsBusinessMapping += 1;
      else if (alert.problem === 'no_order_lines') acc.needsOrderData += 1;
      return acc;
    }, {
      loaded: 0,
      readyToRepair: 0,
      needsProductMapping: 0,
      needsBusinessMapping: 0,
      needsOrderData: 0,
    });
  }, [alerts]);

  async function handleBulkRepair() {
    if (bulkDisabled || !can('wh:mapping_sync')) return;
    const confirmMessage = [
      `Repair deduction untuk semua order shipped/completed pada ${fullDateID(date)}?`,
      '',
      'Aksi ini tidak menghapus ledger lama.',
      'Sistem akan reconcile order satu per satu: reversal selisih lama lalu menulis deduction final yang benar bila perlu.',
    ].join('\n');
    if (typeof window !== 'undefined' && !window.confirm(confirmMessage)) return;

    const job = beginRepair(null);
    if (!job) return;
    setBulkRepairError('');
    try {
      const response = await fetch('/api/warehouse-deduction-repair', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ date }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error || 'Gagal menjalankan repair deduction harian.');
      }
      const result = payload || {};
      setBulkRepairResult({
        date,
        checked: Number(result.checked || 0),
        deducted: Number(result.deducted || 0),
        reversed: Number(result.reversed || 0),
        skipped: Number(result.skipped || 0),
      });
      await job.refresh(onRefresh);
    } catch (err) {
      const message = dailyError(err, '').trim();
      if (message === 'Load failed' || message === 'Failed to fetch') {
        setBulkRepairError('Gagal menghubungi server repair. Muat ulang pratinjau untuk memeriksa hasil sebelum mencoba lagi.');
      } else {
        setBulkRepairError(message || 'Gagal menjalankan repair deduction harian.');
      }
    } finally {
      job.finish();
    }
  }
  return (
    <>
      {/* ── Deduction Guardrail ── */}
      <div style={{ marginTop: 20, background: 'var(--card)', border: `1px solid ${totalAlertsCount > 0 ? 'rgba(245,158,11,0.28)' : 'var(--border)'}`, borderRadius: 12, padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: totalAlertsCount > 0 ? 'var(--tone-amber)' : 'var(--green)' }}>
              Guardrail Deduction Harian
            </div>
            <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 2, maxWidth: 720 }}>
              Monitor ini membandingkan deduction ledger terhadap target canonical order shipped/completed pada tanggal terpilih. Jika mismatch, backlog akan muncul di sini sebelum tim menyadarinya dari stok minus.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              onClick={() => queue.load(0)}
              disabled={alertsLoading || bulkRepairRunning}
              style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: alertsLoading || bulkRepairRunning ? 'var(--dim)' : 'var(--accent)', fontSize: 11, cursor: alertsLoading || bulkRepairRunning ? 'wait' : 'pointer', fontWeight: 600 }}>
              {alertsLoading ? 'Memuat Queue...' : 'Refresh Guardrail'}
            </button>
            {can('wh:mapping_sync') && (
              <button
                onClick={handleBulkRepair}
                disabled={bulkDisabled}
                style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid rgba(245,158,11,0.32)', background: bulkDisabled ? 'transparent' : 'rgba(245,158,11,0.12)', color: bulkRepairRunning ? 'var(--dim)' : 'var(--tone-amber)', fontSize: 11, cursor: bulkDisabled ? 'wait' : 'pointer', fontWeight: 700 }}>
                {bulkRepairRunning ? 'Repair Berjalan...' : 'Repair Semua Order Tanggal Ini'}
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginTop: 14 }}>
          <KPICard
            label="Backlog Total"
            value={alertsLoaded ? totalAlertsCount.toLocaleString('id-ID') : alertsLoading ? '...' : '-'}
            color={totalAlertsCount > 0 ? '#f59e0b' : 'var(--green)'}
            sub={alertsLoaded ? `Tanggal ${fullDateID(date)}` : alertsError ? 'Klik Muat Queue untuk mencoba lagi' : 'Queue sedang dimuat otomatis'}
          />
          <KPICard
            label="Siap Direpair"
            value={alertsLoaded ? queuePageStats.readyToRepair.toLocaleString('id-ID') : '-'}
            color="#60a5fa"
            sub={alertsLoaded ? 'Pada halaman queue aktif' : 'Menunggu queue'}
          />
          <KPICard
            label="Butuh Item Mapping"
            value={alertsLoaded ? (queuePageStats.needsProductMapping + queuePageStats.needsBusinessMapping).toLocaleString('id-ID') : '-'}
            color="#f59e0b"
            sub={alertsLoaded ? 'Produk/business mapping di page aktif' : 'Menunggu queue'}
          />
          <KPICard
            label="Butuh Data Order"
            value={alertsLoaded ? queuePageStats.needsOrderData.toLocaleString('id-ID') : '-'}
            color="#94a3b8"
            sub={alertsLoaded ? 'No lines / perlu re-sync order' : 'Menunggu queue'}
          />
        </div>

        {alertsLoaded && (
          <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 10, border: `1px solid ${totalAlertsCount > 0 ? 'rgba(245,158,11,0.24)' : 'rgba(16,185,129,0.24)'}`, background: totalAlertsCount > 0 ? 'rgba(245,158,11,0.08)' : 'rgba(16,185,129,0.08)', color: totalAlertsCount > 0 ? 'var(--tone-amber)' : 'var(--tone-green)', fontSize: 11, lineHeight: 1.5 }}>
            {totalAlertsCount > 0
              ? `Masih ada ${totalAlertsCount.toLocaleString('id-ID')} order yang deduction ledger-nya belum sama dengan target final. Breakdown kartu di atas mengikuti halaman queue aktif${alertsHasMore ? ' karena backlog lebih besar dari satu halaman' : ''}.`
              : 'Tidak ada mismatch deduction yang terdeteksi untuk tanggal ini. Jalur deduction dan ledger saat ini konsisten.'}
          </div>
        )}

        {!!bulkRepairError && (
          <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(239,68,68,0.25)', background: 'rgba(239,68,68,0.08)', color: 'var(--tone-red)', fontSize: 11 }}>
            {bulkRepairError}
          </div>
        )}

        {bulkRepairResult && (
          <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(96,165,250,0.22)', background: 'rgba(96,165,250,0.08)', color: 'var(--tone-blue)', fontSize: 11, lineHeight: 1.5 }}>
            {`Repair ${fullDateID(bulkRepairResult.date)} selesai. Dicek ${bulkRepairResult.checked.toLocaleString('id-ID')} order, menulis ${bulkRepairResult.deducted.toLocaleString('id-ID')} deduction baru, membuat ${bulkRepairResult.reversed.toLocaleString('id-ID')} reversal, dan melewati ${bulkRepairResult.skipped.toLocaleString('id-ID')} item yang masih butuh mapping/data order.`}
          </div>
        )}
      </div>

      {/* ── Deduction Alerts ── */}
      <div style={{ marginTop: 20, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: alertsLoaded ? 10 : 0 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--tone-amber)' }}>Order Belum Deduct</div>
            <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 2 }}>
              Queue ini dimuat per halaman agar tetap stabil saat shipment harian ribuan.
            </div>
            {alertsLoaded && (
              <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 6 }}>
                {totalAlertsCount > 0
                  ? `Menampilkan ${visibleAlertsStart}-${visibleAlertsEnd} dari ${totalAlertsCount} order bermasalah`
                  : 'Tidak ada order bermasalah untuk tanggal ini.'}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {alertsLoaded && totalAlertsCount > alertsPageSize && (
              <>
                <button
                  onClick={() => queue.load(Math.max(alertsOffset - alertsPageSize, 0))}
                  disabled={alertsLoading || alertsOffset === 0}
                  style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: alertsLoading || alertsOffset === 0 ? 'var(--dim)' : 'var(--text)', fontSize: 11, cursor: alertsLoading || alertsOffset === 0 ? 'not-allowed' : 'pointer', fontWeight: 600 }}>
                  Sebelumnya
                </button>
                <button
                  onClick={() => queue.load(alertsOffset + alertsPageSize)}
                  disabled={alertsLoading || !alertsHasMore}
                  style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: alertsLoading || !alertsHasMore ? 'var(--dim)' : 'var(--text)', fontSize: 11, cursor: alertsLoading || !alertsHasMore ? 'not-allowed' : 'pointer', fontWeight: 600 }}>
                  Berikutnya
                </button>
              </>
            )}
            <button
              onClick={() => queue.load(0)}
              disabled={alertsLoading}
              style={{ padding: '5px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: alertsLoading ? 'var(--dim)' : 'var(--accent)', fontSize: 11, cursor: alertsLoading ? 'wait' : 'pointer', fontWeight: 600 }}>
              {alertsLoading ? 'Memuat...' : alertsLoaded ? 'Refresh Halaman 1' : 'Muat Queue'}
            </button>
          </div>
        </div>

        {!!alertsError && (
          <div style={{ marginTop: 10, fontSize: 11, color: 'var(--tone-red)' }}>{alertsError}</div>
        )}

        {alertsLoaded && !alertsLoading && alerts.length === 0 && !alertsError && (
          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--dim)' }}>Tidak ada order bermasalah untuk tanggal ini.</div>
        )}

        {alertsLoaded && alerts.length > 0 && (
          <div style={{ overflowX: 'auto', marginTop: 10 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)' }}>
                  {['Order ID', 'Business', 'Produk', 'Masalah', 'Aksi'].map(h => (
                    <th key={h} style={{ padding: '6px 10px', textAlign: 'left', color: 'var(--dim)', fontWeight: 600, fontSize: 10, textTransform: 'uppercase' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {alerts.map(a => {
                  const syncing = repairs.some(job => job.orderId === a.order_id);
                  const syncDisabled = syncing || bulkRepairRunning;
                  const result = syncResults[a.order_id];
                  if (result?.ok) return null;
                  const problemColors: Record<string, { bg: string; color: string; label: string }> = {
                    no_business_mapping: { bg: 'var(--badge-red-bg)', color: 'var(--red)', label: 'No Mapping' },
                    no_product_mapping: { bg: 'var(--badge-yellow-bg)', color: 'var(--yellow)', label: 'Produk?' },
                    no_order_lines: { bg: 'rgba(148,163,184,0.18)', color: 'var(--dim)', label: 'No Lines' },
                    unknown: { bg: 'var(--accent-subtle)', color: 'var(--tone-indigo)', label: 'Belum Sync' },
                  };
                  const pc = problemColors[a.problem] || problemColors.unknown;
                  const canSyncThisOrder = a.problem === 'unknown' && can('wh:mapping_sync');
                  return (
                    <tr key={a.order_id} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                      <td style={{ padding: '6px 10px', fontFamily: 'monospace', fontSize: 11, fontWeight: 600 }}>{a.order_id}</td>
                      <td style={{ padding: '6px 10px', fontFamily: 'monospace', fontSize: 11 }}>{a.business_code}</td>
                      <td style={{ padding: '6px 10px', fontSize: 11, color: 'var(--text-secondary)', maxWidth: 200 }}>
                        {a.product_lines.map(p => `${p.product_name} x${p.quantity}`).join(', ')}
                      </td>
                      <td style={{ padding: '6px 10px' }}>
                        <span style={{ padding: '2px 8px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: pc.bg, color: toneText(pc.color) }}>{pc.label}</span>
                        <div style={{ fontSize: 10, color: 'var(--dim)', marginTop: 2 }}>{a.problem_detail}</div>
                      </td>
                      <td style={{ padding: '6px 10px' }}>
                        {result && !result.ok ? (
                          <span style={{ fontSize: 10, color: 'var(--red)' }}>{result.msg}</span>
                        ) : !can('wh:mapping_sync') ? (
                          <span style={{ fontSize: 10, color: 'var(--dim)' }}>Read only</span>
                        ) : !canSyncThisOrder ? (
                          a.problem === 'no_product_mapping' ? (
                            <a
                              href="/dashboard/warehouse-settings?tab=catalog-mapping"
                              style={{ fontSize: 10, color: 'var(--accent)', textDecoration: 'none', fontWeight: 600 }}
                            >
                              Benahi Item Mapping
                            </a>
                          ) : (
                            <span style={{ fontSize: 10, color: 'var(--dim)' }}>
                              {a.problem === 'no_business_mapping' ? 'Benahi mapping business' : 'Cek data order'}
                            </span>
                          )
                        ) : (
                          <button
                            onClick={async () => {
                              const job = beginRepair(a.order_id);
                              if (!job) return;
                              try {
                                const r = await backfillSingleOrder(a.order_id);
                                if (r.deducted > 0) {
                                  setSyncResults(prev => ({ ...prev, [a.order_id]: { ok: true, msg: `${r.deducted} dideduct` } }));
                                  await job.refresh(onRefresh);
                                } else {
                                  setSyncResults(prev => ({ ...prev, [a.order_id]: { ok: false, msg: ('message' in r && typeof r.message === 'string' && r.message) || `0 dideduct, ${r.skipped} dilewati` } }));
                                }
                              } catch (err) {
                                setSyncResults(prev => ({ ...prev, [a.order_id]: { ok: false, msg: dailyError(err, 'Gagal melakukan sinkronisasi.') } }));
                              } finally {
                                job.finish();
                              }
                            }}
                            disabled={syncDisabled}
                            style={{ padding: '3px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--accent)', fontSize: 11, cursor: syncDisabled ? 'wait' : 'pointer', fontWeight: 600, opacity: syncDisabled ? 0.5 : 1 }}>
                            {syncing ? '...' : 'Sync'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
