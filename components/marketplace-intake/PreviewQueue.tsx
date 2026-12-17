import type { MarketplaceIntakePreview, MarketplaceIntakePreviewSummary } from '@/lib/marketplace-intake';
import { fmtNumber } from './format';

type Props = {
  livePreviewDrafts: { key: string; preview: MarketplaceIntakePreview }[];
  activePreviewKey: string;
  effectivePreviewSummary: MarketplaceIntakePreviewSummary;
  switchToDraft: (key: string) => void;
  dismissDraft: (key: string) => void;
};

export default function PreviewQueue({
  livePreviewDrafts, activePreviewKey, effectivePreviewSummary, switchToDraft, dismissDraft,
}: Props) {
  if (!livePreviewDrafts.length) return null;
  return (
    <div style={{ marginTop: 14, display: 'grid', gap: 10 }}>
      <div style={{ fontSize: 12, color: 'var(--dim)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
        Queue Preview Batch
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 10,
        }}
      >
        {livePreviewDrafts.map((draft) => {
          const isActive = draft.key === activePreviewKey;
          const draftSummary = isActive ? effectivePreviewSummary : draft.preview.summary;
          return (
            <div
              key={draft.key}
              role="button"
              tabIndex={0}
              onClick={() => switchToDraft(draft.key)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  switchToDraft(draft.key);
                }
              }}
              style={{
                textAlign: 'left',
                padding: 12,
                borderRadius: 12,
                border: isActive ? '1px solid rgba(34,197,94,0.4)' : '1px solid var(--border)',
                background: isActive ? 'rgba(34,197,94,0.08)' : 'var(--bg)',
                color: 'var(--text)',
                cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, color: 'var(--dim)', marginBottom: 4 }}>
                    {draft.preview?.source?.sourceLabel || 'Marketplace'}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 700, lineHeight: 1.45, wordBreak: 'break-word' }}>
                    {draft.preview?.filename || 'Tanpa nama file'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
                  {isActive ? (
                    <div
                      style={{
                        padding: '4px 8px',
                        borderRadius: 999,
                        fontSize: 11,
                        fontWeight: 700,
                        background: 'rgba(34,197,94,0.12)',
                        color: 'var(--tone-green)',
                      }}
                    >
                      Aktif
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation();
                      dismissDraft(draft.key);
                    }}
                    style={{
                      border: '1px solid var(--border)',
                      background: 'transparent',
                      color: 'var(--dim)',
                      borderRadius: 8,
                      padding: '4px 8px',
                      fontSize: 11,
                      cursor: 'pointer',
                    }}
                  >
                    Tutup
                  </button>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 10, fontSize: 12, color: 'var(--dim)' }}>
                <span>Order {fmtNumber(draftSummary.totalOrders || 0)}</span>
                <span>Ready {fmtNumber(draftSummary.readyOrders || 0)}</span>
                <span>Review {fmtNumber(draftSummary.needsReviewOrders || 0)}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
