import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { createRequire } from 'node:module';
import MarketplaceIntakeManager from '../components/MarketplaceIntakeManager';
import { buildMarketplaceIntakeSourceConfig } from '../lib/marketplace-intake-sources';

// The repository installs the renderer without its separate @types package.
type ReactTestInstance = {
  props: {
    tabIndex?: number; disabled?: boolean; value?: string;
    onClick(event?: unknown): void; onKeyDown(event: unknown): void; onChange(event: unknown): void;
  };
  children: (string | ReactTestInstance)[];
  findByType(type: string): ReactTestInstance;
  findByProps(props: object): ReactTestInstance;
  findAllByType(type: string): ReactTestInstance[];
  findAllByProps(props: object): ReactTestInstance[];
};
const { act, create } = createRequire(import.meta.url)('react-test-renderer') as {
  act: typeof React.act;
  create(element: React.ReactElement): { root: ReactTestInstance; unmount(): void };
};

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const shopee = buildMarketplaceIntakeSourceConfig({ id: 1, platform: 'shopee', businessCode: 'A' });
const tiktok = buildMarketplaceIntakeSourceConfig({ id: 2, platform: 'tiktok', businessCode: 'B' });

function preview(filename: string) {
  if (filename === 'sku.xlsx' || filename === 'store.xlsx') {
    const storeOnly = filename === 'store.xlsx';
    const candidate = { entityKey: 'bundle:4', scalevBundleId: 4, entityLabel: 'Bundle',
      customId: 'SKU4', storeName: 'Shop', storeCandidates: ['Shop'] };
    const line = { lineIndex: 0, quantity: 1, lineSubtotal: 500, rawPlatformSkuId: 'P1',
      rawSellerSku: 'S1', mpProductName: 'Coffee', mpVariation: 'Decaf', normalizedSku: 'S1',
      lineStatus: storeOnly ? 'store_unmapped' : 'not_identified', suggestionCandidates: [candidate],
      issueCodes: [storeOnly ? 'store_classifier_missing' : 'custom_id_not_found'] };
    return { filename, source: shopee, platform: 'shopee', fingerprint: 'test',
      summary: { totalOrders: 2, needsReviewOrders: 2, readyOrders: 0 },
      orders: ['A', 'B'].map(externalOrderId => ({
        externalOrderId, lineCount: 1, lines: [line], issueCodes: [], orderAmount: 500,
      })) };
  }
  const lazada = filename === 'lazada.xlsx';
  const ready = filename === 'a.xlsx' || lazada;
  const line = {
    lineIndex: 1, lineStatus: 'not_identified', issueCodes: ['custom_id_not_found'],
    selectedSuggestion: ready ? { scalevBundleId: 1, storeName: 'Store A', entityLabel: 'Bundle' } : null,
    mpProductName: 'Product', quantity: lazada ? 2 : 1, lineSubtotal: 500, suggestionCandidates: [],
  };
  return {
    filename, fingerprint: 'same-key', platform: lazada ? 'lazada' : ready ? 'shopee' : 'tiktok',
    source: lazada ? { sourceKey: 'lazada_a', sourceLabel: 'Lazada' } : ready ? shopee : tiktok,
    summary: { totalOrders: 1, needsReviewOrders: ready ? 0 : 1, readyOrders: ready ? 1 : 0 },
    orders: [{ externalOrderId: 'O1', lines: [line], lineCount: 1, issueCodes: [], orderAmount: 500 }],
  };
}

async function withManager(run: (root: ReactTestInstance, reads: string[], writes: unknown[]) => Promise<void>) {
  const original = globalThis.fetch;
  const reads: string[] = [];
  const writes: unknown[] = [];
  const unexpected: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'https://example.test');
    const path = url.pathname;
    if (path === '/api/marketplace-intake/sources') return Response.json({ sources: [shopee, tiktok] });
    if (path === '/api/marketplace-intake/preview' && init?.body instanceof FormData) {
      return Response.json(preview(String(init.body.get('filename'))));
    }
    if (['/api/marketplace-intake/sku-aliases', '/api/marketplace-intake/manual-rules'].includes(path) && init?.method === 'POST') {
      writes.push({ path, ...JSON.parse(String(init.body)) });
      return Response.json({ item: { mappedStoreName: 'Shop', targetCustomId: 'SKU4' } });
    }
    if (path === '/api/marketplace-intake/workspace/update' && init?.method === 'POST') {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ updatedCount: 2 });
    }
    if (path === '/api/marketplace-intake/scalev-send' && init?.method === 'POST') {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ rowCount: 1 });
    }
    if (path === '/api/marketplace-intake/workspace') {
      const key = url.searchParams.get('sourceKey')!;
      reads.push(key);
      const stagedOrders = (key === shopee.sourceKey ? [11, 12, 13] : [99]).map(id => ({
        id, batchId: id === 13 ? 1 : 2, batchFilename: 'batch.xlsx', warehouseStatus: 'staged',
        externalOrderId: 'order-' + id, warehouseNote: 'Check SKU',
        lines: [{ lineIndex: 0, mpProductName: 'Item ' + id, lineSubtotal: 500, quantity: 1 }],
        lineCount: 1, orderAmount: 500, uploadedAt: '2026-01-02T12:00:00Z',
      }));
      const shipmentOrders = key === tiktok.sourceKey ? [
        { ...stagedOrders[0], id: 101, batchId: 8, warehouseStatus: 'hold' },
        { ...stagedOrders[0], id: 102, batchId: 7, warehouseStatus: 'scheduled', batchScalevLastReconcileStatus: 'partial' },
      ] : [];
      return Response.json({ stagedOrders, shipmentOrders, summary: {} });
    }
    unexpected.push(path);
    throw new Error('Unexpected request');
  };
  let renderer!: ReturnType<typeof create>;
  try {
    await act(async () => { renderer = create(<MarketplaceIntakeManager />); });
    await run(renderer.root, reads, writes);
    assert.deepEqual(unexpected, []);
  } finally {
    globalThis.fetch = original;
    await act(async () => renderer?.unmount());
  }
}

test('Intake isolates drafts by source, restores edits, and blocks unresolved confirmation', async () => {
  await withManager(async (root, _, writes) => {
    const upload = root.findByProps({ type: 'file' });
    const files = ['a.xlsx', 'b.xlsx', 'b.xlsx'].map(name => new File(['test'], name));
    await act(async () => upload.props.onChange({ target: { files } }));
    const cards = () => root.findAllByProps({ role: 'button' }).filter(node => node.props.tabIndex === 0);
    const confirm = () => root.findAllByType('button').find(b => b.children.includes('Confirm & Save'))!;
    const search = () => root.findByProps({ placeholder: 'Cari issue, matcher, bundle, store, atau order…' });
    assert.equal(cards().length, 2);
    assert.equal(confirm().props.disabled, false);
    await act(async () => search().props.onChange({ target: { value: 'Bundle' } }));
    await act(async () => cards()[1].props.onKeyDown({ key: 'Enter', preventDefault() {} }));
    assert.equal(search().props.value, '');
    assert.equal(confirm().props.disabled, true);
    await act(async () => cards()[0].props.onClick());
    assert.equal(search().props.value, 'Bundle');
    await act(async () => cards()[0].findByType('button').props.onClick({ stopPropagation() {} }));
    assert.equal(cards().length, 1);
    assert.equal(confirm().props.disabled, true);
    assert.deepEqual(writes, []);
  });
});

test('Intake sends only the selected batch IDs, date and source after switching workspace filters', async () => {
  await withManager(async (root, reads, writes) => {
    const source = root.findByProps({ value: 'all' });
    await act(async () => source.props.onChange({ target: { value: shopee.sourceKey } }));
    assert.deepEqual(reads, ['all', shopee.sourceKey]);
    const buttons = root.findAllByType('button').filter(b => b.children.includes('Shipped Semua'));
    assert.equal(buttons.length, 2);
    const dates = root.findAllByProps({ type: 'date' });
    assert.equal(dates.length, 3);
    await act(async () => dates[1].props.onChange({ target: { value: '2026-01-03' } }));
    await act(async () => buttons[0].props.onClick());
    assert.deepEqual(writes, [{ sourceKey: shopee.sourceKey, orderIds: [11, 12],
      warehouseStatus: 'scheduled', shipmentDate: '2026-01-03' }]);
    assert.equal(reads.at(-1), shopee.sourceKey);
  });
});

test('A preselected bundle cannot clear a Lazada multi-item review in the editor', async () => {
  await withManager(async (root, _, writes) => {
    const upload = root.findByProps({ type: 'file' });
    const files = [new File(['test'], 'lazada.xlsx')];
    await act(async () => upload.props.onChange({ target: { files } }));
    const confirm = root.findAllByType('button').find(b => b.children.includes('Confirm & Save'))!;
    assert.equal(confirm.props.disabled, true);
    assert.ok(root.findAllByType('div').some(node => node.children.some(child =>
      typeof child === 'string' && child.includes('Pesanan Lazada berisi beberapa item'))));
    assert.deepEqual(writes, []);
  });
});

test('Expanding batch and order details is read-only and displays the selected SKU', async () => {
  await withManager(async (root, _, writes) => {
    const detail = () => root.findAllByType('button').find(b => b.children.includes('Detail'))!;
    await act(async () => detail().props.onClick());
    await act(async () => detail().props.onClick());
    assert.ok(root.findAllByType('td').some(n => n.children.includes('Item 99')));
    assert.ok(root.findAllByType('div').some(n => n.children.includes('Check SKU')));
    assert.deepEqual(writes, []);
  });
});

test('Only a scheduled shipment enables the ScaleV upload and sends the active shipment date', async () => {
  await withManager(async (root, _, writes) => {
    const source = root.findByProps({ value: 'all' });
    await act(async () => source.props.onChange({ target: { value: tiktok.sourceKey } }));
    const date = root.findAllByProps({ type: 'date' })[0].props.value;
    const push = root.findAllByType('button').filter(b => b.children.includes('Push ke Scalev'));
    assert.deepEqual(push.map(button => button.props.disabled), [true, true, false]);
    assert.ok(root.findAllByType('button').some(b => b.children.includes('Lanjut Tarik ID')));
    await act(async () => push[2].props.onClick());
    assert.deepEqual(writes, [{ batchId: 7, shipmentDate: date, statuses: ['scheduled'], createType: 'regular' }]);
  });
});

for (const filename of ['sku.xlsx', 'store.xlsx']) {
  test('One manual selection resolves both matching lines in ' + filename, async () => {
    await withManager(async (root, _, writes) => {
      const upload = root.findByProps({ type: 'file' });
      await act(async () => upload.props.onChange({ target: { files: [new File(['test'], filename)] } }));
      const button = (label: string) => root.findAllByType('button').find(b => b.children.includes(label))!;
      assert.equal(button('Confirm & Save').props.disabled, true);
      assert.equal(button('Simpan').props.disabled, true);
      const select = root.findAllByType('select').find(node =>
        node.findAllByType('option').some(option => option.children.includes('Pilih bundle/entity…')))!;
      await act(async () => select.props.onChange({ target: { value: 'bundle:4' } }));
      assert.equal(button('Simpan').props.disabled, false);
      await act(async () => button('Simpan').props.onClick());
      const rule = { path: '/api/marketplace-intake/manual-rules', sourceKey: shopee.sourceKey,
        mpSku: 'SKU4', mpProductName: 'Coffee', mpVariation: 'Decaf', targetEntityKey: 'bundle:4',
        targetEntityLabel: 'Bundle', targetCustomId: 'SKU4', scalevBundleId: 4, mappedStoreName: 'Shop', isActive: true };
      if (filename === 'sku.xlsx') {
        assert.deepEqual(writes, [{ path: '/api/marketplace-intake/sku-aliases', sourceKey: shopee.sourceKey,
          normalizedSku: 'SKU4', reason: 'Seller SKU kosong atau tidak stabil; intake memakai platform SKU ID sebagai matcher normalisasi.',
          isActive: true, rawPlatformSkuId: 'P1', rawSellerSku: null, rawProductName: null, rawVariation: null }, rule]);
      } else {
        assert.deepEqual(writes, [rule]);
      }
      assert.equal(button('Confirm & Save').props.disabled, false);
      assert.equal(button('Simpan'), undefined);
    });
  });
}
