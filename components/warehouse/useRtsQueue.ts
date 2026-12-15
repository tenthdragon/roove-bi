import { useEffect, useState } from 'react';
import { getWarehouseRtsQueue, type RtsCursor, type RtsStatus } from '@/lib/warehouse-rts-queue-actions';

type Request = { status: RtsStatus; search: string; cursors: RtsCursor[]; debounce: boolean };
type Page = Awaited<ReturnType<typeof getWarehouseRtsQueue>>;

export function useRtsQueue() {
  const [request, setRequest] = useState<Request>({ status: 'pending', search: '', cursors: [], debounce: false });
  const [result, setResult] = useState<{ request: Request; page: Page | null }>();

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const page = await getWarehouseRtsQueue({
          status: request.status, search: request.search, before: request.cursors.at(-1) ?? null,
        });
        if (active) setResult({ request, page });
      } catch {
        if (active) setResult({ request, page: null });
      }
    }
    const timer = request.debounce ? setTimeout(load, 300) : undefined;
    if (!timer) void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [request]);

  // Never offer a write action on results from a previous filter or page.
  const current = result?.request === request ? result.page : undefined;
  return {
    statusFilter: request.status,
    search: request.search,
    page: current,
    summary: current === null ? null : result?.page,
    pageNumber: request.cursors.length + 1,
    setStatusFilter: (status: RtsStatus) => setRequest(r => ({ ...r, status, cursors: [], debounce: false })),
    setSearch: (search: string) => setRequest(r => ({ ...r, search, cursors: [], debounce: !!search.trim() })),
    reload: () => setRequest(r => ({ ...r, cursors: [], debounce: false })),
    retry: () => setRequest(r => ({ ...r, debounce: false })),
    changePage: (forward: boolean) => {
      if (!current) return;
      const cursors = request.cursors;
      if (forward && !current.next) return;
      setRequest({ ...request, debounce: false,
        cursors: forward && current.next ? [...cursors, current.next] : cursors.slice(0, -1) });
    },
  };
}
