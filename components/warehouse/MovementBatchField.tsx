'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { getDisposeBatchOptions, getTransferBatchOptions } from '@/lib/warehouse-stock-movement-actions';

type Choices = Awaited<ReturnType<typeof getDisposeBatchOptions>>;

export function MovementBatchField({ mode, productId, value, onChange, inputStyle, labelStyle }: {
  mode: 'dispose' | 'transfer';
  productId: number;
  value: string;
  onChange: (value: string) => void;
  inputStyle: CSSProperties;
  labelStyle: CSSProperties;
}) {
  // The parent keys this component by product. An empty selection always blocks
  // submission. Only a successful lookup can enable Ledger-only submission.
  const [choices, setChoices] = useState<Choices | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const getOptions = mode === 'transfer' ? getTransferBatchOptions : getDisposeBatchOptions;
    getOptions(productId).then(result => {
      if (!active) return;
      setChoices(result);
      if (!result.requiresBatch) onChange('ledger');
    }).catch(() => {
      if (active) setChoices(null);
    });
    return () => { active = false; };
  }, [mode, productId, attempt, onChange]);

  if (choices === undefined) return <p role="status">Memeriksa stok batch…</p>;
  if (choices === null) return (
    <p role="alert">Gagal memuat batch. <button type="button" onClick={() => {
      setChoices(undefined);
      setAttempt(a => a + 1);
    }}>Coba lagi</button></p>
  );
  if (!choices.requiresBatch) return (
    <p role="status">{mode === 'transfer'
      ? 'Produk asal tanpa batch. Transfer lewat Ledger hanya bisa dilakukan jika tujuan juga tidak memiliki riwayat batch.'
      : 'Produk tanpa batch. Dispose akan mengurangi saldo Ledger.'}</p>
  );
  if (!choices.options.length) return <p role="alert">Tidak ada batch aktif dengan stok tersedia. Periksa saldo sebelum {mode === 'transfer' ? 'Transfer' : 'Dispose'}.</p>;
  return (
    <div style={{ marginBottom: 14 }}>
      <label htmlFor={mode + "-batch"} style={labelStyle}>Batch wajib dipilih</label>
      <select id={mode + "-batch"} required value={value} onChange={e => onChange(e.target.value)} style={inputStyle}>
        <option value="">{mode === 'transfer' ? 'Pilih batch asal' : 'Pilih batch yang dibuang'}</option>
        {choices.options.map(b => (
          <option key={b.id} value={b.id}>
            {b.batch_code} (qty: {b.current_qty}{b.expired_date ? ', exp: ' + b.expired_date : ''})
          </option>
        ))}
      </select>
    </div>
  );
}
