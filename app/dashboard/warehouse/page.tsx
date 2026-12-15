// app/dashboard/warehouse/page.tsx
// @ts-nocheck
'use client';

import { useWorkspace } from '@/lib/WorkspaceContext';
import { useRtsQueue } from '@/components/warehouse/useRtsQueue';
import { RtsPagination } from '@/components/warehouse/RtsPagination';
import { WarehouseStockCheckPanel } from '@/components/warehouse/WarehouseStockCheckPanel';
import { useState, useEffect, useMemo } from 'react';
import { getWarehouseExpiring } from '@/lib/warehouse-actions';
import {
  getStockBalance,
  getStockByBatch,
  getLedgerHistory,
  getDailyMovementSummary,
  getBatches,
  getWarehouseGoLiveState,
} from '@/lib/warehouse-stock-read-actions';
import {
  getUndeductedOrders,
  type WarehouseUndeductedOrdersResult,
  backfillSingleOrder,
  getDeductionLog,
  getStockReclassRequests,
  createStockReclassRequest,
  approveStockReclassRequest,
  rejectStockReclassRequest,
  getWarehouseProductOperationalProfiles,
  getWarehouseRTSReturnTargets,
  completeWarehouseRTSVerification,
} from '@/lib/warehouse-ledger-actions';
import type { StockBalanceRow } from '@/components/warehouse/stock-types';
import { StockBalanceTab } from '@/components/warehouse/StockBalanceTab';
import { WipTab } from '@/components/warehouse/WipTab';
import { inputStyle, labelStyle } from '@/components/warehouse/stock-form';
import { getProducts } from '@/lib/warehouse-product-actions';
import { fmtCompact, fmtRupiah } from '@/lib/utils';
import { getCurrentProfile } from '@/lib/actions';
import { usePermissions } from '@/lib/PermissionsContext';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend, CartesianGrid } from 'recharts';
import { toneText } from '@/lib/theme-tones';
import { StockOpnamePanel } from '@/components/warehouse/StockOpnamePanel';
import { ProductAuditTab } from '@/components/warehouse/ProductAuditTab';
import { LedgerTab } from '@/components/warehouse/LedgerTab';
import { BatchTab } from '@/components/warehouse/BatchTab';
import { PreCutoffNotice, KPICard } from '@/components/warehouse/WarehousePrimitives';
import {
  CATEGORY_COLORS,
  DEFAULT_WAREHOUSE_GO_LIVE_STATE,
  fullDateID,
  fmtDateTime,
  buildJakartaDayRange,
  getWarehouseGoLiveDateValue,
  isWarehouseGoLiveActive,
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

const DEFAULT_RECLASS_CATEGORIES = ['fg', 'sachet', 'packaging', 'bonus', 'wip', 'wip_material', 'other'];

function compareReclassCategoryOption(a: string, b: string) {
  const left = String(a || '').trim().toLowerCase();
  const right = String(b || '').trim().toLowerCase();
  const leftIndex = DEFAULT_RECLASS_CATEGORIES.indexOf(left);
  const rightIndex = DEFAULT_RECLASS_CATEGORIES.indexOf(right);
  const leftKnown = leftIndex !== -1;
  const rightKnown = rightIndex !== -1;

  if (leftKnown && rightKnown) return leftIndex - rightIndex;
  if (leftKnown) return -1;
  if (rightKnown) return 1;
  return left.localeCompare(right, 'id');
}

function matchesReclassProductSearch(product: any, query: string) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return [
    product?.name,
    product?.sku,
    product?.category,
    product?.entity,
    product?.warehouse,
  ].some((value) => String(value || '').toLowerCase().includes(q));
}

const EMPTY_DEDUCTION_LOG = { rows: [], totalUniqueOrders: 0 };
const ALERTS_PAGE_SIZE = 100;
const EMPTY_DEDUCTION_ALERTS: WarehouseUndeductedOrdersResult = {
  rows: [],
  totalCount: 0,
  limit: ALERTS_PAGE_SIZE,
  offset: 0,
  hasMore: false,
};

const DEDUCTION_MATCH_STOP_WORDS = new Set([
  'roove',
  'sc',
  'sachet',
  'box',
  'pcs',
  'pc',
  'free',
  'bonus',
]);

// ── Helpers ──

function shortDateID(d: string) {
  const parts = d.split('-');
  return `${parseInt(parts[2])}/${parseInt(parts[1])}`;
}

function normalizeDeductionLabel(value: string) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function tokenizeDeductionLabel(value: string) {
  return normalizeDeductionLabel(value)
    .split(' ')
    .map(token => token.trim())
    .filter(token => token.length >= 2 && !DEDUCTION_MATCH_STOP_WORDS.has(token) && !/^\d+$/.test(token));
}

function deductionLabelsLookConsistent(scalevProduct: string, warehouseProduct: string) {
  const scalevTokens = tokenizeDeductionLabel(scalevProduct);
  const warehouseTokens = tokenizeDeductionLabel(warehouseProduct);
  if (scalevTokens.length === 0 || warehouseTokens.length === 0) return false;

  return scalevTokens.some(scalevToken =>
    warehouseTokens.some(warehouseToken =>
      warehouseToken.includes(scalevToken) || scalevToken.includes(warehouseToken)
    )
  );
}

function isDateBeforeWarehouseGoLive(date?: string | null, warehouseGoLive = DEFAULT_WAREHOUSE_GO_LIVE_STATE) {
  return Boolean(date) && String(date) < getWarehouseGoLiveDateValue(warehouseGoLive);
}

function isWarehouseGoLiveDay(date?: string | null, warehouseGoLive = DEFAULT_WAREHOUSE_GO_LIVE_STATE) {
  return Boolean(date) && String(date) === getWarehouseGoLiveDateValue(warehouseGoLive);
}

function shouldHideDailyMovementSummary(date?: string | null, warehouseGoLive = DEFAULT_WAREHOUSE_GO_LIVE_STATE) {
  if (!date) return true;
  if (!isWarehouseGoLiveActive(warehouseGoLive)) return true;
  return String(date) < getWarehouseGoLiveDateValue(warehouseGoLive);
}

function canUseWarehouseGuardrail(date?: string | null, warehouseGoLive = DEFAULT_WAREHOUSE_GO_LIVE_STATE) {
  if (!date) return false;
  if (!isWarehouseGoLiveActive(warehouseGoLive)) return false;
  return String(date) >= getWarehouseGoLiveDateValue(warehouseGoLive);
}

// ============================================================
// MAIN PAGE
// ============================================================

export default function WarehousePage() {
  return <WarehousePageContent />;
}

function WarehousePageContent() {
  const { can } = usePermissions();
  const [activeTab, setActiveTab] = useState('daily-summary');
  const [loading, setLoading] = useState(true);
  const [warehouseGoLive, setWarehouseGoLive] = useState(DEFAULT_WAREHOUSE_GO_LIVE_STATE);

  const [expiringData, setExpiringData] = useState<ExpiringProduct[]>([]);

  // New ledger data
  const [stockBalance, setStockBalance] = useState<StockBalanceRow[]>([]);
  const [batchStock, setBatchStock] = useState<any[]>([]);
  const { activeWorkspace, switching } = useWorkspace();
  const [ledgerHistory, setLedgerHistory] = useState<any[]>([]);
  const [reclassRequests, setReclassRequests] = useState<any[]>([]);
  const [dailySummary, setDailySummary] = useState<any[]>([]);
  const [deductionAlerts, setDeductionAlerts] = useState<WarehouseUndeductedOrdersResult>(EMPTY_DEDUCTION_ALERTS);
  const [deductionLog, setDeductionLog] = useState<{ rows: any[]; totalUniqueOrders: number }>(EMPTY_DEDUCTION_LOG);
  const [dailySummaryDate, setDailySummaryDate] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  });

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
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [alertsLoadedFor, setAlertsLoadedFor] = useState<string | null>(null);
  const [alertsError, setAlertsError] = useState('');
  const [deductionLogLoading, setDeductionLogLoading] = useState(false);
  const [deductionLogLoadedFor, setDeductionLogLoadedFor] = useState<string | null>(null);
  const [deductionLogError, setDeductionLogError] = useState('');
  const refreshData = () => setRefreshKey(k => k + 1);
  const warehouseGoLiveKey = warehouseGoLive.goLiveAt || 'pending';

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
    if (loading) return;
    let isActive = true;

    (async () => {
      try {
        const state = await getWarehouseGoLiveState();
        if (isActive && state) {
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
  }, [loading, refreshKey]);

  // Load data when tab or period changes
  useEffect(() => {
    if (loading || activeTab === 'stock-opname') return;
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
        } else if (activeTab === 'daily-summary') {
          if (shouldHideDailyMovementSummary(dailySummaryDate, warehouseGoLive)) {
            setDailySummary([]);
          } else {
            const summaryData = await getDailyMovementSummary(dailySummaryDate);
            setDailySummary(summaryData);
          }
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
      } catch (e: any) {
        console.error('Failed to load data:', e);
        setTabError(e?.message || 'Gagal memuat data warehouse.');
      } finally {
        setTabLoading(false);
      }
    })();
  }, [activeTab, loading, refreshKey, dailySummaryDate, ledgerDateFilter, warehouseGoLiveKey]);

  const filteredExpiring = useMemo(() =>
    expiryFilter === 'all' ? expiringData : expiringData.filter(r => r.expiry_status === expiryFilter),
    [expiringData, expiryFilter]
  );

  useEffect(() => {
    setDeductionAlerts(EMPTY_DEDUCTION_ALERTS);
    setDeductionLog(EMPTY_DEDUCTION_LOG);
    setAlertsLoadedFor(null);
    setAlertsError('');
    setDeductionLogLoadedFor(null);
    setDeductionLogError('');
  }, [dailySummaryDate]);

  useEffect(() => {
    if (loading || activeTab !== 'daily-summary') return;
    if (!canUseWarehouseGuardrail(dailySummaryDate, warehouseGoLive)) return;
    if (alertsLoading || alertsLoadedFor === dailySummaryDate) return;
    void loadDailyAlerts({ offset: 0 });
  }, [activeTab, loading, dailySummaryDate, alertsLoadedFor, alertsLoading, warehouseGoLiveKey]);

  async function loadDailyAlerts(options?: { force?: boolean; offset?: number }) {
    if (!canUseWarehouseGuardrail(dailySummaryDate, warehouseGoLive)) {
      setDeductionAlerts(EMPTY_DEDUCTION_ALERTS);
      setAlertsLoadedFor(null);
      setAlertsError('');
      return;
    }
    const force = options?.force ?? false;
    const offset = Math.max(options?.offset ?? 0, 0);
    if (!force && alertsLoadedFor === dailySummaryDate && deductionAlerts.offset === offset) return;
    setAlertsLoading(true);
    setAlertsError('');
    try {
      const data = await getUndeductedOrders(dailySummaryDate, { limit: ALERTS_PAGE_SIZE, offset });
      setDeductionAlerts(data);
      setAlertsLoadedFor(dailySummaryDate);
    } catch (e: any) {
      console.error('Failed to load deduction alerts:', e);
      setDeductionAlerts(EMPTY_DEDUCTION_ALERTS);
      setAlertsError(e?.message || 'Gagal memuat order bermasalah.');
    } finally {
      setAlertsLoading(false);
    }
  }

  async function loadDailyDeductionLog(force = false) {
    if (!force && deductionLogLoadedFor === dailySummaryDate) return;
    setDeductionLogLoading(true);
    setDeductionLogError('');
    try {
      const data = await getDeductionLog(dailySummaryDate);
      setDeductionLog(data);
      setDeductionLogLoadedFor(dailySummaryDate);
    } catch (e: any) {
      console.error('Failed to load deduction log:', e);
      setDeductionLog(EMPTY_DEDUCTION_LOG);
      setDeductionLogError(e?.message || 'Gagal memuat deduction summary.');
    } finally {
      setDeductionLogLoading(false);
    }
  }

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

      {activeTab !== 'rts' && activeTab !== 'stock-opname' && tabLoading && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--card)', color: 'var(--dim)', fontSize: 12 }}>
          Memuat data {SUB_TABS.find(t => t.id === activeTab)?.label?.toLowerCase() || 'warehouse'}...
        </div>
      )}

      {activeTab !== 'rts' && activeTab !== 'stock-opname' && !!tabError && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid #ef444440', background: 'var(--card)', color: 'var(--tone-red)', fontSize: 12 }}>
          {tabError}
        </div>
      )}

      {/* Tab content */}
      {activeTab === 'stock' && <StockBalanceTab data={stockBalance} searchQuery={searchQuery} setSearchQuery={setSearchQuery} categoryFilter={categoryFilter} setCategoryFilter={setCategoryFilter} onRefresh={refreshData} />}
      {activeTab === 'wip' && <WipTab data={stockBalance} onRefresh={refreshData} />}
      {activeTab === 'rts' && !switching && <RTSVerificationTab key={activeWorkspace.id} onRefresh={refreshData} />}
      {activeTab === 'daily-summary' && (
        <DailySummaryTab
          data={dailySummary}
          warehouseGoLive={warehouseGoLive}
          alerts={deductionAlerts.rows}
          totalAlertsCount={deductionAlerts.totalCount}
          alertsOffset={deductionAlerts.offset}
          alertsPageSize={deductionAlerts.limit}
          alertsHasMore={deductionAlerts.hasMore}
          alertsLoaded={alertsLoadedFor === dailySummaryDate}
          alertsLoading={alertsLoading}
          alertsError={alertsError}
          onLoadAlerts={loadDailyAlerts}
          deductLog={deductionLog.rows}
          deductLogLoaded={deductionLogLoadedFor === dailySummaryDate}
          deductLogLoading={deductionLogLoading}
          deductLogError={deductionLogError}
          onLoadDeductLog={loadDailyDeductionLog}
          totalDeductedOrders={deductionLog.totalUniqueOrders}
          date={dailySummaryDate}
          setDate={setDailySummaryDate}
          onRefresh={refreshData}
        />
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
// RTS VERIFICATION TAB
// ============================================================

function RtsCubeIcon({ color = 'currentColor', size = 18 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2">
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
    </svg>
  );
}

function RtsShieldIcon({ color = 'currentColor', size = 14 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

function RtsBreakdownIcon({ color = 'currentColor', size = 14 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2">
      <polyline points="21 8 21 21 3 21 3 8" />
      <rect x="1" y="3" width="22" height="5" />
      <line x1="10" y1="12" x2="14" y2="12" />
    </svg>
  );
}

function RtsClockIcon({ color = 'currentColor', size = 13 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2">
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </svg>
  );
}

function RtsPlusIcon({ color = 'currentColor', size = 12 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.5">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function RtsTrashIcon({ color = 'currentColor', size = 12 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2">
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14H6L5 6" />
      <path d="M10 11v6M14 11v6" />
      <path d="M9 6V4h6v2" />
    </svg>
  );
}

function RtsCheckIcon({ color = 'currentColor', size = 16 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.5">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function RTSVerificationTab({ onRefresh }: { onRefresh: () => void }) {
  const { can } = usePermissions();
  const queue = useRtsQueue();
  const { statusFilter, search, page, summary } = queue;
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [batchOptionsByProduct, setBatchOptionsByProduct] = useState<Record<number, any[]>>({});
  const [returnTargetsBySourceProduct, setReturnTargetsBySourceProduct] = useState<Record<number, any[]>>({});
  const [formByVerification, setFormByVerification] = useState<Record<number, any>>({});
  const [loadingContextByVerification, setLoadingContextByVerification] = useState<Record<number, boolean>>({});
  const [submittingId, setSubmittingId] = useState<number | null>(null);
  const [syncingVerificationId, setSyncingVerificationId] = useState<number | null>(null);
  const [errorByVerification, setErrorByVerification] = useState<Record<number, string>>({});
  const isRtsDecomposeTargetCategory = (category: string | null | undefined) => category === 'wip' || category === 'wip_material';

  const ensureProductBatches = async (productIds: number[]) => {
    const missing = Array.from(new Set(productIds.filter((productId) => productId > 0 && batchOptionsByProduct[productId] === undefined)));
    if (missing.length === 0) return {};

    const entries = await Promise.all(
      missing.map(async (productId) => ([productId, await getBatches(productId, { includeInactive: true })])),
    );
    const next: Record<number, any[]> = {};
    entries.forEach(([productId, rows]) => {
      next[Number(productId)] = rows as any[];
    });
    setBatchOptionsByProduct((current) => ({ ...current, ...next }));
    return next;
  };

  const ensureReturnTargets = async (sourceProductIds: number[]) => {
    const missing = Array.from(new Set(sourceProductIds.filter((productId) => productId > 0 && returnTargetsBySourceProduct[productId] === undefined)));
    if (missing.length === 0) return {};

    const entries = await Promise.all(
      missing.map(async (productId) => ([productId, await getWarehouseRTSReturnTargets(productId)])),
    );
    const next: Record<number, any[]> = {};
    entries.forEach(([productId, rows]) => {
      next[Number(productId)] = rows as any[];
    });
    setReturnTargetsBySourceProduct((current) => ({ ...current, ...next }));
    return next;
  };

  const makeDefaultAllocation = () => {
    return [{
      targetProductId: null,
      targetBatchId: null,
      quantity: 0,
      notes: '',
    }];
  };

  const getPreferredBatchId = (productId: number, fallbackBatchId?: number | null) => {
    if (fallbackBatchId != null) return Number(fallbackBatchId);
    const batches = batchOptionsByProduct[productId] || [];
    const preferredBatch = batches.find((batch: any) => batch.is_active) || batches[0] || null;
    return preferredBatch?.id ? Number(preferredBatch.id) : null;
  };

  const buildVerificationSubmissionItems = (row: any, form: any) => {
    return (row.items || []).map((item: any) => {
      const itemId = Number(item.id);
      const sourceProductId = Number(item.warehouse_product_id);
      const state = form.items?.[itemId] || {};
      const mode = state.mode || item.return_mode || 'same_product';
      const fallbackAllocations = Array.isArray(item.allocations)
        ? item.allocations.map((allocation: any) => ({
            targetProductId: Number(allocation.warehouse_product_id || allocation.targetProductId || 0),
            targetBatchId: allocation.target_batch_id == null
              ? (allocation.targetBatchId == null ? null : Number(allocation.targetBatchId))
              : Number(allocation.target_batch_id),
            quantity: Number(allocation.quantity || 0),
            notes: allocation.notes || '',
          }))
        : [];
      const allocations = Array.isArray(state.allocations) && state.allocations.length > 0
        ? state.allocations
        : fallbackAllocations;

      return {
        itemId,
        expectedQty: Number(item.expected_qty),
        mode,
        restockQty: Number(state.restockQty ?? item.restock_qty ?? item.expected_qty ?? 0),
        targetBatchId: state.targetBatchId != null
          ? Number(state.targetBatchId)
          : getPreferredBatchId(sourceProductId, item.target_batch_id),
        notes: state.notes != null ? state.notes : (item.notes || ''),
        allocationDefaultNotes: state.allocationDefaultNotes || '',
        allocations: (allocations || []).map((allocation: any) => ({
          targetProductId: Number(allocation.targetProductId || 0),
          quantity: Number(allocation.quantity || 0),
          targetBatchId: allocation.targetBatchId == null ? null : Number(allocation.targetBatchId),
          notes: allocation.notes || '',
        })),
      };
    });
  };

  const validateVerificationSubmission = (row: any, submissionItems: any[]) => {
    for (const item of (row.items || [])) {
      const itemId = Number(item.id);
      const sourceProductId = Number(item.warehouse_product_id);
      const expectedQty = Number(item.expected_qty || 0);
      const submission = submissionItems.find((candidate: any) => Number(candidate.itemId) === itemId);
      if (!submission) return 'Item RTS tidak lengkap. Coba reload lalu ulangi verifikasi.';

      if (submission.mode === 'same_product') {
        if (!Number.isFinite(submission.restockQty) || submission.restockQty < 0) {
          return `Qty layak untuk ${item.warehouse_products?.name || `produk #${sourceProductId}`} tidak valid.`;
        }
        if (submission.restockQty - expectedQty > 0.000001) {
          return `Qty layak untuk ${item.warehouse_products?.name || `produk #${sourceProductId}`} tidak boleh melebihi qty expected.`;
        }
        if (submission.restockQty > 0 && !submission.targetBatchId) {
          const hasBatchOptions = (batchOptionsByProduct[sourceProductId] || []).length > 0;
          return hasBatchOptions
            ? `Pilih batch tujuan untuk ${item.warehouse_products?.name || `produk #${sourceProductId}`}.`
            : `Belum ada batch aktif untuk ${item.warehouse_products?.name || `produk #${sourceProductId}`}.`;
        }
        continue;
      }

      const allocations = Array.isArray(submission.allocations) ? submission.allocations : [];
      let allocatedTotal = 0;
      for (const allocation of allocations) {
        if (!Number.isFinite(allocation.quantity) || allocation.quantity < 0) {
          return `Qty alokasi untuk ${item.warehouse_products?.name || `produk #${sourceProductId}`} tidak valid.`;
        }
        if (allocation.quantity <= 0) continue;
        if (!allocation.targetProductId) {
          return `Pilih produk tujuan alokasi untuk ${item.warehouse_products?.name || `produk #${sourceProductId}`}.`;
        }
        if (!allocation.targetBatchId) {
          return `Pilih batch tujuan alokasi untuk ${item.warehouse_products?.name || `produk #${sourceProductId}`}.`;
        }
        allocatedTotal += Number(allocation.quantity || 0);
      }

      if (allocatedTotal - expectedQty > 0.000001) {
        return `Total alokasi untuk ${item.warehouse_products?.name || `produk #${sourceProductId}`} tidak boleh melebihi qty expected.`;
      }
    }

    return null;
  };

  const loadVerificationContext = async (row: any) => {
    const verificationId = Number(row.id);
    const sourceProductIds = (row.items || []).map((item: any) => Number(item.warehouse_product_id)).filter(Boolean);
    const allocationProductIds = (row.items || [])
      .flatMap((item: any) => (item.allocations || []).map((allocation: any) => Number(allocation.warehouse_product_id)))
      .filter(Boolean);

    setLoadingContextByVerification((current) => ({ ...current, [verificationId]: true }));
    try {
      const [loadedSourceBatches, loadedAllocationBatches, loadedTargets] = await Promise.all([
        ensureProductBatches(sourceProductIds),
        ensureProductBatches(allocationProductIds),
        ensureReturnTargets(sourceProductIds),
      ]);

      setFormByVerification((current: any) => {
        const existingForm = current[verificationId] || { notes: row.notes || '', items: {} };
        const nextItems = { ...(existingForm.items || {}) };

        (row.items || []).forEach((item: any) => {
          const itemId = Number(item.id);
          const sourceProductId = Number(item.warehouse_product_id);
          const batchOptions = loadedSourceBatches[sourceProductId] || batchOptionsByProduct[sourceProductId] || [];
          const returnTargets = (loadedTargets[sourceProductId] || returnTargetsBySourceProduct[sourceProductId] || [])
            .filter((candidate: any) => isRtsDecomposeTargetCategory(candidate.category));
          const draft = nextItems[itemId];
          const previous = draft?.expectedQty === Number(item.expected_qty) ? draft : {};

          let allocations = Array.isArray(previous.allocations) ? previous.allocations : null;
          if (!allocations || allocations.length === 0) {
            allocations = Array.isArray(item.allocations) && item.allocations.length > 0
              ? item.allocations.map((allocation: any) => ({
                  targetProductId: Number(allocation.warehouse_product_id),
                  targetBatchId: allocation.target_batch_id == null ? null : Number(allocation.target_batch_id),
                  quantity: Number(allocation.quantity || 0),
                  notes: allocation.notes || '',
                }))
              : [];
          }

          const preferredBatch = batchOptions.find((batch: any) => batch.is_active) || batchOptions[0] || null;
          const mode = previous.mode || item.return_mode || 'same_product';
          const nextState = {
            expectedQty: Number(item.expected_qty),
            mode,
            restockQty: previous.restockQty != null ? Number(previous.restockQty) : (item.restock_qty != null ? Number(item.restock_qty) : Number(item.expected_qty || 0)),
            targetBatchId: previous.targetBatchId != null
              ? Number(previous.targetBatchId)
              : (item.target_batch_id != null ? Number(item.target_batch_id) : (preferredBatch?.id ? Number(preferredBatch.id) : null)),
            notes: previous.notes != null ? previous.notes : (item.notes || ''),
            allocationDefaultNotes: previous.allocationDefaultNotes != null ? previous.allocationDefaultNotes : '',
            allocations,
          };

          if (mode === 'decompose' && (!nextState.allocations || nextState.allocations.length === 0)) {
            nextState.allocations = makeDefaultAllocation();
          }

          if (mode === 'decompose') {
            nextState.allocations = (nextState.allocations || []).map((allocation: any) => {
              const allocationBatches = loadedAllocationBatches[Number(allocation.targetProductId)] || batchOptionsByProduct[Number(allocation.targetProductId)] || [];
              if (!allocation.targetBatchId && allocationBatches.length > 0) {
                const batch = allocationBatches.find((row: any) => row.is_active) || allocationBatches[0];
                allocation.targetBatchId = batch?.id ? Number(batch.id) : null;
              }
              return allocation;
            });
          }

          nextItems[itemId] = nextState;
        });

        return {
          ...current,
          [verificationId]: {
            ...existingForm,
            notes: existingForm.notes ?? row.notes ?? '',
            items: nextItems,
          },
        };
      });
    } finally {
      setLoadingContextByVerification((current) => ({ ...current, [verificationId]: false }));
    }
  };

  const toggleExpanded = async (row: any) => {
    const nextId = expandedId === Number(row.id) ? null : Number(row.id);
    setExpandedId(nextId);
    if (nextId != null) {
      await loadVerificationContext(row);
    }
  };

  const updateVerificationItem = (verificationId: number, itemId: number, patch: any) => {
    setFormByVerification((current: any) => ({
      ...current,
      [verificationId]: {
        ...(current[verificationId] || { notes: '', items: {} }),
        items: {
          ...((current[verificationId]?.items) || {}),
          [itemId]: {
            ...(((current[verificationId]?.items) || {})[itemId] || {}),
            ...patch,
          },
        },
      },
    }));
  };

  const updateVerificationNotes = (verificationId: number, notes: string) => {
    setFormByVerification((current: any) => ({
      ...current,
      [verificationId]: {
        ...(current[verificationId] || { items: {} }),
        notes,
      },
    }));
  };

  const updateAllocation = async (verificationId: number, item: any, index: number, patch: any) => {
    const nextTargetProductId = patch.targetProductId ? Number(patch.targetProductId) : null;
    if (nextTargetProductId) {
      await ensureProductBatches([nextTargetProductId]);
    }

    setFormByVerification((current: any) => {
      const verification = current[verificationId] || { notes: '', items: {} };
      const itemState = verification.items?.[Number(item.id)] || {};
      const currentAllocations = Array.isArray(itemState.allocations) ? itemState.allocations : [];
      const nextAllocations = currentAllocations.map((allocation: any, allocationIndex: number) => {
        if (allocationIndex !== index) return allocation;
        const merged = { ...allocation, ...patch };

        if (patch.targetProductId) {
          const productId = Number(patch.targetProductId);
          const batches = batchOptionsByProduct[productId] || [];
          if (!merged.targetBatchId && batches.length > 0) {
            const preferred = batches.find((batch: any) => batch.is_active) || batches[0];
            merged.targetBatchId = preferred?.id ? Number(preferred.id) : null;
          }
        }

        return merged;
      });

      return {
        ...current,
        [verificationId]: {
          ...verification,
          items: {
            ...(verification.items || {}),
            [Number(item.id)]: {
              ...itemState,
              allocations: nextAllocations,
            },
          },
        },
      };
    });
  };

  const addAllocation = async (verificationId: number, item: any) => {
    const sourceProductId = Number(item.warehouse_product_id);
    await Promise.all([
      ensureReturnTargets([sourceProductId]),
    ]);

    setFormByVerification((current: any) => {
      const verification = current[verificationId] || { notes: '', items: {} };
      const itemState = verification.items?.[Number(item.id)] || {};
      const allocations = Array.isArray(itemState.allocations) ? itemState.allocations : [];

      return {
        ...current,
        [verificationId]: {
          ...verification,
          items: {
            ...(verification.items || {}),
            [Number(item.id)]: {
              ...itemState,
              allocations: [
                ...allocations,
                {
                  targetProductId: null,
                  targetBatchId: null,
                  quantity: 0,
                  notes: '',
                },
              ],
            },
          },
        },
      };
    });
  };

  const removeAllocation = (verificationId: number, itemId: number, index: number) => {
    setFormByVerification((current: any) => {
      const verification = current[verificationId] || { notes: '', items: {} };
      const itemState = verification.items?.[itemId] || {};
      const allocations = Array.isArray(itemState.allocations) ? itemState.allocations : [];
      return {
        ...current,
        [verificationId]: {
          ...verification,
          items: {
            ...(verification.items || {}),
            [itemId]: {
              ...itemState,
              allocations: allocations.filter((_: any, allocationIndex: number) => allocationIndex !== index),
            },
          },
        },
      };
    });
  };

  const setVerificationItemMode = async (verificationId: number, item: any, mode: 'same_product' | 'decompose') => {
    const itemId = Number(item.id);
    const sourceProductId = Number(item.warehouse_product_id);
    await Promise.all([
      ensureProductBatches([sourceProductId]),
      ensureReturnTargets([sourceProductId]),
    ]);

    setFormByVerification((current: any) => {
      const verification = current[verificationId] || { notes: '', items: {} };
      const itemState = verification.items?.[itemId] || {};
      const sourceBatches = batchOptionsByProduct[sourceProductId] || [];
      const preferredBatch = sourceBatches.find((batch: any) => batch.is_active) || sourceBatches[0] || null;
      const currentAllocations = Array.isArray(itemState.allocations) ? itemState.allocations : [];
      const totalAllocated = currentAllocations.reduce((sum: number, allocation: any) => sum + Number(allocation.quantity || 0), 0);

      return {
        ...current,
        [verificationId]: {
          ...verification,
          items: {
            ...(verification.items || {}),
            [itemId]: {
              ...itemState,
              mode,
              restockQty: mode === 'same_product'
                ? Number(itemState.restockQty ?? (totalAllocated > 0 ? totalAllocated : (item.expected_qty || 0)))
                : Number(itemState.restockQty ?? (item.expected_qty || 0)),
              targetBatchId: mode === 'same_product'
                ? (itemState.targetBatchId || preferredBatch?.id || null)
                : itemState.targetBatchId,
              allocations: mode === 'decompose'
                ? (currentAllocations.length > 0 ? currentAllocations : makeDefaultAllocation())
                : currentAllocations,
            },
          },
        },
      };
    });
  };

  const handleComplete = async (row: any) => {
    const verificationId = Number(row.id);
    const form = formByVerification[verificationId] || { notes: '', items: {} };
    if (loadingContextByVerification[verificationId]) {
      setErrorByVerification((current) => ({
        ...current,
        [verificationId]: 'Tunggu kandidat produk dan batch selesai dimuat, lalu coba lagi.',
      }));
      return;
    }

    // Do not apply a previous draft to a refreshed queue until it has been reviewed again.
    if ((row.items || []).some((item: { id: number; expected_qty: number }) =>
      form.items?.[item.id]?.expectedQty !== Number(item.expected_qty))) {
      setErrorByVerification(current => ({ ...current, [verificationId]: 'Item RTS berubah. Muat ulang verifikasi.' }));
      return;
    }
    const submissionItems = buildVerificationSubmissionItems(row, form);
    const validationError = validateVerificationSubmission(row, submissionItems);
    if (validationError) {
      setErrorByVerification((current) => ({
        ...current,
        [verificationId]: validationError,
      }));
      return;
    }

    setSubmittingId(verificationId);
    setErrorByVerification((current) => ({ ...current, [verificationId]: '' }));
    try {
      const result = await completeWarehouseRTSVerification(verificationId, {
        notes: form.notes || '',
        items: submissionItems.map((item: any) => ({
          itemId: Number(item.itemId),
          expectedQty: item.expectedQty,
          mode: item.mode || 'same_product',
          restockQty: Number(item.restockQty || 0),
          targetBatchId: item.targetBatchId ? Number(item.targetBatchId) : null,
          notes: item.notes || '',
          allocations: (item.allocations || []).map((allocation: any) => ({
            targetProductId: Number(allocation.targetProductId || 0),
            quantity: Number(allocation.quantity || 0),
            targetBatchId: allocation.targetBatchId ? Number(allocation.targetBatchId) : null,
            notes: allocation.notes || item.allocationDefaultNotes || '',
          })),
        })),
      });
      if (!result?.success) {
        setErrorByVerification((current) => ({
          ...current,
          [verificationId]: result?.error || 'Gagal menyelesaikan verifikasi RTS.',
        }));
        return;
      }
      setExpandedId(null);
      queue.reload();
      onRefresh();
    } catch (e: any) {
      setErrorByVerification((current) => ({
        ...current,
        [verificationId]: e?.message || 'Gagal menyelesaikan verifikasi RTS.',
      }));
    } finally {
      setSubmittingId(null);
    }
  };

  const handleResyncVerification = async (row: any) => {
    const verificationId = Number(row.id);
    setSyncingVerificationId(verificationId);
    setErrorByVerification((current) => ({ ...current, [verificationId]: '' }));
    try {
      const result = await backfillSingleOrder(row.order_id);
      const stillBlocked = result.action === 'partial' || result.action === 'unchanged';
      if (stillBlocked) {
        setErrorByVerification((current) => ({
          ...current,
          [verificationId]: result.problem_detail || result.problem || 'RTS masih belum bisa dibentuk. Cek mapping produk / business lagi.',
        }));
      }
      queue.reload();
      onRefresh();
    } catch (e: any) {
      setErrorByVerification((current) => ({
        ...current,
        [verificationId]: e?.message || 'Gagal sync ulang RTS.',
      }));
    } finally {
      setSyncingVerificationId(null);
    }
  };

  const scopeLabel = (scope: string) => scope === 'pre_go_live' ? 'RTS Pra Go-Live' : 'RTS Pasca Go-Live';
  const statusTone = (status: string) => {
    if (status === 'completed') return { bg: 'var(--badge-green-bg)', color: 'var(--tone-emerald)', label: 'Selesai' };
    if (status === 'cancelled') return { bg: 'rgba(148,163,184,0.16)', color: 'var(--text-secondary)', label: 'Batal' };
    return { bg: 'var(--badge-yellow-bg)', color: 'var(--tone-amber)', label: 'Pending' };
  };
  const reviewSurface = 'var(--card)';
  const reviewSurface2 = 'var(--bg-deep)';
  const reviewSurface3 = 'var(--input-bg)';
  const reviewBorder = 'var(--border)';
  const reviewBorderSoft = 'var(--border)';
  const reviewTextPrimary = 'var(--text)';
  const reviewTextSecondary = 'var(--text-secondary)';
  const reviewTextMuted = 'var(--text-muted)';
  const reviewAccent = 'var(--accent)';
  const reviewAccentFill = 'var(--accent-solid)';
  const reviewAccentDim = 'var(--accent-subtle)';
  const reviewAccentGlow = 'color-mix(in srgb, var(--accent) 25%, transparent)';
  const reviewGreen = 'var(--green)';
  const reviewGreenDim = 'var(--green-subtle)';
  const reviewAmber = 'var(--yellow)';
  const reviewAmberDim = 'var(--yellow-subtle)';
  const reviewRed = 'var(--red)';
  const reviewRedDim = 'var(--red-subtle)';
  const reviewSans = '"DM Sans", system-ui, sans-serif';
  const reviewMono = '"DM Mono", monospace';
  const reviewInputStyle = {
    ...inputStyle,
    background: reviewSurface3,
    border: `1px solid ${reviewBorder}`,
    color: reviewTextPrimary,
    borderRadius: 6,
    padding: '8px 11px',
  };
  const reviewLabelStyle = {
    ...labelStyle,
    fontSize: 10.5,
    fontWeight: 500,
    color: reviewTextMuted,
    letterSpacing: '0.04em',
    textTransform: 'uppercase' as const,
  };
  return (
    <div style={{ width: '100%', fontFamily: reviewSans }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10, marginBottom: 12 }}>
        {[
          { label: 'Pending Verifikasi', value: summary ? String(summary.pendingCount) : '—', borderTop: reviewAmber },
          { label: 'Selesai Diverifikasi', value: summary ? String(summary.completedCount) : '—', borderTop: reviewGreen },
          { label: 'Qty Menunggu Cek', value: summary ? fmtCompact(summary.pendingQty) : '—', borderTop: reviewAccent },
        ].map((card) => (
          <div key={card.label} style={{ background: reviewSurface, border: `1px solid ${reviewBorder}`, borderTop: `2px solid ${card.borderTop}`, borderRadius: 8, padding: '14px 16px' }}>
            <div style={{ fontSize: 9.5, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: reviewTextMuted, marginBottom: 8 }}>
              {card.label}
            </div>
            <div style={{ fontFamily: reviewMono, fontSize: 26, fontWeight: 500, color: reviewTextPrimary }}>
              {card.value}
            </div>
          </div>
        ))}
      </div>

      <div style={{ marginBottom: 14, padding: '11px 14px', borderRadius: 8, border: `1px solid ${reviewBorder}`, background: reviewSurface, color: reviewTextSecondary, fontSize: 12, lineHeight: 1.6, display: 'flex', gap: 9, alignItems: 'flex-start' }}>
        <RtsBreakdownIcon color={reviewTextMuted} size={13} />
        Returned / RTS tidak lagi otomatis kembali ke stock. Jika barang masih utuh, tim gudang bisa balikan langsung ke produk FG. Jika tidak utuh, alokasikan manual ke sachet WIP, material, atau komponen lain yang benar-benar masih layak.
      </div>

      <div id="rts-filters" style={{ display: 'flex', gap: 8, marginBottom: 18, flexWrap: 'wrap', alignItems: 'center' }}>
        {[
          { key: 'pending', label: 'Pending' },
          { key: 'completed', label: 'Selesai' },
          { key: 'cancelled', label: 'Batal' },
          { key: 'all', label: 'Semua' },
        ].map((option) => (
          <button
            key={option.key}
            aria-pressed={statusFilter === option.key}
            onClick={() => queue.setStatusFilter(option.key)}
            style={{
              padding: '5px 13px',
              borderRadius: 20,
              border: `1px solid ${statusFilter === option.key ? reviewAccent : reviewBorder}`,
              background: statusFilter === option.key ? reviewAccentFill : reviewSurface2,
              color: statusFilter === option.key ? '#fff' : reviewTextSecondary,
              fontSize: 12,
              fontWeight: 500,
              cursor: 'pointer',
              transition: 'all .15s',
            }}
          >
            {option.label}
          </button>
        ))}
        <div style={{ flex: 1 }} />
        <input
          type="text"
          placeholder="Cari order / produk..."
          value={search}
          maxLength={200}
          aria-label="Cari order atau produk RTS"
          onChange={(e) => queue.setSearch(e.target.value)}
          style={{ ...reviewInputStyle, marginLeft: 'auto', width: 'min(100%, 210px)', borderRadius: 5, padding: '6px 11px', fontSize: 12.5 }}
        />
      </div>

      <RtsPagination {...queue} />
      {page === undefined ? (
        <div role="status">Memuat antrean RTS...</div>
      ) : page === null ? (
        <div role="alert">
          Gagal memuat antrean RTS. <button type="button" onClick={queue.retry}>Coba lagi</button>
        </div>
      ) : page.rows.length === 0 ? (
        <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12 }}>
          Tidak ada antrean RTS untuk filter yang dipilih.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {page.rows.map((row) => {
            const verificationId = Number(row.id);
            const isExpanded = expandedId === verificationId;
            const tone = statusTone(row.status);
            const form = formByVerification[verificationId] || { notes: '', items: {} };
            const isPending = row.status === 'pending';
            const itemCount = (row.items || []).length;

            return (
              <div key={verificationId} style={{ background: reviewSurface, border: `1px solid ${reviewBorder}`, borderRadius: 8, overflow: 'hidden' }}>
                <button
                  onClick={() => toggleExpanded(row)}
                  style={{ width: '100%', padding: '12px 16px', border: 'none', background: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap', borderBottom: `1px solid ${reviewBorderSoft}` }}
                >
                  <span style={{ fontFamily: reviewMono, fontSize: 13, fontWeight: 500, color: reviewTextPrimary, letterSpacing: '0.02em' }}>
                    {row.order_id}
                  </span>
                  {row.business_code && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 7px', borderRadius: 12, fontSize: 10, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', background: 'rgba(108,127,255,0.15)', color: 'var(--tone-indigo)' }}>
                      {row.business_code}
                    </span>
                  )}
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 7px', borderRadius: 12, fontSize: 10, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', background: tone.bg, color: toneText(tone.color) }}>
                    {tone.label}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '2px 7px', borderRadius: 12, fontSize: 10, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', background: reviewGreenDim, color: reviewGreen }}>
                    {scopeLabel(row.scope)}
                  </span>

                  <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <div style={{ background: reviewSurface2, border: `1px solid ${reviewBorder}`, borderRadius: 4, padding: '3px 8px', fontSize: 11.5, color: reviewTextSecondary }}>
                      <strong style={{ color: reviewTextPrimary, fontWeight: 600 }}>{itemCount}</strong> item
                    </div>
                    <div style={{ background: reviewSurface2, border: `1px solid ${reviewBorder}`, borderRadius: 4, padding: '3px 8px', fontSize: 11.5, color: reviewTextSecondary }}>
                      Qty total <strong style={{ color: reviewTextPrimary, fontWeight: 600 }}>{Number(row.expected_total_qty || 0).toLocaleString('id-ID')}</strong>
                    </div>
                    <span style={{ color: reviewTextMuted, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 3, transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform .18s ease' }}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polyline points="18 15 12 9 6 15" />
                      </svg>
                    </span>
                  </div>
                </button>
                <div style={{ padding: '5px 16px 9px', fontSize: 11.5, color: reviewTextMuted, borderBottom: `1px solid ${reviewBorderSoft}` }}>
                  Status: {(row.order_status || '-').toUpperCase()} · Triggered {fmtDateTime(row.triggered_at)}
                  {row.completed_at ? ` · Selesai ${fmtDateTime(row.completed_at)}` : ''}
                  {row.notes ? ` · ${row.notes}` : ''}
                </div>
                {isExpanded && (
                  <div>
                    {(row.items || []).length === 0 ? (
                      <div style={{ padding: '16px', color: reviewTextSecondary, fontSize: 12, lineHeight: 1.6 }}>
                        <div style={{ fontWeight: 700, color: reviewTextPrimary, marginBottom: 6 }}>
                          RTS ini sudah tertangkap, tetapi belum bisa dibentuk menjadi item verifikasi.
                        </div>
                        <div>
                          {row.notes || 'Benahi Item Mapping/business terlebih dulu, lalu refresh queue RTS atau tunggu event webhook berikutnya memicu re-sync.'}
                        </div>
                        {isPending && can('wh:mapping_sync') && (
                          <div style={{ marginTop: 12, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                            <button
                              onClick={() => handleResyncVerification(row)}
                              disabled={syncingVerificationId === verificationId}
                              style={{
                                padding: '7px 12px',
                                borderRadius: 6,
                                border: `1px solid ${reviewAccent}`,
                                background: syncingVerificationId === verificationId ? reviewAccentDim : 'transparent',
                                color: reviewAccent,
                                fontSize: 11.5,
                                fontWeight: 600,
                                cursor: syncingVerificationId === verificationId ? 'wait' : 'pointer',
                                opacity: syncingVerificationId === verificationId ? 0.7 : 1,
                              }}
                            >
                              {syncingVerificationId === verificationId ? 'Syncing...' : 'Sync Ulang RTS'}
                            </button>
                            <span style={{ fontSize: 11, color: reviewTextMuted }}>
                              Gunakan ini setelah mapping bundle / produk sudah dibetulkan.
                            </span>
                          </div>
                        )}
                        {!!errorByVerification[verificationId] && (
                          <div style={{ marginTop: 10, color: reviewRed, fontSize: 11.5 }}>
                            {errorByVerification[verificationId]}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div>
                        {(row.items || []).map((item: any, itemIndex: number) => {
                          const itemState = form.items?.[Number(item.id)] || {};
                          const mode = itemState.mode || item.return_mode || 'same_product';
                          const sourceProductId = Number(item.warehouse_product_id);
                          const batchOptions = batchOptionsByProduct[sourceProductId] || [];
                          const allocations = Array.isArray(itemState.allocations) ? itemState.allocations : [];
                          const expectedQty = Number(item.expected_qty || 0);
                          const totalAllocated = mode === 'decompose'
                            ? allocations.reduce((sum: number, allocation: any) => sum + Number(allocation.quantity || 0), 0)
                            : Number(itemState.restockQty ?? item.restock_qty ?? item.expected_qty ?? 0);
                          const damagedQty = Math.max(expectedQty - totalAllocated, 0);
                          const returnTargets = (returnTargetsBySourceProduct[sourceProductId] || [])
                            .filter((candidate: any) => isRtsDecomposeTargetCategory(candidate.category));
                          const allocationDefaultNotes = itemState.allocationDefaultNotes || '';

                          return (
                            <div key={item.id} style={{ padding: '14px 16px', borderBottom: itemIndex === itemCount - 1 && !isPending ? 'none' : `1px solid ${reviewBorderSoft}` }}>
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
                                      { key: 'same_product', label: 'Utuh -> Balik ke Produk Ini', icon: <RtsShieldIcon color={mode === 'same_product' ? '#fff' : reviewTextMuted} size={12} /> },
                                      { key: 'decompose', label: 'Bongkar / Custom Allocation', icon: <RtsBreakdownIcon color={mode === 'decompose' ? '#fff' : reviewTextMuted} size={12} /> },
                                    ].map((option) => (
                                      <button
                                        key={option.key}
                                        onClick={() => setVerificationItemMode(verificationId, item, option.key as any)}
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
                                            value={Number(itemState.restockQty ?? item.restock_qty ?? item.expected_qty ?? 0)}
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
                                        <label style={reviewLabelStyle}>Batch Tujuan FG</label>
                                        <select
                                          value={itemState.targetBatchId || ''}
                                          onChange={(e) => updateVerificationItem(verificationId, Number(item.id), { targetBatchId: e.target.value ? Number(e.target.value) : null })}
                                          style={{ ...reviewInputStyle, fontFamily: reviewMono, fontSize: 10.5, paddingRight: 22 }}
                                        >
                                          <option value="">-- Pilih Batch --</option>
                                          {batchOptions.map((batch: any) => (
                                            <option key={batch.id} value={batch.id}>
                                              {batch.batch_code} • qty {Number(batch.current_qty || 0).toLocaleString('id-ID')}
                                              {batch.expired_date ? ` • exp ${batch.expired_date}` : ''}
                                              {!batch.is_active ? ' • inactive' : ''}
                                            </option>
                                          ))}
                                        </select>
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
                                            {(allocations || []).map((allocation: any, allocationIndex: number) => {
                                              const allocationProductId = Number(allocation.targetProductId || 0);
                                              const allocationBatches = batchOptionsByProduct[allocationProductId] || [];
                                              return (
                                                <div key={`${item.id}-allocation-${allocationIndex}`} style={{ background: reviewSurface2, border: `1px solid ${reviewBorderSoft}`, borderRadius: 5, padding: 10 }}>
                                                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 80px', gap: 7, marginBottom: 7 }}>
                                                    <div>
                                                      <label style={reviewLabelStyle}>Produk Tujuan</label>
                                                      <select
                                                        value={allocation.targetProductId || ''}
                                                        onChange={(e) => updateAllocation(verificationId, item, allocationIndex, { targetProductId: e.target.value ? Number(e.target.value) : null, targetBatchId: null })}
                                                        style={{ ...reviewInputStyle, fontFamily: reviewMono, fontSize: 10.5, paddingRight: 22 }}
                                                      >
                                                        <option value="">-- Pilih Produk --</option>
                                                        {returnTargets.map((candidate: any) => (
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
                                                    <label style={reviewLabelStyle}>Batch Tujuan</label>
                                                    <select
                                                      value={allocation.targetBatchId || ''}
                                                      onChange={(e) => updateAllocation(verificationId, item, allocationIndex, { targetBatchId: e.target.value ? Number(e.target.value) : null })}
                                                      style={{ ...reviewInputStyle, fontFamily: reviewMono, fontSize: 10.5, paddingRight: 22 }}
                                                    >
                                                      <option value="">-- Pilih Batch --</option>
                                                      {allocationBatches.map((batch: any) => (
                                                        <option key={batch.id} value={batch.id}>
                                                          {batch.batch_code} • qty {Number(batch.current_qty || 0).toLocaleString('id-ID')}
                                                          {batch.expired_date ? ` • exp ${batch.expired_date}` : ''}
                                                          {!batch.is_active ? ' • inactive' : ''}
                                                        </option>
                                                      ))}
                                                    </select>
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
                                        value={itemState.notes || ''}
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

                                  {loadingContextByVerification[verificationId] && (
                                    <div style={{ marginTop: 10, fontSize: 11, color: reviewTextSecondary }}>Memuat kandidat produk & batch...</div>
                                  )}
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
                                        {(item.allocations || []).map((allocation: any, allocationIndex: number) => (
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
                        })}
                      </div>
                    )}

                    {isPending && (row.items || []).length > 0 && (
                      <div style={{ padding: '13px 16px', background: reviewSurface2, borderTop: `1px solid ${reviewBorderSoft}` }}>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12, alignItems: 'end' }}>
                          <div>
                            <label style={reviewLabelStyle}>Catatan Verifikasi Order</label>
                            <textarea
                              value={form.notes || ''}
                              onChange={(e) => updateVerificationNotes(verificationId, e.target.value)}
                              placeholder="Contoh: 10 utuh balik ke FG, 8 dibongkar ke WIP, 2 loss"
                              style={{ ...reviewInputStyle, minHeight: 54, resize: 'vertical', fontSize: 12, lineHeight: 1.5 }}
                            />
                            {!!errorByVerification[verificationId] && (
                              <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 8, background: reviewRedDim, color: 'var(--tone-red)', fontSize: 12 }}>
                                {errorByVerification[verificationId]}
                              </div>
                            )}
                          </div>

                          {!can('wh:stock_masuk') ? (
                            <div style={{ color: reviewTextSecondary, fontSize: 12, maxWidth: 220 }}>
                              Akun ini belum punya izin `stock masuk` untuk menyelesaikan verifikasi RTS.
                            </div>
                          ) : (
                            <button
                              onClick={() => handleComplete(row)}
                              disabled={submittingId === verificationId || loadingContextByVerification[verificationId]}
                              style={{ padding: '9px 20px', background: 'var(--green-solid)', border: 'none', borderRadius: 5, color: '#fff', fontSize: 13, fontWeight: 700, cursor: submittingId === verificationId || loadingContextByVerification[verificationId] ? 'wait' : 'pointer', opacity: submittingId === verificationId || loadingContextByVerification[verificationId] ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', justifySelf: 'end' }}
                            >
                              <RtsCheckIcon color="#fff" size={14} />
                              {loadingContextByVerification[verificationId] ? 'Memuat Batch...' : (submittingId === verificationId ? 'Menyimpan...' : 'Selesaikan Verifikasi RTS')}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {page && page.rows.length > 5 && <RtsPagination {...queue} />}
    </div>
  );
}

// ============================================================
// STOCK RECLASSIFICATION TAB
// ============================================================

function StockReclassTab({ data, onRefresh }: { data: any[]; onRefresh: () => void }) {
  const { can } = usePermissions();
  const [showModal, setShowModal] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [actioningId, setActioningId] = useState<number | null>(null);

  const filtered = useMemo(() => {
    if (statusFilter === 'all') return data;
    return data.filter(r => r.status === statusFilter);
  }, [data, statusFilter]);

  const requestedCount = data.filter(r => r.status === 'requested').length;
  const appliedCount = data.filter(r => r.status === 'applied').length;
  const rejectedCount = data.filter(r => r.status === 'rejected').length;

  const statusColor = (status: string) => {
    if (status === 'requested') return { bg: 'rgba(245,158,11,0.15)', fg: 'var(--tone-amber)', label: 'Menunggu Approval' };
    if (status === 'applied') return { bg: 'rgba(16,185,129,0.15)', fg: 'var(--tone-emerald)', label: 'Applied' };
    return { bg: 'rgba(239,68,68,0.15)', fg: 'var(--tone-red)', label: 'Rejected' };
  };

  const readinessSummary = (profile: any) => {
    if (!profile) return { brandReady: false, mappingReady: false };
    return {
      brandReady: Boolean(profile.brand_id),
      mappingReady: Number(profile.active_scalev_mapping_count || 0) > 0,
    };
  };

  const handleApprove = async (id: number) => {
    if (!confirm('Approve dan apply reklasifikasi stock ini sekarang?')) return;
    setActioningId(id);
    try {
      await approveStockReclassRequest(id);
      onRefresh();
    } catch (e: any) {
      alert('Gagal approve: ' + (e.message || 'Unknown error'));
    } finally {
      setActioningId(null);
    }
  };

  const handleReject = async (id: number) => {
    const reason = prompt('Alasan reject (opsional):', '');
    setActioningId(id);
    try {
      await rejectStockReclassRequest(id, reason || undefined);
      onRefresh();
    } catch (e: any) {
      alert('Gagal reject: ' + (e.message || 'Unknown error'));
    } finally {
      setActioningId(null);
    }
  };

  return (
    <>
      <div style={{ display: 'flex', gap: 12, marginBottom: 20, flexWrap: 'wrap' }}>
        <KPICard label="Pending" value={String(requestedCount)} color="#f59e0b" />
        <KPICard label="Applied" value={String(appliedCount)} color="var(--green)" />
        <KPICard label="Rejected" value={String(rejectedCount)} color="var(--red)" />
      </div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        {can('wh:reclass_request') && (
          <button
            onClick={() => setShowModal(true)}
            style={{ padding: '6px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: '#7c3aed', color: '#fff' }}
          >
            + Request Reklasifikasi
          </button>
        )}
        <div style={{ flex: 1 }} />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 13, outline: 'none' }}
        >
          <option value="all">Semua Status</option>
          <option value="requested">Pending</option>
          <option value="applied">Applied</option>
          <option value="rejected">Rejected</option>
        </select>
      </div>

      {showModal && (
        <StockReclassRequestModal
          onClose={() => setShowModal(false)}
          onSuccess={() => {
            setShowModal(false);
            onRefresh();
          }}
        />
      )}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {['No', 'Status', 'Dari', 'Ke', 'Qty', 'Batch', 'Readiness', 'Diminta Oleh', 'Waktu', 'Catatan', 'Aksi'].map(h => (
                <th key={h} style={{ padding: '8px 10px', textAlign: ['No', 'Qty'].includes(h) ? 'right' : 'left', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map((row, i) => {
              const badge = statusColor(row.status);
              const requester = row.requested_by_profile?.full_name || row.requested_by_profile?.email || '-';
              const decidedBy = row.status === 'applied'
                ? (row.approved_by_profile?.full_name || row.approved_by_profile?.email || '-')
                : row.status === 'rejected'
                  ? (row.rejected_by_profile?.full_name || row.rejected_by_profile?.email || '-')
                  : '-';
              const sourceReady = readinessSummary(row.source_operational_profile);
              const targetReady = readinessSummary(row.target_operational_profile);
              return (
                <tr key={row.id} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                  <td style={{ padding: '8px 10px', textAlign: 'right', color: 'var(--text-muted)', fontFamily: 'monospace' }}>{i + 1}</td>
                  <td style={{ padding: '8px 10px' }}>
                    <span style={{ padding: '3px 8px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: badge.bg, color: toneText(badge.fg) }}>{badge.label}</span>
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 220 }}>
                    <div style={{ fontWeight: 600, color: 'var(--text)' }}>{row.source_product_name_snapshot}</div>
                    <div style={{ fontSize: 11, color: 'var(--dim)' }}>{row.source_warehouse_snapshot} - {row.source_entity_snapshot} • {row.source_category_snapshot}</div>
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 220 }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 2 }}>
                      <div style={{ fontWeight: 600, color: 'var(--text)' }}>{row.target_product_name_snapshot}</div>
                      {row.target_product_auto_created && (
                        <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: 'rgba(139,92,246,0.18)', color: 'var(--tone-violet)' }}>
                          Auto-created
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--dim)' }}>{row.target_warehouse_snapshot} - {row.target_entity_snapshot} • {row.target_category_snapshot}</div>
                  </td>
                  <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700 }}>{Number(row.quantity || 0).toLocaleString('id-ID')}</td>
                  <td style={{ padding: '8px 10px', color: 'var(--text-secondary)' }}>{row.source_batch_code_snapshot || '-'}</td>
                  <td style={{ padding: '8px 10px', minWidth: 170 }}>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                      <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: sourceReady.brandReady ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: sourceReady.brandReady ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
                        Src Brand {sourceReady.brandReady ? 'OK' : 'Missing'}
                      </span>
                      <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: sourceReady.mappingReady ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: sourceReady.mappingReady ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
                        Src Map {sourceReady.mappingReady ? 'OK' : 'Missing'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: targetReady.brandReady ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: targetReady.brandReady ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
                        Tgt Brand {targetReady.brandReady ? 'OK' : 'Missing'}
                      </span>
                      <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: targetReady.mappingReady ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: targetReady.mappingReady ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
                        Tgt Map {targetReady.mappingReady ? 'OK' : 'Missing'}
                      </span>
                    </div>
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 180 }}>
                    <div style={{ color: 'var(--text)' }}>{requester}</div>
                    {row.status !== 'requested' && <div style={{ fontSize: 11, color: 'var(--dim)' }}>Diproses: {decidedBy}</div>}
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 150 }}>
                    <div style={{ color: 'var(--text)' }}>{fmtDateTime(row.requested_at)}</div>
                    {row.applied_at && <div style={{ fontSize: 11, color: 'var(--dim)' }}>Apply: {fmtDateTime(row.applied_at)}</div>}
                    {row.rejected_at && <div style={{ fontSize: 11, color: 'var(--dim)' }}>Reject: {fmtDateTime(row.rejected_at)}</div>}
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 220 }}>
                    <div style={{ color: 'var(--text)' }}>{row.reason}</div>
                    {row.notes && <div style={{ fontSize: 11, color: 'var(--dim)' }}>{row.notes}</div>}
                    {row.target_product_auto_created && <div style={{ fontSize: 11, color: 'var(--tone-violet)' }}>Identity target dibuat otomatis saat request.</div>}
                    {row.rejection_reason && <div style={{ fontSize: 11, color: 'var(--tone-red)' }}>Reject note: {row.rejection_reason}</div>}
                  </td>
                  <td style={{ padding: '8px 10px', minWidth: 160 }}>
                    {row.status === 'requested' && can('wh:reclass_approve') ? (
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          onClick={() => handleApprove(row.id)}
                          disabled={actioningId === row.id}
                          style={{ padding: '6px 10px', borderRadius: 6, border: 'none', background: 'var(--green-solid)', color: '#fff', cursor: 'pointer', fontSize: 11, fontWeight: 700, opacity: actioningId === row.id ? 0.7 : 1 }}
                        >
                          Approve
                        </button>
                        <button
                          onClick={() => handleReject(row.id)}
                          disabled={actioningId === row.id}
                          style={{ padding: '6px 10px', borderRadius: 6, border: 'none', background: 'var(--red-solid)', color: '#fff', cursor: 'pointer', fontSize: 11, fontWeight: 700, opacity: actioningId === row.id ? 0.7 : 1 }}
                        >
                          Reject
                        </button>
                      </div>
                    ) : row.ledger_reference_id ? (
                      <span style={{ fontSize: 11, color: 'var(--dim)' }}>{row.ledger_reference_id}</span>
                    ) : (
                      <span style={{ fontSize: 11, color: 'var(--dim)' }}>-</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr><td colSpan={11} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>Belum ada request reklasifikasi.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

function StockReclassRequestModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: () => void }) {
  const [products, setProducts] = useState<any[]>([]);
  const [stockRows, setStockRows] = useState<any[]>([]);
  const [operationalProfiles, setOperationalProfiles] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [sourceProductId, setSourceProductId] = useState('');
  const [sourceSearch, setSourceSearch] = useState('');
  const [sourceBatchId, setSourceBatchId] = useState('');
  const [targetCategory, setTargetCategory] = useState('');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const [prods, stock] = await Promise.all([
          getProducts({ activeOnly: true }),
          getStockBalance(),
        ]);
        setProducts(prods);
        setStockRows(stock);
        setOperationalProfiles(await getWarehouseProductOperationalProfiles());
      } catch (e: any) {
        setError(e.message || 'Gagal memuat master produk.');
      }
    })();
  }, []);

  useEffect(() => {
    if (!sourceProductId) {
      setBatches([]);
      setSourceBatchId('');
      return;
    }

    (async () => {
      try {
        const rows = await getBatches(Number(sourceProductId));
        setBatches(rows.filter((row: any) => Number(row.current_qty || 0) > 0));
      } catch {
        setBatches([]);
      }
    })();
  }, [sourceProductId]);

  const stockMap = useMemo(() => {
    const map = new Map<number, number>();
    stockRows.forEach((row: any) => map.set(Number(row.product_id), Number(row.current_stock || 0)));
    return map;
  }, [stockRows]);

  const sourceProduct = products.find((p: any) => String(p.id) === sourceProductId);
  const sourceOptions = useMemo(() => (
    products
      .filter((p: any) => Number(stockMap.get(Number(p.id)) || 0) > 0)
      .sort((left: any, right: any) => (
        String(left.warehouse || '').localeCompare(String(right.warehouse || ''), 'id')
        || String(left.entity || '').localeCompare(String(right.entity || ''), 'id')
        || compareReclassCategoryOption(left.category, right.category)
        || String(left.name || '').localeCompare(String(right.name || ''), 'id')
      ))
  ), [products, stockMap]);
  const filteredSourceOptions = useMemo(() => {
    const filtered = sourceOptions.filter((product: any) => matchesReclassProductSearch(product, sourceSearch));
    if (sourceProduct && !filtered.some((product: any) => Number(product.id) === Number(sourceProduct.id))) {
      return [sourceProduct, ...filtered];
    }
    return filtered;
  }, [sourceOptions, sourceSearch, sourceProduct]);
  const profileMap = useMemo(() => {
    const map = new Map<number, any>();
    operationalProfiles.forEach((row: any) => map.set(Number(row.product_id), row));
    return map;
  }, [operationalProfiles]);
  const allCategories = useMemo(() => {
    const set = new Set(DEFAULT_RECLASS_CATEGORIES);
    products.forEach((product: any) => {
      const category = String(product?.category || '').trim().toLowerCase();
      if (category) set.add(category);
    });
    return Array.from(set).sort(compareReclassCategoryOption);
  }, [products]);
  const targetCategoryOptions = useMemo(() => (
    sourceProduct
      ? allCategories.filter((category) => category !== String(sourceProduct.category || '').trim().toLowerCase())
      : []
  ), [allCategories, sourceProduct]);
  const targetProduct = useMemo(() => {
    if (!sourceProduct || !targetCategory) return null;
    return products.find((p: any) =>
      p.id !== sourceProduct.id &&
      p.name === sourceProduct.name &&
      p.category === targetCategory &&
      p.entity === sourceProduct.entity &&
      p.warehouse === sourceProduct.warehouse &&
      p.is_active !== false
    ) || null;
  }, [products, sourceProduct, targetCategory]);

  const selectedBatch = batches.find((batch: any) => String(batch.id) === sourceBatchId);
  const sourceStock = sourceProduct ? Number(stockMap.get(Number(sourceProduct.id)) || 0) : 0;
  const sourceProfile = sourceProduct ? profileMap.get(Number(sourceProduct.id)) : null;
  const targetProfile = targetProduct ? profileMap.get(Number(targetProduct.id)) : null;
  const willAutoCreateTarget = Boolean(sourceProduct && targetCategory && !targetProduct);

  useEffect(() => {
    if (!sourceProduct) {
      if (targetCategory) setTargetCategory('');
      return;
    }
    if (targetCategory && !targetCategoryOptions.includes(targetCategory)) {
      setTargetCategory('');
    }
  }, [sourceProduct, targetCategory, targetCategoryOptions]);

  const renderOperationalCard = (label: string, profile: any) => {
    if (!profile) return null;
    const hasBrand = Boolean(profile.brand_id);
    const mappingCount = Number(profile.active_scalev_mapping_count || 0);
    const mappingNames = Array.isArray(profile.active_scalev_product_names) ? profile.active_scalev_product_names : [];

    return (
      <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-deep)', marginBottom: 12 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>{label}</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
          <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: hasBrand ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: hasBrand ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
            Brand {hasBrand ? profile.brand_name || 'OK' : 'Missing'}
          </span>
          <span style={{ padding: '2px 6px', borderRadius: 999, fontSize: 10, fontWeight: 700, background: mappingCount > 0 ? 'rgba(16,185,129,0.15)' : 'rgba(239,68,68,0.15)', color: mappingCount > 0 ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
            Scalev Mapping {mappingCount > 0 ? `${mappingCount}x` : 'Missing'}
          </span>
        </div>
        <div style={{ fontSize: 11, color: 'var(--dim)' }}>
          {mappingCount > 0
            ? `Contoh mapping: ${mappingNames.slice(0, 3).join(', ')}${mappingNames.length > 3 ? '…' : ''}`
            : 'Belum ada nama produk Scalev yang terhubung ke identity ini.'}
        </div>
      </div>
    );
  };

  const handleSourceChange = (value: string) => {
    setSourceProductId(value);
    setSourceBatchId('');
    setTargetCategory('');
  };

  const handleSubmit = async () => {
    setError('');
    const qty = Number(quantity || 0);
    if (!sourceProductId) { setError('Pilih produk sumber.'); return; }
    if (!targetCategory) { setError('Pilih kategori tujuan.'); return; }
    if (qty <= 0) { setError('Quantity harus lebih besar dari 0.'); return; }
    if (!reason.trim()) { setError('Alasan reklasifikasi wajib diisi.'); return; }

    if (selectedBatch && qty > Number(selectedBatch.current_qty || 0)) {
      setError(`Qty melebihi stok batch ${selectedBatch.batch_code}.`);
      return;
    }
    if (!selectedBatch && qty > sourceStock) {
      setError('Qty melebihi saldo produk sumber.');
      return;
    }

    setSubmitting(true);
    try {
      await createStockReclassRequest({
        sourceProductId: Number(sourceProductId),
        sourceBatchId: sourceBatchId ? Number(sourceBatchId) : null,
        targetCategory,
        quantity: qty,
        reason: reason.trim(),
        notes: notes.trim() || undefined,
      });
      onSuccess();
    } catch (e: any) {
      setError(e.message || 'Gagal membuat request reklasifikasi.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 16, padding: 24, width: '100%', maxWidth: 560, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--tone-violet)' }}>Request Reklasifikasi Stock</h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--dim)', fontSize: 18, cursor: 'pointer', padding: 4 }}>&#10005;</button>
        </div>
        <div style={{ fontSize: 11, color: 'var(--dim)', marginBottom: 16 }}>Pindahkan stok antar kategori identity produk pada gudang dan entity yang sama. Produk sumber bisa dicari dari kategori apa pun, lalu dipindahkan ke kategori tujuan lain.</div>

        <div style={{ marginBottom: 14 }}>
          <label style={labelStyle}>Cari Produk Sumber</label>
          <input
            type="text"
            value={sourceSearch}
            onChange={(e) => setSourceSearch(e.target.value)}
            placeholder="Cari nama, SKU, kategori, gudang, atau entity"
            style={{ ...inputStyle, marginBottom: 8 }}
          />
          <label style={labelStyle}>Produk Sumber *</label>
          <select value={sourceProductId} onChange={(e) => handleSourceChange(e.target.value)} style={inputStyle}>
            <option value="">-- Pilih Produk Sumber --</option>
            {filteredSourceOptions.map((p: any) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.category}) [{p.warehouse}-{p.entity}] • saldo {Number(stockMap.get(Number(p.id)) || 0).toLocaleString('id-ID')}
              </option>
            ))}
          </select>
          <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 6 }}>
            {filteredSourceOptions.length > 0
              ? `${filteredSourceOptions.length.toLocaleString('id-ID')} produk siap dipilih untuk reklasifikasi.`
              : 'Tidak ada produk sumber yang cocok dengan pencarian ini.'}
          </div>
        </div>

        {sourceProduct && (
          <>
            {renderOperationalCard('Kesiapan Produk Sumber', sourceProfile)}
            <div style={{ marginBottom: 14 }}>
              <label style={labelStyle}>Batch Sumber (opsional)</label>
              <select value={sourceBatchId} onChange={(e) => setSourceBatchId(e.target.value)} style={inputStyle}>
                <option value="">-- Gunakan saldo produk / FIFO batch --</option>
                {batches.map((b: any) => (
                  <option key={b.id} value={b.id}>
                    {b.batch_code} • qty {Number(b.current_qty || 0).toLocaleString('id-ID')}{b.expired_date ? ` • exp ${b.expired_date}` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ marginBottom: 14 }}>
              <label style={labelStyle}>Kategori Tujuan *</label>
              <select value={targetCategory} onChange={(e) => setTargetCategory(e.target.value)} style={inputStyle}>
                <option value="">-- Pilih Kategori Tujuan --</option>
                {targetCategoryOptions.map((category) => (
                  <option key={category} value={category}>
                    {category.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>

            {targetCategory && (
              <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--bg-deep)', marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', marginBottom: 8 }}>Preview Target Reklasifikasi</div>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', marginBottom: 6 }}>
                  {sourceProduct.name} ({targetCategory}) [{sourceProduct.warehouse}-{sourceProduct.entity}]
                </div>
                <div style={{ fontSize: 11, color: 'var(--dim)' }}>
                  {targetProduct
                    ? 'Identity target sudah ada dan akan dipakai sebagai tujuan reklasifikasi.'
                    : 'Identity target belum ada. Sistem akan membuat counterpart baru dengan nama yang sama, gudang/entity yang sama, kategori tujuan, dan mapping Scalev kosong saat request dibuat.'}
                </div>
                {willAutoCreateTarget && (
                  <div style={{ fontSize: 11, color: 'var(--tone-violet)', marginTop: 6 }}>
                    Field utama seperti brand, vendor, unit, HPP, dan harga dasar akan diwariskan dari produk sumber agar jejak operasional tetap konsisten.
                  </div>
                )}
              </div>
            )}

            {targetProfile && renderOperationalCard('Kesiapan Produk Target', targetProfile)}

            <div style={{ marginBottom: 14 }}>
              <label style={labelStyle}>Quantity *</label>
              <input type="number" min="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} style={inputStyle} />
              <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 6 }}>
                Saldo sumber: {sourceBatchId && selectedBatch
                  ? `${Number(selectedBatch.current_qty || 0).toLocaleString('id-ID')} pada batch ${selectedBatch.batch_code}`
                  : `${sourceStock.toLocaleString('id-ID')} unit`}
              </div>
            </div>
          </>
        )}

        <div style={{ marginBottom: 14 }}>
          <label style={labelStyle}>Alasan *</label>
          <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Contoh: Salah kategori, perlu dipindahkan ke identity yang benar" style={inputStyle} />
        </div>

        <div style={{ marginBottom: 14 }}>
          <label style={labelStyle}>Catatan</label>
          <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Opsional" style={inputStyle} />
        </div>

        {error && <div style={{ padding: '8px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.1)', color: 'var(--tone-red)', fontSize: 12, marginBottom: 12 }}>{error}</div>}

        <button
          onClick={handleSubmit}
          disabled={submitting}
          style={{ width: '100%', padding: '10px 16px', borderRadius: 8, border: 'none', cursor: submitting ? 'wait' : 'pointer', fontSize: 13, fontWeight: 700, background: '#7c3aed', color: '#fff', opacity: submitting ? 0.7 : 1 }}
        >
          {submitting ? 'Mengirim Request...' : 'Kirim Request'}
        </button>
      </div>
    </div>
  );
}

// ============================================================
// DAILY SUMMARY TAB
// ============================================================
function DailySummaryTab({
  data,
  warehouseGoLive,
  alerts,
  totalAlertsCount,
  alertsOffset,
  alertsPageSize,
  alertsHasMore,
  alertsLoaded,
  alertsLoading,
  alertsError,
  onLoadAlerts,
  deductLog,
  deductLogLoaded,
  deductLogLoading,
  deductLogError,
  onLoadDeductLog,
  totalDeductedOrders,
  date,
  setDate,
  onRefresh,
}: {
  data: any[];
  warehouseGoLive: typeof DEFAULT_WAREHOUSE_GO_LIVE_STATE;
  alerts: any[];
  totalAlertsCount: number;
  alertsOffset: number;
  alertsPageSize: number;
  alertsHasMore: boolean;
  alertsLoaded: boolean;
  alertsLoading: boolean;
  alertsError: string;
  onLoadAlerts: (options?: { force?: boolean; offset?: number }) => Promise<void>;
  deductLog: any[];
  deductLogLoaded: boolean;
  deductLogLoading: boolean;
  deductLogError: string;
  onLoadDeductLog: (force?: boolean) => Promise<void>;
  totalDeductedOrders: number;
  date: string;
  setDate: (v: string) => void;
  onRefresh: () => void;
}) {
  const { can } = usePermissions();
  const isGoLiveDate = isWarehouseGoLiveDay(date, warehouseGoLive);
  const showOperationalMovementSummary = !shouldHideDailyMovementSummary(date, warehouseGoLive);
  const isPartialGoLiveSummary = showOperationalMovementSummary && isGoLiveDate;
  const guardrailActive = canUseWarehouseGuardrail(date, warehouseGoLive);
  const [entityFilter, setEntityFilter] = useState('all');
  const [syncingOrder, setSyncingOrder] = useState<string | null>(null);
  const [syncResults, setSyncResults] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [bulkRepairRunning, setBulkRepairRunning] = useState(false);
  const [bulkRepairResult, setBulkRepairResult] = useState<null | {
    date: string;
    checked: number;
    deducted: number;
    reversed: number;
    skipped: number;
  }>(null);
  const [bulkRepairError, setBulkRepairError] = useState('');
  const [showDeductLog, setShowDeductLog] = useState(false);

  const entities = useMemo(() => {
    const set = new Set<string>();
    data.forEach(r => set.add(r.entity));
    return Array.from(set).sort();
  }, [data]);

  const filtered = useMemo(() => {
    if (entityFilter === 'all') return data;
    return data.filter(r => r.entity === entityFilter);
  }, [data, entityFilter]);

  const totals = useMemo(() => {
    return filtered.reduce((acc, r) => ({
      total_in: acc.total_in + r.total_in,
      total_out: acc.total_out + r.total_out,
      total_adjust: acc.total_adjust + r.total_adjust,
      net_change: acc.net_change + r.net_change,
    }), { total_in: 0, total_out: 0, total_adjust: 0, net_change: 0 });
  }, [filtered]);

  const visibleAlertsStart = alerts.length > 0 ? alertsOffset + 1 : 0;
  const visibleAlertsEnd = alertsOffset + alerts.length;
  const queuePageStats = useMemo(() => {
    return alerts.reduce((acc, alert) => {
      acc.loaded += 1;
      if (alert.problem === 'unknown') acc.readyToRepair += 1;
      else if (alert.problem === 'no_product_mapping') acc.needsProductMapping += 1;
      else if (alert.problem === 'no_business_mapping') acc.needsBusinessMapping += 1;
      else if (alert.problem === 'no_order_lines') acc.needsOrderData += 1;
      return acc;
    }, {
      loaded: 0,
      readyToRepair: 0,
      needsProductMapping: 0,
      needsBusinessMapping: 0,
      needsOrderData: 0,
    });
  }, [alerts]);

  useEffect(() => {
    setBulkRepairResult(null);
    setBulkRepairError('');
  }, [date]);

  async function handleBulkRepair() {
    if (!can('wh:mapping_sync')) return;
    const confirmMessage = [
      `Repair deduction untuk semua order shipped/completed pada ${fullDateID(date)}?`,
      '',
      'Aksi ini tidak menghapus ledger lama.',
      'Sistem akan reconcile order satu per satu: reversal selisih lama lalu menulis deduction final yang benar bila perlu.',
    ].join('\n');
    if (typeof window !== 'undefined' && !window.confirm(confirmMessage)) return;

    setBulkRepairRunning(true);
    setBulkRepairError('');
    try {
      const response = await fetch('/api/warehouse-deduction-repair', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ date }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error || 'Gagal menjalankan repair deduction harian.');
      }
      const result = payload || {};
      setBulkRepairResult({
        date,
        checked: Number(result.checked || 0),
        deducted: Number(result.deducted || 0),
        reversed: Number(result.reversed || 0),
        skipped: Number(result.skipped || 0),
      });
      onRefresh();
      await onLoadAlerts({ force: true, offset: 0 });
      if (deductLogLoaded) await onLoadDeductLog(true);
    } catch (err: any) {
      const message = String(err?.message || '').trim();
      if (message === 'Load failed' || message === 'Failed to fetch') {
        setBulkRepairError('Gagal menghubungi server repair. Coba refresh preview lalu jalankan lagi; jika masih muncul, kemungkinan proses melebihi batas request lama dan perlu endpoint repair khusus.');
      } else {
        setBulkRepairError(message || 'Gagal menjalankan repair deduction harian.');
      }
    } finally {
      setBulkRepairRunning(false);
    }
  }

  return (
    <>
      {/* Controls */}
      <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
        <input type="date" value={date} onChange={e => { setDate(e.target.value); setSyncResults({}); }}
          style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', color: 'var(--text)', fontSize: 13 }} />
        <div style={{ flex: 1 }} />
        {!showOperationalMovementSummary ? (
          <span style={{ padding: '4px 10px', borderRadius: 999, border: '1px solid rgba(245,158,11,0.28)', background: 'rgba(245,158,11,0.08)', color: 'var(--tone-amber)', fontSize: 11, fontWeight: 700 }}>
            {isGoLiveDate ? 'Hari go-live warehouse' : 'Mode pra-go-live'}
          </span>
        ) : (
          <>
            <button onClick={() => setEntityFilter('all')}
              style={{ padding: '4px 12px', borderRadius: 6, border: `1px solid ${entityFilter === 'all' ? 'var(--accent)' : 'var(--border)'}`, background: entityFilter === 'all' ? 'var(--accent-solid)' : 'transparent', color: entityFilter === 'all' ? '#fff' : 'var(--dim)', fontSize: 11, cursor: 'pointer', fontWeight: 600 }}>
              Semua ({data.length})
            </button>
            {entities.map(e => (
              <button key={e} onClick={() => setEntityFilter(entityFilter === e ? 'all' : e)}
                style={{ padding: '4px 12px', borderRadius: 6, border: `1px solid ${entityFilter === e ? 'var(--accent)' : 'var(--border)'}`, background: entityFilter === e ? 'var(--accent-solid)' : 'transparent', color: entityFilter === e ? '#fff' : 'var(--dim)', fontSize: 11, cursor: 'pointer', fontWeight: 600 }}>
                {e} ({data.filter(r => r.entity === e).length})
              </button>
            ))}
          </>
        )}
      </div>

      {!showOperationalMovementSummary ? (
        <PreCutoffNotice
          title={isGoLiveDate ? 'Hari Stock Opname / Go-Live' : 'Shipment Pra-Go-Live'}
          body={isGoLiveDate
            ? `Tanggal ini adalah hari stock opname warehouse. Summary movement campuran disembunyikan agar hitungan pagi sebelum SO tidak tercampur shipment yang baru boleh aktif setelah ${warehouseGoLive.notBeforeLabel}. Deduction Summary di bawah tetap bisa dipakai untuk melihat shipment keluar.`
            : `Tanggal ini masih masuk era pra-go-live warehouse. Untuk menghindari kebingungan, halaman ini tidak menampilkan summary movement ledger campuran. Yang tetap dibuka adalah shipment keluar melalui Deduction Summary, sedangkan audit shipment/rekonsiliasi baru dianggap valid mulai ${warehouseGoLive.baselineLabel}.`}
        />
      ) : isPartialGoLiveSummary ? (
        <>
          <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(96,165,250,0.22)', background: 'rgba(96,165,250,0.08)', color: 'var(--tone-blue)', fontSize: 11, lineHeight: 1.55 }}>
            Summary movement untuk {fullDateID(date)} hanya menghitung ledger setelah go-live warehouse aktif pada {warehouseGoLive.notBeforeLabel}. Pergerakan sebelum cutoff tetap disembunyikan agar tidak mencampur baseline stock opname.
          </div>
          {filtered.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)', background: 'var(--card)', borderRadius: 12, border: '1px solid var(--border)' }}>
              Belum ada pergerakan barang setelah cutoff go-live pada {date}
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Produk', 'Entity', 'Kategori', 'IN', 'OUT', 'Adjust', 'Net'].map(h => (
                      <th key={h} style={{ padding: '8px 10px', textAlign: ['Produk', 'Entity', 'Kategori'].includes(h) ? 'left' : 'right', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(r => (
                    <tr key={r.product_id} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                      <td style={{ padding: '6px 10px', fontWeight: 500 }}>{r.product_name}</td>
                      <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11 }}>{r.entity}</td>
                      <td style={{ padding: '6px 10px' }}>
                        <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: `color-mix(in srgb, ${CATEGORY_COLORS[r.category] || '#94a3b8'} 12%, transparent)`, color: toneText(CATEGORY_COLORS[r.category] || 'var(--dim)') }}>
                          {r.category}
                        </span>
                      </td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: r.total_in > 0 ? 'var(--green)' : 'var(--text-muted)' }}>
                        {r.total_in > 0 ? `+${r.total_in.toLocaleString('id-ID')}` : '-'}
                      </td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: r.total_out < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                        {r.total_out < 0 ? r.total_out.toLocaleString('id-ID') : '-'}
                      </td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: r.total_adjust !== 0 ? 'var(--tone-violet)' : 'var(--text-muted)' }}>
                        {r.total_adjust !== 0 ? (r.total_adjust > 0 ? '+' : '') + r.total_adjust.toLocaleString('id-ID') : '-'}
                      </td>
                      <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: r.net_change > 0 ? 'var(--green)' : r.net_change < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                        {r.net_change > 0 ? '+' : ''}{r.net_change.toLocaleString('id-ID')}
                      </td>
                    </tr>
                  ))}
                  <tr style={{ borderTop: '2px solid var(--border)', background: 'var(--bg)' }}>
                    <td colSpan={3} style={{ padding: '8px 10px', fontWeight: 700, fontSize: 11 }}>TOTAL ({filtered.length} produk)</td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--green)' }}>
                      {totals.total_in > 0 ? `+${totals.total_in.toLocaleString('id-ID')}` : '-'}
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--tone-orange)' }}>
                      {totals.total_out < 0 ? totals.total_out.toLocaleString('id-ID') : '-'}
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--tone-violet)' }}>
                      {totals.total_adjust !== 0 ? (totals.total_adjust > 0 ? '+' : '') + totals.total_adjust.toLocaleString('id-ID') : '-'}
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: totals.net_change > 0 ? 'var(--green)' : totals.net_change < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                      {totals.net_change > 0 ? '+' : ''}{totals.net_change.toLocaleString('id-ID')}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : filtered.length === 0 ? (
        <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)', background: 'var(--card)', borderRadius: 12, border: '1px solid var(--border)' }}>
          Tidak ada pergerakan barang pada {date}
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)' }}>
                {['Produk', 'Entity', 'Kategori', 'IN', 'OUT', 'Adjust', 'Net'].map(h => (
                  <th key={h} style={{ padding: '8px 10px', textAlign: ['Produk', 'Entity', 'Kategori'].includes(h) ? 'left' : 'right', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map(r => (
                <tr key={r.product_id} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                  <td style={{ padding: '6px 10px', fontWeight: 500 }}>{r.product_name}</td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11 }}>{r.entity}</td>
                  <td style={{ padding: '6px 10px' }}>
                    <span style={{ padding: '2px 8px', borderRadius: 5, fontSize: 10, fontWeight: 700, background: `color-mix(in srgb, ${CATEGORY_COLORS[r.category] || '#94a3b8'} 12%, transparent)`, color: toneText(CATEGORY_COLORS[r.category] || 'var(--dim)') }}>
                      {r.category}
                    </span>
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: r.total_in > 0 ? 'var(--green)' : 'var(--text-muted)' }}>
                    {r.total_in > 0 ? `+${r.total_in.toLocaleString('id-ID')}` : '-'}
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: r.total_out < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                    {r.total_out < 0 ? r.total_out.toLocaleString('id-ID') : '-'}
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 600, color: r.total_adjust !== 0 ? 'var(--tone-violet)' : 'var(--text-muted)' }}>
                    {r.total_adjust !== 0 ? (r.total_adjust > 0 ? '+' : '') + r.total_adjust.toLocaleString('id-ID') : '-'}
                  </td>
                  <td style={{ padding: '6px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: r.net_change > 0 ? 'var(--green)' : r.net_change < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                    {r.net_change > 0 ? '+' : ''}{r.net_change.toLocaleString('id-ID')}
                  </td>
                </tr>
              ))}
              <tr style={{ borderTop: '2px solid var(--border)', background: 'var(--bg)' }}>
                <td colSpan={3} style={{ padding: '8px 10px', fontWeight: 700, fontSize: 11 }}>TOTAL ({filtered.length} produk)</td>
                <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--green)' }}>
                  {totals.total_in > 0 ? `+${totals.total_in.toLocaleString('id-ID')}` : '-'}
                </td>
                <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--tone-orange)' }}>
                  {totals.total_out < 0 ? totals.total_out.toLocaleString('id-ID') : '-'}
                </td>
                <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: 'var(--tone-violet)' }}>
                  {totals.total_adjust !== 0 ? (totals.total_adjust > 0 ? '+' : '') + totals.total_adjust.toLocaleString('id-ID') : '-'}
                </td>
                <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, color: totals.net_change > 0 ? 'var(--green)' : totals.net_change < 0 ? 'var(--tone-orange)' : 'var(--text-muted)' }}>
                  {totals.net_change > 0 ? '+' : ''}{totals.net_change.toLocaleString('id-ID')}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {guardrailActive && (
        <>
      {/* ── Deduction Guardrail ── */}
      <div style={{ marginTop: 20, background: 'var(--card)', border: `1px solid ${totalAlertsCount > 0 ? 'rgba(245,158,11,0.28)' : 'var(--border)'}`, borderRadius: 12, padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: totalAlertsCount > 0 ? 'var(--tone-amber)' : 'var(--green)' }}>
              Guardrail Deduction Harian
            </div>
            <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 2, maxWidth: 720 }}>
              Monitor ini membandingkan deduction ledger terhadap target canonical order shipped/completed pada tanggal terpilih. Jika mismatch, backlog akan muncul di sini sebelum tim menyadarinya dari stok minus.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              onClick={() => onLoadAlerts({ force: true, offset: 0 })}
              disabled={alertsLoading || bulkRepairRunning}
              style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: alertsLoading || bulkRepairRunning ? 'var(--dim)' : 'var(--accent)', fontSize: 11, cursor: alertsLoading || bulkRepairRunning ? 'wait' : 'pointer', fontWeight: 600 }}>
              {alertsLoading ? 'Memuat Queue...' : 'Refresh Guardrail'}
            </button>
            {can('wh:mapping_sync') && (
              <button
                onClick={handleBulkRepair}
                disabled={bulkRepairRunning}
                style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid rgba(245,158,11,0.32)', background: bulkRepairRunning ? 'transparent' : 'rgba(245,158,11,0.12)', color: bulkRepairRunning ? 'var(--dim)' : 'var(--tone-amber)', fontSize: 11, cursor: bulkRepairRunning ? 'wait' : 'pointer', fontWeight: 700 }}>
                {bulkRepairRunning ? 'Repair Berjalan...' : 'Repair Semua Order Tanggal Ini'}
              </button>
            )}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginTop: 14 }}>
          <KPICard
            label="Backlog Total"
            value={alertsLoaded ? totalAlertsCount.toLocaleString('id-ID') : alertsLoading ? '...' : '-'}
            color={totalAlertsCount > 0 ? '#f59e0b' : 'var(--green)'}
            sub={alertsLoaded ? `Tanggal ${fullDateID(date)}` : 'Queue sedang dimuat otomatis'}
          />
          <KPICard
            label="Siap Direpair"
            value={alertsLoaded ? queuePageStats.readyToRepair.toLocaleString('id-ID') : '-'}
            color="#60a5fa"
            sub={alertsLoaded ? 'Pada halaman queue aktif' : 'Menunggu queue'}
          />
          <KPICard
            label="Butuh Item Mapping"
            value={alertsLoaded ? (queuePageStats.needsProductMapping + queuePageStats.needsBusinessMapping).toLocaleString('id-ID') : '-'}
            color="#f59e0b"
            sub={alertsLoaded ? 'Produk/business mapping di page aktif' : 'Menunggu queue'}
          />
          <KPICard
            label="Butuh Data Order"
            value={alertsLoaded ? queuePageStats.needsOrderData.toLocaleString('id-ID') : '-'}
            color="#94a3b8"
            sub={alertsLoaded ? 'No lines / perlu re-sync order' : 'Menunggu queue'}
          />
        </div>

        {alertsLoaded && (
          <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 10, border: `1px solid ${totalAlertsCount > 0 ? 'rgba(245,158,11,0.24)' : 'rgba(16,185,129,0.24)'}`, background: totalAlertsCount > 0 ? 'rgba(245,158,11,0.08)' : 'rgba(16,185,129,0.08)', color: totalAlertsCount > 0 ? 'var(--tone-amber)' : 'var(--tone-green)', fontSize: 11, lineHeight: 1.5 }}>
            {totalAlertsCount > 0
              ? `Masih ada ${totalAlertsCount.toLocaleString('id-ID')} order yang deduction ledger-nya belum sama dengan target final. Breakdown kartu di atas mengikuti halaman queue aktif${alertsHasMore ? ' karena backlog lebih besar dari satu halaman' : ''}.`
              : 'Tidak ada mismatch deduction yang terdeteksi untuk tanggal ini. Jalur deduction dan ledger saat ini konsisten.'}
          </div>
        )}

        {!!bulkRepairError && (
          <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(239,68,68,0.25)', background: 'rgba(239,68,68,0.08)', color: 'var(--tone-red)', fontSize: 11 }}>
            {bulkRepairError}
          </div>
        )}

        {bulkRepairResult && (
          <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(96,165,250,0.22)', background: 'rgba(96,165,250,0.08)', color: 'var(--tone-blue)', fontSize: 11, lineHeight: 1.5 }}>
            {`Repair ${fullDateID(bulkRepairResult.date)} selesai. Dicek ${bulkRepairResult.checked.toLocaleString('id-ID')} order, menulis ${bulkRepairResult.deducted.toLocaleString('id-ID')} deduction baru, membuat ${bulkRepairResult.reversed.toLocaleString('id-ID')} reversal, dan melewati ${bulkRepairResult.skipped.toLocaleString('id-ID')} item yang masih butuh mapping/data order.`}
          </div>
        )}
      </div>

      {/* ── Deduction Alerts ── */}
      <div style={{ marginTop: 20, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: alertsLoaded ? 10 : 0 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--tone-amber)' }}>Order Belum Deduct</div>
            <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 2 }}>
              Queue ini dimuat per halaman agar tetap stabil saat shipment harian ribuan.
            </div>
            {alertsLoaded && (
              <div style={{ fontSize: 11, color: 'var(--dim)', marginTop: 6 }}>
                {totalAlertsCount > 0
                  ? `Menampilkan ${visibleAlertsStart}-${visibleAlertsEnd} dari ${totalAlertsCount} order bermasalah`
                  : 'Tidak ada order bermasalah untuk tanggal ini.'}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {alertsLoaded && totalAlertsCount > alertsPageSize && (
              <>
                <button
                  onClick={() => onLoadAlerts({ offset: Math.max(alertsOffset - alertsPageSize, 0) })}
                  disabled={alertsLoading || alertsOffset === 0}
                  style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: alertsLoading || alertsOffset === 0 ? 'var(--dim)' : 'var(--text)', fontSize: 11, cursor: alertsLoading || alertsOffset === 0 ? 'not-allowed' : 'pointer', fontWeight: 600 }}>
                  Sebelumnya
                </button>
                <button
                  onClick={() => onLoadAlerts({ offset: alertsOffset + alertsPageSize })}
                  disabled={alertsLoading || !alertsHasMore}
                  style={{ padding: '5px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: alertsLoading || !alertsHasMore ? 'var(--dim)' : 'var(--text)', fontSize: 11, cursor: alertsLoading || !alertsHasMore ? 'not-allowed' : 'pointer', fontWeight: 600 }}>
                  Berikutnya
                </button>
              </>
            )}
            <button
              onClick={() => onLoadAlerts({ force: true, offset: 0 })}
              disabled={alertsLoading}
              style={{ padding: '5px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: alertsLoading ? 'var(--dim)' : 'var(--accent)', fontSize: 11, cursor: alertsLoading ? 'wait' : 'pointer', fontWeight: 600 }}>
              {alertsLoading ? 'Memuat...' : alertsLoaded ? 'Refresh Halaman 1' : 'Muat Queue'}
            </button>
          </div>
        </div>

        {!!alertsError && (
          <div style={{ marginTop: 10, fontSize: 11, color: 'var(--tone-red)' }}>{alertsError}</div>
        )}

        {alertsLoaded && !alertsLoading && alerts.length === 0 && !alertsError && (
          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--dim)' }}>Tidak ada order bermasalah untuk tanggal ini.</div>
        )}

        {alertsLoaded && alerts.length > 0 && (
          <div style={{ overflowX: 'auto', marginTop: 10 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)' }}>
                  {['Order ID', 'Business', 'Produk', 'Masalah', 'Aksi'].map(h => (
                    <th key={h} style={{ padding: '6px 10px', textAlign: 'left', color: 'var(--dim)', fontWeight: 600, fontSize: 10, textTransform: 'uppercase' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {alerts.map(a => {
                  const result = syncResults[a.order_id];
                  if (result?.ok) return null;
                  const problemColors = {
                    no_business_mapping: { bg: 'var(--badge-red-bg)', color: 'var(--red)', label: 'No Mapping' },
                    no_product_mapping: { bg: 'var(--badge-yellow-bg)', color: 'var(--yellow)', label: 'Produk?' },
                    no_order_lines: { bg: 'rgba(148,163,184,0.18)', color: 'var(--dim)', label: 'No Lines' },
                    unknown: { bg: 'var(--accent-subtle)', color: 'var(--tone-indigo)', label: 'Belum Sync' },
                  };
                  const pc = problemColors[a.problem] || problemColors.unknown;
                  const canSyncThisOrder = a.problem === 'unknown' && can('wh:mapping_sync');
                  return (
                    <tr key={a.order_id} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                      <td style={{ padding: '6px 10px', fontFamily: 'monospace', fontSize: 11, fontWeight: 600 }}>{a.order_id}</td>
                      <td style={{ padding: '6px 10px', fontFamily: 'monospace', fontSize: 11 }}>{a.business_code}</td>
                      <td style={{ padding: '6px 10px', fontSize: 11, color: 'var(--text-secondary)', maxWidth: 200 }}>
                        {a.product_lines.map(p => `${p.product_name} x${p.quantity}`).join(', ')}
                      </td>
                      <td style={{ padding: '6px 10px' }}>
                        <span style={{ padding: '2px 8px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: pc.bg, color: toneText(pc.color) }}>{pc.label}</span>
                        <div style={{ fontSize: 10, color: 'var(--dim)', marginTop: 2 }}>{a.problem_detail}</div>
                      </td>
                      <td style={{ padding: '6px 10px' }}>
                        {result && !result.ok ? (
                          <span style={{ fontSize: 10, color: 'var(--red)' }}>{result.msg}</span>
                        ) : !can('wh:mapping_sync') ? (
                          <span style={{ fontSize: 10, color: 'var(--dim)' }}>Read only</span>
                        ) : !canSyncThisOrder ? (
                          a.problem === 'no_product_mapping' ? (
                            <a
                              href="/dashboard/warehouse-settings?tab=catalog-mapping"
                              style={{ fontSize: 10, color: 'var(--accent)', textDecoration: 'none', fontWeight: 600 }}
                            >
                              Benahi Item Mapping
                            </a>
                          ) : (
                            <span style={{ fontSize: 10, color: 'var(--dim)' }}>
                              {a.problem === 'no_business_mapping' ? 'Benahi mapping business' : 'Cek data order'}
                            </span>
                          )
                        ) : (
                          <button
                            onClick={async () => {
                              setSyncingOrder(a.order_id);
                              try {
                                const r = await backfillSingleOrder(a.order_id);
                                if (r.deducted > 0) {
                                  setSyncResults(prev => ({ ...prev, [a.order_id]: { ok: true, msg: `${r.deducted} dideduct` } }));
                                  onRefresh();
                                  await onLoadAlerts({ force: true, offset: alertsOffset });
                                } else {
                                  setSyncResults(prev => ({ ...prev, [a.order_id]: { ok: false, msg: r.message || `0 dideduct, ${r.skipped} dilewati` } }));
                                }
                              } catch (err: any) {
                                setSyncResults(prev => ({ ...prev, [a.order_id]: { ok: false, msg: err.message } }));
                              }
                              setSyncingOrder(null);
                            }}
                            disabled={syncingOrder === a.order_id}
                            style={{ padding: '3px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--accent)', fontSize: 11, cursor: syncingOrder === a.order_id ? 'wait' : 'pointer', fontWeight: 600, opacity: syncingOrder === a.order_id ? 0.5 : 1 }}>
                            {syncingOrder === a.order_id ? '...' : 'Sync'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
        </>
      )}

      {/* ── Deduction Summary (grouped by entity blocks) ── */}
      <div style={{ marginTop: 20 }}>
        {!showOperationalMovementSummary && (
          <div style={{ marginBottom: 10, padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(96,165,250,0.22)', background: 'rgba(96,165,250,0.08)', color: 'var(--tone-blue)', fontSize: 11, lineHeight: 1.55 }}>
            Untuk {isGoLiveDate ? 'hari go-live ini' : 'periode pra-go-live'}, yang ditampilkan di bawah hanya deduction shipment `OUT` per tanggal kirim. Koreksi sistem bertipe `Masuk` tidak dimasukkan ke ringkasan ini.
          </div>
        )}
        <button onClick={async () => {
          const next = !showDeductLog;
          setShowDeductLog(next);
          if (next && !deductLogLoaded && !deductLogLoading) {
            await onLoadDeductLog();
          }
        }}
          style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center', gap: 6, color: 'var(--dim)', fontSize: 12, fontWeight: 600 }}>
          <span style={{ transform: showDeductLog ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s', fontSize: 10 }}>&#9660;</span>
          {deductLogLoaded
            ? `Deduction Summary (${totalDeductedOrders} orders, ${deductLog.length} produk)`
            : 'Deduction Summary (muat saat dibuka)'}
        </button>
        {showDeductLog && deductLogLoading && (
          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--dim)' }}>Memuat deduction summary...</div>
        )}
        {showDeductLog && !!deductLogError && (
          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--tone-red)' }}>{deductLogError}</div>
        )}
        {showDeductLog && deductLogLoaded && deductLog.length > 0 && (() => {
          // Group by entity
          const byEntity = new Map<string, typeof deductLog>();
          deductLog.forEach(d => {
            if (!byEntity.has(d.entity)) byEntity.set(d.entity, []);
            byEntity.get(d.entity)!.push(d);
          });
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 10 }}>
              {Array.from(byEntity.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([entity, rows]) => {
                const totalQty = rows.reduce((s, r) => s + r.total_qty, 0);
                return (
                  <div key={entity} style={{ background: 'var(--bg)', borderRadius: 10, border: '1px solid var(--border)', overflow: 'hidden' }}>
                    <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--text)' }}>{entity}</span>
                      <span style={{ fontSize: 11, color: 'var(--dim)' }}>{rows.length} produk &middot; {totalQty.toLocaleString('id-ID')} unit</span>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
                        <thead>
                          <tr style={{ borderBottom: '1px solid var(--border)' }}>
                            {['Scalev Product', 'Warehouse Product', 'Business', 'Total Qty', 'Orders'].map(h => (
                              <th key={h} style={{ padding: '6px 10px', textAlign: ['Total Qty', 'Orders'].includes(h) ? 'right' : 'left', color: 'var(--dim)', fontWeight: 600, fontSize: 10, textTransform: 'uppercase' }}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((d, i) => (
                            <tr key={i} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                              <td style={{ padding: '5px 10px', fontSize: 11, color: 'var(--text-secondary)' }}>{d.scalev_product}</td>
                              <td style={{
                                padding: '5px 10px',
                                fontSize: 11,
                                fontWeight: 600,
                                color: deductionLabelsLookConsistent(d.scalev_product, d.warehouse_product) ? 'var(--text)' : 'var(--tone-amber)'
                              }}>{d.warehouse_product}</td>
                              <td style={{ padding: '5px 10px', fontFamily: 'monospace', fontSize: 10 }}>{d.business_codes}</td>
                              <td style={{ padding: '5px 10px', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, fontSize: 12 }}>{d.total_qty.toLocaleString('id-ID')}</td>
                              <td style={{ padding: '5px 10px', textAlign: 'right', fontFamily: 'monospace', color: 'var(--dim)', fontSize: 11 }}>{d.order_count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}
        {showDeductLog && deductLogLoaded && deductLog.length === 0 && !deductLogLoading && !deductLogError && (
          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--dim)' }}>Tidak ada deduction tercatat untuk tanggal ini.</div>
        )}
      </div>
    </>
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
