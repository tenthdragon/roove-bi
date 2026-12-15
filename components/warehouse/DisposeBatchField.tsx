'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { getDisposeBatchOptions } from '@/lib/warehouse-stock-movement-actions';

type Choices = Awaited<ReturnType<typeof getDisposeBatchOptions>>;

export function DisposeBatchField({ productId, value, onChange, inputStyle, labelStyle }: {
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
    getDisposeBatchOptions(productId).then(result => {
      if (!active) return;
      setChoices(result);
      if (!result.requiresBatch) onChange('ledger');
    }).catch(() => {
      if (active) setChoices(null);
    });
    return () => { active = false; };
  }, [productId, attempt, onChange]);

  if (choices === undefined) return <p role="status">Memeriksa stok batch…</p>;
  if (choices === null) return (
    <p role="alert">Gagal memuat batch. <button type="button" onClick={() => {
      setChoices(undefined);
      setAttempt(a => a + 1);
    }}>Coba lagi</button></p>
  );
  if (!choices.requiresBatch) return <p role="status">Produk tanpa batch. Dispose akan mengurangi saldo Ledger.</p>;
  if (!choices.options.length) return <p role="alert">Tidak ada batch aktif dengan stok tersedia. Periksa saldo sebelum Dispose.</p>;
  return (
    <div style={{ marginBottom: 14 }}>
      <label htmlFor="dispose-batch" style={labelStyle}>Batch wajib dipilih</label>
      <select id="dispose-batch" required value={value} onChange={e => onChange(e.target.value)} style={inputStyle}>
        <option value="">Pilih batch yang dibuang</option>
        {choices.options.map(b => (
          <option key={b.id} value={b.id}>
            {b.batch_code} (qty: {b.current_qty}{b.expired_date ? ', exp: ' + b.expired_date : ''})
          </option>
        ))}
      </select>
    </div>
  );
}
