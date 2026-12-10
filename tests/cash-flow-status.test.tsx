import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import React, { type ComponentType } from 'react';
import { act, create } from 'react-test-renderer';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import type { CashFlowLive } from '../lib/cashflow-actions';
import { toneText } from '../lib/theme-tones';
import { fmtCompact } from '../lib/utils';

const require = createRequire(import.meta.url);
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { outputText } = transpileModule(
  readFileSync(new URL('../components/CashFlowSection.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022 } },
);

const totals: CashFlowLive = {
  cashReceived: 500_000, cashReceivedOrders: 5,
  spillOver: 250_000, spillOverOrders: 2,
  cashInProgress: 150_000, cashInProgressOrders: 3,
  overdue: 100_000, overdueOrders: 1,
};
type Request = { workspaceId: string; periodStart: string };

async function withCashFlow(
  load: (request: Request) => CashFlowLive | Promise<CashFlowLive>,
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
    '@/lib/cashflow-actions': {
      async fetchLiveCashFlow(periodStart: string) {
        const request = { workspaceId, periodStart };
        requests.push(request);
        return load(request);
      },
    },
    '@/lib/utils': { fmtCompact },
    '@/lib/theme-tones': { toneText },
    '@/lib/WorkspaceContext': { useWorkspace: () => ({ activeWorkspace: { id: workspaceId } }) },
  };
  const component = {} as { default: ComponentType<{ netSales: number; periodStart: string }> };
  new Function('require', 'exports', outputText)((name: string) => {
    assert.ok(name in dependencies, `Unexpected Cash Flow Status dependency: ${name}`);
    return dependencies[name];
  }, component);

  const CashFlowSection = component.default;
  const renderFor = (periodStart: string) => <CashFlowSection netSales={1_000_000} periodStart={periodStart} />;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(renderFor('2026-12-01')); });
  try {
    await run({
      renderer,
      requests,
      async update(request) {
        workspaceId = request.workspaceId;
        await act(async () => { renderer.update(renderFor(request.periodStart)); });
      },
    });
  } finally {
    await act(async () => { renderer.unmount(); });
  }
}

function cashInLabel(renderer: ReturnType<typeof create>) {
  return renderer.root.findByProps({ role: 'img' }).props['aria-label'];
}

test('Cash Flow Status renders cash received plus spillover and the per-channel breakdown', async () => {
  await withCashFlow(() => ({
    ...totals,
    byChannel: {
      cash_received: { Shopee: { total: 500_000, orders: 5 } },
      spill_over: { 'TikTok Shop': { total: 250_000, orders: 2 } },
    },
  }), async ({ renderer, requests }) => {
    assert.deepEqual(requests, [{ workspaceId: 'roove', periodStart: '2026-12-01' }]);
    assert.equal(cashInLabel(renderer), 'Total cash masuk 75.0 persen dari net sales');
    const breakdown = renderer.root.findByProps({ 'aria-controls': 'cash-flow-channel-breakdown' });
    assert.equal(breakdown.props['aria-expanded'], false);
    await act(async () => { breakdown.props.onClick(); });
    assert.equal(breakdown.props['aria-expanded'], true);
    const rows = renderer.root.findByType('table').findAllByType('tr').slice(1);
    assert.deepEqual(rows.map(row => row.findAllByType('td')[0].findAllByType('span').at(-1)?.children.join('')
      ?? row.findAllByType('td')[0].children.join('')), ['TikTok Shop', 'Shopee', 'Total']);
    const cells = rows[2].findAllByType('td');
    assert.equal(cells[1].findAllByType('div')[0].children.join(''), fmtCompact(500_000));
    assert.equal(cells[2].findAllByType('div')[0].children.join(''), fmtCompact(250_000));
  });
});

test('an action error can be retried without requiring a channel breakdown', async () => {
  let calls = 0;
  await withCashFlow(() => {
    calls += 1;
    if (calls === 1) throw new Error('Cash flow query failed');
    return totals;
  }, async ({ renderer, requests }) => {
    assert.match(JSON.stringify(renderer.toJSON()), /Cash flow query failed/);
    const retry = renderer.root.findByType('button');
    assert.equal(retry.children.join(''), 'Coba Lagi');
    await act(async () => { retry.props.onClick(); });
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], requests[1]);
    assert.equal(cashInLabel(renderer), 'Total cash masuk 75.0 persen dari net sales');
    assert.equal(renderer.root.findAllByProps({ 'aria-controls': 'cash-flow-channel-breakdown' }).length, 0);
  });
});

test('a late result cannot replace data for the newly selected month', async () => {
  const december = Promise.withResolvers<CashFlowLive>();
  await withCashFlow(({ periodStart }) => periodStart === '2026-12-01'
    ? december.promise
    : { ...totals, cashReceived: 250_000 }, async ({ renderer, update, requests }) => {
    assert.match(JSON.stringify(renderer.toJSON()), /Memuat data cash flow/);
    await update({ workspaceId: 'roove', periodStart: '2026-11-01' });
    assert.equal(cashInLabel(renderer), 'Total cash masuk 50.0 persen dari net sales');
    await act(async () => { december.resolve(totals); });
    assert.match(JSON.stringify(renderer.toJSON()), /Nov 2026/);
    assert.equal(cashInLabel(renderer), 'Total cash masuk 50.0 persen dari net sales');
    assert.deepEqual(requests.map(request => request.periodStart), ['2026-12-01', '2026-11-01']);
  });
});

test('switching workspace reloads the same month and prevents old data from appearing while it loads', async () => {
  const apurva = Promise.withResolvers<CashFlowLive>();
  await withCashFlow(({ workspaceId }) => workspaceId === 'roove' ? totals : apurva.promise,
    async ({ renderer, update, requests }) => {
      assert.equal(cashInLabel(renderer), 'Total cash masuk 75.0 persen dari net sales');
      await update({ workspaceId: 'apurva', periodStart: '2026-12-01' });
      assert.match(JSON.stringify(renderer.toJSON()), /Memuat data cash flow/);
      assert.equal(renderer.root.findAllByProps({ role: 'img' }).length, 0);
      await act(async () => { apurva.resolve({ ...totals, cashReceived: 50_000, spillOver: 0 }); });
      assert.equal(cashInLabel(renderer), 'Total cash masuk 5.0 persen dari net sales');
      assert.deepEqual(requests, [
        { workspaceId: 'roove', periodStart: '2026-12-01' },
        { workspaceId: 'apurva', periodStart: '2026-12-01' },
      ]);
    });
});
