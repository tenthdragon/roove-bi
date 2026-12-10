import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import * as bootstrap from '../lib/dashboard-bootstrap';
import * as navigation from '../lib/dashboard-navigation';
import * as theme from '../lib/theme-preference';
import * as utils from '../lib/utils';
import * as workspaces from '../lib/workspaces';

const require = createRequire(import.meta.url);
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const source = readFileSync(new URL('../app/dashboard/layout.tsx', import.meta.url), 'utf8');
const { outputText } = transpileModule(source, {
  compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022 },
});

const activeWorkspace: workspaces.AccessibleWorkspace = {
  id: 'workspace-a',
  slug: 'alpha',
  name: 'Alpha Workspace',
  status: 'active',
  settings: {},
  membershipRole: 'advertiser',
  isDefault: true,
};

const workspaceBootstrap: workspaces.WorkspaceBootstrap = {
  activeWorkspace,
  workspaces: [activeWorkspace],
  isPlatformOwner: false,
};

function respond(body: unknown, status = 200) {
  return Response.json(body, { status });
}

async function withDashboard(
  fetchResponse: (path: string) => Response | Promise<Response>,
  run: (state: {
    root: ReturnType<typeof create>['root'];
    requests: string[];
    redirects: string[];
    permissionScope: Array<[string, string]>;
    permissions: string[];
  }) => void,
  pathname = '/dashboard/channels',
) {
  const requests: string[] = [];
  const redirects: string[] = [];
  const permissionScope: Array<[string, string]> = [];
  const permissions: string[] = [];
  const router = { replace: (path: string) => redirects.push(path) };
  const supabase = {
    from(table: string) {
      assert.equal(table, 'workspace_role_permissions');
      return {
        select: () => ({
          eq(key: string, value: string) {
            permissionScope.push([key, value]);
            return {
              async eq(roleKey: string, role: string) {
                permissionScope.push([roleKey, role]);
                return { data: [{ permission_key: 'tab:channels' }, { permission_key: 'user:marketplace-data-parser' }] };
              },
            };
          },
        }),
      };
    },
  };
  const passChildren = ({ children }: { children: React.ReactNode }) => children;
  const imports: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/navigation': { useRouter: () => router, usePathname: () => pathname },
    '@/lib/supabase-browser': { useSupabase: () => supabase },
    '@/lib/utils': utils,
    '@/lib/dashboard-navigation': navigation,
    '@/lib/PermissionsContext': {
      PermissionsProvider(props: { role: string; permissions: Set<string>; children: React.ReactNode }) {
        permissions.splice(0, permissions.length, ...props.permissions);
        return props.children;
      },
    },
    '@/lib/DateRangeContext': { DateRangeProvider: passChildren, useDateRange: () => ({ dateRange: { from: '' } }) },
    '@/lib/ActiveBrandsContext': { ActiveBrandsProvider: passChildren },
    '@/components/DateRangePicker': { __esModule: true, default: () => null },
    '@/components/ThemeToggle': { __esModule: true, default: () => null },
    '@/components/MetaFunnelNotifications': { __esModule: true, default: () => null },
    '@/lib/useSupabaseSessionReady': { useSupabaseSessionReady: () => ({ ready: true, hasSession: true }) },
    '@/lib/WorkspaceContext': {
      WorkspaceProvider: passChildren,
      useWorkspace: () => ({ activeWorkspace, workspaces: [activeWorkspace] }),
    },
    '@/lib/workspaces': workspaces,
    '@/lib/dashboard-bootstrap': bootstrap,
    '@/lib/theme-preference': theme,
  };
  const exports = {} as { default: React.ComponentType<{ children: React.ReactNode }> };
  new Function('require', 'exports', 'fetch', outputText)((name: string) => {
    assert.ok(name in imports, `Unexpected dashboard dependency: ${name}`);
    return imports[name];
  }, exports, async (path: string) => {
    requests.push(path);
    return fetchResponse(path);
  });

  let dashboard: ReturnType<typeof create>;
  await act(async () => {
    dashboard = create(<exports.default><div id="protected-content">Channel report</div></exports.default>);
  });
  try {
    run({ root: dashboard!.root, requests, redirects, permissionScope, permissions });
  } finally {
    await act(async () => dashboard!.unmount());
  }
}

test('valid dashboard bundle renders the allowed page and keeps the user-level grant', async () => {
  const permissions = ['tab:channels', 'user:marketplace-data-parser'];
  await withDashboard(() => respond({
    profile: { role: 'advertiser', full_name: 'Test User' },
    workspaceBootstrap,
    permissions,
  }), (state) => {
    assert.equal(state.root.findAllByProps({ id: 'protected-content' }).length, 1);
    assert.deepEqual(state.permissions, permissions);
    assert.deepEqual(state.permissionScope, []);
    assert.deepEqual(state.requests, ['/api/auth/profile']);
  });
});

test('fallback scopes the permission lookup to the recovered workspace', async () => {
  await withDashboard((path) => path === '/api/auth/profile'
    ? respond({ profile: { role: 'advertiser' }, workspaceBootstrap: {}, permissions: ['tab:finance'] })
    : respond(workspaceBootstrap), (state) => {
    assert.equal(state.root.findAllByProps({ id: 'protected-content' }).length, 1);
    assert.deepEqual(state.permissions, ['tab:channels']);
    assert.deepEqual(state.permissionScope, [['workspace_id', 'workspace-a'], ['role', 'advertiser']]);
    assert.deepEqual(state.requests, ['/api/auth/profile', '/api/workspaces']);
  });
});

test('legacy workspace settings do not block a valid dashboard bootstrap', async () => {
  const legacyWorkspace = { ...activeWorkspace, id: 'workspace-b', status: 'provisioning', settings: [] };
  const bundle = { ...workspaceBootstrap, workspaces: [activeWorkspace, legacyWorkspace] };
  assert.deepEqual(bootstrap.readWorkspaceBootstrap(bundle)?.workspaces[1]?.settings, {});

  await withDashboard(() => respond({
    profile: { role: 'advertiser' },
    workspaceBootstrap: bundle,
    permissions: ['tab:channels'],
  }), (state) => {
    assert.equal(state.root.findAllByProps({ id: 'protected-content' }).length, 1);
    assert.deepEqual(state.requests, ['/api/auth/profile']);
  });
});

test('manual spend navigation uses the flag from the accepted workspace bundle', async () => {
  const profile = { role: 'owner' };
  const manualSpendPath = '/dashboard/manual-ad-spend';
  const findSpendLinks = (root: ReturnType<typeof create>['root']) => root.findAllByType('button')
    .filter((button) => button.findAllByType('span').some((label) => label.children[0] === 'Input Biaya Iklan'));

  await withDashboard(() => respond({ profile, workspaceBootstrap, manualAdSpendEnabled: true }), (state) => {
    assert.equal(findSpendLinks(state.root).length, 1);
  }, manualSpendPath);

  await withDashboard((path) => path === '/api/auth/profile'
    ? respond({ profile, workspaceBootstrap: {}, manualAdSpendEnabled: true })
    : respond(workspaceBootstrap), (state) => {
    assert.equal(state.root.findAllByProps({ id: 'protected-content' }).length, 1);
    assert.equal(findSpendLinks(state.root).length, 0);
    assert.deepEqual(state.requests, ['/api/auth/profile', '/api/workspaces']);
  }, manualSpendPath);
});

test('an empty workspace response denies access instead of rendering protected content', async () => {
  await withDashboard((path) => path === '/api/auth/profile'
    ? respond({ profile: { role: 'owner' } })
    : respond({}), (state) => {
    assert.equal(state.root.findAllByProps({ id: 'protected-content' }).length, 0);
    assert.equal(state.root.findByType('h1').children.join(''), 'Akses Dashboard Tidak Tersedia');
    assert.deepEqual(state.permissionScope, []);
  });
});

test('pending profiles and expired sessions stay out of the dashboard', async () => {
  await withDashboard(() => respond({ profile: { role: 'pending' }, workspaceBootstrap }), (state) => {
    assert.equal(state.root.findByType('h1').children.join(''), 'Menunggu Persetujuan');
    assert.equal(state.root.findAllByProps({ id: 'protected-content' }).length, 0);
    assert.deepEqual(state.requests, ['/api/auth/profile']);
  });

  await withDashboard(() => respond({ error: 'Sesi login tidak ditemukan.' }, 401), (state) => {
    assert.deepEqual(state.redirects, ['/']);
    assert.equal(state.root.findAllByProps({ id: 'protected-content' }).length, 0);
    assert.deepEqual(state.requests, ['/api/auth/profile']);
  });
});
