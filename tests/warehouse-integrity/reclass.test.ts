import assert from 'node:assert/strict';
import test from 'node:test';
import { OTHER_WORKSPACE, WORKSPACE } from '../helpers/warehouse-actions-harness';
import { failWrite, fixture, overlap, sql, state } from './database';

const table = 'warehouse_stock_reclass_requests';
const expected = (actor: string) => ({
  batches: [8, 2, 40], ledger: [[1, -2, actor], [2, 2, actor]],
  request: ['applied', actor, actor], return: ['pending', null], received: null,
});

test('web permission, Telegram membership and role, and foreign workspace reject without writes', async () => {
  const { actions, control, permissions } = fixture();
  const before = state();
  control.denyPermission = true;
  await assert.rejects(actions.approveStockReclassRequest(7), /Forbidden/);
  assert.deepEqual(permissions, ['warehouse', 'wh:reclass_approve']);
  control.denyPermission = false;
  control.workspaceId = OTHER_WORKSPACE;
  await assert.rejects(actions.approveStockReclassRequest(7), /tidak ditemukan/);
  await assert.rejects(actions.approveStockReclassRequestViaTelegram(OTHER_WORKSPACE, 7, 'chat'), /bukan anggota/);
  sql('DELETE FROM workspace_role_permissions');
  await assert.rejects(actions.approveStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat'), /tidak memiliki izin/);
  assert.deepEqual(state(), before);
});

for (const actor of ['actor', 'tg']) {
  test('completed reclassification blocks repeat approval via ' + actor, async () => {
    const { actions } = fixture();
    const approve = () => actor === 'tg' ? actions.approveStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat')
      : actions.approveStockReclassRequest(7);
    await approve();
    await assert.rejects(approve(), /tidak siap/);
    assert.deepEqual(state(), expected(actor));
  });
}

test('simultaneous web and Telegram approvals post exactly one pair for the recorded actor', async t => {
  const { actions } = fixture();
  const results = await overlap(table, () => actions.approveStockReclassRequest(7),
    () => actions.approveStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat'));
  const after = state();
  t.diagnostic(JSON.stringify({ results, after }));
  assert.deepEqual(after, expected(after.request[1]));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
});

for (const [target, condition] of [[table, 'true'], ['warehouse_stock_ledger', "NEW.movement_type = 'IN'"]]) {
  test('reclassification rolls back and retries exactly once after failure at ' + target, async t => {
    const { actions } = fixture();
    const before = state();
    const restore = failWrite(target, condition);
    try {
      await assert.rejects(actions.approveStockReclassRequest(7), {message: 'injected write failure'});
    } finally { restore(); }
    const partial = state();
    await actions.approveStockReclassRequestViaTelegram(WORKSPACE, 7, 'chat');
    t.diagnostic(JSON.stringify({ partial, retry: state() }));
    assert.deepEqual({ partial, retry: state() }, { partial: before, retry: expected('tg') });
  });
}
