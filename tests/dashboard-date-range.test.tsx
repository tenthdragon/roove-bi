import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import * as metaStatus from '../lib/meta-report-status';
import { getPresetRanges } from '../lib/utils';

const require = createRequire(import.meta.url);
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const today = '2026-12-01';
const compilerOptions = { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022 };
const providerSource = transpileModule(
  readFileSync(new URL('../lib/DateRangeContext.tsx', import.meta.url), 'utf8'),
  { compilerOptions },
).outputText;
const pickerSource = transpileModule(
  readFileSync(new URL('../components/DateRangePicker.tsx', import.meta.url), 'utf8'),
  { compilerOptions },
).outputText;

type DateQuery = { workspaceId: string; ascending: boolean };
type DateResponse = { data: unknown; error?: Error };

async function withDashboardRange(
  loadDate: (query: DateQuery) => DateResponse | Promise<DateResponse>,
  run: (dashboard: {
    renderer: ReturnType<typeof create>;
    queries: DateQuery[];
    state: () => ReturnType<typeof import('../lib/DateRangeContext').useDateRange>;
    update: (workspaceId: string) => Promise<void>;
  }) => Promise<void>,
  path = '/dashboard',
) {
  let workspaceId = 'roove';
  const queries: DateQuery[] = [];
  const supabase = {
    from(table: string) {
      assert.equal(table, 'daily_product_summary');
      return { select(column: string) {
        assert.equal(column, 'date');
        return { eq(key: string, id: string) {
          assert.equal(key, 'workspace_id');
          return { order(sortKey: string, { ascending }: { ascending: boolean }) {
            assert.equal(sortKey, 'date');
            return { async limit(count: number) {
              assert.equal(count, 1);
              const query = { workspaceId: id, ascending };
              queries.push(query);
              return loadDate(query);
            } };
          } };
        } };
      } };
    },
  };
  const dependencies: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/navigation': { usePathname: () => path },
    './meta-report-status': metaStatus,
    '@/lib/meta-report-status': metaStatus,
    './sync-schedule': { getTodayWIB: () => today },
    '@/lib/sync-schedule': { getTodayWIB: () => today },
    '@/lib/utils': { getPresetRanges: () => getPresetRanges(new Date(`${today}T12:00:00+07:00`)) },
    '@/lib/supabase-browser': { useSupabase: () => supabase },
    '@/lib/WorkspaceContext': { useWorkspace: () => ({ activeWorkspace: { id: workspaceId } }) },
  };
  const mockRequire = (name: string) => {
    assert.ok(name in dependencies, `Unexpected date filter dependency: ${name}`);
    return dependencies[name];
  };
  const provider = {} as typeof import('../lib/DateRangeContext');
  const picker = {} as typeof import('../components/DateRangePicker');
  new Function('require', 'exports', providerSource)(mockRequire, provider);
  new Function('require', 'exports', 'document', 'window', pickerSource)(
    mockRequire, picker,
    { addEventListener() {}, removeEventListener() {} },
    { requestAnimationFrame: (callback: () => void) => callback() },
  );

  let rangeState: ReturnType<typeof provider.useDateRange> | undefined;
  function Filter() {
    rangeState = provider.useDateRange();
    const { dateRange, dateExtent, setDateRange } = rangeState;
    if (!dateRange.from) return null;
    return <picker.default {...dateRange} {...dateExtent} onChange={setDateRange} completedDaysOnly={path.startsWith('/dashboard/meta-funnels')} />;
  }

  const tree = () => <provider.DateRangeProvider><Filter /></provider.DateRangeProvider>;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(tree()); });
  try {
    await run({
      renderer,
      queries,
      state() {
        assert.ok(rangeState);
        return rangeState;
      },
      async update(id) {
        workspaceId = id;
        await act(async () => { renderer.update(tree()); });
      },
    });
  } finally {
    await act(async () => { renderer.unmount(); });
  }
}

function result(date: string): DateResponse {
  return { data: [{ date }] };
}

test('dashboard reports default to the latest data month and the picker can select all data', async () => {
  await withDashboardRange(
    ({ ascending }) => result(ascending ? '2026-02-03' : '2026-11-24'),
    async ({ renderer, queries, state }) => {
      assert.deepEqual(state().dateRange, { from: '2026-11-01', to: '2026-11-24' });
      assert.deepEqual(queries, [
        { workspaceId: 'roove', ascending: true },
        { workspaceId: 'roove', ascending: false },
      ]);
      await act(async () => { renderer.root.findByProps({ className: 'date-range-trigger' }).props.onClick(); });
      const allData = renderer.root.findAllByType('button').find((button) => button.children.join('').startsWith('Semua Data'));
      assert.ok(allData);
      await act(async () => { allData.props.onClick(); });
      assert.deepEqual(state().dateRange, { from: '2026-02-03', to: '2026-11-24' });
      assert.equal(renderer.root.findAllByProps({ role: 'dialog' }).length, 0);
    },
  );
});

test('Meta reports default through yesterday in WIB and allow a custom range through today', async () => {
  await withDashboardRange(
    ({ ascending }) => result(ascending ? '2026-10-01' : '2026-11-24'),
    async ({ renderer, state }) => {
      assert.deepEqual(state().dateRange, { from: '2026-11-01', to: '2026-11-30' });
      assert.equal(state().dateExtent.latest, today);
      await act(async () => { renderer.root.findByProps({ className: 'date-range-trigger' }).props.onClick(); });
      const end = renderer.root.findByProps({ 'aria-label': 'Tanggal akhir' });
      assert.equal(end.props.max, today);
      await act(async () => { end.props.onChange({ target: { value: '2026-12-02' } }); });
      assert.deepEqual(state().dateRange, { from: '2026-11-01', to: today });
    },
    '/dashboard/meta-funnels/brand/brand-a',
  );
});

test('workspace changes clear the old range and ignore late results from another workspace', async () => {
  const slow = Promise.withResolvers<DateResponse>();
  await withDashboardRange(
    ({ workspaceId }) => {
      if (workspaceId === 'apurva') return slow.promise;
      return result(workspaceId === 'roove' ? '2026-09-14' : '2026-11-25');
    },
    async ({ state, update, queries }) => {
      assert.equal(state().dateRange.to, '2026-09-14');
      await update('apurva');
      assert.deepEqual(state().dateRange, { from: '', to: '' });
      assert.deepEqual(state().dateExtent, { earliest: '', latest: '' });
      assert.equal(state().loading, true);
      await update('another-workspace');
      assert.equal(state().dateRange.to, '2026-11-25');
      await act(async () => { slow.resolve(result('2026-10-12')); });
      assert.deepEqual(state().dateRange, { from: '2026-11-01', to: '2026-11-25' });
      assert.equal(state().dateExtent.latest, '2026-11-25');
      assert.deepEqual(queries.map(({ workspaceId }) => workspaceId), [
        'roove', 'roove', 'apurva', 'apurva', 'another-workspace', 'another-workspace',
      ]);
    },
  );
});

test('an unavailable date query releases loading with the current WIB month', async () => {
  await withDashboardRange(
    async () => { throw new Error('Test connection failure'); },
    async ({ state }) => {
      assert.deepEqual(state().dateRange, { from: '2026-12-01', to: today });
      assert.deepEqual(state().dateExtent, { earliest: '', latest: '' });
      assert.equal(state().loading, false);
    },
  );
});
