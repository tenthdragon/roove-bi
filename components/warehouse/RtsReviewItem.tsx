import type { RtsItem, RtsItemDraft } from '@/lib/warehouse-rts-allocation';
import { isRtsDecomposeTargetCategory, rtsQuantities, setRtsMode } from '@/lib/warehouse-rts-allocation';
import type { useRtsVerification } from './useRtsVerification';
import { RtsBatchSelect } from './RtsBatchSelect';
import {
  RtsCubeIcon, RtsShieldIcon, RtsBreakdownIcon, RtsPlusIcon, RtsTrashIcon, reviewSurface2,
  reviewSurface3, reviewBorder, reviewBorderSoft, reviewTextPrimary, reviewTextSecondary,
  reviewTextMuted, reviewAccent, reviewAccentFill, reviewAccentDim, reviewAccentGlow, reviewGreen,
  reviewGreenDim, reviewAmber, reviewAmberDim, reviewRed, reviewRedDim, reviewMono, reviewInputStyle,
  reviewLabelStyle,
} from './RtsReviewPrimitives';

interface Props {
  item: RtsItem;
  itemState?: RtsItemDraft;
  verificationId: number;
  isPending: boolean;
  last: boolean;
  editor: ReturnType<typeof useRtsVerification>['itemEditor'];
}

export function RtsReviewItem({ item, itemState, verificationId, isPending, last, editor }: Props) {
  const {
    batchOptionsByProduct, failedBatchLoads, returnTargetsBySourceProduct,
    updateVerificationItem, updateAllocation, addAllocation, removeAllocation,
  } = editor;
  const mode = itemState?.mode || item.return_mode || 'same_product';
  const sourceProductId = Number(item.warehouse_product_id);
  const batchOptions = batchOptionsByProduct[sourceProductId] || [];
  const allocations = itemState?.allocations ?? [];
  const expectedQty = Number(item.expected_qty || 0);
  const { totalAllocated, damagedQty } = rtsQuantities({
    mode, expectedQty, allocations,
    restockQty: itemState?.restockQty ?? item.restock_qty ?? item.expected_qty ?? 0,
  });
  const returnTargets = (returnTargetsBySourceProduct[sourceProductId] || [])
    .filter((candidate) => isRtsDecomposeTargetCategory(candidate.category));
  const allocationDefaultNotes = itemState?.allocationDefaultNotes || '';

  return (
    <div style={{ padding: '14px 16px', borderBottom: last && !isPending ? 'none' : `1px solid ${reviewBorderSoft}` }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 11, marginBottom: 11 }}>
        <div style={{ width: 30, height: 30, borderRadius: 7, background: mode === 'same_product' ? reviewGreenDim : reviewAccentDim, border: `1px solid ${mode === 'same_product' ? 'rgba(62,207,142,.2)' : 'rgba(108,127,255,.2)'}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <RtsCubeIcon color={mode === 'same_product' ? reviewGreen : reviewAccent} size={13} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: reviewTextPrimary, marginBottom: 4 }}>
            {item.warehouse_products?.name || '-'}
          </div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            <span style={{ fontFamily: reviewMono, fontSize: 9.5, color: reviewTextMuted, background: reviewSurface3, border: `1px solid ${reviewBorder}`, borderRadius: 3, padding: '1px 5px' }}>
              {item.warehouse_products?.warehouse || '-'}
            </span>
            <span style={{ fontFamily: reviewMono, fontSize: 9.5, color: reviewTextMuted, background: reviewSurface3, border: `1px solid ${reviewBorder}`, borderRadius: 3, padding: '1px 5px' }}>
              {item.warehouse_products?.entity || '-'}
            </span>
            <span style={{ fontFamily: reviewMono, fontSize: 9.5, color: reviewTextMuted, background: reviewSurface3, border: `1px solid ${reviewBorder}`, borderRadius: 3, padding: '1px 5px' }}>
              {item.warehouse_products?.category || '-'}
            </span>
            {!!item.scalev_product_summary && (
              <span style={{ fontFamily: reviewMono, fontSize: 9.5, color: reviewTextMuted, background: reviewSurface3, border: `1px solid ${reviewBorder}`, borderRadius: 3, padding: '1px 5px' }}>
                Scalev: {item.scalev_product_summary}
              </span>
            )}
          </div>
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 9.5, color: reviewTextMuted, marginBottom: 2 }}>Expected</div>
          <div style={{ display: 'block', fontFamily: reviewMono, fontSize: 21, fontWeight: 500, color: reviewTextPrimary }}>
            {expectedQty.toLocaleString('id-ID')}
          </div>
        </div>
      </div>

      {isPending ? (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', background: reviewSurface2, border: `1px solid ${reviewBorder}`, borderRadius: 6, padding: 3, gap: 3, marginBottom: 10 }}>
            {[
              { key: 'same_product' as const, label: 'Utuh -> Balik ke Produk Ini', icon: <RtsShieldIcon color={mode === 'same_product' ? '#fff' : reviewTextMuted} size={12} /> },
              { key: 'decompose' as const, label: 'Bongkar / Custom Allocation', icon: <RtsBreakdownIcon color={mode === 'decompose' ? '#fff' : reviewTextMuted} size={12} /> },
            ].map((option) => (
              <button
                key={option.key}
                onClick={() => updateVerificationItem(verificationId, item.id, state => setRtsMode(state, option.key))}
                style={{
                  padding: '7px 10px',
                  borderRadius: 4,
                  border: 'none',
                  background: mode === option.key ? reviewAccentFill : 'transparent',
                  boxShadow: mode === option.key ? `0 2px 12px ${reviewAccentGlow}` : 'none',
                  color: mode === option.key ? '#fff' : reviewTextMuted,
                  fontSize: 12,
                  fontWeight: 500,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 7,
                }}
              >
                {option.icon}
                {option.label}
              </button>
            ))}
          </div>

          {mode === 'same_product' ? (
            <>
              <div style={{ padding: '8px 11px', borderRadius: 5, fontSize: 12, lineHeight: 1.55, color: reviewTextSecondary, background: reviewGreenDim, borderLeft: `2px solid ${reviewGreen}`, marginBottom: 11, display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <RtsShieldIcon color={reviewGreen} size={12} />
                Retur dikembalikan utuh ke produk asal. Seluruh qty yang Anda input di bawah dianggap layak masuk sebagai FG.
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 11 }}>
                <div style={{ background: reviewSurface2, border: `1px solid ${reviewBorderSoft}`, borderRadius: 5, padding: '9px 12px' }}>
                  <div style={{ fontSize: 9.5, color: reviewTextMuted, marginBottom: 4, fontWeight: 500 }}>Qty Balik ke Produk Ini</div>
                  <input
                    type="number"
                    min="0"
                    max={expectedQty}
                    value={Number(itemState?.restockQty ?? item.restock_qty ?? item.expected_qty ?? 0)}
                    onChange={(e) => updateVerificationItem(verificationId, Number(item.id), { restockQty: e.target.value })}
                    style={{ ...reviewInputStyle, fontFamily: reviewMono, fontSize: 19, fontWeight: 500, textAlign: 'center' }}
                  />
                </div>
                <div style={{ background: reviewSurface2, border: `1px solid ${reviewBorderSoft}`, borderRadius: 5, padding: '9px 12px' }}>
                  <div style={{ fontSize: 9.5, color: reviewTextMuted, marginBottom: 4, fontWeight: 500 }}>Loss / Tidak Kembali</div>
                  <div style={{ fontFamily: reviewMono, fontSize: 19, fontWeight: 500, color: reviewRed }}>
                    {damagedQty.toLocaleString('id-ID')}
                  </div>
                </div>
              </div>

              <div style={{ marginBottom: 10 }}>
                <RtsBatchSelect
                  label="Batch Tujuan FG" batches={batchOptions} selectedId={itemState?.targetBatchId ?? null}
                  onSelect={choice => updateVerificationItem(verificationId, Number(item.id), choice)}
                  labelStyle={reviewLabelStyle} inputStyle={reviewInputStyle}
                />
              </div>
            </>
          ) : (
            <>
              <div style={{ padding: '8px 11px', borderRadius: 5, fontSize: 12, lineHeight: 1.55, color: reviewTextSecondary, background: reviewAmberDim, borderLeft: `2px solid ${reviewAmber}`, marginBottom: 11, display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <RtsBreakdownIcon color={reviewAmber} size={12} />
                Gunakan mode ini jika retur tidak bisa langsung kembali sebagai FG. Pilihan tujuan dibatasi ke stok kategori WIP dan WIP material yang benar-benar lolos cek fisik.
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 11 }}>
                <div style={{ background: reviewSurface2, border: `1px solid ${reviewBorderSoft}`, borderRadius: 5, padding: '9px 12px' }}>
                  <div style={{ fontSize: 9.5, color: reviewTextMuted, marginBottom: 4, fontWeight: 500 }}>Total Dialokasikan</div>
                  <div style={{ fontFamily: reviewMono, fontSize: 19, fontWeight: 500, color: reviewTextPrimary }}>
                    {totalAllocated.toLocaleString('id-ID')}
                  </div>
                </div>
                <div style={{ background: reviewSurface2, border: `1px solid ${reviewBorderSoft}`, borderRadius: 5, padding: '9px 12px' }}>
                  <div style={{ fontSize: 9.5, color: reviewTextMuted, marginBottom: 4, fontWeight: 500 }}>Loss / Tidak Kembali</div>
                  <div style={{ fontFamily: reviewMono, fontSize: 19, fontWeight: 500, color: reviewRed }}>
                    {damagedQty.toLocaleString('id-ID')}
                  </div>
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                  <span style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: reviewTextMuted }}>Alokasi Return</span>
                  <button
                    onClick={() => addAllocation(verificationId, item)}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 10px', borderRadius: 5, border: `1px solid ${reviewAccent}`, background: reviewAccentDim, color: reviewAccent, fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }}
                  >
                    <RtsPlusIcon color={reviewAccent} size={10} />
                    Tambah Alokasi
                  </button>
                </div>

                {(allocations || []).length === 0 ? (
                  <div style={{ padding: 12, borderRadius: 5, border: `1px dashed ${reviewBorder}`, color: reviewTextSecondary, fontSize: 12, textAlign: 'center', marginBottom: 10 }}>
                    Belum ada alokasi. Tambahkan tujuan jika retur perlu dibongkar atau dibagi ke beberapa stok.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7, marginBottom: 10 }}>
                    {(allocations || []).map((allocation, allocationIndex) => {
                      const allocationProductId = Number(allocation.targetProductId || 0);
                      const allocationBatches = batchOptionsByProduct[allocationProductId] || [];
                      return (
                        <div key={`${item.id}-allocation-${allocationIndex}`} style={{ background: reviewSurface2, border: `1px solid ${reviewBorderSoft}`, borderRadius: 5, padding: 10 }}>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 80px', gap: 7, marginBottom: 7 }}>
                            <div>
                              <label style={reviewLabelStyle}>Produk Tujuan</label>
                              <select
                                value={allocation.targetProductId || ''}
                                onChange={(e) => updateAllocation(verificationId, item, allocationIndex, { targetProductId: e.target.value ? Number(e.target.value) : null })}
                                style={{ ...reviewInputStyle, fontFamily: reviewMono, fontSize: 10.5, paddingRight: 22 }}
                              >
                                <option value="">-- Pilih Produk --</option>
                                {returnTargets.map((candidate) => (
                                  <option key={candidate.id} value={candidate.id}>
                                    {candidate.name} • {candidate.category}
                                    {candidate.is_source_product ? ' • source' : ''}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <label style={reviewLabelStyle}>Qty Layak</label>
                              <input
                                type="number"
                                min="0"
                                max={expectedQty}
                                value={allocation.quantity ?? 0}
                                onChange={(e) => updateAllocation(verificationId, item, allocationIndex, { quantity: e.target.value })}
                                style={{ ...reviewInputStyle, textAlign: 'center', fontFamily: reviewMono, fontSize: 14, fontWeight: 500 }}
                              />
                            </div>
                          </div>

                          <div style={{ marginBottom: 7 }}>
                            <RtsBatchSelect
                              label="Batch Tujuan" batches={allocationBatches} selectedId={allocation.targetBatchId}
                              onSelect={choice => updateAllocation(verificationId, item, allocationIndex, choice)}
                              labelStyle={reviewLabelStyle} inputStyle={reviewInputStyle}
                            />
                            {!!allocationProductId && !batchOptionsByProduct[allocationProductId] && (
                              <div role="status" style={{ color: reviewTextSecondary, fontSize: 11 }}>
                                {failedBatchLoads[allocationProductId]
                                  ? 'Gagal memuat batch tujuan. Pilih ulang produk tujuan.'
                                  : 'Memuat batch tujuan…'}
                              </div>
                            )}
                          </div>

                          <div>
                            <label style={reviewLabelStyle}>Catatan Alokasi</label>
                            <input
                              type="text"
                              value={allocation.notes || ''}
                              onChange={(e) => updateAllocation(verificationId, item, allocationIndex, { notes: e.target.value })}
                              placeholder="Contoh: 8 sachet aman, pouch penyok"
                              style={reviewInputStyle}
                            />
                          </div>

                          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
                            <button
                              onClick={() => removeAllocation(verificationId, Number(item.id), allocationIndex)}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '4px 9px', borderRadius: 5, border: `1px solid rgba(255,90,90,.2)`, background: reviewRedDim, color: reviewRed, fontSize: 11, fontWeight: 600, cursor: 'pointer' }}
                            >
                              <RtsTrashIcon color={reviewRed} size={10} />
                              Hapus
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 7, paddingTop: 10, borderTop: `1px solid ${reviewBorderSoft}`, marginTop: 10 }}>
            <div>
              <label style={reviewLabelStyle}>Catatan Item</label>
              <textarea
                value={itemState?.notes || ''}
                onChange={(e) => updateVerificationItem(verificationId, Number(item.id), { notes: e.target.value })}
                placeholder="Contoh: 2 pcs hilang, 1 pouch robek"
                style={{ ...reviewInputStyle, minHeight: 54, resize: 'vertical', fontSize: 12, lineHeight: 1.5 }}
              />
            </div>
            <div>
              <label style={reviewLabelStyle}>Catatan Alokasi Default</label>
              <textarea
                value={allocationDefaultNotes}
                onChange={(e) => updateVerificationItem(verificationId, Number(item.id), { allocationDefaultNotes: e.target.value })}
                placeholder={mode === 'decompose' ? 'Otomatis dipakai jika catatan per alokasi kosong' : 'Dipakai saat item di-bongkar ke WIP / material'}
                disabled={mode !== 'decompose'}
                style={{
                  ...reviewInputStyle,
                  minHeight: 54,
                  resize: 'vertical',
                  fontSize: 12,
                  lineHeight: 1.5,
                  opacity: mode === 'decompose' ? 1 : 0.55,
                  cursor: mode === 'decompose' ? 'text' : 'not-allowed',
                }}
              />
            </div>
          </div>
        </>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
            <div>
              <div style={{ fontSize: 11, color: reviewTextMuted }}>Mode Return</div>
              <div style={{ fontSize: 12, color: reviewTextPrimary, fontWeight: 700 }}>
                {item.return_mode === 'decompose' ? 'Bongkar / Custom Allocation' : 'Utuh -> Balik ke Produk Ini'}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: reviewTextMuted }}>Qty Masuk Kembali</div>
              <div style={{ fontSize: 13, fontWeight: 700, color: reviewGreen, fontFamily: reviewMono }}>
                {Number(item.restock_qty || 0).toLocaleString('id-ID')}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: reviewTextMuted }}>Qty Loss / Tidak Direstock</div>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--tone-red)', fontFamily: reviewMono }}>
                {Number(item.damaged_qty || 0).toLocaleString('id-ID')}
              </div>
            </div>
          </div>

          {(item.allocations || []).length > 0 && (
            <div>
              <div style={{ fontSize: 11, color: reviewTextMuted, marginBottom: 8 }}>Alokasi Restock</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(item.allocations || []).map((allocation, allocationIndex) => (
                  <div key={`${item.id}-done-${allocationIndex}`} style={{ background: reviewSurface2, border: `1px solid ${reviewBorderSoft}`, borderRadius: 6, padding: 10 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                      <div>
                        <div style={{ fontSize: 11, color: reviewTextMuted }}>Produk Tujuan</div>
                        <div style={{ fontSize: 12, color: reviewTextPrimary }}>
                          {allocation.warehouse_product_name || `Produk #${allocation.warehouse_product_id}`}
                          {allocation.warehouse_product_category ? ` • ${allocation.warehouse_product_category}` : ''}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, color: reviewTextMuted }}>Qty</div>
                        <div style={{ fontSize: 12, color: reviewGreen, fontWeight: 700, fontFamily: reviewMono }}>
                          {Number(allocation.quantity || 0).toLocaleString('id-ID')}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, color: reviewTextMuted }}>Batch</div>
                        <div style={{ fontSize: 12, color: reviewTextPrimary }}>{allocation.target_batch_code_snapshot || '-'}</div>
                      </div>
                      <div>
                        <div style={{ fontSize: 11, color: reviewTextMuted }}>Catatan</div>
                        <div style={{ fontSize: 12, color: reviewTextPrimary }}>{allocation.notes || '-'}</div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

            <div>
              <div style={{ fontSize: 11, color: reviewTextMuted }}>Catatan Item</div>
              <div style={{ fontSize: 12, color: reviewTextPrimary }}>{item.notes || '-'}</div>
            </div>
          </div>
      )}
    </div>
  );
}
