// @ts-nocheck
'use client';

import { useState, useEffect, useMemo } from 'react';
import {
  Bar,
  Cell,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useDateRange } from '@/lib/DateRangeContext';
import { getCached, setCache } from '@/lib/dashboard-cache';
import {
  getOverviewCm3HistoryData,
  getOverviewPageData,
} from '@/lib/overview-actions';
// Recharts removed — daily trend is now a table
import { useActiveBrands } from '@/lib/ActiveBrandsContext';
import { useSupabaseSessionReady } from '@/lib/useSupabaseSessionReady';
import { fmtCompact, fmtRupiah, shortDate, PRODUCT_COLORS, getBrandColor } from '@/lib/utils';
import CashFlowSection from '@/components/CashFlowSection';
import { useWorkspace } from '@/lib/WorkspaceContext';
import { usePermissions } from '@/lib/PermissionsContext';
import { toneText } from '@/lib/theme-tones';

// Daily trend color coding for margin
const marginColor = (v: number) => v >= 30 ? 'var(--green)' : v >= 0 ? 'var(--yellow)' : 'var(--red)';
const marginBg = (v: number) => v >= 30 ? 'var(--badge-green-bg)' : v >= 0 ? 'var(--badge-yellow-bg)' : 'var(--badge-red-bg)';

type MoneyValueProps = {
  value: number;
  variant?: 'exact' | 'compact' | 'responsive';
  className?: string;
};

function MoneyValue({ value, variant = 'responsive', className = '' }: MoneyValueProps) {
  const exact = fmtRupiah(value);
  const compact = `Rp ${fmtCompact(value)}`;

  return (
    <span
      className={`money-value money-value--${variant}${className ? ` ${className}` : ''}`}
      title={exact}
      aria-label={exact}
    >
      {variant === 'responsive' ? (
        <>
          <span className="money-value__compact" aria-hidden="true">{compact}</span>
          <span className="money-value__exact" aria-hidden="true">{exact}</span>
        </>
      ) : (
        <span aria-hidden="true">{variant === 'compact' ? compact : exact}</span>
      )}
    </span>
  );
}

function formatIsoDate(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getDaysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function shiftIsoDateByMonthsClamped(value: string, deltaMonths: number) {
  const [year, month, day] = value.split('-').map(Number);
  const totalMonths = year * 12 + (month - 1) + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthIndex = ((totalMonths % 12) + 12) % 12;
  const targetMonth = targetMonthIndex + 1;
  const targetDay = Math.min(day, getDaysInMonth(targetYear, targetMonth));
  return formatIsoDate(targetYear, targetMonth, targetDay);
}

function getDateKeysInRange(from: string, to: string) {
  if (!from || !to) return [];

  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  const keys: string[] = [];

  while (cursor <= end) {
    keys.push(formatIsoDate(
      cursor.getUTCFullYear(),
      cursor.getUTCMonth() + 1,
      cursor.getUTCDate()
    ));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return keys;
}

function buildOverheadPerDayLookup(rows: Array<{ year_month: string; amount: number | string }>) {
  const map: Record<string, number> = {};

  rows.forEach((row) => {
    if (!row?.year_month) return;

    const [year, month] = row.year_month.split('-').map(Number);
    const days = getDaysInMonth(year, month);
    const dailyAmount = Number(row.amount || 0) / days;

    for (let day = 1; day <= days; day++) {
      map[formatIsoDate(year, month, day)] = dailyAmount;
    }
  });

  return map;
}

export default function OverviewPage() {
  const { activeWorkspace } = useWorkspace();
  const { role, can } = usePermissions();
  const canViewOverview = can('tab:overview');
  const { dateRange, loading: dateLoading } = useDateRange();
  const { ready: authReady } = useSupabaseSessionReady();
  const [dailyData, setDailyData] = useState([]);
  const [overheadData, setOverheadData] = useState([]);
  const [shipmentData, setShipmentData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [prevDailyData, setPrevDailyData] = useState([]);
  const [prevOverheadData, setPrevOverheadData] = useState([]);
  const [adsData, setAdsData] = useState<any[]>([]);
  const [channelData, setChannelData] = useState<any[]>([]);
  const [shippingData, setShippingData] = useState<any[]>([]);
  const [prevAdsData, setPrevAdsData] = useState<any[]>([]);
  const [prevChannelData, setPrevChannelData] = useState<any[]>([]);
  const [prevShippingData, setPrevShippingData] = useState<any[]>([]);
  const [cm3HistoryData, setCm3HistoryData] = useState<any>(null);
  const [feeError, setFeeError] = useState('');
  const [prevFeeError, setPrevFeeError] = useState('');
  const [shippingError, setShippingError] = useState('');
  const [prevShippingError, setPrevShippingError] = useState('');
  const [shipmentError, setShipmentError] = useState('');
  const { activeBrands, loading: activeBrandsLoading, error: activeBrandsError, isActiveBrand } = useActiveBrands();
  const [showTren, setShowTren] = useState(true);
  const [showDetail, setShowDetail] = useState(false);
  const [showOlderTrendDays, setShowOlderTrendDays] = useState(false);
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 640);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  const Sparkline = ({ data, color = 'var(--accent)', height = 28, width = 72 }: { data: number[]; color?: string; height?: number; width?: number }) => {
    if (!data || data.length < 2) return null;
    const min = Math.min(...data);
    const max = Math.max(...data);
    const range = max - min || 1;
    const pts = data.map((v, i) => {
      const x = (i / (data.length - 1)) * width;
      const y = height - ((v - min) / range) * (height - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const lastY = height - ((data[data.length - 1] - min) / range) * (height - 4) - 2;
    const lastX = width;
    return (
      <svg width={width} height={height} style={{ opacity: 0.75, flexShrink: 0 }}>
        <polyline points={pts} fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={lastX} cy={lastY} r={2.5} fill={color} />
      </svg>
    );
  };

  function getPrevRange(from: string, to: string) {
    return {
      prevFrom: shiftIsoDateByMonthsClamped(from, -1),
      prevTo: shiftIsoDateByMonthsClamped(to, -1),
    };
  }

  const prevRange = useMemo(() => {
    if (!dateRange.from || !dateRange.to) return null;
    return getPrevRange(dateRange.from, dateRange.to);
  }, [dateRange.from, dateRange.to]);

  const rangeDates = useMemo(
    () => getDateKeysInRange(dateRange.from, dateRange.to),
    [dateRange.from, dateRange.to]
  );

  const prevRangeDates = useMemo(
    () => prevRange ? getDateKeysInRange(prevRange.prevFrom, prevRange.prevTo) : [],
    [prevRange]
  );

  const filteredDailyData = useMemo(
    () => dailyData.filter((row: any) => isActiveBrand(row.product)),
    [dailyData, isActiveBrand]
  );

  const filteredShipmentData = useMemo(
    () => shipmentData.filter((row: any) => isActiveBrand(row.product)),
    [shipmentData, isActiveBrand]
  );

  const filteredPrevDailyData = useMemo(
    () => prevDailyData.filter((row: any) => isActiveBrand(row.product)),
    [prevDailyData, isActiveBrand]
  );

  const filteredChannelData = useMemo(
    () => channelData.filter((row: any) => isActiveBrand(row.product)),
    [channelData, isActiveBrand]
  );

  const filteredShippingData = useMemo(
    () => shippingData.filter((row: any) => isActiveBrand(row.product)),
    [shippingData, isActiveBrand]
  );

  const filteredPrevChannelData = useMemo(
    () => prevChannelData.filter((row: any) => isActiveBrand(row.product)),
    [prevChannelData, isActiveBrand]
  );

  const filteredPrevShippingData = useMemo(
    () => prevShippingData.filter((row: any) => isActiveBrand(row.product)),
    [prevShippingData, isActiveBrand]
  );

  useEffect(() => {
    // Wait until auth has finished hydrating so server actions can read the same session cookies.
    if (!canViewOverview || dateLoading || activeBrandsLoading || !authReady || !dateRange.from || !dateRange.to || !prevRange) return;
    const { prevFrom, prevTo } = prevRange;
    const cacheExtra = `${activeWorkspace.id}|${prevFrom}|${prevTo}`;
    const cached = getCached<any>('overview_page_data_v8_workspace', dateRange.from, dateRange.to, cacheExtra);
    if (cached && !cached.shippingError && !cached.prevShippingError) {
      setCm3HistoryData(null);
      setDailyData(cached.daily || []);
      setShipmentData(cached.shipment || []);
      setOverheadData(cached.overhead || []);
      setPrevDailyData(cached.prevDaily || []);
      setPrevOverheadData(cached.prevOverhead || []);
      setAdsData(cached.ads || []);
      setChannelData(cached.channel || []);
      setShippingData(cached.shipping || []);
      setPrevAdsData(cached.prevAds || []);
      setPrevChannelData(cached.prevChannel || []);
      setPrevShippingData(cached.prevShipping || []);
      setFeeError(cached.feeError || '');
      setPrevFeeError(cached.prevFeeError || '');
      setShippingError(cached.shippingError || '');
      setPrevShippingError(cached.prevShippingError || '');
      setShipmentError(cached.shipmentError || '');
      setLoadError('');
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setFeeError('');
    setPrevFeeError('');
    setShippingError('');
    setPrevShippingError('');
    setShipmentError('');
    setCm3HistoryData(null);

    getOverviewPageData({
      from: dateRange.from,
      to: dateRange.to,
      prevFrom,
      prevTo,
    })
      .then((data) => {
        if (cancelled) return;
        if (!data.shipmentError && !data.shippingError && !data.prevShippingError) {
          setCache('overview_page_data_v8_workspace', dateRange.from, dateRange.to, data, cacheExtra);
        }
        setDailyData(data.daily || []);
        setShipmentData(data.shipment || []);
        setOverheadData(data.overhead || []);
        setPrevDailyData(data.prevDaily || []);
        setPrevOverheadData(data.prevOverhead || []);
        setAdsData(data.ads || []);
        setChannelData(data.channel || []);
        setShippingData(data.shipping || []);
        setPrevAdsData(data.prevAds || []);
        setPrevChannelData(data.prevChannel || []);
        setPrevShippingData(data.prevShipping || []);
        setFeeError(data.feeError || '');
        setPrevFeeError(data.prevFeeError || '');
        setShippingError(data.shippingError || '');
        setPrevShippingError(data.prevShippingError || '');
        setShipmentError(data.shipmentError || '');
        setLoadError('');
        setLoading(false);
      })
      .catch((e: any) => {
        if (cancelled) return;
        console.error('[Overview] page load error:', e);
        setLoadError(e?.message || 'Gagal memuat data Overview.');
        setDailyData([]);
        setShipmentData([]);
        setOverheadData([]);
        setPrevDailyData([]);
        setPrevOverheadData([]);
        setAdsData([]);
        setChannelData([]);
        setShippingData([]);
        setPrevAdsData([]);
        setPrevChannelData([]);
        setPrevShippingData([]);
        setCm3HistoryData(null);
        setFeeError('');
        setPrevFeeError('');
        setShippingError('');
        setPrevShippingError('');
        setShipmentError('');
        setLoading(false);
      });

    return () => { cancelled = true; };
  }, [activeWorkspace.id, canViewOverview, dateLoading, activeBrandsLoading, authReady, dateRange.from, dateRange.to, prevRange]);

  useEffect(() => {
    if (!canViewOverview || loading || !authReady || !dateRange.to) return;

    const cacheExtra = activeWorkspace.id;
    const cached = getCached<any>(
      'overview_cm3_history_v1_workspace',
      dateRange.to,
      dateRange.to,
      cacheExtra,
    );
    if (cached && !cached.error) {
      setCm3HistoryData(cached);
      return;
    }

    let cancelled = false;
    const loadHistory = () => {
      getOverviewCm3HistoryData({ to: dateRange.to })
        .then((data) => {
          if (cancelled) return;
          if (!data.error) {
            setCache(
              'overview_cm3_history_v1_workspace',
              dateRange.to,
              dateRange.to,
              data,
              cacheExtra,
            );
          }
          setCm3HistoryData(data);
        })
        .catch((error) => {
          if (!cancelled) {
            console.error('[Overview] CM3 history load error:', error);
          }
        });
    };

    const usesIdleCallback = 'requestIdleCallback' in window;
    const idleId = usesIdleCallback
      ? window.requestIdleCallback(loadHistory, { timeout: 1500 })
      : window.setTimeout(loadHistory, 0);

    return () => {
      cancelled = true;
      if (usesIdleCallback) {
        window.cancelIdleCallback(idleId);
      } else {
        window.clearTimeout(idleId);
      }
    };
  }, [activeWorkspace.id, authReady, canViewOverview, dateRange.to, loading]);

  // Build overhead per-day lookup: date (YYYY-MM-DD) → daily overhead amount
  const overheadPerDay = useMemo(() => {
    return buildOverheadPerDayLookup(overheadData);
  }, [overheadData]);

  const prevOverheadPerDay = useMemo(() => {
    return buildOverheadPerDayLookup(prevOverheadData);
  }, [prevOverheadData]);

  // Build shipment-per-day lookup
  const shipPerDay = useMemo(() => {
    const map: Record<string, number> = {};
    filteredShipmentData.forEach((r: any) => {
      map[r.date] = (map[r.date] || 0) + Number(r.order_count);
    });
    return map;
  }, [filteredShipmentData]);

  // Build per-day ads spend lookup (from daily_ads_spend — matches marketing page)
  const adsByDate = useMemo(() => {
    const map: Record<string, number> = {};
    adsData.forEach(d => { map[d.date] = (map[d.date] || 0) + Math.abs(Number(d.spent || 0)); });
    return map;
  }, [adsData]);

  // Build per-day MP fee lookup (from daily_channel_data — matches channels page)
  const mpByDate = useMemo(() => {
    const map: Record<string, number> = {};
    filteredChannelData.forEach(d => {
      map[d.date] = (map[d.date] || 0) + Math.abs(Number(d.mp_admin_cost) || 0);
    });
    return map;
  }, [filteredChannelData]);

  const shippingByDate = useMemo(() => {
    const map: Record<string, number> = {};
    filteredShippingData.forEach(d => {
      map[d.date] = (map[d.date] || 0) + Number(d.shipping_charge || 0);
    });
    return map;
  }, [filteredShippingData]);

  const kpi = useMemo(() => {
    // Build all dates in the selected range so days with only overhead/ads still appear
    const byDate: Record<string, { s:number; g:number }> = {};
    rangeDates.forEach((dateKey) => {
      byDate[dateKey] = { s: 0, g: 0 };
    });
    filteredDailyData.forEach(d => {
      if (!byDate[d.date]) return;
      byDate[d.date].s += Number(d.net_sales);
      byDate[d.date].g += Number(d.gross_profit);
    });
    const dates = rangeDates;
    const ts = dates.reduce((a,d) => a + byDate[d].s, 0);
    const tg = dates.reduce((a,d) => a + byDate[d].g, 0);
    const tCogs = ts - tg;
    // Explicit totals from dedicated tables
    const tAds = adsData.reduce((s, d) => s + Math.abs(Number(d.spent || 0)), 0);
    const tMp = filteredChannelData.reduce((s, d) => s + Math.abs(Number(d.mp_admin_cost) || 0), 0);
    const tShipping = filteredShippingData.reduce((s, d) => s + Number(d.shipping_charge || 0), 0);
    const ad = dates.filter(d => byDate[d].s > 0).length;
    const hasOverhead = overheadData.length > 0;
    const tOverheadRaw = dates.reduce((a, d) => a + (overheadPerDay[d] || 0), 0);
    const tCm2 = tg - tMp - tShipping;
    const tCm3 = tCm2 - tAds;
    const tNetProfit = tCm3 - tOverheadRaw;
    const npM = ts > 0 ? tNetProfit / ts * 100 : 0;
    const cm2M = ts > 0 ? tCm2 / ts * 100 : 0;
    const cm3M = ts > 0 ? tCm3 / ts * 100 : 0;
    const chart = dates.map(d => {
      const adsFee = adsByDate[d] || 0;
      const mpFee = mpByDate[d] || 0;
      const shippingFee = shippingByDate[d] || 0;
      const cogs = byDate[d].s - byDate[d].g;
      const overhead = overheadPerDay[d] || 0;
      const cm1 = byDate[d].g;
      const cm2 = cm1 - mpFee - shippingFee;
      const cm3 = cm2 - adsFee;
      const estNetProfit = cm3 - overhead;
      const gpM = byDate[d].s > 0 ? byDate[d].g / byDate[d].s * 100 : 0;
      const npMd = byDate[d].s > 0 ? estNetProfit / byDate[d].s * 100 : 0;
      return {
        date: shortDate(d),
        rawDate: d,
        shipment: shipPerDay[d] || 0,
        'Net Sales': byDate[d].s,
        'Gross Profit': byDate[d].g,
        'CM1': cm1,
        'CM2': cm2,
        'CM3': cm3,
        'COGS': cogs,
        'Mkt Fee': adsFee,
        'MP Fee': mpFee,
        'Shipping Fee': shippingFee,
        'Overhead': overhead,
        'Net Profit': estNetProfit,
        gpM, npM: npMd,
      };
    });
    const tShipment = chart.reduce((a,r) => a + r.shipment, 0);
    return { ts, tg, tCogs, tAds, tMp, tShipping, tCm2, tCm3, tOverhead: tOverheadRaw, tNetProfit, tShipment, npM, cm2M, cm3M, hasOverhead, ad, chart, gpM: ts>0?tg/ts*100:0, mR: ts>0?(tAds+tMp)/ts*100:0, avg: ad>0?ts/ad:0 };
  }, [filteredDailyData, adsData, filteredChannelData, filteredShippingData, overheadPerDay, overheadData, shipPerDay, rangeDates, adsByDate, mpByDate, shippingByDate]);

  // ── Previous month KPIs (for delta comparison) ──
  const prevKpi = useMemo(() => {
    if (filteredPrevDailyData.length === 0) return null;
    let ts = 0, tg = 0;
    filteredPrevDailyData.forEach(d => { ts += Number(d.net_sales); tg += Number(d.gross_profit); });
    const tAds = prevAdsData.reduce((s, d) => s + Math.abs(Number(d.spent || 0)), 0);
    const tMp = filteredPrevChannelData.reduce((s, d) => s + Math.abs(Number(d.mp_admin_cost) || 0), 0);
    const tShipping = filteredPrevShippingData.reduce((s, d) => s + Number(d.shipping_charge || 0), 0);
    const prevOH = prevRangeDates.reduce((sum, dateKey) => sum + (prevOverheadPerDay[dateKey] || 0), 0);
    const tCm2 = tg - tMp - tShipping;
    const tCm3 = tCm2 - tAds;
    const tNetProfit = tCm3 - prevOH;
    return { ts, tg, tAds, tMp, tShipping, tCm2, tCm3, tNetProfit, gpM: ts>0?tg/ts*100:0, cm2M: ts>0?tCm2/ts*100:0, cm3M: ts>0?tCm3/ts*100:0, npM: ts>0?tNetProfit/ts*100:0 };
  }, [filteredPrevDailyData, prevAdsData, filteredPrevChannelData, filteredPrevShippingData, prevRangeDates, prevOverheadPerDay]);

  const prevMonthLabel = useMemo(() => {
    if (!dateRange.from) return '';
    const fromDate = new Date(dateRange.from + 'T00:00:00');
    const prevMonth = new Date(fromDate.getFullYear(), fromDate.getMonth() - 1, 1);
    return prevMonth.toLocaleDateString('id-ID', { month: 'short', year: 'numeric' });
  }, [dateRange.from]);

  const cm3MonthlyTrend = useMemo(() => {
    if (!cm3HistoryData?.from || !cm3HistoryData?.to) return [];

    const monthly: Record<string, { revenue:number; grossProfit:number; ads:number; mp:number; shipping:number; overhead:number }> = {};
    const start = new Date(`${cm3HistoryData.from.slice(0, 7)}-01T00:00:00Z`);
    const endMonth = cm3HistoryData.to.slice(0, 7);
    const cursor = new Date(start);

    while (cursor.toISOString().slice(0, 7) <= endMonth) {
      monthly[cursor.toISOString().slice(0, 7)] = { revenue:0, grossProfit:0, ads:0, mp:0, shipping:0, overhead:0 };
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }

    (cm3HistoryData.daily || []).forEach((row: any) => {
      if (!isActiveBrand(row.product)) return;
      const bucket = monthly[String(row.date).slice(0, 7)];
      if (!bucket) return;
      bucket.revenue += Number(row.net_sales || 0);
      bucket.grossProfit += Number(row.gross_profit || 0);
    });
    (cm3HistoryData.ads || []).forEach((row: any) => {
      const bucket = monthly[String(row.date).slice(0, 7)];
      if (bucket) bucket.ads += Math.abs(Number(row.spent || 0));
    });
    (cm3HistoryData.channel || []).forEach((row: any) => {
      if (!isActiveBrand(row.product)) return;
      const bucket = monthly[String(row.date).slice(0, 7)];
      if (bucket) bucket.mp += Math.abs(Number(row.mp_admin_cost || 0));
    });
    (cm3HistoryData.shipping || []).forEach((row: any) => {
      if (!isActiveBrand(row.product)) return;
      const bucket = monthly[String(row.date).slice(0, 7)];
      if (bucket) bucket.shipping += Number(row.shipping_charge || 0);
    });
    (cm3HistoryData.overhead || []).forEach((row: any) => {
      const bucket = monthly[String(row.year_month)];
      if (!bucket) return;
      const [year, monthNumber] = String(row.year_month).split('-').map(Number);
      const fullMonthDays = getDaysInMonth(year, monthNumber);
      const coveredDays = String(row.year_month) === endMonth
        ? Math.min(Number(cm3HistoryData.to.slice(8, 10)), fullMonthDays)
        : fullMonthDays;
      bucket.overhead += Number(row.amount || 0) * coveredDays / fullMonthDays;
    });

    return Object.entries(monthly).map(([month, value]) => {
      const [year, monthNumber] = month.split('-').map(Number);
      const matchesActiveMonthlyKpi = month === endMonth
        && dateRange.from.slice(0, 7) === endMonth
        && dateRange.from.endsWith('-01');
      const calculatedCm3 = value.grossProfit - value.mp - value.shipping - value.ads;
      const cm3 = matchesActiveMonthlyKpi ? kpi.tCm3 : calculatedCm3;
      const revenue = matchesActiveMonthlyKpi ? kpi.ts : value.revenue;
      const overhead = matchesActiveMonthlyKpi ? kpi.tOverhead : value.overhead;
      const netProfit = matchesActiveMonthlyKpi ? kpi.tNetProfit : cm3 - overhead;
      const isPartial = month === endMonth && Number(cm3HistoryData.to.slice(8, 10)) < getDaysInMonth(year, monthNumber);
      return {
        month,
        label: new Date(Date.UTC(year, monthNumber - 1, 1)).toLocaleDateString('id-ID', { month:'short', year:'2-digit', timeZone:'UTC' }),
        cm3,
        margin: revenue > 0 ? cm3 / revenue * 100 : 0,
        overhead,
        netProfit,
        netProfitMargin: revenue > 0 ? netProfit / revenue * 100 : 0,
        revenue,
        isPartial,
        throughDay: isPartial ? Number(cm3HistoryData.to.slice(8, 10)) : null,
      };
    });
  }, [cm3HistoryData, dateRange.from, isActiveBrand, kpi.tCm3, kpi.tNetProfit, kpi.tOverhead, kpi.ts]);

  const productTable = useMemo(() => {
    const byP = {};
    filteredDailyData.forEach(d => {
      if (!byP[d.product]) byP[d.product] = { s:0, g:0, n:0, mp:0, mc:0 };
      byP[d.product].s += Number(d.net_sales);
      byP[d.product].g += Number(d.gross_profit);
      byP[d.product].n += Number(d.net_after_mkt);
      byP[d.product].mp += Math.abs(Number(d.mp_admin_cost) || 0);
      byP[d.product].mc += Math.abs(Number(d.mkt_cost) || 0);
    });
    return Object.entries(byP).filter(([,v]) => v.s > 0).sort((a,b) => b[1].s - a[1].s)
      .map(([p, v]) => {
        const cogs = v.s - v.g;
        const adsFee = v.mc - v.mp;
        return { sku: p, sales: v.s, cogs, gp: v.g, adsFee, mpFee: v.mp, nam: v.n, gmpR: v.s>0?v.n/v.s*100:0, mktR: v.s>0?v.mc/v.s*100:0, sp: kpi.ts>0?v.s/kpi.ts*100:0 };
      });
  }, [filteredDailyData, kpi.ts]);

  const hasPreFebData = dateRange.from < '2026-02-01';

  const supportsCashFlowOverview = useMemo(() => {
    if (!dateRange.from || !dateRange.to) return false;
    return dateRange.from.slice(0, 7) === dateRange.to.slice(0, 7) && dateRange.from.endsWith('-01');
  }, [dateRange.from, dateRange.to]);

  const cashFlowPeriodStart = useMemo(() => {
    if (!supportsCashFlowOverview || !dateRange.from) return null;
    const [y, m] = dateRange.from.split('-');
    return `${y}-${m}-01`;
  }, [dateRange.from, supportsCashFlowOverview]);

  const isOwnerOrAdmin = role === 'owner' || role === 'admin';

  const DeltaLine = ({ value, suffix, higherIsBetter, label: lbl }: { value: number; suffix?: string; higherIsBetter?: boolean; label?: string }) => (
    <div style={{ fontSize: 10, marginTop: 4, color: ((value > 0) === (higherIsBetter !== false)) ? 'var(--delta-up)' : 'var(--delta-down)' }}>
      {value > 0 ? '▲' : '▼'} {value >= 0 ? '+' : ''}{value.toFixed(1)}{suffix || '%'}{lbl ? ` ${lbl}` : ` vs ${prevMonthLabel}`}
    </div>
  );
  const pctOf = (value: number, base: number) => base > 0 ? `${(value / base * 100).toFixed(1)}%` : '—';
  const TrendValue = ({ value, base, color = 'var(--text)', muted = false, badge = false }: { value: number; base: number; color?: string; muted?: boolean; badge?: boolean }) => (
    <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11, color: toneText(color) }}>
      <div><MoneyValue value={value} variant="compact" /></div>
      <div style={{ fontSize:9, color: muted ? 'var(--text-muted)' : 'var(--dim)', marginTop:2 }}>
        {badge ? (
          <span style={{ padding:'1px 5px', borderRadius:4, fontWeight:700, background: marginBg(base > 0 ? value / base * 100 : 0), color: toneText(marginColor(base > 0 ? value / base * 100 : 0)) }}>
            {pctOf(value, base)}
          </span>
        ) : pctOf(value, base)}
      </div>
    </td>
  );
  const Cm3HistoryTooltip = ({ active, payload }: any) => {
    if (!active || !payload?.length) return null;
    const row = payload[0]?.payload;
    if (!row) return null;
    return (
      <div style={{ background:'var(--bg-deep)', border:'1px solid var(--border)', borderRadius:9, padding:'9px 11px', boxShadow:'var(--shadow)', minWidth:160 }}>
        <div style={{ fontSize:11, fontWeight:700, marginBottom:6 }}>{row.label}{row.isPartial ? ` · s.d. hari ${row.throughDay}` : ''}</div>
        <div style={{ display:'flex', justifyContent:'space-between', gap:16, fontSize:10, marginBottom:4 }}>
          <span style={{ color:'var(--dim)' }}>CM3</span>
          <span style={{ fontFamily:'monospace', color:row.cm3 >= 0 ? 'var(--tone-violet)' : 'var(--red)', fontWeight:700 }}>Rp {fmtCompact(row.cm3)}</span>
        </div>
        <div style={{ display:'flex', justifyContent:'space-between', gap:16, fontSize:10, marginBottom:4 }}>
          <span style={{ color:'var(--dim)' }}>CM3 margin</span>
          <span style={{ fontFamily:'monospace', color:'var(--tone-cyan)', fontWeight:700 }}>{row.margin.toFixed(1)}%</span>
        </div>
        <div style={{ borderTop:'1px solid var(--border)', margin:'6px 0' }} />
        <div style={{ display:'flex', justifyContent:'space-between', gap:16, fontSize:10, marginBottom:4 }}>
          <span style={{ color:'var(--dim)' }}>Overhead</span>
          <span style={{ fontFamily:'monospace', color:'var(--tone-violet)' }}>Rp {fmtCompact(row.overhead)}</span>
        </div>
        <div style={{ display:'flex', justifyContent:'space-between', gap:16, fontSize:10, marginBottom:4 }}>
          <span style={{ color:'var(--dim)' }}>After OH</span>
          <span style={{ fontFamily:'monospace', color:row.netProfit >= 0 ? 'var(--tone-violet)' : 'var(--red)', fontWeight:700 }}>Rp {fmtCompact(row.netProfit)}</span>
        </div>
        <div style={{ display:'flex', justifyContent:'space-between', gap:16, fontSize:10 }}>
          <span style={{ color:'var(--dim)' }}>After OH margin</span>
          <span style={{ fontFamily:'monospace', color:row.netProfit >= 0 ? 'var(--tone-violet)' : 'var(--red)', fontWeight:700 }}>{row.netProfitMargin.toFixed(1)}%</span>
        </div>
      </div>
    );
  };
  const KPI = ({ label, val, sub, color='var(--accent)', delta, delta2 }: { label: string; val: string; sub?: string; color?: string; delta?: { value: number; suffix?: string; higherIsBetter?: boolean; label?: string }; delta2?: { value: number; suffix?: string; higherIsBetter?: boolean; label?: string } }) => (
    <div style={{ background:'var(--card)', border:'1px solid var(--border)', borderRadius:12, padding:'16px 18px', position:'relative', overflow:'hidden' }}>
      <div style={{ position:'absolute', top:0, left:0, right:0, height:3, background:color }} />
      <div style={{ fontSize:11, color:'var(--dim)', textTransform:'uppercase', letterSpacing:'0.06em', marginBottom:6, fontWeight:600 }}>{label}</div>
      <div style={{ fontSize:20, fontWeight:700, fontFamily:'monospace', lineHeight:1.1 }}>{val}</div>
      {sub && <div style={{ fontSize:11, color:'var(--dim)', marginTop:4 }}>{sub}</div>}
      {delta && delta.value !== 0 && <DeltaLine {...delta} />}
      {delta2 && delta2.value !== 0 && <DeltaLine {...delta2} />}
    </div>
  );

  if (dateLoading || loading) {
    return (
      <div style={{ textAlign:'center', padding:60, color:'var(--dim)' }}>
        <div className="spinner" style={{ width:32, height:32, border:'3px solid var(--border)', borderTop:'3px solid var(--accent)', borderRadius:'50%', margin:'0 auto 12px' }} />
        <div>Memuat data...</div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div style={{ padding: 24 }}>
        <div style={{ background: 'rgba(127,29,29,0.15)', border: '1px solid #991b1b', borderRadius: 12, padding: 18, color: 'var(--tone-red)' }}>
          <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 6 }}>Overview Gagal Dimuat</div>
          <div style={{ fontSize: 13 }}>{loadError}</div>
        </div>
      </div>
    );
  }

  if (activeBrandsError) {
    return (
      <div style={{ padding: 24 }}>
        <div style={{ background: 'rgba(120,53,15,0.12)', border: '1px solid rgba(146,64,14,0.45)', borderRadius: 12, padding: 18, color: 'var(--tone-amber)' }}>
          <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 6 }}>Filter Brand Gagal Dimuat</div>
          <div style={{ fontSize: 13 }}>{activeBrandsError}</div>
        </div>
      </div>
    );
  }

  if (filteredDailyData.length === 0 && !loading) {
    return (
      <div className="fade-in">
        <h1 style={{ margin:'0 0 16px', fontSize:18, fontWeight:700 }}>Overview</h1>
        <div style={{ textAlign:'center', padding:60, color:'var(--dim)', background:'var(--card)', border:'1px solid var(--border)', borderRadius:12 }}>
          <div style={{ fontSize:48, marginBottom:16 }}>📊</div>
          <div style={{ fontSize:18, fontWeight:600, marginBottom:8 }}>Belum Ada Data untuk Periode Ini</div>
          <div style={{ fontSize:13 }}>Coba pilih rentang tanggal lain menggunakan filter di atas, atau upload data di halaman Admin.</div>
        </div>
      </div>
    );
  }

  return (
    <div className="fade-in overview-page">
      <h1 className="overview-title" style={{ margin:'0 0 16px', fontSize:18, fontWeight:700 }}>Overview</h1>

      {feeError && (
        <div style={{ background:'rgba(120,53,15,0.12)', border:'1px solid rgba(146,64,14,0.45)', borderRadius:8, padding:'10px 14px', marginBottom:12, fontSize:12, color:'var(--tone-amber)' }}>
          Data biaya marketing gagal dimuat penuh: {feeError}
        </div>
      )}
      {shipmentError && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(146,64,14,0.45)', background: 'rgba(120,53,15,0.12)', color: 'var(--tone-amber)', fontSize: 12 }}>
          Data shipment sementara tidak tersedia. KPI finansial lainnya tetap ditampilkan.
        </div>
      )}

      {/* ── KPI Cards ── */}
      {(() => {
        const cm2Color = kpi.tCm2 >= 0 ? '#0ea5e9' : 'var(--red)';
        const cm3Color = kpi.tCm3 >= 0 ? '#8b5cf6' : 'var(--red)';
        const Card = ({ label, value, sub, color, deltaVal, marginDelta, marginLabel, lowerBetter }: any) => {
          const hasD = deltaVal != null && !isNaN(deltaVal);
          const hasMarginDelta = marginDelta != null && !isNaN(marginDelta);
          return (
            <div className="overview-kpi-card" style={{ background:'var(--card)', border:'1px solid var(--border)', borderRadius:10, padding:'12px 14px', position:'relative', overflow:'hidden' }}>
              <div style={{ position:'absolute', top:0, left:0, right:0, height:2, background:color }} />
              <div style={{ fontSize:10, color:'var(--dim)', textTransform:'uppercase', letterSpacing:'0.05em', fontWeight:600, marginBottom:5, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{label}</div>
              <div style={{ fontSize:16, fontWeight:700, fontFamily:'monospace', lineHeight:1.2, color: toneText(color) }}>{value}</div>
              {sub && <div style={{ fontSize:10, color:'var(--dim)', marginTop:3, lineHeight:1.3 }}>{sub}</div>}
              {hasD && (
                <div style={{ fontSize:9, marginTop:3, color: deltaVal === 0 ? 'var(--dim)' : ((deltaVal>0) === !lowerBetter) ? 'var(--delta-up)' : 'var(--delta-down)' }}>
                  {deltaVal>0?'▲':deltaVal<0?'▼':'•'} {deltaVal>0?'+':''}{deltaVal.toFixed(1)}% vs {prevMonthLabel}
                </div>
              )}
              {hasMarginDelta && (
                <div style={{ fontSize:9, marginTop:3, color: marginDelta === 0 ? 'var(--dim)' : marginDelta > 0 ? 'var(--delta-up)' : 'var(--delta-down)' }}>
                  {marginDelta>0?'▲':marginDelta<0?'▼':'•'} {marginDelta>0?'+':''}{marginDelta.toFixed(1)}pp {marginLabel} vs {prevMonthLabel}
                </div>
              )}
            </div>
          );
        };
        const dNs  = prevKpi?.ts > 0 ? (kpi.ts - prevKpi.ts) / prevKpi.ts * 100 : null;
        const dCm1 = prevKpi?.tg > 0 ? (kpi.tg - prevKpi.tg) / prevKpi.tg * 100 : null;
        const dCm2 = !feeError && !prevFeeError && !shippingError && !prevShippingError && prevKpi?.tCm2 ? (kpi.tCm2 - prevKpi.tCm2) / Math.abs(prevKpi.tCm2) * 100 : null;
        const dCm3 = !feeError && !prevFeeError && !shippingError && !prevShippingError && prevKpi?.tCm3 ? (kpi.tCm3 - prevKpi.tCm3) / Math.abs(prevKpi.tCm3) * 100 : null;
        const dCm1Margin = prevKpi?.ts > 0 ? kpi.gpM - prevKpi.gpM : null;
        const dCm2Margin = !feeError && !prevFeeError && !shippingError && !prevShippingError && prevKpi?.ts > 0 ? kpi.cm2M - prevKpi.cm2M : null;
        const dCm3Margin = !feeError && !prevFeeError && !shippingError && !prevShippingError && prevKpi?.ts > 0 ? kpi.cm3M - prevKpi.cm3M : null;
        const dMkt = !feeError && !prevFeeError && prevKpi?.tAds > 0 ? (kpi.tAds - prevKpi.tAds) / prevKpi.tAds * 100 : null;
        const dAfterOh = !feeError && !prevFeeError && !shippingError && !prevShippingError && kpi.hasOverhead && prevOverheadData.length > 0 && prevKpi?.tNetProfit
          ? (kpi.tNetProfit - prevKpi.tNetProfit) / Math.abs(prevKpi.tNetProfit) * 100
          : null;
        const dAfterOhMargin = !feeError && !prevFeeError && !shippingError && !prevShippingError && kpi.hasOverhead && prevOverheadData.length > 0 && prevKpi?.ts > 0
          ? kpi.npM - prevKpi.npM
          : null;
        const cogsPct = kpi.ts > 0 ? (kpi.tCogs / kpi.ts * 100).toFixed(1) : '0.0';
        const channelLogisticsPct = kpi.ts > 0 ? ((kpi.tMp + kpi.tShipping) / kpi.ts * 100).toFixed(1) : '0.0';
        const mktPct = kpi.ts > 0 ? (kpi.tAds / kpi.ts * 100).toFixed(1) : '0.0';
        const cm2Unavailable = Boolean(feeError || shippingError);
        const cm3Unavailable = Boolean(feeError || shippingError);
        const mktUnavailable = Boolean(feeError);
        const afterOhUnavailable = cm3Unavailable || !kpi.hasOverhead;
        return (
          <div className="overview-kpi-grid" style={{ display:'grid', gap:10, marginBottom:16 }}>
            <Card label="Net Sales" value={`Rp ${fmtCompact(kpi.ts)}`} sub={`Avg Rp ${fmtCompact(kpi.avg)}/hari · ${shipmentError ? 'Shipment tidak tersedia' : `${kpi.tShipment.toLocaleString('id-ID')} shipment`}`} color="var(--accent)" deltaVal={dNs} />
            <Card label={`CM1 · ${kpi.gpM.toFixed(1)}%`} value={`Rp ${fmtCompact(kpi.tg)}`} sub={`Gross profit · COGS ${cogsPct}%`} color="var(--green)" deltaVal={dCm1} marginDelta={dCm1Margin} marginLabel="CM1%" />
            <Card label={`CM2 · ${kpi.cm2M.toFixed(1)}%`} value={cm2Unavailable ? '—' : `Rp ${fmtCompact(kpi.tCm2)}`} sub={cm2Unavailable ? 'MP / shipping data belum lengkap' : `MP + shipping ${channelLogisticsPct}%`} color={cm2Color} deltaVal={cm2Unavailable ? null : dCm2} marginDelta={cm2Unavailable ? null : dCm2Margin} marginLabel="CM2%" />
            <Card label={`CM3 · ${kpi.cm3M.toFixed(1)}%`} value={cm3Unavailable ? '—' : `Rp ${fmtCompact(kpi.tCm3)}`} sub={cm3Unavailable ? 'Marketing/channel data belum lengkap' : 'Setelah biaya marketing'} color={cm3Color} deltaVal={cm3Unavailable ? null : dCm3} marginDelta={cm3Unavailable ? null : dCm3Margin} marginLabel="CM3%" />
            <Card label={`Marketing Fee · ${mktPct}%`} value={mktUnavailable ? '—' : `Rp ${fmtCompact(kpi.tAds)}`} sub={mktUnavailable ? 'Data marketing belum lengkap' : 'Biaya marketing terhadap net sales'} color="var(--yellow)" deltaVal={mktUnavailable ? null : dMkt} lowerBetter />
            <Card label={`After OH · ${kpi.npM.toFixed(1)}%`} value={afterOhUnavailable ? '—' : `Rp ${fmtCompact(kpi.tNetProfit)}`} sub={afterOhUnavailable ? (cm3Unavailable ? 'Marketing/channel data belum lengkap' : 'Data overhead belum tersedia') : `CM3 − overhead Rp ${fmtCompact(kpi.tOverhead)}`} color={afterOhUnavailable ? 'var(--dim)' : (kpi.tNetProfit >= 0 ? 'var(--green)' : 'var(--red)')} deltaVal={afterOhUnavailable ? null : dAfterOh} marginDelta={afterOhUnavailable ? null : dAfterOhMargin} marginLabel="After OH%" />
          </div>
        );
      })()}

      {/* ── Cash Flow Status (owner/admin) ── */}
      {isOwnerOrAdmin && cashFlowPeriodStart && (
        <CashFlowSection netSales={kpi.ts} periodStart={cashFlowPeriodStart} />
      )}
      {isOwnerOrAdmin && !cashFlowPeriodStart && (
        <div style={{ background:'rgba(120,53,15,0.12)', border:'1px solid rgba(146,64,14,0.45)', borderRadius:8, padding:'10px 14px', marginBottom:16, fontSize:12, color:'var(--tone-amber)' }}>
          Cash Flow Status hanya ditampilkan untuk rentang 1 bulan yang dimulai dari tanggal 1.
        </div>
      )}

      {hasPreFebData && (
        <div style={{ background:'rgba(99,102,241,0.1)', border:'1px solid rgba(99,102,241,0.35)', borderRadius:8, padding:'10px 14px', marginBottom:16, fontSize:11, color:'var(--tone-indigo)', display:'flex', alignItems:'center', gap:8 }}>
          <span style={{ fontSize:16 }}>ℹ️</span>
          <span>Data sebelum Feb 2026 tidak termasuk biaya admin marketplace (MP Fee).</span>
        </div>
      )}

      {kpi.chart.length > 0 && (
        <div className="overview-trend-section" style={{ background:'var(--card)', border:'1px solid var(--border)', borderRadius:12, padding:16, marginBottom:20 }}>
          <div className="overview-section-heading" style={{ marginBottom: showTren ? 12 : 0, display:'flex', alignItems:'center', gap:10 }}>
            <button
              type="button"
              onClick={() => setShowTren(v => !v)}
              aria-expanded={showTren}
              aria-controls="overview-daily-trend"
              style={{ display:'flex', alignItems:'center', gap:10, border:'none', background:'transparent', color:'var(--text)', padding:0, cursor:'pointer', fontSize:15, fontWeight:700 }}
            >
              <span aria-hidden="true" style={{ transition:'transform 0.2s', display:'inline-block', transform: showTren ? 'rotate(90deg)' : 'rotate(0deg)', fontSize:10, color:'var(--dim)' }}>&#9654;</span>
              Tren Harian
            </button>
            {showTren && (
              <button type="button" onClick={() => setShowDetail(v => !v)} aria-expanded={showDetail} aria-controls="overview-daily-trend-table" style={{ background:'none', border:'1px solid var(--border)', borderRadius:6, padding:'5px 10px', cursor:'pointer', fontSize:10, color: showDetail ? 'var(--tone-violet)' : 'var(--dim)', display:'flex', alignItems:'center', gap:4 }}>
                <span aria-hidden="true" style={{ transition:'transform 0.2s', display:'inline-block', transform: showDetail ? 'rotate(90deg)' : 'rotate(0deg)', fontSize:8 }}>&#9654;</span>
                Detail
              </button>
            )}
          </div>
          {showTren && <><div className="table-scroll-hint">Geser tabel untuk melihat metrik lainnya.</div><div id="overview-daily-trend" className="overview-table-scroll" tabIndex={0} aria-label="Tabel tren harian, dapat digeser secara horizontal" style={{ overflowX:'auto' }}><table id="overview-daily-trend-table" style={{ width:'100%', borderCollapse:'collapse', fontSize:12, minWidth: showDetail ? 1160 : 560 }}>
            <thead>
              <tr style={{ borderBottom:'2px solid var(--border)' }}>
                <th style={{ padding:'8px 10px', textAlign:'left', color:'var(--dim)', fontWeight:600, fontSize:10, textTransform:'uppercase', position:'sticky', left:0, background:'var(--card)', zIndex:1 }}>Tanggal</th>
                <th style={{ padding:'8px 10px', textAlign:'right', color:'var(--dim)', fontWeight:600, fontSize:10, textTransform:'uppercase' }}>Shipment</th>
                <th style={{ padding:'8px 10px', textAlign:'right', color:'var(--accent)', fontWeight:600, fontSize:10, textTransform:'uppercase' }}>Net Sales</th>
                <th style={{ padding:'8px 10px', textAlign:'right', color:'var(--dim)', fontWeight:600, fontSize:10, textTransform:'uppercase' }}>COGS</th>
                <th style={{ padding:'8px 10px', textAlign:'right', color:'var(--green)', fontWeight:600, fontSize:10, textTransform:'uppercase' }}>CM1</th>
                <th style={{ padding:'8px 10px', textAlign:'right', color:'var(--tone-violet)', fontWeight:600, fontSize:10, textTransform:'uppercase' }}>MP Fee</th>
                <th style={{ padding:'8px 10px', textAlign:'right', color:'var(--tone-sky)', fontWeight:600, fontSize:10, textTransform:'uppercase' }}>Shipping</th>
                <th style={{ padding:'8px 10px', textAlign:'right', color:'var(--tone-sky)', fontWeight:600, fontSize:10, textTransform:'uppercase' }}>CM2</th>
                <th style={{ padding:'8px 10px', textAlign:'right', color:'var(--yellow)', fontWeight:600, fontSize:10, textTransform:'uppercase' }}>Mkt Fee</th>
                <th style={{ padding:'8px 10px', textAlign:'right', color:'var(--tone-violet)', fontWeight:600, fontSize:10, textTransform:'uppercase' }}>CM3</th>
                <th style={{ padding:'8px 10px', textAlign:'right', color:'var(--tone-violet)', fontWeight:600, fontSize:10, textTransform:'uppercase' }}>Overhead</th>
                <th style={{ padding:'8px 10px', textAlign:'right', color:'var(--green)', fontWeight:600, fontSize:10, textTransform:'uppercase' }}>After OH</th>
              </tr>
            </thead>
            <tbody>
              {[...kpi.chart]
                .reverse()
                .slice(0, showOlderTrendDays ? undefined : 2)
                .map((row, i) => {
                const rowCm3M = row['Net Sales'] > 0 ? row['CM3'] / row['Net Sales'] * 100 : null;
                const rowBg = rowCm3M === null ? 'transparent' : rowCm3M >= 15 ? 'rgba(16,185,129,0.04)' : rowCm3M >= 0 ? 'rgba(245,158,11,0.04)' : 'rgba(239,68,68,0.05)';
                return (
                <tr key={row.date || i} style={{ borderBottom:'1px solid var(--bg-deep)', background: rowBg }}>
                  <td style={{ padding:'8px 10px', fontWeight:600, whiteSpace:'nowrap', position:'sticky', left:0, background:'var(--card)', zIndex:1 }}>{row.date}</td>
                  <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11, color:'var(--text-secondary)' }}>
                    {row.shipment > 0 ? <span style={{ background:'var(--bg-deep)', padding:'1px 6px', borderRadius:10, fontSize:10 }}>{row.shipment.toLocaleString('id-ID')}</span> : '—'}
                  </td>
                  <TrendValue value={row['Net Sales']} base={row['Net Sales']} color="var(--text)" />
                  <TrendValue value={row['COGS']} base={row['Net Sales']} color="var(--dim)" muted />
                  <TrendValue value={row['CM1']} base={row['Net Sales']} color="var(--green)" />
                  <TrendValue value={row['MP Fee']} base={row['Net Sales']} color="#8b5cf6" muted />
                  <TrendValue value={row['Shipping Fee']} base={row['Net Sales']} color="#0ea5e9" muted />
                  <TrendValue value={row['CM2']} base={row['Net Sales']} color="#0ea5e9" />
                  <TrendValue value={row['Mkt Fee']} base={row['Net Sales']} color="var(--yellow)" muted />
                  <TrendValue value={row['CM3']} base={row['Net Sales']} color={row['CM3'] >= 0 ? '#8b5cf6' : 'var(--red)'} badge />
                  <TrendValue value={row['Overhead']} base={row['Net Sales']} color="#a78bfa" muted />
                  <TrendValue value={row['Net Profit']} base={row['Net Sales']} color={row['Net Profit'] >= 0 ? 'var(--green)' : 'var(--red)'} badge />
                </tr>
                );
              })}
              {/* TOTAL row with % of net sales */}
              <tr className="overview-trend-total-row" style={{ borderTop:'2px solid var(--border)', fontWeight:700 }}>
                <td style={{ padding:'10px 10px', position:'sticky', left:0, background:'var(--card)', zIndex:1, textTransform:'uppercase', fontSize:11, letterSpacing:'0.05em' }}>Total</td>
                <td style={{ padding:'10px 10px', textAlign:'right' }}>
                  <div style={{ fontFamily:'monospace', fontSize:11, color:'var(--text-secondary)' }}>{kpi.tShipment.toLocaleString('id-ID')}</div>
                </td>
                <td style={{ padding:'10px 10px', textAlign:'right' }}>
                  <div className="overview-trend-total-value"><MoneyValue value={kpi.ts} /></div>
                  <div style={{ fontSize:9, color:'var(--dim)', marginTop:2 }}>100%</div>
                </td>
                <td style={{ padding:'10px 10px', textAlign:'right' }}>
                  <div className="overview-trend-total-value" style={{ color:'var(--dim)' }}><MoneyValue value={kpi.tCogs} /></div>
                  <div style={{ fontSize:9, color:'var(--dim)', marginTop:2 }}>{kpi.ts > 0 ? (kpi.tCogs / kpi.ts * 100).toFixed(1) : 0}%</div>
                </td>
                <td style={{ padding:'10px 10px', textAlign:'right' }}>
                  <div className="overview-trend-total-value" style={{ color:'var(--green)' }}><MoneyValue value={kpi.tg} /></div>
                  <div style={{ fontSize:9, color:'var(--dim)', marginTop:2 }}>{kpi.gpM.toFixed(1)}%</div>
                </td>
                <td style={{ padding:'10px 10px', textAlign:'right' }}>
                  <div className="overview-trend-total-value" style={{ color:'var(--tone-violet)' }}><MoneyValue value={kpi.tMp} /></div>
                  <div style={{ fontSize:9, color:'var(--dim)', marginTop:2 }}>{kpi.ts > 0 ? (kpi.tMp / kpi.ts * 100).toFixed(1) : 0}%</div>
                </td>
                <td style={{ padding:'10px 10px', textAlign:'right' }}>
                  <div className="overview-trend-total-value" style={{ color:'var(--tone-sky)' }}><MoneyValue value={kpi.tShipping} /></div>
                  <div style={{ fontSize:9, color:'var(--dim)', marginTop:2 }}>{kpi.ts > 0 ? (kpi.tShipping / kpi.ts * 100).toFixed(1) : 0}%</div>
                </td>
                <td style={{ padding:'10px 10px', textAlign:'right' }}>
                  <div className="overview-trend-total-value" style={{ color:'var(--tone-sky)' }}><MoneyValue value={kpi.tCm2} /></div>
                  <div style={{ fontSize:9, color:'var(--dim)', marginTop:2 }}>{kpi.cm2M.toFixed(1)}%</div>
                </td>
                <td style={{ padding:'10px 10px', textAlign:'right' }}>
                  <div className="overview-trend-total-value" style={{ color:'var(--yellow)' }}><MoneyValue value={kpi.tAds} /></div>
                  <div style={{ fontSize:9, color:'var(--dim)', marginTop:2 }}>{kpi.ts > 0 ? (kpi.tAds / kpi.ts * 100).toFixed(1) : 0}%</div>
                </td>
                <td style={{ padding:'10px 10px', textAlign:'right' }}>
                  <div className="overview-trend-total-value" style={{ color:kpi.tCm3 >= 0 ? 'var(--tone-violet)' : 'var(--red)' }}><MoneyValue value={kpi.tCm3} /></div>
                  <div style={{ fontSize:9, marginTop:2 }}><span style={{ padding:'1px 5px', borderRadius:4, fontWeight:700, background: marginBg(kpi.cm3M), color: toneText(marginColor(kpi.cm3M)) }}>{kpi.cm3M.toFixed(1)}%</span></div>
                </td>
                <td style={{ padding:'10px 10px', textAlign:'right' }}>
                  <div className="overview-trend-total-value" style={{ color:'var(--tone-violet)' }}><MoneyValue value={kpi.tOverhead} /></div>
                  <div style={{ fontSize:9, color:'var(--dim)', marginTop:2 }}>{kpi.ts > 0 ? (kpi.tOverhead / kpi.ts * 100).toFixed(1) : 0}%</div>
                </td>
                <td style={{ padding:'10px 10px', textAlign:'right' }}>
                  <div className="overview-trend-total-value" style={{ color: kpi.tNetProfit >= 0 ? 'var(--green)' : 'var(--red)' }}><MoneyValue value={kpi.tNetProfit} /></div>
                  <div style={{ fontSize:9, marginTop:2 }}><span style={{ padding:'1px 5px', borderRadius:4, fontWeight:700, background: marginBg(kpi.npM), color: toneText(marginColor(kpi.npM)) }}>{kpi.npM.toFixed(1)}%</span></div>
                </td>
              </tr>
            </tbody>
          </table></div>
          {kpi.chart.length > 2 && (
            <div className="overview-trend-more">
              <button
                type="button"
                onClick={() => setShowOlderTrendDays(value => !value)}
              >
                {showOlderTrendDays ? 'Sembunyikan tanggal sebelumnya' : `Tampilkan ${kpi.chart.length - 2} tanggal sebelumnya`}
              </button>
            </div>
          )}
          </>}
        </div>
      )}

      {cm3MonthlyTrend.length > 0 && (
        <div className="overview-history-section" style={{ background:'var(--card)', border:'1px solid var(--border)', borderRadius:12, padding:'16px 16px 10px', marginBottom:20 }}>
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', gap:12, flexWrap:'wrap', marginBottom:12 }}>
            <div>
              <div style={{ fontSize:15, fontWeight:700 }}>Tren CM3 · 12 Bulan</div>
              <div style={{ fontSize:10, color:'var(--dim)', marginTop:3 }}>Batang menunjukkan nominal CM3 dan After OH · garis menunjukkan margin terhadap net sales</div>
            </div>
            <div style={{ display:'flex', alignItems:'center', gap:12, fontSize:9, color:'var(--dim)' }}>
              <span style={{ display:'flex', alignItems:'center', gap:5 }}><span style={{ width:9, height:9, borderRadius:2, background:'#8b5cf6' }} /> CM3</span>
              <span style={{ display:'flex', alignItems:'center', gap:5 }}><span style={{ width:6, height:9, borderRadius:2, background:'#6d28d9' }} /> After OH</span>
              <span style={{ display:'flex', alignItems:'center', gap:5 }}><span style={{ width:14, height:2, background:'#06b6d4' }} /> CM3 margin</span>
              <span style={{ display:'flex', alignItems:'center', gap:5 }}><span style={{ width:14, borderTop:'2px dashed #a78bfa' }} /> After OH margin</span>
            </div>
          </div>
          {cm3HistoryData?.error && (
            <div style={{ fontSize:10, color:'var(--yellow)', marginBottom:8 }}>Sebagian data histori belum lengkap: {cm3HistoryData.error}</div>
          )}
          <div className="overview-history-chart" style={{ width:'100%', height:isMobile ? 260 : 300 }}>
            <ResponsiveContainer>
              <ComposedChart data={cm3MonthlyTrend} margin={{ top:10, right:10, left:4, bottom:2 }} barGap={-31}>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" vertical={false} />
                <XAxis dataKey="label" interval={isMobile ? 1 : 0} tick={{ fill:'var(--dim)', fontSize:9 }} axisLine={{ stroke:'var(--border)' }} tickLine={false} />
                <YAxis yAxisId="amount" tickFormatter={(value) => fmtCompact(value)} tick={{ fill:'var(--dim)', fontSize:9 }} axisLine={false} tickLine={false} width={52} />
                <YAxis yAxisId="margin" orientation="right" tickFormatter={(value) => `${value.toFixed(0)}%`} tick={{ fill:'var(--tone-cyan)', fontSize:9 }} axisLine={false} tickLine={false} width={38} />
                <Tooltip content={<Cm3HistoryTooltip />} />
                <ReferenceLine yAxisId="amount" y={0} stroke="var(--border)" />
                <Bar yAxisId="amount" dataKey="cm3" name="CM3" radius={[4,4,0,0]} barSize={isMobile ? 20 : 42}>
                  {cm3MonthlyTrend.map((row) => <Cell key={row.month} fill={row.cm3 >= 0 ? '#8b5cf6' : '#ef4444'} fillOpacity={row.isPartial ? 0.35 : 0.5} />)}
                </Bar>
                <Bar yAxisId="amount" dataKey="netProfit" name="Net Profit After OH" radius={[3,3,0,0]} barSize={isMobile ? 10 : 20}>
                  {cm3MonthlyTrend.map((row) => <Cell key={row.month} fill={row.netProfit >= 0 ? '#6d28d9' : '#ef4444'} fillOpacity={row.isPartial ? 0.65 : 0.95} />)}
                </Bar>
                <Line yAxisId="margin" type="monotone" dataKey="margin" name="CM3 margin" stroke="#06b6d4" strokeWidth={2.2} dot={{ r:3, fill:'#06b6d4', stroke:'var(--card)', strokeWidth:1.5 }} activeDot={{ r:5 }} />
                <Line yAxisId="margin" type="monotone" dataKey="netProfitMargin" name="After OH margin" stroke="#a78bfa" strokeWidth={1.8} strokeDasharray="5 4" dot={false} activeDot={{ r:4, fill:'#a78bfa', stroke:'var(--card)', strokeWidth:1.5 }} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          {cm3MonthlyTrend.some(row => row.isPartial) && (
            <div style={{ fontSize:9, color:'var(--dim)', textAlign:'right', marginTop:2 }}>* Bulan terakhir masih berjalan dan hanya mencakup data hingga tanggal filter.</div>
          )}
        </div>
      )}

      <div className="overview-product-section" style={{ background:'var(--card)', border:'1px solid var(--border)', borderRadius:12, padding:16, overflowX:'auto' }}>
        <div style={{ fontSize:15, fontWeight:700, marginBottom:12 }}>Ringkasan Per Produk</div>
        <div className="overview-product-cards">
          <div className="overview-product-mobile-columns" aria-hidden="true">
            <span>Produk</span>
            <span>Sales</span>
            <span>Net Profit</span>
            <span>Margin</span>
          </div>
          <div className="overview-product-rows" role="list">
          {productTable.map(p => (
            <details key={p.sku} role="listitem" className="overview-product-card">
              <summary className="overview-product-summary">
                <span className="overview-product-name">
                  <span aria-hidden="true" style={{ background: getBrandColor(p.sku, activeBrands) || PRODUCT_COLORS[p.sku] || 'var(--dim)' }} />
                  <span className="overview-product-name-copy">
                    <strong>{p.sku}</strong>
                    <small>{p.sp.toFixed(1)}%</small>
                  </span>
                </span>
                <span className="overview-product-mobile-value"><MoneyValue value={p.sales} variant="compact" /></span>
                <span className="overview-product-mobile-value" style={{ color:p.nam>=0?'var(--green)':'var(--red)' }}><MoneyValue value={p.nam} variant="compact" /></span>
                <span className={`overview-product-mobile-margin ${p.gmpR < 0 ? 'is-negative' : ''}`}>{p.gmpR.toFixed(1)}%</span>
              </summary>
              <dl className="overview-product-metrics">
                <div><dt>Net Sales lengkap</dt><dd><MoneyValue value={p.sales} variant="exact" /></dd></div>
                <div><dt>Net Profit lengkap</dt><dd style={{ color:p.nam>=0?'var(--green)':'var(--red)' }}><MoneyValue value={p.nam} variant="exact" /></dd></div>
                <div><dt>COGS</dt><dd><MoneyValue value={p.cogs} variant="exact" /></dd></div>
                <div><dt>Mkt Fee</dt><dd><MoneyValue value={p.adsFee} variant="exact" /></dd></div>
                <div><dt>MP Fee</dt><dd><MoneyValue value={p.mpFee} variant="exact" /></dd></div>
                <div><dt>Mkt Ratio</dt><dd>{p.mktR.toFixed(1)}%</dd></div>
              </dl>
            </details>
          ))}
          </div>
        </div>
        <div className="overview-product-table" style={{ overflowX:'auto', WebkitOverflowScrolling:'touch' }} tabIndex={0} aria-label="Tabel ringkasan produk, dapat digeser secara horizontal">
        <table style={{ width:'100%', borderCollapse:'collapse', fontSize:12, minWidth:900 }}>
          <thead><tr style={{ borderBottom:'2px solid var(--border)' }}>
            {['SKU','Net Sales','%','COGS','Mkt Fee','MP Fee','Net Profit','NP Margin','Mkt Ratio'].map(h => (
              <th key={h} style={{ padding:'8px 10px', textAlign:h==='SKU'?'left':'right', color:'var(--dim)', fontWeight:600, fontSize:10, textTransform:'uppercase', whiteSpace:'nowrap' }}>{h}</th>
            ))}
          </tr></thead>
          <tbody>
            {productTable.map(p => (
              <tr key={p.sku} style={{ borderBottom:'1px solid var(--border)' }}>
                <td style={{ padding:'8px 10px', fontWeight:600, whiteSpace:'nowrap' }}>
                  <span style={{ display:'inline-block', width:8, height:8, borderRadius:2, background: getBrandColor(p.sku, activeBrands) || PRODUCT_COLORS[p.sku] || 'var(--dim)', marginRight:8, verticalAlign:'middle' }} />{p.sku}
                </td>
                <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11 }}>{fmtRupiah(p.sales)}</td>
                <td style={{ padding:'8px 10px', textAlign:'right' }}>
                  <div style={{ display:'flex', alignItems:'center', gap:6, justifyContent:'flex-end' }}>
                    <div style={{ width:50, height:4, background:'var(--bg-deep)', borderRadius:2, overflow:'hidden' }}>
                      <div style={{ width:`${p.sp}%`, height:'100%', background: getBrandColor(p.sku, activeBrands) || 'var(--accent)', borderRadius:2 }} />
                    </div>
                    <span style={{ fontSize:10, color:'var(--dim)', fontFamily:'monospace', minWidth:32, textAlign:'right' }}>{p.sp.toFixed(1)}%</span>
                  </div>
                </td>
                <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11, color:'var(--dim)' }}>{fmtRupiah(p.cogs)}</td>
                <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11, color:'var(--yellow)' }}>{fmtRupiah(p.adsFee)}</td>
                <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11, color:'var(--dim)' }}>{fmtRupiah(p.mpFee)}</td>
                <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11, color:p.nam>=0?'var(--green)':'var(--red)' }}>{fmtRupiah(p.nam)}</td>
                <td style={{ padding:'8px 10px', textAlign:'right' }}>
                  <span style={{ padding:'2px 7px', borderRadius:5, fontSize:10, fontWeight:700, background:p.gmpR>=30?'var(--badge-green-bg)':p.gmpR>=0?'var(--badge-yellow-bg)':'var(--badge-red-bg)', color:p.gmpR>=30?'var(--green)':p.gmpR>=0?'var(--yellow)':'var(--red)' }}>{p.gmpR.toFixed(1)}%</span>
                </td>
                <td style={{ padding:'8px 10px', textAlign:'right' }}>
                  <span style={{ padding:'2px 7px', borderRadius:5, fontSize:10, fontWeight:700, background:p.mktR>40?'var(--badge-red-bg)':p.mktR>25?'var(--badge-yellow-bg)':'var(--badge-green-bg)', color:p.mktR>40?'var(--red)':p.mktR>25?'var(--yellow)':'var(--green)' }}>{p.mktR.toFixed(1)}%</span>
                </td>
              </tr>
            ))}
            {(() => {
              const tSales = productTable.reduce((a, p) => a + p.sales, 0);
              const tCogs = productTable.reduce((a, p) => a + p.cogs, 0);
              // Use explicit KPI totals for the TOTAL row
              const tMc = kpi.tAds + kpi.tMp;
              const tNp = kpi.tNetProfit;
              const npMargin = kpi.ts > 0 ? tNp / kpi.ts * 100 : 0;
              const mktR = kpi.ts > 0 ? tMc / kpi.ts * 100 : 0;
              return (
                <tr style={{ borderTop:'2px solid var(--border)' }}>
                  <td style={{ padding:'8px 10px', fontWeight:700, fontSize:12 }}>TOTAL</td>
                  <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11, fontWeight:700 }}>{fmtRupiah(tSales)}</td>
                  <td style={{ padding:'8px 10px', textAlign:'right', color:'var(--dim)', fontWeight:700 }}>100%</td>
                  <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11, fontWeight:700, color:'var(--dim)' }}>{fmtRupiah(tCogs)}</td>
                  <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11, fontWeight:700, color:'var(--yellow)' }}>{fmtRupiah(kpi.tAds)}</td>
                  <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11, fontWeight:700, color:'var(--dim)' }}>{fmtRupiah(kpi.tMp)}</td>
                  <td style={{ padding:'8px 10px', textAlign:'right', fontFamily:'monospace', fontSize:11, fontWeight:700, color:tNp>=0?'var(--green)':'var(--red)' }}>{fmtRupiah(tNp)}</td>
                  <td style={{ padding:'8px 10px', textAlign:'right' }}>
                    <span style={{ padding:'2px 7px', borderRadius:5, fontSize:10, fontWeight:700, background:npMargin>=30?'var(--badge-green-bg)':npMargin>=0?'var(--badge-yellow-bg)':'var(--badge-red-bg)', color:npMargin>=30?'var(--green)':npMargin>=0?'var(--yellow)':'var(--red)' }}>{npMargin.toFixed(1)}%</span>
                  </td>
                  <td style={{ padding:'8px 10px', textAlign:'right' }}>
                    <span style={{ padding:'2px 7px', borderRadius:5, fontSize:10, fontWeight:700, background:mktR>40?'var(--badge-red-bg)':mktR>25?'var(--badge-yellow-bg)':'var(--badge-green-bg)', color:mktR>40?'var(--red)':mktR>25?'var(--yellow)':'var(--green)' }}>{mktR.toFixed(1)}%</span>
                  </td>
                </tr>
              );
            })()}
          </tbody>
        </table>
        </div>
      </div>
    </div>
  );
}
