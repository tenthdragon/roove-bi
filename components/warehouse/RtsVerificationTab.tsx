'use client';

import { usePermissions } from '@/lib/PermissionsContext';
import { toneText } from '@/lib/theme-tones';
import { fmtCompact } from '@/lib/utils';
import { fmtDateTime } from '@/lib/warehouse-display';
import { RtsPagination } from './RtsPagination';
import { RtsReviewItem } from './RtsReviewItem';
import { useRtsVerification } from './useRtsVerification';
import {
  RtsBreakdownIcon, RtsCheckIcon, reviewSurface, reviewSurface2, reviewBorder, reviewBorderSoft,
  reviewTextPrimary, reviewTextSecondary, reviewTextMuted, reviewAccent, reviewAccentFill,
  reviewAccentDim, reviewGreen, reviewGreenDim, reviewAmber, reviewRed, reviewRedDim, reviewSans,
  reviewMono, reviewInputStyle, reviewLabelStyle,
} from './RtsReviewPrimitives';

export function RtsVerificationTab({ onRefresh }: { onRefresh: () => void }) {
  const { can } = usePermissions();
  const {
    queue, expandedId, formByVerification, contextStatus, errorByVerification, submittingId, syncingVerificationId,
    toggleExpanded, updateVerificationNotes, handleComplete, handleResyncVerification, itemEditor,
  } = useRtsVerification(onRefresh);
  const { statusFilter, search, page, summary } = queue;
  const scopeLabel = (scope: string) => scope === 'pre_go_live' ? 'RTS Pra Go-Live' : 'RTS Pasca Go-Live';
  const statusTone = (status: string) => {
    if (status === 'completed') return { bg: 'var(--badge-green-bg)', color: 'var(--tone-emerald)', label: 'Selesai' };
    if (status === 'cancelled') return { bg: 'rgba(148,163,184,0.16)', color: 'var(--text-secondary)', label: 'Batal' };
    return { bg: 'var(--badge-yellow-bg)', color: 'var(--tone-amber)', label: 'Pending' };
  };
  return (
    <div style={{ width: '100%', fontFamily: reviewSans }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, marginBottom: 12 }}>
        {[
          { label: 'Pending Verifikasi', value: summary ? String(summary.pendingCount) : '—', borderTop: reviewAmber },
          { label: 'Selesai Diverifikasi', value: summary ? String(summary.completedCount) : '—', borderTop: reviewGreen },
          { label: 'Qty Menunggu Cek', value: summary ? fmtCompact(summary.pendingQty) : '—', borderTop: reviewAccent },
        ].map((card) => (
          <div key={card.label} style={{ background: reviewSurface, border: `1px solid ${reviewBorder}`, borderTop: `2px solid ${card.borderTop}`, borderRadius: 8, padding: '14px 16px' }}>
            <div style={{ fontSize: 9.5, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: reviewTextMuted, marginBottom: 8 }}>
              {card.label}
            </div>
            <div style={{ fontFamily: reviewMono, fontSize: 26, fontWeight: 500, color: reviewTextPrimary }}>
              {card.value}
            </div>
          </div>
        ))}
      </div>

      <div style={{ marginBottom: 14, padding: '11px 14px', borderRadius: 8, border: `1px solid ${reviewBorder}`, background: reviewSurface, color: reviewTextSecondary, fontSize: 12, lineHeight: 1.6, display: 'flex', gap: 9, alignItems: 'flex-start' }}>
        <RtsBreakdownIcon color={reviewTextMuted} size={13} />
        Returned / RTS tidak lagi otomatis kembali ke stock. Jika barang masih utuh, tim gudang bisa balikan langsung ke produk FG. Jika tidak utuh, alokasikan manual ke sachet WIP, material, atau komponen lain yang benar-benar masih layak.
      </div>

      <div id="rts-filters" style={{ display: 'flex', gap: 8, marginBottom: 18, flexWrap: 'wrap', alignItems: 'center' }}>
        {[
          { key: 'pending' as const, label: 'Pending' },
          { key: 'completed' as const, label: 'Selesai' },
          { key: 'cancelled' as const, label: 'Batal' },
          { key: 'all' as const, label: 'Semua' },
        ].map((option) => (
          <button
            key={option.key}
            aria-pressed={statusFilter === option.key}
            onClick={() => queue.setStatusFilter(option.key)}
            style={{
              padding: '5px 13px',
              borderRadius: 20,
              border: `1px solid ${statusFilter === option.key ? reviewAccent : reviewBorder}`,
              background: statusFilter === option.key ? reviewAccentFill : reviewSurface2,
              color: statusFilter === option.key ? '#fff' : reviewTextSecondary,
              fontSize: 12,
              fontWeight: 500,
              cursor: 'pointer',
              transition: 'all .15s',
            }}
          >
            {option.label}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <input
          type="text"
          placeholder="Cari order / produk..."
          value={search}
          maxLength={200}
          aria-label="Cari order atau produk RTS"
          onChange={(e) => queue.setSearch(e.target.value)}
          style={{ ...reviewInputStyle, marginLeft: 'auto', width: 'min(100%, 210px)', borderRadius: 5, padding: '6px 11px', fontSize: 12.5 }}
        />
      </div>

      <RtsPagination {...queue} />
      {page === undefined ? (
        <div role="status">Memuat antrean RTS...</div>
      ) : page === null ? (
        <div role="alert">
          Gagal memuat antrean RTS. <button type="button" onClick={queue.retry}>Coba lagi</button>
        </div>
      ) : page.rows.length === 0 ? (
        <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12 }}>
          Tidak ada antrean RTS untuk filter yang dipilih.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {page.rows.map((row) => {
            const verificationId = Number(row.id);
            const isExpanded = expandedId === verificationId;
            const tone = statusTone(row.status);
            const form = formByVerification[verificationId] || { notes: '', items: {} };
            const isPending = row.status === 'pending';
            const itemCount = (row.items || []).length;

            return (
              <div key={verificationId} style={{ background: reviewSurface, border: `1px solid ${reviewBorder}`, borderRadius: 8, overflow: 'hidden' }}>
                <button
                  onClick={() => toggleExpanded(row)}
                  style={{ width: '100%', padding: '12px 16px', border: 'none', background: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap', borderBottom: `1px solid ${reviewBorderSoft}` }}
                >
                  <span style={{ fontFamily: reviewMono, fontSize: 13, fontWeight: 500, color: reviewTextPrimary, letterSpacing: '0.02em' }}>
                    {row.order_id}
                  </span>
                  {row.business_code && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 7px', borderRadius: 12, fontSize: 10, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', background: 'rgba(108,127,255,0.15)', color: 'var(--tone-indigo)' }}>
                      {row.business_code}
                    </span>
                  )}
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 7px', borderRadius: 12, fontSize: 10, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', background: tone.bg, color: toneText(tone.color) }}>
                    {tone.label}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 7px', borderRadius: 12, fontSize: 10, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', background: reviewGreenDim, color: reviewGreen }}>
                    {scopeLabel(row.scope)}
                  </span>

                  <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <div style={{ background: reviewSurface2, border: `1px solid ${reviewBorder}`, borderRadius: 4, padding: '3px 8px', fontSize: 11.5, color: reviewTextSecondary }}>
                      <strong style={{ color: reviewTextPrimary, fontWeight: 600 }}>{itemCount}</strong> item
                    </div>
                    <div style={{ background: reviewSurface2, border: `1px solid ${reviewBorder}`, borderRadius: 4, padding: '3px 8px', fontSize: 11.5, color: reviewTextSecondary }}>
                      Qty total <strong style={{ color: reviewTextPrimary, fontWeight: 600 }}>{Number(row.expected_total_qty || 0).toLocaleString('id-ID')}</strong>
                    </div>
                    <span style={{ color: reviewTextMuted, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 3, transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform .18s ease' }}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polyline points="18 15 12 9 6 15" />
                      </svg>
                    </span>
                  </div>
                </button>
                <div style={{ padding: '5px 16px 9px', fontSize: 11.5, color: reviewTextMuted, borderBottom: `1px solid ${reviewBorderSoft}` }}>
                  Status: {(row.order_status || '-').toUpperCase()} · Triggered {fmtDateTime(row.triggered_at)}
                  {row.completed_at ? ` · Selesai ${fmtDateTime(row.completed_at)}` : ''}
                  {row.notes ? ` · ${row.notes}` : ''}
                </div>
                {isExpanded && (
                  <fieldset disabled={submittingId === verificationId} style={{ minWidth: 0, margin: 0, padding: 0, border: 0 }}>
                    {(row.items || []).length === 0 ? (
                      <div style={{ padding: '16px', color: reviewTextSecondary, fontSize: 12, lineHeight: 1.6 }}>
                        <div style={{ fontWeight: 700, color: reviewTextPrimary, marginBottom: 6 }}>
                          RTS ini sudah tertangkap, tetapi belum bisa dibentuk menjadi item verifikasi.
                        </div>
                        <div>
                          {row.notes || 'Benahi Item Mapping/business terlebih dulu, lalu refresh queue RTS atau tunggu event webhook berikutnya memicu re-sync.'}
                        </div>
                        {isPending && can('wh:mapping_sync') && (
                          <div style={{ marginTop: 12, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                            <button
                              onClick={() => handleResyncVerification(row)}
                              disabled={syncingVerificationId === verificationId}
                              style={{
                                padding: '7px 12px',
                                borderRadius: 6,
                                border: `1px solid ${reviewAccent}`,
                                background: syncingVerificationId === verificationId ? reviewAccentDim : 'transparent',
                                color: reviewAccent,
                                fontSize: 11.5,
                                fontWeight: 600,
                                cursor: syncingVerificationId === verificationId ? 'wait' : 'pointer',
                                opacity: syncingVerificationId === verificationId ? 0.7 : 1,
                              }}
                            >
                              {syncingVerificationId === verificationId ? 'Syncing...' : 'Sync Ulang RTS'}
                            </button>
                            <span style={{ fontSize: 11, color: reviewTextMuted }}>
                              Gunakan ini setelah mapping bundle / produk sudah dibetulkan.
                            </span>
                          </div>
                        )}
                        {!!errorByVerification[verificationId] && (
                          <div style={{ marginTop: 10, color: reviewRed, fontSize: 11.5 }}>
                            {errorByVerification[verificationId]}
                          </div>
                        )}
                      </div>
                    ) : isPending && contextStatus[verificationId] !== 'ready' ? (
                      <div role="status" style={{ padding: '16px', color: reviewTextSecondary, fontSize: 12 }}>
                        {errorByVerification[verificationId] || 'Memuat kandidat produk dan batch…'}
                      </div>
                    ) : (
                      <div>
                        {row.items.map((item, index) => (
                          <RtsReviewItem
                            key={item.id} item={item} itemState={form.items[item.id]} editor={itemEditor}
                            verificationId={verificationId} isPending={isPending} last={index === itemCount - 1}
                          />
                        ))}
                      </div>
                    )}

                    {isPending && contextStatus[verificationId] === 'ready' && (row.items || []).length > 0 && (
                      <div style={{ padding: '13px 16px', background: reviewSurface2, borderTop: `1px solid ${reviewBorderSoft}` }}>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12, alignItems: 'end' }}>
                          <div>
                            <label style={reviewLabelStyle}>Catatan Verifikasi Order</label>
                            <textarea
                              value={form.notes || ''}
                              onChange={(e) => updateVerificationNotes(verificationId, e.target.value)}
                              placeholder="Contoh: 10 utuh balik ke FG, 8 dibongkar ke WIP, 2 loss"
                              style={{ ...reviewInputStyle, minHeight: 54, resize: 'vertical', fontSize: 12, lineHeight: 1.5 }}
                            />
                            {!!errorByVerification[verificationId] && (
                              <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 8, background: reviewRedDim, color: 'var(--tone-red)', fontSize: 12 }}>
                                {errorByVerification[verificationId]}
                              </div>
                            )}
                          </div>

                          {!can('wh:stock_masuk') ? (
                            <div style={{ color: reviewTextSecondary, fontSize: 12, maxWidth: 220 }}>
                              Akun ini belum punya izin `stock masuk` untuk menyelesaikan verifikasi RTS.
                            </div>
                          ) : (
                            <button
                              onClick={() => handleComplete(row)}
                              disabled={submittingId !== null}
                              style={{ padding: '9px 20px', background: 'var(--green-solid)', border: 'none', borderRadius: 5, color: '#fff', fontSize: 13, fontWeight: 700, cursor: submittingId === verificationId ? 'wait' : 'pointer', opacity: submittingId === verificationId ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', justifySelf: 'end' }}
                            >
                              <RtsCheckIcon color="#fff" size={14} />
                              {submittingId === verificationId ? 'Menyimpan...' : 'Selesaikan Verifikasi RTS'}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </fieldset>
                )}
              </div>
            );
          })}
        </div>
      )}
      {page && page.rows.length > 5 && <RtsPagination {...queue} />}
    </div>
  );
}
