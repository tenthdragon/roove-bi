import type { CSSProperties } from 'react';
import { formatJakartaDateValue } from '@/lib/warehouse-display';
import { manualRtsBatchChoice, rtsBatchWarnings, type RtsBatch, type RtsBatchChoice } from '@/lib/warehouse-rts-batches';

interface Props {
  label: string;
  batches: RtsBatch[];
  selectedId: number | null;
  onSelect: (choice: RtsBatchChoice) => void;
  labelStyle: CSSProperties;
  inputStyle: CSSProperties;
}

export function RtsBatchSelect({ label, batches, selectedId, onSelect, labelStyle, inputStyle }: Props) {
  const today = formatJakartaDateValue(new Date());
  const options = batches.map(batch => ({ batch, warnings: rtsBatchWarnings(batch, today) }));
  const selected = options.find(({ batch }) => Number(batch.id) === selectedId);
  const multiple = batches.filter(batch => batch.is_active).length > 1;
  const needsChoice = !selected && batches.length > 0;
  return (
    <>
      <label>
        <span style={{ ...labelStyle, display: 'block' }}>{label}</span>
        <select
          value={selected?.batch.id ?? ''}
          onChange={event => {
            const id = Number(event.target.value);
            onSelect(manualRtsBatchChoice(batches.find(batch => Number(batch.id) === id)));
          }}
          style={{ ...inputStyle, fontFamily: '"DM Mono", monospace', fontSize: 11, fontWeight: 500, paddingRight: 22 }}
        >
          <option value="">-- Pilih Batch --</option>
          {options.map(({ batch, warnings }) => (
            <option key={batch.id} value={batch.id}>
              {batch.batch_code} • qty {batch.current_qty == null ? '—' : Number(batch.current_qty).toLocaleString('id-ID')}
              {batch.expired_date ? ` • exp ${batch.expired_date}` : ''}
              {warnings.length > 0 ? ` • ${warnings.join(', ')}` : ''}
            </option>
          ))}
        </select>
      </label>
      {needsChoice && (
        <div style={{ fontSize: 12, marginTop: 6, lineHeight: 1.5 }}>
          {multiple && 'Ada beberapa batch aktif. '}Pilih batch sesuai kode dan tanggal pada barang fisik.
        </div>
      )}
      {!!selected?.warnings.length && (
        <div role="alert" style={{
          marginTop: 6, padding: '8px 10px', borderLeft: '3px solid var(--yellow)',
          background: 'var(--yellow-subtle)', color: 'var(--text-primary)', fontSize: 12, lineHeight: 1.5,
        }}>
          <strong>Perhatian, batch {selected.batch.batch_code} {selected.warnings.join(', ')}.</strong>{' '}
          {Number(selected.batch.current_qty) < 0 && 'Penyimpanan ditolak jika saldo setelah retur masih negatif. '}
          {selected.batch.is_active !== true && 'Penerimaan akan mengaktifkan kembali batch ini. '}
          Cocokkan kode dan tanggal dengan barang fisik sebelum menyimpan.
        </div>
      )}
    </>
  );
}
