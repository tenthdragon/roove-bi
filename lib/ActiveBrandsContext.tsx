'use client';

import { createContext, useContext, useState, useEffect, useMemo, useCallback, type ReactNode } from 'react';
import { useSupabase } from '@/lib/supabase-browser';
import { useWorkspace } from '@/lib/WorkspaceContext';

interface ActiveBrandsContextType {
  activeBrands: string[];
  loading: boolean;
  error: string | null;
  isActiveBrand: (name: string) => boolean;
}

type WorkspaceBrands = {
  workspaceId: string;
  activeBrands: string[];
  error: string | null;
};

const emptyBrands: string[] = [];
const ActiveBrandsContext = createContext<ActiveBrandsContextType>({
  activeBrands: emptyBrands,
  loading: true,
  error: null,
  isActiveBrand: () => true,
});

function readBrandNames(rows: unknown): string[] {
  if (!Array.isArray(rows)) throw new Error('Invalid active brand response');
  return rows.map((row: unknown) => {
    if (typeof row !== 'object' || row === null || !('name' in row) || typeof row.name !== 'string') {
      throw new Error('Invalid active brand response');
    }
    return row.name;
  });
}

export function ActiveBrandsProvider({ children }: { children: ReactNode }) {
  const supabase = useSupabase();
  const { activeWorkspace } = useWorkspace();
  const workspaceId = activeWorkspace.id;
  const [result, setResult] = useState<WorkspaceBrands | null>(null);
  const current = result?.workspaceId === workspaceId ? result : null;
  const activeBrands = current?.activeBrands ?? emptyBrands;
  const loading = current === null;
  const error = current?.error ?? null;

  useEffect(() => {
    let cancelled = false;

    async function loadBrands() {
      try {
        const { data, error } = await supabase
          .from('brands')
          .select('name')
          .eq('workspace_id', workspaceId)
          .eq('is_active', true)
          .order('name');
        if (cancelled) return;
        if (error) throw error;
        setResult({ workspaceId, activeBrands: readBrandNames(data ?? []), error: null });
      } catch (cause) {
        if (cancelled) return;
        console.error('[ActiveBrandsContext] Failed to load active brands:', cause);
        const message = typeof cause === 'object' && cause !== null && 'message' in cause
          && typeof cause.message === 'string' && cause.message;
        setResult({ workspaceId, activeBrands: emptyBrands, error: message || 'Failed to load active brands' });
      }
    }

    void loadBrands();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, supabase]);

  const activeSet = useMemo(() => new Set(activeBrands.map(b => b.toLowerCase())), [activeBrands]);

  const isActiveBrand = useCallback((name: string) => {
    if (loading) return true;
    if (error) return false;
    return activeSet.has((name || '').toLowerCase());
  }, [activeSet, error, loading]);

  return (
    <ActiveBrandsContext.Provider value={{ activeBrands, loading, error, isActiveBrand }}>
      {children}
    </ActiveBrandsContext.Provider>
  );
}

export function useActiveBrands() {
  return useContext(ActiveBrandsContext);
}
