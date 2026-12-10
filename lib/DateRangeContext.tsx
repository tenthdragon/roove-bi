'use client';
import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { defaultMetaRange, selectedMetaRange } from './meta-report-status';
import { getTodayWIB } from './sync-schedule';
import { useSupabase } from '@/lib/supabase-browser';
import { useWorkspace } from '@/lib/WorkspaceContext';

type DateRange = { from: string; to: string };
type DateExtent = { earliest: string; latest: string };

interface DateRangeContextType {
  dateRange: DateRange;
  dateExtent: DateExtent;
  setDateRange: (from: string, to: string) => void;
  loading: boolean;
}

type WorkspaceDateRange = {
  workspaceId: string;
  range: DateRange;
  extent: DateExtent;
  hasCustomRange: boolean;
};

const emptyRange: DateRange = { from: '', to: '' };
const emptyExtent: DateExtent = { earliest: '', latest: '' };

const DateRangeContext = createContext<DateRangeContextType>({
  dateRange: emptyRange,
  dateExtent: emptyExtent,
  setDateRange: () => {},
  loading: true,
});

export function useDateRange() {
  return useContext(DateRangeContext);
}

function readExtentDate(rows: unknown) {
  const date: unknown = Array.isArray(rows) ? rows[0]?.date : undefined;
  return typeof date === 'string' ? date : '';
}

export function DateRangeProvider({ children }: { children: ReactNode }) {
  const supabase = useSupabase();
  const metaPath = usePathname();
  const isMetaReport = metaPath === '/dashboard/meta-funnels' || metaPath.startsWith('/dashboard/meta-funnels/brand') || metaPath.startsWith('/dashboard/meta-funnels/mapping');
  const today = getTodayWIB();
  const { activeWorkspace } = useWorkspace();
  const workspaceId = activeWorkspace.id;
  const [loadedRange, setLoadedRange] = useState<WorkspaceDateRange | null>(null);
  const current = loadedRange?.workspaceId === workspaceId ? loadedRange : null;

  useEffect(() => {
    let cancelled = false;

    async function init() {
      const todayStr = getTodayWIB();
      const monthStart = todayStr.slice(0, 7) + '-01';
      let earliest = '';
      let latest = '';

      try {
        const [first, last] = await Promise.all([
          supabase.from('daily_product_summary').select('date')
            .eq('workspace_id', workspaceId).order('date', { ascending: true }).limit(1),
          supabase.from('daily_product_summary').select('date')
            .eq('workspace_id', workspaceId).order('date', { ascending: false }).limit(1),
        ]);
        if (cancelled) return;
        if (first.error || last.error) {
          console.error('[DateRangeContext] Failed to load date extent:', first.error || last.error);
        }
        earliest = readExtentDate(first.data);
        latest = readExtentDate(last.data);
      } catch (error) {
        if (cancelled) return;
        console.error('[DateRangeContext] Failed to load date extent:', error);
      }

      setLoadedRange({
        workspaceId,
        range: {
          from: latest && latest < monthStart ? latest.slice(0, 7) + '-01' : monthStart,
          to: latest || todayStr,
        },
        extent: { earliest, latest },
        hasCustomRange: false,
      });
    }
    void init();
    return () => { cancelled = true; };
  }, [workspaceId, supabase]);

  const setDateRange = (from: string, to: string) => {
    const range = isMetaReport ? selectedMetaRange({ from, to }, today) : { from, to };
    setLoadedRange((previous) => previous?.workspaceId === workspaceId
      ? { ...previous, range, hasCustomRange: true }
      : previous);
  };

  const dateRange = current?.range ?? emptyRange;
  const dateExtent = current?.extent ?? emptyExtent;
  const visibleRange = isMetaReport && current
    ? current.hasCustomRange ? selectedMetaRange(dateRange, today) : defaultMetaRange(today)
    : dateRange;

  return (
    <DateRangeContext.Provider value={{ dateRange: visibleRange,
      dateExtent: isMetaReport ? { ...dateExtent, latest: today } : dateExtent, setDateRange, loading: !current }}>
      {children}
    </DateRangeContext.Provider>
  );
}
