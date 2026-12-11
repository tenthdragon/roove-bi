import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import React, { type ComponentType } from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import type { SlaRow } from '../lib/sla-actions';
import { toneText } from '../lib/theme-tones';

const require = createRequire(import.meta.url);
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function loadModule<T>(path: string, dependencies: Record<string, unknown>): T {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const { outputText } = transpileModule(source, {
    compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', 'console', outputText)((name: string) => {
    assert.ok(name in dependencies, `Unexpected Order SLA dependency: ${name}`);
    return dependencies[name];
  }, exports, { error() {} });
  return exports as T;
}

type Period = { from: string; to: string };
type Request = Period & { workspaceId: string };
const december = { from: '2026-12-01', to: '2026-12-10' };
const november = { from: '2026-11-01', to: '2026-11-30' };
const october = { from: '2026-10-01', to: '2026-10-31' };
const shopee: SlaRow = {
  sales_channel: 'Shopee', payment_type: 'cod', orders: 3,
  avg_days: 4, median_days: 3, p90_days: 8, min_days: 1, max_days: 10,
};
const marketplace: SlaRow = {
  sales_channel: 'Shopee', payment_type: 'marketplace', orders: 1,
  avg_days: 8, median_days: 7, p90_days: 10, min_days: 3, max_days: 12,
};
const shopify: SlaRow = {
  sales_channel: 'Shopify', payment_type: 'bank_transfer', orders: 2,
  avg_days: 8, median_days: 7, p90_days: 9, min_days: 5, max_days: 12,
};

async function withSla(
  load: (request: Request) => SlaRow[] | Promise<SlaRow[]>,
  run: (view: {
    renderer: ReturnType<typeof create>;
    requests: Request[];
    update: (request: Request) => Promise<void>;
  }) => Promise<void>,
) {
  let workspaceId = 'roove';
  const requests: Request[] = [];
  const { default: ChannelSlaSection } = loadModule<{ default: ComponentType<Period> }>('../components/ChannelSlaSection.tsx', {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@/lib/sla-actions': {
      async fetchChannelSla(from: string, to: string) {
        const request = { workspaceId, from, to };
        requests.push(request);
        return load(request);
      },
    },
    '@/lib/WorkspaceContext': { useWorkspace: () => ({ activeWorkspace: { id: workspaceId } }) },
    '@/lib/theme-tones': { toneText },
  });
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(<ChannelSlaSection {...december} />); });
  try {
    await run({
      renderer,
      requests,
      async update({ workspaceId: nextWorkspace, ...period }) {
        workspaceId = nextWorkspace;
        await act(async () => { renderer.update(<ChannelSlaSection {...period} />); });
      },
    });
  } finally {
    await act(async () => { renderer.unmount(); });
  }
}

function textOf(node: ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('');
}

test('Order SLA renders weighted summaries and payment breakdown for each store', async () => {
  const unpaid = {
    ...marketplace, sales_channel: 'Manual', payment_type: 'no_payment',
    avg_days: 1, median_days: 1, p90_days: 1, min_days: 1, max_days: 1,
  };
  await withSla(() => [marketplace, shopify, unpaid, shopee], async ({ renderer, requests }) => {
    assert.deepEqual(requests, [{ workspaceId: 'roove', ...december }]);
    const overall = renderer.root.findAllByType('div').find(node => node.children[0] === 'Semua');
    assert.ok(overall?.parent);
    assert.match(textOf(overall.parent), /Semua5\.3d7 orders/);
    assert.doesNotMatch(textOf(renderer.root), /No Payment/);
    const breakdown = renderer.root.findByType('button');
    assert.equal(breakdown.props['aria-expanded'], false);
    await act(async () => { breakdown.props.onClick(); });
    assert.equal(breakdown.props['aria-expanded'], true);
    const rows = renderer.root.findByType('tbody').findAllByType('tr')
      .map(row => row.findAllByType('td').map(textOf));
    assert.deepEqual(rows, [
      ['Shopee', 'All', '4', '4d', '5d', '8.5d', '1d', '12d'],
      ['└', 'COD', '3', '3d', '4d', '8d', '1d', '10d'],
      ['└', 'Marketplace', '1', '7d', '8d', '10d', '3d', '12d'],
      ['Shopify', 'Bank Transfer', '2', '7d', '8d', '9d', '5d', '12d'],
      ['Manual', 'No Payment', '1', '1d', '1d', '1d', '1d', '1d'],
    ]);
  });
});

test('the RPC error shows a failed report and an empty RPC result shows the empty state', async () => {
  const { fetchChannelSla } = loadModule<typeof import('../lib/sla-actions')>('../lib/sla-actions.ts', {
    '@/lib/dashboard-access': {
      async requireDashboardTabAccess(tab: string, label: string) {
        assert.equal(tab, 'channels');
        assert.equal(label, 'Sales Channel');
        return { workspaceId: 'roove' };
      },
    },
    '@/lib/supabase-server': {
      createServiceSupabase: () => ({
        async rpc(name: string, params: { p_workspace_id: string; p_from: string; p_to: string }) {
          assert.equal(name, 'get_workspace_channel_sla');
          assert.equal(params.p_workspace_id, 'roove');
          if (params.p_from === december.from) {
            assert.equal(params.p_to, december.to);
            return { data: [shopee], error: null };
          }
          if (params.p_from === november.from) {
            assert.equal(params.p_to, november.to);
            return { data: null, error: { message: 'statement timeout' } };
          }
          assert.equal(params.p_from, october.from);
          assert.equal(params.p_to, october.to);
          return { data: [], error: null };
        },
      }),
    },
  });
  await withSla(({ from, to }) => fetchChannelSla(from, to), async ({ renderer, update }) => {
    assert.match(textOf(renderer.root), /Semua/);
    await update({ workspaceId: 'roove', ...november });
    assert.equal(textOf(renderer.root.findByProps({ role: 'alert' })), 'Gagal memuat data SLA.');
    assert.doesNotMatch(textOf(renderer.root), /Semua/);
    await update({ workspaceId: 'roove', ...october });
    assert.equal(textOf(renderer.root.findByProps({ role: 'status' })), 'Tidak ada data SLA untuk periode ini.');
  });
});

test('a late response cannot replace the SLA for a newer period', async () => {
  const slow = Promise.withResolvers<SlaRow[]>();
  await withSla(({ from }) => from === december.from ? slow.promise : [shopify], async ({ renderer, update }) => {
    await update({ workspaceId: 'roove', ...november });
    await act(async () => { slow.resolve([shopee]); });
    await act(async () => { renderer.root.findByType('button').props.onClick(); });
    const table = renderer.root.findByType('tbody');
    assert.match(textOf(table), /Shopify/);
    assert.doesNotMatch(textOf(table), /Shopee/);
  });
});

test('switching workspace reloads the same period and hides the previous workspace SLA', async () => {
  const apurva = Promise.withResolvers<SlaRow[]>();
  await withSla(({ workspaceId }) => workspaceId === 'roove' ? [shopee] : apurva.promise,
    async ({ renderer, requests, update }) => {
      await act(async () => { renderer.root.findByType('button').props.onClick(); });
      assert.match(textOf(renderer.root.findByType('tbody')), /Shopee/);
      await update({ workspaceId: 'apurva', ...december });
      assert.equal(textOf(renderer.root.findByProps({ role: 'status' })), 'Memuat data SLA...');
      assert.doesNotMatch(textOf(renderer.root), /Shopee/);
      await act(async () => { apurva.resolve([shopify]); });
      assert.match(textOf(renderer.root.findByType('tbody')), /Shopify/);
      assert.deepEqual(requests, [
        { workspaceId: 'roove', ...december },
        { workspaceId: 'apurva', ...december },
      ]);
    });
});
