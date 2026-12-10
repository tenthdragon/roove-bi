'use client';

import { useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { PostgrestError } from '@supabase/supabase-js';
import { useRouter, usePathname } from 'next/navigation';
import { useSupabase } from '@/lib/supabase-browser';
import { canAccessTab } from '@/lib/utils';
import { buildVisibleTabs, canAccessLayoutTab, getActiveParentId, getCurrentTab, getMobileTabs, getOrderedAccessibleTabIds, getTabPath } from '@/lib/dashboard-navigation';
import { PermissionsProvider } from '@/lib/PermissionsContext';
import { DateRangeProvider, useDateRange } from '@/lib/DateRangeContext';
import DateRangePicker from '@/components/DateRangePicker';
import { ActiveBrandsProvider } from '@/lib/ActiveBrandsContext';
import ThemeToggle from '@/components/ThemeToggle';
import MetaFunnelNotifications from '@/components/MetaFunnelNotifications';
import { useSupabaseSessionReady } from '@/lib/useSupabaseSessionReady';
import { WorkspaceProvider, useWorkspace } from '@/lib/WorkspaceContext';
import { isWorkspaceModuleEnabled, type WorkspaceBootstrap } from '@/lib/workspaces';
import { readBootstrapError, readDashboardBootstrap, readDashboardProfile, readWorkspaceBootstrap, type DashboardProfile } from '@/lib/dashboard-bootstrap';
import { profileThemePreference } from '@/lib/theme-preference';

function isMetaReportPath(path: string) {
  return path === '/dashboard/meta-funnels' || path.startsWith('/dashboard/meta-funnels/brand') || path.startsWith('/dashboard/meta-funnels/mapping');
}

function RefreshViewsButton({
  canSyncSheets,
  canSyncMeta,
}: {
  canSyncSheets: boolean;
  canSyncMeta: boolean;
}) {
  const { dateRange } = useDateRange();
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [showDetail, setShowDetail] = useState(false);
  const [steps, setSteps] = useState({
    sheets: 'pending' as 'pending' | 'running' | 'success' | 'error' | 'skipped',
    meta: 'pending' as 'pending' | 'running' | 'success' | 'error' | 'skipped',
  });
  const [stepMessages, setStepMessages] = useState({ sheets: '', meta: '' });
  const detailRef = useRef<HTMLDivElement>(null);

  // Close detail popup on outside click
  useEffect(() => {
    if (!showDetail) return;
    const handler = (e: MouseEvent) => {
      if (detailRef.current && !detailRef.current.contains(e.target as Node)) {
        setShowDetail(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showDetail]);

  const handleRefresh = async () => {
    if (!canSyncSheets && !canSyncMeta) return;

    setStatus('loading');
    setShowDetail(true);
    setSteps({
      sheets: canSyncSheets ? 'running' : 'skipped',
      meta: canSyncMeta ? 'running' : 'skipped',
    });
    setStepMessages({ sheets: '', meta: '' });

    let sheetsOk = false;
    let metaOk = false;
    const metaParams = new URLSearchParams();

    if (dateRange.from) metaParams.set('date_start', dateRange.from);
    if (dateRange.to) metaParams.set('date_end', dateRange.to);

    const metaUrl = metaParams.toString()
      ? `/api/meta-sync?${metaParams.toString()}`
      : '/api/meta-sync';

    // Step 1: Run Google Sheets sync & Meta Ads sync in parallel
    const [sheetsRes, metaRes] = await Promise.allSettled([
      canSyncSheets
        ? fetch('/api/sync', { method: 'POST' }).then(async r => {
            const d = await r.json();
            return { ok: r.ok, data: d };
          })
        : Promise.resolve({ ok: true, data: { skipped: true } }),
      canSyncMeta
        ? fetch(metaUrl, { method: 'POST' }).then(async r => {
            const d = await r.json();
            return { ok: r.ok, data: d };
          })
        : Promise.resolve({ ok: true, data: { skipped: true } }),
    ]);

    // Process Google Sheets result
    if (sheetsRes.status === 'fulfilled') {
      const { ok, data } = sheetsRes.value;
      if (data.skipped) {
        setSteps(s => ({ ...s, sheets: 'skipped' }));
        setStepMessages(s => ({ ...s, sheets: 'Tidak diizinkan' }));
      } else if (ok && !data.error) {
        sheetsOk = true;
        setSteps(s => ({ ...s, sheets: 'success' }));
        setStepMessages(s => ({
          ...s,
          sheets: data.queued ? 'Masuk antrean' : (data.message || 'Dimulai'),
        }));
      } else {
        setSteps(s => ({ ...s, sheets: 'error' }));
        setStepMessages(s => ({ ...s, sheets: data.error || data.message || 'Gagal' }));
      }
    } else {
      setSteps(s => ({ ...s, sheets: 'error' }));
      setStepMessages(s => ({ ...s, sheets: 'Network error' }));
    }

    // Process Meta Ads result
    if (metaRes.status === 'fulfilled') {
      const { ok, data } = metaRes.value;
      if (data.skipped) {
        setSteps(s => ({ ...s, meta: 'skipped' }));
        setStepMessages(s => ({ ...s, meta: 'Tidak diizinkan' }));
      } else if (ok && !data.error) {
        metaOk = true;
        setSteps(s => ({ ...s, meta: 'success' }));
        setStepMessages(s => ({
          ...s,
          meta: data.queued ? 'Masuk antrean' : (data.message || 'Dimulai'),
        }));
      } else {
        setSteps(s => ({ ...s, meta: 'error' }));
        setStepMessages(s => ({ ...s, meta: data.error || 'Gagal' }));
      }
    } else {
      setSteps(s => ({ ...s, meta: 'error' }));
      setStepMessages(s => ({ ...s, meta: 'Network error' }));
    }

    // Done — the heavy syncs now continue in the queue worker.
    setStatus(sheetsOk || metaOk ? 'success' : 'error');
    if (sheetsOk || metaOk) {
      setTimeout(() => {
        setStatus('idle');
        setShowDetail(false);
      }, 1800);
    } else {
      setTimeout(() => {
        setStatus('idle');
        setShowDetail(false);
      }, 4000);
    }
  };

  const stepIcon = (state: string) => {
    switch (state) {
      case 'running': return '⟳';
      case 'success': return '✓';
      case 'error': return '✗';
      case 'skipped': return '—';
      default: return '○';
    }
  };
  const stepColor = (state: string) => {
    switch (state) {
      case 'running': return 'var(--accent)';
      case 'success': return 'var(--green)';
      case 'error': return 'var(--red)';
      case 'skipped': return 'var(--dim)';
      default: return 'var(--text-muted)';
    }
  };

  const icon = {
    idle: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
        <polyline points="23 4 23 10 17 10" /><polyline points="1 20 1 14 7 14" />
        <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" />
      </svg>
    ),
    loading: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
        style={{ animation: 'spin 0.8s linear infinite' }}>
        <polyline points="23 4 23 10 17 10" /><polyline points="1 20 1 14 7 14" />
        <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15" />
      </svg>
    ),
    success: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" style={{ color: 'var(--green)' }}>
        <polyline points="20 6 9 17 4 12" />
      </svg>
    ),
    error: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" style={{ color: 'var(--red)' }}>
        <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
      </svg>
    ),
  };

  return (
    <div className="dashboard-refresh-control" style={{ position: 'relative' }} ref={detailRef}>
      <button
        type="button"
        onClick={handleRefresh}
        disabled={status === 'loading'}
        title="Masukkan sync Google Sheets dan Meta ke antrean"
        aria-label="Masukkan sync Google Sheets dan Meta ke antrean"
        aria-busy={status === 'loading'}
        aria-expanded={showDetail && status === 'loading'}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: 34, height: 34, borderRadius: 8,
          border: '1px solid var(--border)',
          background: status === 'loading' ? 'var(--border)' : 'var(--card)',
          color: 'var(--text-secondary)', cursor: status === 'loading' ? 'wait' : 'pointer',
          transition: 'all 0.15s ease', flexShrink: 0,
        }}
      >
        {icon[status]}
      </button>

      {/* Detail popup showing sync progress */}
      {showDetail && status === 'loading' && (
        <div role="status" aria-live="polite" style={{
          position: 'absolute', top: '100%', right: 0, marginTop: 8,
          background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 10,
          padding: '12px 14px', minWidth: 250, zIndex: 999,
          boxShadow: 'var(--shadow)',
        }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--dim)', marginBottom: 10, textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            Sync Progress
          </div>
          {([
            { key: 'sheets', label: 'Google Sheets' },
            { key: 'meta', label: 'Meta Ads' },
          ] as const).map(({ key, label }) => (
            <div key={key} style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0',
              fontSize: 12, color: stepColor(steps[key]),
            }}>
              <span style={{
                width: 18, textAlign: 'center', fontWeight: 700, fontSize: 13,
                animation: steps[key] === 'running' ? 'spin 1s linear infinite' : 'none',
                display: 'inline-block',
              }}>
                {stepIcon(steps[key])}
              </span>
              <span style={{ fontWeight: 600, color: 'var(--text)', minWidth: 95 }}>{label}</span>
              <span style={{ color: stepColor(steps[key]), fontSize: 11, flex: 1, textAlign: 'right' }}>
                {stepMessages[key] || (steps[key] === 'running' ? 'Syncing...' : steps[key] === 'pending' ? 'Menunggu' : '')}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function HeaderDatePicker() {
  const isMetaReport = isMetaReportPath(usePathname());
  const { dateRange, dateExtent, setDateRange } = useDateRange();
  if (!dateRange.from) return null;
  return (
    <DateRangePicker
      from={dateRange.from}
      to={dateRange.to}
      onChange={(f, t) => setDateRange(f, t)}
      earliest={dateExtent.earliest}
      latest={dateExtent.latest}
      completedDaysOnly={isMetaReport}
    />
  );
}

function WorkspaceSwitcher() {
  const {
    activeWorkspace,
    workspaces,
    switching,
    switchWorkspace,
  } = useWorkspace();

  if (workspaces.length <= 1) {
    return (
      <div
        className="desktop-sidebar dashboard-workspace-control"
        style={{
          fontSize: 11,
          color: 'var(--text-secondary)',
          fontWeight: 650,
          padding: '5px 9px',
          border: '1px solid var(--border)',
          borderRadius: 7,
          background: 'var(--bg-deep)',
        }}
      >
        {activeWorkspace.name}
      </div>
    );
  }

  return (
    <select
      className="dashboard-workspace-control"
      aria-label="Pilih workspace"
      value={activeWorkspace.id}
      disabled={switching}
      onChange={(event) => switchWorkspace(event.target.value)}
      style={{
        maxWidth: 190,
        padding: '5px 28px 5px 9px',
        borderRadius: 7,
        border: '1px solid var(--border)',
        background: 'var(--bg-deep)',
        color: 'var(--text-secondary)',
        fontSize: 11,
        fontWeight: 650,
        cursor: switching ? 'wait' : 'pointer',
      }}
    >
      {workspaces.map((workspace) => (
        <option
          key={workspace.id}
          value={workspace.id}
          disabled={workspace.status !== 'active'}
        >
          {workspace.name}
          {workspace.status === 'provisioning' ? ' (Provisioning)' : ''}
        </option>
      ))}
    </select>
  );
}

export default function DashboardLayout({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<DashboardProfile | null>(null);
  const [workspaceBootstrap, setWorkspaceBootstrap] = useState<WorkspaceBootstrap | null>(null);
  const [permissions, setPermissions] = useState<Set<string>>(new Set());
  const [manualAdSpendEnabled, setManualAdSpendEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [accessError, setAccessError] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [expandedMenus, setExpandedMenus] = useState<Record<string, boolean>>({});
  const [navigationParent, setNavigationParent] = useState<string | null>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const mobileMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileMenuPanelRef = useRef<HTMLElement | null>(null);
  const mobileMenuCloseRef = useRef<HTMLButtonElement | null>(null);
  const mobileActionsRef = useRef<HTMLDivElement | null>(null);
  const mobileActionsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mobileActionsMenuRef = useRef<HTMLDivElement | null>(null);
  const mainContentRef = useRef<HTMLDivElement | null>(null);
  const restoreMobileMenuFocusRef = useRef(false);
  const router = useRouter();
  const pathname = usePathname();
  const supabase = useSupabase();
  const { ready: authReady, hasSession } = useSupabaseSessionReady();
  const currentTab = getCurrentTab(pathname);

  useEffect(() => {
    if (!authReady) return;

    if (!hasSession) {
      router.replace('/');
      return;
    }

    let cancelled = false;

    const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

    async function loadLegacyProfileWithRetry(userId: string) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const directResult = await supabase
          .from('profiles')
          .select('*')
          .eq('id', userId)
          .maybeSingle();

        if (directResult.data) return directResult;

        // Workspace RLS must not strand an otherwise valid authenticated
        // session. The RPC can only return the profile identified by auth.uid().
        const rpcResult = await supabase
          .rpc('get_my_dashboard_profile')
          .maybeSingle();

        if (rpcResult.data) return rpcResult;
        if (directResult.error || rpcResult.error) {
          return {
            data: null,
            error: directResult.error || rpcResult.error,
          };
        }
        if (attempt < 2) await wait(250 * (attempt + 1));
      }

      return { data: null, error: null };
    }

    async function load() {
      setLoading(true);
      setAccessError('');

      let serverPayload = readDashboardBootstrap(null);
      let serverResponse: Response | null = null;
      try {
        serverResponse = await fetch('/api/auth/profile', {
          cache: 'no-store',
        });
        serverPayload = readDashboardBootstrap(await serverResponse.json().catch(() => null));
      } catch (error) {
        console.warn('[dashboard-layout] bundled bootstrap request failed', error);
      }

      if (cancelled) return;

      if (serverResponse?.status === 401) {
        router.replace('/');
        return;
      }

      const bundledProfile = serverResponse?.ok ? serverPayload.profile : null;
      let data = bundledProfile;
      let profileError: PostgrestError | null = null;
      let fallbackUserId: string | null = null;

      // Compatibility fallback for transient API failures and rolling deploys.
      // The normal path above returns profile, workspace and permissions in one
      // request; these client-side lookups are only used if that bundle is not
      // available.
      if (!data) {
        const {
          data: { user },
          error: userError,
        } = await supabase.auth.getUser();

        if (cancelled) return;
        if (userError || !user) {
          router.replace('/');
          return;
        }

        fallbackUserId = user.id;
        const legacyProfile = await loadLegacyProfileWithRetry(user.id);
        data = readDashboardProfile(legacyProfile.data);
        profileError = legacyProfile.error;
      }

      if (cancelled) return;

      if (profileError || !data) {
        console.warn('[dashboard-layout] profile lookup failed', {
          userId: fallbackUserId,
          message: profileError?.message ?? null,
          code: profileError?.code ?? null,
        });
        setAccessError('Profil dashboard tidak ditemukan atau gagal dimuat. Silakan hubungi owner.');
        setLoading(false);
        return;
      }

      setProfile(data);

      if (data.role === 'pending') {
        setWorkspaceBootstrap(null);
        setPermissions(new Set());
        setManualAdSpendEnabled(false);
        setLoading(false);
        return;
      }

      // Bundled permissions and feature flags belong to the workspace from the same response.
      let workspaceData = bundledProfile ? serverPayload.workspaceBootstrap : null;
      const bundledPermissions = workspaceData ? serverPayload.permissions : null;
      const bundledManualAdSpendEnabled = workspaceData !== null && serverPayload.manualAdSpendEnabled;

      if (!workspaceData) {
        const workspaceResponse = await fetch('/api/workspaces', {
          cache: 'no-store',
        });
        const workspacePayload: unknown = await workspaceResponse.json().catch(() => null);
        if (cancelled) return;
        workspaceData = readWorkspaceBootstrap(workspacePayload);
        const workspaceError = readBootstrapError(workspacePayload);

        if (!workspaceResponse.ok || !workspaceData || workspaceError) {
          setAccessError(
            workspaceError || serverPayload.error ||
              'Workspace dashboard gagal dimuat. Silakan hubungi owner.',
          );
          setLoading(false);
          return;
        }
      }

      setWorkspaceBootstrap(workspaceData);
      setManualAdSpendEnabled(bundledManualAdSpendEnabled);
      const membershipRole = workspaceData.activeWorkspace.membershipRole;
      const effectiveRole =
        data.role === 'owner' || membershipRole === 'workspace_owner'
          ? 'owner'
          : membershipRole || data.role;

      if (effectiveRole === 'owner') {
        setPermissions(new Set());
      } else if (bundledPermissions) {
        setPermissions(new Set(bundledPermissions));
      } else {
        const { data: perms, error: permsError } = await supabase
          .from('workspace_role_permissions')
          .select('permission_key')
          .eq('workspace_id', workspaceData.activeWorkspace.id)
          .eq('role', effectiveRole);

        if (cancelled) return;

        if (permsError) {
          setAccessError('Permission dashboard gagal dimuat. Silakan coba lagi atau hubungi owner.');
          setLoading(false);
          return;
        }

        setPermissions(new Set((perms ?? []).map((row) => row.permission_key)
          .filter((key): key is string => typeof key === 'string' && key !== 'user:marketplace-data-parser')));
      }
      setLoading(false);
    }
    load().catch((error: unknown) => {
      if (cancelled) return;
      console.warn('[dashboard-layout] workspace or permission request failed', error);
      setAccessError('Workspace dashboard gagal dimuat. Silakan hubungi owner.');
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [authReady, hasSession, router, supabase]);

  const accessRole = useMemo(() => {
    if (!profile) return null;
    if (
      profile.role === 'owner' ||
      workspaceBootstrap?.activeWorkspace?.membershipRole === 'workspace_owner'
    ) {
      return 'owner';
    }
    return workspaceBootstrap?.activeWorkspace?.membershipRole || profile.role;
  }, [profile, workspaceBootstrap]);

  const accessibleTabIds = useMemo(() => {
    if (!accessRole || accessRole === 'pending') return [];
    const ids = getOrderedAccessibleTabIds(accessRole, permissions);
    const workspace = workspaceBootstrap?.activeWorkspace;
    return workspace
      ? ids.filter((tabId) => isWorkspaceModuleEnabled(workspace, tabId)
          && (tabId !== 'manual-ad-spend' || manualAdSpendEnabled)
          && (tabId !== 'marketplace-data-parser' || isWorkspaceModuleEnabled(workspace, 'channels'))
          && (!['meta-funnels', 'manual-ad-spend'].includes(tabId) || isWorkspaceModuleEnabled(workspace, 'marketing')))
      : ids;
  }, [accessRole, permissions, workspaceBootstrap, manualAdSpendEnabled]);

  // Close mobile menu on route change
  useEffect(() => {
    restoreMobileMenuFocusRef.current = false;
    setMobileMenuOpen(false);
    setMobileActionsOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!mobileActionsOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (!mobileActionsRef.current?.contains(event.target as Node)) {
        setMobileActionsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMobileActionsOpen(false);
      mobileActionsTriggerRef.current?.focus();
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.requestAnimationFrame(() => {
      mobileActionsMenuRef.current
        ?.querySelector<HTMLButtonElement>('button:not([disabled])')
        ?.focus();
    });

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [mobileActionsOpen]);

  // Treat the mobile navigation as a modal surface: contain focus, support
  // Escape, hide the background from assistive technology, and restore focus.
  useEffect(() => {
    if (!mobileMenuOpen) return;

    const previouslyFocused = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : mobileMenuTriggerRef.current;
    const mainContent = mainContentRef.current;
    restoreMobileMenuFocusRef.current = true;
    document.body.style.overflow = 'hidden';
    mobileMenuCloseRef.current?.focus();
    mainContent?.setAttribute('inert', '');
    mainContent?.setAttribute('aria-hidden', 'true');

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setMobileMenuOpen(false);
        return;
      }

      if (event.key !== 'Tab') return;
      const panel = mobileMenuPanelRef.current;
      if (!panel) return;

      const focusable = Array.from(panel.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((element) => !element.hasAttribute('hidden'));
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
      mainContent?.removeAttribute('inert');
      mainContent?.removeAttribute('aria-hidden');
      if (restoreMobileMenuFocusRef.current && previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
      restoreMobileMenuFocusRef.current = false;
    };
  }, [mobileMenuOpen]);

  useEffect(() => {
    if (!profile || loading) return;
    if (accessRole === 'pending' || accessRole === 'owner') return;
    if (accessibleTabIds.length === 0) return;
    if (!accessibleTabIds.includes(currentTab)) {
      router.replace(getTabPath(accessibleTabIds[0]));
    }
  }, [profile, accessRole, loading, currentTab, accessibleTabIds, router]);

  const handleLogout = async () => {
    await supabase.auth.signOut();
    router.push('/');
  };

  const navigateTo = (tabId: string, parentId: string | null = null) => {
    restoreMobileMenuFocusRef.current = false;
    setNavigationParent(parentId);
    router.push(getTabPath(tabId));
    setMobileMenuOpen(false);
  };

  const goHome = () => {
    if (accessRole === 'owner') { navigateTo('overview'); return; }
    navigateTo(accessibleTabIds[0] || 'overview');
  };

  const isPending = accessRole === 'pending';

  let visibleTabs = accessRole && !isPending
    ? buildVisibleTabs(accessRole, permissions)
    : [];
  if (workspaceBootstrap?.activeWorkspace) {
    const workspace = workspaceBootstrap.activeWorkspace;
    visibleTabs = visibleTabs
      .filter((tab) => isWorkspaceModuleEnabled(workspace, tab.id))
      .map((tab) => ({
        ...tab,
        children: tab.children?.filter((child) => isWorkspaceModuleEnabled(workspace, child.id)
          && (child.id !== 'manual-ad-spend' || (manualAdSpendEnabled && isWorkspaceModuleEnabled(workspace, 'marketing')))),
      }));
  }

  const showDatePicker = !['admin', 'finance', 'customers', 'brand-analysis', 'warehouse', 'warehouse-settings', 'financial-report', 'cashflow', 'financial-settings', 'fixed-costs', 'marketplace-intake', 'manual-ad-spend', 'marketplace-data-parser'].includes(currentTab)
    && !(pathname.startsWith('/dashboard/meta-funnels') && !isMetaReportPath(pathname));
  const canSyncSheets = accessRole === 'owner' || permissions.has('admin:daily');
  const canSyncMeta = accessRole === 'owner' || permissions.has('admin:meta');
  const showRefreshButton = canSyncSheets || canSyncMeta;

  if (loading) {
    return (
      <div style={{ minHeight:'100vh', display:'flex', alignItems:'center', justifyContent:'center', background:'var(--bg)' }}>
        <div className="spinner" style={{ width:32, height:32, border:'3px solid var(--border)', borderTop:'3px solid var(--accent)', borderRadius:'50%' }} />
      </div>
    );
  }

  if (accessError || (!isPending && accessRole !== 'owner' && accessibleTabIds.length === 0)) {
    return (
      <div style={{ minHeight:'100vh', background:'var(--bg)', display:'flex', alignItems:'center', justifyContent:'center', padding:20 }}>
        <div style={{ background:'var(--card)', border:'1px solid var(--border)', borderRadius:16, padding:40, textAlign:'center', maxWidth:460 }}>
          <div style={{ fontSize:48, marginBottom:16 }}>🔒</div>
          <h1 style={{ margin:'0 0 8px', fontSize:20, fontWeight:700 }}>Akses Dashboard Tidak Tersedia</h1>
          <p style={{ margin:'0 0 24px', color:'var(--dim)', fontSize:14, lineHeight:1.6 }}>
            {accessError || 'Akun ini belum memiliki permission tab dashboard. Silakan hubungi owner untuk mengaktifkan akses.'}
          </p>
          <button onClick={handleLogout} style={{ padding:'10px 24px', borderRadius:8, border:'1px solid var(--border)', background:'transparent', color:'var(--dim)', fontSize:13, cursor:'pointer', fontWeight:600 }}>
            Logout
          </button>
        </div>
      </div>
    );
  }

  if (isPending) {
    return (
      <div style={{ minHeight:'100vh', background:'var(--bg)', display:'flex', alignItems:'center', justifyContent:'center', padding:20 }}>
        <div style={{ background:'var(--card)', border:'1px solid var(--border)', borderRadius:16, padding:40, textAlign:'center', maxWidth:420 }}>
          <div style={{ fontSize:48, marginBottom:16 }}>⏳</div>
          <h1 style={{ margin:'0 0 8px', fontSize:20, fontWeight:700 }}>Menunggu Persetujuan</h1>
          <p style={{ margin:'0 0 24px', color:'var(--dim)', fontSize:14, lineHeight:1.6 }}>
            Akun Anda telah terdaftar. Silakan hubungi Owner untuk mengaktifkan akses dashboard.
          </p>
          <button onClick={handleLogout} style={{ padding:'10px 24px', borderRadius:8, border:'1px solid var(--border)', background:'transparent', color:'var(--dim)', fontSize:13, cursor:'pointer', fontWeight:600 }}>
            Logout
          </button>
        </div>
      </div>
    );
  }


  if (!workspaceBootstrap || !accessRole) {
    return (
      <div style={{ minHeight:'100vh', display:'flex', alignItems:'center', justifyContent:'center', background:'var(--bg)' }}>
        <div style={{ color:'var(--dim)', fontSize:13 }}>Workspace belum tersedia.</div>
      </div>
    );
  }

  const sidebarW = sidebarCollapsed ? 64 : 250;
  const workspaceBrandName = String(
    workspaceBootstrap?.activeWorkspace?.name || 'Workspace',
  ).replace(/\s+Workspace$/i, '');
  const workspaceBrandInitial = workspaceBrandName.slice(0, 1).toUpperCase() || 'W';

  // ── Shared sidebar content (used by both desktop and mobile) ──
  function SidebarNav({ role, isMobile = false }: { role: string; isMobile?: boolean }) {
    // Shared destinations appear once in the flat mobile menu.
    const flatTabs = isMobile
      ? getMobileTabs(visibleTabs, role, permissions)
      : visibleTabs;
    const activeParent = getActiveParentId(visibleTabs, currentTab, navigationParent, role);

    // Pre-compute group boundaries
    const tabsWithGroupInfo = flatTabs.map((t, idx) => {
      const prevGroup = idx > 0 ? flatTabs[idx - 1].group : null;
      const showGroupHeader = t.group && t.group !== prevGroup;
      const showSpacer = !t.group && prevGroup;
      return { ...t, showGroupHeader, showSpacer };
    });

    return (
      <>
        {/* Nav Items */}
        <nav style={{
          flex:1,
          minHeight:0,
          padding:'8px 8px',
          display:'flex',
          flexDirection:'column',
          gap:2,
          overflowY:'auto',
          overscrollBehavior:'contain',
          WebkitOverflowScrolling:'touch',
        }}>
          {tabsWithGroupInfo.map((t, idx) => {
            const childTabs = t.children;
            const hasChildren = childTabs && childTabs.length > 0;
            const parentAccessible = canAccessLayoutTab(role, t, permissions);
            const active = currentTab === t.id;
            const childActive = hasChildren && activeParent === t.id;
            const isExpanded = expandedMenus[t.id] || childActive;
            const collapsed = !isMobile && sidebarCollapsed;

            return (
              <div key={t.id}>
                {t.showGroupHeader && !collapsed && (
                  <div style={{
                    padding: idx === 0 ? '4px 12px 6px' : '16px 12px 6px',
                    fontSize:11,
                    fontWeight:600,
                    textTransform:'uppercase',
                    letterSpacing:'0.05em',
                    color:'var(--dim)',
                  }}>
                    {t.group}
                  </div>
                )}
                {t.showSpacer && !collapsed && <div style={{ height:16 }} />}
                <button
                  type="button"
                  onClick={() => {
                    if (hasChildren) {
                      if (collapsed && !isMobile && !parentAccessible) {
                        setSidebarCollapsed(false);
                        setExpandedMenus(prev => ({ ...prev, [t.id]: true }));
                        return;
                      }

                      if (!collapsed) {
                        if (parentAccessible) {
                          navigateTo(t.id);
                        }
                        if (!isMobile) {
                          setExpandedMenus(prev => ({ ...prev, [t.id]: !prev[t.id] && !childActive }));
                        }
                        return;
                      }

                      if (parentAccessible) {
                        navigateTo(t.id);
                      }
                      return;
                    }

                    if (parentAccessible) {
                      navigateTo(t.id);
                    }
                  }}
                  title={collapsed ? t.label : undefined}
                  aria-current={active ? 'page' : undefined}
                  aria-expanded={hasChildren ? isExpanded : undefined}
                  aria-controls={hasChildren ? `sidebar-children-${t.id}` : undefined}
                  style={{
                    display:'flex',
                    alignItems:'center',
                    gap:12,
                    padding: collapsed ? '10px 0' : '10px 12px',
                    justifyContent: collapsed ? 'center' : 'flex-start',
                    borderRadius:8,
                    border:'none',
                    cursor:'pointer',
                    fontSize:14,
                    fontWeight: (active || childActive) ? 600 : 500,
                    background: active ? 'var(--sidebar-active)' : 'transparent',
                    color: (active || childActive) ? 'var(--accent)' : 'var(--text-secondary)',
                    transition:'all 0.15s ease',
                    whiteSpace:'nowrap',
                    width:'100%',
                  }}
                >
                  <TabIcon id={t.id} size={20} />
                  {(isMobile || !sidebarCollapsed) && (
                    <>
                      <span style={{ flex:1, textAlign:'left' }}>{t.label}</span>
                      {hasChildren && (
                        <svg
                          width="16" height="16" viewBox="0 0 24 24" fill="none"
                          stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                          style={{
                            transition:'transform 0.2s ease',
                            transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)',
                            flexShrink:0,
                          }}
                          aria-hidden="true"
                          focusable="false"
                        >
                          <polyline points="6 9 12 15 18 9"/>
                        </svg>
                      )}
                    </>
                  )}
                </button>

                {/* Submenu children */}
                {hasChildren && isExpanded && !collapsed && (
                  <div id={`sidebar-children-${t.id}`} style={{ display:'flex', flexDirection:'column', gap:1, marginTop:2 }}>
                    {childTabs.map(child => {
                      const childIsActive = currentTab === child.id && activeParent === t.id;
                      return (
                        <button
                          type="button"
                          key={child.id}
                          onClick={() => navigateTo(child.id, t.id)}
                          aria-current={childIsActive ? 'page' : undefined}
                          style={{
                            display:'flex',
                            alignItems:'center',
                            gap:8,
                            padding:'8px 12px 8px 20px',
                            borderRadius:6,
                            border:'none',
                            cursor:'pointer',
                            fontSize:13,
                            fontWeight: childIsActive ? 600 : 400,
                            background: childIsActive ? 'var(--sidebar-active)' : 'transparent',
                            color: childIsActive ? 'var(--accent)' : 'var(--text-secondary)',
                            transition:'all 0.15s ease',
                            whiteSpace:'nowrap',
                            width:'100%',
                          }}
                        >
                          <span style={{ color:'var(--dim)', fontSize:14, marginRight:2 }}>↳</span>
                          <span>{child.label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* Logout at bottom */}
        <div style={{ padding:'12px 8px', flexShrink:0 }}>
          <button
            type="button"
            onClick={handleLogout}
            style={{
              display:'flex', alignItems:'center', gap:12, width:'100%',
              padding: (!isMobile && sidebarCollapsed) ? '10px 0' : '10px 12px',
              justifyContent: (!isMobile && sidebarCollapsed) ? 'center' : 'flex-start',
              borderRadius:8, border:'none', cursor:'pointer',
              background:'transparent', color:'var(--dim)', fontSize:14, fontWeight:500,
            }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>
            </svg>
            {(isMobile || !sidebarCollapsed) && <span>Logout</span>}
          </button>
        </div>
      </>
    );
  }

  return (
    <WorkspaceProvider initial={workspaceBootstrap}>
    <PermissionsProvider role={accessRole} permissions={permissions}>
    <DateRangeProvider>
      <ActiveBrandsProvider>
      <div style={{ minHeight:'100vh', background:'var(--bg)', display:'flex' }}>
        <a className="skip-link" href="#dashboard-main-content" tabIndex={mobileMenuOpen ? -1 : undefined} aria-hidden={mobileMenuOpen || undefined}>
          Langsung ke konten utama
        </a>

        {/* ═══ DESKTOP SIDEBAR ═══ */}
        <aside className="desktop-sidebar" style={{
          width: sidebarW,
          height:'100dvh',
          maxHeight:'100dvh',
          background:'var(--sidebar-bg)',
          borderRight:'1px solid var(--border)',
          display:'flex',
          flexDirection:'column',
          overflow:'hidden',
          position:'fixed',
          top:0,
          left:0,
          zIndex:45,
          transition:'width 0.2s ease',
        }}>
          {/* Logo */}
          <div style={{
            padding: sidebarCollapsed ? '16px 0' : '16px 16px',
            display:'flex',
            alignItems:'center',
            justifyContent: sidebarCollapsed ? 'center' : 'space-between',
            gap:10,
            minHeight:57,
          }}>
            <button type="button" onClick={goHome} aria-label={`Buka dashboard ${workspaceBrandName} BI`} style={{ display:'flex', alignItems:'center', gap:10, border:'none', background:'transparent', color:'inherit', padding:0, cursor:'pointer' }}>
              <span aria-hidden="true" style={{
                width:32, height:32, borderRadius:8, flexShrink:0,
                background:'linear-gradient(135deg,#2563eb,#7c3aed)',
                display:'flex', alignItems:'center', justifyContent:'center',
                fontSize:15, fontWeight:800, color:'#fff',
              }}>{workspaceBrandInitial}</span>
              {!sidebarCollapsed && (
                <span style={{ fontSize:16, fontWeight:700, color:'var(--text)', whiteSpace:'nowrap' }}>{workspaceBrandName} BI</span>
              )}
            </button>
            {!sidebarCollapsed && (
              <button type="button" aria-label="Ciutkan navigasi samping" onClick={() => setSidebarCollapsed(true)} style={{
                background:'none', border:'none', cursor:'pointer', color:'var(--text-muted)', padding:4,
              }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M11 17l-5-5 5-5M18 17l-5-5 5-5"/>
                </svg>
              </button>
            )}
            {sidebarCollapsed && (
              <button type="button" aria-label="Luaskan navigasi samping" onClick={() => setSidebarCollapsed(false)} style={{
                border:'1px solid var(--border)', cursor:'pointer', color:'var(--text-muted)',
                padding:4, position:'absolute', right:-12, top:16,
                background:'var(--card)', borderRadius:'50%',
                width:24, height:24, display:'flex', alignItems:'center', justifyContent:'center',
              }}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M13 17l5-5-5-5M6 17l5-5-5-5"/>
                </svg>
              </button>
            )}
          </div>

          <SidebarNav role={accessRole} isMobile={false} />
        </aside>

        {/* ═══ MOBILE OVERLAY + SLIDE-OUT SIDEBAR ═══ */}
        {mobileMenuOpen && (
          <div
            ref={overlayRef}
            onClick={(e) => { if (e.target === overlayRef.current) setMobileMenuOpen(false); }}
            className="mobile-overlay"
            role="presentation"
            style={{
              position:'fixed', top:0, left:0, right:0, bottom:0,
              background:'var(--overlay-bg)',
              zIndex:100,
              backdropFilter:'blur(2px)',
            }}
          >
            <aside id="mobile-navigation-dialog" ref={mobileMenuPanelRef} role="dialog" aria-modal="true" aria-label={`Navigasi utama ${workspaceBrandName} BI`} style={{
              width:260,
              height:'100dvh',
              maxHeight:'100dvh',
              background:'var(--sidebar-bg)',
              borderRight:'1px solid var(--border)',
              display:'flex',
              flexDirection:'column',
              overflow:'hidden',
              animation:'slideIn 0.2s ease-out',
            }}>
              {/* Mobile sidebar header */}
              <div style={{
                padding:'16px 16px',
                display:'flex',
                alignItems:'center',
                justifyContent:'space-between',
                minHeight:57,
              }}>
                <button type="button" onClick={goHome} aria-label={`Buka dashboard ${workspaceBrandName} BI`} style={{ display:'flex', alignItems:'center', gap:10, cursor:'pointer', border:'none', background:'transparent', color:'inherit', padding:0 }}>
                  <span aria-hidden="true" style={{
                    width:32, height:32, borderRadius:8,
                    background:'linear-gradient(135deg,#2563eb,#7c3aed)',
                    display:'flex', alignItems:'center', justifyContent:'center',
                    fontSize:15, fontWeight:800, color:'#fff',
                  }}>{workspaceBrandInitial}</span>
                  <span style={{ fontSize:16, fontWeight:700, color:'var(--text)' }}>{workspaceBrandName} BI</span>
                </button>
                <button ref={mobileMenuCloseRef} type="button" aria-label="Tutup navigasi" onClick={() => setMobileMenuOpen(false)} style={{
                  background:'none', border:'none', cursor:'pointer', color:'var(--dim)', padding:11, width:44, height:44, display:'flex', alignItems:'center', justifyContent:'center',
                }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                  </svg>
                </button>
              </div>

              <SidebarNav role={accessRole} isMobile={true} />
            </aside>
          </div>
        )}

        {/* ═══ MAIN CONTENT ═══ */}
        <div ref={mainContentRef} className="main-content-area" style={{
          flex:1,
          minWidth:0,
          marginLeft: sidebarW,
          transition:'margin-left 0.2s ease',
          display:'flex',
          flexDirection:'column',
          minHeight:'100vh',
        }}>
          {/* Top Bar */}
          <header className="dashboard-topbar" style={{
            padding:'10px 16px',
            borderBottom:'1px solid var(--border)',
            display:'flex',
            alignItems:'center',
            justifyContent:'space-between',
            background:'var(--header-bg)',
            backdropFilter:'blur(8px)',
            position:'sticky',
            top:0,
            zIndex:40,
            minHeight:49,
            gap:8,
          }}>
            <div className="dashboard-topbar-menu" style={{ display:'flex', alignItems:'center', gap:12 }}>
              {/* Hamburger - mobile only */}
              <button ref={mobileMenuTriggerRef} type="button" className="mobile-hamburger" aria-label="Buka navigasi" aria-expanded={mobileMenuOpen} aria-controls="mobile-navigation-dialog" onClick={() => setMobileMenuOpen(true)} style={{
                display:'none', /* shown via CSS on mobile */
                background:'none', border:'none', cursor:'pointer', color:'var(--text-secondary)', padding:11, width:44, height:44, alignItems:'center', justifyContent:'center',
              }}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <line x1="3" y1="6" x2="21" y2="6"/>
                  <line x1="3" y1="12" x2="21" y2="12"/>
                  <line x1="3" y1="18" x2="21" y2="18"/>
                </svg>
              </button>
            </div>
            <div className="dashboard-toolbar" style={{ display:'flex', alignItems:'center', gap:8, flexShrink:0 }}>
              {showDatePicker && <div className="dashboard-date-control"><HeaderDatePicker /></div>}
              <WorkspaceSwitcher />
              {canAccessTab(accessRole, 'meta-funnels', permissions) && isWorkspaceModuleEnabled(workspaceBootstrap.activeWorkspace, 'marketing') && isWorkspaceModuleEnabled(workspaceBootstrap.activeWorkspace, 'meta-funnels') && <div className="dashboard-notifications-control"><MetaFunnelNotifications /></div>}
              <div ref={mobileActionsRef} className={`dashboard-mobile-actions${mobileActionsOpen ? ' is-open' : ''}`}>
                <button
                  ref={mobileActionsTriggerRef}
                  type="button"
                  className="dashboard-mobile-actions-trigger"
                  aria-label="Aksi lainnya"
                  aria-expanded={mobileActionsOpen}
                  aria-controls="dashboard-mobile-actions-menu"
                  onClick={() => setMobileActionsOpen((open) => !open)}
                >
                  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                    <circle cx="5" cy="12" r="1.7" />
                    <circle cx="12" cy="12" r="1.7" />
                    <circle cx="19" cy="12" r="1.7" />
                  </svg>
                </button>
                <div
                  id="dashboard-mobile-actions-menu"
                  ref={mobileActionsMenuRef}
                  className="dashboard-mobile-actions-menu"
                  role="group"
                  aria-label="Aksi lainnya"
                >
                  {showRefreshButton && (
                    <div className="dashboard-mobile-action-row">
                      <span className="dashboard-mobile-action-copy">
                        <strong>Sinkronkan data</strong>
                        <small>Google Sheets dan Meta Ads</small>
                      </span>
                      <RefreshViewsButton canSyncSheets={canSyncSheets} canSyncMeta={canSyncMeta} />
                    </div>
                  )}
                  <div className="dashboard-mobile-action-row">
                    <span className="dashboard-mobile-action-copy">
                      <strong>Tema tampilan</strong>
                      <small>Light, dark, atau default aplikasi</small>
                    </span>
                    <div className="dashboard-theme-control">
                      <ThemeToggle
                        preference={profileThemePreference(profile)}
                        onPreferenceSaved={(themePreference) => setProfile((current) => (current ? { ...current, theme_preference: themePreference } : current))}
                      />
                    </div>
                  </div>
                </div>
              </div>
              <div className="desktop-sidebar" style={{ fontSize:11, color:'var(--text-muted)', fontWeight:500 }}>
                {profile?.full_name || profile?.email}
              </div>
            </div>
          </header>

          {/* Content */}
          <main id="dashboard-main-content" tabIndex={-1} className="dashboard-content" style={{ padding:'16px 20px', maxWidth:1400, width:'100%', overflowX:'hidden', margin:'0 auto' }}>
            {accessRole === 'owner' || accessibleTabIds.includes(currentTab)
              ? children
              : <p role="status">{accessibleTabIds.length ? 'Mengalihkan ke halaman yang dapat diakses…' : 'Belum ada halaman yang dapat diakses. Silakan hubungi owner.'}</p>}
          </main>
        </div>
      </div>
      </ActiveBrandsProvider>
    </DateRangeProvider>
    </PermissionsProvider>
    </WorkspaceProvider>
  );
}

function TabIcon({ id, size = 18 }: { id: string; size?: number }) {
  const s = { width: size, height: size, style: { flexShrink: 0 } };
  switch(id) {
    case 'overview': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg>;
    case 'sales-channel-analysis': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 17 9 11 13 15 21 7"/><polyline points="15 7 21 7 21 13"/></svg>;
    case 'products': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/></svg>;
    case 'channels': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>;
    case 'marketing': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/></svg>;
    case 'meta-funnels': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M7 15v5a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-4"/><path d="M21 6V3"/></svg>;
    case 'manual-ad-spend': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L9 17l-4 1 1-4L16.5 3.5Z"/></svg>;
    case 'customers': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg>;
    case 'brand-analysis': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="2" width="20" height="20" rx="2"/><path d="M2 12h20"/><path d="M12 2v20"/><path d="M7 7h0"/><path d="M17 7h0"/><path d="M7 17h0"/><path d="M17 17h0"/></svg>;
    case 'finance': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/></svg>;
    case 'warehouse': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 8.35V20a2 2 0 01-2 2H4a2 2 0 01-2-2V8.35A2 2 0 013.26 6.5l8-3.2a2 2 0 011.48 0l8 3.2A2 2 0 0122 8.35z"/><path d="M6 18h12"/><path d="M6 14h12"/><rect x="6" y="10" width="12" height="12"/></svg>;
    case 'warehouse-settings': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z"/></svg>;
    case 'waba-management': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z"/></svg>;
    case 'ppic': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 14l2 2 4-4"/></svg>;
    case 'marketplace-data-parser':
    case 'marketplace-intake': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-4 3V7a2 2 0 0 1 2-2z"/><path d="M8 10h8"/><path d="M8 14h5"/></svg>;
    case 'business-settings': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 22V4a2 2 0 012-2h8a2 2 0 012 2v18Z"/><path d="M6 12H4a2 2 0 00-2 2v6a2 2 0 002 2h2"/><path d="M18 9h2a2 2 0 012 2v9a2 2 0 01-2 2h-2"/><path d="M10 6h4"/><path d="M10 10h4"/><path d="M10 14h4"/><path d="M10 18h4"/></svg>;
    case 'admin': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>;
    case 'financial-report': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>;
    case 'cashflow': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>;
    case 'financial-settings': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="1" y="4" width="22" height="16" rx="2"/><line x1="1" y1="10" x2="23" y2="10"/></svg>;
    case 'fixed-costs': return <svg {...s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 2h12v20l-3-2-3 2-3-2-3 2V2z"/><path d="M9 7h6"/><path d="M9 11h6"/><path d="M9 15h4"/></svg>;
    default: return null;
  }
}
