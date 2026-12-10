'use client';

import { useState, useEffect, type CSSProperties, type ReactNode } from 'react';
import { fetchLiveCashFlow, type CashFlowLive } from '@/lib/cashflow-actions';
import { fmtCompact } from '@/lib/utils';
import { toneText } from '@/lib/theme-tones';
import { useWorkspace } from '@/lib/WorkspaceContext';

const CHANNEL_ORDER = [
  'TikTok Shop', 'Shopee', 'MP Lainnya',
  'Scalev Ads (COD)', 'Scalev Ads (Transfer)',
  'CS Manual (COD)', 'CS Manual (Transfer)',
];

const CH_COLORS: Record<string, string> = {
  'TikTok Shop': '#00f2ea', 'Shopee': '#ee4d2d', 'MP Lainnya': '#6366f1',
  'Scalev Ads (COD)': '#1877f2', 'Scalev Ads (Transfer)': '#60a5fa',
  'CS Manual (COD)': '#10b981', 'CS Manual (Transfer)': '#34d399',
};

const CATEGORY_KEYS = ['cash_received', 'spill_over', 'in_progress', 'overdue'] as const;
const CAT_LABELS: Record<string, string> = {
  cash_received: 'Received', spill_over: 'Spill Over',
  in_progress: 'In Progress', overdue: 'Overdue',
};
const CAT_COLORS: Record<string, string> = {
  cash_received: '#10b981', spill_over: '#8b5cf6',
  in_progress: '#f59e0b', overdue: '#ef4444',
};

interface Props { netSales: number; periodStart: string; }

type CashFlowResult = {
  workspaceId: string;
  periodStart: string;
  attempt: number;
} & (
  | { data: CashFlowLive; error: null }
  | { data: null; error: string }
);

type CashFlowValueProps = { label: string; pctVal: number; amount: number; orders?: number };
type CashFlowRowProps = CashFlowValueProps & { color?: string; indent?: boolean; warn?: boolean };

export default function CashFlowSection({ netSales, periodStart }: Props) {
  const { activeWorkspace } = useWorkspace();
  const workspaceId = activeWorkspace.id;
  const [result, setResult] = useState<CashFlowResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [channelOpen, setChannelOpen] = useState(false);

  useEffect(() => {
    if (!periodStart) return;

    let cancelled = false;
    const request = { workspaceId, periodStart, attempt };
    async function loadCashFlow() {
      try {
        const data = await fetchLiveCashFlow(periodStart);
        if (cancelled) return;
        setResult({ ...request, data, error: null });
      } catch (cause) {
        if (cancelled) return;
        const error = cause instanceof Error && cause.message || 'Gagal memuat data cash flow';
        setResult({ ...request, data: null, error });
      }
    }

    void loadCashFlow();
    return () => { cancelled = true; };
  }, [workspaceId, periodStart, attempt]);

  const current = result?.workspaceId === workspaceId && result.periodStart === periodStart && result.attempt === attempt
    ? result
    : null;

  const [y, m] = (periodStart || '2026-01').split('-').map(Number);
  const monthNames = ['','Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
  const periodLabel = `${monthNames[m]} ${y}`;

  const shell = (children: ReactNode) => (
    <div className="cash-flow-section" style={{ background:'var(--card)', border:'1px solid var(--border)', borderRadius:12, overflow:'hidden', marginBottom:16 }}>
      <div className="cash-flow-heading" style={{ padding:'14px 20px', borderBottom:'1px solid var(--border)' }}>
        <div style={{ fontSize:13, fontWeight:700 }}>Cash Flow Status</div>
        <div style={{ fontSize:11, color:'var(--dim)', marginTop:2 }}>{periodLabel} · Sumber data: Scalev Orders</div>
      </div>
      {children}
    </div>
  );

  if (!current) return shell(
    <div style={{ padding:'24px 20px', textAlign:'center', color:'var(--dim)', fontSize:12 }}>Memuat data cash flow...</div>
  );

  const { data, error } = current;
  if (!data) return shell(
    <div style={{ padding:'24px 20px', textAlign:'center' }}>
      <div style={{ color:'var(--red)', fontSize:12, marginBottom:10 }}>{error || 'Data tidak tersedia'}</div>
      <button type="button" onClick={() => setAttempt((previous) => previous + 1)} style={{ background:'var(--bg-deep)', border:'1px solid var(--border)', borderRadius:6, color:'var(--text-secondary)', padding:'6px 16px', fontSize:12, cursor:'pointer' }}>
        Coba Lagi
      </button>
    </div>
  );

  const totalCashIn = data.cashReceived + data.spillOver;
  const pct = (v: number) => netSales > 0 ? (v / netSales * 100) : 0;
  const byChannel = data.byChannel;
  const activeChannels = CHANNEL_ORDER.filter(ch =>
    CATEGORY_KEYS.some(cat => {
      const cell = byChannel?.[cat]?.[ch];
      return cell !== undefined && (cell.total > 0 || cell.orders > 0);
    })
  );

  const Row = ({ label, pctVal, amount, orders, color = 'var(--text-secondary)', indent = false, warn = false }: CashFlowRowProps) => (
    <div className="cash-flow-row" style={{ padding:`10px 20px 10px ${indent ? 32 : 20}px`, borderBottom:'1px solid var(--bg-deep)', display:'flex', justifyContent:'space-between', alignItems:'center', gap:8 }}>
      <span style={{ fontSize:12, color: indent ? 'var(--dim)' : 'var(--text)' }}>
        {label}
        {warn && <span style={{ color:'var(--red)', marginLeft:6 }}>!</span>}
        <span style={{ fontSize:10, fontFamily:'monospace', opacity:0.65, marginLeft:6 }}>{pctVal.toFixed(1)}%</span>
      </span>
      <span style={{ fontFamily:'monospace', fontSize:12, color: toneText(color), whiteSpace:'nowrap' }}>
        Rp {fmtCompact(amount)}
        {orders != null && <span style={{ fontSize:10, color:'var(--dim)', marginLeft:6 }}>{orders.toLocaleString('id-ID')} ord</span>}
      </span>
    </div>
  );

  const SeparatorRow = ({ label, pctVal, amount, orders, color }: CashFlowValueProps & { color: string }) => (
    <div className="cash-flow-row cash-flow-total" style={{ padding:'11px 16px', background:`color-mix(in srgb, ${color} 8%, transparent)`, borderBottom:'1px solid var(--border)', display:'flex', justifyContent:'space-between', alignItems:'center', gap:8 }}>
      <span style={{ fontSize:12, fontWeight:700, color: toneText(color) }}>
        {label}
        <span style={{ fontSize:10, fontFamily:'monospace', fontWeight:400, opacity:0.75, marginLeft:6 }}>{pctVal.toFixed(1)}%</span>
      </span>
      <span style={{ fontFamily:'monospace', fontSize:14, fontWeight:700, color: toneText(color), whiteSpace:'nowrap' }}>
        Rp {fmtCompact(amount)}
        {orders != null && <span style={{ fontSize:10, fontWeight:400, color:'var(--dim)', marginLeft:6 }}>{orders.toLocaleString('id-ID')} ord</span>}
      </span>
    </div>
  );

  const totalCashInPct = pct(totalCashIn);
  const receivedPct = pct(data.cashReceived);
  const spillOverPct = pct(data.spillOver);
  const circumference = 2 * Math.PI * 46;
  const receivedArc = Math.min(receivedPct, 100) / 100 * circumference;
  const spillOverArc = Math.min(spillOverPct, Math.max(100 - receivedPct, 0)) / 100 * circumference;

  return shell(
    <>
      <div className="cash-flow-grid" style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 360px), 1fr))', borderBottom:'1px solid var(--border)' }}>
        {/* Visual summary */}
        <div className="cash-flow-visual" style={{ padding:'18px 20px', borderRight:'1px solid var(--border)', display:'flex', alignItems:'center', justifyContent:'center', gap:24, flexWrap:'wrap' }}>
          <div className="cash-flow-donut" style={{ position:'relative', width:138, height:138, flex:'0 0 138px' }}>
            <svg width="138" height="138" viewBox="0 0 120 120" role="img" aria-label={`Total cash masuk ${totalCashInPct.toFixed(1)} persen dari net sales`}>
              <circle cx="60" cy="60" r="46" fill="none" stroke="var(--bg-deep)" strokeWidth="11" />
              <circle cx="60" cy="60" r="46" fill="none" stroke="#10b981" strokeWidth="11" strokeLinecap="butt"
                strokeDasharray={`${receivedArc} ${circumference - receivedArc}`} transform="rotate(-90 60 60)" />
              <circle cx="60" cy="60" r="46" fill="none" stroke="#8b5cf6" strokeWidth="11" strokeLinecap="butt"
                strokeDasharray={`${spillOverArc} ${circumference - spillOverArc}`} strokeDashoffset={-receivedArc} transform="rotate(-90 60 60)" />
            </svg>
            <div style={{ position:'absolute', inset:0, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', pointerEvents:'none' }}>
              <div style={{ fontFamily:'monospace', fontSize:20, fontWeight:800, color:'var(--tone-emerald)' }}>{totalCashInPct.toFixed(1)}%</div>
              <div style={{ fontSize:9, color:'var(--dim)', marginTop:2 }}>cash masuk</div>
            </div>
          </div>
          <div className="cash-flow-bars" style={{ minWidth:190, flex:'1 1 190px', maxWidth:300 }}>
            <div style={{ fontSize:10, color:'var(--dim)', textTransform:'uppercase', letterSpacing:'.06em', marginBottom:7 }}>Terhadap net sales</div>
            {[
              { label:'Received', value:receivedPct, color:'#10b981' },
              { label:'Spill Over', value:spillOverPct, color:'#8b5cf6' },
              { label:'In Progress', value:pct(data.cashInProgress), color:'#f59e0b' },
              { label:'Overdue', value:pct(data.overdue), color:'#ef4444' },
            ].map(item => (
              <div key={item.label} style={{ marginBottom:8 }}>
                <div style={{ display:'flex', justifyContent:'space-between', gap:10, fontSize:10, marginBottom:3 }}>
                  <span style={{ color:'var(--text-secondary)' }}>{item.label}</span>
                  <span style={{ fontFamily:'monospace', color:toneText(item.color) }}>{item.value.toFixed(1)}%</span>
                </div>
                <div style={{ height:5, background:'var(--bg-deep)', borderRadius:999, overflow:'hidden' }}>
                  <div style={{ width:`${Math.min(item.value, 100)}%`, height:'100%', background:item.color, borderRadius:999 }} />
                </div>
              </div>
            ))}
            <div style={{ fontSize:9, color:'var(--dim)', marginTop:10 }}>Target cash masuk 100% dari net sales</div>
          </div>
        </div>

        {/* Current status summary */}
        <div className="cash-flow-summary" style={{ minWidth:0, alignSelf:'stretch' }}>
          <Row label="Received (bulan ini)" pctVal={receivedPct} amount={data.cashReceived} orders={data.cashReceivedOrders} indent />
          <Row label="Spill Over (bulan lalu)" pctVal={spillOverPct} amount={data.spillOver} orders={data.spillOverOrders} indent />
          <SeparatorRow label="Total Cash Masuk" pctVal={totalCashInPct} amount={totalCashIn} orders={data.cashReceivedOrders + data.spillOverOrders} color="#10b981" />
          <Row label="In Progress (bulan ini)" pctVal={pct(data.cashInProgress)} amount={data.cashInProgress} orders={data.cashInProgressOrders} color="var(--yellow)" indent />
          <Row label="Overdue (bulan lalu)" pctVal={pct(data.overdue)} amount={data.overdue} orders={data.overdueOrders} color={data.overdueOrders > 0 ? 'var(--red)' : 'var(--text-secondary)'} indent warn={data.overdueOrders > 100} />
        </div>
      </div>

      {/* Channel breakdown collapsible */}
      {activeChannels.length > 0 && (
        <div className="cash-flow-channels" style={{ padding:'10px 20px' }}>
          <button
            type="button"
            onClick={() => setChannelOpen(!channelOpen)}
            aria-expanded={channelOpen}
            aria-controls="cash-flow-channel-breakdown"
            style={{ fontSize:11, color:'var(--dim)', cursor:'pointer', userSelect:'none', display:'flex', alignItems:'center', gap:6, border:'none', background:'transparent', padding:'4px 0' }}
          >
            <span aria-hidden="true" style={{ display:'inline-block', transition:'transform 0.2s', transform: channelOpen?'rotate(90deg)':'rotate(0deg)', fontSize:9 }}>&#9654;</span>
            Breakdown per Channel
          </button>
          {channelOpen && (
            <div id="cash-flow-channel-breakdown" style={{ overflowX:'auto', marginTop:10 }}>
              <table style={{ width:'100%', borderCollapse:'collapse', fontSize:11, tableLayout:'auto' }}>
                <thead>
                  <tr>
                    <th style={{ ...thStyle, textAlign:'left', minWidth:110 }}>Channel</th>
                    {CATEGORY_KEYS.map(cat => (
                      <th key={cat} style={{ ...thStyle, textAlign:'right' }}>
                        <span style={{ color:toneText(CAT_COLORS[cat]) }}>{CAT_LABELS[cat]}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {activeChannels.map(ch => {
                    const chColor = CH_COLORS[ch] || 'var(--text-secondary)';
                    return (
                      <tr key={ch} style={{ borderBottom:'1px solid var(--border)' }}>
                        <td style={{ padding:'8px 6px', whiteSpace:'nowrap' }}>
                          <span style={{ display:'inline-block', width:7, height:7, borderRadius:2, background:chColor, marginRight:6, verticalAlign:'middle' }} />
                          <span style={{ color:toneText(chColor), fontWeight:600 }}>{ch}</span>
                        </td>
                        {CATEGORY_KEYS.map(cat => {
                          const cell = byChannel?.[cat]?.[ch];
                          const val = cell?.total || 0;
                          const ord = cell?.orders || 0;
                          return (
                            <td key={cat} style={{ padding:'7px 6px', textAlign:'right', fontFamily:'monospace' }}>
                              {val > 0 ? (
                                <div>
                                  <div style={{ color:'var(--text)' }}>{fmtCompact(val)}</div>
                                  <div style={{ color:'var(--text-muted)', fontSize:9 }}>{ord.toLocaleString('id-ID')} ord</div>
                                </div>
                              ) : <span style={{ color:'var(--text-muted)' }}>-</span>}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                  <tr style={{ borderTop:'2px solid var(--border)' }}>
                    <td style={{ padding:'8px 6px', fontWeight:700, color:'var(--text-secondary)' }}>Total</td>
                    {CATEGORY_KEYS.map(cat => {
                      const catTotal = activeChannels.reduce((s,ch) => s+(byChannel?.[cat]?.[ch]?.total||0),0);
                      const catOrders = activeChannels.reduce((s,ch) => s+(byChannel?.[cat]?.[ch]?.orders||0),0);
                      return (
                        <td key={cat} style={{ padding:'7px 6px', textAlign:'right', fontFamily:'monospace' }}>
                          <div style={{ color:toneText(CAT_COLORS[cat]), fontWeight:700 }}>{fmtCompact(catTotal)}</div>
                          <div style={{ color:'var(--dim)', fontSize:9 }}>{catOrders.toLocaleString('id-ID')} ord</div>
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}

const thStyle: CSSProperties = {
  padding:'6px 6px 8px', borderBottom:'2px solid var(--border)',
  fontWeight:600, color:'var(--dim)', fontSize:10,
  textTransform:'uppercase', letterSpacing:'0.04em',
};
