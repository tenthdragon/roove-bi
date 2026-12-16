import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getDailyMovementSummary } from '@/lib/warehouse-stock-read-actions';
import { getDeductionLog, getUndeductedOrders } from '@/lib/warehouse-deduction-actions';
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
    read: typeof read; offset: number; data?: T; loading: boolean; error: string;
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
    setResult(prev => ({ read, offset, data: prev?.read === read ? prev.data : undefined, loading: true, error: '' }));
    try {
      const data = await read(offset);
      if (current.current === read && id === request.current) setResult({ read, offset, data, loading: false, error: '' });
    } catch (error) {
      if (current.current === read && id === request.current) setResult({ read, offset, loading: false, error: dailyError(error, fallback) });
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
  const cutoff = getWarehouseGoLiveDateValue(warehouseGoLive);
  const operational = !!date && isWarehouseGoLiveActive(warehouseGoLive) && date >= cutoff;
  const { goLiveAt } = warehouseGoLive;
  const day = useMemo(() => ({ workspaceId, date }), [workspaceId, date]);
  const scope = useMemo(() => ({ ...day, goLiveAt }), [day, goLiveAt]);
  const movements = useDailyRead(useCallback(() => getDailyMovementSummary(scope.date), [scope]),
    'Gagal memuat data warehouse.');
  const queue = useDailyRead(useCallback(async (offset: number) => {
    const page = await getUndeductedOrders(scope.date, { limit: 100, offset });
    // An emptied last page has no row to carry the RPC's window count.
    if (offset > 0 && !page.rows.length) {
      return getUndeductedOrders(scope.date, { limit: 100, offset: 0 });
    }
    return page;
  }, [scope]), 'Gagal memuat order bermasalah.');
  const log = useDailyRead(useCallback(() => getDeductionLog(day.date), [day]), 'Gagal memuat deduction summary.');
  const { load: loadMovements } = movements;
  const { load: loadQueue, read: attempted } = queue;

  useEffect(() => {
    if (active && operational && workspaceId) void loadMovements();
  }, [active, operational, workspaceId, loadMovements, refreshKey]);

  useEffect(() => {
    if (active && operational && workspaceId && !attempted) void loadQueue();
  }, [active, operational, workspaceId, attempted, loadQueue]);

  // The queue remounts on date changes. Keep locks here and use the current
  // readers when a write finishes, even after visiting another date and returning.
  type Repair = { workspaceId: string; orderId: string | null };
  const inFlight = useRef<Repair[]>([]);
  const [pending, setPending] = useState<Repair[]>([]);
  const repairs = pending.filter(job => job.workspaceId === workspaceId);
  const view = useRef<{ day: typeof day; queue: typeof queue; log: typeof log; operational: boolean } | null>(null);
  useLayoutEffect(() => {
    view.current = { day, queue, log, operational };
    return () => { view.current = null; };
  });

  function beginRepair(orderId: string | null) {
    if (!workspaceId || !operational || view.current?.day !== day) return;
    if (inFlight.current.some(job => job.workspaceId === workspaceId &&
      (orderId === null || job.orderId === null || job.orderId === orderId))) return;
    const job = { workspaceId, orderId };
    inFlight.current = [...inFlight.current, job];
    setPending(inFlight.current);
    return {
      async refresh(onRefresh: () => void) {
        const live = view.current;
        if (!live || live.day.workspaceId !== workspaceId) return;
        onRefresh();
        if (live.day.date !== date || !live.operational) return;
        await Promise.all([
          live.queue.load(orderId === null ? 0 :
            live.queue.loading ? live.queue.offset : live.queue.data?.offset),
          live.log.read && live.log.load(),
        ]);
      },
      finish() {
        inFlight.current = inFlight.current.filter(item => item !== job);
        setPending(inFlight.current);
      },
    };
  }

  return {
    date, setDate, operational, isGoLiveDate: date === cutoff, movements, queue, log,
    repairs, beginRepair,
  };
}

export type DailyReport = ReturnType<typeof useDailySummary>;
