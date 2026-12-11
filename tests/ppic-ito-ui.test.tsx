import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import * as tones from '../lib/theme-tones';

const require = createRequire(import.meta.url);
const { create, act } = require('react-test-renderer');
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const row = (name = 'Alpha') => ({
  product_id: 1, product_name: name, entity: 'RTI', category: 'fg',
  current_stock: 10, stock_value_hpp: 100, stock_value_price: 200,
  avg_out_per_day: 1, days_of_stock: 10,
  months: [{ year: 2026, month: 6, total_out: 30, total_in: 0, ito: 36 }],
});
const text = (node: any): string => node == null ? '' : typeof node === 'string' || typeof node === 'number'
  ? String(node) : (node.children ?? []).map(text).join('');
function deferred() {
  let resolve!: (rows: any[]) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<any[]>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
async function mount(t: any, load: (months: number, source: string) => Promise<any[]>) {
  const calls: any[][] = [];
  const stubs: Record<string, any> = {
    react: React, 'react/jsx-runtime': require('react/jsx-runtime'),
    '@/lib/actions': { getCurrentProfile: async () => ({ role: 'owner' }) },
    '@/lib/warehouse-product-actions': {}, '@/lib/theme-tones': tones,
    '@/lib/ppic-actions': { getITOData: (...args: [number, string]) => { calls.push(args); return load(...args); } },
  };
  const source = readFileSync(new URL('../app/dashboard/ppic/page.tsx', import.meta.url), 'utf8');
  const code = transpileModule(source, { compilerOptions: { jsx: JsxEmit.ReactJSX, module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 } }).outputText;
  const exports: any = {};
  new Function('require', 'exports', code)((name: string) => {
    assert.ok(name in stubs, `Unexpected dependency: ${name}`); return stubs[name];
  }, exports);
  let renderer: any;
  await act(async () => { renderer = create(React.createElement(exports.default)); });
  t.after(async () => { await act(async () => renderer.unmount()); });
  return {
    renderer, calls, content: () => text(renderer.root),
    click: async (label: string) => {
      const button = renderer.root.findAllByType('button').find((n: any) => text(n) === label);
      assert.ok(button, `Missing button: ${label}`);
      await act(async () => button.props.onClick());
    },
    months: async (value: number) => {
      await act(async () => renderer.root.findAllByType('select')[0].props.onChange({ target: { value: String(value) } }));
    },
  };
}

test('ITO shows failure instead of zero totals and retries the same selection', async t => {
  let fail = true;
  const pending = deferred();
  const page = await mount(t, async () => {
    if (fail) throw new Error('statement timeout');
    return pending.promise;
  });
  assert.deepEqual(page.calls, [[6, 'scalev']]);
  assert.match(page.content(), /Laporan ITO gagal dimuat/);
  assert.equal(page.renderer.root.findAllByProps({ role: 'alert' }).length, 1);
  assert.equal(page.renderer.root.findAllByType('table').length, 0);
  assert.ok(!page.content().includes('Nilai Stok (HPP)'));
  fail = false;
  await page.click('Coba lagi');
  assert.deepEqual(page.calls, [[6, 'scalev'], [6, 'scalev']]);
  assert.match(page.content(), /Memuat/);
  assert.ok(!page.content().includes('Coba lagi'));
  await act(async () => pending.resolve([row()]));
  assert.match(page.content(), /Alpha/);
  assert.match(page.content(), /Nilai Stok \(HPP\)/);
  assert.equal(page.renderer.root.findAllByProps({ role: 'alert' }).length, 0);
});

test('failed filter changes hide previous results; retry retains period and source', async t => {
  let fail = false;
  const page = await mount(t, async () => {
    if (fail) throw new Error('unavailable');
    return [row()];
  });
  assert.match(page.content(), /Alpha/);
  fail = true;
  await page.months(12);
  assert.ok(!page.content().includes('Alpha'));
  await page.click('Warehouse PoV');
  fail = false;
  await page.click('Coba lagi');
  assert.deepEqual(page.calls.at(-1), [12, 'warehouse']);
  assert.match(page.content(), /Alpha/);
});

for (const staleFailure of [false, true]) {
  test(`obsolete ${staleFailure ? 'failure' : 'success'} cannot replace the latest ITO request`, async t => {
    const old = deferred(), current = deferred();
    const page = await mount(t, async (_months, source) => source === 'scalev' ? old.promise : current.promise);
    await page.click('Warehouse PoV');
    await act(async () => current.resolve([row('Current warehouse')]));
    await act(async () => staleFailure ? old.reject(new Error('old timeout')) : old.resolve([row('Old ScaleV')]));
    assert.match(page.content(), /Current warehouse/);
    assert.ok(!page.content().includes('Old ScaleV'));
    assert.ok(!page.content().includes('gagal dimuat'));
  });
}

test('an old request cannot end loading for the new period', async t => {
  const old = deferred(), current = deferred();
  const page = await mount(t, async months => months === 6 ? old.promise : current.promise);
  await page.months(3);
  await act(async () => old.resolve([row('Old period')]));
  assert.match(page.content(), /Memuat/);
  assert.ok(!page.content().includes('Old period'));
  await act(async () => current.resolve([row('New period')]));
  assert.match(page.content(), /New period/);
});

test('successful empty results remain distinct from failure', async t => {
  const page = await mount(t, async () => []);
  assert.ok(page.content().includes('SKU0'));
  assert.equal(page.renderer.root.findAllByType('table').length, 1);
  assert.equal(page.renderer.root.findAllByProps({ role: 'alert' }).length, 0);
});
