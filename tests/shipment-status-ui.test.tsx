import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import React, { type ComponentType } from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import type { ShipmentChannelRow } from '../lib/shipment-actions';
import { toneText } from '../lib/theme-tones';
import { CHANNEL_COLORS, fmtCompact } from '../lib/utils';

const require = createRequire(import.meta.url);
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { outputText } = transpileModule(
  readFileSync(new URL('../components/ShipmentStatusSection.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022 } },
);

type Period = { from: string; to: string };
type Request = Period & { workspaceId: string };
const december: Period = { from: '2026-12-01', to: '2026-12-10' };
const november: Period = { from: '2026-11-01', to: '2026-11-30' };
const shopee: ShipmentChannelRow = {
  sales_channel: 'Shopee',
  completed_orders: 2, completed_revenue: 200_000,
  in_transit_orders: 0, in_transit_revenue: 0,
  returned_orders: 1, returned_revenue: 100_000,
  overdue_orders: 6, overdue_revenue: 600_000,
};
const tikTok: ShipmentChannelRow = {
  sales_channel: 'TikTok Shop',
  completed_orders: 4, completed_revenue: 400_000,
  in_transit_orders: 2, in_transit_revenue: 200_000,
  returned_orders: 1, returned_revenue: 100_000,
  overdue_orders: 1, overdue_revenue: 100_000,
};

async function withShipmentStatus(
  load: (request: Request) => ShipmentChannelRow[] | Promise<ShipmentChannelRow[]>,
  run: (view: {
    renderer: ReturnType<typeof create>;
    requests: Request[];
    update: (request: Request) => Promise<void>;
  }) => Promise<void>,
) {
  let workspaceId = 'roove';
  const requests: Request[] = [];
  const dependencies: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@/lib/shipment-actions': {
      async fetchShipmentStatus(from: string, to: string) {
        const request = { workspaceId, from, to };
        requests.push(request);
        return load(request);
      },
    },
    '@/lib/utils': { CHANNEL_COLORS, fmtCompact },
    '@/lib/theme-tones': { toneText },
    '@/lib/WorkspaceContext': { useWorkspace: () => ({ activeWorkspace: { id: workspaceId } }) },
  };
  const component = {} as { default: ComponentType<Period> };
  new Function('require', 'exports', 'console', outputText)((name: string) => {
    assert.ok(name in dependencies, `Unexpected Shipment Status dependency: ${name}`);
    return dependencies[name];
  }, component, { error() {} });

  const ShipmentStatusSection = component.default;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(<ShipmentStatusSection {...december} />); });
  try {
    await run({
      renderer,
      requests,
      async update({ workspaceId: nextWorkspaceId, ...period }) {
        workspaceId = nextWorkspaceId;
        await act(async () => { renderer.update(<ShipmentStatusSection {...period} />); });
      },
    });
  } finally {
    await act(async () => { renderer.unmount(); });
  }
}

function textOf(node: ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('');
}

test('Shipment Status preserves current-period totals and exposes overdue orders in the channel breakdown', async () => {
  await withShipmentStatus(() => [tikTok, shopee], async ({ renderer, requests }) => {
    assert.deepEqual(requests, [{ workspaceId: 'roove', ...december }]);
    const breakdown = renderer.root.findByType('button');
    assert.equal(breakdown.props['aria-expanded'], false);
    await act(async () => { breakdown.props.onClick(); });
    assert.equal(breakdown.props['aria-expanded'], true);

    const rows = renderer.root.findByType('tbody').findAllByType('tr')
      .map(row => row.findAllByType('td'));
    assert.deepEqual(rows.map(cells => textOf(cells[0])), ['Shopee', 'TikTok Shop', 'TOTAL']);
    assert.deepEqual(rows.map(cells => textOf(cells[1])), ['9', '8', '10']);
    assert.equal(textOf(rows[2][2].findAllByType('span')[1]), '60%');
    assert.equal(textOf(rows[2][5]), '7');
    const totalShipped = renderer.root.findAllByType('div').find(node => node.children[0] === 'Total Shipped');
    assert.ok(totalShipped?.parent);
    assert.match(textOf(totalShipped.parent), /Total Shipped10/);
    assert.ok(textOf(totalShipped.parent).includes(fmtCompact(1_000_000)));
  });
});

test('a failed period load clears old results and displays a different state from an empty period', async () => {
  await withShipmentStatus(({ from }) => {
    if (from === december.from) return [shopee];
    if (from === november.from) throw new Error('Shipment load failed');
    return [];
  }, async ({ renderer, update }) => {
    assert.match(JSON.stringify(renderer.toJSON()), /Total Shipped/);
    await update({ workspaceId: 'roove', ...november });
    assert.equal(textOf(renderer.root.findByProps({ role: 'alert' })), 'Gagal memuat data shipment.');
    assert.doesNotMatch(JSON.stringify(renderer.toJSON()), /Total Shipped/);
    await update({ workspaceId: 'roove', from: '2026-10-01', to: '2026-10-31' });
    assert.equal(textOf(renderer.root.findByProps({ role: 'status' })), 'Tidak ada data shipment untuk periode ini.');
  });
});

test('a late shipment response does not overwrite the newer period', async () => {
  const slow = Promise.withResolvers<ShipmentChannelRow[]>();
  await withShipmentStatus(({ from }) => from === december.from ? slow.promise : [tikTok],
    async ({ renderer, requests, update }) => {
      await update({ workspaceId: 'roove', ...november });
      await act(async () => { slow.resolve([shopee]); });
      await act(async () => { renderer.root.findByType('button').props.onClick(); });
      assert.match(textOf(renderer.root.findByType('tbody')), /TikTok Shop/);
      assert.doesNotMatch(textOf(renderer.root.findByType('tbody')), /Shopee/);
      assert.deepEqual(requests, [
        { workspaceId: 'roove', ...december },
        { workspaceId: 'roove', ...november },
      ]);
    });
});

test('changing workspace with the same dates reloads Shipment Status and hides the old rows while waiting', async () => {
  const apurva = Promise.withResolvers<ShipmentChannelRow[]>();
  await withShipmentStatus(({ workspaceId }) => workspaceId === 'roove' ? [shopee] : apurva.promise,
    async ({ renderer, requests, update }) => {
      await update({ workspaceId: 'apurva', ...december });
      assert.equal(textOf(renderer.root.findByProps({ role: 'status' })), 'Memuat data shipment...');
      assert.doesNotMatch(JSON.stringify(renderer.toJSON()), /Total Shipped/);
      await act(async () => { apurva.resolve([tikTok]); });
      await act(async () => { renderer.root.findByType('button').props.onClick(); });
      assert.match(textOf(renderer.root.findByType('tbody')), /TikTok Shop/);
      assert.doesNotMatch(textOf(renderer.root.findByType('tbody')), /Shopee/);
      assert.deepEqual(requests, [
        { workspaceId: 'roove', ...december },
        { workspaceId: 'apurva', ...december },
      ]);
    });
});
