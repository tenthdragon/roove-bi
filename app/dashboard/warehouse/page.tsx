// app/dashboard/warehouse/page.tsx
'use client';

import { useWorkspace } from '@/lib/WorkspaceContext';
import { RtsVerificationTab } from '@/components/warehouse/RtsVerificationTab';
import { WarehouseStockCheckPanel } from '@/components/warehouse/WarehouseStockCheckPanel';
import { useState, useEffect, useMemo } from 'react';
import { getWarehouseExpiring } from '@/lib/warehouse-actions';
import {
  getStockBalance,
  getStockByBatch,
  getLedgerHistory,
  getWarehouseGoLiveState,
} from '@/lib/warehouse-stock-read-actions';
import { DailySummaryTab } from '@/components/warehouse/DailySummaryTab';
import { dailyError, useDailySummary } from '@/components/warehouse/useDailySummary';
import type { StockBalanceRow } from '@/components/warehouse/stock-types';
import { StockBalanceTab } from '@/components/warehouse/StockBalanceTab';
import { WipTab } from '@/components/warehouse/WipTab';
import { getStockReclassRequests } from '@/lib/warehouse-reclass-actions';
import { StockReclassTab } from '@/components/warehouse/StockReclassTab';
import type { StockReclassRow } from '@/lib/warehouse-reclass-types';
import { fmtRupiah } from '@/lib/utils';
import { getCurrentProfile } from '@/lib/actions';
import { toneText } from '@/lib/theme-tones';
import { StockOpnamePanel } from '@/components/warehouse/StockOpnamePanel';
import { ProductAuditTab } from '@/components/warehouse/ProductAuditTab';
import { LedgerTab, type WarehouseLedgerRow } from '@/components/warehouse/LedgerTab';
import { BatchTab, type WarehouseBatchRow } from '@/components/warehouse/BatchTab';
import {
  DEFAULT_WAREHOUSE_GO_LIVE_STATE,
  fullDateID,
  buildJakartaDayRange,
} from '@/lib/warehouse-display';

// ── Types ──

interface ExpiringProduct {
  product_name: string; category: string; expired_date: string;
  last_day_stock: number; price_list: number; sub_total_value: number;
  warehouse: string; period_year: number; period_month: number;
  expiry_status: string; days_remaining: number;
}

// ── Constants ──

const SUB_TABS = [
  { id: 'daily-summary', label: 'Daily Summary' },
  { id: 'stock', label: 'Saldo Stock' },
  { id: 'rts', label: 'Verifikasi RTS' },
  { id: 'audit', label: 'Audit Produk' },
  { id: 'reclass', label: 'Reklasifikasi' },
  { id: 'wip', label: 'Work in Process' },
  { id: 'batch', label: 'Batch & Expiry' },
  { id: 'stock-opname', label: 'Stock Opname' },
  { id: 'ledger', label: 'Movement Log' },
];

// ============================================================
// MAIN PAGE
// ============================================================

export default function WarehousePage() {
  return <WarehousePageContent />;
}

function WarehousePageContent() {
  const [activeTab, setActiveTab] = useState('daily-summary');
  const [loading, setLoading] = useState(true);
  const [warehouseGoLive, setWarehouseGoLive] = useState(DEFAULT_WAREHOUSE_GO_LIVE_STATE);

  const [expiringData, setExpiringData] = useState<ExpiringProduct[]>([]);

  // New ledger data
  const [stockBalance, setStockBalance] = useState<StockBalanceRow[]>([]);
  const [batchStock, setBatchStock] = useState<WarehouseBatchRow[]>([]);
  const { activeWorkspace, switching } = useWorkspace();
  const [ledgerHistory, setLedgerHistory] = useState<WarehouseLedgerRow[]>([]);
  const [reclassRequests, setReclassRequests] = useState<StockReclassRow[]>([]);

  // Filters
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [expiryFilter, setExpiryFilter] = useState('all');
  const [expandedSO, setExpandedSO] = useState<string | null>(null);
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState('all');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [ledgerDateFilter, setLedgerDateFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [tabLoading, setTabLoading] = useState(false);
  const [tabError, setTabError] = useState('');
  const refreshData = () => setRefreshKey(k => k + 1);
  const workspaceId = switching ? null : activeWorkspace?.id ?? null;
  const [configuredWorkspace, setConfiguredWorkspace] = useState<string | null>(null);
  const dailyGoLive = configuredWorkspace === workspaceId ? warehouseGoLive : DEFAULT_WAREHOUSE_GO_LIVE_STATE;
  const daily = useDailySummary(
    !loading && activeTab === 'daily-summary', workspaceId,
    dailyGoLive, refreshKey,
  );
  const currentLoading = activeTab === 'daily-summary' ? daily.movements.loading : tabLoading;
  const currentError = activeTab === 'daily-summary' ? daily.movements.error : tabError;

  // Load profile on mount
  useEffect(() => {
    (async () => {
      try {
        await getCurrentProfile();
      } catch (e) {
        console.error('Failed to load:', e);
      }
      setLoading(false);
    })();
  }, []);

  useEffect(() => {
    if (loading || !workspaceId) return;
    let isActive = true;

    (async () => {
      try {
        const state = await getWarehouseGoLiveState();
        if (isActive && state) {
          setConfiguredWorkspace(workspaceId);
          setWarehouseGoLive({
            baselineDate: state.baselineDate || DEFAULT_WAREHOUSE_GO_LIVE_STATE.baselineDate,
            baselineLabel: state.baselineLabel || DEFAULT_WAREHOUSE_GO_LIVE_STATE.baselineLabel,
            notBeforeLabel: state.notBeforeLabel || DEFAULT_WAREHOUSE_GO_LIVE_STATE.notBeforeLabel,
            goLiveAt: state.goLiveAt || null,
          });
        }
      } catch (e) {
        console.error('Failed to load warehouse go-live state:', e);
      }
    })();

    return () => {
      isActive = false;
    };
  }, [loading, refreshKey, workspaceId]);

  // Load data when tab or period changes
  useEffect(() => {
    if (loading || activeTab === 'stock-opname' || activeTab === 'daily-summary') return;
    (async () => {
      setTabLoading(true);
      setTabError('');
      try {
        if (activeTab === 'stock' || activeTab === 'wip') {
          const data = await getStockBalance();
          setStockBalance(data);
        } else if (activeTab === 'reclass') {
          const data = await getStockReclassRequests();
          setReclassRequests(data);
        } else if (activeTab === 'ledger') {
          const dayRange = ledgerDateFilter ? buildJakartaDayRange(ledgerDateFilter) : null;
          const data = await getLedgerHistory({
            limit: ledgerDateFilter ? 2000 : 200,
            dateFrom: dayRange?.from,
            dateTo: dayRange?.to,
            shipmentGoLiveAt: warehouseGoLive.goLiveAt,
          });
          setLedgerHistory(data);
        } else if (activeTab === 'batch') {
          const data = await getStockByBatch();
          setBatchStock(data);
        } else if (activeTab === 'expired') {
          const data = await getWarehouseExpiring();
          setExpiringData(data);
        }
      } catch (e) {
        console.error('Failed to load data:', e);
        setTabError(dailyError(e, 'Gagal memuat data warehouse.'));
      } finally {
        setTabLoading(false);
      }
    })();
  }, [activeTab, loading, refreshKey, ledgerDateFilter, warehouseGoLive.goLiveAt]);

  const filteredExpiring = useMemo(() =>
    expiryFilter === 'all' ? expiringData : expiringData.filter(r => r.expiry_status === expiryFilter),
    [expiringData, expiryFilter]
  );

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: 60 }}>
        <div className="spinner" style={{ width: 32, height: 32, border: '3px solid var(--border)', borderTop: '3px solid var(--accent)', borderRadius: '50%' }} />
      </div>
    );
  }

  return (
    <div className="fade-in">
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 8 }}>
        <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>Gudang</h1>
      </div>

      <WarehouseStockCheckPanel />

      {/* Sub-tab navigation */}
      <div style={{
        display: 'flex', gap: 2, marginBottom: 20,
        borderBottom: '1px solid var(--border)', paddingBottom: 0,
        overflowX: 'auto',
      }}>
        {SUB_TABS.map(t => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            style={{
              padding: '8px 16px', borderRadius: '8px 8px 0 0', border: 'none',
              cursor: 'pointer', fontSize: 13, fontWeight: 600,
              background: activeTab === t.id ? 'var(--border)' : 'transparent',
              color: activeTab === t.id ? 'var(--tone-blue)' : 'var(--dim)',
              borderBottom: activeTab === t.id ? '2px solid var(--accent)' : '2px solid transparent',
              whiteSpace: 'nowrap',
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {activeTab !== 'rts' && activeTab !== 'stock-opname' && currentLoading && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--dim)', fontSize: 12 }}>
          Memuat data {SUB_TABS.find(t => t.id === activeTab)?.label?.toLowerCase() || 'warehouse'}...
        </div>
      )}

      {activeTab !== 'rts' && activeTab !== 'stock-opname' && !!currentError && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid #ef444440', background: 'var(--card)', color: 'var(--tone-red)', fontSize: 12 }}>
          {currentError}
        </div>
      )}

      {/* Tab content */}
      {activeTab === 'stock' && <StockBalanceTab data={stockBalance} searchQuery={searchQuery} setSearchQuery={setSearchQuery} categoryFilter={categoryFilter} setCategoryFilter={setCategoryFilter} onRefresh={refreshData} />}
      {activeTab === 'wip' && <WipTab data={stockBalance} onRefresh={refreshData} />}
      {activeTab === 'rts' && !switching && activeWorkspace && <RtsVerificationTab key={activeWorkspace.id} onRefresh={refreshData} />}
      {activeTab === 'daily-summary' && workspaceId && (
        <DailySummaryTab key={workspaceId} report={daily} warehouseGoLive={dailyGoLive} onRefresh={refreshData} />
      )}
      {activeTab === 'audit' && <ProductAuditTab warehouseGoLive={warehouseGoLive} />}
      {activeTab === 'ledger' && (
        <LedgerTab
          data={ledgerHistory}
          warehouseGoLive={warehouseGoLive}
          typeFilter={ledgerTypeFilter}
          setTypeFilter={setLedgerTypeFilter}
          search={ledgerSearch}
          setSearch={setLedgerSearch}
          dateFilter={ledgerDateFilter}
          setDateFilter={setLedgerDateFilter}
        />
      )}
      {activeTab === 'reclass' && <StockReclassTab data={reclassRequests} onRefresh={refreshData} />}
      {activeTab === 'batch' && <BatchTab data={batchStock} searchQuery={searchQuery} setSearchQuery={setSearchQuery} />}
      {activeTab === 'stock-opname' && !switching && activeWorkspace && (
        <StockOpnamePanel key={`${activeWorkspace.id}:${refreshKey}`} workspaceId={activeWorkspace.id}
          expandedSO={expandedSO} setExpandedSO={setExpandedSO} onRefresh={refreshData} />
      )}
      {/* Expired Monitor merged into Batch & Expiry tab */}
    </div>
  );
}

// ============================================================
// EXPIRED MONITOR TAB (LEGACY)
// ============================================================

function ExpiredTab({ data, expiryFilter, setExpiryFilter, allData }: {
  data: ExpiringProduct[]; expiryFilter: string; setExpiryFilter: (v: string) => void; allData: ExpiringProduct[];
}) {
  const statusCounts = useMemo(() => {
    const counts = { expired: 0, critical: 0, warning: 0, safe: 0 };
    allData.forEach(r => {
      if (counts[r.expiry_status as keyof typeof counts] !== undefined) {
        counts[r.expiry_status as keyof typeof counts]++;
      }
    });
    return counts;
  }, [allData]);

  const statusConfig: Record<string, { bg: string; color: string; label: string; border: string }> = {
    expired: { bg: 'var(--badge-red-bg)', color: 'var(--tone-red)', label: 'Expired', border: '#991b1b' },
    critical: { bg: 'var(--badge-yellow-bg)', color: 'var(--tone-amber)', label: 'Critical (<30 hari)', border: '#92400e' },
    warning: { bg: '#713f12', color: 'var(--tone-amber)', label: 'Warning (<90 hari)', border: '#854d0e' },
    safe: { bg: 'var(--badge-green-bg)', color: 'var(--tone-emerald)', label: 'Aman', border: '#065f46' },
  };

  return (
    <>
      <div style={{ display: 'flex', gap: 12, marginBottom: 20, flexWrap: 'wrap' }}>
        {Object.entries(statusConfig).map(([key, cfg]) => (
          <button key={key} onClick={() => setExpiryFilter(expiryFilter === key ? 'all' : key)}
            style={{
              background: 'var(--card)', border: `1px solid ${expiryFilter === key ? cfg.border : 'var(--border)'}`,
              borderRadius: 12, padding: 16, flex: 1, minWidth: 130, cursor: 'pointer',
              borderTop: `3px solid ${cfg.color}`,
              opacity: expiryFilter !== 'all' && expiryFilter !== key ? 0.5 : 1, transition: 'opacity 0.2s',
            }}>
            <div style={{ fontSize: 11, color: 'var(--dim)', marginBottom: 4, fontWeight: 600, textTransform: 'uppercase', textAlign: 'left' }}>{cfg.label}</div>
            <div style={{ fontSize: 24, fontWeight: 700, color: toneText(cfg.color), fontFamily: 'monospace', textAlign: 'left' }}>{statusCounts[key as keyof typeof statusCounts]}</div>
          </button>
        ))}
      </div>

      {expiryFilter !== 'all' && (
        <button onClick={() => setExpiryFilter('all')}
          style={{ padding: '4px 12px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--dim)', fontSize: 11, cursor: 'pointer', marginBottom: 12, fontWeight: 600 }}>
          Reset Filter
        </button>
      )}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {['Produk', 'Kategori', 'Expired Date', 'Sisa Hari', 'Stok', 'Nilai', 'Status'].map(h => (
                <th key={h} style={{ padding: '8px 10px', textAlign: ['Produk', 'Kategori', 'Status'].includes(h) ? 'left' : 'right', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((r, i) => {
              const cfg = statusConfig[r.expiry_status] || statusConfig.safe;
              return (
                <tr key={i} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                  <td style={{ padding: '6px 10px', color: 'var(--text)', fontWeight: 500, whiteSpace: 'nowrap' }}>{r.product_name}</td>
                  <td style={{ padding: '6px 10px' }}>
                    <span style={{ padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: 'var(--bg-deep)', color: 'var(--text-secondary)' }}>{r.category}</span>
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--text)' }}>{fullDateID(r.expired_date)}</td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: toneText(cfg.color) }}>{r.days_remaining}</td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--text)' }}>{r.last_day_stock.toLocaleString('id-ID')}</td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--text)' }}>{fmtRupiah(r.sub_total_value)}</td>
                  <td style={{ padding: '6px 10px' }}>
                    <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: cfg.bg, color: toneText(cfg.color) }}>{cfg.label}</span>
                  </td>
                </tr>
              );
            })}
            {data.length === 0 && (
              <tr><td colSpan={7} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>Tidak ada produk dengan status expired yang dipilih</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
