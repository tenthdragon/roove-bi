export function PreCutoffNotice({
  title = 'Pra-Go-Live Warehouse',
  body,
}: {
  title?: string;
  body: string;
}) {
  return (
    <div style={{
      marginBottom: 16,
      padding: '28px 22px',
      borderRadius: 16,
      border: '1px dashed rgba(245,158,11,0.35)',
      background: 'rgba(120, 53, 15, 0.14)',
      color: 'var(--tone-amber)',
      textAlign: 'center',
    }}>
      <div style={{ fontSize: 18, fontWeight: 800, marginBottom: 8 }}>{title}</div>
      <div style={{ fontSize: 13, lineHeight: 1.7, maxWidth: 760, margin: '0 auto' }}>{body}</div>
    </div>
  );
}

export function KPICard({ label, value, color = 'var(--accent)', sub }: { label: string; value: string; color?: string; sub?: string }) {
  return (
    <div style={{
      background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12,
      padding: 16, flex: 1, minWidth: 160,
      borderTop: `3px solid ${color}`,
    }}>
      <div style={{ fontSize: 11, color: 'var(--dim)', marginBottom: 4, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--text)', fontFamily: 'monospace' }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 2 }}>{sub}</div>}
    </div>
  );
}
