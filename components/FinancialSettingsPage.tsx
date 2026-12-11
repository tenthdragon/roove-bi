'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import FinancialTargetManager from './FinancialTargetManager';
import { toneText } from '@/lib/theme-tones';

// ── Types ─────────────────────────────────────────────────────────────────────

interface BankAccount {
  id: string;
  bank: string;
  account_no: string;
  account_name: string;
  business_name: string;
  description: string | null;
  is_active: boolean;
}

type AccountFormData = Omit<BankAccount, 'id' | 'description'> & { description: string };
type AccountModal = { mode: 'add'; data: AccountFormData }
  | { mode: 'edit'; id: string; data: AccountFormData };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBankAccount(value: unknown): value is BankAccount {
  return isRecord(value) &&
    typeof value.id === 'string' && typeof value.bank === 'string' &&
    typeof value.account_no === 'string' && typeof value.account_name === 'string' &&
    typeof value.business_name === 'string' && typeof value.is_active === 'boolean' &&
    (value.description === null || typeof value.description === 'string');
}

async function requestBankAccounts(message: string, init?: RequestInit) {
  const response = await fetch('/api/bank-accounts', init).catch(() => { throw new Error(message); });
  const payload: unknown = await response.json().catch(() => null);
  if (!isRecord(payload)) throw new Error(message);
  if (typeof payload.error === 'string' && payload.error) throw new Error(payload.error);
  if (!response.ok) throw new Error(message);
  return payload;
}

const BANK_OPTIONS = ['BCA', 'BRI', 'Mandiri', 'BSI', 'BNI', 'CIMB Niaga', 'Danamon', 'Permata', 'BTN', 'Lainnya'];

const BANK_COLORS: Record<string, string> = {
  BCA:        '#005BAA',
  BRI:        '#00529B',
  Mandiri:    '#003087',
  BSI:        '#007A3D',
  BNI:        '#f96d00',
  'CIMB Niaga': '#CC0000',
  Danamon:    '#E2001A',
  Permata:    '#003D7C',
  BTN:        '#009245',
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function BankBadge({ bank }: { bank: string }) {
  const color = BANK_COLORS[bank] || '#64748b';
  return (
    <span style={{
      display: 'inline-block', padding: '2px 10px', borderRadius: 999,
      fontSize: 11, fontWeight: 700, letterSpacing: '0.04em',
      background: color + '22', color: toneText(color),
    }}>
      {bank}
    </span>
  );
}

function StatusBadge({ active }: { active: boolean }) {
  return (
    <span style={{
      display: 'inline-block', padding: '2px 10px', borderRadius: 999,
      fontSize: 11, fontWeight: 600,
      background: active ? 'var(--badge-green-bg)' : 'var(--bg-deep)',
      color: active ? 'var(--green)' : 'var(--dim)',
    }}>
      {active ? 'Aktif' : 'Nonaktif'}
    </span>
  );
}

// ── Form Modal ────────────────────────────────────────────────────────────────

const EMPTY_FORM: AccountFormData = { bank: 'BCA', account_no: '', account_name: '', business_name: '', description: '', is_active: true };

function AccountForm({
  mode, initial, onSave, onCancel,
}: {
  mode: AccountModal['mode'];
  initial: AccountFormData;
  onSave: (data: AccountFormData) => Promise<void>;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const bankOptions = BANK_OPTIONS.includes(initial.bank) ? BANK_OPTIONS : [initial.bank, ...BANK_OPTIONS];

  function set<Key extends keyof AccountFormData>(key: Key, value: AccountFormData[Key]) {
    setForm(previous => ({ ...previous, [key]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    if (!form.account_no.trim() || !form.account_name.trim() || !form.business_name.trim()) {
      setError('No. Rekening, Nama Rekening, dan Nama Bisnis wajib diisi.');
      return;
    }

    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      await onSave(form);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Gagal menyimpan rekening');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  const inputStyle = {
    width: '100%', padding: '8px 12px', borderRadius: 8,
    border: '1px solid var(--border)', background: 'var(--bg-deep)',
    color: 'var(--text)', fontSize: 13, boxSizing: 'border-box' as const,
    outline: 'none',
  };
  const labelStyle = { fontSize: 11, fontWeight: 600, color: 'var(--dim)', textTransform: 'uppercase' as const, letterSpacing: '0.04em', marginBottom: 4, display: 'block' };

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 1000,
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
    }}>
      <form
        onSubmit={submit}
        style={{
          background: 'var(--card)', borderRadius: 14, padding: 24, width: '100%', maxWidth: 480,
          border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 16,
        }}
      >
        <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text)' }}>
          {mode === 'add' ? '+ Tambah Rekening' : '✎ Edit Rekening'}
        </div>

        {/* Bank */}
        <div>
          <label style={labelStyle}>Bank</label>
          <select value={form.bank} onChange={e => set('bank', e.target.value)} style={inputStyle}>
            {bankOptions.map(bank => <option key={bank} value={bank}>{bank}</option>)}
          </select>
        </div>

        {/* No. Rekening */}
        <div>
          <label style={labelStyle}>No. Rekening <span style={{ color: 'var(--red)' }}>*</span></label>
          <input
            value={form.account_no} onChange={e => set('account_no', e.target.value)}
            placeholder="Contoh: 4377662333" style={inputStyle}
            inputMode="numeric"
          />
        </div>

        {/* Nama Rekening */}
        <div>
          <label style={labelStyle}>Nama Pemilik Rekening <span style={{ color: 'var(--red)' }}>*</span></label>
          <input
            value={form.account_name} onChange={e => set('account_name', e.target.value)}
            placeholder="Contoh: ROOVE TIJARA INTERNASIONAL" style={inputStyle}
          />
        </div>

        {/* Bisnis */}
        <div>
          <label style={labelStyle}>Untuk Bisnis <span style={{ color: 'var(--red)' }}>*</span></label>
          <input
            value={form.business_name} onChange={e => set('business_name', e.target.value)}
            placeholder="Contoh: RTI, Roove Lautan Barat" style={inputStyle}
          />
        </div>

        {/* Keterangan */}
        <div>
          <label style={labelStyle}>Keterangan <span style={{ color: 'var(--dim)', fontWeight: 400 }}>(opsional)</span></label>
          <input
            value={form.description || ''} onChange={e => set('description', e.target.value)}
            placeholder="Contoh: Rekening utama penerimaan payment" style={inputStyle}
          />
        </div>

        {/* Status */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <label style={{ ...labelStyle, margin: 0, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox" checked={form.is_active}
              onChange={e => set('is_active', e.target.checked)}
              style={{ width: 16, height: 16, accentColor: 'var(--accent)', cursor: 'pointer' }}
            />
            <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text)', textTransform: 'none', letterSpacing: 0 }}>Rekening Aktif</span>
          </label>
        </div>

        {error && (
          <div role="alert" style={{ fontSize: 12, color: 'var(--red)', background: 'rgba(239,68,68,0.08)', padding: '8px 12px', borderRadius: 6 }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 }}>
          <button type="button" onClick={onCancel} style={{ padding: '8px 20px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'var(--dim)', fontSize: 13, cursor: 'pointer' }}>
            Batal
          </button>
          <button type="submit" disabled={saving} style={{ padding: '8px 24px', borderRadius: 8, border: 'none', background: 'var(--accent-solid)', color: '#fff', fontSize: 13, fontWeight: 700, cursor: saving ? 'wait' : 'pointer', opacity: saving ? 0.7 : 1 }}>
            {saving ? 'Menyimpan…' : 'Simpan'}
          </button>
        </div>
      </form>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function FinancialSettingsPage() {
  const [accounts, setAccounts]   = useState<BankAccount[]>([]);
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState('');
  const [modal, setModal]         = useState<AccountModal | null>(null);
  const [deleting, setDeleting]   = useState(() => new Set<string>());
  const [filterActive, setFilterActive] = useState<'all' | 'active' | 'inactive'>('all');

  const loadRequest = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    loadRequest.current?.abort();
    const controller = new AbortController();
    loadRequest.current = controller;
    setLoading(true);
    setError('');
    const message = 'Gagal memuat rekening';

    try {
      const payload = await requestBankAccounts(message, { signal: controller.signal });
      if (!Array.isArray(payload.accounts) || !payload.accounts.every(isBankAccount)) {
        throw new Error(message);
      }
      if (!controller.signal.aborted) setAccounts(payload.accounts);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => loadRequest.current?.abort();
  }, [load]);

  async function handleSave(formData: AccountFormData) {
    if (!modal) return;
    const body = modal.mode === 'edit' ? { ...formData, id: modal.id } : formData;
    await requestBankAccounts('Gagal menyimpan rekening', {
      method: modal.mode === 'edit' ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    setModal(current => current === modal ? null : current);
    void load();
  }

  async function handleDelete(id: string, name: string) {
    if (!confirm(`Hapus rekening "${name}"? Aksi ini tidak bisa dibatalkan.`)) return;
    setDeleting(current => new Set(current).add(id));
    setError('');
    const message = 'Gagal menghapus rekening';
    try {
      await requestBankAccounts(message, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
      });
      void load();
    } catch (error) {
      setError(error instanceof Error ? error.message : message);
    } finally {
      setDeleting(current => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  }

  async function toggleActive(account: BankAccount) {
    setError('');
    const message = 'Gagal memperbarui status rekening';
    try {
      await requestBankAccounts(message, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: account.id, is_active: !account.is_active }),
      });
      void load();
    } catch (error) {
      setError(error instanceof Error ? error.message : message);
    }
  }

  const filtered = accounts.filter(a => {
    if (filterActive === 'active')   return a.is_active;
    if (filterActive === 'inactive') return !a.is_active;
    return true;
  });

  // Group by business_name
  const byBusiness = new Map<string, BankAccount[]>();
  for (const account of filtered) {
    const group = byBusiness.get(account.business_name);
    if (group) group.push(account);
    else byBusiness.set(account.business_name, [account]);
  }

  return (
    <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 900 }}>

      {/* ── Header ── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700, color: 'var(--text)', margin: 0 }}>⚙️ Financial Settings</h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: 12, marginTop: 4 }}>
            Target profitabilitas workspace dan daftar rekening bank per bisnis
          </p>
        </div>
        <button
          onClick={() => setModal({ mode: 'add', data: { ...EMPTY_FORM } })}
          style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 18px', borderRadius: 8, border: 'none', background: 'var(--accent-solid)', color: '#fff', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
        >
          + Tambah Rekening
        </button>
      </div>

      <FinancialTargetManager />

      {/* ── Filter bar ── */}
      {accounts.length > 0 && (
        <div style={{ display: 'flex', gap: 6 }}>
          {(['all', 'active', 'inactive'] as const).map(f => (
            <button
              key={f}
              onClick={() => setFilterActive(f)}
              style={{
                padding: '5px 14px', borderRadius: 6, border: '1px solid var(--border)', fontSize: 12, cursor: 'pointer',
                background: filterActive === f ? 'var(--accent-solid)' : 'var(--bg-deep)',
                color: filterActive === f ? '#fff' : 'var(--text-secondary)',
                fontWeight: filterActive === f ? 700 : 400,
              }}
            >
              {f === 'all' ? `Semua (${accounts.length})` : f === 'active' ? `Aktif (${accounts.filter(a => a.is_active).length})` : `Nonaktif (${accounts.filter(a => !a.is_active).length})`}
            </button>
          ))}
        </div>
      )}

      {/* ── Loading / Error ── */}
      {loading && <div style={{ textAlign: 'center', padding: 40, color: 'var(--dim)', fontSize: 12 }}>Memuat…</div>}
      {!loading && error && (
        <div role="alert" style={{ background: 'rgba(127,29,29,0.15)', border: '1px solid #991b1b', borderRadius: 8, padding: 16, color: 'var(--tone-red)', fontSize: 13 }}>{error}</div>
      )}

      {/* ── Empty state ── */}
      {!loading && !error && accounts.length === 0 && (
        <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 48, textAlign: 'center' }}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>🏦</div>
          <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>Belum Ada Rekening Terdaftar</div>
          <div style={{ fontSize: 12, color: 'var(--dim)', marginBottom: 20 }}>Tambahkan rekening bank yang digunakan untuk masing-masing bisnis.</div>
          <button
            onClick={() => setModal({ mode: 'add', data: { ...EMPTY_FORM } })}
            style={{ padding: '8px 20px', borderRadius: 8, border: 'none', background: 'var(--accent-solid)', color: '#fff', fontSize: 13, cursor: 'pointer', fontWeight: 700 }}
          >
            + Tambah Rekening
          </button>
        </div>
      )}

      {/* ── Account list grouped by business ── */}
      {!loading && filtered.length > 0 && [...byBusiness].map(([biz, accs]) => (
        <div key={biz} style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
          {/* Business header */}
          <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border)', background: 'var(--bg-deep)', display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 16 }}>🏢</span>
            <span style={{ fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>{biz}</span>
            <span style={{ fontSize: 11, color: 'var(--dim)' }}>{accs.length} rekening</span>
          </div>

          {/* Account rows */}
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)' }}>
                  {['Bank', 'No. Rekening', 'Nama Pemilik', 'Keterangan', 'Status', 'Aksi'].map(h => (
                    <th key={h} style={{ padding: '9px 14px', textAlign: 'left', fontSize: 10, fontWeight: 600, color: 'var(--dim)', textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {accs.map(acc => (
                  <tr
                    key={acc.id}
                    style={{ borderBottom: '1px solid rgba(55,65,81,0.3)', opacity: acc.is_active ? 1 : 0.55 }}
                  >
                    <td style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}>
                      <BankBadge bank={acc.bank} />
                    </td>
                    <td style={{ padding: '10px 14px', fontFamily: 'monospace', color: 'var(--text)', whiteSpace: 'nowrap', fontSize: 13 }}>
                      {acc.account_no}
                    </td>
                    <td style={{ padding: '10px 14px', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                      {acc.account_name}
                    </td>
                    <td style={{ padding: '10px 14px', color: 'var(--dim)', fontSize: 12, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {acc.description || <span style={{ color: 'var(--dim)', opacity: 0.4 }}>—</span>}
                    </td>
                    <td style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}>
                      <button
                        onClick={() => toggleActive(acc)}
                        title={acc.is_active ? 'Klik untuk nonaktifkan' : 'Klik untuk aktifkan'}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
                      >
                        <StatusBadge active={acc.is_active} />
                      </button>
                    </td>
                    <td style={{ padding: '10px 14px', whiteSpace: 'nowrap' }}>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          onClick={() => setModal({
                            mode: 'edit',
                            id: acc.id,
                            data: {
                              bank: acc.bank, account_no: acc.account_no, account_name: acc.account_name,
                              business_name: acc.business_name, description: acc.description ?? '', is_active: acc.is_active,
                            },
                          })}
                          style={{ padding: '4px 12px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--accent)', fontSize: 12, cursor: 'pointer', fontWeight: 600 }}
                        >
                          Edit
                        </button>
                        <button
                          onClick={() => handleDelete(acc.id, `${acc.bank} ${acc.account_no}`)}
                          disabled={deleting.has(acc.id)}
                          style={{ padding: '4px 12px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--red)', fontSize: 12, cursor: 'pointer', opacity: deleting.has(acc.id) ? 0.5 : 1 }}
                        >
                          {deleting.has(acc.id) ? '…' : 'Hapus'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      {/* ── Modal Form ── */}
      {modal && (
        <AccountForm
          mode={modal.mode}
          initial={modal.data}
          onSave={handleSave}
          onCancel={() => setModal(null)}
        />
      )}
    </div>
  );
}
