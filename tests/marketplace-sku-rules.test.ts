import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { saveSkuRule } from '../components/marketplace-intake/sku-rules';
import { getInlineFixMatcherPayload, type ResolvedLine } from '../components/marketplace-intake/sku-matching';
import { collectCandidates } from '../components/marketplace-intake/sku-candidates';

const candidate = { entityKey: 'bundle:4', entityLabel: 'Coffee', storeName: null, customId: null,
  scalevBundleId: 4, storeCandidates: [], score: 0, classifierLabel: null, source: 'manual' as const };
const line = { rawPlatformSkuId: 'P1', rawSellerSku: 'S1', mpSku: 'M1', normalizedSku: 'SKU4',
  mpProductName: 'Coffee', mpVariation: 'Decaf', effectiveIssueCodes: [] as string[],
  effectiveCustomId: 'C1', effectiveStoreName: 'Original' } as ResolvedLine;
const selection = { sourceKey: 'shop', line, candidate, normalizedSku: 'SKU4', reason: 'test' };

function capture(t: TestContext, fail = false) {
  const writes: Array<{ path: string; data: Record<string, unknown> }> = [];
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(init.method, 'POST');
    writes.push({ path: path.split('/').pop()!, data: JSON.parse(String(init.body)) });
    return fail ? Response.json({ error: 'Alias gagal' }, { status: 400 }) : Response.json({ item: {} });
  });
  return writes;
}

test('Rule-only uses the current store and effective custom ID without an alias', async t => {
  const writes = capture(t);
  await saveSkuRule({ ...selection, mode: 'rule' });
  assert.deepEqual(writes.map(w => w.path), ['manual-rules']);
  assert.equal(writes[0].data.targetCustomId, 'C1');
  assert.equal(writes[0].data.mappedStoreName, 'Original');
});

test('Inline alias precedes the rule only for changed or unresolved SKUs', async t => {
  const writes = capture(t);
  for (const issue of ['', 'custom_id_not_found', 'custom_id_ambiguous', 'changed']) {
    writes.length = 0;
    const normalizedSku = issue === 'changed' ? 'NEW' : 'SKU4';
    await saveSkuRule({ ...selection, mode: 'inline', normalizedSku,
      line: { ...line, effectiveIssueCodes: issue && issue !== 'changed' ? [issue] : [] } });
    assert.deepEqual(writes.map(w => w.path), issue ? ['sku-aliases', 'manual-rules'] : ['manual-rules']);
    const rule = writes[writes.length - 1].data;
    assert.equal(rule.targetCustomId, normalizedSku);
    assert.equal(rule.mappedStoreName, null);
  }
});

test('Alias failure stops rule creation', async t => {
  const writes = capture(t, true);
  await assert.rejects(saveSkuRule({ ...selection, mode: 'inline', normalizedSku: 'NEW' }), /Alias gagal/);
  assert.deepEqual(writes.map(w => w.path), ['sku-aliases']);
});

test('Matcher precedence keeps product variation when no SKU is usable', () => {
  const seller = { ...line, rawPlatformSkuId: '  ' };
  assert.equal(getInlineFixMatcherPayload(seller).rawSellerSku, 'S1');
  const marketplace = { ...seller, rawSellerSku: '' };
  assert.equal(getInlineFixMatcherPayload(marketplace).rawSellerSku, 'M1');
  assert.deepEqual(getInlineFixMatcherPayload({ ...marketplace, mpSku: '' }), {
    rawPlatformSkuId: null, rawSellerSku: null, rawProductName: 'Coffee', rawVariation: 'Decaf',
  });
});

test('Repeated entities keep the original position with the latest candidate values', () => {
  const updated = { ...candidate, customId: 'NEW' };
  const other = { ...candidate, entityKey: 'bundle:5' };
  assert.deepEqual(collectCandidates([], { updated }, { candidate, other }), [updated, other]);
});
