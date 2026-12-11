import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import MarketplaceStoreScopePanel from '../components/MarketplaceStoreScopePanel';
import { buildMarketplaceIntakeSourceConfig } from '../lib/marketplace-intake-sources';
import type { MarketplaceIntakeStoreScope } from '../lib/marketplace-intake-source-store-scopes';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const alpha = buildMarketplaceIntakeSourceConfig({ id: 1, platform: 'shopee', businessCode: 'ALPHA' });
const beta = buildMarketplaceIntakeSourceConfig({ id: 2, platform: 'tiktok', businessCode: 'BETA' });
const sourcesPath = '/api/marketplace-intake/sources';
const scopePath = '/api/marketplace-intake/source-store-scopes';
const businesses = [
  { id: 10, business_code: 'ALPHA', business_name: 'Alpha', is_active: true },
];

function scopeFor(source: typeof alpha, names: string[], selected = names): MarketplaceIntakeStoreScope {
  return {
    sourceKey: source.sourceKey,
    sourceLabel: source.sourceLabel,
    businessCode: source.businessCode,
    platform: source.platform,
    hasCustomSelection: true,
    selectedStoreNames: selected,
    availableStores: names.map(storeName => ({
      storeName,
      storeType: null,
      isActive: true,
      isSelected: selected.includes(storeName),
      scalevWarehouseName: null,
      channelOverride: null,
    })),
  };
}

type Request = {
  path: string;
  sourceKey: string | null;
  method: string;
  body: unknown;
  signal?: AbortSignal | null;
};

async function withPanel(
  send: (request: Request) => Response | Promise<Response>,
  run: (root: ReactTestInstance, requests: Request[]) => Promise<void>,
) {
  const originalFetch = globalThis.fetch;
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://test');
    const request = {
      path: url.pathname,
      sourceKey: url.searchParams.get('sourceKey'),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : null,
      signal: init?.signal,
    };
    requests.push(request);
    return send(request);
  };
  let renderer: ReturnType<typeof create> | undefined;
  try {
    await act(async () => { renderer = create(<MarketplaceStoreScopePanel />); });
    assert.ok(renderer);
    await run(renderer.root, requests);
  } finally {
    const mounted = renderer;
    await act(async () => { mounted?.unmount(); });
    globalThis.fetch = originalFetch;
  }
}

function textOf(node: ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('');
}

function button(root: ReactTestInstance, label: string) {
  const node = root.findAllByType('button').find(item => textOf(item) === label);
  assert.ok(node, `Missing button ${label}`);
  return node;
}

function storeRow(root: ReactTestInstance, storeName: string) {
  const row = root.findAllByType('tr').find(item => {
    const name = item.findAllByType('td')[0];
    return name && textOf(name) === storeName;
  });
  assert.ok(row, `Missing store ${storeName}`);
  return row;
}

async function click(root: ReactTestInstance, label: string) {
  await act(async () => {
    const node = button(root, label);
    assert.equal(node.props.disabled, false);
    void node.props.onClick();
  });
}

test('switching sources clears the old editor and ignores its late response', async () => {
  const oldScope = Promise.withResolvers<Response>();
  const currentScope = Promise.withResolvers<Response>();
  let alphaLoads = 0;
  await withPanel(request => {
    if (request.path === sourcesPath) return Response.json({ sources: [alpha, beta], businesses });
    assert.equal(request.path, scopePath);
    if (request.sourceKey === alpha.sourceKey) {
      if (++alphaLoads === 1) return Response.json(scopeFor(alpha, ['Toko Alpha']));
      return oldScope.promise;
    }
    assert.equal(request.sourceKey, beta.sourceKey);
    return currentScope.promise;
  }, async (root, requests) => {
    const selector = () => root.findByProps({ 'aria-label': 'Source marketplace' });
    assert.equal(selector().props.value, alpha.sourceKey);
    assert.match(textOf(root), /Toko Alpha/);
    await click(root, 'Refresh');
    await act(async () => { selector().props.onChange({ target: { value: beta.sourceKey } }); });
    assert.equal(requests.findLast(request => request.sourceKey === alpha.sourceKey)?.signal?.aborted, true);
    assert.equal(button(root, 'Simpan Store Scope').props.disabled, true);
    assert.equal(root.findAllByType('tbody').length, 0);
    await act(async () => { currentScope.resolve(Response.json(scopeFor(beta, ['Toko Beta']))); });
    await act(async () => { oldScope.resolve(Response.json(scopeFor(alpha, ['Toko Alpha']))); });
    assert.match(textOf(root), /Toko Beta/);
    assert.doesNotMatch(textOf(root), /Toko Alpha/);
    assert.equal(button(root, 'Simpan Store Scope').props.disabled, false);
  });
});

test('saves the selected source and warehouse edits, keeps the draft on failure, and resets to saved data', async () => {
  const pendingSave = Promise.withResolvers<Response>();
  const initialScope = scopeFor(beta, ['Toko Beta', 'Toko Beta Cadangan'], ['Toko Beta']);
  let attempts = 0;
  await withPanel(request => {
    if (request.path === sourcesPath) return Response.json({ sources: [beta], businesses });
    if (request.method === 'GET') return Response.json(initialScope);
    assert.equal(request.path, scopePath);
    assert.deepEqual(request.body, {
      sourceKey: beta.sourceKey,
      selectedStoreNames: ['Toko Beta', 'Toko Beta Cadangan'],
      scalevWarehouseNames: { 'Toko Beta': 'Gudang Beta', 'Toko Beta Cadangan': '' },
    });
    if (++attempts === 1) return pendingSave.promise;
    return Response.json({
      ...initialScope,
      selectedStoreNames: ['Toko Beta', 'Toko Beta Cadangan'],
      availableStores: initialScope.availableStores.map(store => ({
        ...store, scalevWarehouseName: store.storeName === 'Toko Beta' ? 'Gudang Beta' : null,
      })),
    });
  }, async root => {
    const warehouse = () => storeRow(root, 'Toko Beta').findByProps({ placeholder: 'Nama persis gudang ScaleV' });
    const backupCheckbox = () => storeRow(root, 'Toko Beta Cadangan').findByProps({ type: 'checkbox' });
    await act(async () => {
      warehouse().props.onChange({ target: { value: 'Gudang Beta' } });
      backupCheckbox().props.onChange({ target: { checked: true } });
    });
    await click(root, 'Simpan Store Scope');
    assert.equal(button(root, 'Menyimpan…').props.disabled, true);
    assert.equal(root.findByProps({ 'aria-label': 'Source marketplace' }).props.disabled, true);
    assert.equal(warehouse().props.disabled, true);
    await act(async () => { pendingSave.resolve(Response.json({ error: 'Coba lagi' }, { status: 503 })); });
    assert.equal(textOf(root.findByProps({ role: 'alert' })), 'Coba lagi');
    assert.equal(warehouse().props.value, 'Gudang Beta');
    assert.equal(backupCheckbox().props.checked, true);
    await click(root, 'Simpan Store Scope');
    assert.match(textOf(root.findByProps({ role: 'status' })), /berhasil disimpan/);
    assert.equal(root.findAllByProps({ role: 'alert' }).length, 0);
    await act(async () => { warehouse().props.onChange({ target: { value: 'Draf baru' } }); });
    await click(root, 'Reset');
    assert.equal(warehouse().props.value, 'Gudang Beta');
  });
});

test('a scope payload for a different source cannot be edited, and refresh recovers', async () => {
  let attempts = 0;
  await withPanel(request => {
    if (request.path === sourcesPath) return Response.json({ sources: [beta], businesses });
    assert.equal(request.sourceKey, beta.sourceKey);
    return Response.json(++attempts === 1 ? scopeFor(alpha, ['Toko Alpha']) : scopeFor(beta, ['Toko Beta']));
  }, async root => {
    assert.match(textOf(root.findByProps({ role: 'alert' })), /Gagal memuat/);
    assert.equal(button(root, 'Simpan Store Scope').props.disabled, true);
    assert.doesNotMatch(textOf(root), /Toko Alpha/);
    await click(root, 'Refresh');
    assert.match(textOf(root), /Toko Beta/);
    assert.equal(root.findAllByProps({ role: 'alert' }).length, 0);
  });
});

test('creating a workspace source refreshes the list and loads its store scope', async () => {
  let created = false;
  await withPanel(request => {
    if (request.path === sourcesPath) {
      if (request.method === 'GET') return Response.json({ sources: created ? [alpha] : [], businesses });
      assert.deepEqual(request.body, { platform: 'shopee', businessId: 10 });
      created = true;
      return Response.json({ success: true, sources: [alpha] });
    }
    assert.equal(request.sourceKey, alpha.sourceKey);
    return Response.json(scopeFor(alpha, ['Toko Alpha']));
  }, async root => {
    assert.match(textOf(root), /Workspace ini masih kosong/);
    const businessSelect = root.findAllByType('select').find(select => textOf(select).includes('Pilih business'));
    assert.ok(businessSelect);
    await act(async () => { businessSelect.props.onChange({ target: { value: '10' } }); });
    await click(root, 'Tambah Source Workspace');
    assert.match(textOf(root.findByProps({ role: 'status' })), /berhasil ditambahkan/);
    assert.match(textOf(root), /Toko Alpha/);
  });
});
