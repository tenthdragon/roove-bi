import assert from 'node:assert/strict';
import test from 'node:test';
import { OTHER_WORKSPACE } from '../helpers/warehouse-actions-harness';
import { failWrite, fixture, overlap, state } from './database';

const table = 'warehouse_rts_verifications';
const same = { items: [{ itemId: 9, mode: 'same_product' as const, restockQty: 2, targetBatchId: 1 }] };
const split = (id: number) => ({ items: [{ itemId: 9, mode: 'decompose' as const, allocations: [
  { targetProductId: 1, targetBatchId: 1, quantity: 1 },
  { targetProductId: id, targetBatchId: id, quantity: 1 },
] }] });
const expected = (decompose = false) => ({
  batches: decompose ? [11, 1, 40] : [12, 0, 40],
  ledger: decompose ? [[1, 1, 'actor'], [2, 1, 'actor']] : [[1, 2, 'actor']],
  request: ['requested', null, null], return: ['completed', 'actor'], received: 2,
});

test('RTS rejects unauthorized users, foreign requests and foreign allocation targets without writes', async () => {
  const { actions, control, permissions } = fixture();
  const before = state();
  control.denyPermission = true;
  assert.deepEqual(await actions.completeWarehouseRTSVerification(8, same), {success: false, error: 'Forbidden permission'});
  assert.deepEqual(permissions, ['warehouse', 'wh:stock_masuk']);
  control.denyPermission = false;
  assert.deepEqual(await actions.completeWarehouseRTSVerification(8, split(3)),
    {success: false, error: 'Produk tujuan alokasi RTS tidak ditemukan.'});
  control.workspaceId = OTHER_WORKSPACE;
  assert.deepEqual(await actions.completeWarehouseRTSVerification(8, same),
    {success: false, error: 'Verifikasi RTS tidak ditemukan.'});
  assert.deepEqual(state(), before);
});

for (const decompose of [false, true]) {
  test('completed RTS blocks serial retry, decompose=' + decompose, async () => {
    const { actions } = fixture();
    const complete = () => actions.completeWarehouseRTSVerification(8, decompose ? split(2) : same);
    assert.deepEqual(await complete(), {success: true, data: {verificationId: 8}});
    assert.equal((await complete()).success, false);
    assert.deepEqual(state(), expected(decompose));
  });
}

test('overlapping RTS completions post exactly one receipt', async t => {
  const { actions } = fixture();
  const complete = () => actions.completeWarehouseRTSVerification(8, same);
  const results = await overlap(table, complete, complete);
  t.diagnostic(JSON.stringify({ results, after: state() }));
  assert.deepEqual(state(), expected());
  assert.equal(results.filter(r => r.status === 'fulfilled' && r.value.success).length, 1);
});

for (const target of ['warehouse_stock_ledger', 'warehouse_rts_verification_items', table]) {
  test('RTS rolls back and retries exactly once after failure at ' + target, async t => {
    const { actions } = fixture();
    const before = state();
    const restore = failWrite(target);
    const complete = () => actions.completeWarehouseRTSVerification(8, same);
    try {
      assert.deepEqual(await complete(), {success: false, error: 'injected write failure'});
    } finally { restore(); }
    const partial = state();
    assert.equal((await complete()).success, true);
    t.diagnostic(JSON.stringify({ partial, retry: state() }));
    assert.deepEqual({ partial, retry: state() }, { partial: before, retry: expected() });
  });
}
