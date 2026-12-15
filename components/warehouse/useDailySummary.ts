import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getDailyMovementSummary } from '@/lib/warehouse-stock-read-actions';
import { getDeductionLog, getUndeductedOrders } from '@/lib/warehouse-ledger-actions';
import { getWarehouseGoLiveDateValue, isWarehouseGoLiveActive, type WarehouseGoLiveState } from '@/lib/warehouse-display';

export function dailyError(error: unknown, fallback: string) {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message || fallback;
  }
  return fallback;
}

// A response or a repair callback from an earlier date must never replace
// the current report. Keep the last page while reloading the same date.
function useDailyRead<T>(read: (offset: number) => Promise<T>, fallback: string) {
  const [result, setResult] = useState<{
    read: typeof read; data?: T; loading: boolean; error: string;
  }>();
  const request = useRef(0);
  const current = useRef<typeof read | null>(null);
  useEffect(() => {
    current.current = read;
    return () => { current.current = null; };
  }, [read]);
  const load = useCallback(async (offset = 0) => {
    if (current.current !== read) return;
    const id = ++request.current;
    setResult(prev => ({ read, data: prev?.read === read ? prev.data : undefined, loading: true, error: '' }));
    try {
      const data = await read(offset);
      if (current.current === read && id === request.current) setResult({ read, data, loading: false, error: '' });
    } catch (error) {
      if (current.current === read && id === request.current) setResult({ read, loading: false, error: dailyError(error, fallback) });
    }
  }, [read, fallback]);
  return { ...(result?.read === read ? result : undefined), load };
}

export function useDailySummary(
  active: boolean, workspaceId: string | null, warehouseGoLive: WarehouseGoLiveState, refreshKey: number,
) {
  const [date, setDate] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  });
  // Keep the in-flight lock when the queue unmounts on a date or tab change.
  const [bulkRepairRunning, setBulkRepairRunning] = useState(false);
  const cutoff = getWarehouseGoLiveDateValue(warehouseGoLive);
  const operational = !!date && isWarehouseGoLiveActive(warehouseGoLive) && date >= cutoff;
  const { goLiveAt } = warehouseGoLive;
  const day = useMemo(() => ({ workspaceId, date }), [workspaceId, date]);
  const scope = useMemo(() => ({ ...day, goLiveAt }), [day, goLiveAt]);
  const movements = useDailyRead(useCallback(() => getDailyMovementSummary(scope.date), [scope]),
    'Gagal memuat data warehouse.');
  const queue = useDailyRead(useCallback((offset: number) =>
    getUndeductedOrders(scope.date, { limit: 100, offset }), [scope]), 'Gagal memuat order bermasalah.');
  const log = useDailyRead(useCallback(() => getDeductionLog(day.date), [day]), 'Gagal memuat deduction summary.');
  const { load: loadMovements } = movements;
  const { load: loadQueue, read: attempted } = queue;

  useEffect(() => {
    if (active && operational && workspaceId) void loadMovements();
  }, [active, operational, workspaceId, loadMovements, refreshKey]);

  useEffect(() => {
    if (active && operational && workspaceId && !attempted) void loadQueue();
  }, [active, operational, workspaceId, attempted, loadQueue]);

  return {
    date, setDate, operational, isGoLiveDate: date === cutoff, movements, queue, log,
    bulkRepairRunning, setBulkRepairRunning,
  };
}

export type DailyReport = ReturnType<typeof useDailySummary>;
