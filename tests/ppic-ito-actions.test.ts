import assert from 'node:assert/strict';
import test from 'node:test';
import { warehouseHarness, WORKSPACE } from './helpers/warehouse-actions-harness';

const timeout = { code: '57014', message: 'canceling statement due to statement timeout' };
function report() {
  const h = warehouseHarness({
    warehouse_products: [{ id: 1, owner_workspace_id: WORKSPACE, name: 'Product', is_active: true }],
    v_warehouse_stock_balance: [{ product_id: 1, workspace_id: WORKSPACE, current_stock: 10 }],
  });
  h.control.rpcData.ppic_monthly_movements_scalev = [{ warehouse_product_id: 1, yr: 2026, mn: 6, total_out: 30 }];
  return { ...h, ppic: h.load('ppic-actions') as typeof import('../lib/ppic-actions') };
}

test('Scalev ITO retries a statement timeout once with the same workspace and period', async () => {
  const h = report();
  h.control.rpcFailures.push(timeout);
  const rows = await h.ppic.getITOData(12, 'scalev');
  const call = { name: 'ppic_monthly_movements_scalev', args: { p_workspace_id: WORKSPACE, p_months: 12 } };
  assert.deepEqual(h.rpcCalls, [call, call]);
  assert.deepEqual(h.permissions, ['ppic']);
  assert.equal(rows[0].months[0].ito, 36);
  assert.equal(h.calls.length, 2);
});

test('ITO checks access before requesting data and does not repeat successful reads', async () => {
  const h = report();
  h.control.denyTab = true;
  await assert.rejects(h.ppic.getITOData(6, 'scalev'), /Forbidden/);
  assert.equal(h.rpcCalls.length, 0);
  h.control.denyTab = false;
  await h.ppic.getITOData(6, 'scalev');
  assert.equal(h.rpcCalls.length, 1);
});

for (const [source, failures] of [
  ['scalev', [timeout, timeout]],
  ['scalev', [{ code: '57014', message: 'canceling statement due to user request' }]],
  ['scalev', [{ code: '42501', message: 'permission denied' }]],
  ['warehouse', [timeout]],
] as const) {
  test(`${source} ITO propagates ${failures[0].message} after ${failures.length} request(s)`, async () => {
    const h = report();
    h.control.rpcFailures.push(...failures);
    await assert.rejects(h.ppic.getITOData(3, source), err => err === failures.at(-1));
    assert.equal(h.rpcCalls.length, failures.length);
    assert.equal(h.calls.length, 0);
  });
}
