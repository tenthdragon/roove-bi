import type { useRtsQueue } from './useRtsQueue';

type Props = Pick<ReturnType<typeof useRtsQueue>, 'pageNumber' | 'page' | 'changePage'>;

export function RtsPagination({ pageNumber, page, changePage }: Props) {
  if (!page || (pageNumber === 1 && !page.next)) return null;
  const navigate = (forward: boolean) => {
    changePage(forward);
    if (typeof document !== 'undefined') {
      document.getElementById('rts-filters')?.scrollIntoView({ block: 'nearest' });
    }
  };
  const button = (disabled: boolean) => ({
    fontSize: 12, color: 'var(--text)', background: 'var(--card)', border: '1px solid var(--border)',
    borderRadius: 8, padding: '10px 12px', opacity: disabled ? 0.5 : 1, cursor: disabled ? 'default' : 'pointer',
  });
  return (
    <nav aria-label="Halaman antrean RTS" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      gap: 8, flexWrap: 'wrap', margin: '14px 0', fontSize: 12 }}>
      <button type="button" style={button(pageNumber === 1)} disabled={pageNumber === 1}
        onClick={() => navigate(false)}>Sebelumnya</button>
      <span aria-live="polite">Halaman {pageNumber}</span>
      <button type="button" style={button(!page.next)} disabled={!page.next}
        onClick={() => navigate(true)}>Berikutnya</button>
    </nav>
  );
}
