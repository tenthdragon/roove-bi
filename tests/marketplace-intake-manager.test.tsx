import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import MarketplaceIntakeManager from '../components/MarketplaceIntakeManager';
import { buildMarketplaceIntakeSourceConfig } from '../lib/marketplace-intake-sources';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const shopee = buildMarketplaceIntakeSourceConfig({ id: 1, platform: 'shopee', businessCode: 'A' });
const tiktok = buildMarketplaceIntakeSourceConfig({ id: 2, platform: 'tiktok', businessCode: 'B' });

function preview(filename: string) {
  const ready = filename === 'a.xlsx';
  const line = {
    lineIndex: 1, lineStatus: 'not_identified', issueCodes: ['custom_id_not_found'],
    selectedSuggestion: ready ? { scalevBundleId: 1, storeName: 'Store A', entityLabel: 'Bundle' } : null,
    mpProductName: 'Product', quantity: 1, lineSubtotal: 500, suggestionCandidates: [],
  };
  return {
    filename, fingerprint: 'same-key', source: ready ? shopee : tiktok,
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
    if (path === '/api/marketplace-intake/workspace/update' && init?.method === 'POST') {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ updatedCount: 2 });
    }
    if (path === '/api/marketplace-intake/workspace') {
      const key = url.searchParams.get('sourceKey')!;
      reads.push(key);
      const stagedOrders = (key === shopee.sourceKey ? [11, 12, 13] : [99]).map(id => ({
        id, batchId: id === 13 ? 1 : 2, batchFilename: 'batch.xlsx', warehouseStatus: 'staged',
        lineCount: 1, orderAmount: 500, uploadedAt: '2026-01-02T12:00:00Z',
      }));
      return Response.json({ stagedOrders, shipmentOrders: [], summary: {} });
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
